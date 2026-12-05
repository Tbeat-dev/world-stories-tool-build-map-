/**
 * Terrain & Ground Height / Normal Query Layer (Phase 5 Smart Generate)
 * Supports:
 * - Procedural 'terrain' objects (with sparse edits layer)
 * - Legacy Phase 4C WorldState._terrains heightmaps
 * - Procedural 'ground' objects (plane height fallback)
 * - In-memory pending generator layers during Build Plan expansion
 */

import { clampNumber } from './noise.js';
import { sampleProceduralTerrainGridAt, sampleProceduralTerrainNormalAt } from './terrain.js';
import { sampleTerrainTileSetHeight } from '../../terrainTiles.js';

function resolveZoneObjects(source, zoneId = null) {
  if (!source) return [];
  if (typeof source.getObjects === 'function') {
    const all = source.getObjects();
    return zoneId ? all.filter((o) => o.zoneId === zoneId) : all;
  }
  if (Array.isArray(source.objects)) {
    return zoneId ? source.objects.filter((o) => o.zoneId === zoneId) : source.objects;
  }
  if (Array.isArray(source)) {
    return zoneId ? source.filter((o) => !o.zoneId || o.zoneId === zoneId) : source;
  }
  return [];
}

function resolveLegacyTerrains(source, zoneId = null) {
  if (!source) return [];
  if (typeof source.getTerrains === 'function') {
    const all = source.getTerrains();
    return zoneId ? all.filter((t) => t.zoneId === zoneId) : all;
  }
  if (Array.isArray(source.terrains)) {
    return zoneId ? source.terrains.filter((t) => t.zoneId === zoneId) : source.terrains;
  }
  return [];
}

function resolveTerrainTileSets(source) {
  if (!source) return [];
  if (typeof source.getTerrainTileSets === 'function') return source.getTerrainTileSets();
  return Array.isArray(source.terrainTileSets) ? source.terrainTileSets : [];
}

function isPointInProceduralFootprint(x, z, obj) {
  const gen = obj?.generator;
  if (!gen || !gen.params) return false;
  const posX = Number(obj.transform?.position?.[0]) || 0;
  const posZ = Number(obj.transform?.position?.[2]) || 0;
  const cx = (Number(gen.params.center?.[0]) || 0) + posX;
  const cz = (Number(gen.params.center?.[1]) || 0) + posZ;
  const sizeW = Number(gen.params.size?.[0]) || 100;
  const sizeD = Number(gen.params.size?.[1]) || 100;
  const halfW = sizeW * 0.5;
  const halfD = sizeD * 0.5;
  return (
    x >= cx - halfW - 1e-4 &&
    x <= cx + halfW + 1e-4 &&
    z >= cz - halfD - 1e-4 &&
    z <= cz + halfD + 1e-4
  );
}

function decodeLegacyHeightmapRLE(runs, expectedLength = null) {
  const out = [];
  if (!Array.isArray(runs) || runs.length === 0) {
    if (Number.isInteger(expectedLength) && expectedLength > 0) {
      return new Array(expectedLength).fill(0);
    }
    return out;
  }
  if (Array.isArray(runs[0])) {
    for (const entry of runs) {
      const count = Math.max(0, Number.parseInt(entry[0], 10) || 0);
      const val = Number(entry[1]) || 0;
      for (let i = 0; i < count; i += 1) out.push(val);
    }
  } else if (Number.isInteger(expectedLength) && runs.length === expectedLength) {
    for (let i = 0; i < runs.length; i += 1) {
      out.push(Number(runs[i]) || 0);
    }
  } else {
    for (let i = 0; i < runs.length; i += 2) {
      const count = Math.max(0, Number.parseInt(runs[i], 10) || 0);
      const val = Number(runs[i + 1]) || 0;
      for (let k = 0; k < count; k += 1) out.push(val);
    }
  }
  if (Number.isInteger(expectedLength) && expectedLength > 0) {
    while (out.length < expectedLength) out.push(0);
    if (out.length > expectedLength) out.length = expectedLength;
  }
  return out;
}

function sampleLegacyTerrainAt(terrain, x, z) {
  if (!terrain || !Array.isArray(terrain.heights)) return null;
  const res = Math.max(2, Number.parseInt(terrain.resolution, 10) || (Number(terrain.segmentsX) ? Number(terrain.segmentsX) + 1 : 33));
  const sizeW = Math.max(1, Number(terrain.width) || 100);
  const sizeD = Math.max(1, Number(terrain.depth) || 100);
  const ox = Number(terrain.position?.[0] ?? terrain.origin?.[0] ?? terrain.center?.[0]) || 0;
  const oy = Number(terrain.position?.[1] ?? terrain.origin?.[1]) || 0;
  const oz = Number(terrain.position?.[2] ?? terrain.origin?.[2] ?? terrain.center?.[1]) || 0;

  const lx = x - ox;
  const lz = z - oz;
  if (
    lx < -sizeW * 0.5 - 1e-4 ||
    lx > sizeW * 0.5 + 1e-4 ||
    lz < -sizeD * 0.5 - 1e-4 ||
    lz > sizeD * 0.5 + 1e-4
  ) {
    return null;
  }

  const grid = decodeLegacyHeightmapRLE(terrain.heights, res * res);
  const u = clampNumber((lx + sizeW * 0.5) / sizeW, 0, 1, 0) * (res - 1);
  const v = clampNumber((lz + sizeD * 0.5) / sizeD, 0, 1, 0) * (res - 1);
  const x0 = Math.max(0, Math.min(res - 1, Math.floor(u)));
  const z0 = Math.max(0, Math.min(res - 1, Math.floor(v)));
  const x1 = Math.min(res - 1, x0 + 1);
  const z1 = Math.min(res - 1, z0 + 1);
  const fx = u - x0;
  const fz = v - z0;

  const h00 = Number(grid[z0 * res + x0]) || 0;
  const h10 = Number(grid[z0 * res + x1]) || 0;
  const h01 = Number(grid[z1 * res + x0]) || 0;
  const h11 = Number(grid[z1 * res + x1]) || 0;

  const h0 = h00 * (1 - fx) + h10 * fx;
  const h1 = h01 * (1 - fx) + h11 * fx;
  return Math.round((oy + h0 * (1 - fz) + h1 * fz) * 10000) / 10000;
}

/**
 * Returns deterministic surface elevation Y at world (x, z).
 * Priority: procedural 'terrain' -> legacy Phase 4C heightmap -> procedural 'ground' -> 0.
 */
export function getHeightAt(x, z, source, zoneId = null) {
  const objects = resolveZoneObjects(source, zoneId);

  // 1. Procedural terrain objects (check most recent first so newly added overlays cleanly)
  const terrains = objects.filter(
    (o) => o && o.visible !== false && (o.type === 'terrain' || o.generator?.type === 'terrain')
  );
  for (let i = terrains.length - 1; i >= 0; i -= 1) {
    const obj = terrains[i];
    if (!isPointInProceduralFootprint(x, z, obj)) continue;
    const posX = Number(obj.transform?.position?.[0]) || 0;
    const posY = Number(obj.transform?.position?.[1]) || 0;
    const posZ = Number(obj.transform?.position?.[2]) || 0;
    const h = sampleProceduralTerrainGridAt(
      obj.generator,
      obj.edits,
      x - posX,
      z - posZ
    );
    if (Number.isFinite(h)) return posY + h;
  }

  const tileSets = resolveTerrainTileSets(source);
  for (let i = tileSets.length - 1; i >= 0; i -= 1) {
    const height = sampleTerrainTileSetHeight(tileSets[i], x, z);
    if (Number.isFinite(height)) return height;
  }

  // 2. Legacy Phase 4C terrains
  const legacyTerrains = resolveLegacyTerrains(source, zoneId);
  for (let i = legacyTerrains.length - 1; i >= 0; i -= 1) {
    const h = sampleLegacyTerrainAt(legacyTerrains[i], x, z);
    if (Number.isFinite(h)) return h;
  }

  // 3. Procedural ground objects
  const grounds = objects.filter(
    (o) => o && o.visible !== false && (o.type === 'ground' || o.generator?.type === 'ground')
  );
  for (let i = grounds.length - 1; i >= 0; i -= 1) {
    const obj = grounds[i];
    if (!isPointInProceduralFootprint(x, z, obj)) continue;
    return Number(obj.transform?.position?.[1]) || 0;
  }

  return 0;
}

/**
 * Returns unit surface normal [nx, ny, nz] at world (x, z).
 */
export function getNormalAt(x, z, source, zoneId = null) {
  const objects = resolveZoneObjects(source, zoneId);
  const terrains = objects.filter(
    (o) => o && o.visible !== false && (o.type === 'terrain' || o.generator?.type === 'terrain')
  );
  for (let i = terrains.length - 1; i >= 0; i -= 1) {
    const obj = terrains[i];
    if (!isPointInProceduralFootprint(x, z, obj)) continue;
    const posX = Number(obj.transform?.position?.[0]) || 0;
    const posZ = Number(obj.transform?.position?.[2]) || 0;
    const n = sampleProceduralTerrainNormalAt(
      obj.generator,
      obj.edits,
      x - posX,
      z - posZ
    );
    if (n) return n;
  }

  // Finite difference fallback over legacy terrain or flat ground
  const legacyTerrains = resolveLegacyTerrains(source, zoneId);
  const tileSets = resolveTerrainTileSets(source);
  const hasTileSurface = tileSets.some((set) => Number.isFinite(sampleTerrainTileSetHeight(set, x, z)));
  if (legacyTerrains.length > 0 || hasTileSurface) {
    const eps = 0.5;
    const hL = getHeightAt(x - eps, z, source, zoneId);
    const hR = getHeightAt(x + eps, z, source, zoneId);
    const hD = getHeightAt(x, z - eps, source, zoneId);
    const hU = getHeightAt(x, z + eps, source, zoneId);
    const nx = hL - hR;
    const ny = 2 * eps;
    const nz = hD - hU;
    const len = Math.hypot(nx, ny, nz) || 1;
    return [nx / len, ny / len, nz / len];
  }

  return [0, 1, 0];
}

/**
 * Returns slope angle in degrees (0 = flat horizontal, 90 = vertical cliff).
 */
export function getSlopeDegreesAt(x, z, source, zoneId = null) {
  const normal = getNormalAt(x, z, source, zoneId);
  const ny = clampNumber(normal[1], -1, 1, 1);
  return (Math.acos(ny) * 180) / Math.PI;
}

/**
 * Checks whether a given Zone already contains a procedural ground/terrain or legacy terrain.
 */
export function zoneHasGroundOrTerrain(source, zoneId = null) {
  let resolvedSource = source;
  let resolvedZoneId = zoneId;
  if (typeof source === 'string' && zoneId && typeof zoneId === 'object') {
    resolvedSource = zoneId;
    resolvedZoneId = source;
  }
  const objects = resolveZoneObjects(resolvedSource, resolvedZoneId);
  if (
    objects.some(
      (o) =>
        o &&
        o.visible !== false &&
        (o.type === 'ground' ||
          o.type === 'terrain' ||
          o.generator?.type === 'ground' ||
          o.generator?.type === 'terrain')
    )
  ) {
    return true;
  }
  const legacyTerrains = resolveLegacyTerrains(resolvedSource, resolvedZoneId);
  return legacyTerrains.length > 0 || resolveTerrainTileSets(resolvedSource).length > 0;
}

/**
 * Finds highest active water level at (x, z), or null if no water covers (x, z).
 */
export function getWaterLevelAt(x, z, source, zoneId = null) {
  const objects = resolveZoneObjects(source, zoneId);
  const waters = objects.filter(
    (o) => o && o.visible !== false && (o.type === 'water' || o.generator?.type === 'water')
  );
  let found = null;
  for (const w of waters) {
    if (!isPointInProceduralFootprint(x, z, w)) continue;
    const level =
      (Number(w.transform?.position?.[1]) || 0) +
      (Number(w.generator?.params?.level) || 0);
    if (found === null || level > found) found = level;
  }
  return found;
}
