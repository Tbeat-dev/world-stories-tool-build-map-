/**
 * Procedural Environment Generator (Phase 5 Smart Generate)
 * Configures sky/background, fog, sun directional light, and ambient intensity.
 * Strictly sandboxed: zero eval/Function/fetch.
 */

import * as THREE from 'three';
import { clampNumber, round4 } from './noise.js';

export const TIME_OF_DAY_PRESETS = ['dawn', 'day', 'dusk', 'night', 'overcast'];
export const LOOK_PRESETS = ['stylized_forest_day', 'golden_hour', 'overcast', 'foggy_morning', 'dusk', 'night_moon', 'desert_noon', 'snow_day'];
const QUALITY_LEVELS = ['auto', 'low', 'medium', 'high', 'ultra'];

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

  const clamp = (value, min, max, fallback) => round4(clampNumber(value, min, max, fallback));
  const sourceSky = p.sky && typeof p.sky === 'object' ? p.sky : {};
  const sourceFog = p.fog && typeof p.fog === 'object' ? p.fog : {};
  const sourceSun = p.sun && typeof p.sun === 'object' ? p.sun : {};
  const sourceAmbient = p.ambientSettings && typeof p.ambientSettings === 'object'
    ? p.ambientSettings
    : (p.ambient && typeof p.ambient === 'object' ? p.ambient : {});
  const sourceHemi = sourceAmbient.hemi && typeof sourceAmbient.hemi === 'object' ? sourceAmbient.hemi : {};
  const sourcePost = p.post && typeof p.post === 'object' ? p.post : {};
  const enumValue = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;
  const vector3 = (value, fallback, min, max) => fallback.map((v, i) => clamp(value?.[i], min, max, v));
  const look = enumValue(p.look, LOOK_PRESETS, 'stylized_forest_day');
  const rawHours = Number(p.timeOfDayHours ?? (typeof p.timeOfDay === 'number' ? p.timeOfDay : NaN));
  const timeOfDayHours = Number.isFinite(rawHours) ? ((rawHours % 24) + 24) % 24 : ({ dawn: 6, day: 12, dusk: 18, night: 0, overcast: 12 })[timeOfDay];
  const quality = enumValue(String(p.quality || 'auto').toLowerCase(), QUALITY_LEVELS, 'auto');
  const skyMode = enumValue(sourceSky.mode, ['procedural', 'gradient', 'hdri', 'panorama', 'cubemap'], 'procedural');
  const fogMode = enumValue(sourceFog.mode, ['none', 'exp2', 'height'], fogDensity > 0 ? 'exp2' : 'none');
  const post = {
    aa: enumValue(sourcePost.aa, ['none', 'smaa', 'fxaa', 'msaa'], 'smaa'),
    ssao: { on: Boolean(sourcePost.ssao?.on), radius: clamp(sourcePost.ssao?.radius, 0, 3, 0.6), intensity: clamp(sourcePost.ssao?.intensity, 0, 3, 1) },
    bloom: { on: Boolean(sourcePost.bloom?.on), threshold: clamp(sourcePost.bloom?.threshold, 0, 2, 0.85), strength: clamp(sourcePost.bloom?.strength, 0, 2, 0.35), radius: clamp(sourcePost.bloom?.radius, 0, 1, 0.6) },
    godrays: { on: Boolean(sourcePost.godrays?.on), density: clamp(sourcePost.godrays?.density, 0, 1, 0.8), weight: clamp(sourcePost.godrays?.weight, 0, 1, 0.35), decay: clamp(sourcePost.godrays?.decay, 0, 1, 0.95) },
    vignette: { on: Boolean(sourcePost.vignette?.on), offset: clamp(sourcePost.vignette?.offset, 0, 1, 0.3), darkness: clamp(sourcePost.vignette?.darkness, 0, 1, 0.35) },
    grade: { saturation: clamp(sourcePost.grade?.saturation, 0, 2, 1.15), contrast: clamp(sourcePost.grade?.contrast, 0, 2, 1.05), temperature: clamp(sourcePost.grade?.temperature, -1, 1, 0.08), tint: clamp(sourcePost.grade?.tint, -1, 1, 0), lift: vector3(sourcePost.grade?.lift, [0, 0, 0], -1, 1), gamma: vector3(sourcePost.grade?.gamma, [1, 1, 1], 0, 2), gain: vector3(sourcePost.grade?.gain, [1, 1, 1], 0, 2) },
    dof: { on: Boolean(sourcePost.dof?.on), focus: clamp(sourcePost.dof?.focus, 0, 1000, 25), aperture: clamp(sourcePost.dof?.aperture, 0, 0.01, 0.0004), maxBlur: clamp(sourcePost.dof?.maxBlur, 0, 0.1, 0.01) },
  };

  const skyObj = {
    mode: skyMode,
    sunElevation: clamp(sourceSky.sunElevation, -90, 90, 28),
    sunAzimuth: clamp(sourceSky.sunAzimuth, 0, 360, 140),
    turbidity: clamp(sourceSky.turbidity, 1, 20, 4),
    rayleigh: clamp(sourceSky.rayleigh, 0, 4, 1.5),
    mieCoefficient: clamp(sourceSky.mieCoefficient, 0, 0.1, 0.005),
    mieDirectionalG: clamp(sourceSky.mieDirectionalG, 0, 0.99, 0.8),
    hdriAssetId: typeof sourceSky.hdriAssetId === 'string' ? sourceSky.hdriAssetId : null,
    textureAssetId: typeof sourceSky.textureAssetId === 'string' ? sourceSky.textureAssetId : null,
    textureHash: typeof sourceSky.textureHash === 'string' ? sourceSky.textureHash : null,
    rotation: clamp(sourceSky.rotation, -360, 360, 0),
    exposure: clamp(sourceSky.exposure, 0, 5, 1),
    tint: sanitizeHexColor(sourceSky.tint, '#ffffff'),
    sunFromSky: Boolean(sourceSky.sunFromSky),
    iblFromSky: sourceSky.iblFromSky !== undefined ? Boolean(sourceSky.iblFromSky) : Boolean(sourceAmbient.ibl),
    fogFromHorizon: Boolean(sourceSky.fogFromHorizon),
    horizonColor: sanitizeHexColor(sourceSky.horizonColor, skyColor),
  };
  if (sourceSky.style !== undefined) {
    skyObj.style = enumValue(sourceSky.style, ['physical', 'stylized', 'gradient', 'panorama'], 'stylized');
  }

  const outParams = {
    timeOfDay,
    skyColor,
    fog: { color: fogColor, density: fogDensity },
    sunIntensity,
    sunColor,
    sunDirection,
    ambient,
    ambientColor,
    seed,
    version: 1,
    look,
    timeOfDayHours,
    renderer: {
      toneMapping: enumValue(p.renderer?.toneMapping, ['ACES', 'Neutral', 'Reinhard', 'Off'], 'ACES'),
      exposure: clamp(p.renderer?.exposure, 0.1, 3, 1),
      shadowType: enumValue(p.renderer?.shadowType, ['PCFSoft', 'VSM'], 'PCFSoft'),
      pixelRatioCap: clamp(p.renderer?.pixelRatioCap, 1, 2, 2),
    },
    sky: skyObj,
    clouds: { on: Boolean(p.clouds?.on), coverage: clamp(p.clouds?.coverage, 0, 1, 0.45), softness: clamp(p.clouds?.softness, 0, 1, 0.6), speed: clamp(p.clouds?.speed, 0, 1, 0.02), height: clamp(p.clouds?.height, 1, 10000, 400), color: sanitizeHexColor(p.clouds?.color, '#ffffff') },
    sun: { color: typeof sourceSun.color === 'string' ? sourceSun.color : 'auto', kelvin: clamp(sourceSun.kelvin, 1000, 20000, 5200), intensity: clamp(sourceSun.intensity ?? sunIntensity, 0, 10, sunIntensity), castShadow: sourceSun.castShadow !== false, shadow: { mapSize: Math.round(clamp(sourceSun.shadow?.mapSize, 512, 4096, 2048)), distance: clamp(sourceSun.shadow?.distance, 1, 1000, 120), bias: clamp(sourceSun.shadow?.bias, -0.01, 0.01, -0.0004), normalBias: clamp(sourceSun.shadow?.normalBias, 0, 1, 0.05), cascades: Math.round(clamp(sourceSun.shadow?.cascades, 1, 4, 1)) } },
    ambient,
    ambientSettings: { ibl: Boolean(sourceAmbient.ibl), iblIntensity: clamp(sourceAmbient.iblIntensity, 0, 3, 0.9), hemi: { sky: sanitizeHexColor(sourceHemi.sky, '#9ec8ff'), ground: sanitizeHexColor(sourceHemi.ground, '#6b5a3a'), intensity: clamp(sourceHemi.intensity, 0, 3, ambient * 0.75) } },
    fog: { color: typeof sourceFog.color === 'string' ? sourceFog.color : fogColor, mode: fogMode, density: clamp(sourceFog.density ?? fogDensity, 0, 0.05, fogDensity), heightFalloff: clamp(sourceFog.heightFalloff, 0, 2, 0.05), baseHeight: clamp(sourceFog.baseHeight, -10000, 10000, 0) },
    post,
    wind: { direction: vector3(p.wind?.direction, [1, 0, 0.3], -1, 1), strength: clamp(p.wind?.strength, 0, 10, 1), gustiness: clamp(p.wind?.gustiness, 0, 1, 0.4) },
    quality,
  };

  if (p.time && typeof p.time === 'object' && !Array.isArray(p.time)) {
    const rawT = Number(p.time.timeOfDay ?? timeOfDayHours);
    const wrappedT = Number.isFinite(rawT) ? ((rawT % 24) + 24) % 24 : timeOfDayHours;
    const rawDayLen = Number(p.time.dayLengthSec ?? 600);
    if (p.time.dayLengthSec !== undefined && (!Number.isFinite(rawDayLen) || rawDayLen <= 0)) {
      warnings.push('environment.time.dayLengthSec không hợp lệ, clamp >= 10s.');
    }
    const rawLat = Number(p.time.latitude ?? 21);
    if (p.time.latitude !== undefined && (!Number.isFinite(rawLat) || rawLat < -90 || rawLat > 90)) {
      warnings.push('environment.time.latitude ngoài [-90, 90], đã clamp.');
    }
    outParams.time = {
      mode: enumValue(p.time.mode, ['astronomical', 'artistic', 'manual'], 'astronomical'),
      timeOfDay: round4(wrappedT >= 24 ? 0 : wrappedT),
      dayOfYear: Math.round(clamp(p.time.dayOfYear, 1, 366, 172)),
      latitude: round4(clampNumber(p.time.latitude, -90, 90, 21)),
      northOffset: round4(clampNumber(p.time.northOffset, -360, 360, 0)),
      dayLengthSec: round4(clampNumber(p.time.dayLengthSec, 10, 86400, 600)),
      playing: Boolean(p.time.playing),
      speed: round4(clampNumber(p.time.speed, 0, 3600, 1)),
      loop: p.time.loop !== false,
      ...(p.time.manualElevation !== undefined ? { manualElevation: round4(clampNumber(p.time.manualElevation, -90, 90, 30)) } : {}),
      ...(p.time.manualAzimuth !== undefined ? { manualAzimuth: round4(((Number(p.time.manualAzimuth) || 140) % 360 + 360) % 360) } : {}),
      ...(p.time.artistic && typeof p.time.artistic === 'object' ? { artistic: { ...p.time.artistic } } : {}),
    };
  }

  if (p.celestial && typeof p.celestial === 'object' && !Array.isArray(p.celestial)) {
    const sunC = p.celestial.sun && typeof p.celestial.sun === 'object' ? p.celestial.sun : {};
    const moonC = p.celestial.moon && typeof p.celestial.moon === 'object' ? p.celestial.moon : {};
    const starsC = p.celestial.stars && typeof p.celestial.stars === 'object' ? p.celestial.stars : {};
    outParams.celestial = {
      sun: {
        enabled: sunC.enabled !== false,
        disc: sunC.disc !== false,
        sizeDeg: clamp(sunC.sizeDeg, 0.1, 10, 0.53),
        glow: clamp(sunC.glow, 0, 2, 0.6),
      },
      moon: {
        enabled: moonC.enabled !== false,
        phaseMode: enumValue(moonC.phaseMode, ['auto', 'manual'], 'auto'),
        phase: clamp(moonC.phase, 0, 1, 0.5),
        sizeDeg: clamp(moonC.sizeDeg, 0.1, 10, 0.6),
        tint: sanitizeHexColor(moonC.tint, '#cfd8ff'),
        lightIntensity: clamp(moonC.lightIntensity, 0, 2, 0.25),
        textureAssetId: typeof moonC.textureAssetId === 'string' && moonC.textureAssetId.trim() ? moonC.textureAssetId.trim() : null,
        orbitOffsetHours: round4(clampNumber(moonC.orbitOffsetHours, -12, 12, 0.8)),
      },
      stars: {
        enabled: starsC.enabled !== false,
        density: clamp(starsC.density, 0, 3, 1.0),
        brightness: clamp(starsC.brightness, 0, 3, 1.0),
        twinkle: clamp(starsC.twinkle, 0, 2, 0.3),
        milkyWayAssetId: typeof starsC.milkyWayAssetId === 'string' && starsC.milkyWayAssetId.trim() ? starsC.milkyWayAssetId.trim() : null,
      },
    };
  }

  if (p.tod && typeof p.tod === 'object' && !Array.isArray(p.tod)) {
    outParams.tod = {
      profile: typeof p.tod.profile === 'string' && p.tod.profile.trim() ? p.tod.profile.trim() : 'stylized_fantasy',
      interp: enumValue(p.tod.interp, ['linear', 'smoothstep', 'catmull-rom'], 'smoothstep'),
      curves: p.tod.curves && typeof p.tod.curves === 'object' && !Array.isArray(p.tod.curves)
        ? JSON.parse(JSON.stringify(p.tod.curves))
        : {},
    };
  }

  if (p.weather && typeof p.weather === 'object' && !Array.isArray(p.weather)) {
    outParams.weather = {
      cloudCoverage: clamp(p.weather.cloudCoverage, 0, 1, 0.4),
      sunOcclusion: clamp(p.weather.sunOcclusion, 0, 1, 0),
      fogBoost: clamp(p.weather.fogBoost, 0, 1, 0),
    };
  }

  if (Array.isArray(p.bindings)) {
    outParams.bindings = JSON.parse(JSON.stringify(p.bindings));
  }

  return {
    params: outParams,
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
