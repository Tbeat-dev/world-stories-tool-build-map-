/**
 * Procedural Ground Plane Generator (Phase 5 Smart Generate)
 * Deterministic flat ground plane with material presets, UV tiling, and optional edgeFade.
 * Strictly sandboxed: zero eval/Function/fetch.
 */

import * as THREE from 'three';
import { clampNumber, round4, smoothstep } from './noise.js';

export const GROUND_PRESETS = [
  'grass',
  'dirt',
  'sand',
  'snow',
  'stone',
  'mud',
  'asphalt',
];

const GROUND_COLORS = {
  grass: { color: '#456f32', roughness: 0.88, accent: '#355925' },
  dirt: { color: '#78583c', roughness: 0.92, accent: '#5d422c' },
  sand: { color: '#d4bd8a', roughness: 0.9, accent: '#bda46f' },
  snow: { color: '#e6edf4', roughness: 0.72, accent: '#cdd9e6' },
  stone: { color: '#73787d', roughness: 0.85, accent: '#5a5e63' },
  mud: { color: '#4c3b2c', roughness: 0.65, accent: '#382a1f' },
  asphalt: { color: '#383b40', roughness: 0.84, accent: '#2b2d31' },
};

export const schema = {
  type: 'ground',
  version: 1,
  label: 'Ground (Mặt đất phẳng)',
  fields: {
    size: { type: 'vec2', label: 'Kích thước [W, D] (m)', min: [1, 1], max: [2048, 2048], default: [100, 100] },
    center: { type: 'vec2', label: 'Tâm [X, Z] (m)', min: [-10000, -10000], max: [10000, 10000], default: [0, 0] },
    preset: { type: 'select', label: 'Vật liệu bề mặt', options: GROUND_PRESETS, default: 'grass' },
    materialId: { type: 'material', label: 'Material PBR', default: null },
    tile: { type: 'number', label: 'Lặp texture (m)', min: 0.5, max: 64, step: 0.5, default: 4 },
    uvRotation: { type: 'number', label: 'Xoay UV (°)', min: -360, max: 360, step: 5, default: 0 },
    edgeFade: { type: 'number', label: 'Làm mờ viền (m)', min: 0, max: 50, step: 1, default: 0 },
  },
};

export function validate(rawParams = {}, rawSeed = null) {
  const warnings = [];
  const p = rawParams && typeof rawParams === 'object' ? rawParams : {};

  const rawW = Array.isArray(p.size) ? p.size[0] : p.width ?? 100;
  const rawD = Array.isArray(p.size) ? p.size[1] : p.depth ?? 100;
  const w = round4(clampNumber(rawW, 1, 2048, 100));
  const d = round4(clampNumber(rawD, 1, 2048, 100));
  if (Number(rawW) !== w && rawW !== undefined) warnings.push(`ground.size[0] được giới hạn về ${w}m.`);
  if (Number(rawD) !== d && rawD !== undefined) warnings.push(`ground.size[1] được giới hạn về ${d}m.`);

  const rawCx = Array.isArray(p.center) ? p.center[0] : 0;
  const rawCz = Array.isArray(p.center) ? p.center[1] : 0;
  const cx = round4(clampNumber(rawCx, -10000, 10000, 0));
  const cz = round4(clampNumber(rawCz, -10000, 10000, 0));

  let preset = typeof p.preset === 'string' ? p.preset.trim().toLowerCase() : 'grass';
  if (!GROUND_PRESETS.includes(preset)) {
    if (p.preset !== undefined) warnings.push(`ground.preset "${p.preset}" không hợp lệ, dùng "grass".`);
    preset = 'grass';
  }

  const materialId = typeof p.materialId === 'string' && p.materialId.trim() ? p.materialId.trim() : null;

  const rawTile = p.tile ?? 4;
  const tile = round4(clampNumber(rawTile, 0.5, 64, 4));
  if (Number(rawTile) !== tile && p.tile !== undefined) warnings.push(`ground.tile được giới hạn về ${tile}m.`);

  const rawRot = p.uvRotation ?? 0;
  const uvRotation = round4(clampNumber(rawRot, -360, 360, 0));

  const rawFade = p.edgeFade ?? 0;
  const edgeFade = round4(clampNumber(rawFade, 0, 50, 0));
  if (Number(rawFade) !== edgeFade && p.edgeFade !== undefined) warnings.push(`ground.edgeFade được giới hạn về ${edgeFade}m.`);

  const seed = Math.floor(Math.abs(Number(rawSeed ?? p.seed ?? 12345))) || 12345;

  return {
    params: {
      size: [w, d],
      center: [cx, cz],
      preset,
      materialId,
      tile,
      uvRotation,
      edgeFade,
      seed,
    },
    warnings,
  };
}

export function estimateCost(params = {}) {
  const segs = (Number(params?.edgeFade) || 0) > 0 ? 16 : 8;
  return {
    vertices: (segs + 1) * (segs + 1),
    triangles: segs * segs * 2,
  };
}

function createProceduralGroundTexture(preset) {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const c = canvas.getContext('2d');
    if (!c) return null;
    const spec = GROUND_COLORS[preset] || GROUND_COLORS.grass;
    c.fillStyle = spec.color;
    c.fillRect(0, 0, 128, 128);
    c.fillStyle = spec.accent;
    // Deterministic crisp surface pattern
    for (let y = 0; y < 128; y += 8) {
      for (let x = 0; x < 128; x += 8) {
        if (((x * 7 + y * 13) % 19) < 5) {
          c.fillRect(x, y, 4, 4);
        }
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 1);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  } catch {
    return null;
  }
}

export function build(rawParams = {}) {
  const { params } = validate(rawParams);
  const [sizeW, sizeD] = params.size;
  const [cx, cz] = params.center;
  const segs = params.edgeFade > 0 ? 16 : 8;
  const res = segs + 1;
  const halfW = sizeW * 0.5;
  const halfD = sizeD * 0.5;
  const tileMeters = Math.max(0.5, params.tile);
  const rotRad = (params.uvRotation * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);

  const vertCount = res * res;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);

  const spec = GROUND_COLORS[params.preset] || GROUND_COLORS.grass;
  const baseColor = new THREE.Color(spec.color);

  for (let iz = 0; iz < res; iz += 1) {
    const vz = iz / segs;
    const wz = cz - halfD + vz * sizeD;
    for (let ix = 0; ix < res; ix += 1) {
      const vx = ix / segs;
      const wx = cx - halfW + vx * sizeW;
      const idx = iz * res + ix;

      positions[idx * 3] = wx;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = wz;

      normals[idx * 3] = 0;
      normals[idx * 3 + 1] = 1;
      normals[idx * 3 + 2] = 0;

      // True world-space UV scaled by tileMeters & rotated around center
      const rawU = (wx - cx) / tileMeters;
      const rawV = (wz - cz) / tileMeters;
      uvs[idx * 2] = rawU * cosR - rawV * sinR;
      uvs[idx * 2 + 1] = rawU * sinR + rawV * cosR;

      let shade = 1.0;
      if (params.edgeFade > 0) {
        const dx = halfW - Math.abs(wx - cx);
        const dz = halfD - Math.abs(wz - cz);
        const edgeDist = Math.min(dx, dz);
        shade = 0.55 + 0.45 * smoothstep(0, params.edgeFade, edgeDist);
      }

      colors[idx * 3] = baseColor.r * shade;
      colors[idx * 3 + 1] = baseColor.g * shade;
      colors[idx * 3 + 2] = baseColor.b * shade;
    }
  }

  const indices = new Uint16Array(segs * segs * 6);
  let ptr = 0;
  for (let iz = 0; iz < segs; iz += 1) {
    for (let ix = 0; ix < segs; ix += 1) {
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
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  const uvAttr = new THREE.BufferAttribute(uvs, 2);
  geometry.setAttribute('uv', uvAttr);
  geometry.setAttribute('uv1', uvAttr);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const tex = params.materialId ? null : createProceduralGroundTexture(params.preset);

  const material = new THREE.MeshStandardMaterial({
    color: params.materialId ? '#ffffff' : (tex ? '#ffffff' : spec.color),
    map: tex || null,
    vertexColors: !params.materialId,
    roughness: spec.roughness,
    metalness: 0.02,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'ProceduralGroundMesh';
  mesh.receiveShadow = true;
  mesh.castShadow = false;

  const group = new THREE.Group();
  group.name = 'ProceduralGround';
  group.add(mesh);
  return group;
}
