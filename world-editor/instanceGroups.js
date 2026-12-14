export const INSTANCE_TRANSFORM_STRIDE = 8;
export const MAX_INSTANCE_GROUP_SIZE = 100_000;
export const MAX_CELL_INSTANCE_COUNT = 200_000;

export function instanceGroupPartitionKey(instance) {
  return [instance.cellKey, instance.assetId, instance.layerId].join('|');
}

export function createInstanceGroup({
  groupId,
  cellKey,
  assetId,
  layerId = 'layer_default',
  drawDistance = 1500,
  windSway = false,
  tintEnabled = false,
  castShadow = undefined,
  transforms = [],
  instanceIds = [],
  tilts = null,
  tintColors = null,
  provenance = [],
  source = 'manual',
} = {}) {
  const packed = transforms instanceof Float32Array ? transforms : new Float32Array(transforms);
  const ids = instanceIds instanceof Uint32Array ? instanceIds : new Uint32Array(instanceIds);
  const count = Math.floor(packed.length / INSTANCE_TRANSFORM_STRIDE);
  if (!groupId || !cellKey || !assetId || packed.length % INSTANCE_TRANSFORM_STRIDE !== 0 || ids.length !== count) {
    throw new Error('Instance Group shape is invalid.');
  }
  if (count > MAX_INSTANCE_GROUP_SIZE) throw new Error(`Instance Group exceeds ${MAX_INSTANCE_GROUP_SIZE} instances.`);
  const packedTilts = tilts != null ? (tilts instanceof Float32Array ? tilts : new Float32Array(tilts)) : null;
  if (packedTilts && packedTilts.length !== count * 2) {
    throw new Error('Instance Group tilts length must be count * 2.');
  }
  const packedTintColors = tintColors != null ? (tintColors instanceof Float32Array ? tintColors : new Float32Array(tintColors)) : null;
  if (packedTintColors && packedTintColors.length !== count * 3) {
    throw new Error('Instance Group tintColors length must be count * 3.');
  }
  const group = {
    groupId: String(groupId),
    cellKey: String(cellKey),
    assetId: String(assetId),
    layerId: String(layerId),
    drawDistance: Math.max(1, Number(drawDistance) || 1500),
    windSway: Boolean(windSway),
    tintEnabled: Boolean(tintEnabled || packedTintColors),
    count,
    source: String(source || 'manual'),
    transforms: packed,
    instanceIds: ids,
    provenance: Array.from({ length: count }, (_, index) => provenance[index] ? structuredClone(provenance[index]) : null),
  };
  if (castShadow !== undefined) group.castShadow = Boolean(castShadow);
  if (packedTilts) group.tilts = packedTilts;
  if (packedTintColors) group.tintColors = packedTintColors;
  return group;
}

export function serializeInstanceGroup(group) {
  const out = {
    groupId: group.groupId,
    cellKey: group.cellKey,
    assetId: group.assetId,
    layerId: group.layerId,
    drawDistance: group.drawDistance,
    windSway: Boolean(group.windSway),
    tintEnabled: Boolean(group.tintEnabled),
    count: group.count,
    source: group.source,
    transforms: Array.from(group.transforms || []),
    instanceIds: Array.from(group.instanceIds || []),
    provenance: Array.from({ length: group.count }, (_, index) => group.provenance?.[index] ? structuredClone(group.provenance[index]) : null),
  };
  if (group.castShadow !== undefined) out.castShadow = Boolean(group.castShadow);
  if (group.tilts) out.tilts = Array.from(group.tilts);
  if (group.tintColors) out.tintColors = Array.from(group.tintColors);
  return out;
}

export function buildInstanceMatrices(transforms, { includeColors = false, tilts = null, tintColors = null } = {}) {
  const packed = transforms instanceof Float32Array ? transforms : new Float32Array(transforms || []);
  if (packed.length % INSTANCE_TRANSFORM_STRIDE !== 0) throw new Error('Foliage transform data has an invalid stride.');
  const count = packed.length / INSTANCE_TRANSFORM_STRIDE;
  const packedTilts = tilts != null ? (tilts instanceof Float32Array ? tilts : new Float32Array(tilts)) : null;
  const packedTintColors = tintColors != null ? (tintColors instanceof Float32Array ? tintColors : new Float32Array(tintColors)) : null;
  const hasTilts = Boolean(packedTilts && packedTilts.length >= count * 2);
  const hasTintColors = Boolean(packedTintColors && packedTintColors.length >= count * 3);
  const matrices = new Float32Array(count * 16);
  const colors = includeColors ? new Float32Array(count * 3) : null;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxScale = 1;
  for (let index = 0; index < count; index += 1) {
    const source = index * INSTANCE_TRANSFORM_STRIDE;
    const x = packed[source];
    const y = packed[source + 1];
    const z = packed[source + 2];
    const yaw = packed[source + 3];
    const sx = packed[source + 4];
    const sy = packed[source + 5];
    const sz = packed[source + 6];
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    maxScale = Math.max(maxScale, Math.abs(sx), Math.abs(sy), Math.abs(sz));
    const offset = index * 16;
    if (!hasTilts) {
      const cosine = Math.cos(yaw);
      const sine = Math.sin(yaw);
      matrices[offset] = cosine * sx;
      matrices[offset + 1] = 0;
      matrices[offset + 2] = -sine * sx;
      matrices[offset + 3] = 0;
      matrices[offset + 4] = 0;
      matrices[offset + 5] = sy;
      matrices[offset + 6] = 0;
      matrices[offset + 7] = 0;
      matrices[offset + 8] = sine * sz;
      matrices[offset + 9] = 0;
      matrices[offset + 10] = cosine * sz;
      matrices[offset + 11] = 0;
    } else {
      // Exact Euler YXZ: R_y(yaw) * R_x(tiltX) * R_z(tiltZ) * diag(sx, sy, sz)
      const tiltX = packedTilts[index * 2];
      const tiltZ = packedTilts[index * 2 + 1];
      const cy = Math.cos(yaw);
      const syAngle = Math.sin(yaw);
      const cx = Math.cos(tiltX);
      const sxAngle = Math.sin(tiltX);
      const cz = Math.cos(tiltZ);
      const szAngle = Math.sin(tiltZ);

      const r00 = cy * cz + syAngle * sxAngle * szAngle;
      const r10 = cx * szAngle;
      const r20 = -syAngle * cz + cy * sxAngle * szAngle;

      const r01 = -cy * szAngle + syAngle * sxAngle * cz;
      const r11 = cx * cz;
      const r21 = syAngle * szAngle + cy * sxAngle * cz;

      const r02 = syAngle * cx;
      const r12 = -sxAngle;
      const r22 = cy * cx;

      matrices[offset] = r00 * sx;
      matrices[offset + 1] = r10 * sx;
      matrices[offset + 2] = r20 * sx;
      matrices[offset + 3] = 0;
      matrices[offset + 4] = r01 * sy;
      matrices[offset + 5] = r11 * sy;
      matrices[offset + 6] = r21 * sy;
      matrices[offset + 7] = 0;
      matrices[offset + 8] = r02 * sz;
      matrices[offset + 9] = r12 * sz;
      matrices[offset + 10] = r22 * sz;
      matrices[offset + 11] = 0;
    }
    matrices[offset + 12] = x;
    matrices[offset + 13] = y;
    matrices[offset + 14] = z;
    matrices[offset + 15] = 1;
    if (colors) {
      const colorOffset = index * 3;
      if (hasTintColors) {
        colors[colorOffset] = packedTintColors[colorOffset];
        colors[colorOffset + 1] = packedTintColors[colorOffset + 1];
        colors[colorOffset + 2] = packedTintColors[colorOffset + 2];
      } else {
        const hue = packed[source + 7];
        if (!hue) {
          colors[colorOffset] = 1;
          colors[colorOffset + 1] = 1;
          colors[colorOffset + 2] = 1;
        } else {
          const h = ((hue % 1) + 1) % 1;
          const s = 0.78;
          const l = 0.6;
          const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
          const p = 2 * l - q;
          const channel = (t) => {
            let normalized = t;
            if (normalized < 0) normalized += 1;
            if (normalized > 1) normalized -= 1;
            if (normalized < 1 / 6) return p + (q - p) * 6 * normalized;
            if (normalized < 1 / 2) return q;
            if (normalized < 2 / 3) return p + (q - p) * (2 / 3 - normalized) * 6;
            return p;
          };
          colors[colorOffset] = channel(h + 1 / 3);
          colors[colorOffset + 1] = channel(h);
          colors[colorOffset + 2] = channel(h - 1 / 3);
        }
      }
    }
  }
  return { matrices, colors, minY, maxY, maxScale };
}

export function validateInstanceGroup(group) {
  const errors = [];
  if (!group || typeof group !== 'object') return { valid: false, errors: ['Instance Group is missing.'] };
  if (typeof group.groupId !== 'string' || !group.groupId.trim()) errors.push('Instance Group ID is invalid.');
  if (typeof group.cellKey !== 'string' || !/^-?\d+,-?\d+$/.test(group.cellKey)) errors.push('Instance Group Cell key is invalid.');
  if (typeof group.assetId !== 'string' || !group.assetId.trim()) errors.push('Instance Group Asset ID is invalid.');
  if (typeof group.layerId !== 'string' || !group.layerId.trim()) errors.push('Instance Group Layer ID is invalid.');
  const transforms = group.transforms;
  const ids = group.instanceIds;
  if (!Array.isArray(transforms) && !(transforms instanceof Float32Array)) errors.push('Instance Group transforms must be packed float data.');
  if (!Array.isArray(ids) && !(ids instanceof Uint32Array)) errors.push('Instance Group IDs must be packed unsigned integers.');
  if (transforms?.length % INSTANCE_TRANSFORM_STRIDE !== 0) errors.push('Instance Group transform array length is invalid.');
  const count = Number(group.count ?? (transforms?.length / INSTANCE_TRANSFORM_STRIDE));
  if (!Number.isInteger(count) || count < 0 || count > MAX_INSTANCE_GROUP_SIZE) errors.push('Instance Group count is outside the supported range.');
  if (transforms?.length !== count * INSTANCE_TRANSFORM_STRIDE || ids?.length !== count) errors.push('Instance Group arrays do not match the instance count.');
  if (transforms && Array.from(transforms).some((value) => !Number.isFinite(value))) errors.push('Instance Group contains a non-finite transform.');
  if (group.tilts != null) {
    if ((!Array.isArray(group.tilts) && !(group.tilts instanceof Float32Array)) || group.tilts.length !== count * 2) {
      errors.push('Instance Group tilts array length does not match count * 2.');
    } else if (Array.from(group.tilts).some((v) => !Number.isFinite(v))) {
      errors.push('Instance Group contains a non-finite tilt.');
    }
  }
  if (group.tintColors != null) {
    if ((!Array.isArray(group.tintColors) && !(group.tintColors instanceof Float32Array)) || group.tintColors.length !== count * 3) {
      errors.push('Instance Group tintColors array length does not match count * 3.');
    } else if (Array.from(group.tintColors).some((v) => !Number.isFinite(v) || v < 0)) {
      errors.push('Instance Group contains an invalid tintColor.');
    }
  }
  if (Array.isArray(group.provenance) && group.provenance.length !== count) errors.push('Instance Group provenance length does not match count.');
  return { valid: errors.length === 0, errors };
}

export function appendInstancesToGroups(groups, instances, {
  createGroupId,
  createInstanceId,
  drawDistance = 1500,
  source = 'manual',
} = {}) {
  const next = [...groups];
  const cloned = new Set();
  const map = new Map(next.map((group, index) => [`${group.cellKey}|${group.assetId}|${group.layerId}`, index]));
  const perCell = new Map();
  for (const group of groups) perCell.set(group.cellKey, (perCell.get(group.cellKey) || 0) + group.count);
  for (const instance of instances) {
    const key = instanceGroupPartitionKey(instance);
    const cellCount = (perCell.get(instance.cellKey) || 0) + 1;
    if (cellCount > MAX_CELL_INSTANCE_COUNT) {
      throw new Error(`Cell ${instance.cellKey} foliage limit ${MAX_CELL_INSTANCE_COUNT.toLocaleString()} would be exceeded.`);
    }
    perCell.set(instance.cellKey, cellCount);
    let groupIndex = map.get(key);
    if (groupIndex !== undefined && next[groupIndex].count >= MAX_INSTANCE_GROUP_SIZE) {
      throw new Error(`Instance Group ${key} has reached its ${MAX_INSTANCE_GROUP_SIZE.toLocaleString()} instance limit.`);
    }
    if (groupIndex === undefined) {
      const group = createInstanceGroup({
        groupId: createGroupId(),
        cellKey: instance.cellKey,
        assetId: instance.assetId,
        layerId: instance.layerId,
        drawDistance: instance.drawDistance || drawDistance,
        windSway: instance.windSway ?? true,
        castShadow: instance.castShadow,
        source: instance.source || source,
        transforms: [], instanceIds: [], provenance: [],
      });
      groupIndex = next.push(group) - 1;
      map.set(key, groupIndex);
      cloned.add(groupIndex);
    } else if (!cloned.has(groupIndex)) {
      next[groupIndex] = createInstanceGroup(next[groupIndex]);
      cloned.add(groupIndex);
    }
    const group = next[groupIndex];
    const prevCount = group.count;
    const transform = [...instance.position, Number(instance.rotationY) || 0, ...(instance.scale || [1, 1, 1]), Number(instance.tintHue) || 0];
    const packed = new Float32Array(group.transforms.length + INSTANCE_TRANSFORM_STRIDE);
    packed.set(group.transforms);
    packed.set(transform, group.transforms.length);
    const ids = new Uint32Array(group.instanceIds.length + 1);
    ids.set(group.instanceIds);
    ids[ids.length - 1] = createInstanceId();
    group.transforms = packed;
    group.instanceIds = ids;
    if (group.tilts || instance.tiltX || instance.tiltZ) {
      const nextTilts = new Float32Array((prevCount + 1) * 2);
      if (group.tilts) nextTilts.set(group.tilts);
      nextTilts[prevCount * 2] = Number(instance.tiltX) || 0;
      nextTilts[prevCount * 2 + 1] = Number(instance.tiltZ) || 0;
      group.tilts = nextTilts;
    }
    if (group.tintColors || Array.isArray(instance.tintColor)) {
      const nextColors = new Float32Array((prevCount + 1) * 3);
      if (group.tintColors) {
        nextColors.set(group.tintColors);
      } else {
        for (let k = 0; k < prevCount; k += 1) {
          nextColors[k * 3] = 1;
          nextColors[k * 3 + 1] = 1;
          nextColors[k * 3 + 2] = 1;
        }
      }
      const c = instance.tintColor || [1, 1, 1];
      nextColors[prevCount * 3] = Number(c[0] ?? 1);
      nextColors[prevCount * 3 + 1] = Number(c[1] ?? 1);
      nextColors[prevCount * 3 + 2] = Number(c[2] ?? 1);
      group.tintColors = nextColors;
      group.tintEnabled = true;
    }
    if (transform[7] !== 0) group.tintEnabled = true;
    group.provenance.push(instance.generatedBy ? structuredClone(instance.generatedBy) : null);
    group.count += 1;
  }
  return next;
}

function hash32(value) {
  let x = Number(value) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

export function generateFoliageBrushInstances({
  center,
  radius,
  density = 0.1,
  seed = 1,
  assetId,
  cellSize = 256,
  layerId = 'layer_default',
  getHeightAt = () => 0,
  scaleRange = [0.8, 1.2],
} = {}) {
  if (!Array.isArray(center) || center.length < 2 || !center.slice(0, 2).every(Number.isFinite)) {
    throw new TypeError('Foliage brush center must be finite world X/Z coordinates.');
  }
  if (!assetId || !Number.isFinite(radius) || radius <= 0 || !Number.isFinite(cellSize) || cellSize <= 0) {
    throw new RangeError('Foliage brush requires an Asset, positive radius, and positive Cell size.');
  }
  const safeDensity = Math.min(4, Math.max(0.001, Number(density) || 0.1));
  const spacing = Math.sqrt(1 / safeDensity);
  const [cx, cz] = center;
  const minGX = Math.floor((cx - radius) / spacing);
  const maxGX = Math.floor((cx + radius) / spacing);
  const minGZ = Math.floor((cz - radius) / spacing);
  const maxGZ = Math.floor((cz + radius) / spacing);
  const scaleMin = Math.max(0.01, Number(scaleRange[0]) || 0.8);
  const scaleMax = Math.max(scaleMin, Number(scaleRange[1]) || 1.2);
  const instances = [];
  for (let gz = minGZ; gz <= maxGZ; gz += 1) {
    for (let gx = minGX; gx <= maxGX; gx += 1) {
      const index = hash32(hash32(seed) ^ hash32(gx) ^ Math.imul(hash32(gz), 31));
      const jitterX = ((hash32(index ^ 0xa511e9b3) / 0xffffffff) - 0.5) * spacing * 0.8;
      const jitterZ = ((hash32(index ^ 0x63d83595) / 0xffffffff) - 0.5) * spacing * 0.8;
      const x = gx * spacing + jitterX;
      const z = gz * spacing + jitterZ;
      if ((x - cx) ** 2 + (z - cz) ** 2 > radius ** 2) continue;
      const yaw = (hash32(index ^ 0xb5297a4d) / 0xffffffff) * Math.PI * 2;
      const scale = scaleMin + (hash32(index ^ 0x68e31da4) / 0xffffffff) * (scaleMax - scaleMin);
      instances.push({
        assetId,
        layerId,
        position: [x, Number(getHeightAt(x, z)) || 0, z],
        rotationY: yaw,
        scale: [scale, scale, scale],
        tintHue: 0,
        cellKey: `${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`,
      });
    }
  }
  return instances;
}

export function removeInstanceFromGroup(group, instanceId) {
  const index = Array.from(group.instanceIds).indexOf(Number(instanceId));
  if (index < 0) return { group: createInstanceGroup(group), removed: null, index: -1 };
  const start = index * INSTANCE_TRANSFORM_STRIDE;
  const removed = {
    instanceId: Number(group.instanceIds[index]),
    transform: Array.from(group.transforms.slice(start, start + INSTANCE_TRANSFORM_STRIDE)),
    provenance: group.provenance?.[index] ? structuredClone(group.provenance[index]) : null,
  };
  const transforms = new Float32Array(group.transforms.length - INSTANCE_TRANSFORM_STRIDE);
  transforms.set(group.transforms.slice(0, start));
  transforms.set(group.transforms.slice(start + INSTANCE_TRANSFORM_STRIDE), start);
  const instanceIds = new Uint32Array(group.instanceIds.length - 1);
  instanceIds.set(group.instanceIds.slice(0, index));
  instanceIds.set(group.instanceIds.slice(index + 1), index);
  let tilts = null;
  if (group.tilts) {
    tilts = new Float32Array((group.count - 1) * 2);
    tilts.set(group.tilts.slice(0, index * 2));
    tilts.set(group.tilts.slice((index + 1) * 2), index * 2);
  }
  let tintColors = null;
  if (group.tintColors) {
    tintColors = new Float32Array((group.count - 1) * 3);
    tintColors.set(group.tintColors.slice(0, index * 3));
    tintColors.set(group.tintColors.slice((index + 1) * 3), index * 3);
  }
  const provenance = [...(group.provenance || [])];
  provenance.splice(index, 1);
  return {
    group: {
      ...createInstanceGroup({ ...group, transforms, instanceIds, tilts, tintColors, provenance }),
      groupId: group.groupId,
    },
    removed,
    index,
  };
}

export function setInstanceDrawDistance(group, distance) {
  return { ...createInstanceGroup(group), drawDistance: Math.max(1, Number(distance) || 1500) };
}
