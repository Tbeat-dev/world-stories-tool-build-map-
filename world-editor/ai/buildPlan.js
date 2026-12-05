/**
 * Phase 5: Build Plan Schema Validator & Sanitizer
 * AI only proposes JSON Build Plans; the app validates limits, types, bounds,
 * assetIds, and security rules before preview or execution.
 */

import {
  GENERATOR_GROUPS,
  GENERATOR_REGISTRY,
  MAX_PRIMITIVES_PER_APPLY,
  MAX_TERRAINS_PER_ZONE,
  enforceTriangleBudget,
  isGeneratorTypeAllowed,
  normalizeSmartGenerateConfig,
  validateGeneratorOp,
} from './generators/registry.js';

export const MAX_PLAN_OPS = 40;
export const MAX_APPLY_OBJECTS = 500;
export const MAX_AI_OBJECT_NAME_LEN = 60;

export const SUPPORTED_OPS = new Set([
  'place',
  'scatter',
  'line',
  'grid',
  'ring',
  'modular_building',
  'set_material',
  'add_light',
  'add_spawn',
  'add_trigger',
  'generate',
]);

export const OBJECT_OPS = new Set(['place', 'scatter', 'line', 'grid', 'ring']);
export const ENTITY_OPS = new Set(['add_light', 'add_spawn', 'add_trigger']);
export const TARGET_MODES = new Set(['new_zone', 'add_to_zone', 'replace_zone', 'add_to_area', 'replace_area']);

const SUSPICIOUS_PATTERNS = [
  /<script[\s>]/i,
  /<\/script>/i,
  /\bon(click|error|load|mouseover)\s*=/i,
  /javascript\s*:/i,
  /\beval\s*\(/i,
  /new\s+Function\s*\(/i,
  /\brequire\s*\(\s*['"]/i,
  /\bprocess\.(exit|env)\b/i,
  /\bdocument\.(cookie|write)\b/i,
  /\bwindow\.location\b/i,
];

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFiniteVec3(v) {
  return Array.isArray(v) && v.length === 3 && v.every(isFiniteNum);
}

function isFiniteVec2(v) {
  return Array.isArray(v) && v.length === 2 && v.every(isFiniteNum);
}

export function sanitizeObjectName(raw, fallback = 'AI_Object') {
  const cleaned = String(raw || '')
    .replace(/[<>\r\n\t\0]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleaned || fallback;
  return base.length > MAX_AI_OBJECT_NAME_LEN
    ? base.slice(0, MAX_AI_OBJECT_NAME_LEN).trim()
    : base;
}

export function hasSuspiciousCodeContent(value) {
  const visit = (node) => {
    if (typeof node === 'string') {
      return SUSPICIOUS_PATTERNS.some((re) => re.test(node));
    }
    if (Array.isArray(node)) {
      return node.some(visit);
    }
    if (node && typeof node === 'object') {
      for (const key of Object.keys(node)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          if (Object.prototype.hasOwnProperty.call(node, key)) return true;
        }
        if (visit(node[key])) return true;
      }
    }
    return false;
  };
  return visit(value);
}

function normalizeRegion(region) {
  if (!region || typeof region !== 'object') return null;
  const rawType = String(region.type || '').trim().toLowerCase();
  let normType = rawType;
  if (['box', 'square', 'rectangle', 'aabb'].includes(rawType)) normType = 'rect';
  else if (['sphere', 'disk', 'disc', 'round'].includes(rawType)) normType = 'circle';

  let center = region.center;
  if (Array.isArray(center) && center.length === 3 && center.every(isFiniteNum)) {
    center = [center[0], center[2]];
  }
  if (!isFiniteVec2(center)) return null;

  if (normType === 'rect') {
    let size = region.size;
    if (isFiniteNum(size) && size > 0) size = [size, size];
    if (!isFiniteVec2(size) || size[0] <= 0 || size[1] <= 0) return null;
    return { type: 'rect', center: [...center], size: [...size] };
  }
  if (normType === 'circle') {
    const r = Number(region.radius);
    if (!Number.isFinite(r) || r <= 0) return null;
    return { type: 'circle', center: [...center], radius: r };
  }
  return null;
}

function validateRegion(region, label, errors) {
  const norm = normalizeRegion(region);
  if (norm) return norm;
  errors.push(`${label}: region phải là "rect" (center + size) hoặc "circle" (center + radius).`);
  return null;
}

export function validateBuildPlan(
  rawPlan,
  {
    worldState = null,
    assets = null,
    targetMode = null,
    targetZoneId = null,
    targetBounds = null,
    targetArea = null,
    smartGenerate = null,
  } = {}
) {
  const errors = [];
  const warnings = [];

  if (!rawPlan || typeof rawPlan !== 'object' || Array.isArray(rawPlan)) {
    return {
      valid: false,
      errors: ['Build Plan phải là một JSON object hợp lệ.'],
      warnings,
      normalizedPlan: null,
      validOps: [],
      skippedOps: [],
      unknownAssetIds: [],
    };
  }

  if (hasSuspiciousCodeContent(rawPlan)) {
    return {
      valid: false,
      errors: ['Build Plan bị từ chối: phát hiện chuỗi nghi ngờ mã thực thi hoặc script không an toàn.'],
      warnings,
      normalizedPlan: null,
      validOps: [],
      skippedOps: [],
      unknownAssetIds: [],
    };
  }

  const assetList = assets || (worldState ? worldState.getAssets() : []);
  const assetMap = new Map(assetList.map((a) => [a.assetId, a]));

  if (!Array.isArray(rawPlan.ops)) {
    errors.push('Build Plan thiếu mảng ops.');
  } else if (rawPlan.ops.length === 0) {
    errors.push('Build Plan phải có ít nhất 1 op.');
  } else if (rawPlan.ops.length > MAX_PLAN_OPS) {
    errors.push(`Build Plan vượt quá giới hạn tối đa ${MAX_PLAN_OPS} op (hiện có ${rawPlan.ops.length}).`);
  }

  const rawTarget = rawPlan.target && typeof rawPlan.target === 'object' ? rawPlan.target : {};
  const resolvedMode = targetMode || rawTarget.mode || 'new_zone';
  if (!TARGET_MODES.has(resolvedMode)) {
    errors.push(`Chế độ target.mode không hợp lệ: "${resolvedMode}".`);
  }

  let resolvedBounds = targetBounds || rawTarget.bounds;
  if ((resolvedMode === 'add_to_area' || resolvedMode === 'replace_area') &&
      (!worldState?.isOpenWorld || !targetArea && !rawTarget.area)) {
    errors.push('AI Target Area requires a schema v2 world and a selected target area.');
  }
  if (worldState && (resolvedMode === 'add_to_zone' || resolvedMode === 'replace_zone')) {
    const zId = targetZoneId || rawTarget.zoneId || worldState.getActiveZoneId();
    const z = worldState.getZone(zId);
    if (!z) {
      errors.push(`Zone đích "${zId}" không tồn tại trong WorldState.`);
    } else if (!resolvedBounds) {
      resolvedBounds = z.bounds;
    }
  }
  if (!resolvedBounds) {
    resolvedBounds = { min: [-50, 0, -50], max: [50, 50, 50] };
  }

  if (
    !resolvedBounds ||
    !isFiniteVec3(resolvedBounds.min) ||
    !isFiniteVec3(resolvedBounds.max) ||
    resolvedBounds.min[0] >= resolvedBounds.max[0] ||
    resolvedBounds.min[1] >= resolvedBounds.max[1] ||
    resolvedBounds.min[2] >= resolvedBounds.max[2]
  ) {
    errors.push('target.bounds không hợp lệ (min phải nhỏ hơn max trên cả 3 trục).');
  }

  const seed = Number.isFinite(rawPlan.seed)
    ? Math.floor(Math.abs(rawPlan.seed)) >>> 0
    : 12345;

  const validOps = [];
  const skippedOps = [];
  const unknownAssetIds = [];
  let terrainGenCount = 0;
  let primitiveGenCount = 0;
  const sgConfig = smartGenerate ? normalizeSmartGenerateConfig(smartGenerate) : null;

  if (Array.isArray(rawPlan.ops) && rawPlan.ops.length <= MAX_PLAN_OPS) {
    for (let i = 0; i < rawPlan.ops.length; i += 1) {
      const op = rawPlan.ops[i];
      const label = `Op #${i + 1}`;
      if (!op || typeof op !== 'object' || typeof op.op !== 'string') {
        skippedOps.push({ index: i, reason: 'Thiếu trường op hợp lệ' });
        warnings.push(`${label}: cấu trúc op không hợp lệ nên đã bỏ qua.`);
        continue;
      }

      if (!SUPPORTED_OPS.has(op.op)) {
        skippedOps.push({ index: i, op: op.op, reason: 'Op không được hỗ trợ' });
        warnings.push(`${label}: op "${op.op}" không được hỗ trợ nên đã bỏ qua.`);
        continue;
      }

      if (OBJECT_OPS.has(op.op)) {
        if (typeof op.assetId !== 'string' || !assetMap.has(op.assetId)) {
          const badId = String(op.assetId || '');
          unknownAssetIds.push(badId);
          skippedOps.push({ index: i, op: op.op, assetId: badId, reason: 'assetId lạ' });
          warnings.push(`${label} (${op.op}): assetId "${badId}" không tồn tại trong Asset Library nên đã bỏ qua.`);
          continue;
        }
      }

      const opErrors = [];
      if (op.op === 'place') {
        if (!isFiniteVec3(op.position)) {
          opErrors.push(`${label} (place): position phải gồm 3 số hữu hạn.`);
        }
        const rotation = isFiniteNum(op.rotation) ? [0, op.rotation, 0] : op.rotation;
        if (rotation !== undefined && !isFiniteVec3(rotation)) {
          opErrors.push(`${label} (place): rotation phải gồm 3 số hữu hạn.`);
        }
        const scale = isFiniteNum(op.scale) && op.scale > 0 ? [op.scale, op.scale, op.scale] : op.scale;
        if (scale !== undefined && (!isFiniteVec3(scale) || scale.some((s) => s <= 0))) {
          opErrors.push(`${label} (place): scale phải gồm 3 số > 0.`);
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        validOps.push({
          ...op,
          rotation,
          scale,
          name: op.name ? sanitizeObjectName(op.name) : undefined,
        });
      } else if (op.op === 'scatter') {
        const normRegion = validateRegion(op.region, `${label} (scatter)`, opErrors);
        const count = Number.isInteger(op.count) ? op.count : Number.isFinite(op.count) ? Math.round(op.count) : 0;
        if (count <= 0) {
          opErrors.push(`${label} (scatter): count phải là số nguyên > 0.`);
        }
        if (op.minSpacing !== undefined && (!isFiniteNum(op.minSpacing) || op.minSpacing < 0)) {
          opErrors.push(`${label} (scatter): minSpacing phải >= 0.`);
        }
        if (op.scaleRange !== undefined) {
          if (
            !isFiniteVec2(op.scaleRange) ||
            op.scaleRange[0] <= 0 ||
            op.scaleRange[1] <= 0 ||
            op.scaleRange[0] > op.scaleRange[1]
          ) {
            opErrors.push(`${label} (scatter): scaleRange phải là [min, max] với min > 0 và min <= max.`);
          }
        }
        if (opErrors.length > 0 || !normRegion) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        // Tolerant avoid handling: normalize aliases & drop malformed avoid entries with warning instead of failing Plan
        const rawAvoidList = Array.isArray(op.avoid)
          ? op.avoid
          : op.avoid && typeof op.avoid === 'object'
          ? [op.avoid]
          : [];
        const cleanAvoid = [];
        for (let aIdx = 0; aIdx < rawAvoidList.length; aIdx += 1) {
          const normAv = normalizeRegion(rawAvoidList[aIdx]);
          if (normAv) {
            cleanAvoid.push(normAv);
          } else {
            warnings.push(`${label} avoid[${aIdx}]: region.type không hợp lệ nên đã bỏ qua vùng tránh này.`);
          }
        }
        validOps.push({
          ...op,
          count,
          region: normRegion,
          avoid: cleanAvoid,
        });
      } else if (op.op === 'line') {
        if (!isFiniteVec3(op.from) || !isFiniteVec3(op.to)) {
          opErrors.push(`${label} (line): from và to phải gồm 3 số hữu hạn.`);
        }
        if (!isFiniteNum(op.spacing) || op.spacing <= 0) {
          opErrors.push(`${label} (line): spacing phải là số > 0.`);
        }
        if (op.scale !== undefined && (!isFiniteVec3(op.scale) || op.scale.some((s) => s <= 0))) {
          opErrors.push(`${label} (line): scale phải > 0.`);
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'grid') {
        const origin = op.origin || op.center;
        if (!isFiniteVec3(origin)) {
          opErrors.push(`${label} (grid): origin/center phải gồm 3 số hữu hạn.`);
        }
        if (!Number.isInteger(op.rows) || op.rows <= 0 || !Number.isInteger(op.cols) || op.cols <= 0) {
          opErrors.push(`${label} (grid): rows và cols phải là số nguyên > 0.`);
        }
        if (!isFiniteVec2(op.spacing) || op.spacing[0] <= 0 || op.spacing[1] <= 0) {
          opErrors.push(`${label} (grid): spacing phải gồm 2 số > 0.`);
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'ring') {
        if (!isFiniteVec3(op.center)) {
          opErrors.push(`${label} (ring): center phải gồm 3 số hữu hạn.`);
        }
        if (!isFiniteNum(op.radius) || op.radius <= 0) {
          opErrors.push(`${label} (ring): radius phải > 0.`);
        }
        if (!Number.isInteger(op.count) || op.count <= 0) {
          opErrors.push(`${label} (ring): count phải là số nguyên > 0.`);
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'modular_building') {
        const rawParts = op.parts && typeof op.parts === 'object' ? op.parts : {};
        const validParts = {};
        for (const roleKey of ['wall', 'corner', 'door', 'window', 'floor', 'roof']) {
          const aid = rawParts[roleKey];
          if (typeof aid === 'string' && aid.trim()) {
            if (assetMap.has(aid)) {
              validParts[roleKey] = aid;
            } else {
              unknownAssetIds.push(aid);
              warnings.push(`${label} (modular_building): parts.${roleKey} "${aid}" không có trong Asset Library nên đã bỏ qua.`);
            }
          }
        }
        if (Object.keys(validParts).length === 0 && typeof op.assetId === 'string' && assetMap.has(op.assetId)) {
          validParts.wall = op.assetId;
        }
        if (Object.keys(validParts).length === 0) {
          skippedOps.push({ index: i, op: op.op, reason: 'Không có part assetId hợp lệ cho modular_building' });
          warnings.push(`${label} (modular_building): thiếu assetId hợp lệ trong parts.`);
          continue;
        }
        if (op.origin !== undefined && !isFiniteVec3(op.origin)) {
          opErrors.push(`${label} (modular_building): origin phải gồm 3 số hữu hạn.`);
        }
        if (op.moduleSize !== undefined && (!isFiniteVec3(op.moduleSize) || op.moduleSize.some((n) => n <= 0))) {
          opErrors.push(`${label} (modular_building): moduleSize phải gồm 3 số > 0.`);
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        const cols = Math.max(1, Math.min(12, Math.round(Number(op.cols) || 2)));
        const depthCols = Math.max(1, Math.min(12, Math.round(Number(op.depthCols) || 2)));
        const floors = Math.max(1, Math.min(6, Math.round(Number(op.floors) || 1)));
        const rotationY = isFiniteNum(op.rotationY) ? op.rotationY : 0;
        validOps.push({
          ...op,
          name: sanitizeObjectName(op.name || 'AI_Building', 'AI_Building'),
          tag: op.tag ? sanitizeObjectName(op.tag, 'Modular') : 'Modular',
          cols,
          depthCols,
          floors,
          rotationY,
          parts: validParts,
        });
      } else if (op.op === 'set_material') {
        const hasValidId =
          typeof op.materialId === 'string' &&
          op.materialId.trim() &&
          (!worldState || worldState.hasMaterial(op.materialId.trim()));
        const hasColor = typeof op.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(op.color.trim());
        if (op.materialId && !hasValidId && !hasColor) {
          opErrors.push(`${label} (set_material): materialId "${op.materialId}" không tồn tại và thiếu màu color #RRGGBB.`);
        }
        if (op.roughness !== undefined && (!isFiniteNum(op.roughness) || op.roughness < 0 || op.roughness > 1)) {
          opErrors.push(`${label} (set_material): roughness phải nằm trong [0, 1].`);
        }
        if (op.metalness !== undefined && (!isFiniteNum(op.metalness) || op.metalness < 0 || op.metalness > 1)) {
          opErrors.push(`${label} (set_material): metalness phải nằm trong [0, 1].`);
        }
        if (op.assetId !== undefined && typeof op.assetId === 'string' && op.assetId.trim() && !assetMap.has(op.assetId)) {
          unknownAssetIds.push(op.assetId);
          warnings.push(`${label} (set_material): assetId "${op.assetId}" không có trong Asset Library nên đã bỏ qua.`);
          continue;
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        validOps.push({
          op: 'set_material',
          materialId: hasValidId ? op.materialId.trim() : null,
          name: sanitizeObjectName(op.name || 'AI_Material', 'AI_Material'),
          color: hasColor ? op.color.trim().toLowerCase() : '#94a3b8',
          roughness: op.roughness !== undefined ? Number(op.roughness) : 0.65,
          metalness: op.metalness !== undefined ? Number(op.metalness) : 0.08,
          assetId: typeof op.assetId === 'string' && op.assetId.trim() ? op.assetId.trim() : null,
          role: typeof op.role === 'string' && op.role.trim() ? sanitizeObjectName(op.role.trim().toLowerCase(), '') : null,
          targetName:
            typeof (op.targetName || op.targetBuilding) === 'string' && (op.targetName || op.targetBuilding).trim()
              ? sanitizeObjectName(op.targetName || op.targetBuilding, '')
              : null,
          targets: Array.isArray(op.targets)
            ? op.targets.map((t) => sanitizeObjectName(t, '')).filter(Boolean)
            : [],
        });
      } else if (op.op === 'add_light') {
        const kind = op.kind || 'directional';
        if (!['directional', 'point', 'ambient'].includes(kind)) {
          opErrors.push(`${label} (add_light): kind "${kind}" không hợp lệ.`);
        }
        if (op.intensity !== undefined && (!isFiniteNum(op.intensity) || op.intensity < 0)) {
          opErrors.push(`${label} (add_light): intensity phải >= 0.`);
        }
        if (op.position !== undefined && !isFiniteVec3(op.position)) {
          opErrors.push(`${label} (add_light): position phải gồm 3 số hữu hạn.`);
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'add_spawn') {
        if (!isFiniteVec3(op.position)) {
          opErrors.push(`${label} (add_spawn): position phải gồm 3 số hữu hạn.`);
        }
        if (op.rotation !== undefined && !isFiniteVec3(op.rotation)) {
          opErrors.push(`${label} (add_spawn): rotation phải gồm 3 số hữu hạn.`);
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'add_trigger') {
        if (
          !op.bounds ||
          !isFiniteVec3(op.bounds.min) ||
          !isFiniteVec3(op.bounds.max) ||
          op.bounds.min[0] >= op.bounds.max[0] ||
          op.bounds.min[1] >= op.bounds.max[1] ||
          op.bounds.min[2] >= op.bounds.max[2]
        ) {
          opErrors.push(`${label} (add_trigger): bounds không hợp lệ.`);
        }
        if (opErrors.length > 0) {
          skippedOps.push({ index: i, op: op.op, reason: opErrors.join(' ') });
          warnings.push(...opErrors);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'generate') {
        const genType = String(op.generator || op.type || '').trim().toLowerCase();
        if (sgConfig && !sgConfig.enabled) {
          skippedOps.push({ index: i, op: 'generate', generator: genType, reason: 'Smart Generate đang tắt' });
          warnings.push(`${label} (generate:${genType}): Smart Generate đang tắt nên đã bỏ qua.`);
          continue;
        }
        if (!GENERATOR_REGISTRY[genType]) {
          skippedOps.push({ index: i, op: 'generate', generator: genType, reason: 'Generator không hỗ trợ' });
          warnings.push(`${label} (generate): bộ sinh "${genType}" không tồn tại nên đã bỏ qua.`);
          continue;
        }
        if (sgConfig && !isGeneratorTypeAllowed(genType, sgConfig)) {
          const grp = GENERATOR_GROUPS[GENERATOR_REGISTRY[genType].group];
          skippedOps.push({ index: i, op: 'generate', generator: genType, reason: 'Nhóm generator chưa bật' });
          warnings.push(
            `${label} (generate:${genType}): nhóm "${grp?.label || genType}" đang tắt nên đã bỏ qua.`
          );
          continue;
        }
        if (genType === 'terrain') {
          if (terrainGenCount >= MAX_TERRAINS_PER_ZONE) {
            skippedOps.push({ index: i, op: 'generate', generator: genType, reason: 'Vượt tối đa 2 Terrain mỗi Zone' });
            warnings.push(`${label} (generate:terrain): vượt giới hạn tối đa ${MAX_TERRAINS_PER_ZONE} Terrain mỗi Zone nên đã bỏ qua.`);
            continue;
          }
          terrainGenCount += 1;
        }
        if (genType === 'primitive') {
          if (primitiveGenCount >= MAX_PRIMITIVES_PER_APPLY) {
            skippedOps.push({ index: i, op: 'generate', generator: genType, reason: 'Vượt tối đa 200 Primitive' });
            warnings.push(`${label} (generate:primitive): vượt giới hạn ${MAX_PRIMITIVES_PER_APPLY} Primitive mỗi lần Apply nên đã bỏ qua.`);
            continue;
          }
          primitiveGenCount += 1;
        }

        const checked = validateGeneratorOp(op, op.seed ?? seed);
        if (!checked.ok) {
          skippedOps.push({ index: i, op: 'generate', generator: genType, reason: checked.error });
          warnings.push(`${label} (generate): ${checked.error}`);
          continue;
        }
        if (checked.warnings.length > 0) {
          warnings.push(...checked.warnings.map((w) => `${label}: ${w}`));
        }
        validOps.push({
          op: 'generate',
          generator: checked.generatorType,
          version: checked.version,
          seed: checked.seed,
          name: op.name ? sanitizeObjectName(op.name) : undefined,
          params: checked.params,
          snapTo: op.snapTo,
        });
      }
    }
  }

  const budgetCheck = enforceTriangleBudget(validOps);
  if (budgetCheck.warnings.length > 0) {
    warnings.push(...budgetCheck.warnings);
  }

  if (validOps.length === 0 && errors.length === 0) {
    errors.push(
      unknownAssetIds.length > 0
        ? `Build Plan bị từ chối: không có op hợp lệ (assetId lạ: ${unknownAssetIds.join(', ')}).`
        : 'Build Plan bị từ chối: không có op hợp lệ nào.'
    );
  }

  if ((resolvedMode === 'add_to_area' || resolvedMode === 'replace_area') &&
      validOps.some((op) => op.op === 'generate' && op.generator === 'environment')) {
    errors.push('AI Target Area cannot apply a world-wide Environment operation. Use a Region override instead.');
  }

  const rawMissing = Array.isArray(rawPlan.missing) ? rawPlan.missing : [];
  const missing = rawMissing
    .map((m) => {
      if (typeof m === 'string' && m.trim()) {
        return { what: sanitizeObjectName(m, ''), suggestion: '' };
      }
      if (m && typeof m === 'object' && m.what) {
        return {
          what: sanitizeObjectName(m.what, ''),
          suggestion: sanitizeObjectName(m.suggestion || '', ''),
        };
      }
      return null;
    })
    .filter((m) => m && m.what);

  const normalizedPlan = {
    planId: sanitizeObjectName(rawPlan.planId || `plan_${seed}`, `plan_${seed}`),
    summary: sanitizeObjectName(rawPlan.summary || 'Kế hoạch dựng World từ AI', 'AI Build Plan'),
    seed,
    target: {
      mode: resolvedMode,
      zoneId: targetZoneId || rawTarget.zoneId || null,
      area: targetArea || rawTarget.area || null,
      zoneName: sanitizeObjectName(rawTarget.zoneName || 'AI_Zone_01', 'AI_Zone_01'),
      bounds: {
        min: [...resolvedBounds.min],
        max: [...resolvedBounds.max],
      },
    },
    ops: validOps,
    missing,
    notes: Array.isArray(rawPlan.notes)
      ? rawPlan.notes.map((n) => sanitizeObjectName(n, '')).filter(Boolean)
      : [],
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalizedPlan,
    validOps,
    skippedOps,
    unknownAssetIds,
    totalGeneratedTriangles: budgetCheck.totalTriangles,
  };
}
