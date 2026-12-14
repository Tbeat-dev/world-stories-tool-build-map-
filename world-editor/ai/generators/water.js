/**
 * Procedural Water Plane Generator (Phase 5 Smart Generate)
 * Deterministic water surface for lake, sea, or swamp presets.
 * Strictly sandboxed: zero eval/Function/fetch.
 */

import * as THREE from 'three';
import { clampNumber, round4 } from './noise.js';

export const WATER_PRESETS = ['lake', 'sea', 'swamp'];

const WATER_STYLES = {
  lake: { color: '#2b7a9b', roughness: 0.16, metalness: 0.08 },
  sea: { color: '#1b5f8a', roughness: 0.12, metalness: 0.12 },
  swamp: { color: '#3b593a', roughness: 0.34, metalness: 0.04 },
};

export const schema = {
  type: 'water',
  version: 1,
  label: 'Water (Mặt nước)',
  fields: {
    level: { type: 'number', label: 'Cao độ mặt nước (m)', min: -100, max: 300, step: 0.25, default: 2 },
    size: { type: 'vec2', label: 'Kích thước [W, D] (m)', min: [2, 2], max: [2048, 2048], default: [60, 60] },
    center: { type: 'vec2', label: 'Tâm [X, Z] (m)', min: [-10000, -10000], max: [10000, 10000], default: [0, 0] },
    preset: { type: 'select', label: 'Loại nước', options: WATER_PRESETS, default: 'lake' },
    opacity: { type: 'number', label: 'Độ đục (Opacity)', min: 0.2, max: 1.0, step: 0.05, default: 0.72 },
    animated: { type: 'boolean', label: 'Sóng nhẹ', default: false },
  },
};

function normalizeLobe(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    const rx = round4(clampNumber(raw[0], 0.5, 512, 6));
    const rz = round4(clampNumber(raw[1] ?? raw[0], 0.5, 512, rx));
    const ox = round4(clampNumber(raw[2] ?? 0, -512, 512, 0));
    const oz = round4(clampNumber(raw[3] ?? 0, -512, 512, 0));
    const rot = round4(clampNumber(raw[4] ?? 0, -Math.PI * 2, Math.PI * 2, 0));
    return { offset: [ox, oz], rx, rz, rot };
  }
  if (typeof raw === 'object') {
    const ox = round4(clampNumber(raw.offset?.[0] ?? raw.dx ?? raw.x ?? 0, -512, 512, 0));
    const oz = round4(clampNumber(raw.offset?.[1] ?? raw.dz ?? raw.z ?? 0, -512, 512, 0));
    const rx = round4(clampNumber(raw.rx ?? raw.radius?.[0] ?? raw[0] ?? 6, 0.5, 512, 6));
    const rz = round4(clampNumber(raw.rz ?? raw.radius?.[1] ?? raw[1] ?? rx, 0.5, 512, rx));
    const rot = round4(clampNumber(raw.rot ?? 0, -Math.PI * 2, Math.PI * 2, 0));
    return { offset: [ox, oz], rx, rz, rot };
  }
  return null;
}

function ellipseSdf(px, pz, lobe) {
  const dx = px - lobe.offset[0];
  const dz = pz - lobe.offset[1];
  const c = Math.cos(-lobe.rot);
  const s = Math.sin(-lobe.rot);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  const qx = lx / Math.max(0.25, lobe.rx);
  const qz = lz / Math.max(0.25, lobe.rz);
  return (Math.hypot(qx, qz) - 1) * Math.min(lobe.rx, lobe.rz);
}

function smoothUnionSdf(d1, d2, k = 3.0) {
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (d2 - d1)) / Math.max(0.05, k)));
  return d2 * (1 - h) + d1 * h - k * h * (1 - h);
}

function buildOrganicLobePoolGeometry(lobeA, lobeB, cx, cz, level, maxExtent) {
  const sectors = 48;
  const rings = 5;
  const evalSdf = (x, z) => {
    const d1 = ellipseSdf(x, z, lobeA);
    if (!lobeB) return d1;
    const d2 = ellipseSdf(x, z, lobeB);
    return smoothUnionSdf(d1, d2, Math.min(lobeA.rx, lobeA.rz) * 0.45);
  };

  // Sample boundary radius along each ray from origin (assuming origin near union interior)
  const originShiftX = lobeB ? (lobeA.offset[0] + lobeB.offset[0]) * 0.5 : lobeA.offset[0];
  const originShiftZ = lobeB ? (lobeA.offset[1] + lobeB.offset[1]) * 0.5 : lobeA.offset[1];
  const rayRadii = new Float32Array(sectors);
  const searchMax = Math.max(4, maxExtent * 1.6);

  for (let s = 0; s < sectors; s += 1) {
    const ang = (s / sectors) * Math.PI * 2;
    const dirX = Math.cos(ang);
    const dirZ = Math.sin(ang);
    let lastInside = 0.5;
    const steps = 40;
    for (let k = 1; k <= steps; k += 1) {
      const r = (k / steps) * searchMax;
      if (evalSdf(originShiftX + dirX * r, originShiftZ + dirZ * r) <= 0) {
        lastInside = r;
      }
    }
    rayRadii[s] = lastInside;
  }

  const vertCount = 1 + sectors * rings;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  positions[0] = cx + originShiftX;
  positions[1] = level;
  positions[2] = cz + originShiftZ;
  normals[1] = 1;
  uvs[0] = 0.5;
  uvs[1] = 0.5;

  let vIdx = 1;
  for (let rIdx = 1; rIdx <= rings; rIdx += 1) {
    const t = rIdx / rings;
    for (let s = 0; s < sectors; s += 1) {
      const ang = (s / sectors) * Math.PI * 2;
      const rad = rayRadii[s] * t;
      const lx = originShiftX + Math.cos(ang) * rad;
      const lz = originShiftZ + Math.sin(ang) * rad;
      positions[vIdx * 3] = cx + lx;
      positions[vIdx * 3 + 1] = level;
      positions[vIdx * 3 + 2] = cz + lz;
      normals[vIdx * 3 + 1] = 1;
      uvs[vIdx * 2] = 0.5 + (Math.cos(ang) * t) * 0.5;
      uvs[vIdx * 2 + 1] = 0.5 + (Math.sin(ang) * t) * 0.5;
      vIdx += 1;
    }
  }

  const indices = [];
  for (let s = 0; s < sectors; s += 1) {
    const next = (s + 1) % sectors;
    indices.push(0, 1 + next, 1 + s);
  }
  for (let rIdx = 1; rIdx < rings; rIdx += 1) {
    const row0 = 1 + (rIdx - 1) * sectors;
    const row1 = 1 + rIdx * sectors;
    for (let s = 0; s < sectors; s += 1) {
      const next = (s + 1) % sectors;
      const a = row0 + s;
      const b = row0 + next;
      const c = row1 + s;
      const d = row1 + next;
      indices.push(a, b, d, a, d, c);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function validate(rawParams = {}, rawSeed = null) {
  const warnings = [];
  const p = rawParams && typeof rawParams === 'object' ? rawParams : {};

  const level = round4(clampNumber(p.level ?? 2, -100, 300, 2));
  const rawW = Array.isArray(p.size) ? p.size[0] : p.width ?? 60;
  const rawD = Array.isArray(p.size) ? p.size[1] : p.depth ?? 60;
  const w = round4(clampNumber(rawW, 2, 2048, 60));
  const d = round4(clampNumber(rawD, 2, 2048, 60));
  if (Number(rawW) !== w && rawW !== undefined) warnings.push(`water.size[0] được giới hạn về ${w}m.`);
  if (Number(rawD) !== d && rawD !== undefined) warnings.push(`water.size[1] được giới hạn về ${d}m.`);

  const rawCx = Array.isArray(p.center) ? p.center[0] : 0;
  const rawCz = Array.isArray(p.center) ? p.center[1] : 0;
  const cx = round4(clampNumber(rawCx, -10000, 10000, 0));
  const cz = round4(clampNumber(rawCz, -10000, 10000, 0));

  let preset = typeof p.preset === 'string' ? p.preset.trim().toLowerCase() : 'lake';
  if (!WATER_PRESETS.includes(preset)) {
    if (p.preset !== undefined) warnings.push(`water.preset "${p.preset}" không hợp lệ, dùng "lake".`);
    preset = 'lake';
  }

  const rawOpacity = p.opacity ?? 0.72;
  const opacity = round4(clampNumber(rawOpacity, 0.2, 1.0, 0.72));
  if (Number(rawOpacity) !== opacity && p.opacity !== undefined) {
    warnings.push(`water.opacity được giới hạn về ${opacity}.`);
  }

  const animated = Boolean(p.animated);
  const seed = Math.floor(Math.abs(Number(rawSeed ?? p.seed ?? 12345))) || 12345;
  const lobeA = normalizeLobe(p.lobeA);
  const lobeB = normalizeLobe(p.lobeB);

  return {
    params: {
      level,
      size: [w, d],
      center: [cx, cz],
      preset,
      opacity,
      animated,
      seed,
      ...(lobeA ? { lobeA } : {}),
      ...(lobeB ? { lobeB } : {}),
    },
    warnings,
  };
}

export function estimateCost(params = {}) {
  if (params?.lobeA) return { vertices: 241, triangles: 432 };
  return { vertices: 25, triangles: 32 };
}

export function build(rawParams = {}) {
  const { params } = validate(rawParams);
  const [sizeW, sizeD] = params.size;
  const [cx, cz] = params.center;

  let geometry;
  if (params.lobeA) {
    const maxExtent = Math.max(
      sizeW * 0.5,
      sizeD * 0.5,
      Math.hypot(...params.lobeA.offset) + Math.max(params.lobeA.rx, params.lobeA.rz),
      params.lobeB ? Math.hypot(...params.lobeB.offset) + Math.max(params.lobeB.rx, params.lobeB.rz) : 0
    );
    geometry = buildOrganicLobePoolGeometry(params.lobeA, params.lobeB, cx, cz, params.level, maxExtent);
  } else {
    geometry = new THREE.PlaneGeometry(sizeW, sizeD, 4, 4);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(cx, params.level, cz);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }

  const style = WATER_STYLES[params.preset] || WATER_STYLES.lake;
  const material = new THREE.MeshStandardMaterial({
    color: style.color,
    roughness: style.roughness,
    metalness: style.metalness,
    transparent: params.opacity < 0.999,
    opacity: params.opacity,
    depthWrite: params.opacity >= 0.99,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'ProceduralWaterMesh';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.userData.waterAnimated = params.animated;
  mesh.userData.baseY = 0;

  const group = new THREE.Group();
  group.name = 'ProceduralWater';
  group.add(mesh);
  return group;
}
