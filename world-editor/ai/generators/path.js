/**
 * Procedural Terrain-Conforming Path / Trail Generator (Phase 5 Smart Generate)
 * Catmull-Rom smoothed ribbon conforming to heightQuery with z-fighting offset & edgeNoise.
 * Strictly sandboxed: zero eval/Function/fetch.
 */

import * as THREE from 'three';
import { clampNumber, noise2D, round4 } from './noise.js';

export const PATH_PRESETS = ['dirt', 'cobble', 'stone', 'sand'];

const PATH_STYLES = {
  dirt: { color: '#7e5c3e', edgeColor: '#5c432c', roughness: 0.92 },
  cobble: { color: '#7b8086', edgeColor: '#575b61', roughness: 0.85 },
  stone: { color: '#94989e', edgeColor: '#6d7178', roughness: 0.82 },
  sand: { color: '#cdb47c', edgeColor: '#b0965f', roughness: 0.9 },
};

export const schema = {
  type: 'path',
  version: 1,
  label: 'Path (Đường mòn)',
  fields: {
    width: { type: 'number', label: 'Chiều rộng (m)', min: 0.5, max: 20, step: 0.25, default: 3 },
    preset: { type: 'select', label: 'Chất liệu đường', options: PATH_PRESETS, default: 'dirt' },
    conform: { type: 'boolean', label: 'Bám địa hình', default: true },
    carveDepth: { type: 'number', label: 'Khắc sâu nền (m)', min: 0, max: 2, step: 0.05, default: 0 },
    edgeNoise: { type: 'number', label: 'Độ gợn viền', min: 0, max: 1, step: 0.05, default: 0.15 },
  },
};

export function validate(rawParams = {}, rawSeed = null) {
  const warnings = [];
  const p = rawParams && typeof rawParams === 'object' ? rawParams : {};

  let rawPoints = Array.isArray(p.points) ? p.points : [];
  if (rawPoints.length < 2) {
    warnings.push('path.points cần ít nhất 2 điểm, tự tạo đoạn mặc định.');
    rawPoints = [
      [-20, 0],
      [20, 0],
    ];
  }
  if (rawPoints.length > 64) {
    warnings.push(`path.points (${rawPoints.length}) vượt quá 64 điểm, cắt còn 64.`);
    rawPoints = rawPoints.slice(0, 64);
  }

  const points = rawPoints.map((pt) => {
    if (Array.isArray(pt)) {
      const x = round4(clampNumber(pt[0], -10000, 10000, 0));
      const z = round4(clampNumber(pt.length >= 3 ? pt[2] : pt[1], -10000, 10000, 0));
      return [x, z];
    }
    return [0, 0];
  });

  const rawW = p.width ?? 3;
  const width = round4(clampNumber(rawW, 0.5, 20, 3));
  if (Number(rawW) !== width && p.width !== undefined) {
    warnings.push(`path.width được giới hạn về ${width}m.`);
  }

  let preset = typeof p.preset === 'string' ? p.preset.trim().toLowerCase() : 'dirt';
  if (!PATH_PRESETS.includes(preset)) {
    if (p.preset !== undefined) warnings.push(`path.preset "${p.preset}" không hợp lệ, dùng "dirt".`);
    preset = 'dirt';
  }

  const conform = p.conform === undefined ? true : Boolean(p.conform);
  const rawCarve = p.carveDepth ?? 0;
  const carveDepth = round4(clampNumber(rawCarve, 0, 2, 0));
  if (Number(rawCarve) !== carveDepth && p.carveDepth !== undefined) {
    warnings.push(`path.carveDepth được giới hạn về ${carveDepth}m.`);
  }

  const rawEdgeNoise = p.edgeNoise ?? 0.15;
  const edgeNoise = round4(clampNumber(rawEdgeNoise, 0, 1, 0.15));
  if (Number(rawEdgeNoise) !== edgeNoise && p.edgeNoise !== undefined) {
    warnings.push(`path.edgeNoise được giới hạn về ${edgeNoise}.`);
  }

  const seed = Math.floor(Math.abs(Number(rawSeed ?? p.seed ?? 12345))) || 12345;

  return {
    params: {
      points,
      width,
      preset,
      conform,
      carveDepth,
      edgeNoise,
      seed,
    },
    warnings,
  };
}

function catmullRomValue(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

export function sampleCatmullRomPath(points, subdivisionsPerSegment = 8) {
  if (!Array.isArray(points) || points.length === 0) return [];
  if (points.length === 1) return [[points[0][0], points[0][1]]];
  if (points.length === 2) {
    const out = [];
    const steps = Math.max(4, subdivisionsPerSegment);
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      out.push([
        points[0][0] + (points[1][0] - points[0][0]) * t,
        points[0][1] + (points[1][1] - points[0][1]) * t,
      ]);
    }
    return out;
  }

  const out = [];
  const segs = points.length - 1;
  const steps = Math.max(2, subdivisionsPerSegment);
  for (let i = 0; i < segs; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const startStep = i === 0 ? 0 : 1;
    for (let s = startStep; s <= steps; s += 1) {
      const t = s / steps;
      out.push([
        catmullRomValue(p0[0], p1[0], p2[0], p3[0], t),
        catmullRomValue(p0[1], p1[1], p2[1], p3[1], t),
      ]);
    }
  }
  return out;
}

export function estimateCost(params = {}) {
  const pts = Array.isArray(params?.points) ? params.points.length : 2;
  const sampled = Math.max(2, (pts - 1) * 8 + 1);
  return {
    vertices: sampled * 3,
    triangles: (sampled - 1) * 4,
  };
}

export function buildPathCarveEdit(rawParams = {}) {
  const { params } = validate(rawParams);
  if (params.carveDepth <= 0) return null;
  const splinePts = sampleCatmullRomPath(params.points, 6);
  return {
    op: 'carve_path',
    points: splinePts,
    width: params.width,
    depth: params.carveDepth,
    edgeBlend: Math.max(0.8, params.width * 0.65),
  };
}

function distToSeg2D(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq <= 1e-8) return Math.hypot(px - ax, pz - az);
  const t = clampNumber(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1, 0);
  return Math.hypot(px - (ax + t * abx), pz - (az + t * abz));
}

export function pointToPathDistance(x, z, rawParams = {}) {
  const { params } = validate(rawParams);
  const splinePts = sampleCatmullRomPath(params.points, 6);
  let minD = Infinity;
  for (let i = 0; i < splinePts.length - 1; i += 1) {
    const d = distToSeg2D(
      x,
      z,
      splinePts[i][0],
      splinePts[i][1],
      splinePts[i + 1][0],
      splinePts[i + 1][1]
    );
    if (d < minD) minD = d;
  }
  return minD;
}

export function build(rawParams = {}, ctx = {}) {
  const { params } = validate(rawParams);
  const splinePts = sampleCatmullRomPath(params.points, 8);
  const getH =
    params.conform && typeof ctx.getHeightAt === 'function'
      ? (x, z) => Number(ctx.getHeightAt(x, z)) || 0
      : () => 0;

  const count = splinePts.length;
  // 3 verts per cross-section: left edge, center, right edge (allows crisp center crown & edge blend)
  const vertCount = count * 3;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const style = PATH_STYLES[params.preset] || PATH_STYLES.dirt;
  const cCenter = new THREE.Color(style.color);
  const cEdge = new THREE.Color(style.edgeColor);
  const halfW = params.width * 0.5;
  const yBias = 0.05; // Anti-z-fighting offset above surface

  let distAccum = 0;
  for (let i = 0; i < count; i += 1) {
    const cur = splinePts[i];
    const prev = splinePts[Math.max(0, i - 1)];
    const next = splinePts[Math.min(count - 1, i + 1)];
    if (i > 0) {
      distAccum += Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    }
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const tLen = Math.hypot(tx, tz) || 1;
    tx /= tLen;
    tz /= tLen;
    const px = -tz;
    const pz = tx;

    const nL = noise2D(cur[0] * 0.35, cur[1] * 0.35, params.seed);
    const nR = noise2D(cur[0] * 0.35 + 17.3, cur[1] * 0.35 - 11.7, params.seed + 99);
    const wL = Math.max(0.2, halfW * (1 + nL * params.edgeNoise * 0.35));
    const wR = Math.max(0.2, halfW * (1 + nR * params.edgeNoise * 0.35));

    const lx = cur[0] + px * wL;
    const lz = cur[1] + pz * wL;
    const cx = cur[0];
    const cz = cur[1];
    const rx = cur[0] - px * wR;
    const rz = cur[1] - pz * wR;

    const baseIdx = i * 3;
    positions[baseIdx * 3] = lx;
    positions[baseIdx * 3 + 1] = getH(lx, lz) + yBias * 0.7;
    positions[baseIdx * 3 + 2] = lz;

    positions[(baseIdx + 1) * 3] = cx;
    positions[(baseIdx + 1) * 3 + 1] = getH(cx, cz) + yBias;
    positions[(baseIdx + 1) * 3 + 2] = cz;

    positions[(baseIdx + 2) * 3] = rx;
    positions[(baseIdx + 2) * 3 + 1] = getH(rx, rz) + yBias * 0.7;
    positions[(baseIdx + 2) * 3 + 2] = rz;

    uvs[baseIdx * 2] = 0;
    uvs[baseIdx * 2 + 1] = distAccum / params.width;
    uvs[(baseIdx + 1) * 2] = 0.5;
    uvs[(baseIdx + 1) * 2 + 1] = distAccum / params.width;
    uvs[(baseIdx + 2) * 2] = 1;
    uvs[(baseIdx + 2) * 2 + 1] = distAccum / params.width;

    colors[baseIdx * 3] = cEdge.r;
    colors[baseIdx * 3 + 1] = cEdge.g;
    colors[baseIdx * 3 + 2] = cEdge.b;
    colors[(baseIdx + 1) * 3] = cCenter.r;
    colors[(baseIdx + 1) * 3 + 1] = cCenter.g;
    colors[(baseIdx + 1) * 3 + 2] = cCenter.b;
    colors[(baseIdx + 2) * 3] = cEdge.r;
    colors[(baseIdx + 2) * 3 + 1] = cEdge.g;
    colors[(baseIdx + 2) * 3 + 2] = cEdge.b;
  }

  const triCount = (count - 1) * 4;
  const indices = new Uint16Array(triCount * 3);
  let ptr = 0;
  for (let i = 0; i < count - 1; i += 1) {
    const l0 = i * 3;
    const m0 = l0 + 1;
    const r0 = l0 + 2;
    const l1 = (i + 1) * 3;
    const m1 = l1 + 1;
    const r1 = l1 + 2;

    indices[ptr++] = l0; indices[ptr++] = l1; indices[ptr++] = m0;
    indices[ptr++] = m0; indices[ptr++] = l1; indices[ptr++] = m1;
    indices[ptr++] = m0; indices[ptr++] = m1; indices[ptr++] = r0;
    indices[ptr++] = r0; indices[ptr++] = m1; indices[ptr++] = r1;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: style.roughness,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'ProceduralPathMesh';
  mesh.receiveShadow = true;
  mesh.castShadow = false;

  const group = new THREE.Group();
  group.name = 'ProceduralPath';
  group.add(mesh);
  return group;
}
