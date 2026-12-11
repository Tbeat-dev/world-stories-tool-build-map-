/**
 * Phase 10 — LLM-Assisted Smart Assign for Ambiguous Items (IMP-S1-LLM)
 * - Strictly ONLY resolves ambiguous items (score 0.5..0.8 or tie) & optionally unmatched assets.
 * - High-confidence Rule assignments (tier === 'auto', >= 0.8) stay locked and immutable.
 * - Sends ONLY compact metadata JSON (no binary blobs, no local file paths, no base64/dataURIs).
 * - Checks assertAllowedModel(model) before EVERY fetch call (free-tier only + fallback chain).
 * - Enforces schema & compatibility validation with max 1 repair retry, falling back cleanly to Rules.
 */

import {
  GEMINI_API_BASE,
  HYDROGEN_MODEL_ID,
  assertAllowedModel,
  checkGeminiSafetyAndFinish,
  extractTextFromGeminiResponse,
  mapGeminiHttpError,
  parseJsonResponse,
  sanitizeSecretText,
} from './llmClient.js';
import { getFallbackModels, normalizeModelId } from './modelPolicy.js';
import { buildGenerationConfig } from './schemas.js';
import {
  extractBaseStem,
  inferPbrChannelFromAsset,
} from './smartAssignRules.js';
import { resolveMaterialRecord } from '../render/pbrMaterial.js';
import { MAX_TERRAIN_BLEND_LAYERS, normalizeTerrainBlendLayers } from '../render/terrainBlend.js';

export const DISABLE_LLM_SMART_ASSIGN_KEY = 'tbeat_smart_assign_disable_llm_v1';

export const SMART_ASSIGN_LLM_SYSTEM_PROMPT = `Bạn là trợ lý gán tài nguyên thông minh (Smart Assign) cho T-BEAT STUDIO.
NHIỆM VỤ: Chỉ phân xử các Asset còn MƠ HỒ (ambiguous/unmatched) và chọn ĐÚNG targetKey phù hợp nhất trong danh sách allowedTargetKeys của từng asset.

QUY TẮC BẮT BUỘC:
1. Chỉ trả về DUY NHẤT 1 JSON object hợp lệ (không markdown, không giải thích ngoài JSON).
2. Chỉ sử dụng assetId có trong ambiguousAssets và targetKey có trong allowedTargetKeys của chính asset đó (hoặc action = "skip" nếu thực sự không có mục tiêu hợp lý).
3. TUYỆT ĐỐI tôn trọng tương thích loại: không gán texture thường vào Sky, không gán Music vào 3D Object.
4. confidence trong [0.5, 0.99], reason ngắn gọn tiếng Việt (< 120 ký tự).

CẤU TRÚC JSON:
{
  "decisions": [
    {
      "assetId": "id_asset",
      "action": "assign",
      "targetKey": "exact_target_key_from_allowedTargetKeys",
      "confidence": 0.86,
      "reason": "Giải thích ngắn gọn"
    }
  ]
}`;

export const SMART_ASSIGN_LLM_SCHEMA = {
  type: 'object',
  required: ['decisions'],
  properties: {
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['assetId', 'action'],
        properties: {
          assetId: { type: 'string' },
          action: { type: 'string', enum: ['assign', 'skip'] },
          targetKey: { type: 'string' },
          confidence: { type: 'number' },
          reason: { type: 'string' },
        },
      },
    },
  },
};

export function loadSmartAssignLlmDisabled(storage = null) {
  try {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return false;
    return store.getItem(DISABLE_LLM_SMART_ASSIGN_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveSmartAssignLlmDisabled(disabled, storage = null) {
  try {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (store) {
      store.setItem(DISABLE_LLM_SMART_ASSIGN_KEY, disabled ? 'true' : 'false');
    }
  } catch {
    // ignore storage quota errors
  }
  return Boolean(disabled);
}

function sanitizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags
    .map((t) => String(t || '').trim())
    .filter((t) => t && t.length <= 48 && !/^data:/i.test(t) && !/^[a-z]:\\/i.test(t))
    .slice(0, 8);
}

function clampConfidence(val, fallback = 0.78) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0.5, Math.min(0.99, Math.round(n * 1000) / 1000));
}

/**
 * Builds canonical targetKey + SmartAssignAssetsCommand-compatible descriptor from an alternative or target record.
 */
function canonicalTargetKeyFromRuleAlt(asset, alt) {
  if (!alt) return '';
  if (alt.planKey) return String(alt.planKey);
  if (alt.kind === 'sky') return `sky:${asset.assetId}`;
  if (alt.kind === 'audio') return `audio:${asset.assetId}:${alt.objectId}`;
  if (alt.kind === 'region-audio') return `region-audio:${asset.assetId}:${alt.regionId}`;
  if (alt.kind === 'material-channel') return `mat-chan:${asset.assetId}:${alt.materialId}:${alt.channel || 'albedo'}`;
  if (alt.kind === 'ground-texture') return `ground-tex:${asset.assetId}:${alt.objectId}`;
  if (alt.kind === 'ground-material') return `ground-mat:${alt.materialId || asset.materialId || asset.assetId}:${alt.objectId}`;
  if (alt.kind === 'terrain-layer') {
    const owner = alt.terrainSetId ? `tileset:${alt.terrainSetId}` : `terrain:${alt.terrainId}`;
    return `terrain-layer:${asset.assetId}:${owner}`;
  }
  if (alt.kind === 'object-slot') return `obj-slot:${alt.materialId || asset.materialId || asset.assetId}:${alt.objectId}:${alt.slotIndex ?? 0}`;
  return '';
}

function buildCompatibleTargetCatalogForAsset(asset, worldState) {
  const targets = [];
  if (!asset || asset.status === 'missing') return targets;

  const objects = worldState.getObjects?.() || [];
  const grounds = objects.filter((o) => o.type === 'ground');
  const meshObjects = objects.filter((o) => o.type === 'object');
  const materials = worldState.getMaterials?.() || [];
  const terrains = worldState.getTerrains?.() || [];
  const terrainTileSets = worldState.getTerrainTileSets?.() || [];
  const regions = worldState.getRegions?.() || [];
  const env = worldState.getEnvironment?.() || {};

  if (asset.type === 'texture') {
    if (asset.usage === 'Panorama (bầu trời)') {
      const curSky = env.sky?.textureAssetId || null;
      if (curSky !== asset.assetId) {
        targets.push({
          targetKey: `sky:${asset.assetId}`,
          kind: 'sky',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: 'texture',
          rotation: 0,
          hasExisting: Boolean(curSky),
          title: `Environment Sky · ${curSky || 'Default'} → ${asset.name}`,
          beforeLabel: curSky || env.sky?.mode || 'procedural',
          afterLabel: `Sky Panorama (${asset.name})`,
        });
      }
      return targets;
    }

    const suggestedChannel = inferPbrChannelFromAsset(asset);
    const channels = [suggestedChannel];
    for (const mat of materials) {
      const norm = resolveMaterialRecord(worldState, mat.materialId);
      for (const channel of channels) {
        const curTexId = norm?.maps?.[channel]?.textureAssetId || null;
        if (curTexId === asset.assetId) continue;
        targets.push({
          targetKey: `mat-chan:${asset.assetId}:${mat.materialId}:${channel}`,
          kind: 'material-channel',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: 'texture',
          materialId: mat.materialId,
          channel,
          hasExisting: Boolean(curTexId),
          title: `Material "${mat.name}" [${channel}] · ${curTexId || '∅'} → ${asset.name}`,
          beforeLabel: curTexId || '∅',
          afterLabel: `${mat.name}.${channel}`,
          meta: { materialName: mat.name, channel },
        });
      }
    }

    if (suggestedChannel === 'albedo') {
      for (const g of grounds) {
        const curMatId = g.generator?.params?.materialId || null;
        const curMat = curMatId ? resolveMaterialRecord(worldState, curMatId) : null;
        if (curMat?.maps?.albedo?.textureAssetId === asset.assetId) continue;
        targets.push({
          targetKey: `ground-tex:${asset.assetId}:${g.objectId}`,
          kind: 'ground-texture',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: 'texture',
          objectId: g.objectId,
          hasExisting: Boolean(curMatId),
          title: `${g.name} Material · ${curMat?.name || g.generator?.params?.preset || 'Preset'} → ${asset.name}`,
          beforeLabel: curMat?.name || `Preset (${g.generator?.params?.preset || 'default'})`,
          afterLabel: `${g.name} PBR (${asset.name})`,
          meta: { groundName: g.name, preset: g.generator?.params?.preset || 'default' },
        });
      }

      for (const ts of terrainTileSets) {
        const curLayers = normalizeTerrainBlendLayers(ts.layers || []);
        if (curLayers.length >= MAX_TERRAIN_BLEND_LAYERS) continue;
        if (curLayers.some((l) => resolveMaterialRecord(worldState, l.materialId)?.maps?.albedo?.textureAssetId === asset.assetId)) continue;
        targets.push({
          targetKey: `terrain-tex:${asset.assetId}:tileset:${ts.terrainSetId}`,
          kind: 'terrain-layer',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: 'texture',
          terrainSetId: ts.terrainSetId,
          layerIndex: curLayers.length,
          hasExisting: false,
          title: `TerrainTileSet "${ts.name || ts.terrainSetId}" Layer ${curLayers.length + 1} → ${asset.name}`,
          beforeLabel: `${curLayers.length}/4 layers`,
          afterLabel: `+Layer (${asset.name})`,
          meta: { terrainName: ts.name || ts.terrainSetId, palette: ts.palette || '' },
        });
      }

      for (const tr of terrains) {
        const curLayers = normalizeTerrainBlendLayers(tr.layers || []);
        if (curLayers.length >= MAX_TERRAIN_BLEND_LAYERS) continue;
        if (curLayers.some((l) => resolveMaterialRecord(worldState, l.materialId)?.maps?.albedo?.textureAssetId === asset.assetId)) continue;
        targets.push({
          targetKey: `terrain-tex:${asset.assetId}:terrain:${tr.terrainId}`,
          kind: 'terrain-layer',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: 'texture',
          terrainId: tr.terrainId,
          layerIndex: curLayers.length,
          hasExisting: false,
          title: `Terrain "${tr.name}" Layer ${curLayers.length + 1} → ${asset.name}`,
          beforeLabel: `${curLayers.length}/4 layers`,
          afterLabel: `+Layer (${asset.name})`,
          meta: { terrainName: tr.name },
        });
      }
    }
    return targets;
  }

  if (asset.type === 'audio') {
    const audioClass = asset.importSettings?.class || 'SFX';
    if (audioClass !== 'Music') {
      for (const obj of meshObjects) {
        if (obj.audio?.assetId === asset.assetId) continue;
        const objAsset = obj.assetId ? worldState.getAsset?.(obj.assetId) : null;
        targets.push({
          targetKey: `audio:${asset.assetId}:${obj.objectId}`,
          kind: 'audio',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: 'audio',
          objectId: obj.objectId,
          hasExisting: Boolean(obj.audio?.assetId),
          title: `${obj.name} Audio · ${obj.audio?.assetId || '∅'} → ${asset.name}`,
          beforeLabel: obj.audio?.assetId || '∅',
          afterLabel: `${obj.name} (${audioClass})`,
          meta: { objectName: obj.name, objectTags: sanitizeTags(objAsset?.tags) },
        });
      }
    }
    if (audioClass === 'Music' || audioClass === 'Ambient') {
      for (const reg of regions) {
        if (reg.audio?.assetId === asset.assetId) continue;
        targets.push({
          targetKey: `region-audio:${asset.assetId}:${reg.regionId}`,
          kind: 'region-audio',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: 'audio',
          regionId: reg.regionId,
          hasExisting: Boolean(reg.audio?.assetId),
          title: `Region "${reg.name}" (${audioClass}) · ${reg.audio?.assetId || '∅'} → ${asset.name}`,
          beforeLabel: reg.audio?.assetId || '∅',
          afterLabel: `${reg.name} ${audioClass}`,
          meta: { regionName: reg.name },
        });
      }
    }
    return targets;
  }

  if (asset.type === 'material') {
    const matId = asset.materialId || asset.assetId;
    for (const g of grounds) {
      const curMatId = g.generator?.params?.materialId || null;
      if (curMatId === matId) continue;
      targets.push({
        targetKey: `ground-mat:${matId}:${g.objectId}`,
        kind: 'ground-material',
        assetId: asset.assetId,
        assetName: asset.name,
        assetType: 'material',
        materialId: matId,
        objectId: g.objectId,
        hasExisting: Boolean(curMatId),
        title: `${g.name} · ${curMatId || 'Preset'} → ${asset.name}`,
        beforeLabel: curMatId || 'Preset',
        afterLabel: `${g.name} (${asset.name})`,
        meta: { groundName: g.name, preset: g.generator?.params?.preset || 'default' },
      });
    }
    for (const ts of terrainTileSets) {
      const curLayers = normalizeTerrainBlendLayers(ts.layers || []);
      if (curLayers.some((l) => l.materialId === matId) || curLayers.length >= MAX_TERRAIN_BLEND_LAYERS) continue;
      targets.push({
        targetKey: `terrain-mat:${matId}:tileset:${ts.terrainSetId}`,
        kind: 'terrain-layer',
        assetId: asset.assetId,
        assetName: asset.name,
        assetType: 'material',
        materialId: matId,
        terrainSetId: ts.terrainSetId,
        layerIndex: curLayers.length,
        hasExisting: false,
        title: `TerrainTileSet "${ts.name || ts.terrainSetId}" Layer ${curLayers.length + 1} → ${asset.name}`,
        beforeLabel: `${curLayers.length}/4 layers`,
        afterLabel: `+Layer (${asset.name})`,
        meta: { terrainName: ts.name || ts.terrainSetId, palette: ts.palette || '' },
      });
    }
    for (const tr of terrains) {
      const curLayers = normalizeTerrainBlendLayers(tr.layers || []);
      if (curLayers.some((l) => l.materialId === matId) || curLayers.length >= MAX_TERRAIN_BLEND_LAYERS) continue;
      targets.push({
        targetKey: `terrain-mat:${matId}:terrain:${tr.terrainId}`,
        kind: 'terrain-layer',
        assetId: asset.assetId,
        assetName: asset.name,
        assetType: 'material',
        materialId: matId,
        terrainId: tr.terrainId,
        layerIndex: curLayers.length,
        hasExisting: false,
        title: `Terrain "${tr.name}" Layer ${curLayers.length + 1} → ${asset.name}`,
        beforeLabel: `${curLayers.length}/4 layers`,
        afterLabel: `+Layer (${asset.name})`,
        meta: { terrainName: tr.name },
      });
    }
    for (const obj of meshObjects) {
      const modelAsset = obj.assetId ? worldState.getAsset?.(obj.assetId) : null;
      const slots = Array.isArray(modelAsset?.materialSlots) && modelAsset.materialSlots.length > 0
        ? modelAsset.materialSlots
        : [{ slotIndex: 0, name: obj.name }];
      for (const slot of slots) {
        const slotIdx = Number.isInteger(slot.slotIndex) ? slot.slotIndex : 0;
        const curSlotMat = obj.materialSlots?.[slotIdx] ?? obj.materialSlots?.[String(slotIdx)] ?? obj.materialRef ?? null;
        if (curSlotMat === matId) continue;
        targets.push({
          targetKey: `obj-slot:${matId}:${obj.objectId}:${slotIdx}`,
          kind: 'object-slot',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: 'material',
          materialId: matId,
          objectId: obj.objectId,
          slotIndex: slotIdx,
          hasExisting: Boolean(curSlotMat),
          title: `${obj.name} [Slot ${slotIdx}: ${slot.name || slotIdx}] · ${curSlotMat || 'Default'} → ${asset.name}`,
          beforeLabel: curSlotMat || 'Default',
          afterLabel: `${obj.name}[${slotIdx}] (${asset.name})`,
          meta: { objectName: obj.name, slotName: slot.name || String(slotIdx) },
        });
      }
    }
  }
  return targets;
}

/**
 * Builds strictly sanitized compact metadata payload for ONLY ambiguous/unmatched items.
 * Zero binary blobs, zero local paths, zero base64/dataURIs.
 * High-confidence rule autoItems are excluded and locked.
 */
export function buildSmartAssignLlmPayload({
  plan,
  worldState,
  includeUnmatched = true,
  maxAmbiguous = 24,
  maxCandidates = 64,
} = {}) {
  const autoItems = Array.isArray(plan?.autoItems) ? plan.autoItems : [];
  const lockedAssetIds = new Set(autoItems.map((i) => i.assetId));
  const ambiguousItems = Array.isArray(plan?.ambiguousItems) ? plan.ambiguousItems : [];
  const unmatchedAssets = includeUnmatched && Array.isArray(plan?.unmatchedAssets) ? plan.unmatchedAssets : [];

  const targetCatalogByKey = new Map();
  const allowedTargetsByAsset = new Map();
  const submittedAssetIds = new Set();
  const compactAssets = [];
  const compactCandidateTargets = [];
  const seenCandidateKeys = new Set();

  const registerTargetsForAsset = (asset, ruleAlts = []) => {
    const rawTargets = buildCompatibleTargetCatalogForAsset(asset, worldState);
    const prioritized = [];
    const seenKeys = new Set();

    // Prioritize rule-engine alternatives first, then compatible project targets
    for (const alt of ruleAlts) {
      const altKey = canonicalTargetKeyFromRuleAlt(asset, alt);
      const match = rawTargets.find((t) => t.targetKey === altKey);
      if (match && !seenKeys.has(match.targetKey)) {
        seenKeys.add(match.targetKey);
        prioritized.push(match);
      }
    }
    for (const t of rawTargets) {
      if (!seenKeys.has(t.targetKey)) {
        seenKeys.add(t.targetKey);
        prioritized.push(t);
      }
    }

    const capped = prioritized.slice(0, 10);
    const allowedSet = new Set();
    for (const t of capped) {
      allowedSet.add(t.targetKey);
      targetCatalogByKey.set(t.targetKey, t);
      if (!seenCandidateKeys.has(t.targetKey) && compactCandidateTargets.length < maxCandidates) {
        seenCandidateKeys.add(t.targetKey);
        compactCandidateTargets.push({
          targetKey: t.targetKey,
          kind: t.kind,
          label: t.afterLabel || t.title,
          hasExisting: Boolean(t.hasExisting),
          ...(t.meta ? { meta: t.meta } : {}),
        });
      }
    }
    allowedTargetsByAsset.set(asset.assetId, allowedSet);
    return capped;
  };

  for (const item of ambiguousItems) {
    if (compactAssets.length >= maxAmbiguous) break;
    if (!item?.assetId || lockedAssetIds.has(item.assetId) || submittedAssetIds.has(item.assetId)) continue;
    const asset = worldState.getAsset?.(item.assetId);
    if (!asset || asset.status === 'missing') continue;
    const targets = registerTargetsForAsset(asset, item.alternatives || []);
    if (targets.length === 0) continue;

    submittedAssetIds.add(asset.assetId);
    compactAssets.push({
      assetId: asset.assetId,
      name: String(asset.name || ''),
      stem: extractBaseStem(asset.name || ''),
      type: asset.type,
      usage: asset.usage || null,
      importClass: asset.importSettings?.class || null,
      ...(asset.type === 'texture' ? { suggestedChannel: inferPbrChannelFromAsset(asset) } : {}),
      tags: sanitizeTags(asset.tags),
      ruleStatus: item.isTie ? 'tie' : 'ambiguous',
      ruleTopScore: item.score,
      allowedTargetKeys: targets.map((t) => t.targetKey),
    });
  }

  for (const um of unmatchedAssets) {
    if (compactAssets.length >= maxAmbiguous) break;
    if (!um?.assetId || lockedAssetIds.has(um.assetId) || submittedAssetIds.has(um.assetId)) continue;
    const asset = worldState.getAsset?.(um.assetId);
    if (!asset || asset.status === 'missing') continue;
    if (!['texture', 'audio', 'material'].includes(asset.type)) continue;
    const targets = registerTargetsForAsset(asset, []);
    if (targets.length === 0) continue;

    submittedAssetIds.add(asset.assetId);
    compactAssets.push({
      assetId: asset.assetId,
      name: String(asset.name || ''),
      stem: extractBaseStem(asset.name || ''),
      type: asset.type,
      usage: asset.usage || null,
      importClass: asset.importSettings?.class || null,
      ...(asset.type === 'texture' ? { suggestedChannel: inferPbrChannelFromAsset(asset) } : {}),
      tags: sanitizeTags(asset.tags),
      ruleStatus: 'unmatched',
      ruleTopScore: 0,
      allowedTargetKeys: targets.map((t) => t.targetKey),
    });
  }

  const payload = {
    requestType: 'smart_assign_ambiguous',
    lockedAutoRuleCount: autoItems.length,
    ambiguousAssets: compactAssets,
    candidateTargets: compactCandidateTargets,
  };

  return {
    payload,
    submittedAssetIds,
    allowedTargetsByAsset,
    targetCatalogByKey,
    lockedAssetIds,
  };
}

export function buildSmartAssignLlmContextPreview({
  plan,
  worldState,
  includeUnmatched = true,
} = {}) {
  const built = buildSmartAssignLlmPayload({ plan, worldState, includeUnmatched });
  const userText =
    'Hãy phân xử các Asset còn mơ hồ dưới đây và chọn targetKey hợp lệ nhất cho từng assetId:\n\n' +
    JSON.stringify(built.payload, null, 2);
  return {
    systemPrompt: SMART_ASSIGN_LLM_SYSTEM_PROMPT,
    payload: built.payload,
    userText,
    sanitizedJson: JSON.stringify(built.payload, null, 2),
    stats: {
      lockedAutoCount: built.lockedAssetIds.size,
      ambiguousCount: built.payload.ambiguousAssets.length,
      candidateCount: built.payload.candidateTargets.length,
    },
    _internal: built,
  };
}

export function validateSmartAssignLlmResponse(parsed, payloadMeta) {
  const errors = [];
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, errors: ['Phản hồi phải là JSON object.'], validDecisions: [] };
  }
  if (!Array.isArray(parsed.decisions)) {
    return { ok: false, errors: ['Thiếu mảng decisions.'], validDecisions: [] };
  }

  const validDecisions = [];
  const seenAssets = new Set();

  for (let i = 0; i < parsed.decisions.length; i += 1) {
    const d = parsed.decisions[i];
    if (!d || typeof d !== 'object') {
      errors.push(`decisions[${i}] không phải object.`);
      continue;
    }
    const assetId = String(d.assetId || '').trim();
    if (!assetId) {
      errors.push(`decisions[${i}] thiếu assetId.`);
      continue;
    }
    if (payloadMeta.lockedAssetIds.has(assetId)) {
      errors.push(`assetId "${assetId}" đã được gán bởi Rule >= 0.8 (bất biến).`);
      continue;
    }
    if (!payloadMeta.submittedAssetIds.has(assetId)) {
      errors.push(`assetId "${assetId}" không nằm trong danh sách mục mơ hồ đã gửi.`);
      continue;
    }
    if (seenAssets.has(assetId)) continue;

    const action = d.action === 'skip' ? 'skip' : d.action === 'assign' ? 'assign' : '';
    if (!action) {
      errors.push(`decisions[${i}].action "${d.action}" phải là "assign" hoặc "skip".`);
      continue;
    }

    if (action === 'assign') {
      const targetKey = String(d.targetKey || '').trim();
      const allowed = payloadMeta.allowedTargetsByAsset.get(assetId);
      if (!targetKey || !allowed || !allowed.has(targetKey)) {
        errors.push(`targetKey "${targetKey}" không hợp lệ hoặc không tương thích với assetId "${assetId}".`);
        continue;
      }
      seenAssets.add(assetId);
      validDecisions.push({
        assetId,
        action: 'assign',
        targetKey,
        confidence: clampConfidence(d.confidence, 0.78),
        reason: String(d.reason || 'LLM phân xử ngữ nghĩa cho mục mơ hồ.').trim().slice(0, 160),
      });
    } else {
      seenAssets.add(assetId);
      validDecisions.push({
        assetId,
        action: 'skip',
        targetKey: '',
        confidence: clampConfidence(d.confidence, 0.5),
        reason: String(d.reason || 'LLM đề xuất giữ nguyên / bỏ qua.').trim().slice(0, 160),
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    validDecisions,
  };
}

/**
 * Merges validated LLM decisions back into a Rule-based plan.
 * High-confidence rule items (tier === 'auto') remain strictly untouched with source: 'rule'.
 */
export function mergeSmartAssignLlmChoices(rulePlan, decisions = [], payloadMeta = null) {
  const baseItems = Array.isArray(rulePlan?.items) ? structuredClone(rulePlan.items) : [];
  const decisionByAsset = new Map();
  for (const d of decisions) {
    if (d && d.assetId) decisionByAsset.set(d.assetId, d);
  }

  const resolvedIds = new Set();
  const nextItems = [];
  let llmResolvedCount = 0;

  for (const item of baseItems) {
    // High-confidence rule auto items are STRICTLY immutable
    if (item.tier === 'auto') {
      nextItems.push({ ...item, source: 'rule' });
      continue;
    }

    const decision = decisionByAsset.get(item.assetId);
    if (!decision) {
      nextItems.push(item);
      continue;
    }
    resolvedIds.add(item.assetId);

    if (decision.action === 'skip') {
      nextItems.push({
        ...item,
        checked: false,
        source: 'LLM',
        reason: `LLM: ${decision.reason}`,
      });
      llmResolvedCount += 1;
      continue;
    }

    const target = payloadMeta?.targetCatalogByKey?.get(decision.targetKey);
    if (!target) {
      nextItems.push(item);
      continue;
    }

    nextItems.push({
      ...item,
      ...target,
      planKey: target.targetKey,
      score: decision.confidence,
      confidence: decision.confidence >= 0.8 ? 'High' : 'Medium',
      tier: 'llm',
      isTie: false,
      source: 'LLM',
      checked: !target.hasExisting,
      reason: `LLM: ${decision.reason}`,
      alternatives: [],
    });
    llmResolvedCount += 1;
  }

  // Add newly resolved items that were previously unmatched
  for (const d of decisions) {
    if (!d || d.action !== 'assign' || resolvedIds.has(d.assetId)) continue;
    const target = payloadMeta?.targetCatalogByKey?.get(d.targetKey);
    if (!target) continue;
    resolvedIds.add(d.assetId);
    nextItems.push({
      ...target,
      planKey: target.targetKey,
      score: d.confidence,
      confidence: d.confidence >= 0.8 ? 'High' : 'Medium',
      tier: 'llm',
      isTie: false,
      source: 'LLM',
      checked: !target.hasExisting,
      reason: `LLM: ${d.reason}`,
      alternatives: [],
    });
    llmResolvedCount += 1;
  }

  const autoItems = nextItems.filter((i) => i.tier === 'auto');
  const ambiguousItems = nextItems.filter((i) => i.tier === 'ambiguous');
  const llmItems = nextItems.filter((i) => i.source === 'LLM');
  const remainingUnmatched = (rulePlan?.unmatchedAssets || []).filter((u) => !resolvedIds.has(u.assetId));

  return {
    ...(rulePlan || {}),
    items: nextItems,
    autoItems,
    ambiguousItems,
    llmItems,
    unmatchedAssets: remainingUnmatched,
    stats: {
      ...(rulePlan?.stats || {}),
      total: nextItems.length,
      autoCount: autoItems.length,
      ambiguousCount: ambiguousItems.length,
      llmResolvedCount,
      unmatchedCount: remainingUnmatched.length,
    },
  };
}

function createMockDecisions(payload) {
  const decisions = [];
  for (const a of payload.ambiguousAssets || []) {
    const firstKey = a.allowedTargetKeys?.[0];
    if (firstKey) {
      decisions.push({
        assetId: a.assetId,
        action: 'assign',
        targetKey: firstKey,
        confidence: 0.84,
        reason: `Mock AI chọn target tương thích "${firstKey}" cho mục mơ hồ.`,
      });
    } else {
      decisions.push({
        assetId: a.assetId,
        action: 'skip',
        confidence: 0.5,
        reason: 'Mock AI không thấy target phù hợp.',
      });
    }
  }
  return { decisions };
}

async function callFreeGeminiJsonWithFallback({
  primaryModel,
  availableModels = [],
  apiKey,
  fetchFn,
  systemInstruction,
  userText,
  schema,
  signal = null,
  storage = null,
}) {
  const cleanPrimary = assertAllowedModel(primaryModel || HYDROGEN_MODEL_ID);
  const queue = [cleanPrimary, ...getFallbackModels(cleanPrimary, availableModels)];
  const tried = new Set();
  let lastErr = null;

  while (queue.length > 0) {
    const candidate = normalizeModelId(queue.shift());
    if (!candidate || tried.has(candidate)) continue;
    tried.add(candidate);

    // Mandatory free-only guard BEFORE EVERY fetch call
    const activeModel = assertAllowedModel(candidate);
    const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(activeModel)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: 'user', parts: [{ text: userText }] }],
      generationConfig: buildGenerationConfig({ schemaMode: 'mode_a', schema }),
    };

    try {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });

      const rawBody = await response.text();
      let data = {};
      try {
        data = JSON.parse(rawBody);
      } catch {
        data = {};
      }

      if (!response.ok) {
        const mapped = mapGeminiHttpError({
          status: response.status,
          apiMessage: data?.error?.message || '',
          rawBody,
          apiKey,
          model: activeModel,
        });
        const err = new Error(mapped.message);
        Object.assign(err, mapped);
        lastErr = err;
        const canFallback =
          mapped.code === 'SERVER_OVERLOADED' ||
          mapped.code === 'RATE_LIMIT' ||
          mapped.code === 'MODEL_NOT_FOUND';
        if (canFallback && queue.length > 0) {
          continue;
        }
        throw err;
      }

      checkGeminiSafetyAndFinish(data);
      const rawText = extractTextFromGeminiResponse(data);
      void storage;
      return {
        raw: rawText,
        model: activeModel,
        triedModels: [...tried],
      };
    } catch (err) {
      if (err?.code === 'DISALLOWED_MODEL') throw err;
      lastErr = err;
      const canFallback =
        err?.code === 'SERVER_OVERLOADED' ||
        err?.code === 'RATE_LIMIT' ||
        err?.code === 'MODEL_NOT_FOUND';
      if (canFallback && queue.length > 0) {
        continue;
      }
      throw err;
    }
  }

  throw lastErr || new Error('Không thể kết nối tới model miễn phí.');
}

/**
 * Resolves ONLY ambiguous/unmatched items via Gemini Free Tier (or Mock provider).
 * - Checks loadSmartAssignLlmDisabled() and refuses network calls when disabled.
 * - Asserts assertAllowedModel(model) before every fetch call.
 * - Validates JSON & target compatibility; runs max 1 repair retry on invalid output;
 *   cleanly falls back to rulePlan if LLM fails after repair.
 */
export async function requestSmartAssignLlmPlan({
  plan,
  worldState,
  aiClient = null,
  fetchImpl = null,
  model = null,
  apiKey = null,
  provider = null,
  includeUnmatched = true,
  maxRepairAttempts = 1,
  signal = null,
  storage = null,
} = {}) {
  if (loadSmartAssignLlmDisabled(storage)) {
    const err = new Error('Đã bật "Không dùng LLM (chỉ Rule)". Bỏ chọn để hỏi AI.');
    err.code = 'LLM_DISABLED';
    throw err;
  }

  const built = buildSmartAssignLlmPayload({ plan, worldState, includeUnmatched });
  if (built.payload.ambiguousAssets.length === 0) {
    return {
      ok: true,
      skipped: true,
      model: null,
      repairs: 0,
      decisions: [],
      payload: built.payload,
      mergedPlan: mergeSmartAssignLlmChoices(plan, [], built),
      message: 'Không có mục mơ hồ cần hỏi AI.',
    };
  }

  const resolvedProvider = provider || aiClient?.provider || 'gemini';
  const requestedModel = model || aiClient?.modelPlan || HYDROGEN_MODEL_ID;
  // Assert model BEFORE any network/mock decision so paid models always fail loudly
  const cleanPrimaryModel = assertAllowedModel(requestedModel);

  if (resolvedProvider === 'mock' && !fetchImpl) {
    const mockParsed = createMockDecisions(built.payload);
    const val = validateSmartAssignLlmResponse(mockParsed, built);
    return {
      ok: true,
      model: 'mock-offline',
      repairs: 0,
      decisions: val.validDecisions,
      payload: built.payload,
      mergedPlan: mergeSmartAssignLlmChoices(plan, val.validDecisions, built),
      attemptedModels: ['mock-offline'],
    };
  }

  const resolvedKey = String(apiKey ?? aiClient?.getApiKey?.() ?? '').trim();
  if (!resolvedKey) {
    return {
      ok: false,
      fallbackToRules: true,
      code: 'NO_API_KEY',
      error: 'Chưa có Gemini API key trong AI Settings. Giữ nguyên gợi ý Rule.',
      repairs: 0,
      decisions: [],
      payload: built.payload,
      mergedPlan: mergeSmartAssignLlmChoices(plan, [], built),
      attemptedModels: [],
    };
  }

  const fetchFn = fetchImpl || aiClient?.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  if (!fetchFn) {
    return {
      ok: false,
      fallbackToRules: true,
      code: 'NO_FETCH',
      error: 'Trình duyệt không hỗ trợ fetch(). Giữ nguyên gợi ý Rule.',
      repairs: 0,
      decisions: [],
      payload: built.payload,
      mergedPlan: mergeSmartAssignLlmChoices(plan, [], built),
      attemptedModels: [],
    };
  }

  const userText =
    'Hãy phân xử các Asset còn mơ hồ dưới đây và trả về DUY NHẤT JSON quyết định:\n\n' +
    JSON.stringify(built.payload, null, 2);

  let attemptedModels = [];
  let repairsUsed = 0;

  try {
    const firstRes = await callFreeGeminiJsonWithFallback({
      primaryModel: cleanPrimaryModel,
      availableModels: aiClient?.availableModels || [],
      apiKey: resolvedKey,
      fetchFn,
      systemInstruction: SMART_ASSIGN_LLM_SYSTEM_PROMPT,
      userText,
      schema: SMART_ASSIGN_LLM_SCHEMA,
      signal,
      storage,
    });
    attemptedModels = [...firstRes.triedModels];

    let parsed = null;
    let validation = { ok: false, errors: [], validDecisions: [] };
    try {
      parsed = parseJsonResponse(firstRes.raw, 'JSON Smart Assign');
      validation = validateSmartAssignLlmResponse(parsed, built);
    } catch (parseErr) {
      validation = { ok: false, errors: [parseErr.message], validDecisions: [] };
    }

    if (!validation.ok && maxRepairAttempts > 0) {
      repairsUsed = 1;
      const repairPrompt =
        'Phản hồi JSON Smart Assign trước đó bị lỗi. Hãy sửa lỗi và trả về DUY NHẤT JSON hợp lệ:\n' +
        JSON.stringify({
          validationErrors: validation.errors,
          ambiguousAssets: built.payload.ambiguousAssets,
          previousRawSnippet: String(firstRes.raw || '').slice(0, 1200),
        }, null, 2);

      const repairRes = await callFreeGeminiJsonWithFallback({
        primaryModel: firstRes.model || cleanPrimaryModel,
        availableModels: aiClient?.availableModels || [],
        apiKey: resolvedKey,
        fetchFn,
        systemInstruction: SMART_ASSIGN_LLM_SYSTEM_PROMPT,
        userText: repairPrompt,
        schema: SMART_ASSIGN_LLM_SCHEMA,
        signal,
        storage,
      });
      attemptedModels.push(...repairRes.triedModels);

      try {
        parsed = parseJsonResponse(repairRes.raw, 'JSON Smart Assign (Repaired)');
        validation = validateSmartAssignLlmResponse(parsed, built);
      } catch (repairParseErr) {
        validation = { ok: false, errors: [repairParseErr.message], validDecisions: [] };
      }

      if (!validation.ok) {
        return {
          ok: false,
          fallbackToRules: true,
          code: 'REPAIR_FAILED',
          model: repairRes.model,
          repairs: repairsUsed,
          errors: validation.errors,
          error: `AI trả về JSON không hợp lệ sau ${repairsUsed} lần sửa. Hệ thống đã giữ nguyên gợi ý Rule.`,
          decisions: [],
          payload: built.payload,
          mergedPlan: mergeSmartAssignLlmChoices(plan, [], built),
          attemptedModels,
        };
      }

      return {
        ok: true,
        model: repairRes.model,
        repairs: repairsUsed,
        decisions: validation.validDecisions,
        payload: built.payload,
        mergedPlan: mergeSmartAssignLlmChoices(plan, validation.validDecisions, built),
        attemptedModels,
      };
    }

    return {
      ok: true,
      model: firstRes.model,
      repairs: repairsUsed,
      decisions: validation.validDecisions,
      payload: built.payload,
      mergedPlan: mergeSmartAssignLlmChoices(plan, validation.validDecisions, built),
      attemptedModels,
    };
  } catch (err) {
    if (err?.code === 'DISALLOWED_MODEL') throw err;
    return {
      ok: false,
      fallbackToRules: true,
      code: err?.code || 'LLM_ERROR',
      error: sanitizeSecretText(err?.message || 'Lỗi gọi AI; giữ nguyên gợi ý Rule.', resolvedKey),
      repairs: repairsUsed,
      decisions: [],
      payload: built.payload,
      mergedPlan: mergeSmartAssignLlmChoices(plan, [], built),
      attemptedModels,
    };
  }
}
