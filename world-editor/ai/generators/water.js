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

  return {
    params: {
      level,
      size: [w, d],
      center: [cx, cz],
      preset,
      opacity,
      animated,
      seed,
    },
    warnings,
  };
}

export function estimateCost() {
  return { vertices: 25, triangles: 32 };
}

export function build(rawParams = {}) {
  const { params } = validate(rawParams);
  const [sizeW, sizeD] = params.size;
  const [cx, cz] = params.center;

  const geometry = new THREE.PlaneGeometry(sizeW, sizeD, 4, 4);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(cx, params.level, cz);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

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
