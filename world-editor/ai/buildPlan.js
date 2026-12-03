/**
 * Phase 5: Build Plan Schema Validator & Sanitizer
 * AI only proposes JSON Build Plans; the app validates limits, types, bounds,
 * assetIds, and security rules before preview or execution.
 */

export const MAX_PLAN_OPS = 40;
export const MAX_APPLY_OBJECTS = 500;
export const MAX_AI_OBJECT_NAME_LEN = 60;

export const SUPPORTED_OPS = new Set([
  'place',
  'scatter',
  'line',
  'grid',
  'ring',
  'add_light',
  'add_spawn',
  'add_trigger',
]);

export const OBJECT_OPS = new Set(['place', 'scatter', 'line', 'grid', 'ring']);
export const ENTITY_OPS = new Set(['add_light', 'add_spawn', 'add_trigger']);
export const TARGET_MODES = new Set(['new_zone', 'add_to_zone', 'replace_zone']);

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

function validateRegion(region, label, errors) {
  if (!region || typeof region !== 'object') {
    errors.push(`${label}: thiếu thông tin region.`);
    return false;
  }
  if (region.type === 'rect') {
    if (!isFiniteVec2(region.center)) {
      errors.push(`${label}: region.center phải gồm 2 số hữu hạn.`);
      return false;
    }
    if (!isFiniteVec2(region.size) || region.size[0] <= 0 || region.size[1] <= 0) {
      errors.push(`${label}: region.size phải gồm 2 số > 0.`);
      return false;
    }
    return true;
  }
  if (region.type === 'circle') {
    if (!isFiniteVec2(region.center)) {
      errors.push(`${label}: region.center phải gồm 2 số hữu hạn.`);
      return false;
    }
    if (!isFiniteNum(region.radius) || region.radius <= 0) {
      errors.push(`${label}: region.radius phải là số > 0.`);
      return false;
    }
    return true;
  }
  errors.push(`${label}: region.type phải là "rect" hoặc "circle".`);
  return false;
}

export function validateBuildPlan(
  rawPlan,
  { worldState = null, assets = null, targetMode = null, targetZoneId = null } = {}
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

  let resolvedBounds = rawTarget.bounds;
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

      if (op.op === 'place') {
        if (!isFiniteVec3(op.position)) {
          errors.push(`${label} (place): position phải gồm 3 số hữu hạn.`);
          continue;
        }
        if (op.rotation !== undefined && !isFiniteVec3(op.rotation)) {
          errors.push(`${label} (place): rotation phải gồm 3 số hữu hạn.`);
          continue;
        }
        if (op.scale !== undefined) {
          if (!isFiniteVec3(op.scale) || op.scale.some((s) => s <= 0)) {
            errors.push(`${label} (place): scale phải gồm 3 số > 0.`);
            continue;
          }
        }
        validOps.push({
          ...op,
          name: op.name ? sanitizeObjectName(op.name) : undefined,
        });
      } else if (op.op === 'scatter') {
        if (!validateRegion(op.region, `${label} (scatter)`, errors)) continue;
        if (!Number.isInteger(op.count) || op.count <= 0) {
          errors.push(`${label} (scatter): count phải là số nguyên > 0.`);
          continue;
        }
        if (op.minSpacing !== undefined && (!isFiniteNum(op.minSpacing) || op.minSpacing < 0)) {
          errors.push(`${label} (scatter): minSpacing phải >= 0.`);
          continue;
        }
        if (op.scaleRange !== undefined) {
          if (
            !isFiniteVec2(op.scaleRange) ||
            op.scaleRange[0] <= 0 ||
            op.scaleRange[1] <= 0 ||
            op.scaleRange[0] > op.scaleRange[1]
          ) {
            errors.push(`${label} (scatter): scaleRange phải là [min, max] với min > 0 và min <= max.`);
            continue;
          }
        }
        if (Array.isArray(op.avoid)) {
          let avoidOk = true;
          for (let aIdx = 0; aIdx < op.avoid.length; aIdx += 1) {
            if (!validateRegion(op.avoid[aIdx], `${label} avoid[${aIdx}]`, errors)) {
              avoidOk = false;
            }
          }
          if (!avoidOk) continue;
        }
        validOps.push(op);
      } else if (op.op === 'line') {
        if (!isFiniteVec3(op.from) || !isFiniteVec3(op.to)) {
          errors.push(`${label} (line): from và to phải gồm 3 số hữu hạn.`);
          continue;
        }
        if (!isFiniteNum(op.spacing) || op.spacing <= 0) {
          errors.push(`${label} (line): spacing phải là số > 0.`);
          continue;
        }
        if (op.scale !== undefined && (!isFiniteVec3(op.scale) || op.scale.some((s) => s <= 0))) {
          errors.push(`${label} (line): scale phải > 0.`);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'grid') {
        const origin = op.origin || op.center;
        if (!isFiniteVec3(origin)) {
          errors.push(`${label} (grid): origin/center phải gồm 3 số hữu hạn.`);
          continue;
        }
        if (!Number.isInteger(op.rows) || op.rows <= 0 || !Number.isInteger(op.cols) || op.cols <= 0) {
          errors.push(`${label} (grid): rows và cols phải là số nguyên > 0.`);
          continue;
        }
        if (!isFiniteVec2(op.spacing) || op.spacing[0] <= 0 || op.spacing[1] <= 0) {
          errors.push(`${label} (grid): spacing phải gồm 2 số > 0.`);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'ring') {
        if (!isFiniteVec3(op.center)) {
          errors.push(`${label} (ring): center phải gồm 3 số hữu hạn.`);
          continue;
        }
        if (!isFiniteNum(op.radius) || op.radius <= 0) {
          errors.push(`${label} (ring): radius phải > 0.`);
          continue;
        }
        if (!Number.isInteger(op.count) || op.count <= 0) {
          errors.push(`${label} (ring): count phải là số nguyên > 0.`);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'add_light') {
        const kind = op.kind || 'directional';
        if (!['directional', 'point', 'ambient'].includes(kind)) {
          errors.push(`${label} (add_light): kind "${kind}" không hợp lệ.`);
          continue;
        }
        if (op.intensity !== undefined && (!isFiniteNum(op.intensity) || op.intensity < 0)) {
          errors.push(`${label} (add_light): intensity phải >= 0.`);
          continue;
        }
        if (op.position !== undefined && !isFiniteVec3(op.position)) {
          errors.push(`${label} (add_light): position phải gồm 3 số hữu hạn.`);
          continue;
        }
        validOps.push(op);
      } else if (op.op === 'add_spawn') {
        if (!isFiniteVec3(op.position)) {
          errors.push(`${label} (add_spawn): position phải gồm 3 số hữu hạn.`);
          continue;
        }
        if (op.rotation !== undefined && !isFiniteVec3(op.rotation)) {
          errors.push(`${label} (add_spawn): rotation phải gồm 3 số hữu hạn.`);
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
          errors.push(`${label} (add_trigger): bounds không hợp lệ.`);
          continue;
        }
        validOps.push(op);
      }
    }
  }

  if (validOps.length === 0 && errors.length === 0) {
    errors.push(
      unknownAssetIds.length > 0
        ? `Build Plan bị từ chối: không có op hợp lệ (assetId lạ: ${unknownAssetIds.join(', ')}).`
        : 'Build Plan bị từ chối: không có op hợp lệ nào.'
    );
  }

  const normalizedPlan = {
    planId: sanitizeObjectName(rawPlan.planId || `plan_${seed}`, `plan_${seed}`),
    summary: sanitizeObjectName(rawPlan.summary || 'Kế hoạch dựng World từ AI', 'AI Build Plan'),
    seed,
    target: {
      mode: resolvedMode,
      zoneId: targetZoneId || rawTarget.zoneId || null,
      zoneName: sanitizeObjectName(rawTarget.zoneName || 'AI_Zone_01', 'AI_Zone_01'),
      bounds: {
        min: [...resolvedBounds.min],
        max: [...resolvedBounds.max],
      },
    },
    ops: validOps,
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
  };
}
