/**
 * Procedural Environment Generator (Phase 5 Smart Generate)
 * Configures sky/background, fog, sun directional light, and ambient intensity.
 * Strictly sandboxed: zero eval/Function/fetch.
 */

import * as THREE from 'three';
import { clampNumber, round4 } from './noise.js';

export const TIME_OF_DAY_PRESETS = ['dawn', 'day', 'dusk', 'night', 'overcast'];

const ENV_DEFAULTS = {
  dawn: {
    skyColor: '#e8a87c',
    fogColor: '#d9a48f',
    fogDensity: 0.0045,
    sunColor: '#ffbe8a',
    sunIntensity: 1.5,
    sunDirection: [30, 14, 24],
    ambient: 0.65,
    ambientColor: '#ffd7ba',
  },
  day: {
    skyColor: '#87b8de',
    fogColor: '#b7d4e8',
    fogDensity: 0.0025,
    sunColor: '#fff6e0',
    sunIntensity: 2.1,
    sunDirection: [24, 38, 18],
    ambient: 0.75,
    ambientColor: '#dbeafe',
  },
  dusk: {
    skyColor: '#8f5a78',
    fogColor: '#9e6878',
    fogDensity: 0.005,
    sunColor: '#ff8a5b',
    sunIntensity: 1.35,
    sunDirection: [-32, 12, -20],
    ambient: 0.55,
    ambientColor: '#e9b7c8',
  },
  night: {
    skyColor: '#111a2e',
    fogColor: '#162238',
    fogDensity: 0.006,
    sunColor: '#9db8e8',
    sunIntensity: 0.55,
    sunDirection: [-18, 28, 14],
    ambient: 0.35,
    ambientColor: '#3b4e78',
  },
  overcast: {
    skyColor: '#8d99a6',
    fogColor: '#9aa5b0',
    fogDensity: 0.0075,
    sunColor: '#dce3eb',
    sunIntensity: 1.1,
    sunDirection: [12, 32, 10],
    ambient: 0.85,
    ambientColor: '#cbd5e1',
  },
};

export const schema = {
  type: 'environment',
  version: 1,
  label: 'Environment (Bầu trời, sương & ánh sáng)',
  fields: {
    timeOfDay: { type: 'select', label: 'Thời điểm', options: TIME_OF_DAY_PRESETS, default: 'day' },
    sunIntensity: { type: 'number', label: 'Cường độ mặt trời', min: 0, max: 5, step: 0.1, default: 2.1 },
    ambient: { type: 'number', label: 'Ánh sáng môi trường', min: 0, max: 3, step: 0.05, default: 0.75 },
    fogDensity: { type: 'number', label: 'Độ dày sương mù', min: 0, max: 0.05, step: 0.0005, default: 0.0025 },
  },
};

function sanitizeHexColor(val, fallback) {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    return val.trim();
  }
  return fallback;
}

export function validate(rawParams = {}, rawSeed = null) {
  const warnings = [];
  const p = rawParams && typeof rawParams === 'object' ? rawParams : {};

  let timeOfDay =
    typeof p.timeOfDay === 'string' ? p.timeOfDay.trim().toLowerCase() : 'day';
  if (!TIME_OF_DAY_PRESETS.includes(timeOfDay)) {
    if (p.timeOfDay !== undefined) {
      warnings.push(`environment.timeOfDay "${p.timeOfDay}" không hợp lệ, dùng "day".`);
    }
    timeOfDay = 'day';
  }

  const preset = ENV_DEFAULTS[timeOfDay] || ENV_DEFAULTS.day;

  const fogObj = p.fog && typeof p.fog === 'object' ? p.fog : {};
  const fogColor = sanitizeHexColor(fogObj.color ?? p.fogColor, preset.fogColor);
  const fogDensity = round4(
    clampNumber(fogObj.density ?? p.fogDensity ?? preset.fogDensity, 0, 0.05, preset.fogDensity)
  );

  const sunIntensity = round4(
    clampNumber(p.sunIntensity ?? preset.sunIntensity, 0, 5, preset.sunIntensity)
  );

  const dirIn = Array.isArray(p.sunDirection) ? p.sunDirection : preset.sunDirection;
  const sunDirection = [
    round4(clampNumber(dirIn[0] ?? preset.sunDirection[0], -200, 200, preset.sunDirection[0])),
    round4(clampNumber(dirIn[1] ?? preset.sunDirection[1], 1, 200, preset.sunDirection[1])),
    round4(clampNumber(dirIn[2] ?? preset.sunDirection[2], -200, 200, preset.sunDirection[2])),
  ];

  const ambientRaw = typeof p.ambient === 'object' && p.ambient !== null
    ? p.ambient.intensity
    : p.ambient;
  const ambient = round4(
    clampNumber(ambientRaw ?? preset.ambient, 0, 3, preset.ambient)
  );

  const skyColor = sanitizeHexColor(p.skyColor, preset.skyColor);
  const sunColor = sanitizeHexColor(p.sunColor, preset.sunColor);
  const ambientColor = sanitizeHexColor(
    typeof p.ambient === 'object' && p.ambient !== null ? p.ambient.color : p.ambientColor,
    preset.ambientColor
  );

  const seed = Math.floor(Math.abs(Number(rawSeed ?? p.seed ?? 12345))) || 12345;

  return {
    params: {
      timeOfDay,
      skyColor,
      fog: { color: fogColor, density: fogDensity },
      sunIntensity,
      sunColor,
      sunDirection,
      ambient,
      ambientColor,
      seed,
    },
    warnings,
  };
}

export function estimateCost() {
  return { vertices: 0, triangles: 0 };
}

export function build(rawParams = {}) {
  const { params } = validate(rawParams);
  const group = new THREE.Group();
  group.name = 'ProceduralEnvironment';
  group.userData.environment = params;
  return group;
}
