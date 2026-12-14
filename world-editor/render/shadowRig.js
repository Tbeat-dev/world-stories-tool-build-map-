/**
 * Phase 7B Stage E — Texel-Snapped Single Shadow + High/Ultra CSM + Quality Tier Rig.
 * - Low/Medium (or Software WebGL): Single DirectionalLight with texel-snapped orthographic frustum
 *   centered on the focus target (zero shadow-edge shimmer on camera movement) + horizon fade (< 2 deg).
 * - High/Ultra: Three.js CSM (3 cascades on High, 4 on Ultra) using safe composed onBeforeCompile
 *   hooking (preserves terrainBlend & foliageWind hooks) + exact ShaderChunk backup/restore on fallback.
 */

import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';

const BASELINE_SHADER_CHUNKS = {
  lights_fragment_begin: THREE.ShaderChunk.lights_fragment_begin,
  lights_pars_begin: THREE.ShaderChunk.lights_pars_begin,
};

export function restoreBaselineShadowShaderChunks() {
  if (BASELINE_SHADER_CHUNKS.lights_fragment_begin) {
    THREE.ShaderChunk.lights_fragment_begin = BASELINE_SHADER_CHUNKS.lights_fragment_begin;
  }
  if (BASELINE_SHADER_CHUNKS.lights_pars_begin) {
    THREE.ShaderChunk.lights_pars_begin = BASELINE_SHADER_CHUNKS.lights_pars_begin;
  }
}

export function getQualityTierSpec(quality = 'high') {
  const q = String(quality || 'high').toLowerCase();
  switch (q) {
    case 'low':
      return { tier: 'low', mapSize: 512, shadowRadius: 35, csm: false, cascades: 1, iblIntervalMs: 1000 };
    case 'medium':
      return { tier: 'medium', mapSize: 1024, shadowRadius: 55, csm: false, cascades: 1, iblIntervalMs: 500 };
    case 'ultra':
      return { tier: 'ultra', mapSize: 2048, shadowRadius: 160, csm: true, cascades: 4, iblIntervalMs: 500 };
    case 'high':
    default:
      return { tier: 'high', mapSize: 2048, shadowRadius: 110, csm: true, cascades: 3, iblIntervalMs: 500 };
  }
}

export function snapOrthoLightToTexelGrid(light, targetVec3, halfExtent, mapSize) {
  if (!light?.shadow?.camera || !targetVec3) return;
  const cam = light.shadow.camera;
  cam.left = -halfExtent;
  cam.right = halfExtent;
  cam.top = halfExtent;
  cam.bottom = -halfExtent;
  cam.near = 0.5;
  cam.far = Math.max(220, halfExtent * 5);

  const texelWorld = (halfExtent * 2) / Math.max(1, mapSize);
  const dir = light.position.clone().sub(light.target.position);
  if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
  else dir.normalize();

  // Temporarily place light looking at targetVec3 so shadow camera matrix builds light space
  light.target.position.copy(targetVec3);
  light.position.copy(targetVec3).addScaledVector(dir, halfExtent * 2.2);
  light.updateMatrixWorld(true);
  light.target.updateMatrixWorld(true);
  cam.updateMatrixWorld(true);

  const lightSpaceTarget = targetVec3.clone().applyMatrix4(cam.matrixWorldInverse);
  lightSpaceTarget.x = Math.round(lightSpaceTarget.x / texelWorld) * texelWorld;
  lightSpaceTarget.y = Math.round(lightSpaceTarget.y / texelWorld) * texelWorld;

  const snappedWorld = lightSpaceTarget.applyMatrix4(cam.matrixWorld);
  const delta = snappedWorld.sub(targetVec3);
  light.target.position.add(delta);
  light.position.add(delta);
  light.target.updateMatrixWorld(true);
  light.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
}

export class ShadowRigManager {
  constructor({ scene, renderer, sunLight }) {
    this.scene = scene;
    this.renderer = renderer;
    this.sunLight = sunLight;
    this.csm = null;
    this._activeSpec = null;
    this._wrappedMaterials = new Set();
    this._lastUpdateCpuMs = 0;
  }

  _installCsmOnMaterial(mat) {
    if (!this.csm || !mat || mat.isShaderMaterial || mat.isLineBasicMaterial || mat.isPointsMaterial) return;
    if (this._wrappedMaterials.has(mat)) return;

    const prevHook = typeof mat.onBeforeCompile === 'function' ? mat.onBeforeCompile : null;
    const prevKey = typeof mat.customProgramCacheKey === 'function' ? mat.customProgramCacheKey : null;
    mat.userData._preCsmOnBeforeCompile = prevHook;
    mat.userData._preCsmProgramCacheKey = prevKey;

    this.csm.setupMaterial(mat);
    const csmHook = mat.onBeforeCompile;

    mat.onBeforeCompile = (shader, renderer) => {
      if (prevHook) prevHook.call(mat, shader, renderer);
      if (csmHook) csmHook.call(mat, shader, renderer);
    };
    mat.customProgramCacheKey = () => {
      const base = prevKey ? prevKey.call(mat) : '';
      return `${base}|csm:${this.csm?.cascades || 3}`;
    };
    mat.needsUpdate = true;
    this._wrappedMaterials.add(mat);
  }

  _restoreMaterialsFromCsm() {
    for (const mat of this._wrappedMaterials) {
      if (!mat) continue;
      if (mat.userData._preCsmOnBeforeCompile) {
        mat.onBeforeCompile = mat.userData._preCsmOnBeforeCompile;
      } else {
        delete mat.onBeforeCompile;
      }
      if (mat.userData._preCsmProgramCacheKey) {
        mat.customProgramCacheKey = mat.userData._preCsmProgramCacheKey;
      } else {
        delete mat.customProgramCacheKey;
      }
      delete mat.userData._preCsmOnBeforeCompile;
      delete mat.userData._preCsmProgramCacheKey;
      if (mat.defines) {
        delete mat.defines.USE_CSM;
        delete mat.defines.CSM_CASCADES;
        delete mat.defines.CSM_FADE;
      }
      mat.needsUpdate = true;
    }
    this._wrappedMaterials.clear();
  }

  _disableCsm() {
    if (!this.csm) return;
    this._restoreMaterialsFromCsm();
    for (const light of this.csm.lights || []) {
      light.shadow?.map?.dispose?.();
    }
    this.csm.remove();
    this.csm.shaders?.clear?.();
    this.csm = null;
    restoreBaselineShadowShaderChunks();
  }

  _syncSceneMaterialsToCsm() {
    if (!this.csm || !this.scene) return;
    this.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      if (obj.userData?.isSkyDome || obj.name === 'ProceduralSky') return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) this._installCsmOnMaterial(m);
    });
  }

  update({
    camera,
    focusTarget = null,
    vars = null,
    environment = {},
    quality = 'high',
    isSoftwareGl = false,
    isUnlit = false,
  } = {}) {
    const t0 = globalThis.performance?.now?.() ?? Date.now();
    const spec = getQualityTierSpec(quality);
    const shadowsEnabled = !isUnlit && !isSoftwareGl && Boolean(this.renderer?.shadowMap?.enabled) && environment?.sun?.castShadow !== false;
    const useCsm = shadowsEnabled && spec.csm && camera?.isPerspectiveCamera;

    // 1. Transition between Single Shadow and High/Ultra CSM cleanly
    if (useCsm) {
      if (
        !this.csm ||
        this._activeSpec?.cascades !== spec.cascades ||
        this._activeSpec?.mapSize !== spec.mapSize
      ) {
        this._disableCsm();
        try {
          this.csm = new CSM({
            maxFar: spec.tier === 'ultra' ? 260 : 180,
            cascades: spec.cascades,
            mode: 'practical',
            parent: this.scene,
            shadowMapSize: spec.mapSize,
            lightDirection: new THREE.Vector3(-0.4, -0.8, -0.4).normalize(),
            camera,
          });
          this.csm.fade = true;
        } catch {
          this.csm = null;
          restoreBaselineShadowShaderChunks();
        }
      }
    } else if (this.csm) {
      this._disableCsm();
    }
    this._activeSpec = spec;

    const activeDir = vars?.dominantKey === 'moon' ? vars.moonDir : vars?.sunDir;
    const activeColor = vars?.dominantKey === 'moon' ? vars.moonColor : vars?.sunColor;
    const activeIntensity = isUnlit
      ? 0
      : vars
        ? (vars.dominantKey === 'moon' ? vars.moonIntensity : vars.sunIntensity)
        : this.sunLight.intensity;
    const shadowAlpha = vars ? (vars.dominantShadowAlpha ?? 1) : 1;

    // 2. Apply shadow parameters
    if (this.csm && activeDir) {
      this.sunLight.intensity = 0;
      this.sunLight.castShadow = false;
      this.csm.lightDirection.set(-activeDir[0], -activeDir[1], -activeDir[2]).normalize();
      for (const l of this.csm.lights) {
        l.color.set(activeColor || '#ffffff');
        l.intensity = (activeIntensity / Math.max(1, this.csm.lights.length)) * 1.15;
        l.castShadow = shadowsEnabled && shadowAlpha > 0.02;
        if (l.shadow) l.shadow.intensity = shadowAlpha;
      }
      this._syncSceneMaterialsToCsm();
      this.csm.update();
    } else if (this.sunLight) {
      const targetMapSize = Math.min(4096, Math.max(512, Number(environment?.sun?.shadow?.mapSize ?? spec.mapSize)));
      if (this.sunLight.shadow.mapSize.width !== targetMapSize || this.sunLight.shadow.mapSize.height !== targetMapSize) {
        this.sunLight.shadow.mapSize.set(targetMapSize, targetMapSize);
        this.sunLight.shadow.map?.dispose?.();
        this.sunLight.shadow.map = null;
      }
      if (activeDir) {
        const dirVec = new THREE.Vector3(activeDir[0], activeDir[1], activeDir[2]).normalize();
        this.sunLight.position.copy(dirVec).multiplyScalar(100);
        if (focusTarget) {
          snapOrthoLightToTexelGrid(this.sunLight, focusTarget, spec.shadowRadius, targetMapSize);
        }
      }
      this.sunLight.castShadow = shadowsEnabled && shadowAlpha > 0.02;
      if ('intensity' in this.sunLight.shadow) {
        this.sunLight.shadow.intensity = shadowAlpha;
      }
      this.sunLight.shadow.bias = Number(environment?.sun?.shadow?.bias ?? -0.0004);
      this.sunLight.shadow.normalBias = Number(environment?.sun?.shadow?.normalBias ?? 0.05);
    }

    const t1 = globalThis.performance?.now?.() ?? Date.now();
    this._lastUpdateCpuMs = t1 - t0;
  }

  getStats() {
    return {
      mode: this.csm ? 'csm' : 'single',
      cascades: this.csm ? this.csm.cascades : 1,
      tier: this._activeSpec?.tier || 'high',
      mapSize: this._activeSpec?.mapSize || 1024,
      lastUpdateCpuMs: this._lastUpdateCpuMs,
    };
  }

  dispose() {
    this._disableCsm();
  }
}
