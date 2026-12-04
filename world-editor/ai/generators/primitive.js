/**
 * Procedural Basic Primitive Generator (Phase 5 Smart Generate)
 * Supports box, cylinder, cone, sphere, plane, ramp with materialPreset or hex color.
 * Strictly sandboxed: zero eval/Function/fetch.
 */

import * as THREE from 'three';
import { clampNumber, round4 } from './noise.js';

export const PRIMITIVE_SHAPES = ['box', 'cylinder', 'cone', 'sphere', 'plane', 'ramp'];
export const PRIMITIVE_MATERIAL_PRESETS = [
  'default',
  'stone',
  'wood',
  'brick',
  'metal',
  'plaster',
];

const MATERIAL_STYLES = {
  default: { color: '#94a3b8', roughness: 0.72, metalness: 0.08 },
  stone: { color: '#78716c', roughness: 0.88, metalness: 0.04 },
  wood: { color: '#855836', roughness: 0.82, metalness: 0.02 },
  brick: { color: '#9a4332', roughness: 0.86, metalness: 0.02 },
  metal: { color: '#64748b', roughness: 0.35, metalness: 0.65 },
  plaster: { color: '#cbd5e1', roughness: 0.84, metalness: 0.02 },
};

export const schema = {
  type: 'primitive',
  version: 1,
  label: 'Primitive (Khối cơ bản)',
  fields: {
    shape: { type: 'select', label: 'Hình dạng', options: PRIMITIVE_SHAPES, default: 'box' },
    size: { type: 'vec3', label: 'Kích thước [X, Y, Z] (m)', min: [0.1, 0.1, 0.1], max: [200, 200, 200], default: [2, 2, 2] },
    materialPreset: { type: 'select', label: 'Chất liệu', options: PRIMITIVE_MATERIAL_PRESETS, default: 'stone' },
    color: { type: 'color', label: 'Màu tùy chỉnh', default: '' },
  },
};

export function validate(rawParams = {}, rawSeed = null) {
  const warnings = [];
  const p = rawParams && typeof rawParams === 'object' ? rawParams : {};

  let shape = typeof p.shape === 'string' ? p.shape.trim().toLowerCase() : 'box';
  if (!PRIMITIVE_SHAPES.includes(shape)) {
    if (p.shape !== undefined) warnings.push(`primitive.shape "${p.shape}" không hợp lệ, dùng "box".`);
    shape = 'box';
  }

  const sx = round4(clampNumber(p.size?.[0] ?? 2, 0.1, 200, 2));
  const sy = round4(clampNumber(p.size?.[1] ?? 2, 0.1, 200, 2));
  const sz = round4(clampNumber(p.size?.[2] ?? 2, 0.1, 200, 2));

  const pos = [
    round4(clampNumber(p.position?.[0] ?? 0, -10000, 10000, 0)),
    round4(clampNumber(p.position?.[1] ?? 0, -1000, 1000, 0)),
    round4(clampNumber(p.position?.[2] ?? 0, -10000, 10000, 0)),
  ];
  const rot = [
    round4(clampNumber(p.rotation?.[0] ?? 0, -360, 360, 0)),
    round4(clampNumber(p.rotation?.[1] ?? 0, -360, 360, 0)),
    round4(clampNumber(p.rotation?.[2] ?? 0, -360, 360, 0)),
  ];

  let materialPreset =
    typeof p.materialPreset === 'string' ? p.materialPreset.trim().toLowerCase() : 'default';
  if (!PRIMITIVE_MATERIAL_PRESETS.includes(materialPreset)) {
    materialPreset = 'default';
  }

  const color =
    typeof p.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.color.trim())
      ? p.color.trim()
      : '';

  const seed = Math.floor(Math.abs(Number(rawSeed ?? p.seed ?? 12345))) || 12345;

  return {
    params: {
      shape,
      size: [sx, sy, sz],
      position: pos,
      rotation: rot,
      materialPreset,
      color,
      seed,
    },
    warnings,
  };
}

export function estimateCost(params = {}) {
  switch (params?.shape) {
    case 'sphere':
      return { vertices: 289, triangles: 512 };
    case 'cylinder':
      return { vertices: 66, triangles: 64 };
    case 'cone':
      return { vertices: 34, triangles: 32 };
    case 'plane':
      return { vertices: 4, triangles: 2 };
    case 'ramp':
      return { vertices: 18, triangles: 8 };
    case 'box':
    default:
      return { vertices: 24, triangles: 12 };
  }
}

function buildRampGeometry(sx, sy, sz) {
  // Wedge ramp ascending along +Z: bottom sits at y=0, high edge at +z/2 reaches y=sy
  const hx = sx * 0.5;
  const hz = sz * 0.5;
  const positions = new Float32Array([
    // Bottom face (y = 0)
    -hx, 0, -hz,   hx, 0, -hz,   hx, 0, hz,
    -hx, 0, -hz,   hx, 0, hz,   -hx, 0, hz,
    // Back vertical face (z = +hz)
    -hx, 0, hz,    hx, 0, hz,    hx, sy, hz,
    -hx, 0, hz,    hx, sy, hz,  -hx, sy, hz,
    // Sloped top face
    -hx, 0, -hz,  -hx, sy, hz,   hx, sy, hz,
    -hx, 0, -hz,   hx, sy, hz,   hx, 0, -hz,
    // Left triangle (x = -hx)
    -hx, 0, -hz,  -hx, 0, hz,   -hx, sy, hz,
    // Right triangle (x = +hx)
     hx, 0, -hz,   hx, sy, hz,   hx, 0, hz,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

export function build(rawParams = {}) {
  const { params } = validate(rawParams);
  const [sx, sy, sz] = params.size;
  let geometry;

  switch (params.shape) {
    case 'cylinder': {
      geometry = new THREE.CylinderGeometry(sx * 0.5, sx * 0.5, sy, 16);
      geometry.translate(0, sy * 0.5, 0);
      break;
    }
    case 'cone': {
      geometry = new THREE.ConeGeometry(sx * 0.5, sy, 16);
      geometry.translate(0, sy * 0.5, 0);
      break;
    }
    case 'sphere': {
      geometry = new THREE.SphereGeometry(0.5, 16, 12);
      geometry.scale(sx, sy, sz);
      geometry.translate(0, sy * 0.5, 0);
      break;
    }
    case 'plane': {
      geometry = new THREE.PlaneGeometry(sx, sz, 1, 1);
      geometry.rotateX(-Math.PI / 2);
      break;
    }
    case 'ramp': {
      geometry = buildRampGeometry(sx, sy, sz);
      break;
    }
    case 'box':
    default: {
      geometry = new THREE.BoxGeometry(sx, sy, sz);
      geometry.translate(0, sy * 0.5, 0);
      break;
    }
  }

  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const style = MATERIAL_STYLES[params.materialPreset] || MATERIAL_STYLES.default;
  const material = new THREE.MeshStandardMaterial({
    color: params.color || style.color,
    roughness: style.roughness,
    metalness: style.metalness,
    side: params.shape === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `ProceduralPrimitive_${params.shape}`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const group = new THREE.Group();
  group.name = 'ProceduralPrimitive';
  group.add(mesh);
  return group;
}
