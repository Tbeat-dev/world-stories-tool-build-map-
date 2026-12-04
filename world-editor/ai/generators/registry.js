/**
 * Generator Registry, LLM Catalog Formatter, Budget Enforcement & Geometry Cache
 * Phase 5 Smart Generate — strictly sandboxed (no eval/Function/fetch).
 */

import * as groundGen from './ground.js';
import * as terrainGen from './terrain.js';
import * as waterGen from './water.js';
import * as pathGen from './path.js';
import * as primitiveGen from './primitive.js';
import * as environmentGen from './environment.js';
import { hashParams } from './noise.js';

export const MAX_GENERATED_TRIANGLES_BUDGET = 500000;
export const MAX_TERRAINS_PER_ZONE = 2;
export const MAX_PRIMITIVES_PER_APPLY = 200;

export const GENERATOR_GROUPS = {
  terrain_ground: {
    id: 'terrain_ground',
    label: 'Mặt đất / Địa hình',
    types: ['ground', 'terrain'],
    defaultEnabled: true,
  },
  environment: {
    id: 'environment',
    label: 'Môi trường (trời, sương, ánh sáng)',
    types: ['environment'],
    defaultEnabled: true,
  },
  water: {
    id: 'water',
    label: 'Nước',
    types: ['water'],
    defaultEnabled: false,
  },
  path: {
    id: 'path',
    label: 'Đường / lối mòn',
    types: ['path'],
    defaultEnabled: false,
  },
  primitive: {
    id: 'primitive',
    label: 'Khối cơ bản (hộp, trụ, nón, cầu)',
    types: ['primitive'],
    defaultEnabled: false,
  },
};

export const DEFAULT_SMART_GENERATE_CONFIG = {
  enabled: true,
  groups: {
    terrain_ground: true,
    environment: true,
    water: false,
    path: false,
    primitive: false,
  },
};

export const GENERATOR_REGISTRY = {
  ground: {
    type: 'ground',
    group: 'terrain_ground',
    version: groundGen.schema.version,
    schema: groundGen.schema,
    validate: groundGen.validate,
    build: groundGen.build,
    estimateCost: groundGen.estimateCost,
  },
  terrain: {
    type: 'terrain',
    group: 'terrain_ground',
    version: terrainGen.schema.version,
    schema: terrainGen.schema,
    validate: terrainGen.validate,
    build: terrainGen.build,
    estimateCost: terrainGen.estimateCost,
  },
  water: {
    type: 'water',
    group: 'water',
    version: waterGen.schema.version,
    schema: waterGen.schema,
    validate: waterGen.validate,
    build: waterGen.build,
    estimateCost: waterGen.estimateCost,
  },
  path: {
    type: 'path',
    group: 'path',
    version: pathGen.schema.version,
    schema: pathGen.schema,
    validate: pathGen.validate,
    build: pathGen.build,
    estimateCost: pathGen.estimateCost,
  },
  primitive: {
    type: 'primitive',
    group: 'primitive',
    version: primitiveGen.schema.version,
    schema: primitiveGen.schema,
    validate: primitiveGen.validate,
    build: primitiveGen.build,
    estimateCost: primitiveGen.estimateCost,
  },
  environment: {
    type: 'environment',
    group: 'environment',
    version: environmentGen.schema.version,
    schema: environmentGen.schema,
    validate: environmentGen.validate,
    build: environmentGen.build,
    estimateCost: environmentGen.estimateCost,
  },
};

export function normalizeSmartGenerateConfig(rawConfig = null) {
  if (!rawConfig || typeof rawConfig !== 'object') {
    return {
      enabled: DEFAULT_SMART_GENERATE_CONFIG.enabled,
      groups: { ...DEFAULT_SMART_GENERATE_CONFIG.groups },
    };
  }
  const enabled =
    rawConfig.enabled === undefined ? DEFAULT_SMART_GENERATE_CONFIG.enabled : Boolean(rawConfig.enabled);
  const srcGroups = rawConfig.groups && typeof rawConfig.groups === 'object' ? rawConfig.groups : {};
  const groups = {};
  for (const [k, def] of Object.entries(DEFAULT_SMART_GENERATE_CONFIG.groups)) {
    groups[k] = srcGroups[k] === undefined ? def : Boolean(srcGroups[k]);
  }
  return { enabled, groups };
}

export function isGeneratorTypeAllowed(generatorType, smartGenerateConfig = null) {
  const entry = GENERATOR_REGISTRY[generatorType];
  if (!entry) return false;
  const cfg = normalizeSmartGenerateConfig(smartGenerateConfig);
  if (!cfg.enabled) return false;
  return Boolean(cfg.groups[entry.group]);
}

export function getAllowedGeneratorTypes(smartGenerateConfig = null) {
  const cfg = normalizeSmartGenerateConfig(smartGenerateConfig);
  if (!cfg.enabled) return [];
  return Object.keys(GENERATOR_REGISTRY).filter((t) => cfg.groups[GENERATOR_REGISTRY[t].group]);
}

export function validateGeneratorOp(rawOp, fallbackSeed = 12345) {
  const genType = String(rawOp?.generator || rawOp?.type || '').trim().toLowerCase();
  const entry = GENERATOR_REGISTRY[genType];
  if (!entry) {
    return { ok: false, error: `Generator "${genType}" không được hỗ trợ.` };
  }
  const seed = Math.floor(Math.abs(Number(rawOp?.seed ?? rawOp?.params?.seed ?? fallbackSeed))) || 12345;
  const { params, warnings } = entry.validate(rawOp?.params || rawOp || {}, seed);
  const cost = entry.estimateCost(params);
  return {
    ok: true,
    generatorType: genType,
    version: entry.version,
    seed,
    params,
    warnings,
    cost,
  };
}

export function getDefaultGeneratorParams(genType, overrides = {}, seed = 12345) {
  const entry = GENERATOR_REGISTRY[genType];
  if (!entry) {
    throw new Error(`Generator "${genType}" không tồn tại.`);
  }
  const { params } = entry.validate(overrides, seed);
  return {
    type: genType,
    version: entry.version,
    seed: params.seed ?? seed,
    params,
  };
}

/**
 * Compact schema catalog (< 1500 tokens) filtered strictly to ticked generator groups.
 * @param {{ enabled?: boolean, groups?: Record<string, boolean> } | null} [smartGenerateConfig=null]
 */
export function buildGeneratorCatalogForLLM(smartGenerateConfig = null) {
  const allowed = getAllowedGeneratorTypes(smartGenerateConfig);
  if (allowed.length === 0) return '';

  const lines = [
    'SMART_GENERATE_CATALOG (dùng op "generate" khi thiếu trong Asset Catalog; ưu tiên Asset Catalog trước):',
  ];
  if (allowed.includes('ground')) {
    lines.push('- ground: {"op":"generate","generator":"ground","params":{"size":[w,d],"center":[x,z],"preset":"grass|dirt|sand|snow|stone|mud|asphalt","tile":4,"edgeFade":0}}');
  }
  if (allowed.includes('terrain')) {
    lines.push('- terrain: {"op":"generate","generator":"terrain","params":{"size":[w,d],"center":[x,z],"resolution":65,"maxHeight":20,"noise":{"octaves":4,"frequency":0.02,"persistence":0.5,"lacunarity":2},"flatAreas":[{"type":"circle","center":[x,z],"radius":10,"height":4,"blend":6}],"palette":"meadow|desert|snow|rocky|volcanic","waterLevel":null}}');
  }
  if (allowed.includes('water')) {
    lines.push('- water: {"op":"generate","generator":"water","params":{"level":2,"size":[w,d],"center":[x,z],"preset":"lake|sea|swamp","opacity":0.75}}');
  }
  if (allowed.includes('path')) {
    lines.push('- path: {"op":"generate","generator":"path","params":{"points":[[x1,z1],[x2,z2]],"width":3,"preset":"dirt|cobble|stone|sand","conform":true,"carveDepth":0.2,"edgeNoise":0.15}}');
  }
  if (allowed.includes('primitive')) {
    lines.push('- primitive: {"op":"generate","generator":"primitive","params":{"shape":"box|cylinder|cone|sphere|plane|ramp","size":[x,y,z],"position":[x,y,z],"rotation":[0,0,0],"materialPreset":"stone|wood|brick|metal|plaster","color":"#a8a29e"}}');
  }
  if (allowed.includes('environment')) {
    lines.push('- environment: {"op":"generate","generator":"environment","params":{"timeOfDay":"dawn|day|dusk|night|overcast","fog":{"color":"#b7d4e8","density":0.003},"sunIntensity":2,"sunDirection":[24,38,18],"ambient":0.75}}');
  }
  return lines.join('\n');
}

// Bounded procedural Object3D prototype cache (keyed by generator params + edits + context hash)
const _geometryCache = new Map();
const MAX_GEOMETRY_CACHE = 48;

export function clearGeneratorCache() {
  for (const cachedGroup of _geometryCache.values()) {
    cachedGroup.traverse((child) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
        else child.material.dispose();
      }
    });
  }
  _geometryCache.clear();
  terrainGen.clearTerrainGridCache();
}

export function getGeneratorCacheKey(generator, edits = [], extraContextKey = '') {
  return hashParams({
    type: generator?.type,
    version: generator?.version || 1,
    seed: generator?.seed ?? generator?.params?.seed ?? 12345,
    params: generator?.params || {},
    edits: Array.isArray(edits) ? edits : [],
    ctx: extraContextKey,
  });
}

function cloneProceduralGroup(templateGroup) {
  const clone = templateGroup.clone(true);
  clone.traverse((child) => {
    if (child.isMesh && child.material) {
      child.material = Array.isArray(child.material)
        ? child.material.map((m) => m.clone())
        : child.material.clone();
    }
  });
  return clone;
}

export function buildGeneratorObject3DCached(generator, edits = [], ctx = {}) {
  const genType = generator?.type;
  const entry = GENERATOR_REGISTRY[genType];
  if (!entry) {
    throw new Error(`Không tìm thấy generator "${genType}".`);
  }
  const cacheKey = getGeneratorCacheKey(
    generator,
    edits,
    genType === 'path' && generator?.params?.conform ? String(ctx.terrainHash || '') : ''
  );

  let template = _geometryCache.get(cacheKey);
  if (!template) {
    template = entry.build(generator.params || {}, {
      ...ctx,
      seed: generator.seed ?? generator.params?.seed,
      edits: Array.isArray(edits) ? edits : [],
    });
    if (_geometryCache.size >= MAX_GEOMETRY_CACHE) {
      const oldestKey = _geometryCache.keys().next().value;
      const oldGroup = _geometryCache.get(oldestKey);
      oldGroup?.traverse((child) => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
          if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
          else child.material.dispose();
        }
      });
      _geometryCache.delete(oldestKey);
    }
    _geometryCache.set(cacheKey, template);
  }
  return cloneProceduralGroup(template);
}

/**
 * Enforces hard triangle budget (<= 500,000 tris) by downgrading terrain resolutions if needed.
 */
export function enforceTriangleBudget(ops, maxBudget = MAX_GENERATED_TRIANGLES_BUDGET) {
  const warnings = [];
  const calcTotal = () => {
    let total = 0;
    for (const op of ops) {
      if (op.op !== 'generate') continue;
      const entry = GENERATOR_REGISTRY[op.generator];
      if (!entry) continue;
      total += entry.estimateCost(op.params || {}).triangles;
    }
    return total;
  };

  let totalTris = calcTotal();
  if (totalTris <= maxBudget) {
    return { totalTriangles: totalTris, warnings };
  }

  // Downscale highest-resolution terrain generators step by step until within budget
  const steps = [...terrainGen.VALID_TERRAIN_RESOLUTIONS].reverse(); // [257, 129, 65, 33]
  const terrainOps = ops.filter((o) => o.op === 'generate' && o.generator === 'terrain');
  for (const tOp of terrainOps) {
    while (totalTris > maxBudget && tOp.params.resolution > 33) {
      const curIdx = steps.indexOf(tOp.params.resolution);
      const nextRes = curIdx >= 0 && curIdx < steps.length - 1 ? steps[curIdx + 1] : 33;
      if (nextRes === tOp.params.resolution) break;
      const prevRes = tOp.params.resolution;
      tOp.params.resolution = nextRes;
      warnings.push(
        `Ngân sách tam giác vượt ${maxBudget.toLocaleString()}: giảm độ phân giải Terrain từ ${prevRes} xuống ${nextRes}.`
      );
      totalTris = calcTotal();
    }
  }

  return { totalTriangles: totalTris, warnings };
}
