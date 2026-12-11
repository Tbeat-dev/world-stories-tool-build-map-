import { fbm2D, round4 } from './ai/generators/noise.js';

export const TERRAIN_TILE_RESOLUTION = 257;
export const TERRAIN_TILE_LOD_STEPS = [1, 2, 4];

export function terrainTileKey(tx, tz) {
  if (!Number.isInteger(tx) || !Number.isInteger(tz)) throw new Error('Tile coordinates must be integers.');
  return `${tx},${tz}`;
}

export function parseTerrainTileKey(key) {
  const match = /^(-?\d+),(-?\d+)$/.exec(String(key));
  return match ? [Number(match[1]), Number(match[2])] : null;
}

export function createTerrainTileSet({
  terrainSetId = 'terrain_tiles_0001',
  name = 'Open World Terrain',
  tileSize = 256,
  origin = [0, 0],
  worldBounds = null,
  seed = 1,
  heightScale = 120,
  baseHeight = 0,
  noise = {},
  palette = 'meadow',
  legacySource = null,
  heightOverrides = {},
  layers = [],
} = {}) {
  const size = Math.max(1, Number(tileSize) || 256);
  return {
    terrainSetId: String(terrainSetId),
    name: String(name),
    tileSize: size,
    resolution: TERRAIN_TILE_RESOLUTION,
    origin: [Number(origin[0]) || 0, Number(origin[1]) || 0],
    worldBounds: worldBounds ? { ...worldBounds } : null,
    seed: Math.floor(Number(seed) || 1),
    heightScale: Math.max(0, Number(heightScale) || 0),
    baseHeight: Number(baseHeight) || 0,
    noise: {
      frequency: Number(noise.frequency) || 0.004,
      octaves: Math.max(1, Math.min(6, Math.round(Number(noise.octaves) || 4))),
      persistence: Number(noise.persistence) || 0.5,
      lacunarity: Number(noise.lacunarity) || 2,
    },
    palette: String(palette || 'meadow'),
    ...(legacySource ? { legacySource: structuredClone(legacySource) } : {}),
    heightOverrides: { ...heightOverrides },
    ...(Array.isArray(layers) && layers.length > 0 ? { layers: structuredClone(layers.slice(0, 4)) } : {}),
  };
}

function inBounds(x, z, bounds) {
  if (!bounds) return true;
  return x >= bounds.minX - 1e-6 && x <= bounds.maxX + 1e-6 && z >= bounds.minZ - 1e-6 && z <= bounds.maxZ + 1e-6;
}

function legacyHeightAt(source, x, z) {
  if (!source || !inBounds(x, z, source.bounds)) return null;
  const values = source.heights;
  const res = source.resolution;
  if (!Array.isArray(values) || !Number.isInteger(res) || values.length !== res * res) return null;
  const u = Math.max(0, Math.min(1, (x - source.bounds.minX) / (source.bounds.maxX - source.bounds.minX))) * (res - 1);
  const v = Math.max(0, Math.min(1, (z - source.bounds.minZ) / (source.bounds.maxZ - source.bounds.minZ))) * (res - 1);
  const x0 = Math.floor(u); const z0 = Math.floor(v);
  const x1 = Math.min(res - 1, x0 + 1); const z1 = Math.min(res - 1, z0 + 1);
  const tx = u - x0; const tz = v - z0;
  const a = values[z0 * res + x0] * (1 - tx) + values[z0 * res + x1] * tx;
  const b = values[z1 * res + x0] * (1 - tx) + values[z1 * res + x1] * tx;
  return round4(source.position[1] + a * (1 - tz) + b * tz);
}

function baseTerrainHeight(set, x, z) {
  const baked = legacyHeightAt(set.legacySource, x, z);
  if (baked !== null) return baked;
  if (set.legacySource && !inBounds(x, z, set.legacySource.bounds)) return null;
  const n = fbm2D(x, z, { seed: set.seed, ...set.noise });
  return round4(set.baseHeight + Math.pow(n, 1.15) * set.heightScale);
}

function latticeHeight(set, gx, gz) {
  const key = `${gx},${gz}`;
  const override = set.heightOverrides?.[key];
  return Number.isFinite(override) ? Number(override) : baseTerrainHeight(set, gx, gz);
}

export function sampleTerrainTileSetHeight(set, x, z) {
  if (!set || !Number.isFinite(x) || !Number.isFinite(z)) return null;
  if (set.legacySource && !inBounds(x, z, set.legacySource.bounds)) return null;
  if (Number.isInteger(x) && Number.isInteger(z)) return latticeHeight(set, x, z);
  const x0 = Math.floor(x); const z0 = Math.floor(z);
  const x1 = x0 + 1; const z1 = z0 + 1;
  const samples = [latticeHeight(set, x0, z0), latticeHeight(set, x1, z0), latticeHeight(set, x0, z1), latticeHeight(set, x1, z1)];
  if (samples.some((value) => value === null)) return baseTerrainHeight(set, x, z);
  const tx = x - x0; const tz = z - z0;
  const a = samples[0] * (1 - tx) + samples[1] * tx;
  const b = samples[2] * (1 - tx) + samples[3] * tx;
  return round4(a * (1 - tz) + b * tz);
}

export function getTerrainTileKeys(bounds, tileSize = 256, origin = [0, 0]) {
  if (!bounds) return [];
  const size = Math.max(1, Number(tileSize) || 256);
  const tx0 = Math.floor((bounds.minX - origin[0]) / size);
  const tz0 = Math.floor((bounds.minZ - origin[1]) / size);
  const tx1 = Math.floor((bounds.maxX - 1e-7 - origin[0]) / size);
  const tz1 = Math.floor((bounds.maxZ - 1e-7 - origin[1]) / size);
  const keys = [];
  for (let tz = tz0; tz <= tz1; tz += 1) for (let tx = tx0; tx <= tx1; tx += 1) keys.push(terrainTileKey(tx, tz));
  return keys;
}

export function getTerrainTileBounds(set, key) {
  const coords = parseTerrainTileKey(key);
  if (!coords) return null;
  const [tx, tz] = coords;
  const x = set.origin[0] + tx * set.tileSize;
  const z = set.origin[1] + tz * set.tileSize;
  return { minX: x, minZ: z, maxX: x + set.tileSize, maxZ: z + set.tileSize };
}

export function generateTerrainTileHeights(set, key) {
  const bounds = getTerrainTileBounds(set, key);
  if (!bounds) throw new Error(`Invalid terrain tile key: ${key}`);
  const segments = set.resolution - 1;
  const heights = new Float32Array(set.resolution * set.resolution);
  for (let z = 0; z <= segments; z += 1) {
    for (let x = 0; x <= segments; x += 1) {
      const wx = bounds.minX + (x / segments) * set.tileSize;
      const wz = bounds.minZ + (z / segments) * set.tileSize;
      heights[z * set.resolution + x] = sampleTerrainTileSetHeight(set, wx, wz) ?? 0;
    }
  }
  return heights;
}

export function getTerrainTileSignature(set, key) {
  const bounds = getTerrainTileBounds(set, key);
  if (!bounds) return 'invalid';
  const edits = Object.entries(set.heightOverrides || {})
    .filter(([gridKey]) => {
      const [x, z] = gridKey.split(',').map(Number);
      return x >= bounds.minX - 1 && x <= bounds.maxX + 1 && z >= bounds.minZ - 1 && z <= bounds.maxZ + 1;
    })
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    terrainSetId: set.terrainSetId,
    tileSize: set.tileSize,
    resolution: set.resolution,
    origin: set.origin,
    seed: set.seed,
    heightScale: set.heightScale,
    baseHeight: set.baseHeight,
    noise: set.noise,
    legacySource: set.legacySource ? {
      sourceTerrainId: set.legacySource.sourceTerrainId,
      resolution: set.legacySource.resolution,
      bounds: set.legacySource.bounds,
      position: set.legacySource.position,
    } : null,
    edits,
  });
}

export function buildTerrainTileMeshData(set, key, lodStep = 1, skirtDepth = 2) {
  const step = TERRAIN_TILE_LOD_STEPS.includes(lodStep) ? lodStep : 1;
  const bounds = getTerrainTileBounds(set, key);
  if (!bounds) throw new Error(`Invalid terrain tile key: ${key}`);
  const tileSize = set.tileSize;
  const cells = Math.round((set.resolution - 1) / step);
  const edge = cells + 1;
  const topCount = edge * edge;
  const positions = [];
  const normals = [];
  const indices = [];
  const sampleStep = tileSize / (set.resolution - 1);
  const fineHeights = generateTerrainTileHeights(set, key);
  const normalAt = (wx, wz) => {
    const e = Math.max(sampleStep, 1);
    const localX = Math.round((wx - bounds.minX) / sampleStep);
    const localZ = Math.round((wz - bounds.minZ) / sampleStep);
    const ownHeight = fineHeights[localZ * set.resolution + localX] ?? sampleTerrainTileSetHeight(set, wx, wz) ?? 0;
    const sampleOffset = (dx, dz) => {
      const ix = localX + dx;
      const iz = localZ + dz;
      if (ix >= 0 && ix < set.resolution && iz >= 0 && iz < set.resolution) return fineHeights[iz * set.resolution + ix];
      const value = sampleTerrainTileSetHeight(set, wx + dx * e, wz + dz * e);
      return value === null ? ownHeight : Math.fround(value);
    };
    const l = sampleOffset(-1, 0);
    const r = sampleOffset(1, 0);
    const d = sampleOffset(0, -1);
    const u = sampleOffset(0, 1);
    const nx = l - r; const ny = 2 * e; const nz = d - u;
    const length = Math.hypot(nx, ny, nz) || 1;
    return [nx / length, ny / length, nz / length];
  };
  for (let iz = 0; iz <= cells; iz += 1) {
    for (let ix = 0; ix <= cells; ix += 1) {
      const x = (ix / cells) * tileSize;
      const z = (iz / cells) * tileSize;
      const wx = bounds.minX + x; const wz = bounds.minZ + z;
      const y = fineHeights[(iz * step) * set.resolution + (ix * step)];
      positions.push(x, y, z);
      normals.push(...normalAt(wx, wz));
    }
  }
  for (let iz = 0; iz < cells; iz += 1) {
    for (let ix = 0; ix < cells; ix += 1) {
      const wx = bounds.minX + ((ix + 0.5) / cells) * tileSize;
      const wz = bounds.minZ + ((iz + 0.5) / cells) * tileSize;
      if (set.legacySource && !inBounds(wx, wz, set.legacySource.bounds)) continue;
      const a = iz * edge + ix; const b = a + 1; const c = a + edge; const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const boundary = [];
  for (let ix = 0; ix <= cells; ix += 1) boundary.push(ix);
  for (let iz = 1; iz <= cells; iz += 1) boundary.push(iz * edge + cells);
  for (let ix = cells - 1; ix >= 0; ix -= 1) boundary.push(cells * edge + ix);
  for (let iz = cells - 1; iz > 0; iz -= 1) boundary.push(iz * edge);
  const skirtStart = topCount;
  for (const topIndex of boundary) {
    positions.push(positions[topIndex * 3], positions[topIndex * 3 + 1] - skirtDepth, positions[topIndex * 3 + 2]);
    normals.push(...normals.slice(topIndex * 3, topIndex * 3 + 3));
  }
  for (let i = 0; i < boundary.length; i += 1) {
    const next = (i + 1) % boundary.length;
    const topA = boundary[i]; const topB = boundary[next];
    const lowA = skirtStart + i; const lowB = skirtStart + next;
    indices.push(topA, lowA, topB, topB, lowA, lowB);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: positions.length / 3 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices),
    topVertexCount: topCount,
    cells,
    bounds,
    lodStep: step,
    skirtDepth,
  };
}

export function applyTerrainTileBrush(set, { x, z, radius = 6, strength = 0.6, mode = 'raise', flattenHeight = 0 }) {
  return applyTerrainTileBrushStroke(set, [{ x, z, radius, strength, mode, flattenHeight }]);
}

export function applyTerrainTileBrushStroke(set, samples = []) {
  const next = structuredClone(set);
  const edits = next.heightOverrides || (next.heightOverrides = {});
  const before = {};
  const after = {};
  const size = next.tileSize;
  const tileKeys = new Set();
  for (const brush of samples) {
    const x = Number(brush.x); const z = Number(brush.z);
    const radius = Math.max(0.5, Number(brush.radius) || 6);
    const strength = Number(brush.strength) || 0.6;
    const mode = brush.mode || 'raise';
    const flattenHeight = Number(brush.flattenHeight) || 0;
    const bounds = next.worldBounds || next.legacySource?.bounds || {
      minX: x - radius, maxX: x + radius, minZ: z - radius, maxZ: z + radius,
    };
    for (const tileKey of getTerrainTileKeys({ minX: x - radius, maxX: x + radius + 1e-6, minZ: z - radius, maxZ: z + radius + 1e-6 }, size, next.origin)) tileKeys.add(tileKey);
    for (let gz = Math.ceil(z - radius); gz <= Math.floor(z + radius); gz += 1) {
      for (let gx = Math.ceil(x - radius); gx <= Math.floor(x + radius); gx += 1) {
        if (!inBounds(gx, gz, bounds)) continue;
        const distance = Math.hypot(gx - x, gz - z);
        if (distance > radius) continue;
        const key = `${gx},${gz}`;
        const oldValue = sampleTerrainTileSetHeight(next, gx, gz);
        if (oldValue === null) continue;
        const falloff = 1 - distance / radius;
        const amount = strength * falloff * 0.5;
        const newValue = mode === 'lower'
          ? round4(oldValue - amount)
          : mode === 'flatten'
            ? round4(oldValue + (flattenHeight - oldValue) * Math.min(1, falloff * 0.5))
            : round4(oldValue + amount);
        if (newValue === oldValue) continue;
        if (!(key in before)) before[key] = edits[key] ?? null;
        edits[key] = newValue;
        after[key] = newValue;
        const tx = Math.floor((gx - next.origin[0]) / size);
        const tz = Math.floor((gz - next.origin[1]) / size);
        tileKeys.add(terrainTileKey(tx, tz));
        if (Math.abs((gx - next.origin[0]) / size - Math.round((gx - next.origin[0]) / size)) < 1e-9) tileKeys.add(terrainTileKey(tx - 1, tz));
        if (Math.abs((gz - next.origin[1]) / size - Math.round((gz - next.origin[1]) / size)) < 1e-9) tileKeys.add(terrainTileKey(tx, tz - 1));
        if (Math.abs((gx - next.origin[0]) / size - Math.round((gx - next.origin[0]) / size)) < 1e-9 && Math.abs((gz - next.origin[1]) / size - Math.round((gz - next.origin[1]) / size)) < 1e-9) tileKeys.add(terrainTileKey(tx - 1, tz - 1));
      }
    }
  }
  return { terrainTileSet: next, changes: { before, after }, touchedTileKeys: [...tileKeys] };
}

export function applyTerrainTileBrushChanges(set, changes, direction = 'after') {
  const next = structuredClone(set);
  next.heightOverrides ||= {};
  const values = changes?.[direction] || {};
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined) delete next.heightOverrides[key];
    else next.heightOverrides[key] = Number(value);
  }
  return next;
}

export function convertLegacyTerrainToTileSet(terrain, { tileSize = 256, seed = 1, terrainSetId = `tiles_${terrain?.terrainId || 'legacy'}` } = {}) {
  const res = Math.max(2, Number(terrain.resolution) || 2);
  const sourceHeights = Array.isArray(terrain.heights) ? terrain.heights : [];
  let expanded = [];
  if (sourceHeights.length === res * res && !Array.isArray(sourceHeights[0])) {
    expanded = sourceHeights.map((value) => Number(value) || 0);
  } else if (Array.isArray(sourceHeights[0])) {
    for (const run of sourceHeights) {
      const count = Math.max(0, Number(run[0]) || 0);
      for (let j = 0; j < count; j += 1) expanded.push(Number(run[1]) || 0);
    }
  } else {
    for (let i = 0; i < sourceHeights.length; i += 2) {
      const count = Math.max(0, Number(sourceHeights[i]) || 0);
      const value = Number(sourceHeights[i + 1]) || 0;
      for (let j = 0; j < count; j += 1) expanded.push(value);
    }
  }
  const width = Number(terrain.width) || 1;
  const depth = Number(terrain.depth) || 1;
  const position = [...(terrain.position || [0, 0, 0])];
  const bounds = {
    minX: position[0] - width / 2,
    maxX: position[0] + width / 2,
    minZ: position[2] - depth / 2,
    maxZ: position[2] + depth / 2,
  };
  const legacySource = {
    sourceTerrainId: terrain.terrainId,
    resolution: res,
    bounds,
    position,
    heights: expanded.length === res * res ? expanded : new Array(res * res).fill(0),
  };
  const set = createTerrainTileSet({
    terrainSetId,
    name: terrain.name || 'Converted Terrain',
    tileSize,
    worldBounds: bounds,
    seed,
    legacySource,
  });
  return { terrainTileSet: set, tileKeys: getTerrainTileKeys(bounds, tileSize) };
}

export function chooseTerrainTileLod(distance, tileSize = 256) {
  if (distance > tileSize * 5) return 4;
  if (distance > tileSize * 2) return 2;
  return 1;
}

export function validateTerrainTileSet(set) {
  const errors = [];
  if (!set || typeof set !== 'object') return { valid: false, errors: ['Terrain tile set is missing.'] };
  if (!set.terrainSetId || typeof set.terrainSetId !== 'string') errors.push('Terrain tile set ID is invalid.');
  if (!(Number(set.tileSize) > 0) || Number(set.resolution) !== TERRAIN_TILE_RESOLUTION) errors.push('Terrain tile size or resolution is invalid.');
  if (!Array.isArray(set.origin) || set.origin.length !== 2 || set.origin.some((v) => !Number.isFinite(v))) errors.push('Terrain tile origin is invalid.');
  for (const [label, bounds] of [['worldBounds', set.worldBounds], ['legacySource.bounds', set.legacySource?.bounds]]) {
    if (bounds && (![bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ].every(Number.isFinite) || bounds.minX >= bounds.maxX || bounds.minZ >= bounds.maxZ)) {
      errors.push(`${label} is invalid.`);
    }
  }
  if (set.legacySource && (!Number.isInteger(set.legacySource.resolution) || set.legacySource.resolution < 2 || !Array.isArray(set.legacySource.heights) || set.legacySource.heights.length !== set.legacySource.resolution ** 2)) {
    errors.push('legacySource height grid does not match its resolution.');
  }
  for (const [key, value] of Object.entries(set.heightOverrides || {})) {
    if (!/^-?\d+,-?\d+$/.test(key) || !Number.isFinite(value)) errors.push(`Terrain height override ${key} is invalid.`);
  }
  return { valid: errors.length === 0, errors };
}
