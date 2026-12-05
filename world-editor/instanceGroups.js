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
  transforms = [],
  instanceIds = [],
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
  return {
    groupId: String(groupId),
    cellKey: String(cellKey),
    assetId: String(assetId),
    layerId: String(layerId),
    drawDistance: Math.max(1, Number(drawDistance) || 1500),
    windSway: Boolean(windSway),
    tintEnabled: Boolean(tintEnabled),
    count,
    source: String(source || 'manual'),
    transforms: packed,
    instanceIds: ids,
    provenance: Array.from({ length: count }, (_, index) => provenance[index] ? structuredClone(provenance[index]) : null),
  };
}

export function serializeInstanceGroup(group) {
  return {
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
}

export function buildInstanceMatrices(transforms, { includeColors = false } = {}) {
  const packed = transforms instanceof Float32Array ? transforms : new Float32Array(transforms || []);
  if (packed.length % INSTANCE_TRANSFORM_STRIDE !== 0) throw new Error('Foliage transform data has an invalid stride.');
  const count = packed.length / INSTANCE_TRANSFORM_STRIDE;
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
    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    const offset = index * 16;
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
    matrices[offset + 12] = x;
    matrices[offset + 13] = y;
    matrices[offset + 14] = z;
    matrices[offset + 15] = 1;
    if (colors) {
      const hue = packed[source + 7];
      const colorOffset = index * 3;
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
    const transform = [...instance.position, Number(instance.rotationY) || 0, ...(instance.scale || [1, 1, 1]), Number(instance.tintHue) || 0];
    const packed = new Float32Array(group.transforms.length + INSTANCE_TRANSFORM_STRIDE);
    packed.set(group.transforms);
    packed.set(transform, group.transforms.length);
    const ids = new Uint32Array(group.instanceIds.length + 1);
    ids.set(group.instanceIds);
    ids[ids.length - 1] = createInstanceId();
    group.transforms = packed;
    group.instanceIds = ids;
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
  const provenance = [...(group.provenance || [])];
  provenance.splice(index, 1);
  return { group: { ...createInstanceGroup({ ...group, transforms, instanceIds, provenance }), groupId: group.groupId }, removed, index };
}

export function setInstanceDrawDistance(group, distance) {
  return { ...createInstanceGroup(group), drawDistance: Math.max(1, Number(distance) || 1500) };
}
