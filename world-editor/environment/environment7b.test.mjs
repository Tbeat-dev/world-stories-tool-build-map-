import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { WorldClock, wrapTime24 } from './clock.js';
import { computeMoonPosition, computeSunPosition, computeSunriseSunsetHours, kelvinToHex } from './celestial.js';
import {
  TOD_CURVE_PROFILES,
  ensurePeriodicKeys,
  evaluateColorCurve,
  evaluateScalarCurve,
  evaluateTodCurves,
} from './curves.js';
import {
  EnvironmentVariablesStore,
  computeEnvironmentVariables,
  computeRegionBlendedAtmosphere,
  createDefaultPhase7bEnvironment,
} from './envVariables.js';
import { BindingEvaluator } from './bindings.js';
import { EnvironmentRenderer } from '../render/environment.js';
import { validateWorld } from '../validation.js';
import { WorldState } from '../state.js';
import { AddAssetCommand, CommandManager, RemoveAssetCommand, SetEnvironmentCommand } from '../commands.js';
import { buildMergedWorldPayload } from '../packageArchive.js';
import { buildMockPlan } from '../ai/llmClient.js';
import {
  getQualityTierSpec,
  restoreBaselineShadowShaderChunks,
  snapOrthoLightToTexelGrid,
} from '../render/shadowRig.js';
import { DynamicIBLManager } from '../render/iblManager.js';

test('LTD-1: Astronomical, Artistic, Manual & Polar Sun/Moon calculations', () => {
  // Equinox midday at equator (day 80 = ~March 21, lat=0, t=12) -> elevation near 90°
  const noonEq = computeSunPosition({ mode: 'astronomical', timeOfDay: 12, dayOfYear: 80, latitude: 0 });
  assert.ok(noonEq.elevation > 85, `Expected near-zenith sun at equator equinox, got ${noonEq.elevation}`);
  assert.ok(Math.hypot(...noonEq.dir) - 1 < 1e-6);

  // Morning (08:00) -> East (+X), Afternoon (16:00) -> West (-X)
  const morning = computeSunPosition({ mode: 'astronomical', timeOfDay: 8, dayOfYear: 172, latitude: 21 });
  const evening = computeSunPosition({ mode: 'astronomical', timeOfDay: 16, dayOfYear: 172, latitude: 21 });
  assert.ok(morning.dir[0] > 0.3, `Morning sun should be East (+X), got ${morning.dir[0]}`);
  assert.ok(evening.dir[0] < -0.3, `Afternoon sun should be West (-X), got ${evening.dir[0]}`);

  // Polar summer (lat 80, day 172) -> polarDay = true, sunrise/sunset null
  const arcticSummer = computeSunriseSunsetHours({ mode: 'astronomical', dayOfYear: 172, latitude: 80 });
  assert.equal(arcticSummer.polarDay, true);
  assert.equal(arcticSummer.polarNight, false);
  assert.equal(arcticSummer.sunriseHour, null);

  // Artistic mode locks exact sunrise/sunset and sweep
  const artSunrise = computeSunPosition({
    mode: 'artistic',
    timeOfDay: 6,
    artistic: { sunriseHour: 6, sunsetHour: 18, maxElevation: 60 },
  });
  assert.ok(Math.abs(artSunrise.elevation) < 1e-4);
  const artNoon = computeSunPosition({
    mode: 'artistic',
    timeOfDay: 12,
    artistic: { sunriseHour: 6, sunsetHour: 18, maxElevation: 60 },
  });
  assert.ok(Math.abs(artNoon.elevation - 60) < 1e-4);

  // Manual mode honors direct elevation & azimuth + northOffset
  const manual = computeSunPosition({
    mode: 'manual',
    northOffset: 10,
    manual: { elevation: 35, azimuth: 90 },
  });
  assert.equal(manual.elevation, 35);
  assert.equal(manual.azimuth, 100);

  // Moon phases: New (0) -> illum 0, Quarter (0.25) -> 0.5, Full (0.5) -> 1
  const newMoon = computeMoonPosition({ celestialMoon: { phaseMode: 'manual', phase: 0 } });
  const qMoon = computeMoonPosition({ celestialMoon: { phaseMode: 'manual', phase: 0.25 } });
  const fullMoon = computeMoonPosition({ celestialMoon: { phaseMode: 'manual', phase: 0.5 } });
  assert.ok(newMoon.illumination < 1e-4);
  assert.ok(Math.abs(qMoon.illumination - 0.5) < 1e-4);
  assert.ok(fullMoon.illumination > 0.999);
});

test('LTD-2: ToD periodic curves wrap seamlessly t=0 === t=24 in linear RGB', () => {
  const periodic = ensurePeriodicKeys([{ t: 6, v: 1 }, { t: 18, v: 0.2 }]);
  assert.equal(periodic[0].t, 0);
  assert.equal(periodic[periodic.length - 1].t, 24);
  assert.equal(periodic[0].v, periodic[periodic.length - 1].v);

  for (const profileKey of Object.keys(TOD_CURVE_PROFILES)) {
    const atZero = evaluateTodCurves({ tod: { profile: profileKey } }, 0);
    const atAlmost24 = evaluateTodCurves({ tod: { profile: profileKey } }, 23.9999);
    assert.ok(Math.abs(atZero.sunIntensity - atAlmost24.sunIntensity) < 0.01);
    assert.ok(Math.abs(atZero.exposure - atAlmost24.exposure) < 0.01);
    assert.ok(Math.abs(atZero.fogDensity - atAlmost24.fogDensity) < 0.0005);
  }

  // Linear RGB color midpoint between black (#000000) and white (#ffffff) should be ~#bcbcbc in sRGB, not #808080
  const mid = evaluateColorCurve(
    [{ t: 0, v: '#000000' }, { t: 12, v: '#ffffff' }, { t: 24, v: '#000000' }],
    6,
    'linear'
  );
  assert.ok(mid.linear[0] > 0.45 && mid.linear[0] < 0.55);
  const scalarMid = evaluateScalarCurve([{ t: 0, v: 0 }, { t: 12, v: 10 }, { t: 24, v: 0 }], 6, 'linear');
  assert.ok(Math.abs(scalarMid - 5) < 1e-6);
});

test('LTD-3 & LTD-12: WorldClock precision, non-spam events, Env Store & no WorldState dirty', () => {
  const clock = new WorldClock({
    timeOfDay: 5.5,
    dayLengthSec: 24,
    playing: true,
    speed: 1,
    sunriseHour: 6,
    sunsetHour: 18,
  });
  let sunriseHits = 0;
  let sunsetHits = 0;
  let noonHits = 0;
  let midnightHits = 0;
  clock.onSunrise(() => { sunriseHits += 1; });
  clock.onSunset(() => { sunsetHits += 1; });
  clock.onNoon(() => { noonHits += 1; });
  clock.onMidnight(() => { midnightHits += 1; });

  // Advance 24 seconds = 24 hours in 0.1s steps
  for (let i = 0; i < 240; i += 1) {
    clock.advance(0.1);
  }
  assert.equal(sunriseHits, 1);
  assert.equal(sunsetHits, 1);
  assert.equal(noonHits, 1);
  assert.equal(midnightHits, 1);
  assert.ok(Math.abs(wrapTime24(clock.getTime() - 5.5)) < 0.05 || Math.abs(clock.getTime() - 5.5) > 23.9);

  // Verify EnvironmentRenderer preview playback/scrub never dirties WorldState or CommandManager
  const ws = new WorldState();
  const cm = new CommandManager(ws);
  const envCfg = createDefaultPhase7bEnvironment({ time: { timeOfDay: 10, playing: true, dayLengthSec: 120 } });
  cm.execute(new SetEnvironmentCommand({ environment: envCfg }));
  const beforeJson = JSON.stringify(ws.serializeWorld());

  const scene = new THREE.Scene();
  const renderer = { setPixelRatio() {}, shadowMap: {}, toneMappingExposure: 1 };
  const sun = new THREE.DirectionalLight();
  const hemi = new THREE.HemisphereLight();
  const envRenderer = new EnvironmentRenderer(scene, renderer, sun, hemi, ws);
  envRenderer.sync(ws.getEnvironment());
  envRenderer.tick(2.0);
  envRenderer.setPreviewTime(22.5);

  const afterVars = envRenderer.getEnvVars();
  assert.ok(afterVars.night > 0.8, `Expected night > 0.8 at 22:30, got ${afterVars.night}`);
  assert.equal(JSON.stringify(ws.serializeWorld()), beforeJson, 'WorldState must never be mutated by preview playback/scrub');
  assert.equal(cm.canRedo(), false);
  envRenderer.dispose();
});

test('LTD-11: BindingEvaluator threshold hysteresis & curve modes', () => {
  const evaluator = new BindingEvaluator();
  const binding = {
    bindingId: 'lamp_night',
    targetType: 'light',
    targetId: 'light_0001',
    source: 'night',
    mode: 'threshold',
    threshold: 0.5,
    hysteresis: 0.1,
    minVal: 0,
    maxVal: 4,
  };

  // Start below threshold (0.4) -> OFF
  let res = evaluator.evaluateSingle(binding, { night: 0.4 }, 0);
  assert.equal(res.active, false);
  assert.equal(res.numericValue, 0);

  // Rise to 0.55 (between 0.5 and 0.6) -> stays OFF because hi = 0.6
  res = evaluator.evaluateSingle(binding, { night: 0.55 }, 0);
  assert.equal(res.active, false);

  // Cross 0.6 -> turns ON
  res = evaluator.evaluateSingle(binding, { night: 0.65 }, 0);
  assert.equal(res.active, true);
  assert.equal(res.numericValue, 4);

  // Drop back to 0.48 (above lo = 0.4) -> stays ON (hysteresis prevents flicker!)
  res = evaluator.evaluateSingle(binding, { night: 0.48 }, 0);
  assert.equal(res.active, true);

  // Drop below 0.4 -> turns OFF
  res = evaluator.evaluateSingle(binding, { night: 0.35 }, 0);
  assert.equal(res.active, false);

  // Curve binding mode over 24h
  const curveBinding = {
    bindingId: 'window_glow',
    targetType: 'material',
    targetId: 'mat_0001',
    source: 'time',
    mode: 'curve',
    minVal: 0,
    maxVal: 2,
    curve: [{ t: 0, v: 1 }, { t: 12, v: 0 }, { t: 24, v: 1 }],
  };
  const curveMidnight = evaluator.evaluateSingle(curveBinding, { time: 0 }, 0);
  const curveNoon = evaluator.evaluateSingle(curveBinding, { time: 12 }, 0);
  assert.ok(curveMidnight.numericValue > 1.9);
  assert.ok(curveNoon.numericValue < 0.1);
});

test('LTD-13: Phase 7B schema validation + legacy static scene backward compatibility', () => {
  const ws = new WorldState();
  const base = ws.serializeWorld();
  assert.equal(validateWorld(base).valid, true);

  // Valid Phase 7B environment
  const validEnv = createDefaultPhase7bEnvironment({ time: { timeOfDay: 18.5, latitude: 35, dayLengthSec: 300 } });
  const withValidEnv = { ...base, environment: validEnv };
  const okRes = validateWorld(withValidEnv);
  assert.equal(okRes.valid, true, `Unexpected validation errors: ${okRes.errors.join('; ')}`);

  // Invalid timeOfDay = 24, dayLengthSec = 0, bad latitude, non-periodic curve, dangling binding targetId
  const brokenEnv = createDefaultPhase7bEnvironment();
  brokenEnv.time.timeOfDay = 24;
  brokenEnv.time.dayLengthSec = 0;
  brokenEnv.time.latitude = 120;
  brokenEnv.tod.curves = {
    sunIntensity: [{ t: 0, v: 1 }, { t: 24, v: 2 }],
  };
  brokenEnv.bindings = [
    { bindingId: 'b1', targetType: 'light', targetId: 'light_missing', source: 'night' },
  ];
  const badRes = validateWorld({ ...base, environment: brokenEnv });
  assert.equal(badRes.valid, false);
  assert.ok(badRes.errors.some((e) => e.includes('time.timeOfDay')));
  assert.ok(badRes.errors.some((e) => e.includes('time.dayLengthSec')));
  assert.ok(badRes.errors.some((e) => e.includes('time.latitude')));
  assert.ok(badRes.errors.some((e) => e.includes('tuần hoàn')));
  assert.ok(badRes.errors.some((e) => e.includes('light_missing')));

  // Legacy static scene (no environment.time) continues passing cleanly
  const legacyEnvWorld = {
    ...base,
    environment: {
      timeOfDay: 'dusk',
      sunIntensity: 1.5,
      fog: { color: '#9e6878', density: 0.005 },
    },
  };
  assert.equal(validateWorld(legacyEnvWorld).valid, true);
});

test('LTD-4..8 & LTD-15: CelestialDomes camera following, Moon phase, Star rotation & smooth Sun/Moon handoff', () => {
  const scene = new THREE.Scene();
  const renderer = { setPixelRatio() {}, shadowMap: {}, toneMappingExposure: 1, getPixelRatio: () => 1 };
  const sun = new THREE.DirectionalLight();
  const hemi = new THREE.HemisphereLight();
  const envRenderer = new EnvironmentRenderer(scene, renderer, sun, hemi);
  const cam = new THREE.PerspectiveCamera(55, 1.5, 0.5, 20000);
  cam.position.set(12000, 120, -8500);

  const envCfg = createDefaultPhase7bEnvironment({
    quality: 'low',
    sky: { style: 'stylized' },
    clouds: { on: true, coverage: 0.5 },
    time: { timeOfDay: 22.5, latitude: 35, playing: false },
    celestial: { moon: { phaseMode: 'manual', phase: 0.25 } },
  });

  const mockViewport = { camera: cam, isSoftwareGl: false };
  envRenderer.sync(envCfg, false, mockViewport);

  const domes = envRenderer.celestialDomes;
  assert.equal(domes.group.visible, true);
  assert.ok(domes.group.position.distanceTo(cam.position) < 1e-4, 'Domes must follow camera.position in 12km world');
  assert.ok(domes.stylizedSkyMesh.scale.x < cam.far, `Dome radius ${domes.stylizedSkyMesh.scale.x} must stay < camera.far (${cam.far})`);
  assert.equal(domes.cloudMat.uniforms.uOctaves.value, 2.0, 'Low quality must use 2-octave clouds');
  assert.equal(domes.starsMat.uniforms.uTwinkle.value, 0, 'Low quality must disable star twinkle');
  assert.equal(domes.starsPoints.visible, true, 'Stars must be visible at 22:30');

  // Sweep across twilight (17:00..21:00) and verify no NaN and smooth intensity crossfade
  let minIntensity = Infinity;
  let lastKey = null;
  let switchIntensity = null;
  for (let m = 17 * 60; m <= 21 * 60; m += 10) {
    envRenderer.setPreviewTime(m / 60, { viewport: mockViewport });
    const vars = envRenderer.getEnvVars();
    assert.ok(Number.isFinite(vars.sunIntensity) && Number.isFinite(vars.moonIntensity));
    assert.ok(Number.isFinite(vars.exposure) && vars.exposure > 0);
    minIntensity = Math.min(minIntensity, sun.intensity);
    if (lastKey && vars.dominantKey !== lastKey) {
      switchIntensity = sun.intensity;
    }
    lastKey = vars.dominantKey;
  }
  assert.ok(minIntensity <= 0.15, `KeyLight should fade near zero during twilight handoff (got min=${minIntensity})`);
  if (switchIntensity !== null) {
    assert.ok(switchIntensity <= 0.15, `Dominant light handoff occurred cleanly at low intensity (${switchIntensity})`);
  }

  envRenderer.dispose();
});

test('LTD-9, LTD-10 & LTD-16: Texel-snapped shadow, Quality Tiers, ShaderChunk safety & IBL throttling', () => {
  // 1. Quality tiers
  const low = getQualityTierSpec('low');
  const med = getQualityTierSpec('medium');
  const high = getQualityTierSpec('high');
  const ultra = getQualityTierSpec('ultra');
  assert.equal(low.mapSize, 512);
  assert.equal(low.csm, false);
  assert.equal(med.mapSize, 1024);
  assert.equal(med.csm, false);
  assert.equal(high.csm, true);
  assert.equal(high.cascades, 3);
  assert.equal(ultra.csm, true);
  assert.equal(ultra.cascades, 4);

  // 2. Texel-snapped ortho light target moves in discrete texel increments (no sub-texel crawl)
  const dirLight = new THREE.DirectionalLight();
  dirLight.position.set(40, 80, 30);
  const halfExtent = 55;
  const mapSize = 1024;
  const texelWorld = (halfExtent * 2) / mapSize;

  snapOrthoLightToTexelGrid(dirLight, new THREE.Vector3(0, 0, 0), halfExtent, mapSize);
  const t1 = dirLight.target.position.clone();
  snapOrthoLightToTexelGrid(dirLight, new THREE.Vector3(0.001, 0, 0.001), halfExtent, mapSize);
  const t2 = dirLight.target.position.clone();
  assert.ok(t1.distanceTo(t2) < texelWorld * 1.05, 'Sub-texel shift snaps cleanly onto the same/adjacent texel grid');

  // 3. Baseline ShaderChunk restore works cleanly
  const origBegin = THREE.ShaderChunk.lights_fragment_begin;
  THREE.ShaderChunk.lights_fragment_begin = '/* mutated */';
  restoreBaselineShadowShaderChunks();
  assert.equal(THREE.ShaderChunk.lights_fragment_begin, origBegin);

  // 4. Dynamic IBL respects disable & cleanup without throwing in headless mock
  const scene = new THREE.Scene();
  const ibl = new DynamicIBLManager({ scene, renderer: null });
  const didRun = ibl.update({
    vars: computeEnvironmentVariables({ timeOfDay: 12 }),
    environment: { ambientSettings: { ibl: false } },
    quality: 'low',
  });
  assert.equal(didRun, false);
  ibl.dispose();
});

test('Stage F: Kelvin helper, Region interior/fog blending, Celestial asset protection, Archive merge & AI Phase 7B mock', () => {
  // 1. Kelvin color temperature conversion
  const warmHex = kelvinToHex(2200);
  const coolHex = kelvinToHex(6500);
  assert.match(warmHex, /^#[0-9a-f]{6}$/);
  assert.match(coolHex, /^#[0-9a-f]{6}$/);
  const warmR = parseInt(warmHex.slice(1, 3), 16);
  const warmB = parseInt(warmHex.slice(5, 7), 16);
  const coolB = parseInt(coolHex.slice(5, 7), 16);
  assert.ok(warmR > warmB, `2200K should be warm (R=${warmR} > B=${warmB})`);
  assert.ok(coolB > warmB, `6500K should have higher blue than 2200K (${coolB} > ${warmB})`);

  // 2. Region atmosphere blending (interior dimming + fog override + smooth exit)
  const baseVars = computeEnvironmentVariables({ timeOfDay: 12 });
  const caveRegion = {
    regionId: 'reg_cave',
    name: 'Cave',
    priority: 10,
    blend: 0.5,
    shape: { type: 'rectangle', min: [-20, -20], max: [20, 20] },
    environmentOverride: {
      interior: true,
      sunMult: 0,
      ambientMult: 0.35,
      skyIntensityMult: 0.1,
      fogColor: '#1a2230',
      fogDensity: 0.02,
    },
  };
  const activeWeights = new Map();
  const inside = computeRegionBlendedAtmosphere({
    vars: baseVars,
    cameraPosition: [0, 2, 0],
    regions: [caveRegion],
    activeWeights,
    dtSec: 0,
  });
  assert.ok(inside.interiorFactor > 0.99, `Inside cave should reach interiorFactor=1, got ${inside.interiorFactor}`);
  assert.ok(inside.vars.sunIntensity < 0.01, `Inside cave sunIntensity should approach 0, got ${inside.vars.sunIntensity}`);
  assert.ok(inside.vars.fogDensity > 0.015, `Inside cave fogDensity should rise to override, got ${inside.vars.fogDensity}`);

  const outside = computeRegionBlendedAtmosphere({
    vars: baseVars,
    cameraPosition: [100, 2, 100],
    regions: [caveRegion],
    activeWeights,
    dtSec: 0,
  });
  assert.ok(outside.interiorFactor < 0.01, `Outside cave should return to 0, got ${outside.interiorFactor}`);
  assert.ok(Math.abs(outside.vars.sunIntensity - baseVars.sunIntensity) < 1e-4);

  // 3. Asset usage counting & RemoveAssetCommand cleanup/undo for moon + milkyWay textures
  const ws = new WorldState();
  const cm = new CommandManager(ws);
  const moonTex = cm.execute(
    new AddAssetCommand({
      assetId: 'tex_moon_custom',
      name: 'MoonTex',
      path: '/assets/textures/moon.png',
      assetFields: { type: 'texture' },
    })
  );
  const milkyTex = cm.execute(
    new AddAssetCommand({
      assetId: 'tex_milky_custom',
      name: 'MilkyTex',
      path: '/assets/textures/milky.png',
      assetFields: { type: 'texture' },
    })
  );
  const envWithTex = createDefaultPhase7bEnvironment();
  envWithTex.celestial.moon.textureAssetId = moonTex.assetId;
  envWithTex.celestial.stars.milkyWayAssetId = milkyTex.assetId;
  cm.execute(new SetEnvironmentCommand({ environment: envWithTex }));

  assert.equal(ws.getAssetUsageCount(moonTex.assetId), 1);
  assert.equal(ws.getAssetUsageCount(milkyTex.assetId), 1);

  assert.throws(() => {
    cm.execute(new RemoveAssetCommand({ assetId: moonTex.assetId, removeInstances: false }));
  }, /đang được dùng|đang được sử dụng|Cannot delete|Sky/i);

  cm.execute(new RemoveAssetCommand({ assetId: moonTex.assetId, removeInstances: true }));
  assert.equal(ws.getEnvironment().celestial.moon.textureAssetId, null);
  cm.undo();
  assert.equal(ws.getEnvironment().celestial.moon.textureAssetId, moonTex.assetId);

  // 4. Package merge remaps colliding texture/light IDs in environment.celestial & environment.bindings
  const baseWorld = ws.serializeWorld();
  baseWorld.lights = [
    { lightId: 'light_0001', zoneId: baseWorld.zones?.[0]?.zoneId || 'zone_0001', kind: 'point', name: 'BaseLight', color: '#ffffff', intensity: 1, position: [0, 2, 0] },
  ];
  const incWorld = structuredClone(baseWorld);
  incWorld.lights = [
    { lightId: 'light_0001', zoneId: incWorld.zones?.[0]?.zoneId || 'zone_0001', kind: 'point', name: 'Lantern', color: '#ffbb66', intensity: 2, position: [0, 2, 0] },
  ];
  // Clear baseWorld.environment so incoming environment gets merged cleanly into baseWorld
  baseWorld.environment = null;
  incWorld.environment.bindings = [
    { bindingId: 'b_lantern', targetType: 'light', targetId: 'light_0001', source: 'night', mode: 'threshold' },
  ];
  const merged = buildMergedWorldPayload(baseWorld, incWorld);
  const remappedMoonTex = merged.idMaps.assets[moonTex.assetId];
  const remappedMilkyTex = merged.idMaps.assets[milkyTex.assetId];
  const mergedLantern = merged.mergedWorldData.lights.find((l) => l.name === 'Lantern');
  assert.ok(remappedMoonTex && remappedMoonTex !== moonTex.assetId);
  assert.ok(mergedLantern && mergedLantern.lightId !== 'light_0001');
  assert.equal(merged.mergedWorldData.environment.celestial.moon.textureAssetId, remappedMoonTex);
  assert.equal(merged.mergedWorldData.environment.celestial.stars.milkyWayAssetId, remappedMilkyTex);
  assert.equal(merged.mergedWorldData.environment.bindings[0].targetId, mergedLantern.lightId);

  // 5. AI Smart Generate mock Phase 7B Day/Night vs simple legacy prompt compatibility
  const mockNightPlan = buildMockPlan({
    prompt: 'starry night camp with moonlit twilight and animated day night cycle',
    targetZone: { zoneId: 'zone_0001', name: 'Zone_001', bounds: { min: [-50, 0, -50], max: [50, 30, 50] } },
    assetCatalog: ws.getAssets(),
    smartGenerate: { enabled: true, groups: { environment: true, terrain_ground: false, nature_foliage: false, structures: false, water: false } },
  });
  const envOp = mockNightPlan.ops.find((o) => o.op === 'generate' && o.generator === 'environment');
  assert.ok(envOp, 'Expected mock plan to include environment generator op');
  assert.ok(envOp.params.time, 'Expected Day/Night prompt to populate params.time');
  assert.equal(envOp.params.sky?.style, 'stylized');
  assert.ok(Math.abs(envOp.params.time.timeOfDay - 22.0) < 1e-4);

  const mockLegacyPlan = buildMockPlan({
    prompt: 'sunny medieval courtyard at dusk',
    targetZone: { zoneId: 'zone_0001', name: 'Zone_001', bounds: { min: [-50, 0, -50], max: [50, 30, 50] } },
    assetCatalog: ws.getAssets(),
    smartGenerate: { enabled: true, groups: { environment: true, terrain_ground: false, nature_foliage: false, structures: false, water: false } },
  });
  const legacyEnvOp = mockLegacyPlan.ops.find((o) => o.op === 'generate' && o.generator === 'environment');
  assert.ok(legacyEnvOp);
  assert.equal(legacyEnvOp.params.timeOfDay, 'dusk');
  assert.equal(legacyEnvOp.params.time, undefined);
});



