/**
 * Phase 5: Deterministic Spatial Expansion Engine + Smart Generate Foundation
 * - Uses seeded PRNG (mulberry32) so identical Plan + Seed -> identical coordinates.
 * - Pass 1 (Foundation): environment -> terrain / ground -> water -> path (with carveDepth).
 * - Pass 2 (Content): place, scatter, line, grid, ring, modular_building, primitive,
 *   set_material, add_light, add_spawn, add_trigger.
 * - Supports snapTo ('ground'|'none'), maxSlope, alignToSlope, avoidWater/avoidWaterBelow, avoidPaths.
 */

import * as THREE from 'three';
import {
  MAX_APPLY_OBJECTS,
  ZONE_TARGET_MODES,
  sanitizeObjectName,
  validateBuildPlan,
} from './buildPlan.js';
import { normalizeAssetCatalog } from './catalog.js';
import { isAiObject } from './provenance.js';
import { GENERATOR_REGISTRY } from './generators/registry.js';
import {
  getHeightAt,
  getNormalAt,
  getSlopeDegreesAt,
  getWaterLevelAt,
  zoneHasGroundOrTerrain,
} from './generators/heightQuery.js';
import { buildPathCarveEdit, pointToPathDistance } from './generators/path.js';
import { pointInRegion as pointInWorldRegion } from '../regions.js';

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function mulberry32(seed) {
  let a = (Number(seed) || 1) >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pointInRegion(x, z, region) {
  if (!region || !Array.isArray(region.center)) return false;
  const cx = Number(region.center[0]) || 0;
  const cz = Number(region.center[1]) || 0;
  if (region.type === 'rect') {
    const hw = (Number(region.size?.[0]) || 0) * 0.5;
    const hd = (Number(region.size?.[1]) || 0) * 0.5;
    return Math.abs(x - cx) <= hw && Math.abs(z - cz) <= hd;
  }
  if (region.type === 'circle') {
    const r = Number(region.radius) || 0;
    const dx = x - cx;
    const dz = z - cz;
    return dx * dx + dz * dz <= r * r;
  }
  return false;
}

function clampToBounds(pos, bounds) {
  const x = Math.max(bounds.min[0], Math.min(bounds.max[0], pos[0]));
  const y = Math.max(bounds.min[1], Math.min(bounds.max[1], pos[1]));
  const z = Math.max(bounds.min[2], Math.min(bounds.max[2], pos[2]));
  const clamped =
    Math.abs(x - pos[0]) > 1e-6 ||
    Math.abs(y - pos[1]) > 1e-6 ||
    Math.abs(z - pos[2]) > 1e-6;
  return {
    position: [round4(x), round4(y), round4(z)],
    clamped,
  };
}

function computeSlopeAlignedRotation(normal, yawDeg) {
  const up = new THREE.Vector3(0, 1, 0);
  const n = new THREE.Vector3(normal[0], normal[1], normal[2]);
  if (n.lengthSq() <= 1e-8) return [0, round4(yawDeg), 0];
  n.normalize();
  const qSlope = new THREE.Quaternion().setFromUnitVectors(up, n);
  const qYaw = new THREE.Quaternion().setFromAxisAngle(up, (yawDeg * Math.PI) / 180);
  const qTotal = qSlope.multiply(qYaw);
  const euler = new THREE.Euler().setFromQuaternion(qTotal, 'XYZ');
  return [
    round4((euler.x * 180) / Math.PI),
    round4((euler.y * 180) / Math.PI),
    round4((euler.z * 180) / Math.PI),
  ];
}

function buildCombinedQuerySource(worldState, resolvedZoneId, resolvedMode, pendingProcedural, targetArea, bounds) {
  const areaMode = resolvedMode === 'add_to_area' || resolvedMode === 'replace_area';
  const replaceLikeZone = resolvedMode === 'replace_zone' || resolvedMode === 'whole_zone';
  const zoneMode = ZONE_TARGET_MODES.has(resolvedMode);
  const areaObjects = areaMode && worldState
    ? worldState.queryObjectsAABB(bounds).filter((object) => {
        if (targetArea?.shape && !pointInWorldRegion(object.transform?.position, {
          regionId: 'ai_target', name: 'AI Target', shape: targetArea.shape,
        })) return false;
        return !(resolvedMode === 'replace_area' && isAiObject(object) && !object.metadata?.generatedBy?.edited);
      })
    : null;
  const existingObjects = areaMode
    ? areaObjects
    : worldState && resolvedZoneId && zoneMode
      ? worldState.getObjectsInZone(resolvedZoneId).filter((o) => {
          if (replaceLikeZone && isAiObject(o) && !o.metadata?.generatedBy?.edited) {
            return false;
          }
          return true;
        })
      : [];
  const existingTerrains = areaMode
    ? (areaObjects || []).filter((object) => object.type === 'terrain' || object.generator?.type === 'terrain')
    : worldState && resolvedZoneId && zoneMode
      ? worldState.getTerrains().filter((t) => {
          if (t.zoneId !== resolvedZoneId) return false;
          if (replaceLikeZone && isAiObject(t) && !t.metadata?.generatedBy?.edited) return false;
          return true;
        })
      : [];

  return {
    objects: [...existingObjects, ...pendingProcedural],
    terrains: existingTerrains,
  };
}

export function computeGeneratedExtent({
  proceduralObjects = [],
  objects = [],
  lights = [],
  spawnPoints = [],
  triggers = [],
} = {}) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasAny = false;

  const expandPoint = (x, y, z) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    hasAny = true;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };

  for (const proc of proceduralObjects || []) {
    const type = proc?.generator?.type || proc?.type;
    const p = proc?.generator?.params || {};
    if (['ground', 'terrain', 'water'].includes(type) && Array.isArray(p.size) && Array.isArray(p.center)) {
      const hw = Math.max(0, Number(p.size[0]) || 0) * 0.5;
      const hd = Math.max(0, Number(p.size[1]) || 0) * 0.5;
      const cx = Number(p.center[0]) || 0;
      const cz = Number(p.center[1]) || 0;
      const yMin = type === 'water' ? Number(p.level) || 0 : 0;
      const yMax = type === 'terrain' ? Number(p.maxHeight) || 0 : yMin;
      expandPoint(cx - hw, yMin, cz - hd);
      expandPoint(cx + hw, yMax, cz + hd);
    } else if (type === 'path' && Array.isArray(p.points)) {
      const hw = Math.max(0.25, (Number(p.width) || 3) * 0.5);
      for (const pt of p.points) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const px = Number(pt[0]);
        const pz = pt.length >= 3 ? Number(pt[2]) : Number(pt[1]);
        expandPoint(px - hw, 0, pz - hw);
        expandPoint(px + hw, 0, pz + hw);
      }
    } else if (type === 'primitive' && Array.isArray(proc.position)) {
      const s = Array.isArray(p.size) ? p.size : [1, 1, 1];
      const [px, py, pz] = proc.position;
      expandPoint(px - (Number(s[0]) || 1) * 0.5, py, pz - (Number(s[2]) || 1) * 0.5);
      expandPoint(px + (Number(s[0]) || 1) * 0.5, py + (Number(s[1]) || 1), pz + (Number(s[2]) || 1) * 0.5);
    } else if (Array.isArray(proc?.position)) {
      expandPoint(proc.position[0], proc.position[1], proc.position[2]);
    }
  }

  for (const obj of objects || []) {
    const pos = obj?.position || obj?.transform?.position;
    if (!Array.isArray(pos) || pos.length < 3) continue;
    const size = obj?.assetSize || [1, 1, 1];
    const scale = obj?.scale || obj?.transform?.scale || [1, 1, 1];
    const hw = Math.max(0.25, Math.abs((Number(size[0]) || 1) * (Number(scale[0]) || 1)) * 0.5);
    const hh = Math.max(0.25, Math.abs((Number(size[1]) || 1) * (Number(scale[1]) || 1)));
    const hd = Math.max(0.25, Math.abs((Number(size[2]) || 1) * (Number(scale[2]) || 1)) * 0.5);
    expandPoint(pos[0] - hw, pos[1], pos[2] - hd);
    expandPoint(pos[0] + hw, pos[1] + hh, pos[2] + hd);
  }

  for (const item of [...(lights || []), ...(spawnPoints || [])]) {
    if (Array.isArray(item?.position)) {
      expandPoint(item.position[0], item.position[1], item.position[2]);
    }
  }
  for (const tr of triggers || []) {
    if (Array.isArray(tr?.bounds?.min) && Array.isArray(tr?.bounds?.max)) {
      expandPoint(tr.bounds.min[0], tr.bounds.min[1], tr.bounds.min[2]);
      expandPoint(tr.bounds.max[0], tr.bounds.max[1], tr.bounds.max[2]);
    }
  }

  if (!hasAny) return null;
  return {
    min: [round4(minX), round4(minY), round4(minZ)],
    max: [round4(maxX), round4(maxY), round4(maxZ)],
  };
}

export function expandBuildPlan(
  rawPlan,
  {
    worldState = null,
    assets = null,
    targetMode = null,
    targetZoneId = null,
    targetArea = null,
    targetBounds = null,
    smartGenerate = null,
    maxObjects = MAX_APPLY_OBJECTS,
  } = {}
) {
  const assetList = (assets || (worldState ? worldState.getAssets() : [])).map(
    normalizeAssetCatalog
  );
  const assetMap = new Map(assetList.map((a) => [a.assetId, a]));

  const validation = validateBuildPlan(rawPlan, {
    worldState,
    assets: assetList,
    targetMode,
    targetZoneId,
    targetArea,
    targetBounds,
    smartGenerate,
  });

  if (!validation.valid) {
    return {
      ok: false,
      errors: validation.errors,
      warnings: validation.warnings,
      clampsAndSkips: validation.clampsAndSkips || [],
      zoneBoundsAtGenerate: validation.zoneBoundsAtGenerate || null,
      generatedExtent: null,
      plan: validation.normalizedPlan,
      objects: [],
      proceduralObjects: [],
      terrainEdits: [],
      environment: null,
      missing: [],
      autoGroundNeeded: false,
      lights: [],
      spawnPoints: [],
      triggers: [],
      materialOps: [],
      stats: {
        opCount: 0,
        objectCount: 0,
        assetObjectCount: 0,
        proceduralCount: 0,
        proceduralTypes: [],
        totalTriangles: 0,
        buildingCount: 0,
        lightCount: 0,
        spawnCount: 0,
        triggerCount: 0,
        materialOpCount: 0,
      },
    };
  }

  const plan = validation.normalizedPlan;
  const warnings = [...validation.warnings];
  const clampsAndSkips = [...(validation.clampsAndSkips || [])];
  const zoneBoundsAtGenerate = validation.zoneBoundsAtGenerate || null;
  const bounds = plan.target.bounds;
  const resolvedMode = plan.target.mode;
  const resolvedZoneId = plan.target.zoneId;
  const resolvedArea = plan.target.area;

  // Pass 1: Process procedural foundation generators in deterministic dependency order:
  // environment -> terrain/ground -> water -> path (+carveDepth)
  const genOps = plan.ops.filter((o) => o.op === 'generate');
  let environmentSpec = null;
  const proceduralObjects = [];
  const terrainEdits = []; // Applied to existing Zone terrain if path carves into an existing terrain

  const envOps = genOps.filter((o) => o.generator === 'environment');
  if (envOps.length > 0) {
    if (envOps.length > 1) {
      warnings.push('Chỉ áp dụng 1 Environment mỗi World (dùng op Environment sau cùng).');
    }
    const lastEnv = envOps[envOps.length - 1];
    environmentSpec = {
      ...lastEnv.params,
      seed: lastEnv.seed,
    };
  }

  let procCounter = 0;
  const makeProcName = (genType, customName) => {
    procCounter += 1;
    if (customName) return sanitizeObjectName(customName);
    const labelMap = {
      terrain: 'Terrain',
      ground: 'Ground',
      water: 'Water',
      path: 'Path',
      primitive: 'Primitive',
    };
    return `${labelMap[genType] || 'Generated'}_${String(procCounter).padStart(2, '0')}`;
  };

  for (const genType of ['terrain', 'ground', 'water']) {
    for (const op of genOps.filter((o) => o.generator === genType)) {
      const entry = GENERATOR_REGISTRY[genType];
      const cost = entry ? entry.estimateCost(op.params) : { vertices: 0, triangles: 0 };
      proceduralObjects.push({
        isProcedural: true,
        objectId: null,
        type: genType,
        name: makeProcName(genType, op.name),
        assetId: null,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        generator: {
          type: genType,
          version: op.version || 1,
          seed: op.seed,
          params: op.params,
        },
        edits: [],
        cost,
      });
    }
  }

  // Process path ops (can carve into newly generated terrains or existing zone terrains)
  const pathOps = genOps.filter((o) => o.generator === 'path');
  for (const op of pathOps) {
    const entry = GENERATOR_REGISTRY.path;
    const cost = entry ? entry.estimateCost(op.params) : { vertices: 0, triangles: 0 };
    if (op.params.carveDepth > 0) {
      const carveEdit = buildPathCarveEdit(op.params);
      if (carveEdit) {
        const planTerrains = proceduralObjects.filter((p) => p.type === 'terrain');
        if (planTerrains.length > 0) {
          for (const t of planTerrains) {
            t.edits.push(carveEdit);
          }
        } else if (worldState && resolvedMode !== 'new_zone') {
          const existingTerrains = (resolvedMode === 'add_to_area' || resolvedMode === 'replace_area'
            ? worldState.queryObjectsAABB(bounds)
            : worldState.getObjectsInZone(resolvedZoneId))
            .filter((o) => o.type === 'terrain' || o.generator?.type === 'terrain');
          for (const et of existingTerrains) {
            terrainEdits.push({ targetObjectId: et.objectId, edit: carveEdit });
          }
        }
      }
    }
    proceduralObjects.push({
      isProcedural: true,
      objectId: null,
      type: 'path',
      name: makeProcName('path', op.name),
      assetId: null,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      generator: {
        type: 'path',
        version: op.version || 1,
        seed: op.seed,
        params: op.params,
      },
      edits: [],
      cost,
    });
  }

  // Build unified spatial query context combining existing Zone + newly created procedural layers
  const querySource = buildCombinedQuerySource(
    worldState,
    resolvedZoneId,
    resolvedMode,
    proceduralObjects,
    resolvedArea,
    bounds,
  );
  // Apply pending terrainEdits virtually on cloned references inside querySource
  if (terrainEdits.length > 0) {
    querySource.objects = querySource.objects.map((o) => {
      const matching = terrainEdits.filter((te) => te.targetObjectId === o.objectId);
      if (matching.length === 0) return o;
      return {
        ...o,
        edits: [...(Array.isArray(o.edits) ? o.edits : []), ...matching.map((m) => m.edit)],
      };
    });
  }

  const hasAnySurface = zoneHasGroundOrTerrain(querySource, null);
  const activePaths = querySource.objects.filter(
    (o) => o && o.visible !== false && (o.type === 'path' || o.generator?.type === 'path')
  );
  const terrainWaterLevelFallback = (() => {
    const tWithWater = querySource.objects.find(
      (o) => (o.type === 'terrain' || o.generator?.type === 'terrain') && Number.isFinite(o.generator?.params?.waterLevel)
    );
    return tWithWater ? Number(tWithWater.generator.params.waterLevel) : null;
  })();

  const getGroundY = (x, z, explicitOffset = 0) => {
    const h = getHeightAt(x, z, querySource, null);
    return round4(h + explicitOffset);
  };

  const getEffectiveWaterLevel = (x, z) => {
    const wl = getWaterLevelAt(x, z, querySource, null);
    if (wl !== null) return wl;
    return terrainWaterLevelFallback;
  };

  const isNearAnyPath = (x, z, extraClearance = 0.6) => {
    for (const pObj of activePaths) {
      const pParams = pObj.generator?.params;
      if (!pParams) continue;
      const halfW = (Number(pParams.width) || 3) * 0.5 + extraClearance;
      if (pointToPathDistance(x, z, pParams) <= halfW) {
        return true;
      }
    }
    return false;
  };

  // Pass 2: Primitives + asset ops
  for (const op of genOps.filter((o) => o.generator === 'primitive')) {
    const entry = GENERATOR_REGISTRY.primitive;
    const cost = entry ? entry.estimateCost(op.params) : { vertices: 0, triangles: 0 };
    const rawPos = Array.isArray(op.params.position) ? op.params.position : [0, 0, 0];
    const { position: cPos } = clampToBounds(rawPos, bounds);
    const snap = op.snapTo !== 'none' && Math.abs(rawPos[1]) < 1e-4;
    const y = snap ? getGroundY(cPos[0], cPos[2], 0) : cPos[1];
    proceduralObjects.push({
      isProcedural: true,
      objectId: null,
      type: 'primitive',
      name: makeProcName('primitive', op.name),
      assetId: null,
      position: [cPos[0], y, cPos[2]],
      rotation: Array.isArray(op.params.rotation) ? [...op.params.rotation] : [0, 0, 0],
      scale: [1, 1, 1],
      snapped: snap,
      generator: {
        type: 'primitive',
        version: op.version || 1,
        seed: op.seed,
        params: op.params,
      },
      edits: [],
      cost,
    });
  }

  // Seed occupied footprints from existing objects in target zone
  const occupied = [];
  if (worldState && (resolvedMode === 'add_to_area' || resolvedMode === 'replace_area' ||
      ZONE_TARGET_MODES.has(resolvedMode))) {
    const existing = resolvedMode === 'add_to_area' || resolvedMode === 'replace_area'
      ? querySource.objects.filter((object) => object.objectId)
      : worldState.getObjectsInZone(resolvedZoneId);
    for (const obj of existing) {
      if (
        obj.type === 'group' ||
        obj.type === 'building' ||
        obj.type === 'ground' ||
        obj.type === 'terrain' ||
        obj.type === 'water' ||
        obj.type === 'path'
      ) {
        continue;
      }
      if ((resolvedMode === 'replace_zone' || resolvedMode === 'whole_zone') && isAiObject(obj) && !obj.metadata?.generatedBy?.edited) continue;
      const cat = obj.assetId ? assetMap.get(obj.assetId) : null;
      const scaleMax = Math.max(obj.transform.scale?.[0] || 1, obj.transform.scale?.[2] || 1);
      const r = (cat?.footprintRadius || 1) * scaleMax;
      occupied.push({
        x: obj.transform.position[0],
        z: obj.transform.position[2],
        r,
      });
    }
  }

  const rand = mulberry32(plan.seed);
  const objects = [];
  const lights = [];
  const spawnPoints = [];
  const triggers = [];
  const materialOps = [];
  let buildingCount = 0;
  let hitObjectCap = false;

  const hasSpace = (x, z, radius, minSpacing) => {
    for (const pt of occupied) {
      const dx = x - pt.x;
      const dz = z - pt.z;
      const required = Math.max(minSpacing, radius + pt.r);
      if (dx * dx + dz * dz < required * required) {
        return false;
      }
    }
    return true;
  };

  const pushObject = (item, radius, { trackOccupied = true } = {}) => {
    if (objects.length >= maxObjects) {
      hitObjectCap = true;
      return false;
    }
    objects.push(item);
    if (trackOccupied && radius > 0) {
      occupied.push({ x: item.position[0], z: item.position[2], r: radius });
    }
    return true;
  };

  for (let opIdx = 0; opIdx < plan.ops.length; opIdx += 1) {
    const op = plan.ops[opIdx];
    if (op.op === 'generate') continue;
    const opLabel = `Op #${opIdx + 1} (${op.op})`;

    if (op.op === 'place') {
      if (objects.length >= maxObjects) {
        hitObjectCap = true;
        break;
      }
      const cat = assetMap.get(op.assetId);
      const scale = op.scale
        ? [round4(op.scale[0]), round4(op.scale[1]), round4(op.scale[2])]
        : [cat.defaultScale, cat.defaultScale, cat.defaultScale];
      const baseRot = op.rotation
        ? [round4(op.rotation[0]), round4(op.rotation[1]), round4(op.rotation[2])]
        : [0, 0, 0];

      const { position: clampedXZ, clamped } = clampToBounds(op.position, bounds);
      if (clamped) {
        const msg = `${opLabel}: tọa độ ngoài bounds nên đã được kẹp vào trong Zone.`;
        warnings.push(msg);
        clampsAndSkips.push({ stage: 'expand', opIndex: opIdx, op: 'place', field: 'position', requested: op.position, applied: clampedXZ, reason: msg });
      }
      const wantsSnap =
        op.snapTo === 'ground' ||
        (op.snapTo !== 'none' && cat.placement === 'ground' && (hasAnySurface || Math.abs(op.position[1]) < 1e-6));
      const y = wantsSnap ? getGroundY(clampedXZ[0], clampedXZ[2], 0) : clampedXZ[1];

      let rotation = baseRot;
      if (op.alignToSlope && wantsSnap) {
        const normal = getNormalAt(clampedXZ[0], clampedXZ[2], querySource, null);
        rotation = computeSlopeAlignedRotation(normal, baseRot[1]);
      }

      const radius = cat.footprintRadius * Math.max(scale[0], scale[2]);
      pushObject(
        {
          assetId: cat.assetId,
          name: op.name
            ? sanitizeObjectName(op.name)
            : sanitizeObjectName(`${cat.name}_${String(objects.length + 1).padStart(3, '0')}`),
          position: [clampedXZ[0], y, clampedXZ[2]],
          rotation,
          scale,
          assetSize: [...cat.size],
          snapped: Boolean(wantsSnap),
        },
        radius
      );
    } else if (op.op === 'scatter') {
      if (objects.length >= maxObjects) {
        hitObjectCap = true;
        clampsAndSkips.push({ stage: 'expand', opIndex: opIdx, op: 'scatter', field: 'count', requested: op.count, applied: 0, reason: `Reached maxObjects=${maxObjects}` });
        break;
      }
      const cat = assetMap.get(op.assetId);
      const region = op.region;
      const avoidList = Array.isArray(op.avoid) ? op.avoid : [];
      const minSpacing = Number(op.minSpacing) || 0;
      const sMin = op.scaleRange ? Number(op.scaleRange[0]) : cat.defaultScale;
      const sMax = op.scaleRange ? Number(op.scaleRange[1]) : cat.defaultScale;
      const randomYaw = op.randomYaw !== false;
      const wantsSnap = op.snapTo !== 'none';
      const defaultMaxSlope =
        cat.role === 'building' || cat.category === 'building' ? 15 : 35;
      const maxSlope = Number.isFinite(Number(op.maxSlope))
        ? Math.max(0, Math.min(90, Number(op.maxSlope)))
        : defaultMaxSlope;
      const alignToSlope = Boolean(op.alignToSlope);
      const avoidWater = op.avoidWater !== false;
      const avoidWaterBelow = Number.isFinite(Number(op.avoidWaterBelow))
        ? Number(op.avoidWaterBelow)
        : null;
      const avoidPaths =
        op.avoidPaths === true ||
        typeof op.avoidPaths === 'number' ||
        (op.avoidPaths !== false && activePaths.length > 0);
      const pathClearance = typeof op.avoidPaths === 'number' ? Math.max(0, op.avoidPaths) : 0.6;

      let placedHere = 0;
      const desired = Math.min(op.count, maxObjects - objects.length);
      if (desired < op.count) {
        hitObjectCap = true;
      }
      const maxAttempts = Math.min(Math.max(desired * 45, 160), 20000);

      for (let attempt = 0; attempt < maxAttempts && placedHere < desired; attempt += 1) {
        let rx, rz;
        if (region.type === 'rect') {
          const hw = region.size[0] * 0.5;
          const hd = region.size[1] * 0.5;
          rx = region.center[0] + (rand() * 2 - 1) * hw;
          rz = region.center[1] + (rand() * 2 - 1) * hd;
        } else {
          const angle = rand() * Math.PI * 2;
          const dist = Math.sqrt(rand()) * region.radius;
          rx = region.center[0] + Math.cos(angle) * dist;
          rz = region.center[1] + Math.sin(angle) * dist;
        }

        if (
          rx < bounds.min[0] ||
          rx > bounds.max[0] ||
          rz < bounds.min[2] ||
          rz > bounds.max[2]
        ) {
          continue;
        }
        if (avoidList.some((av) => pointInRegion(rx, rz, av))) {
          continue;
        }
        if (avoidPaths && isNearAnyPath(rx, rz, pathClearance)) {
          continue;
        }

        const groundY = wantsSnap ? getGroundY(rx, rz, 0) : 0;

        if (avoidWaterBelow !== null && groundY < avoidWaterBelow) {
          continue;
        }
        if (avoidWater) {
          const wl = getEffectiveWaterLevel(rx, rz);
          if (wl !== null && groundY < wl + 0.05) {
            continue;
          }
        }
        if (wantsSnap && maxSlope < 90) {
          const slopeDeg = getSlopeDegreesAt(rx, rz, querySource, null);
          if (slopeDeg > maxSlope) {
            continue;
          }
        }

        const s = round4(sMin + rand() * (sMax - sMin));
        const yaw = randomYaw ? round4(rand() * 360) : 0;
        const radius = cat.footprintRadius * s;

        if (!hasSpace(rx, rz, radius, minSpacing)) {
          continue;
        }

        const rotation =
          alignToSlope && wantsSnap
            ? computeSlopeAlignedRotation(getNormalAt(rx, rz, querySource, null), yaw)
            : [0, yaw, 0];

        const ok = pushObject(
          {
            assetId: cat.assetId,
            foliageCandidate: (cat.tags || []).some((tag) => ['foliage', 'tree', 'grass', 'bush', 'fern', 'plant'].includes(String(tag).toLowerCase())),
            name: sanitizeObjectName(`${cat.name}_${String(objects.length + 1).padStart(3, '0')}`),
            position: [round4(rx), groundY, round4(rz)],
            rotation,
            scale: [s, s, s],
            assetSize: [...cat.size],
            snapped: wantsSnap,
          },
          radius
        );
        if (!ok) break;
        placedHere += 1;
      }

      if (placedHere < op.count) {
        const msg = `${opLabel}: Đã đặt ${placedHere}/${op.count} đối tượng (${cat.name}) do khoảng trống, độ dốc, nước hoặc giới hạn an toàn.`;
        warnings.push(msg);
        clampsAndSkips.push({ stage: 'expand', opIndex: opIdx, op: 'scatter', field: 'count', requested: op.count, applied: placedHere, reason: msg });
      }
    } else if (op.op === 'line') {
      const cat = assetMap.get(op.assetId);
      const [fx, fy, fz] = op.from;
      const [tx, ty, tz] = op.to;
      const dx = tx - fx;
      const dy = ty - fy;
      const dz = tz - fz;
      const length = Math.hypot(dx, dy, dz);
      const spacing = Math.max(0.25, Number(op.spacing) || 2);
      const steps = Math.max(1, Math.floor(length / spacing) + 1);
      const yawDeg = round4((Math.atan2(dx, dz) * 180) / Math.PI);
      const scale = op.scale
        ? [round4(op.scale[0]), round4(op.scale[1]), round4(op.scale[2])]
        : [cat.defaultScale, cat.defaultScale, cat.defaultScale];
      const radius = cat.footprintRadius * Math.max(scale[0], scale[2]);
      const wantsSnap = op.snapTo !== 'none';

      let clampedAny = false;
      for (let i = 0; i < steps; i += 1) {
        if (objects.length >= maxObjects) {
          hitObjectCap = true;
          break;
        }
        const t = steps === 1 ? 0 : i / (steps - 1);
        const rawPos = [fx + dx * t, fy + dy * t, fz + dz * t];
        const { position: cPos, clamped } = clampToBounds(rawPos, bounds);
        if (clamped) clampedAny = true;
        const y = wantsSnap ? getGroundY(cPos[0], cPos[2], 0) : cPos[1];
        pushObject(
          {
            assetId: cat.assetId,
            name: sanitizeObjectName(`${cat.name}_${String(objects.length + 1).padStart(3, '0')}`),
            position: [cPos[0], y, cPos[2]],
            rotation: [0, op.alignYaw === false ? 0 : yawDeg, 0],
            scale: [...scale],
            assetSize: [...cat.size],
            snapped: wantsSnap,
          },
          radius
        );
      }
      if (clampedAny) {
        const msg = `${opLabel}: một số điểm ngoài bounds đã được kẹp vào Zone.`;
        warnings.push(msg);
        clampsAndSkips.push({ stage: 'expand', opIndex: opIdx, op: 'line', field: 'position', reason: msg });
      }
    } else if (op.op === 'grid') {
      const cat = assetMap.get(op.assetId);
      const origin = op.origin || op.center;
      const rows = op.rows;
      const cols = op.cols;
      const [sx, sz] = op.spacing;
      const startX = origin[0] - ((cols - 1) * sx) * 0.5;
      const startZ = origin[2] - ((rows - 1) * sz) * 0.5;
      const scale = op.scale
        ? [round4(op.scale[0]), round4(op.scale[1]), round4(op.scale[2])]
        : [cat.defaultScale, cat.defaultScale, cat.defaultScale];
      const radius = cat.footprintRadius * Math.max(scale[0], scale[2]);
      const wantsSnap = op.snapTo !== 'none';
      let clampedAny = false;

      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          if (objects.length >= maxObjects) {
            hitObjectCap = true;
            break;
          }
          const rawPos = [startX + c * sx, origin[1], startZ + r * sz];
          const { position: cPos, clamped } = clampToBounds(rawPos, bounds);
          if (clamped) clampedAny = true;
          const y = wantsSnap ? getGroundY(cPos[0], cPos[2], 0) : cPos[1];
          pushObject(
            {
              assetId: cat.assetId,
              name: sanitizeObjectName(`${cat.name}_${String(objects.length + 1).padStart(3, '0')}`),
              position: [cPos[0], y, cPos[2]],
              rotation: [0, 0, 0],
              scale: [...scale],
              assetSize: [...cat.size],
              snapped: wantsSnap,
            },
            radius
          );
        }
        if (hitObjectCap) break;
      }
      if (clampedAny) {
        warnings.push(`${opLabel}: một số điểm ngoài bounds đã được kẹp vào Zone.`);
      }
    } else if (op.op === 'ring') {
      const cat = assetMap.get(op.assetId);
      const [cx, cy, cz] = op.center;
      const radiusRing = op.radius;
      const count = op.count;
      const scale = op.scale
        ? [round4(op.scale[0]), round4(op.scale[1]), round4(op.scale[2])]
        : [cat.defaultScale, cat.defaultScale, cat.defaultScale];
      const objRadius = cat.footprintRadius * Math.max(scale[0], scale[2]);
      const wantsSnap = op.snapTo !== 'none';
      let clampedAny = false;

      for (let i = 0; i < count; i += 1) {
        if (objects.length >= maxObjects) {
          hitObjectCap = true;
          break;
        }
        const angle = (i / count) * Math.PI * 2;
        const x = cx + Math.cos(angle) * radiusRing;
        const z = cz + Math.sin(angle) * radiusRing;
        const { position: cPos, clamped } = clampToBounds([x, cy, z], bounds);
        if (clamped) clampedAny = true;
        const y = wantsSnap ? getGroundY(cPos[0], cPos[2], 0) : cPos[1];
        const yawDeg =
          op.faceCenter === false
            ? 0
            : round4((Math.atan2(cx - cPos[0], cz - cPos[2]) * 180) / Math.PI);
        pushObject(
          {
            assetId: cat.assetId,
            name: sanitizeObjectName(`${cat.name}_${String(objects.length + 1).padStart(3, '0')}`),
            position: [cPos[0], y, cPos[2]],
            rotation: [0, yawDeg, 0],
            scale: [...scale],
            assetSize: [...cat.size],
            snapped: wantsSnap,
          },
          objRadius
        );
      }
      if (clampedAny) {
        warnings.push(`${opLabel}: một số điểm ngoài bounds đã được kẹp vào Zone.`);
      }
    } else if (op.op === 'modular_building') {
      if (objects.length >= maxObjects) {
        hitObjectCap = true;
        break;
      }
      const parts = op.parts || {};
      const primaryAssetId =
        parts.wall || parts.window || parts.door || parts.corner || parts.floor || parts.roof;
      const primaryCat = assetMap.get(primaryAssetId);
      if (!primaryCat) {
        warnings.push(`${opLabel}: không tìm thấy asset hợp lệ cho modular_building.`);
        continue;
      }
      const floorCat = parts.floor ? assetMap.get(parts.floor) : null;
      const wallCat = parts.wall ? assetMap.get(parts.wall) : primaryCat;
      const stepX = op.moduleSize
        ? Math.max(0.5, Number(op.moduleSize[0]) || 2)
        : Math.max(1.5, Number(floorCat?.size?.[0] || wallCat?.size?.[0] || 2));
      const stepY = op.moduleSize
        ? Math.max(0.5, Number(op.moduleSize[1]) || 2.8)
        : Math.max(1.5, Number(wallCat?.size?.[1] || 2.8));
      const stepZ = op.moduleSize
        ? Math.max(0.5, Number(op.moduleSize[2]) || 2)
        : Math.max(1.5, Number(floorCat?.size?.[2] || wallCat?.size?.[0] || 2));

      const defaultCenter = [
        (bounds.min[0] + bounds.max[0]) * 0.5,
        0,
        (bounds.min[2] + bounds.max[2]) * 0.5,
      ];
      const rawOrigin = Array.isArray(op.origin) ? op.origin : defaultCenter;
      const { position: cOrigin, clamped } = clampToBounds(rawOrigin, bounds);
      if (clamped) {
        warnings.push(`${opLabel}: origin của modular_building ngoài bounds nên đã kẹp vào Zone.`);
      }

      const rotY = Number(op.rotationY) || 0;
      const rad = (rotY * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      const cols = Math.max(1, Number(op.cols) || 2);
      const depthCols = Math.max(1, Number(op.depthCols) || 2);
      const floors = Math.max(1, Number(op.floors) || 1);
      const totalW = cols * stepX;
      const totalD = depthCols * stepZ;

      const wantsSnap = op.snapTo !== 'none';
      const maxSlopeBuilding = Number.isFinite(Number(op.maxSlope)) ? Number(op.maxSlope) : 15;
      let groundY = cOrigin[1];
      if (wantsSnap) {
        const sampleOffsets = [
          [0, 0],
          [-totalW * 0.5, -totalD * 0.5],
          [totalW * 0.5, -totalD * 0.5],
          [-totalW * 0.5, totalD * 0.5],
          [totalW * 0.5, totalD * 0.5],
        ];
        let sumH = 0;
        let maxFoundSlope = 0;
        for (const [lx, lz] of sampleOffsets) {
          const wx = cOrigin[0] + lx * cos + lz * sin;
          const wz = cOrigin[2] - lx * sin + lz * cos;
          sumH += getGroundY(wx, wz, 0);
          const sDeg = getSlopeDegreesAt(wx, wz, querySource, null);
          if (sDeg > maxFoundSlope) maxFoundSlope = sDeg;
        }
        groundY = round4(sumH / sampleOffsets.length);
        if (maxFoundSlope > maxSlopeBuilding) {
          warnings.push(
            `${opLabel}: nền dưới công trình có độ dốc ${round4(maxFoundSlope)}° > ${maxSlopeBuilding}°.`
          );
        }
      }

      buildingCount += 1;
      const tempId = `bldg_temp_${opIdx}_${buildingCount}`;
      const bldgName = sanitizeObjectName(op.name || `AI_Building_${buildingCount}`, 'AI_Building');
      const bldgOk = pushObject(
        {
          type: 'building',
          tempId,
          name: bldgName,
          position: [round4(cOrigin[0]), round4(groundY), round4(cOrigin[2])],
          rotation: [0, round4(rotY), 0],
          scale: [1, 1, 1],
          floors,
          tag: op.tag || 'Modular',
          snapped: wantsSnap,
        },
        Math.max(totalW, totalD) * 0.55,
        { trackOccupied: true }
      );
      if (!bldgOk) break;

      let partSeq = 0;
      const addModule = (assetId, role, lx, ly, lz, localYaw) => {
        if (!assetId || hitObjectCap) return false;
        const cat = assetMap.get(assetId);
        if (!cat) return false;
        partSeq += 1;
        const wx = cOrigin[0] + lx * cos + lz * sin;
        const wz = cOrigin[2] - lx * sin + lz * cos;
        const wy = groundY + ly;
        const worldPos = clampToBounds([wx, wy, wz], bounds).position;
        const s = cat.defaultScale || 1;
        return pushObject(
          {
            type: 'object',
            parentTempId: tempId,
            role,
            assetId: cat.assetId,
            name: sanitizeObjectName(`${bldgName}_${role}_${partSeq}`),
            position: [round4(worldPos[0]), round4(wy), round4(worldPos[2])],
            rotation: [0, round4(rotY + localYaw), 0],
            localPosition: [round4(lx), round4(ly), round4(lz)],
            localRotation: [0, round4(localYaw), 0],
            scale: [s, s, s],
            assetSize: [...cat.size],
          },
          0,
          { trackOccupied: false }
        );
      };

      const doorCol = Math.floor(cols / 2);
      for (let f = 0; f < floors && !hitObjectCap; f += 1) {
        const ly = f * stepY;

        if (parts.floor) {
          for (let r = 0; r < depthCols && !hitObjectCap; r += 1) {
            for (let c = 0; c < cols && !hitObjectCap; c += 1) {
              const lx = (c - (cols - 1) * 0.5) * stepX;
              const lz = (r - (depthCols - 1) * 0.5) * stepZ;
              addModule(parts.floor, 'floor', lx, ly, lz, 0);
            }
          }
        }

        for (let c = 0; c < cols && !hitObjectCap; c += 1) {
          const lx = (c - (cols - 1) * 0.5) * stepX;
          const frontId =
            f === 0 && c === doorCol && parts.door
              ? parts.door
              : parts.window && (f > 0 || cols > 1)
              ? parts.window
              : parts.wall || primaryAssetId;
          const frontRole =
            f === 0 && c === doorCol && parts.door
              ? 'door'
              : frontId === parts.window
              ? 'window'
              : 'wall';
          addModule(frontId, frontRole, lx, ly, totalD * 0.5, 0);

          const backId =
            parts.window && c % 2 === 1 ? parts.window : parts.wall || primaryAssetId;
          const backRole = backId === parts.window ? 'window' : 'wall';
          addModule(backId, backRole, lx, ly, -totalD * 0.5, 180);
        }

        for (let r = 0; r < depthCols && !hitObjectCap; r += 1) {
          const lz = (r - (depthCols - 1) * 0.5) * stepZ;
          const sideId =
            parts.window && r % 2 === 1 ? parts.window : parts.wall || primaryAssetId;
          const sideRole = sideId === parts.window ? 'window' : 'wall';
          addModule(sideId, sideRole, -totalW * 0.5, ly, lz, -90);
          addModule(sideId, sideRole, totalW * 0.5, ly, lz, 90);
        }

        if (parts.corner) {
          const corners = [
            [-totalW * 0.5, -totalD * 0.5, 180],
            [totalW * 0.5, -totalD * 0.5, 90],
            [-totalW * 0.5, totalD * 0.5, -90],
            [totalW * 0.5, totalD * 0.5, 0],
          ];
          for (const [cxOff, czOff, cyaw] of corners) {
            if (hitObjectCap) break;
            addModule(parts.corner, 'corner', cxOff, ly, czOff, cyaw);
          }
        }
      }

      if (parts.roof && !hitObjectCap) {
        const roofY = floors * stepY;
        for (let r = 0; r < depthCols && !hitObjectCap; r += 1) {
          for (let c = 0; c < cols && !hitObjectCap; c += 1) {
            const lx = (c - (cols - 1) * 0.5) * stepX;
            const lz = (r - (depthCols - 1) * 0.5) * stepZ;
            addModule(parts.roof, 'roof', lx, roofY, lz, 0);
          }
        }
      }
    } else if (op.op === 'set_material') {
      materialOps.push({
        materialId: op.materialId || null,
        name: sanitizeObjectName(op.name || `AI_Material_${materialOps.length + 1}`),
        color: op.color || '#94a3b8',
        roughness: round4(Math.max(0, Math.min(1, Number(op.roughness ?? 0.65)))),
        metalness: round4(Math.max(0, Math.min(1, Number(op.metalness ?? 0.08)))),
        assetId: op.assetId || null,
        role: op.role || null,
        targetName: op.targetName || null,
        targets: Array.isArray(op.targets) ? [...op.targets] : [],
      });
    } else if (op.op === 'add_light') {
      const rawPos = Array.isArray(op.position) ? op.position : [10, 18, 12];
      const { position: cPos } = clampToBounds(rawPos, bounds);
      lights.push({
        kind: op.kind || 'directional',
        name: sanitizeObjectName(op.name || `AI_Light_${lights.length + 1}`),
        color: typeof op.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(op.color) ? op.color : '#fff7ed',
        intensity: Number.isFinite(op.intensity) ? round4(Math.max(0, op.intensity)) : 1.0,
        position: cPos,
      });
    } else if (op.op === 'add_spawn') {
      const { position: cPos, clamped } = clampToBounds(op.position, bounds);
      if (clamped) {
        warnings.push(`${opLabel}: Spawn Point ngoài bounds đã được kẹp vào Zone.`);
      }
      const y = getGroundY(cPos[0], cPos[2], 0);
      spawnPoints.push({
        name: sanitizeObjectName(op.name || `AI_Spawn_${spawnPoints.length + 1}`),
        position: [cPos[0], y, cPos[2]],
        rotation: Array.isArray(op.rotation)
          ? [round4(op.rotation[0]), round4(op.rotation[1]), round4(op.rotation[2])]
          : [0, 0, 0],
        tag: sanitizeObjectName(op.tag || 'player', 'player'),
      });
    } else if (op.op === 'add_trigger') {
      const min = [
        round4(Math.max(bounds.min[0], Math.min(bounds.max[0] - 0.5, op.bounds.min[0]))),
        round4(Math.max(bounds.min[1], Math.min(bounds.max[1] - 0.5, op.bounds.min[1]))),
        round4(Math.max(bounds.min[2], Math.min(bounds.max[2] - 0.5, op.bounds.min[2]))),
      ];
      const max = [
        round4(Math.max(min[0] + 0.5, Math.min(bounds.max[0], op.bounds.max[0]))),
        round4(Math.max(min[1] + 0.5, Math.min(bounds.max[1], op.bounds.max[1]))),
        round4(Math.max(min[2] + 0.5, Math.min(bounds.max[2], op.bounds.max[2]))),
      ];
      triggers.push({
        name: sanitizeObjectName(op.name || `AI_Trigger_${triggers.length + 1}`),
        bounds: { min, max },
        onEnter: sanitizeObjectName(op.onEnter || '', ''),
        onExit: sanitizeObjectName(op.onExit || '', ''),
      });
    }
  }

  if (hitObjectCap) {
    const msg = `Đã chạm giới hạn tối đa ${maxObjects} Object mỗi lần Apply.`;
    warnings.push(msg);
    clampsAndSkips.push({ stage: 'expand', opIndex: null, op: 'object_cap', field: 'maxObjects', requested: null, applied: maxObjects, reason: msg });
  }

  if (resolvedArea?.shape) {
    const inTarget = (position) => pointInWorldRegion(position, {
      regionId: 'ai_target', name: 'AI Target', shape: resolvedArea.shape,
    });
    const beforeCount = objects.length + proceduralObjects.length + lights.length + spawnPoints.length + triggers.length;
    for (let i = objects.length - 1; i >= 0; i -= 1) if (!inTarget(objects[i].position)) objects.splice(i, 1);
    let droppedCarvingPath = false;
    for (let i = proceduralObjects.length - 1; i >= 0; i -= 1) {
      const item = proceduralObjects[i];
      const type = item.generator?.type;
      const params = item.generator?.params || {};
      if (['terrain', 'ground', 'water'].includes(type)) {
        const shape = resolvedArea.shape;
        if ((shape.type !== 'rectangle' && shape.type !== 'rect') ||
            !Array.isArray(params.center) || !Array.isArray(params.size)) {
          proceduralObjects.splice(i, 1);
          continue;
        }
        const shapeMin = shape.min || shape.bounds?.min;
        const shapeMax = shape.max || shape.bounds?.max;
        const left = Math.max(bounds.min[0], shapeMin[0], params.center[0] - params.size[0] * 0.5);
        const right = Math.min(bounds.max[0], shapeMax[0], params.center[0] + params.size[0] * 0.5);
        const near = Math.max(bounds.min[2], shapeMin[1], params.center[1] - params.size[1] * 0.5);
        const far = Math.min(bounds.max[2], shapeMax[1], params.center[1] + params.size[1] * 0.5);
        if (right - left < 1 || far - near < 1) {
          proceduralObjects.splice(i, 1);
          continue;
        }
        params.center = [round4((left + right) * 0.5), round4((near + far) * 0.5)];
        params.size = [round4(right - left), round4(far - near)];
        continue;
      }
      if (type === 'path') {
        const pathPoints = Array.isArray(params.points) ? params.points : [];
        const halfWidth = Math.max(0.25, (Number(params.width) || 3) * 0.5);
        let contained = pathPoints.length >= 2;
        for (let pointIndex = 0; contained && pointIndex < pathPoints.length; pointIndex += 1) {
          const [x, z] = pathPoints[pointIndex].length >= 3
            ? [pathPoints[pointIndex][0], pathPoints[pointIndex][2]]
            : pathPoints[pointIndex];
          if (!inTarget([x, 0, z])) { contained = false; break; }
          if (pointIndex === pathPoints.length - 1) continue;
          const nextPoint = pathPoints[pointIndex + 1];
          const nx = nextPoint[0]; const nz = nextPoint.length >= 3 ? nextPoint[2] : nextPoint[1];
          const dx = nx - x; const dz = nz - z;
          const distance = Math.hypot(dx, dz);
          const steps = Math.max(1, Math.ceil(distance / halfWidth));
          const perpendicular = distance > 1e-8 ? [-dz / distance * halfWidth, dx / distance * halfWidth] : [halfWidth, 0];
          for (let step = 0; step <= steps && contained; step += 1) {
            const t = step / steps;
            const px = x + dx * t; const pz = z + dz * t;
            for (const sign of [-1, 1]) {
              if (!inTarget([px + perpendicular[0] * sign, 0, pz + perpendicular[1] * sign])) contained = false;
            }
          }
        }
        if (!contained) {
          droppedCarvingPath ||= Number(params.carveDepth) > 0;
          proceduralObjects.splice(i, 1);
        }
        continue;
      }
      const center = params.center || item.position;
      if (Array.isArray(center) && !inTarget([center[0], 0, center[1] ?? center[2]])) proceduralObjects.splice(i, 1);
    }
    if (droppedCarvingPath) terrainEdits.length = 0;
    for (let i = lights.length - 1; i >= 0; i -= 1) if (!inTarget(lights[i].position)) lights.splice(i, 1);
    for (let i = spawnPoints.length - 1; i >= 0; i -= 1) if (!inTarget(spawnPoints[i].position)) spawnPoints.splice(i, 1);
    for (let i = triggers.length - 1; i >= 0; i -= 1) {
      const trigger = triggers[i];
      const center = trigger.bounds.min.map((value, axis) => (value + trigger.bounds.max[axis]) * 0.5);
      if (!inTarget(center)) triggers.splice(i, 1);
    }
    const afterCount = objects.length + proceduralObjects.length + lights.length + spawnPoints.length + triggers.length;
    if (beforeCount !== afterCount) {
      const msg = `${beforeCount - afterCount} generated item(s) outside the selected Region were removed from the preview.`;
      warnings.push(msg);
      clampsAndSkips.push({ stage: 'expand', opIndex: null, op: 'area_clip', requested: beforeCount, applied: afterCount, reason: msg });
    }
  }

  const proceduralTypes = [...new Set(proceduralObjects.map((p) => p.type))];
  if (environmentSpec && !proceduralTypes.includes('environment')) {
    proceduralTypes.push('environment');
  }
  const proceduralCount = proceduralObjects.length + (environmentSpec ? 1 : 0);
  const totalTriangles = proceduralObjects.reduce(
    (sum, p) => sum + (p.cost?.triangles || 0),
    0
  );
  const autoGroundNeeded = !hasAnySurface && objects.length > 0;
  const generatedExtent = computeGeneratedExtent({
    proceduralObjects,
    objects,
    lights,
    spawnPoints,
    triggers,
  });

  return {
    ok: true,
    errors: [],
    warnings,
    clampsAndSkips,
    zoneBoundsAtGenerate,
    generatedExtent,
    plan,
    summary: plan.summary,
    seed: plan.seed,
    target: plan.target,
    objects,
    proceduralObjects,
    terrainEdits,
    environment: environmentSpec,
    missing: plan.missing || [],
    autoGroundNeeded,
    lights,
    spawnPoints,
    triggers,
    materialOps,
    stats: {
      opCount: plan.ops.length,
      objectCount: objects.length + proceduralObjects.length,
      assetObjectCount: objects.length,
      proceduralObjectCount: proceduralObjects.length,
      proceduralCount,
      proceduralTypes,
      totalTriangles,
      buildingCount,
      lightCount: lights.length,
      spawnCount: spawnPoints.length,
      triggerCount: triggers.length,
      materialOpCount: materialOps.length,
    },
  };
}
