/**
 * Environment Variables (Env) — Computed O(1) per frame from WorldClock + Celestial + ToD Curves + Weather.
 * Exports a shared uniform dictionary for shaders and an Env.get(name) registry for gameplay/bindings.
 */

import * as THREE from 'three';
import { computeMoonPosition, computeSunPosition } from './celestial.js';
import { evaluateTodCurves, hexToLinearRgb, linearRgbToHex } from './curves.js';
import { wrapTime24 } from './clock.js';
import { resolveRegionAt } from '../regions.js';

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

export function createDefaultPhase7bEnvironment(overrides = {}) {
  const base = {
    version: 1,
    look: 'stylized_forest_day',
    quality: 'auto',
    time: {
      mode: 'astronomical',
      timeOfDay: 10.0,
      dayOfYear: 172,
      latitude: 21.0,
      northOffset: 0,
      dayLengthSec: 600,
      playing: false,
      speed: 1.0,
      loop: true,
    },
    celestial: {
      sun: { enabled: true, disc: true, sizeDeg: 0.53, glow: 0.6 },
      moon: {
        enabled: true,
        phaseMode: 'auto',
        phase: 0.5,
        sizeDeg: 0.6,
        tint: '#cfd8ff',
        lightIntensity: 0.25,
        textureAssetId: null,
        orbitOffsetHours: 0.8,
      },
      stars: {
        enabled: true,
        density: 1.0,
        brightness: 1.0,
        twinkle: 0.3,
        milkyWayAssetId: null,
      },
    },
    sky: {
      style: 'stylized',
      mode: 'procedural',
      turbidity: 4.5,
      rayleigh: 1.6,
      mieCoefficient: 0.005,
      mieDirectionalG: 0.82,
      iblFromSky: true,
      fogFromHorizon: true,
    },
    tod: {
      profile: 'stylized_fantasy',
      interp: 'smoothstep',
      curves: {},
    },
    weather: {
      cloudCoverage: 0.4,
      sunOcclusion: 0.0,
      fogBoost: 0.0,
    },
    clouds: {
      on: true,
      coverage: 0.4,
      softness: 0.6,
      speed: 0.02,
      height: 400,
      color: '#ffffff',
    },
    wind: {
      direction: [1, 0, 0.3],
      strength: 1.0,
      gustiness: 0.4,
    },
    renderer: {
      toneMapping: 'ACES',
      exposure: 1.0,
      shadowType: 'PCFSoft',
      pixelRatioCap: 2,
    },
    ambientSettings: {
      ibl: true,
      iblIntensity: 0.85,
      hemi: { sky: '#9ec8ff', ground: '#5e5038', intensity: 0.75 },
    },
    fog: {
      mode: 'exp2',
      color: 'auto',
      density: 0.0022,
    },
    bindings: [],
  };
  return {
    ...base,
    ...overrides,
    time: { ...base.time, ...(overrides.time || {}) },
    celestial: {
      sun: { ...base.celestial.sun, ...(overrides.celestial?.sun || {}) },
      moon: { ...base.celestial.moon, ...(overrides.celestial?.moon || {}) },
      stars: { ...base.celestial.stars, ...(overrides.celestial?.stars || {}) },
    },
    sky: { ...base.sky, ...(overrides.sky || {}) },
    tod: { ...base.tod, ...(overrides.tod || {}) },
    weather: { ...base.weather, ...(overrides.weather || {}) },
    clouds: { ...base.clouds, ...(overrides.clouds || {}) },
    wind: { ...base.wind, ...(overrides.wind || {}) },
    renderer: { ...base.renderer, ...(overrides.renderer || {}) },
    ambientSettings: { ...base.ambientSettings, ...(overrides.ambientSettings || {}) },
    fog: { ...base.fog, ...(overrides.fog || {}) },
  };
}

/**
 * Computes all derived Phase 7B Environment Variables for the current frame.
 */
export function computeEnvironmentVariables({
  environment = {},
  timeOfDay = null,
  dayOfYear = null,
  prevIsDay = null,
} = {}) {
  const env = environment && typeof environment === 'object' ? environment : {};
  const timeCfg = env.time && typeof env.time === 'object' ? env.time : {};
  const weather = env.weather && typeof env.weather === 'object' ? env.weather : {};
  const celestial = env.celestial && typeof env.celestial === 'object' ? env.celestial : {};

  const time = wrapTime24(timeOfDay !== null && timeOfDay !== undefined ? timeOfDay : (timeCfg.timeOfDay ?? env.timeOfDayHours ?? 12));
  const doy = Math.max(1, Math.min(366, Math.round(Number(dayOfYear ?? timeCfg.dayOfYear ?? 172))));
  const latitude = Math.max(-90, Math.min(90, Number(timeCfg.latitude ?? 21.0)));
  const northOffset = Number(timeCfg.northOffset ?? 0) || 0;
  const mode = ['astronomical', 'artistic', 'manual'].includes(timeCfg.mode) ? timeCfg.mode : 'astronomical';

  const sun = computeSunPosition({
    mode,
    timeOfDay: time,
    dayOfYear: doy,
    latitude,
    northOffset,
    artistic: timeCfg.artistic || {},
    manual: {
      elevation: timeCfg.manualElevation ?? env.sky?.sunElevation ?? 30,
      azimuth: timeCfg.manualAzimuth ?? env.sky?.sunAzimuth ?? 140,
    },
  });

  const moon = computeMoonPosition({
    timeOfDay: time,
    dayOfYear: doy,
    latitude,
    northOffset,
    mode,
    artistic: timeCfg.artistic || {},
    celestialMoon: celestial.moon || {},
  });

  const sunOcclusion = clamp01(weather.sunOcclusion ?? 0);
  const cloudCoverage = clamp01(weather.cloudCoverage ?? env.clouds?.coverage ?? 0.4);
  const fogBoost = Math.max(0, Math.min(1, Number(weather.fogBoost ?? 0) || 0));

  const rawDaylight = smoothstep(-6, 15, sun.elevation);
  const daylight = clamp01(rawDaylight * (1 - sunOcclusion * 0.85));
  const night = clamp01(1 - smoothstep(-18, -6, sun.elevation));
  // Bell curve peaking around -4°..0° inside [-18°, +6°]
  const twilight = clamp01(smoothstep(-18, -4, sun.elevation) * (1 - smoothstep(-1, 8, sun.elevation)));
  const goldenHour = clamp01(smoothstep(-1.5, 4, sun.elevation) * (1 - smoothstep(6, 14, sun.elevation)));

  // Hysteresis avoids flicker when dragging across horizon
  let isDay;
  if (typeof prevIsDay === 'boolean') {
    if (prevIsDay && sun.elevation <= -1.0) isDay = false;
    else if (!prevIsDay && sun.elevation >= 1.0) isDay = true;
    else isDay = prevIsDay;
  } else {
    isDay = sun.elevation >= 0;
  }

  const curves = evaluateTodCurves(env.tod || {}, time);

  // Horizon warms subtly during goldenHour/twilight
  const warmMix = Math.max(goldenHour * 0.25, twilight * 0.15);
  const warmHorizon = hexToLinearRgb('#ff8652');
  const horizonLinear = [0, 1, 2].map((i) => curves.skyHorizonLinear[i] * (1 - warmMix) + warmHorizon[i] * warmMix);
  const skyHorizon = linearRgbToHex(horizonLinear);

  const fogFromHorizon = env.sky?.fogFromHorizon !== false;
  const fogColor = fogFromHorizon
    ? linearRgbToHex([0, 1, 2].map((i) => curves.fogColorLinear[i] * 0.65 + horizonLinear[i] * 0.35))
    : curves.fogColor;
  const fogDensity = Math.min(0.05, curves.fogDensity * (1 + fogBoost * 2.5));

  // Crossfade keyLight weight smoothly without shadow popping across twilight:
  // Daytime shadow light (sun): fades to 0 by sunElevation = 0..+1.5°
  // Nighttime shadow light (moon): fades in smoothly only when night > 0.15 and moonElevation > 2°
  const sunShadowWeight = smoothstep(0.5, 4.0, sun.elevation);
  const moonHorizonFactor = smoothstep(0.5, 6.0, moon.elevation);
  const moonIntensityFactor = night * moonHorizonFactor * (0.25 + 0.75 * moon.illumination);
  const moonLightMax = Number(celestial.moon?.lightIntensity ?? 0.28);
  const moonIntensity = moonLightMax * moonIntensityFactor * (1 - sunOcclusion * 0.6);
  const sunIntensity = curves.sunIntensity * smoothstep(-3, 8, sun.elevation) * (1 - sunOcclusion * 0.75);

  // Active dominant key light switches ONLY when its intensity is effectively ~0 during twilight crossfade
  const dominantKey = sunShadowWeight >= moonIntensityFactor * 0.5 && sun.elevation > -1.0 ? 'sun' : 'moon';
  const dominantShadowAlpha = dominantKey === 'sun'
    ? smoothstep(1.5, 6.0, sun.elevation)
    : smoothstep(2.0, 8.0, moon.elevation) * smoothstep(-6.0, -11.0, sun.elevation);

  const exposure = curves.exposure;
  const windDir = Array.isArray(env.wind?.direction) && env.wind.direction.length >= 3
    ? env.wind.direction
    : [1, 0, 0.3];
  const windStrength = Number(env.wind?.strength ?? 1.0);

  return {
    time,
    t01: time / 24,
    dayOfYear: doy,
    sunElevation: sun.elevation,
    sunAzimuth: sun.azimuth,
    sunDir: sun.dir,
    moonElevation: moon.elevation,
    moonAzimuth: moon.azimuth,
    moonDir: moon.dir,
    moonPhase: moon.phase,
    moonIllumination: moon.illumination,
    daylight,
    twilight,
    night,
    goldenHour,
    isDay,
    sunColor: curves.sunColor,
    sunIntensity,
    moonIntensity,
    moonColor: celestial.moon?.tint || '#cfd8ff',
    dominantKey,
    dominantShadowAlpha,
    ambientColor: curves.ambientColor,
    ambient: curves.ambientIntensity,
    exposure,
    skyZenith: curves.skyZenith,
    skyHorizon,
    fogColor,
    fogDensity,
    cloudTint: curves.cloudTint,
    cloudCoverage,
    sunOcclusion,
    fogBoost,
    saturation: curves.saturation,
    bloomStrength: curves.bloomStrength,
    windDirection: windDir,
    windStrength,
  };
}

/**
 * Blends Region atmosphere/interior overrides smoothly as camera moves between Regions.
 */
export function computeRegionBlendedAtmosphere({
  vars = {},
  cameraPosition = [0, 0, 0],
  regions = [],
  activeWeights = null,
  dtSec = 0,
} = {}) {
  const weights = activeWeights instanceof Map ? activeWeights : new Map();
  if (!Array.isArray(regions) || regions.length === 0) {
    weights.clear();
    return {
      vars: { ...vars },
      interiorFactor: 0,
      skyIntensityMult: 1,
      activeRegionId: null,
      weights,
    };
  }

  const posArr = Array.isArray(cameraPosition)
    ? cameraPosition
    : [Number(cameraPosition?.x) || 0, Number(cameraPosition?.y) || 0, Number(cameraPosition?.z) || 0];
  const activeRegion = resolveRegionAt(posArr, regions);
  const activeId = activeRegion?.regionId || null;

  const getOverride = (region) =>
    region?.environmentOverride || region?.metadata?.environmentOverride || null;

  for (const r of regions) {
    const ov = getOverride(r);
    if (!ov) continue;
    const isTarget = r.regionId === activeId;
    const targetWeight = isTarget ? 1 : 0;
    const prevWeight = weights.get(r.regionId) ?? 0;
    const blendDist = Math.max(0.5, Number(r.blend ?? ov.blend ?? 4));
    let nextWeight = targetWeight;
    if (dtSec > 0) {
      const rate = Math.max(0.8, 10 / blendDist);
      const alpha = 1 - Math.exp(-rate * Math.min(0.25, dtSec));
      nextWeight = prevWeight + (targetWeight - prevWeight) * alpha;
    }
    if (nextWeight < 0.002 && !isTarget) {
      weights.delete(r.regionId);
    } else {
      weights.set(r.regionId, clamp01(nextWeight));
    }
  }

  let outVars = { ...vars };
  let interiorFactor = 0;
  let skyIntensityMult = 1;

  for (const r of regions) {
    const w = weights.get(r.regionId) || 0;
    if (w <= 0.002) continue;
    const ov = getOverride(r);
    if (!ov) continue;

    const isInterior = Boolean(ov.interior);
    if (isInterior) interiorFactor = Math.max(interiorFactor, w);
    const sunMult = Number.isFinite(Number(ov.sunMult))
      ? Number(ov.sunMult)
      : isInterior
        ? 0.08
        : 1.0;
    const ambientMult = Number.isFinite(Number(ov.ambientMult))
      ? Number(ov.ambientMult)
      : isInterior
        ? 0.65
        : 1.0;
    const skyMult = Number.isFinite(Number(ov.skyIntensityMult))
      ? Number(ov.skyIntensityMult)
      : isInterior
        ? 0.15
        : 1.0;

    outVars.sunIntensity *= 1 + (sunMult - 1) * w;
    outVars.moonIntensity *= 1 + (sunMult - 1) * w;
    outVars.ambient *= 1 + (ambientMult - 1) * w;
    skyIntensityMult *= 1 + (skyMult - 1) * w;

    if (typeof ov.fogColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(ov.fogColor)) {
      const a = hexToLinearRgb(outVars.fogColor || '#b7d4e8');
      const b = hexToLinearRgb(ov.fogColor);
      outVars.fogColor = linearRgbToHex([0, 1, 2].map((i) => a[i] * (1 - w) + b[i] * w));
    }
    if (Number.isFinite(Number(ov.fogDensity))) {
      outVars.fogDensity = Math.max(0, outVars.fogDensity * (1 - w) + Number(ov.fogDensity) * w);
    }
    if (typeof ov.ambientColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(ov.ambientColor)) {
      const a = hexToLinearRgb(outVars.ambientColor || '#ffffff');
      const b = hexToLinearRgb(ov.ambientColor);
      outVars.ambientColor = linearRgbToHex([0, 1, 2].map((i) => a[i] * (1 - w) + b[i] * w));
    }
    if (typeof ov.sunColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(ov.sunColor)) {
      const a = hexToLinearRgb(outVars.sunColor || '#fff4dc');
      const b = hexToLinearRgb(ov.sunColor);
      outVars.sunColor = linearRgbToHex([0, 1, 2].map((i) => a[i] * (1 - w) + b[i] * w));
    }
    if (typeof ov.hemiSkyColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(ov.hemiSkyColor)) {
      const a = hexToLinearRgb(outVars.skyZenith || '#2d76d8');
      const b = hexToLinearRgb(ov.hemiSkyColor);
      outVars.skyZenith = linearRgbToHex([0, 1, 2].map((i) => a[i] * (1 - w) + b[i] * w));
    }
  }

  return {
    vars: outVars,
    interiorFactor: clamp01(interiorFactor),
    skyIntensityMult: Math.max(0, skyIntensityMult),
    activeRegionId: activeId,
    weights,
  };
}

/**
 * Shared uniform dictionary + JS Env lookup API (`Env.get("daylight")`).
 */
export class EnvironmentVariablesStore {
  constructor() {
    this._current = computeEnvironmentVariables({});
    this.sharedUniforms = {
      uEnvTime: { value: this._current.time },
      uEnvDaylight: { value: this._current.daylight },
      uEnvTwilight: { value: this._current.twilight },
      uEnvNight: { value: this._current.night },
      uEnvGoldenHour: { value: this._current.goldenHour },
      uEnvSunDir: { value: new THREE.Vector3(...this._current.sunDir) },
      uEnvMoonDir: { value: new THREE.Vector3(...this._current.moonDir) },
      uEnvSunColor: { value: new THREE.Color(this._current.sunColor) },
      uEnvSkyZenith: { value: new THREE.Color(this._current.skyZenith) },
      uEnvSkyHorizon: { value: new THREE.Color(this._current.skyHorizon) },
      uEnvFogColor: { value: new THREE.Color(this._current.fogColor) },
      uEnvCloudTint: { value: new THREE.Color(this._current.cloudTint) },
      uEnvExposure: { value: this._current.exposure },
      uEnvSaturation: { value: this._current.saturation },
      uEnvBloomStrength: { value: this._current.bloomStrength },
      uEnvWindDir: { value: new THREE.Vector3(...this._current.windDirection) },
      uEnvWindTime: { value: 0 },
    };
  }

  update(nextVars, elapsedSeconds = 0) {
    this._current = nextVars;
    const u = this.sharedUniforms;
    u.uEnvTime.value = nextVars.time;
    u.uEnvDaylight.value = nextVars.daylight;
    u.uEnvTwilight.value = nextVars.twilight;
    u.uEnvNight.value = nextVars.night;
    u.uEnvGoldenHour.value = nextVars.goldenHour;
    u.uEnvSunDir.value.set(...nextVars.sunDir);
    u.uEnvMoonDir.value.set(...nextVars.moonDir);
    u.uEnvSunColor.value.set(nextVars.sunColor);
    u.uEnvSkyZenith.value.set(nextVars.skyZenith);
    u.uEnvSkyHorizon.value.set(nextVars.skyHorizon);
    u.uEnvFogColor.value.set(nextVars.fogColor);
    u.uEnvCloudTint.value.set(nextVars.cloudTint);
    u.uEnvExposure.value = nextVars.exposure;
    u.uEnvSaturation.value = nextVars.saturation ?? 1.0;
    u.uEnvBloomStrength.value = nextVars.bloomStrength ?? 0.35;
    u.uEnvWindDir.value.set(...nextVars.windDirection);
    u.uEnvWindTime.value = elapsedSeconds;
    return this._current;
  }

  get(name) {
    if (!name) return { ...this._current };
    return this._current[name];
  }

  getAll() {
    return this._current;
  }
}

export const globalEnv = new EnvironmentVariablesStore();
