/**
 * Procedural Terrain Generator (Phase 5 Smart Generate)
 * Deterministic seeded fBm heightfield + flatAreas + sparse carve/sculpt edits.
 * Strictly sandboxed: zero eval/Function/fetch.
 */

import * as THREE from 'three';
import {
  clampNumber,
  fbm2D,
  hashParams,
  lerp,
  round4,
  smoothstep,
} from './noise.js';

export const TERRAIN_PALETTES = ['meadow', 'desert', 'snow', 'rocky', 'volcanic'];
export const VALID_TERRAIN_RESOLUTIONS = [33, 65, 129, 257];

const PALETTE_COLORS = {
  meadow: {
    low: [0.22, 0.36, 0.16],
    mid: [0.30, 0.50, 0.21],
    high: [0.46, 0.43, 0.36],
    cliff: [0.42, 0.38, 0.35],
    peak: [0.85, 0.88, 0.90],
  },
  desert: {
    low: [0.76, 0.64, 0.42],
    mid: [0.84, 0.72, 0.48],
    high: [0.70, 0.52, 0.34],
    cliff: [0.58, 0.40, 0.28],
    peak: [0.80, 0.66, 0.52],
  },
  snow: {
    low: [0.56, 0.64, 0.70],
    mid: [0.84, 0.89, 0.94],
    high: [0.92, 0.95, 0.98],
    cliff: [0.42, 0.47, 0.54],
    peak: [0.97, 0.99, 1.0],
  },
  rocky: {
    low: [0.34, 0.35, 0.33],
    mid: [0.45, 0.46, 0.44],
    high: [0.56, 0.55, 0.53],
    cliff: [0.30, 0.31, 0.33],
    peak: [0.72, 0.73, 0.75],
  },
  volcanic: {
    low: [0.22, 0.16, 0.14],
    mid: [0.18, 0.17, 0.18],
    high: [0.28, 0.22, 0.20],
    cliff: [0.14, 0.13, 0.14],
    peak: [0.52, 0.24, 0.14],
  },
};

export const schema = {
  type: 'terrain',
  version: 1,
  label: 'Terrain (Địa hình)',
  fields: {
    size: { type: 'vec2', label: 'Kích thước [W, D] (m)', min: [16, 16], max: [2048, 2048], default: [100, 100] },
    center: { type: 'vec2', label: 'Tâm [X, Z] (m)', min: [-10000, -10000], max: [10000, 10000], default: [0, 0] },
    resolution: { type: 'select', label: 'Độ phân giải lưới', options: VALID_TERRAIN_RESOLUTIONS, min: 33, max: 257, default: 65 },
    maxHeight: { type: 'number', label: 'Độ cao tối đa (m)', min: 0, max: 300, step: 1, default: 20 },
    palette: { type: 'select', label: 'Bảng màu', options: TERRAIN_PALETTES, default: 'meadow' },
    waterLevel: { type: 'number_nullable', label: 'Mực nước tham chiếu (m)', min: -100, max: 300, step: 0.5, default: null },
    noise: {
      octaves: { type: 'number', label: 'Noise Octaves', min: 1, max: 6, step: 1, default: 4 },
      frequency: { type: 'number', label: 'Noise Frequency', min: 0.002, max: 0.2, step: 0.002, default: 0.02 },
      persistence: { type: 'number', label: 'Noise Persistence', min: 0.2, max: 0.8, step: 0.05, default: 0.5 },
      lacunarity: { type: 'number', label: 'Noise Lacunarity', min: 1.5, max: 3.0, step: 0.1, default: 2.0 },
    },
  },
};

export function snapTerrainResolution(res) {
  const n = clampNumber(res, 33, 257, 65);
  let best = VALID_TERRAIN_RESOLUTIONS[0];
  let bestDist = Infinity;
  for (const cand of VALID_TERRAIN_RESOLUTIONS) {
    const d = Math.abs(cand - n);
    if (d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
}

export function validate(rawParams = {}, rawSeed = null) {
  const warnings = [];
  const p = rawParams && typeof rawParams === 'object' ? rawParams : {};

  const rawW = Array.isArray(p.size) ? p.size[0] : p.width ?? 100;
  const rawD = Array.isArray(p.size) ? p.size[1] : p.depth ?? 100;
  const w = round4(clampNumber(rawW, 16, 2048, 100));
  const d = round4(clampNumber(rawD, 16, 2048, 100));
  if (Number(rawW) !== w && rawW !== undefined) warnings.push(`terrain.size[0] được giới hạn về ${w}m.`);
  if (Number(rawD) !== d && rawD !== undefined) warnings.push(`terrain.size[1] được giới hạn về ${d}m.`);

  const rawCx = Array.isArray(p.center) ? p.center[0] : 0;
  const rawCz = Array.isArray(p.center) ? p.center[1] : 0;
  const cx = round4(clampNumber(rawCx, -10000, 10000, 0));
  const cz = round4(clampNumber(rawCz, -10000, 10000, 0));

  const rawRes = p.resolution ?? 65;
  const resolution = snapTerrainResolution(rawRes);
  if (Number(rawRes) !== resolution && p.resolution !== undefined) {
    warnings.push(`terrain.resolution=${rawRes} được chuẩn hóa thành ${resolution} (2^n+1).`);
  }

  const rawMaxH = p.maxHeight ?? 20;
  const maxHeight = round4(clampNumber(rawMaxH, 0, 300, 20));
  if (Number(rawMaxH) !== maxHeight && p.maxHeight !== undefined) {
    warnings.push(`terrain.maxHeight được giới hạn về ${maxHeight}m.`);
  }

  const noiseIn = p.noise && typeof p.noise === 'object' ? p.noise : {};
  const octaves = Math.round(clampNumber(noiseIn.octaves ?? 4, 1, 6, 4));
  const frequency = round4(clampNumber(noiseIn.frequency ?? 0.02, 0.002, 0.2, 0.02));
  const persistence = round4(clampNumber(noiseIn.persistence ?? 0.5, 0.2, 0.8, 0.5));
  const lacunarity = round4(clampNumber(noiseIn.lacunarity ?? 2.0, 1.5, 3.0, 2.0));

  let palette = typeof p.palette === 'string' ? p.palette.trim().toLowerCase() : 'meadow';
  if (!TERRAIN_PALETTES.includes(palette)) {
    if (p.palette !== undefined) warnings.push(`terrain.palette "${p.palette}" không hợp lệ, dùng "meadow".`);
    palette = 'meadow';
  }

  let waterLevel = null;
  if (p.waterLevel !== null && p.waterLevel !== undefined && p.waterLevel !== '') {
    const wl = Number(p.waterLevel);
    if (Number.isFinite(wl)) {
      waterLevel = round4(clampNumber(wl, -100, 300, 0));
    }
  }

  const rawFlatAreas = Array.isArray(p.flatAreas) ? p.flatAreas.slice(0, 24) : [];
  const flatAreas = [];
  for (const fa of rawFlatAreas) {
    if (!fa || typeof fa !== 'object') continue;
    const fType = fa.type === 'rect' ? 'rect' : 'circle';
    const fCx = round4(clampNumber(fa.center?.[0] ?? fa.position?.[0] ?? cx, -10000, 10000, cx));
    const fCz = round4(clampNumber(fa.center?.[1] ?? fa.position?.[1] ?? fa.position?.[2] ?? cz, -10000, 10000, cz));
    const fHeight = round4(clampNumber(fa.height ?? 0, -100, 300, 0));
    const fBlend = round4(clampNumber(fa.blend ?? 6, 0, 50, 6));
    if (fType === 'circle') {
      const fRadius = round4(clampNumber(fa.radius ?? 8, 0.5, 1024, 8));
      flatAreas.push({ type: 'circle', center: [fCx, fCz], radius: fRadius, height: fHeight, blend: fBlend });
    } else {
      const sw = round4(clampNumber(fa.size?.[0] ?? 12, 1, 2048, 12));
      const sd = round4(clampNumber(fa.size?.[1] ?? 12, 1, 2048, 12));
      flatAreas.push({ type: 'rect', center: [fCx, fCz], size: [sw, sd], height: fHeight, blend: fBlend });
    }
  }

  const seed = Math.floor(Math.abs(Number(rawSeed ?? p.seed ?? 12345))) || 12345;

  return {
    params: {
      size: [w, d],
      center: [cx, cz],
      resolution,
      maxHeight,
      noise: { octaves, frequency, persistence, lacunarity },
      flatAreas,
      palette,
      waterLevel,
      seed,
    },
    warnings,
  };
}

export function estimateCost(params = {}) {
  const res = snapTerrainResolution(params?.resolution ?? 65);
  const vertices = res * res;
  const triangles = (res - 1) * (res - 1) * 2;
  return { vertices, triangles };
}

function pointToSegmentDist2D(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq <= 1e-8) return Math.hypot(px - ax, pz - az);
  const t = clampNumber(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1, 0);
  const qx = ax + t * abx;
  const qz = az + t * abz;
  return Math.hypot(px - qx, pz - qz);
}

function polylineDistance2D(px, pz, points) {
  let minD = Infinity;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const d = pointToSegmentDist2D(px, pz, a[0], a[1], b[0], b[1]);
    if (d < minD) minD = d;
  }
  return minD;
}

const _heightGridCache = new Map();
const MAX_GRID_CACHE = 32;

export function clearTerrainGridCache() {
  _heightGridCache.clear();
}

export function computeTerrainHeightGrid(generatorOrParams, edits = [], seedOverride = null) {
  const isGenObj = generatorOrParams && typeof generatorOrParams === 'object' && generatorOrParams.params;
  const rawParams = isGenObj ? generatorOrParams.params : generatorOrParams;
  const rawSeed = seedOverride ?? (isGenObj ? generatorOrParams.seed : rawParams?.seed);
  const { params } = validate(rawParams, rawSeed);
  const cleanEdits = Array.isArray(edits) ? edits : [];

  const key = hashParams({ params, edits: cleanEdits, seed: params.seed });
  if (_heightGridCache.has(key)) {
    return _heightGridCache.get(key);
  }

  const res = params.resolution;
  const [sizeW, sizeD] = params.size;
  const [cx, cz] = params.center;
  const heights = new Float32Array(res * res);
  const halfW = sizeW * 0.5;
  const halfD = sizeD * 0.5;

  // Base fBm heightfield + flatAreas
  for (let iz = 0; iz < res; iz += 1) {
    const vz = iz / (res - 1);
    const wz = cz - halfD + vz * sizeD;
    for (let ix = 0; ix < res; ix += 1) {
      const vx = ix / (res - 1);
      const wx = cx - halfW + vx * sizeW;

      const n01 = fbm2D(wx, wz, {
        seed: params.seed,
        octaves: params.noise.octaves,
        frequency: params.noise.frequency,
        persistence: params.noise.persistence,
        lacunarity: params.noise.lacunarity,
      });
      // Slight gentle shaping so valleys & hills feel natural
      let h = Math.pow(n01, 1.15) * params.maxHeight;

      if (params.flatAreas.length > 0) {
        for (const fa of params.flatAreas) {
          let dist = 0;
          if (fa.type === 'circle') {
            dist = Math.hypot(wx - fa.center[0], wz - fa.center[1]) - fa.radius;
          } else {
            const dx = Math.abs(wx - fa.center[0]) - fa.size[0] * 0.5;
            const dz = Math.abs(wz - fa.center[1]) - fa.size[1] * 0.5;
            dist = Math.hypot(Math.max(0, dx), Math.max(0, dz));
          }
          if (dist <= 0) {
            h = fa.height;
          } else if (fa.blend > 0 && dist < fa.blend) {
            const weight = 1 - smoothstep(0, fa.blend, dist);
            h = lerp(h, fa.height, weight);
          }
        }
      }

      heights[iz * res + ix] = round4(h);
    }
  }

  // Sparse non-destructive edits layer (e.g. path carveDepth)
  for (const edit of cleanEdits) {
    if (!edit || typeof edit !== 'object') continue;
    if (edit.op === 'carve_path' && Array.isArray(edit.points) && edit.points.length >= 2) {
      const halfWidth = Math.max(0.25, (Number(edit.width) || 3) * 0.5);
      const depth = clampNumber(edit.depth ?? 0.3, 0, 2, 0.3);
      const blend = Math.max(0.5, Number(edit.edgeBlend) || halfWidth * 0.8);
      if (depth <= 0) continue;

      for (let iz = 0; iz < res; iz += 1) {
        const wz = cz - halfD + (iz / (res - 1)) * sizeD;
        for (let ix = 0; ix < res; ix += 1) {
          const wx = cx - halfW + (ix / (res - 1)) * sizeW;
          const dist = polylineDistance2D(wx, wz, edit.points);
          if (dist <= halfWidth + blend) {
            const falloff =
              dist <= halfWidth
                ? 1
                : 1 - smoothstep(halfWidth, halfWidth + blend, dist);
            heights[iz * res + ix] = round4(heights[iz * res + ix] - depth * falloff);
          }
        }
      }
    } else if (edit.op === 'flatten' && Array.isArray(edit.center)) {
      const fx = Number(edit.center[0]) || 0;
      const fz = Number(edit.center[1]) || 0;
      const rad = Math.max(0.5, Number(edit.radius) || 6);
      const bl = Math.max(0, Number(edit.blend) || 4);
      const targetH = Number(edit.height) || 0;
      for (let iz = 0; iz < res; iz += 1) {
        const wz = cz - halfD + (iz / (res - 1)) * sizeD;
        for (let ix = 0; ix < res; ix += 1) {
          const wx = cx - halfW + (ix / (res - 1)) * sizeW;
          const dist = Math.hypot(wx - fx, wz - fz) - rad;
          if (dist <= 0) heights[iz * res + ix] = round4(targetH);
          else if (bl > 0 && dist < bl) {
            const w = 1 - smoothstep(0, bl, dist);
            heights[iz * res + ix] = round4(lerp(heights[iz * res + ix], targetH, w));
          }
        }
      }
    }
  }

  const result = { params, heights, resolution: res };
  if (_heightGridCache.size >= MAX_GRID_CACHE) {
    const firstKey = _heightGridCache.keys().next().value;
    _heightGridCache.delete(firstKey);
  }
  _heightGridCache.set(key, result);
  return result;
}

export function sampleProceduralTerrainGridAt(generatorOrParams, edits, worldX, worldZ) {
  const { params, heights, resolution: res } = computeTerrainHeightGrid(generatorOrParams, edits);
  const [sizeW, sizeD] = params.size;
  const [cx, cz] = params.center;
  const halfW = sizeW * 0.5;
  const halfD = sizeD * 0.5;

  const u = clampNumber((worldX - (cx - halfW)) / sizeW, 0, 1, 0);
  const v = clampNumber((worldZ - (cz - halfD)) / sizeD, 0, 1, 0);

  const gx = u * (res - 1);
  const gz = v * (res - 1);
  const ix0 = Math.min(res - 2, Math.floor(gx));
  const iz0 = Math.min(res - 2, Math.floor(gz));
  const ix1 = ix0 + 1;
  const iz1 = iz0 + 1;
  const tx = gx - ix0;
  const tz = gz - iz0;

  const h00 = heights[iz0 * res + ix0];
  const h10 = heights[iz0 * res + ix1];
  const h01 = heights[iz1 * res + ix0];
  const h11 = heights[iz1 * res + ix1];

  const hx0 = h00 + (h10 - h00) * tx;
  const hx1 = h01 + (h11 - h01) * tx;
  return hx0 + (hx1 - hx0) * tz;
}

export function sampleProceduralTerrainNormalAt(generatorOrParams, edits, worldX, worldZ) {
  const { params } = computeTerrainHeightGrid(generatorOrParams, edits);
  const epsX = Math.max(0.25, params.size[0] / (params.resolution - 1));
  const epsZ = Math.max(0.25, params.size[1] / (params.resolution - 1));
  const hL = sampleProceduralTerrainGridAt(generatorOrParams, edits, worldX - epsX, worldZ);
  const hR = sampleProceduralTerrainGridAt(generatorOrParams, edits, worldX + epsX, worldZ);
  const hD = sampleProceduralTerrainGridAt(generatorOrParams, edits, worldX, worldZ - epsZ);
  const hU = sampleProceduralTerrainGridAt(generatorOrParams, edits, worldX, worldZ + epsZ);

  const nx = (hL - hR) / (2 * epsX);
  const ny = 1;
  const nz = (hD - hU) / (2 * epsZ);
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

export function build(rawParams = {}, ctx = {}) {
  const edits = Array.isArray(ctx.edits) ? ctx.edits : [];
  const seedOverride = ctx.seed ?? rawParams?.seed;
  const { params, heights, resolution: res } = computeTerrainHeightGrid(
    rawParams,
    edits,
    seedOverride
  );
  const [sizeW, sizeD] = params.size;
  const [cx, cz] = params.center;
  const halfW = sizeW * 0.5;
  const halfD = sizeD * 0.5;

  const vertCount = res * res;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);

  for (let iz = 0; iz < res; iz += 1) {
    const vz = iz / (res - 1);
    const wz = cz - halfD + vz * sizeD;
    for (let ix = 0; ix < res; ix += 1) {
      const vx = ix / (res - 1);
      const wx = cx - halfW + vx * sizeW;
      const idx = iz * res + ix;
      positions[idx * 3] = wx;
      positions[idx * 3 + 1] = heights[idx];
      positions[idx * 3 + 2] = wz;
      uvs[idx * 2] = vx;
      uvs[idx * 2 + 1] = vz;
    }
  }

  const indexCount = (res - 1) * (res - 1) * 6;
  const indices = vertCount > 65535
    ? new Uint32Array(indexCount)
    : new Uint16Array(indexCount);
  let ptr = 0;
  for (let iz = 0; iz < res - 1; iz += 1) {
    for (let ix = 0; ix < res - 1; ix += 1) {
      const a = iz * res + ix;
      const b = a + 1;
      const c = (iz + 1) * res + ix;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();

  // Elevation + slope vertex coloring
  const normAttr = geometry.getAttribute('normal');
  const pal = PALETTE_COLORS[params.palette] || PALETTE_COLORS.meadow;
  const maxH = Math.max(1, params.maxHeight);
  const waterLvl = params.waterLevel;

  for (let i = 0; i < vertCount; i += 1) {
    const h = heights[i];
    const ny = clampNumber(normAttr ? normAttr.getY(i) : 1, 0, 1, 1);
    const t = clampNumber(h / maxH, 0, 1, 0);
    const slope = 1 - ny; // 0 flat, >0.22 steep

    let r, g, b;
    if (t < 0.35) {
      const f = t / 0.35;
      r = lerp(pal.low[0], pal.mid[0], f);
      g = lerp(pal.low[1], pal.mid[1], f);
      b = lerp(pal.low[2], pal.mid[2], f);
    } else if (t < 0.78) {
      const f = (t - 0.35) / 0.43;
      r = lerp(pal.mid[0], pal.high[0], f);
      g = lerp(pal.mid[1], pal.high[1], f);
      b = lerp(pal.mid[2], pal.high[2], f);
    } else {
      const f = (t - 0.78) / 0.22;
      r = lerp(pal.high[0], pal.peak[0], f);
      g = lerp(pal.high[1], pal.peak[1], f);
      b = lerp(pal.high[2], pal.peak[2], f);
    }

    if (slope > 0.16) {
      const cf = smoothstep(0.16, 0.36, slope);
      r = lerp(r, pal.cliff[0], cf);
      g = lerp(g, pal.cliff[1], cf);
      b = lerp(b, pal.cliff[2], cf);
    }

    if (waterLvl !== null && h <= waterLvl + 0.6) {
      const shore = 1 - smoothstep(waterLvl - 0.8, waterLvl + 0.6, h);
      r = lerp(r, 0.72, shore * 0.45);
      g = lerp(g, 0.66, shore * 0.45);
      b = lerp(b, 0.48, shore * 0.45);
    }

    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.02,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'ProceduralTerrainMesh';
  mesh.castShadow = false;
  mesh.receiveShadow = true;

  const group = new THREE.Group();
  group.name = 'ProceduralTerrain';
  group.add(mesh);
  return group;
}
