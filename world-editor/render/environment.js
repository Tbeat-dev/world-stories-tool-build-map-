import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { WorldClock } from '../environment/clock.js';
import { computeSunriseSunsetHours } from '../environment/celestial.js';
import { computeEnvironmentVariables, computeRegionBlendedAtmosphere, globalEnv } from '../environment/envVariables.js';
import { BindingEvaluator } from '../environment/bindings.js';
import { CelestialDomes, computeDomeRadius } from './celestialDomes.js';
import { DynamicIBLManager } from './iblManager.js';
import { ShadowRigManager } from './shadowRig.js';
import { getContentBlobFromIDB } from '../storage.js';
import {
  applyTextureSettingsToThreeTexture,
  buildProcessedTextureCanvas,
  resolveThreeTextureParams,
} from './textureApply.js';

const DEG = Math.PI / 180;

export function isPhase7bEnvironment(environment) {
  if (!environment || typeof environment !== 'object') return false;
  return Boolean(
    environment.time ||
      environment.tod ||
      environment.celestial ||
      environment.weather ||
      (environment.sky && environment.sky.style)
  );
}

export function sunDirection(elevation, azimuth) {
  const phi = (90 - elevation) * DEG;
  const theta = azimuth * DEG;
  return new THREE.Vector3().setFromSphericalCoords(1, phi, theta).normalize();
}

export function applyRendererLook(renderer, environment = null) {
  const settings = environment?.renderer || {};
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = ({
    ACES: THREE.ACESFilmicToneMapping,
    Neutral: THREE.NeutralToneMapping,
    Reinhard: THREE.ReinhardToneMapping,
    Off: THREE.NoToneMapping,
  })[settings.toneMapping] ?? THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = THREE.MathUtils.clamp(Number(settings.exposure ?? 1), 0.1, 3);
  const cap = THREE.MathUtils.clamp(Number(settings.pixelRatioCap ?? 2), 1, 2);
  renderer.setPixelRatio(Math.min(globalThis.window?.devicePixelRatio || 1, cap));
}

export class EnvironmentRenderer {
  constructor(scene, renderer, sunLight, hemiLight, worldState = null, textureManager = null) {
    this.scene = scene;
    this.renderer = renderer;
    this.sunLight = sunLight;
    this.hemiLight = hemiLight;
    this.worldState = worldState;
    this.textureManager = textureManager;
    this.sky = new Sky();
    this.sky.name = 'ProceduralSky';
    this.sky.scale.setScalar(450000);
    this.sky.material.fog = false;
    this.sky.material.depthWrite = false;
    this.sky.material.transparent = true;
    this.sky.renderOrder = -99;
    if (this.sky.material.fragmentShader && !this.sky.material.uniforms.uSkyOpacity) {
      this.sky.material.uniforms.uSkyOpacity = { value: 1.0 };
      this.sky.material.fragmentShader =
        'uniform float uSkyOpacity;\n' +
        this.sky.material.fragmentShader.replace(
          /gl_FragColor\s*=\s*vec4\(\s*retColor\s*,\s*1\.0\s*\)\s*;/,
          'gl_FragColor = vec4( retColor, clamp(uSkyOpacity, 0.0, 1.0) );'
        );
    }
    this.scene.add(this.sky);
    this.celestialDomes = new CelestialDomes(this.scene);
    this.cloudMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      uniforms: {
        time: { value: 0 },
        coverage: { value: 0.45 },
        softness: { value: 0.6 },
        cloudColor: { value: new THREE.Color('#ffffff') },
      },
      vertexShader: `varying vec3 vDirection; void main(){ vDirection=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        varying vec3 vDirection;
        uniform float time; uniform float coverage; uniform float softness; uniform vec3 cloudColor;
        float hash21(vec2 p, float z){
          vec3 p3 = fract(vec3(p.xyx) * 0.1031 + vec3(z * 0.0713));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        float cnoise(vec3 P){
          vec2 i = floor(P.xy);
          vec2 f = fract(P.xy);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = hash21(i, P.z);
          float b = hash21(i + vec2(1.0, 0.0), P.z);
          float c = hash21(i + vec2(0.0, 1.0), P.z);
          float d = hash21(i + vec2(1.0, 1.0), P.z);
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }
        void main(){
          vec3 p=normalize(vDirection); vec2 uv=vec2(atan(p.z,p.x), asin(clamp(p.y,-1.0,1.0)));
          float n=0.55*cnoise(vec3(uv*3.0+vec2(time*0.012,0.0),0.0))+0.3*cnoise(vec3(uv*7.0+vec2(time*0.021,0.0),1.0))+0.15*cnoise(vec3(uv*16.0,2.0));
          float alpha=smoothstep(coverage-softness*0.35, coverage+softness*0.35, n);
          if(alpha<0.015) discard; gl_FragColor=vec4(cloudColor,alpha*0.72);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.cloudLayer = new THREE.Mesh(new THREE.SphereGeometry(440000, 48, 32), this.cloudMaterial);
    this.cloudLayer.name = 'ProceduralCloudLayer';
    this.scene.add(this.cloudLayer);
    this.cloudsOn = false;
    this._pmremTarget = null;
    this._pmremGenerator = null;
    this._iblTimer = null;
    this._lastIblUpdate = 0;
    this.enabled = true;
    this._skyLoadKey = null;
    this._skyLoadToken = 0;
    this._panoramaTexture = null;

    // Phase 7B Runtime State (never mutates WorldState)
    this.clock = new WorldClock();
    this.envStore = globalEnv;
    this.bindingEvaluator = new BindingEvaluator();
    this._lastEnvironmentConfig = null;
    this._lastSyncedCommandTime = null;
    this._hasPhase7b = false;
    this._prevIsDay = null;
    this._elapsedSec = 0;
    this._lastBindingResults = [];
    this.lightingLocked = false;
    this._onEnvUpdatedListeners = new Set();
    this._moonTexLoadKey = null;
    this._milkyTexLoadKey = null;
    this._regionAtmosphereWeights = new Map();
    this._appliedLookState = { saturation: 1, bloomStrength: 0.35, interiorFactor: 0, skyIntensityMult: 1, activeRegionId: null };
    this.iblManager = new DynamicIBLManager({ scene: this.scene, renderer: this.renderer });
    this.shadowRig = new ShadowRigManager({ scene: this.scene, renderer: this.renderer, sunLight: this.sunLight });
  }

  getClock() {
    return this.clock;
  }

  getEnvVars() {
    return this.envStore.getAll();
  }

  onEnvUpdated(fn) {
    if (typeof fn !== 'function') return () => {};
    this._onEnvUpdatedListeners.add(fn);
    return () => this._onEnvUpdatedListeners.delete(fn);
  }

  _emitEnvUpdated(vars) {
    for (const fn of this._onEnvUpdatedListeners) {
      try {
        fn(vars);
      } catch (err) {
        console.warn('[EnvironmentRenderer] env listener error:', err);
      }
    }
  }

  /**
   * Preview-only time scrub (never touches WorldState or Undo stack).
   */
  setPreviewTime(hours, { viewport = null, isUnlit = false } = {}) {
    this.clock.setTime(hours);
    if (this._lastEnvironmentConfig && this._hasPhase7b) {
      this._applyPhase7bFrame(this._lastEnvironmentConfig, { viewport, isUnlit, dtSec: 0 });
    }
    return this.clock.getTime();
  }

  sync(environment, isUnlit = false, viewport = null) {
    this._lastEnvironmentConfig = environment || null;
    this._hasPhase7b = isPhase7bEnvironment(environment);

    if (environment) applyRendererLook(this.renderer, environment);
    if (!environment) {
      this.celestialDomes?.setVisible(false);
      this.iblManager?.dispose();
      this.shadowRig?.dispose();
      this._regionAtmosphereWeights.clear();
      this._appliedLookState = { saturation: 1, bloomStrength: 0.35, interiorFactor: 0, skyIntensityMult: 1, activeRegionId: null };
      if (this.renderer?.domElement?.style) this.renderer.domElement.style.filter = '';
      this._setIblEnabled(false);
      this._skyLoadKey = null;
      this._skyLoadToken += 1;
      if (this._panoramaTexture) { this._panoramaTexture.image?.close?.(); this._panoramaTexture.dispose(); this._panoramaTexture = null; }
      this.scene.backgroundRotation?.set(0, 0, 0);
      this.scene.environmentRotation?.set(0, 0, 0);
      this.scene.backgroundIntensity = 1;
      this.cloudLayer.visible = false;
      this.sky.visible = false;
      if (this.sky.material.uniforms.uSkyOpacity) this.sky.material.uniforms.uSkyOpacity.value = 1.0;
      this.scene.background = new THREE.Color(0x0b1936);
      this.scene.fog = new THREE.FogExp2(0x0b1936, 0.019);
      this.sunLight.position.set(16, 28, 18);
      this.sunLight.color.set(0xfff7ed);
      this.sunLight.intensity = isUnlit ? 0 : 1.45;
      this.sunLight.castShadow = !isUnlit;
      return;
    }

    if (this._hasPhase7b) {
      const timeCfg = environment.time || {};
      const nextTime = timeCfg.timeOfDay ?? environment.timeOfDayHours;
      this.clock.configure({
        dayLengthSec: timeCfg.dayLengthSec,
        speed: timeCfg.speed,
        loop: timeCfg.loop,
        dayOfYear: timeCfg.dayOfYear,
        playing: timeCfg.playing !== undefined ? timeCfg.playing : undefined,
      });
      if (
        typeof nextTime === 'number' &&
        Number.isFinite(nextTime) &&
        nextTime !== this._lastSyncedCommandTime
      ) {
        this.clock.setTime(nextTime);
        this._lastSyncedCommandTime = nextTime;
      }
      const solar = computeSunriseSunsetHours({
        mode: timeCfg.mode || 'astronomical',
        dayOfYear: this.clock.dayOfYear,
        latitude: timeCfg.latitude ?? 21,
        artistic: timeCfg.artistic || {},
      });
      this.clock.setSolarThresholds(solar.sunriseHour, solar.sunsetHour);
      this._applyPhase7bFrame(environment, { viewport, isUnlit, dtSec: 0 });
      return;
    }

    this.celestialDomes?.setVisible(false);
    this.shadowRig?.dispose();
    if (this.renderer?.domElement?.style) this.renderer.domElement.style.filter = '';
    if (this.sky.material.uniforms.uSkyOpacity) this.sky.material.uniforms.uSkyOpacity.value = 1.0;
    this.sky.position.set(0, 0, 0);
    this.sky.scale.setScalar(450000);
    const hasSkySettings = Boolean(environment.sky && typeof environment.sky === 'object');
    const sky = environment.sky || {};
    const elevation = Number(sky.sunElevation ?? 28);
    const azimuth = Number(sky.sunAzimuth ?? 140);
    const direction = sunDirection(elevation, azimuth);
    const panoramaMode = ['panorama', 'hdri'].includes(sky.mode) && Boolean(sky.textureHash || sky.textureAssetId || sky.hdriAssetId);
    const proceduralMode = !sky.mode || sky.mode === 'procedural';
    this.sky.visible = hasSkySettings && proceduralMode;
    const uniforms = this.sky.material.uniforms;
    uniforms.turbidity.value = Number(sky.turbidity ?? 4);
    uniforms.rayleigh.value = Number(sky.rayleigh ?? 1.5);
    uniforms.mieCoefficient.value = Number(sky.mieCoefficient ?? 0.005);
    uniforms.mieDirectionalG.value = Number(sky.mieDirectionalG ?? 0.8);
    uniforms.sunPosition.value.copy(direction);
    uniforms.up.value.set(0, 1, 0);
    this.sky.material.uniformsNeedUpdate = true;
    if (!hasSkySettings || sky.mode === 'gradient' || sky.mode === 'cubemap') {
      this.scene.background = new THREE.Color(sky.horizonColor || environment.skyColor || '#87b8de');
    } else if (panoramaMode) {
      // Keep an already loaded panorama background during unrelated world syncs.
      // Object edits call syncFromWorldState(), and replacing it with the fallback
      // color here would make the panorama disappear while _loadPanoramaSky
      // correctly short-circuits for an unchanged texture key.
      if (!this._panoramaTexture) {
        this.scene.background = new THREE.Color(sky.horizonColor || environment.skyColor || '#87b8de');
      }
    } else this.scene.background = null;
    if (panoramaMode) this._loadPanoramaSky(sky.textureHash || this.worldState?.getAsset(sky.textureAssetId)?.hash || this.worldState?.getAsset(sky.hdriAssetId)?.hash || sky.textureAssetId || sky.hdriAssetId, sky, Boolean(environment.ambientSettings?.ibl) && sky.iblFromSky !== false && !isUnlit);
    else {
      this._skyLoadKey = null;
      this._skyLoadToken += 1;
      if (this._panoramaTexture) { this._panoramaTexture.dispose(); this._panoramaTexture = null; }
      this.scene.backgroundRotation?.set(0, 0, 0);
      this.scene.environmentRotation?.set(0, 0, 0);
      this.scene.backgroundIntensity = 1;
    }

    const fog = environment.fog || {};
    const fogColor = fog.color && fog.color !== 'auto' ? fog.color : (sky.horizonColor || environment.skyColor || '#b7d4e8');
    const density = Math.max(0, Number(fog.density ?? 0));
    if (fog.mode === 'none' || density === 0) this.scene.fog = null;
    else if (fog.mode === 'exp2' || fog.mode === undefined || fog.mode === 'height') this.scene.fog = new THREE.FogExp2(fogColor, density);
    else this.scene.fog = null;

    const clouds = environment.clouds || {};
    this.cloudsOn = Boolean(clouds.on);
    this.cloudLayer.visible = this.cloudsOn && this.sky.visible;
    this.cloudMaterial.uniforms.coverage.value = THREE.MathUtils.clamp(Number(clouds.coverage ?? 0.45), 0, 1);
    this.cloudMaterial.uniforms.softness.value = THREE.MathUtils.clamp(Number(clouds.softness ?? 0.6), 0.01, 1);
    this.cloudMaterial.uniforms.cloudColor.value.set(clouds.color || '#ffffff');
    this.cloudMaterial.uniforms.time.value = (globalThis.performance?.now?.() || Date.now()) / 1000 * Number(clouds.speed ?? 0.02);

    const sun = environment.sun || {};
    if (hasSkySettings) {
      this.sunLight.position.copy(direction).multiplyScalar(80);
    } else if (Array.isArray(environment.sunDirection) && environment.sunDirection.length === 3) {
      this.sunLight.position.set(...environment.sunDirection);
    } else {
      this.sunLight.position.copy(direction).multiplyScalar(80);
    }
    this.sunLight.color.set(sun.color && sun.color !== 'auto' ? sun.color : (environment.sunColor || '#fff2d1'));
    this.sunLight.intensity = isUnlit ? 0 : Number(sun.intensity ?? environment.sunIntensity ?? 2.1);
    this.sunLight.castShadow = Boolean(sun.castShadow ?? true) && !isUnlit;
    this.renderer.shadowMap.type = environment.renderer?.shadowType === 'VSM'
      ? THREE.VSMShadowMap
      : THREE.PCFSoftShadowMap;
    const shadow = sun.shadow || {};
    const mapSize = Math.min(4096, Math.max(512, Number(shadow.mapSize ?? 2048)));
    if (this.sunLight.shadow.mapSize.width !== mapSize || this.sunLight.shadow.mapSize.height !== mapSize) {
      this.sunLight.shadow.mapSize.set(mapSize, mapSize);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }
    this.sunLight.shadow.bias = Number(shadow.bias ?? -0.0004);
    this.sunLight.shadow.normalBias = Number(shadow.normalBias ?? 0.05);
    const ambient = environment.ambientSettings || (typeof environment.ambient === 'object' ? environment.ambient : {});
    const hemi = ambient.hemi || {};
    this.hemiLight.color.set(hemi.sky || environment.skyColor || '#9ec8ff');
    this.hemiLight.groundColor.set(hemi.ground || '#6b5a3a');
    this.hemiLight.intensity = isUnlit ? 0.95 : Number(hemi.intensity ?? environment.ambient ?? 0.75);
    this.scene.environmentIntensity = Number(ambient.iblIntensity ?? 0.9);
    this._setIblEnabled(Boolean(ambient.ibl) && !isUnlit);
  }

  _applyPhase7bFrame(environment, { viewport = null, isUnlit = false, dtSec = 0 } = {}) {
    const rawVars = computeEnvironmentVariables({
      environment,
      timeOfDay: this.clock.getTime(),
      dayOfYear: this.clock.dayOfYear,
      prevIsDay: this._prevIsDay,
    });
    this._prevIsDay = rawVars.isDay;

    const camPos = viewport?.camera?.position
      ? [viewport.camera.position.x, viewport.camera.position.y, viewport.camera.position.z]
      : [0, 0, 0];
    const regionBlend = computeRegionBlendedAtmosphere({
      vars: rawVars,
      cameraPosition: camPos,
      regions: this.worldState?.getRegions?.() || [],
      activeWeights: this._regionAtmosphereWeights,
      dtSec,
    });
    const vars = regionBlend.vars;
    this.envStore.update(vars, this._elapsedSec);

    const sky = environment.sky || {};
    const skyStyle = sky.style || (sky.mode === 'panorama' ? 'panorama' : 'stylized');
    const panoramaMode = (skyStyle === 'panorama' || sky.mode === 'panorama') && Boolean(sky.textureHash || sky.textureAssetId || sky.hdriAssetId);
    const usePhysical = !panoramaMode && skyStyle === 'physical';
    const quality = this._resolveQuality(environment, viewport);

    // Physical Sky fades across [-6°, +2°] sun elevation so Stylized Night Dome shows cleanly underneath
    const physicalOpacity = usePhysical ? THREE.MathUtils.smoothstep(vars.sunElevation, -6, 2) : 0;
    this.sky.visible = usePhysical && physicalOpacity > 0.01;
    if (this.sky.material.uniforms.uSkyOpacity) {
      this.sky.material.uniforms.uSkyOpacity.value = physicalOpacity;
    }
    if (this.sky.visible) {
      const uniforms = this.sky.material.uniforms;
      const sunsetBoost = Math.max(vars.twilight, vars.goldenHour);
      uniforms.turbidity.value = Number(sky.turbidity ?? 4.5) + sunsetBoost * 2.5;
      uniforms.rayleigh.value = Number(sky.rayleigh ?? 1.6) + sunsetBoost * 0.8;
      uniforms.mieCoefficient.value = Number(sky.mieCoefficient ?? 0.005);
      uniforms.mieDirectionalG.value = Number(sky.mieDirectionalG ?? 0.82);
      uniforms.sunPosition.value.set(...vars.sunDir);
      uniforms.up.value.set(0, 1, 0);
      this.sky.material.uniformsNeedUpdate = true;
    }
    if (panoramaMode) {
      if (!this._panoramaTexture) {
        this.scene.background = new THREE.Color(vars.skyHorizon);
      }
      this._loadPanoramaSky(
        sky.textureHash || this.worldState?.getAsset?.(sky.textureAssetId)?.hash || this.worldState?.getAsset?.(sky.hdriAssetId)?.hash || sky.textureAssetId || sky.hdriAssetId,
        sky,
        Boolean(environment.ambientSettings?.ibl) && sky.iblFromSky !== false && !isUnlit
      );
    } else {
      this.scene.background = null;
    }

    // Load optional Moon / Milky Way textures from Assets if configured
    this._syncCelestialTextures(environment.celestial || {});

    // Update Stage B/C Celestial Domes (Stylized + Twilight base under Physical + Stars + Moon + Camera Clouds)
    this.cloudLayer.visible = false;
    const domeSkyStyle = usePhysical ? (physicalOpacity < 0.99 ? 'stylized' : 'physical-only') : skyStyle;
    const pixelRatio = this.renderer?.getPixelRatio?.() || 1;
    this.celestialDomes?.update({
      vars,
      environment,
      camera: viewport?.camera || null,
      skyStyle: domeSkyStyle === 'physical-only' ? 'physical' : domeSkyStyle,
      quality,
      elapsedSec: this._elapsedSec,
      pixelRatio,
      isPanorama: panoramaMode,
    });
    if (viewport?.camera) {
      this.syncCamera(viewport.camera);
    }

    const fog = environment.fog || {};
    const fogColor = fog.color && fog.color !== 'auto' ? fog.color : vars.fogColor;
    const density = fog.mode === 'none' ? 0 : vars.fogDensity;
    if (density <= 0 || fog.mode === 'none') {
      this.scene.fog = null;
    } else {
      if (!this.scene.fog || !(this.scene.fog instanceof THREE.FogExp2)) {
        this.scene.fog = new THREE.FogExp2(fogColor, density);
      } else {
        this.scene.fog.color.set(fogColor);
        this.scene.fog.density = density;
      }
    }

    const activeDir = vars.dominantKey === 'moon' ? vars.moonDir : vars.sunDir;
    const activeColor = vars.dominantKey === 'moon' ? vars.moonColor : vars.sunColor;
    const activeIntensity = vars.dominantKey === 'moon' ? vars.moonIntensity : vars.sunIntensity;

    this.sunLight.position.set(activeDir[0] * 100, activeDir[1] * 100, activeDir[2] * 100);
    this.sunLight.color.set(activeColor);
    this.sunLight.intensity = isUnlit ? 0 : activeIntensity;
    this.sunLight.castShadow = !isUnlit && (environment.sun?.castShadow !== false) && vars.dominantShadowAlpha > 0.02 && regionBlend.interiorFactor < 0.85;

    this.shadowRig?.update({
      camera: viewport?.camera || null,
      focusTarget: viewport?.orbitControls?.target || null,
      vars,
      environment,
      quality,
      isSoftwareGl: Boolean(viewport?.isSoftwareGl),
      isUnlit,
    });

    this.iblManager?.update({
      vars,
      environment,
      quality,
      isUnlit,
      force: dtSec === 0,
    });
    if (typeof this.scene.environmentIntensity === 'number') {
      this.scene.environmentIntensity *= regionBlend.skyIntensityMult;
    }

    this.hemiLight.color.set(vars.skyZenith);
    this.hemiLight.groundColor.set(vars.ambientColor);
    this.hemiLight.intensity = isUnlit ? 0.95 : vars.ambient;

    const rendererCfg = environment.renderer || {};
    if (rendererCfg.exposure === undefined || rendererCfg.exposure === null) {
      this.renderer.toneMappingExposure = vars.exposure;
    } else {
      this.renderer.toneMappingExposure = THREE.MathUtils.clamp(vars.exposure * (Number(rendererCfg.exposure) || 1), 0.1, 3);
    }

    // Look Dev post/color-grade modulation (ToD saturation + bloomStrength tracking)
    const sat = THREE.MathUtils.clamp(Number(vars.saturation ?? 1), 0, 2);
    const bloomStrength = THREE.MathUtils.clamp(Number(vars.bloomStrength ?? 0.35), 0, 2);
    this._appliedLookState = {
      saturation: sat,
      bloomStrength,
      interiorFactor: regionBlend.interiorFactor,
      skyIntensityMult: regionBlend.skyIntensityMult,
      activeRegionId: regionBlend.activeRegionId,
    };
    if (this.renderer?.domElement?.style) {
      this.renderer.domElement.style.filter = !isUnlit && Math.abs(sat - 1) > 0.015
        ? `saturate(${sat.toFixed(3)})`
        : '';
    }

    this.cloudsOn = Boolean(environment.clouds?.on);

    if (Array.isArray(environment.bindings) && environment.bindings.length > 0) {
      this._lastBindingResults = this.bindingEvaluator.evaluateAll(environment.bindings, vars, dtSec);
      if (viewport) {
        this.bindingEvaluator.applyToViewport(viewport, this._lastBindingResults, {
          isUnlit,
          elapsedSec: this._elapsedSec,
        });
      }
    }

    this._emitEnvUpdated(vars);
  }

  getAppliedLookState() {
    return { ...this._appliedLookState };
  }

  reapplyBindings(viewport = null) {
    if (!this._hasPhase7b || !this._lastEnvironmentConfig || !viewport) return;
    const bindings = this._lastEnvironmentConfig.bindings;
    if (!Array.isArray(bindings) || bindings.length === 0) return;
    const vars = this.envStore.getAll();
    this._lastBindingResults = this.bindingEvaluator.evaluateAll(bindings, vars, 0);
    this.bindingEvaluator.applyToViewport(viewport, this._lastBindingResults, {
      isUnlit: viewport._shadingMode === 'unlit',
      elapsedSec: this._elapsedSec,
    });
  }

  updateCameraShadowAndIbl(viewport) {
    if (!this._hasPhase7b || !this._lastEnvironmentConfig || !viewport) return;
    const regions = this.worldState?.getRegions?.() || [];
    if (regions.some((r) => r.environmentOverride || r.metadata?.environmentOverride)) {
      this._applyPhase7bFrame(this._lastEnvironmentConfig, {
        viewport,
        isUnlit: viewport._shadingMode === 'unlit',
        dtSec: 0.016,
      });
      return;
    }
    const vars = this.envStore.getAll();
    const quality = this._resolveQuality(this._lastEnvironmentConfig, viewport);
    this.shadowRig?.update({
      camera: viewport.camera,
      focusTarget: viewport.orbitControls?.target || null,
      vars,
      environment: this._lastEnvironmentConfig,
      quality,
      isSoftwareGl: Boolean(viewport.isSoftwareGl),
      isUnlit: viewport._shadingMode === 'unlit',
    });
  }

  _resolveQuality(environment, viewport) {
    const q = String(environment?.quality || 'auto').toLowerCase();
    if (['low', 'medium', 'high', 'ultra'].includes(q)) return q;
    return viewport?.isSoftwareGl ? 'medium' : 'high';
  }

  syncCamera(camera) {
    if (!camera || !this._hasPhase7b) return;
    const r = computeDomeRadius(camera);
    if (this.sky.visible) {
      this.sky.position.copy(camera.position);
      this.sky.scale.setScalar(r * 0.99);
    }
    this.celestialDomes?.syncCamera(camera);
  }

  async _syncCelestialTextures(celestial) {
    const moonAssetId = celestial?.moon?.textureAssetId || null;
    if (moonAssetId !== this._moonTexLoadKey) {
      this._moonTexLoadKey = moonAssetId;
      if (!moonAssetId) {
        this.celestialDomes?.setMoonTexture(null);
      } else {
        const tex = await this._loadTextureAssetForDome(moonAssetId);
        if (this._moonTexLoadKey === moonAssetId) this.celestialDomes?.setMoonTexture(tex);
        else tex?.dispose?.();
      }
    }
    const milkyAssetId = celestial?.stars?.milkyWayAssetId || null;
    if (milkyAssetId !== this._milkyTexLoadKey) {
      this._milkyTexLoadKey = milkyAssetId;
      if (!milkyAssetId) {
        this.celestialDomes?.setMilkyWayTexture(null);
      } else {
        const tex = await this._loadTextureAssetForDome(milkyAssetId);
        if (this._milkyTexLoadKey === milkyAssetId) this.celestialDomes?.setMilkyWayTexture(tex);
        else tex?.dispose?.();
      }
    }
  }

  async _loadTextureAssetForDome(assetId) {
    try {
      const asset = this.worldState?.getAsset?.(assetId);
      const blobKey = asset?.hash || (assetId.includes(':') ? assetId.split(':').at(-1) : assetId);
      const record = await getContentBlobFromIDB(blobKey);
      if (!record?.blob || typeof createImageBitmap !== 'function') return null;
      const bitmap = await createImageBitmap(record.blob);
      let canvas;
      try {
        const processed = buildProcessedTextureCanvas({
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          settings: asset?.importSettings || { flipY: true },
          usage: asset?.usage || 'Albedo',
        });
        canvas = processed.canvas;
      } finally {
        bitmap.close?.();
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      return tex;
    } catch {
      return null;
    }
  }

  tick(dtSeconds, { viewport = null, isUnlit = false } = {}) {
    if (!this._hasPhase7b || !this._lastEnvironmentConfig) return false;
    const dt = Math.min(0.1, Math.max(0, Number(dtSeconds) || 0));
    this._elapsedSec += dt;
    if (!this.clock.playing || this.lightingLocked) return false;
    const beforeTime = this.clock.getTime();
    this.clock.advance(dt);
    const afterTime = this.clock.getTime();
    if (Math.abs(afterTime - beforeTime) < 1e-9 && !this._lastEnvironmentConfig.clouds?.on) {
      return false;
    }
    this._applyPhase7bFrame(this._lastEnvironmentConfig, { viewport, isUnlit, dtSec: dt });
    return true;
  }

  async _loadPanoramaSky(assetId, sky, iblEnabled) {
    const rotation = Number(sky.rotation || 0);
    const asset = sky.textureAssetId ? this.worldState?.getAsset?.(sky.textureAssetId) : null;
    const gpuCap = this.renderer?.capabilities?.getMaxAnisotropy?.() ?? 16;
    const texParams = asset ? resolveThreeTextureParams(asset, gpuCap) : null;
    const sigSuffix = texParams ? `:${texParams.signature}:${sky.tint || '#ffffff'}` : '';
    const key = `${assetId}:${rotation}:${sky.exposure ?? 1}:${iblEnabled}${sigSuffix}`;
    if (this._skyLoadKey === key) return;
    this._skyLoadKey = key;
    const token = ++this._skyLoadToken;
    try {
      const record = await getContentBlobFromIDB(assetId && String(assetId).includes(':') ? assetId.split(':').at(-1) : assetId);
      if (!record?.blob) throw new Error('Không tìm thấy dữ liệu panorama trong thư viện cục bộ.');
      if (typeof createImageBitmap !== 'function') throw new Error('Trình duyệt không hỗ trợ giải mã ảnh panorama.');
      const bitmap = await createImageBitmap(record.blob);
      let canvas;
      try {
        const processed = buildProcessedTextureCanvas({
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          settings: asset?.importSettings || { usage: 'Panorama (bầu trời)', flipY: true },
          usage: asset?.usage || 'Panorama (bầu trời)',
          tintHex: sky.tint || '#ffffff',
        });
        canvas = processed.canvas;
      } finally {
        bitmap.close?.();
      }
      const texture = new THREE.CanvasTexture(canvas);
      texture.mapping = THREE.EquirectangularReflectionMapping;
      applyTextureSettingsToThreeTexture(texture, asset || { usage: 'Panorama (bầu trời)', importSettings: { usage: 'Panorama (bầu trời)', flipY: true } }, {
        renderer: this.renderer,
        maxAnisotropy: gpuCap,
      });
      if (token !== this._skyLoadToken) { texture.dispose(); return; }
      const previousTexture = this._panoramaTexture;
      this._panoramaTexture = texture;
      this.scene.background = texture;
      this.scene.backgroundRotation?.set(0, Math.PI + rotation * DEG, 0);
      this.scene.environmentRotation?.set(0, Math.PI + rotation * DEG, 0);
      if (iblEnabled) {
        this._pmremGenerator ||= new THREE.PMREMGenerator(this.renderer);
        this._pmremGenerator.compileEquirectangularShader();
        const target = this._pmremGenerator.fromEquirectangular(texture);
        const oldTarget = this._pmremTarget;
        this._pmremTarget = target;
        this.scene.environment = target.texture;
        if (oldTarget) oldTarget.dispose();
      } else {
        this.scene.environment = null;
        this._pmremTarget?.dispose();
        this._pmremTarget = null;
      }
      if (previousTexture) { previousTexture.image?.close?.(); previousTexture.dispose(); }
      this.scene.backgroundIntensity = THREE.MathUtils.clamp(Number(sky.exposure ?? 1), 0, 5);
    } catch (error) {
      if (token !== this._skyLoadToken) return;
      this._skyLoadKey = null;
      console.warn('[Environment] Panorama sky could not be loaded; showing gradient fallback:', error);
    }
  }

  _setIblEnabled(enabled) {
    if (!enabled) {
      clearTimeout(this._iblTimer);
      this._iblTimer = null;
      this.scene.environment = null;
      this.scene.environmentIntensity = 1;
      this._pmremTarget?.dispose();
      this._pmremTarget = null;
      this._pmremGenerator?.dispose();
      this._pmremGenerator = null;
      return;
    }
    if (this._iblTimer) return;
    const wait = Math.max(0, 250 - (Date.now() - this._lastIblUpdate));
    this._iblTimer = setTimeout(() => {
      this._iblTimer = null;
      if (!this.scene || !this.sky.visible) return;
      try {
        this._pmremGenerator ||= new THREE.PMREMGenerator(this.renderer);
        const iblScene = new THREE.Scene();
        iblScene.add(this.sky.clone());
        const target = this._pmremGenerator.fromScene(iblScene);
        iblScene.clear();
        const previous = this._pmremTarget;
        this._pmremTarget = target;
        this.scene.environment = target.texture;
        this._lastIblUpdate = Date.now();
        if (previous) previous.dispose();
      } catch (error) {
        console.warn('[Environment] Could not build sky IBL:', error);
      }
    }, wait);
  }

  dispose() {
    this.iblManager?.dispose();
    this.shadowRig?.dispose();
    this.celestialDomes?.dispose();
    this.scene.remove(this.sky);
    this.scene.remove(this.cloudLayer);
    this.cloudLayer.geometry.dispose();
    this.cloudMaterial.dispose();
    this._setIblEnabled(false);
    this.sky.geometry.dispose();
    this.sky.material.dispose();
  }
}
