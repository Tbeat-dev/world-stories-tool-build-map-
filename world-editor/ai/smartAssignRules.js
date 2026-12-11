/**
 * Rule-Based Smart Assign Engine (IMP-S1-GENERAL)
 * - Strictly zero network / zero LLM calls.
 * - Editable EN+VI synonym table persisted in localStorage.
 * - Weighted scoring 0..1:
 *   >= 0.80 -> auto ("Tự gán")
 *   0.50 .. < 0.80 or near-tie within 0.05 -> ambiguous ("Cần chọn")
 *   < 0.50 -> unmatched
 * - Enforces compatibility matrix, preserves manual assignments (overwrite=false),
 *   and stays idempotent across repeated runs.
 */

import { resolveMaterialRecord } from '../render/pbrMaterial.js';
import { MAX_TERRAIN_BLEND_LAYERS, normalizeTerrainBlendLayers } from '../render/terrainBlend.js';

export const SMART_ASSIGN_SYNONYMS_STORAGE_KEY = 'tbeat_smart_assign_synonyms_v1';
export const SMART_ASSIGN_AUTO_IMPORT_KEY = 'tbeat_auto_smart_assign_import_v1';

export const DEFAULT_SMART_ASSIGN_SYNONYMS = [
  { groupId: 'stone', label: 'Stone / Đá', words: ['rock', 'stone', 'boulder', 'cliff', 'cobble', 'pebble', 'gravel', 'slab', 'granite', 'slate', 'da', 'tang da', 'vach da', 'soi', 'cuoi'] },
  { groupId: 'wood', label: 'Wood / Gỗ', words: ['wood', 'plank', 'timber', 'log', 'bark', 'oak', 'pine', 'birch', 'crate', 'barrel', 'go', 'van', 'than go', 'thung go'] },
  { groupId: 'dirt', label: 'Dirt / Đất', words: ['dirt', 'soil', 'mud', 'earth', 'loam', 'clay', 'dat', 'bun', 'nen dat'] },
  { groupId: 'grass', label: 'Grass / Cỏ', words: ['grass', 'meadow', 'lawn', 'turf', 'moss', 'leaf', 'leaves', 'foliage', 'hedge', 'bush', 'co', 'tham co', 'reu', 'la', 'bui'] },
  { groupId: 'sand', label: 'Sand / Cát', words: ['sand', 'desert', 'dune', 'beach', 'cat', 'bai cat', 'sa mac'] },
  { groupId: 'snow', label: 'Snow / Tuyết', words: ['snow', 'ice', 'frost', 'glacier', 'tuyet', 'bang', 'bang tuyet'] },
  { groupId: 'metal', label: 'Metal / Kim loại', words: ['metal', 'iron', 'steel', 'brass', 'copper', 'rust', 'trim', 'chrome', 'kim loai', 'sat', 'thep', 'dong'] },
  { groupId: 'water', label: 'Water / Nước', words: ['water', 'river', 'stream', 'creek', 'waterfall', 'lake', 'ocean', 'wave', 'nuoc', 'suoi', 'song', 'ho', 'thac'] },
  { groupId: 'fire', label: 'Fire / Lửa', words: ['fire', 'torch', 'flame', 'campfire', 'hearth', 'brazier', 'ember', 'lua', 'duoc', 'lo suoi', 'lua trai'] },
  { groupId: 'wind', label: 'Wind & Ambient / Gió & Rừng', words: ['wind', 'breeze', 'forest', 'ambient', 'birds', 'nature', 'jungle', 'gio', 'rung', 'tieng gio', 'chim'] },
  { groupId: 'sky', label: 'Sky / Bầu trời', words: ['sky', 'panorama', 'equirectangular', 'hdri', 'sunset', 'dawn', 'night', 'cloud', 'bau troi', 'hoang hon', 'binh minh'] },
  { groupId: 'roof', label: 'Roof / Mái nhà', words: ['roof', 'shingle', 'tile', 'mai', 'mai nha', 'ngoi'] },
  { groupId: 'wall', label: 'Wall / Tường', words: ['wall', 'brick', 'plaster', 'stucco', 'masonry', 'tuong', 'gach'] },
];

const CHANNEL_NOISE_WORDS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'wav', 'mp3', 'ogg', 'glb', 'gltf', 'mat', 'material',
  'base', 'basecolor', 'albedo', 'diffuse', 'color', 'col', 'diff',
  'normal', 'norm', 'nrm', 'bump',
  'roughness', 'rough', 'rgh',
  'metalness', 'metallic', 'metal',
  'ao', 'occlusion', 'ambientocclusion',
  'emissive', 'emit', 'emission',
  'opacity', 'alpha', 'mask',
  '1k', '2k', '4k', '512', '1024', '2048',
]);

export function normalizeViAscii(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

export function loadSmartAssignSynonyms() {
  try {
    if (typeof localStorage === 'undefined') return structuredClone(DEFAULT_SMART_ASSIGN_SYNONYMS);
    const raw = localStorage.getItem(SMART_ASSIGN_SYNONYMS_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_SMART_ASSIGN_SYNONYMS);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return structuredClone(DEFAULT_SMART_ASSIGN_SYNONYMS);
    return parsed
      .filter((g) => g && typeof g.groupId === 'string' && Array.isArray(g.words))
      .map((g) => ({
        groupId: g.groupId.trim(),
        label: String(g.label || g.groupId).trim(),
        words: [...new Set(g.words.map((w) => normalizeViAscii(w).trim()).filter(Boolean))],
      }));
  } catch {
    return structuredClone(DEFAULT_SMART_ASSIGN_SYNONYMS);
  }
}

export function saveSmartAssignSynonyms(groups) {
  const clean = (Array.isArray(groups) ? groups : [])
    .filter((g) => g && typeof g.groupId === 'string' && g.groupId.trim() && Array.isArray(g.words))
    .map((g) => ({
      groupId: g.groupId.trim(),
      label: String(g.label || g.groupId).trim(),
      words: [...new Set(g.words.map((w) => normalizeViAscii(w).trim()).filter(Boolean))],
    }));
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SMART_ASSIGN_SYNONYMS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // ignore storage quota errors
  }
  return clean;
}

export function resetSmartAssignSynonyms() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SMART_ASSIGN_SYNONYMS_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  return structuredClone(DEFAULT_SMART_ASSIGN_SYNONYMS);
}

export function loadAutoSmartAssignOnImport() {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(SMART_ASSIGN_AUTO_IMPORT_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAutoSmartAssignOnImport(enabled) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SMART_ASSIGN_AUTO_IMPORT_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    // ignore
  }
  return Boolean(enabled);
}

export function parseSynonymsFromText(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const groupId = normalizeViAscii(line.slice(0, colon)).replace(/[^a-z0-9_-]/g, '').trim();
    const words = line.slice(colon + 1).split(/[,;|]+/).map((w) => normalizeViAscii(w).trim()).filter(Boolean);
    if (groupId && words.length > 0) {
      out.push({ groupId, label: groupId, words: [...new Set(words)] });
    }
  }
  return out;
}

export function serializeSynonymsToText(groups) {
  return (groups || []).map((g) => `${g.groupId}: ${(g.words || []).join(', ')}`).join('\n');
}

export function extractBaseStem(name) {
  let clean = normalizeViAscii(name).replace(/\.[a-z0-9]+$/i, '');
  clean = clean.replace(/(?:[_-](?:basecolor|base|albedo|diffuse|diff|col|normal|norm|nrm|roughness|rough|rgh|metalness|metallic|metal|orm|ao|occlusion|emissive|emit|opacity|alpha|mask|mat|1k|2k|4k))+$/i, '');
  return clean.replace(/[_-]+$/, '');
}

export function tokenizeSemanticText(text, synonyms = DEFAULT_SMART_ASSIGN_SYNONYMS) {
  const normalized = normalizeViAscii(String(text || '').replace(/([a-z])([A-Z])/g, '$1 $2'));
  const rawTokens = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  const subjectTokens = [];
  for (const tok of rawTokens) {
    if (/^\d+$/.test(tok)) continue;
    if (CHANNEL_NOISE_WORDS.has(tok)) continue;
    subjectTokens.push(tok);
  }
  const conceptGroups = new Set();
  for (const g of synonyms) {
    for (const w of g.words || []) {
      const wn = normalizeViAscii(w);
      if (wn.includes(' ')) {
        if (normalized.includes(wn)) conceptGroups.add(g.groupId);
      } else if (rawTokens.includes(wn) || subjectTokens.includes(wn)) {
        conceptGroups.add(g.groupId);
      }
    }
  }
  return {
    normalized,
    rawTokens: [...new Set(rawTokens)],
    subjectTokens: [...new Set(subjectTokens)],
    conceptGroups,
  };
}

export function inferPbrChannelFromAsset(asset) {
  const usage = normalizeViAscii(asset?.usage || '');
  if (usage.includes('normal')) return 'normal';
  if (usage.includes('rough')) return 'roughness';
  if (usage.includes('metal')) return 'metalness';
  if (usage === 'ao') return 'ao';
  if (usage.includes('emissive')) return 'emissive';
  if (usage.includes('opacity') || usage.includes('alpha')) return 'opacity';
  const name = normalizeViAscii(asset?.name || '');
  if (/(_nrm|_norm|normal)/.test(name)) return 'normal';
  if (/(_rough|roughness)/.test(name)) return 'roughness';
  if (/(_metal|metallic|metalness)/.test(name)) return 'metalness';
  if (/(_ao|_occ|ambientocclusion)/.test(name)) return 'ao';
  if (/(_emissive|_emit)/.test(name)) return 'emissive';
  if (/(_opacity|_alpha|mask)/.test(name)) return 'opacity';
  return 'albedo';
}

function scoreTokenAndGroupMatch(assetTok, targetTok, synonyms) {
  if (!assetTok || !targetTok) return 0;
  let maxScore = 0;

  // Shared semantic concept group (e.g. EN 'stone' + VI 'da')
  let sharedGroups = 0;
  for (const g of assetTok.conceptGroups) {
    if (targetTok.conceptGroups.has(g)) sharedGroups += 1;
  }
  if (sharedGroups > 0) {
    maxScore = Math.max(maxScore, Math.min(0.95, 0.84 + (sharedGroups - 1) * 0.05));
  }

  // Exact subject token overlap
  const aSet = new Set(assetTok.subjectTokens);
  const tSet = new Set(targetTok.subjectTokens);
  let exactHits = 0;
  for (const t of tSet) {
    if (aSet.has(t)) exactHits += 1;
  }
  if (exactHits > 0) {
    const unionSize = Math.max(1, aSet.size + tSet.size - exactHits);
    const jaccard = exactHits / unionSize;
    maxScore = Math.max(maxScore, Math.min(0.96, 0.72 + jaccard * 0.24));
  }

  // Substring stem match for compound names
  if (maxScore < 0.65) {
    for (const a of assetTok.subjectTokens) {
      if (a.length < 3) continue;
      for (const b of targetTok.subjectTokens) {
        if (b.length < 3) continue;
        if (a.includes(b) || b.includes(a)) {
          maxScore = Math.max(maxScore, 0.68);
        }
      }
    }
  }
  void synonyms;
  return Math.round(maxScore * 1000) / 1000;
}

function scoreToConfidence(score) {
  if (score >= 0.8) return 'High';
  if (score >= 0.5) return 'Medium';
  return 'Low';
}

function classifySuggestion(candidates) {
  if (!candidates || candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const top = sorted[0];
  if (top.score < 0.5) return null;
  const second = sorted[1];
  const isTie = Boolean(second && Math.abs(top.score - second.score) < 0.05 && second.score >= 0.5);
  const tier = top.score >= 0.8 && !isTie ? 'auto' : 'ambiguous';
  return {
    ...top,
    confidence: scoreToConfidence(top.score),
    tier,
    isTie,
    checked: tier === 'auto' && !top.hasExisting,
    source: 'rule',
    alternatives: isTie || tier === 'ambiguous'
      ? sorted.slice(0, 4).map((c) => ({
          planKey: c.planKey,
          kind: c.kind,
          label: c.title,
          targetLabel: c.afterLabel,
          score: c.score,
          objectId: c.objectId,
          slotIndex: c.slotIndex,
          materialId: c.materialId,
          channel: c.channel,
          terrainId: c.terrainId,
          terrainSetId: c.terrainSetId,
          layerIndex: c.layerIndex,
          regionId: c.regionId,
        }))
      : [],
  };
}

export function computeSmartAssignPlan(worldState, {
  assetIds = null,
  synonyms = null,
  includeSky = true,
  includeAudio = true,
  includeMaterials = true,
  includeTerrain = true,
} = {}) {
  const syn = Array.isArray(synonyms) && synonyms.length ? synonyms : loadSmartAssignSynonyms();
  const allAssets = worldState.getAssets?.() || [];
  const targetFilter = Array.isArray(assetIds) && assetIds.length > 0 ? new Set(assetIds) : null;
  const candidateAssets = targetFilter
    ? allAssets.filter((a) => targetFilter.has(a.assetId))
    : allAssets.filter((a) => ['texture', 'audio', 'material'].includes(a.type));

  const objects = worldState.getObjects?.() || [];
  const grounds = objects.filter((o) => o.type === 'ground');
  const meshObjects = objects.filter((o) => o.type === 'object');
  const materials = worldState.getMaterials?.() || [];
  const terrains = worldState.getTerrains?.() || [];
  const terrainTileSets = worldState.getTerrainTileSets?.() || [];
  const regions = worldState.getRegions?.() || [];
  const env = worldState.getEnvironment?.() || {};

  const items = [];
  const unmatchedAssets = [];
  const skippedRules = [];

  for (const asset of candidateAssets) {
    if (asset.status === 'missing') continue;
    const assetTags = Array.isArray(asset.tags) ? asset.tags.join(' ') : '';
    const assetTok = tokenizeSemanticText(`${asset.name} ${assetTags} ${asset.usage || ''}`, syn);
    const assetStem = extractBaseStem(asset.name);

    // 1. Panorama Texture -> Sky
    if (includeSky && asset.type === 'texture' && asset.usage === 'Panorama (bầu trời)') {
      const currentSkyTex = env.sky?.textureAssetId || null;
      if (currentSkyTex === asset.assetId) {
        continue; // idempotent
      }
      const hasExisting = Boolean(currentSkyTex);
      const score = assetTok.conceptGroups.has('sky') ? 0.96 : 0.9;
      items.push({
        planKey: `sky:${asset.assetId}`,
        kind: 'sky',
        assetId: asset.assetId,
        assetName: asset.name,
        assetType: asset.type,
        rotation: 0,
        score,
        confidence: 'High',
        tier: 'auto',
        isTie: false,
        source: 'rule',
        hasExisting,
        checked: !hasExisting,
        title: `Environment Sky · ${currentSkyTex ? `thay ${currentSkyTex}` : 'Default'} → ${asset.name}`,
        beforeLabel: currentSkyTex || env.sky?.mode || 'procedural',
        afterLabel: `Sky Panorama (${asset.name})`,
        reason: hasExisting
          ? 'Sky đã có texture; bật Overwrite để thay thế.'
          : 'Texture có usage Panorama (bầu trời).',
        alternatives: [],
      });
      continue;
    }

    // 2. Audio Asset -> 3D Object Audio (SFX/Ambient) & Region Audio (Music/Ambient)
    if (includeAudio && asset.type === 'audio') {
      const audioClass = asset.importSettings?.class || 'SFX';
      if (audioClass === 'Music') {
        // Strictly block 3D spatial Object assignment; only check Regions if any exist
        if (regions.length > 0 && !regions.some((r) => r.audio?.assetId === asset.assetId)) {
          const regionCands = [];
          for (const reg of regions) {
            if (reg.audio?.assetId === asset.assetId) continue;
            const rTok = tokenizeSemanticText(reg.name, syn);
            const semantic = scoreTokenAndGroupMatch(assetTok, rTok, syn);
            const score = semantic > 0 ? semantic : (regions.length === 1 ? 0.62 : 0);
            if (score < 0.5) continue;
            regionCands.push({
              planKey: `region-audio:${asset.assetId}:${reg.regionId}`,
              kind: 'region-audio',
              assetId: asset.assetId,
              assetName: asset.name,
              assetType: asset.type,
              regionId: reg.regionId,
              score,
              hasExisting: Boolean(reg.audio?.assetId),
              title: `Region "${reg.name}" (Music) · ${reg.audio?.assetId || '∅'} → ${asset.name}`,
              beforeLabel: reg.audio?.assetId || '∅',
              afterLabel: `${reg.name} Ambient/Music`,
              reason: reg.audio?.assetId
                ? `Region "${reg.name}" đã có audio; bật Overwrite để thay.`
                : semantic >= 0.8
                  ? `Tên Music khớp ngữ nghĩa với Region "${reg.name}".`
                  : `Music hợp với Region "${reg.name}" (không gắn 3D Object).`,
            });
          }
          const picked = classifySuggestion(regionCands);
          if (picked) items.push(picked);
          else skippedRules.push({ assetId: asset.assetId, reason: 'Music không tương thích nguồn âm thanh 3D Object.' });
        } else {
          skippedRules.push({ assetId: asset.assetId, reason: 'Music chỉ gắn cho Region/World, không gắn 3D spatial Object.' });
        }
        continue;
      }

      const audioCands = [];
      for (const obj of meshObjects) {
        if (obj.audio?.assetId === asset.assetId) continue;
        const objAsset = obj.assetId ? worldState.getAsset?.(obj.assetId) : null;
        const objTok = tokenizeSemanticText(`${obj.name} ${(objAsset?.tags || []).join(' ')}`, syn);
        const s = scoreTokenAndGroupMatch(assetTok, objTok, syn);
        if (s < 0.5) continue;
        audioCands.push({
          planKey: `audio:${asset.assetId}:${obj.objectId}`,
          kind: 'audio',
          assetId: asset.assetId,
          assetName: asset.name,
          assetType: asset.type,
          objectId: obj.objectId,
          score: s,
          hasExisting: Boolean(obj.audio?.assetId),
          title: `${obj.name} Audio · ${obj.audio?.assetId || '∅'} → ${asset.name}`,
          beforeLabel: obj.audio?.assetId || '∅',
          afterLabel: `${obj.name} (${audioClass})`,
          reason: obj.audio?.assetId
            ? `${obj.name} đã có Audio; bật Overwrite để thay.`
            : s >= 0.8
              ? `Khớp ngữ nghĩa (EN/VI) giữa "${asset.name}" và "${obj.name}".`
              : `Khớp một phần giữa "${asset.name}" và "${obj.name}".`,
        });
      }

      if (audioCands.length > 0) {
        // Suggest top match or ambiguous cluster when competing targets tie
        const bestGroup = classifySuggestion(audioCands);
        if (bestGroup) {
          items.push(bestGroup);
        }
        // Also emit additional high-confidence (>=0.8) exact matches if multiple rocks/props share exact match and not tied ambiguously
        const sortedCands = [...audioCands].sort((a, b) => b.score - a.score);
        if (bestGroup && !bestGroup.isTie && bestGroup.tier === 'auto') {
          for (const extra of sortedCands.slice(1)) {
            if (extra.score >= 0.85) {
              items.push({
                ...extra,
                confidence: 'High',
                tier: 'auto',
                isTie: false,
                checked: !extra.hasExisting,
                source: 'rule',
                alternatives: [],
              });
            }
          }
        }
      } else if (audioClass === 'Ambient' && regions.length > 0) {
        const regCands = regions
          .filter((r) => r.audio?.assetId !== asset.assetId)
          .map((reg) => {
            const rTok = tokenizeSemanticText(reg.name, syn);
            const s = Math.max(0.55, scoreTokenAndGroupMatch(assetTok, rTok, syn));
            return {
              planKey: `region-audio:${asset.assetId}:${reg.regionId}`,
              kind: 'region-audio',
              assetId: asset.assetId,
              assetName: asset.name,
              assetType: asset.type,
              regionId: reg.regionId,
              score: s,
              hasExisting: Boolean(reg.audio?.assetId),
              title: `Region "${reg.name}" Ambient · ${reg.audio?.assetId || '∅'} → ${asset.name}`,
              beforeLabel: reg.audio?.assetId || '∅',
              afterLabel: `${reg.name} Ambient`,
              reason: `Âm thanh Ambient phù hợp cho Region "${reg.name}".`,
            };
          });
        const picked = classifySuggestion(regCands);
        if (picked) items.push(picked);
      } else {
        unmatchedAssets.push({ assetId: asset.assetId, name: asset.name, type: asset.type, reason: 'Không có Object hoặc Region khớp tên/từ đồng nghĩa.' });
      }
      continue;
    }

    // 3. PBR Texture (non-panorama) -> Material Channel, Ground Texture, Terrain Layer, or Model Slot
    if (includeMaterials && asset.type === 'texture' && asset.usage !== 'Panorama (bầu trời)') {
      const channel = inferPbrChannelFromAsset(asset);
      const texCands = [];

      // 3a. Match onto an existing PBR Material missing this channel (e.g. Dirt_06_normal -> Dirt_06_base_Mat)
      for (const mat of materials) {
        const normMat = resolveMaterialRecord(worldState, mat.materialId);
        const existingTexId = normMat?.maps?.[channel]?.textureAssetId || null;
        if (existingTexId === asset.assetId) continue;
        const matStem = extractBaseStem(mat.name);
        let score = 0;
        if (assetStem && matStem && (assetStem === matStem || matStem.includes(assetStem) || assetStem.includes(matStem))) {
          score = 0.94;
        } else {
          const matTok = tokenizeSemanticText(mat.name, syn);
          score = scoreTokenAndGroupMatch(assetTok, matTok, syn) * 0.95;
        }
        if (score >= 0.5) {
          texCands.push({
            planKey: `mat-chan:${asset.assetId}:${mat.materialId}:${channel}`,
            kind: 'material-channel',
            assetId: asset.assetId,
            assetName: asset.name,
            assetType: asset.type,
            materialId: mat.materialId,
            channel,
            score,
            hasExisting: Boolean(existingTexId),
            title: `Material "${mat.name}" [${channel}] · ${existingTexId || '∅'} → ${asset.name}`,
            beforeLabel: existingTexId || '∅',
            afterLabel: `${mat.name}.${channel}`,
            reason: assetStem === matStem
              ? `Khớp bộ Texture "${assetStem}" cho kênh ${channel}.`
              : `Khớp ngữ nghĩa với Material "${mat.name}" (${channel}).`,
          });
        }
      }

      // 3b. Albedo texture -> Procedural Ground
      if (channel === 'albedo') {
        for (const g of grounds) {
          const curMatId = g.generator?.params?.materialId || null;
          const curMat = curMatId ? resolveMaterialRecord(worldState, curMatId) : null;
          if (curMat?.maps?.albedo?.textureAssetId === asset.assetId) continue;
          const gPreset = String(g.generator?.params?.preset || '');
          const gTok = tokenizeSemanticText(`${g.name} ${gPreset}`, syn);
          const semScore = scoreTokenAndGroupMatch(assetTok, gTok, syn);
          // Even if semantic preset doesn't match strongly, a single Ground with preset soil/grass vs texture offers an ambiguous 0.58 candidate
          const score = semScore >= 0.5 ? Math.min(0.95, semScore + 0.04) : (grounds.length === 1 && !curMatId ? 0.58 : 0);
          if (score >= 0.5) {
            texCands.push({
              planKey: `ground-tex:${asset.assetId}:${g.objectId}`,
              kind: 'ground-texture',
              assetId: asset.assetId,
              assetName: asset.name,
              assetType: asset.type,
              objectId: g.objectId,
              score,
              hasExisting: Boolean(curMatId),
              title: `${g.name} Material · ${curMat?.name || gPreset || 'Preset'} → ${asset.name}`,
              beforeLabel: curMat?.name || `Preset (${gPreset || 'default'})`,
              afterLabel: `${g.name} PBR (${asset.name})`,
              reason: semScore >= 0.8
                ? `Texture "${asset.name}" khớp chủ đề mặt đất (${gPreset || g.name}).`
                : `Đề xuất tạo Material từ "${asset.name}" áp lên ${g.name}.`,
            });
          }
        }
      }

      // 3c. Albedo texture -> Terrain / TerrainTileSet Layer (if terrains present)
      if (includeTerrain && channel === 'albedo') {
        for (const ts of terrainTileSets) {
          const curLayers = normalizeTerrainBlendLayers(ts.layers || []);
          const alreadyUsed = curLayers.some((l) => resolveMaterialRecord(worldState, l.materialId)?.maps?.albedo?.textureAssetId === asset.assetId);
          if (alreadyUsed || curLayers.length >= MAX_TERRAIN_BLEND_LAYERS) continue;
          const tsTok = tokenizeSemanticText(`${ts.name || ''} ${ts.palette || ''}`, syn);
          const semScore = scoreTokenAndGroupMatch(assetTok, tsTok, syn);
          const isTerrainTheme = assetTok.conceptGroups.has('grass') || assetTok.conceptGroups.has('dirt') || assetTok.conceptGroups.has('stone') || assetTok.conceptGroups.has('sand') || assetTok.conceptGroups.has('snow');
          const score = semScore >= 0.5 ? semScore : (isTerrainTheme ? 0.65 : 0);
          if (score >= 0.5) {
            texCands.push({
              planKey: `terrain-tex:${asset.assetId}:tileset:${ts.terrainSetId}`,
              kind: 'terrain-layer',
              assetId: asset.assetId,
              assetName: asset.name,
              assetType: asset.type,
              terrainSetId: ts.terrainSetId,
              layerIndex: curLayers.length,
              score,
              hasExisting: false,
              title: `TerrainTileSet "${ts.name || ts.terrainSetId}" Layer ${curLayers.length + 1} → ${asset.name}`,
              beforeLabel: `${curLayers.length}/4 layers`,
              afterLabel: `+Layer (${asset.name})`,
              reason: isTerrainTheme
                ? `Texture địa hình "${asset.name}" phù hợp thêm vào blend layer.`
                : `Khớp với palette TerrainTileSet "${ts.palette}".`,
            });
          }
        }
        for (const tr of terrains) {
          const curLayers = normalizeTerrainBlendLayers(tr.layers || []);
          const alreadyUsed = curLayers.some((l) => resolveMaterialRecord(worldState, l.materialId)?.maps?.albedo?.textureAssetId === asset.assetId);
          if (alreadyUsed || curLayers.length >= MAX_TERRAIN_BLEND_LAYERS) continue;
          const trTok = tokenizeSemanticText(tr.name, syn);
          const semScore = scoreTokenAndGroupMatch(assetTok, trTok, syn);
          const isTerrainTheme = assetTok.conceptGroups.has('grass') || assetTok.conceptGroups.has('dirt') || assetTok.conceptGroups.has('stone') || assetTok.conceptGroups.has('sand') || assetTok.conceptGroups.has('snow');
          const score = semScore >= 0.5 ? semScore : (isTerrainTheme ? 0.64 : 0);
          if (score >= 0.5) {
            texCands.push({
              planKey: `terrain-tex:${asset.assetId}:terrain:${tr.terrainId}`,
              kind: 'terrain-layer',
              assetId: asset.assetId,
              assetName: asset.name,
              assetType: asset.type,
              terrainId: tr.terrainId,
              layerIndex: curLayers.length,
              score,
              hasExisting: false,
              title: `Terrain "${tr.name}" Layer ${curLayers.length + 1} → ${asset.name}`,
              beforeLabel: `${curLayers.length}/4 layers`,
              afterLabel: `+Layer (${asset.name})`,
              reason: `Texture địa hình "${asset.name}" phù hợp làm lớp blend trên "${tr.name}".`,
            });
          }
        }
      }

      const picked = classifySuggestion(texCands);
      if (picked) items.push(picked);
      else unmatchedAssets.push({ assetId: asset.assetId, name: asset.name, type: asset.type, reason: 'Chưa có Material/Ground/Terrain khớp.' });
      continue;
    }

    // 4. Material Asset -> Ground, Terrain Layer, or Model Object Slot
    if (includeMaterials && asset.type === 'material') {
      const matId = asset.materialId || asset.assetId;
      const matCands = [];

      for (const g of grounds) {
        const curMatId = g.generator?.params?.materialId || null;
        if (curMatId === matId) continue;
        const gTok = tokenizeSemanticText(`${g.name} ${g.generator?.params?.preset || ''}`, syn);
        const s = scoreTokenAndGroupMatch(assetTok, gTok, syn);
        const score = s >= 0.5 ? s : (grounds.length === 1 && !curMatId ? 0.58 : 0);
        if (score >= 0.5) {
          matCands.push({
            planKey: `ground-mat:${matId}:${g.objectId}`,
            kind: 'ground-material',
            assetId: asset.assetId,
            assetName: asset.name,
            assetType: asset.type,
            materialId: matId,
            objectId: g.objectId,
            score,
            hasExisting: Boolean(curMatId),
            title: `${g.name} · ${curMatId || 'Preset'} → ${asset.name}`,
            beforeLabel: curMatId || 'Preset',
            afterLabel: `${g.name} (${asset.name})`,
            reason: s >= 0.8
              ? `Material "${asset.name}" khớp chủ đề ${g.name}.`
              : `Gợi ý áp Material "${asset.name}" lên ${g.name}.`,
          });
        }
      }

      if (includeTerrain) {
        for (const ts of terrainTileSets) {
          const curLayers = normalizeTerrainBlendLayers(ts.layers || []);
          if (curLayers.some((l) => l.materialId === matId) || curLayers.length >= MAX_TERRAIN_BLEND_LAYERS) continue;
          const tsTok = tokenizeSemanticText(`${ts.name || ''} ${ts.palette || ''}`, syn);
          const s = scoreTokenAndGroupMatch(assetTok, tsTok, syn);
          const terrainTheme = assetTok.conceptGroups.has('grass') || assetTok.conceptGroups.has('dirt') || assetTok.conceptGroups.has('stone') || assetTok.conceptGroups.has('sand') || assetTok.conceptGroups.has('snow');
          const score = s >= 0.5 ? s : (terrainTheme ? 0.68 : 0);
          if (score >= 0.5) {
            matCands.push({
              planKey: `terrain-mat:${matId}:tileset:${ts.terrainSetId}`,
              kind: 'terrain-layer',
              assetId: asset.assetId,
              assetName: asset.name,
              assetType: asset.type,
              materialId: matId,
              terrainSetId: ts.terrainSetId,
              layerIndex: curLayers.length,
              score,
              hasExisting: false,
              title: `TerrainTileSet "${ts.name || ts.terrainSetId}" Layer ${curLayers.length + 1} → ${asset.name}`,
              beforeLabel: `${curLayers.length}/4 layers`,
              afterLabel: `+Layer (${asset.name})`,
              reason: `Material "${asset.name}" phù hợp thêm vào TerrainTileSet.`,
            });
          }
        }
        for (const tr of terrains) {
          const curLayers = normalizeTerrainBlendLayers(tr.layers || []);
          if (curLayers.some((l) => l.materialId === matId) || curLayers.length >= MAX_TERRAIN_BLEND_LAYERS) continue;
          const trTok = tokenizeSemanticText(tr.name, syn);
          const s = scoreTokenAndGroupMatch(assetTok, trTok, syn);
          const terrainTheme = assetTok.conceptGroups.has('grass') || assetTok.conceptGroups.has('dirt') || assetTok.conceptGroups.has('stone') || assetTok.conceptGroups.has('sand') || assetTok.conceptGroups.has('snow');
          const score = s >= 0.5 ? s : (terrainTheme ? 0.66 : 0);
          if (score >= 0.5) {
            matCands.push({
              planKey: `terrain-mat:${matId}:terrain:${tr.terrainId}`,
              kind: 'terrain-layer',
              assetId: asset.assetId,
              assetName: asset.name,
              assetType: asset.type,
              materialId: matId,
              terrainId: tr.terrainId,
              layerIndex: curLayers.length,
              score,
              hasExisting: false,
              title: `Terrain "${tr.name}" Layer ${curLayers.length + 1} → ${asset.name}`,
              beforeLabel: `${curLayers.length}/4 layers`,
              afterLabel: `+Layer (${asset.name})`,
              reason: `Material "${asset.name}" phù hợp làm layer Terrain.`,
            });
          }
        }
      }

      for (const obj of meshObjects) {
        const modelAsset = obj.assetId ? worldState.getAsset?.(obj.assetId) : null;
        const slots = Array.isArray(modelAsset?.materialSlots) && modelAsset.materialSlots.length > 0
          ? modelAsset.materialSlots
          : [{ slotIndex: 0, name: obj.name }];
        for (const slot of slots) {
          const slotIdx = Number.isInteger(slot.slotIndex) ? slot.slotIndex : 0;
          const currentSlotMat = obj.materialSlots?.[slotIdx] ?? obj.materialSlots?.[String(slotIdx)] ?? obj.materialRef ?? null;
          if (currentSlotMat === matId) continue;
          const targetTok = tokenizeSemanticText(`${obj.name} ${slot.name || ''}`, syn);
          const s = scoreTokenAndGroupMatch(assetTok, targetTok, syn);
          if (s >= 0.5) {
            matCands.push({
              planKey: `obj-slot:${matId}:${obj.objectId}:${slotIdx}`,
              kind: 'object-slot',
              assetId: asset.assetId,
              assetName: asset.name,
              assetType: asset.type,
              materialId: matId,
              objectId: obj.objectId,
              slotIndex: slotIdx,
              score: s,
              hasExisting: Boolean(currentSlotMat),
              title: `${obj.name} [Slot ${slotIdx}: ${slot.name || slotIdx}] · ${currentSlotMat || 'Default'} → ${asset.name}`,
              beforeLabel: currentSlotMat || 'Default',
              afterLabel: `${obj.name}[${slotIdx}] (${asset.name})`,
              reason: s >= 0.8
                ? `Material "${asset.name}" khớp slot "${slot.name || obj.name}".`
                : `Khớp ngữ nghĩa một phần với ${obj.name}[${slotIdx}].`,
            });
          }
        }
      }

      const picked = classifySuggestion(matCands);
      if (picked) items.push(picked);
      else unmatchedAssets.push({ assetId: asset.assetId, name: asset.name, type: asset.type, reason: 'Chưa có Ground/Terrain/Model slot khớp Material.' });
    }
  }

  const autoItems = items.filter((i) => i.tier === 'auto');
  const ambiguousItems = items.filter((i) => i.tier === 'ambiguous');

  return {
    items,
    autoItems,
    ambiguousItems,
    unmatchedAssets,
    skippedRules,
    stats: {
      scannedAssets: candidateAssets.length,
      total: items.length,
      autoCount: autoItems.length,
      ambiguousCount: ambiguousItems.length,
      unmatchedCount: unmatchedAssets.length,
    },
  };
}
