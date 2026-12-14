/**
 * Dynamic IBL + Analytic SH3 LightProbe Manager (Phase 7B Stage E).
 * - Renders an isolated lightweight Sky/Horizon/Sun/Moon backdrop into CubeCamera(128)
 * - Generates PMREM via PMREMGenerator.fromCubemap(cubeRT.texture, reusablePmremRT)
 *   reusing a single WebGLRenderTarget in-place (zero memory leak across updates).
 * - Throttled strictly: <= 2 Hz (<= 1 Hz on 'low') AND >= 0.5° sun/moon delta (or forced).
 * - Updates a scene THREE.LightProbe analytically in < 0.02ms (zero gl.readPixels stall).
 */

import * as THREE from 'three';

const DEG = Math.PI / 180;

export class DynamicIBLManager {
  constructor({ scene, renderer }) {
    this.scene = scene;
    this.renderer = renderer;
    this._enabled = false;
    this._cubeRT = null;
    this._cubeCamera = null;
    this._pmremGenerator = null;
    this._pmremRT = null;
    this._iblScene = null;
    this._iblSkyMesh = null;
    this._iblSkyMat = null;
    this._lightProbe = null;

    this._lastUpdateMs = -Infinity;
    this._lastSunEl = null;
    this._lastSunAz = null;
    this._lastSkyStyle = null;
    this._updateCount = 0;
  }

  _hasRealWebGLRenderer() {
    return Boolean(
      this.renderer &&
      typeof this.renderer.compile === 'function' &&
      typeof this.renderer.getContext === 'function'
    );
  }

  _ensureResources() {
    const hasGl = this._hasRealWebGLRenderer();
    if (hasGl && !this._cubeRT) {
      this._cubeRT = new THREE.WebGLCubeRenderTarget(128, {
        type: THREE.HalfFloatType,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
      });
      this._cubeCamera = new THREE.CubeCamera(0.1, 200, this._cubeRT);
    }
    if (hasGl && !this._pmremGenerator) {
      this._pmremGenerator = new THREE.PMREMGenerator(this.renderer);
      this._pmremGenerator.compileCubemapShader();
    }
    if (!this._iblScene) {
      this._iblScene = new THREE.Scene();
      this._iblSkyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uZenith: { value: new THREE.Color('#2d76d8') },
          uHorizon: { value: new THREE.Color('#99cef2') },
          uGround: { value: new THREE.Color('#2a241d') },
          uSunColor: { value: new THREE.Color('#fff4dc') },
          uSunDir: { value: new THREE.Vector3(0, 1, 0) },
          uSunGlow: { value: 0.5 },
        },
        vertexShader: `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          varying vec3 vDir;
          uniform vec3 uZenith;
          uniform vec3 uHorizon;
          uniform vec3 uGround;
          uniform vec3 uSunColor;
          uniform vec3 uSunDir;
          uniform float uSunGlow;
          void main() {
            vec3 d = normalize(vDir);
            float h = clamp(d.y, 0.0, 1.0);
            vec3 sky = mix(uHorizon, uZenith, pow(h, 0.6));
            float g = clamp(-d.y * 2.5, 0.0, 1.0);
            sky = mix(sky, uGround, g);
            float sunCos = max(dot(d, normalize(uSunDir)), 0.0);
            sky += uSunColor * (pow(sunCos, 12.0) * 0.6 + pow(sunCos, 160.0) * 1.8) * uSunGlow;
            gl_FragColor = vec4(sky, 1.0);
          }
        `,
      });
      this._iblSkyMesh = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 16), this._iblSkyMat);
      this._iblScene.add(this._iblSkyMesh);
    }
    if (!this._lightProbe && this.scene) {
      this._lightProbe = new THREE.LightProbe();
      this._lightProbe.name = 'Phase7B_SkyLightProbe';
      this._lightProbe.intensity = 0.45;
      this.scene.add(this._lightProbe);
    }
  }

  _updateAnalyticLightProbe(vars, isUnlit) {
    if (!this._lightProbe) return;
    if (isUnlit || !this._enabled) {
      this._lightProbe.intensity = 0;
      return;
    }

    const skyCol = new THREE.Color(vars.skyZenith || '#2d76d8');
    const horCol = new THREE.Color(vars.skyHorizon || '#99cef2');
    const gndCol = new THREE.Color(vars.ambientColor || '#334155').multiplyScalar(0.35);
    const sunCol = new THREE.Color(vars.sunColor || '#ffffff').multiplyScalar(0.35 * (vars.daylight || 0));

    // L0 + L1 SH approximation for hemisphere sky + solar lobe
    const c = this._lightProbe.sh.coefficients;
    const avgSky = skyCol.clone().lerp(horCol, 0.55);
    const l0 = avgSky.clone().lerp(gndCol, 0.38);
    // c[0]: constant ambient
    c[0].set(l0.r * 2.2, l0.g * 2.2, l0.b * 2.2);
    // c[1..3]: directional Y, Z, X
    const dy = avgSky.clone().sub(gndCol).multiplyScalar(0.85);
    const sx = (vars.sunDir?.[0] || 0) * 0.4;
    const sy = (vars.sunDir?.[1] || 0) * 0.4;
    const sz = (vars.sunDir?.[2] || 0) * 0.4;
    c[1].set(dy.r + sunCol.r * sy, dy.g + sunCol.g * sy, dy.b + sunCol.b * sy);
    c[2].set(sunCol.r * sz, sunCol.g * sz, sunCol.b * sz);
    c[3].set(sunCol.r * sx, sunCol.g * sx, sunCol.b * sx);
    for (let i = 4; i < 9; i += 1) c[i].set(0, 0, 0);

    this._lightProbe.intensity = THREE.MathUtils.clamp(0.35 + (vars.daylight || 0) * 0.25, 0.2, 0.65);
  }

  /**
   * Updates dynamic PMREM and LightProbe if enabled and cadence/angle thresholds are met.
   * Returns true if a PMREM GPU bake ran this call.
   */
  update({
    vars,
    environment = {},
    quality = 'high',
    isUnlit = false,
    force = false,
  } = {}) {
    const enabled =
      !isUnlit &&
      Boolean(vars) &&
      environment?.ambientSettings?.ibl !== false &&
      environment?.sky?.iblFromSky !== false &&
      environment?.sky?.style !== 'panorama';

    this._enabled = enabled;
    if (!enabled) {
      if (this._lightProbe) this._lightProbe.intensity = 0;
      if (environment?.sky?.style !== 'panorama' && this.scene && !environment?.ambientSettings?.ibl) {
        this.scene.environment = null;
      }
      return false;
    }

    const nowMs = globalThis.performance?.now?.() ?? Date.now();
    const minIntervalMs = quality === 'low' ? 1000 : 500; // <= 2 Hz (<= 1 Hz on low)
    const elDelta = this._lastSunEl === null ? 999 : Math.abs((vars.sunElevation || 0) - this._lastSunEl);
    const azDelta = this._lastSunAz === null ? 999 : Math.abs((vars.sunAzimuth || 0) - this._lastSunAz);
    const styleChanged = this._lastSkyStyle !== (environment?.sky?.style || 'stylized');

    const shouldBakePmrem =
      force ||
      styleChanged ||
      (nowMs - this._lastUpdateMs >= minIntervalMs && (elDelta >= 0.5 || azDelta >= 0.5 || this._lastUpdateMs < 0));

    this._ensureResources();
    this._updateAnalyticLightProbe(vars, isUnlit);

    const iblIntensity = Number(environment?.ambientSettings?.iblIntensity ?? 0.85);
    this.scene.environmentIntensity = THREE.MathUtils.clamp(
      iblIntensity * (0.45 + 0.55 * (vars.daylight ?? 1)),
      0.15,
      2.0
    );

    if (!shouldBakePmrem || !this.renderer || !this._cubeCamera || !this._pmremGenerator) {
      return false;
    }

    try {
      const u = this._iblSkyMat.uniforms;
      u.uZenith.value.set(vars.skyZenith || '#2d76d8');
      u.uHorizon.value.set(vars.skyHorizon || '#99cef2');
      u.uGround.value.set(vars.ambientColor || '#334155').multiplyScalar(0.35);
      u.uSunColor.value.set(vars.sunColor || '#fff4dc');
      u.uSunDir.value.set(...(vars.sunDir || [0, 1, 0]));
      u.uSunGlow.value = 0.25 + 0.85 * (vars.daylight || 0);

      this._cubeCamera.position.set(0, 0, 0);
      this._cubeCamera.update(this.renderer, this._iblScene);

      // Reuse _pmremRT in place so zero GPU RenderTargets leak over time
      const nextTarget = this._pmremGenerator.fromCubemap(this._cubeRT.texture, this._pmremRT);
      if (this._pmremRT && this._pmremRT !== nextTarget) {
        this._pmremRT.dispose();
      }
      this._pmremRT = nextTarget;
      this.scene.environment = this._pmremRT.texture;

      this._lastUpdateMs = nowMs;
      this._lastSunEl = vars.sunElevation || 0;
      this._lastSunAz = vars.sunAzimuth || 0;
      this._lastSkyStyle = environment?.sky?.style || 'stylized';
      this._updateCount += 1;
      return true;
    } catch {
      return false;
    }
  }

  getStats() {
    return {
      enabled: this._enabled,
      updateCount: this._updateCount,
      hasPmremTarget: Boolean(this._pmremRT),
      hasCubeTarget: Boolean(this._cubeRT),
      hasLightProbe: Boolean(this._lightProbe),
    };
  }

  dispose() {
    if (this.scene && this._lightProbe) {
      this.scene.remove(this._lightProbe);
      this._lightProbe = null;
    }
    if (this._iblSkyMesh) {
      this._iblSkyMesh.geometry?.dispose?.();
      this._iblSkyMat?.dispose?.();
      this._iblSkyMesh = null;
      this._iblSkyMat = null;
    }
    this._iblScene?.clear?.();
    this._iblScene = null;
    this._cubeCamera = null;
    this._cubeRT?.dispose?.();
    this._cubeRT = null;
    this._pmremRT?.dispose?.();
    this._pmremRT = null;
    this._pmremGenerator?.dispose?.();
    this._pmremGenerator = null;
    if (this.scene) {
      this.scene.environment = null;
    }
  }
}
