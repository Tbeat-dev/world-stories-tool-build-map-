/**
 * Phase 5: Deterministic Spatial Expansion Engine
 * - Uses seeded PRNG (mulberry32) so identical Plan + Seed -> identical coordinates.
 * - Expands place, scatter, line, grid, ring, add_light, add_spawn, add_trigger.
 * - Enforces Zone bounds clamping, minSpacing + catalog footprintRadius,
 *   Terrain height sampling (falls back to y=0 / bounds.min[1]), and max 500 objects.
 */

import {
  MAX_APPLY_OBJECTS,
  sanitizeObjectName,
  validateBuildPlan,
} from './buildPlan.js';
import { normalizeAssetCatalog } from './catalog.js';
import { isAiObject } from './provenance.js';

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

function decodeRLEHeights(runs, expectedLength) {
  const out = [];
  if (!Array.isArray(runs) || runs.length === 0) {
    return new Array(expectedLength).fill(0);
  }
  if (Array.isArray(runs[0])) {
    for (const entry of runs) {
      const count = Math.max(0, Number.parseInt(entry[0], 10) || 0);
      const val = Number(entry[1]) || 0;
      for (let i = 0; i < count; i += 1) out.push(val);
    }
  } else {
    for (let i = 0; i < runs.length; i += 2) {
      const count = Math.max(0, Number.parseInt(runs[i], 10) || 0);
      const val = Number(runs[i + 1]) || 0;
      for (let k = 0; k < count; k += 1) out.push(val);
    }
  }
  while (out.length < expectedLength) out.push(0);
  if (out.length > expectedLength) out.length = expectedLength;
  return out;
}

function sampleTerrainHeight(terrains, x, z, zoneId = null) {
  if (!Array.isArray(terrains) || terrains.length === 0) return null;
  const candidates = zoneId
    ? terrains.filter((t) => t.zoneId === zoneId)
    : terrains;
  for (const ter of candidates) {
    const cx = ter.position?.[0] ?? 0;
    const baseY = ter.position?.[1] ?? 0;
    const cz = ter.position?.[2] ?? 0;
    const halfW = ter.width * 0.5;
    const halfD = ter.depth * 0.5;
    if (x < cx - halfW || x > cx + halfW || z < cz - halfD || z > cz + halfD) {
      continue;
    }
    const res = ter.resolution;
    const grid = decodeRLEHeights(ter.heights, res * res);
    const u = ((x - (cx - halfW)) / ter.width) * (res - 1);
    const v = ((z - (cz - halfD)) / ter.depth) * (res - 1);
    const x0 = Math.max(0, Math.min(res - 1, Math.floor(u)));
    const z0 = Math.max(0, Math.min(res - 1, Math.floor(v)));
    const x1 = Math.min(res - 1, x0 + 1);
    const z1 = Math.min(res - 1, z0 + 1);
    const fx = u - x0;
    const fz = v - z0;
    const h00 = grid[z0 * res + x0];
    const h10 = grid[z0 * res + x1];
    const h01 = grid[z1 * res + x0];
    const h11 = grid[z1 * res + x1];
    const h0 = h00 * (1 - fx) + h10 * fx;
    const h1 = h01 * (1 - fx) + h11 * fx;
    return round4(baseY + h0 * (1 - fz) + h1 * fz);
  }
  return null;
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

export function expandBuildPlan(
  rawPlan,
  {
    worldState = null,
    assets = null,
    targetMode = null,
    targetZoneId = null,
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
  });

  if (!validation.valid) {
    return {
      ok: false,
      errors: validation.errors,
      warnings: validation.warnings,
      plan: validation.normalizedPlan,
      objects: [],
      lights: [],
      spawnPoints: [],
      triggers: [],
      materialOps: [],
      stats: { opCount: 0, objectCount: 0, buildingCount: 0, lightCount: 0, spawnCount: 0, triggerCount: 0, materialOpCount: 0 },
    };
  }

  const plan = validation.normalizedPlan;
  const warnings = [...validation.warnings];
  const bounds = plan.target.bounds;
  const resolvedMode = plan.target.mode;
  const resolvedZoneId = plan.target.zoneId;
  const terrains = worldState ? worldState.getTerrains() : [];

  const getGroundY = (x, z, explicitOffset = 0) => {
    const zTer = resolvedZoneId
      ? sampleTerrainHeight(terrains, x, z, resolvedZoneId)
      : null;
    const anyTer = zTer !== null ? zTer : sampleTerrainHeight(terrains, x, z, null);
    const baseY = anyTer !== null ? anyTer : bounds.min[1] <= 0 && bounds.max[1] >= 0 ? 0 : bounds.min[1];
    return round4(Math.max(bounds.min[1], Math.min(bounds.max[1], baseY + explicitOffset)));
  };

  // Seed occupied footprints from existing objects in target zone (excluding AI objects on replace_zone)
  const occupied = [];
  if (worldState && resolvedZoneId && (resolvedMode === 'add_to_zone' || resolvedMode === 'replace_zone')) {
    const existing = worldState.getObjectsInZone(resolvedZoneId);
    for (const obj of existing) {
      if (obj.type === 'group' || obj.type === 'building') continue;
      if (resolvedMode === 'replace_zone' && isAiObject(obj)) continue;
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
      const rotation = op.rotation
        ? [round4(op.rotation[0]), round4(op.rotation[1]), round4(op.rotation[2])]
        : [0, 0, 0];

      const { position: clampedXZ, clamped } = clampToBounds(op.position, bounds);
      if (clamped) {
        warnings.push(`${opLabel}: tọa độ ngoài bounds nên đã được kẹp vào trong Zone.`);
      }
      const hasTerrain = terrains.length > 0;
      const y =
        cat.placement === 'ground' && (hasTerrain || Math.abs(op.position[1]) < 1e-6)
          ? getGroundY(clampedXZ[0], clampedXZ[2], 0)
          : clampedXZ[1];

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
        },
        radius
      );
    } else if (op.op === 'scatter') {
      if (objects.length >= maxObjects) {
        hitObjectCap = true;
        break;
      }
      const cat = assetMap.get(op.assetId);
      const region = op.region;
      const avoidList = Array.isArray(op.avoid) ? op.avoid : [];
      const minSpacing = Number(op.minSpacing) || 0;
      const sMin = op.scaleRange ? Number(op.scaleRange[0]) : cat.defaultScale;
      const sMax = op.scaleRange ? Number(op.scaleRange[1]) : cat.defaultScale;
      const randomYaw = op.randomYaw !== false;

      let placedHere = 0;
      const desired = Math.min(op.count, maxObjects - objects.length);
      if (desired < op.count) {
        hitObjectCap = true;
      }
      const maxAttempts = Math.min(Math.max(desired * 35, 120), 15000);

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

        const s = round4(sMin + rand() * (sMax - sMin));
        const yaw = randomYaw ? round4(rand() * 360) : 0;
        const radius = cat.footprintRadius * s;

        if (!hasSpace(rx, rz, radius, minSpacing)) {
          continue;
        }

        const y = getGroundY(rx, rz, 0);
        const ok = pushObject(
          {
            assetId: cat.assetId,
            name: sanitizeObjectName(`${cat.name}_${String(objects.length + 1).padStart(3, '0')}`),
            position: [round4(rx), y, round4(rz)],
            rotation: [0, yaw, 0],
            scale: [s, s, s],
            assetSize: [...cat.size],
          },
          radius
        );
        if (!ok) break;
        placedHere += 1;
      }

      if (placedHere < op.count) {
        warnings.push(
          `${opLabel}: Đã đặt ${placedHere}/${op.count} đối tượng (${cat.name}) do khoảng trống hoặc giới hạn an toàn.`
        );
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
        const y = getGroundY(cPos[0], cPos[2], 0);
        pushObject(
          {
            assetId: cat.assetId,
            name: sanitizeObjectName(`${cat.name}_${String(objects.length + 1).padStart(3, '0')}`),
            position: [cPos[0], y, cPos[2]],
            rotation: [0, op.alignYaw === false ? 0 : yawDeg, 0],
            scale: [...scale],
            assetSize: [...cat.size],
          },
          radius
        );
      }
      if (clampedAny) {
        warnings.push(`${opLabel}: một số điểm ngoài bounds đã được kẹp vào Zone.`);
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
          const y = getGroundY(cPos[0], cPos[2], 0);
          pushObject(
            {
              assetId: cat.assetId,
              name: sanitizeObjectName(`${cat.name}_${String(objects.length + 1).padStart(3, '0')}`),
              position: [cPos[0], y, cPos[2]],
              rotation: [0, 0, 0],
              scale: [...scale],
              assetSize: [...cat.size],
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
        const y = getGroundY(cPos[0], cPos[2], 0);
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
      const groundY = getGroundY(cOrigin[0], cOrigin[2], 0);
      const rotY = Number(op.rotationY) || 0;
      const rad = (rotY * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      const cols = Math.max(1, Number(op.cols) || 2);
      const depthCols = Math.max(1, Number(op.depthCols) || 2);
      const floors = Math.max(1, Number(op.floors) || 1);
      const totalW = cols * stepX;
      const totalD = depthCols * stepZ;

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
    warnings.push(`Đã chạm giới hạn tối đa ${maxObjects} Object mỗi lần Apply.`);
  }

  return {
    ok: true,
    errors: [],
    warnings,
    plan,
    summary: plan.summary,
    seed: plan.seed,
    target: plan.target,
    objects,
    lights,
    spawnPoints,
    triggers,
    materialOps,
    stats: {
      opCount: plan.ops.length,
      objectCount: objects.length,
      buildingCount,
      lightCount: lights.length,
      spawnCount: spawnPoints.length,
      triggerCount: triggers.length,
      materialOpCount: materialOps.length,
    },
  };
}
