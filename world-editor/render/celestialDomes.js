/**
 * Celestial & Sky Domes (Phase 7B — Stages B & C)
 * - Stylized Sky & Twilight Dome
 * - Camera-following fBm Clouds Dome (quality-aware octaves + wind + sun/moon scatter)
 * - Rotating Celestial Starfield Points + Optional Milky Way Band (Asset texture supported)
 * - Phased Moon Billboard Disc + Lunar Texture & Halo
 * All domes center on `camera.position` and scale safely inside `camera.far * 0.72`
 * so 12km+ Open Worlds never clip sky/clouds/stars/moon.
 */

import * as THREE from 'three';

const DEG = Math.PI / 180;

function seededRandom(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function computeDomeRadius(camera) {
  const far = Number(camera?.far) || 1000;
  return Math.max(120, Math.min(400000, far * 0.72));
}

export class CelestialDomes {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'Phase7BCelestialDomes';
    this.scene.add(this.group);

    this._domeRadius = 700;
    this._moonTexture = null;
    this._milkyWayTexture = null;

    this._initStylizedSky();
    this._initMilkyWay();
    this._initStars();
    this._initMoon();
    this._initClouds();

    this.setVisible(false);
  }

  _initStylizedSky() {
    this.stylizedSkyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      fog: false,
      uniforms: {
        uZenithColor: { value: new THREE.Color('#2d76d8') },
        uHorizonColor: { value: new THREE.Color('#99cef2') },
        uGroundColor: { value: new THREE.Color('#13203d') },
        uTwilightColor: { value: new THREE.Color('#ff7b47') },
        uSunDir: { value: new THREE.Vector3(0, 0.6, -0.8) },
        uSunColor: { value: new THREE.Color('#fff5d6') },
        uSunSizeRad: { value: 0.53 * DEG },
        uSunGlow: { value: 0.6 },
        uSunDisc: { value: 1.0 },
        uDaylight: { value: 1.0 },
        uTwilight: { value: 0.0 },
        uNight: { value: 0.0 },
        uGoldenHour: { value: 0.0 },
        uSunOcclusion: { value: 0.0 },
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
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uGroundColor;
        uniform vec3 uTwilightColor;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunSizeRad;
        uniform float uSunGlow;
        uniform float uSunDisc;
        uniform float uDaylight;
        uniform float uTwilight;
        uniform float uNight;
        uniform float uGoldenHour;
        uniform float uSunOcclusion;

        void main() {
          vec3 dir = normalize(vDir);
          float y = dir.y;
          float upMask = smoothstep(-0.02, 0.78, max(y, 0.0));
          vec3 skyCol = mix(uHorizonColor, uZenithColor, pow(upMask, 0.72));

          // Ground hemisphere subtle falloff below horizon
          float groundMask = smoothstep(0.02, -0.35, y);
          skyCol = mix(skyCol, uGroundColor, groundMask * 0.85);

          // Twilight / Golden Hour directional horizon glow
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float horizonBand = exp(-abs(y) * 7.5);
          float warmFactor = max(uTwilight * 0.9, uGoldenHour * 0.65) * (0.35 + 0.65 * pow(sunDot, 2.0));
          skyCol += uTwilightColor * horizonBand * warmFactor * 0.45 * (1.0 - uSunOcclusion * 0.65);

          // Sun corona & procedural disc above horizon
          float horizonFade = smoothstep(-0.04, 0.05, dir.y) * smoothstep(-0.05, 0.04, uSunDir.y + 0.04);
          float corona = pow(sunDot, 12.0) * (0.35 + uSunGlow * 0.85) + pow(sunDot, 96.0) * (0.6 + uSunGlow);
          skyCol += uSunColor * corona * horizonFade * (1.0 - uSunOcclusion * 0.85) * (1.0 - uNight * 0.9);

          if (uSunDisc > 0.5) {
            float ang = acos(clamp(dot(dir, normalize(uSunDir)), -1.0, 1.0));
            float discR = max(0.004, uSunSizeRad * 1.45);
            float disc = 1.0 - smoothstep(discR * 0.7, discR * 1.15, ang);
            skyCol += uSunColor * disc * 3.2 * horizonFade * (1.0 - uSunOcclusion * 0.92);
          }

          gl_FragColor = vec4(skyCol, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.stylizedSkyMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), this.stylizedSkyMat);
    this.stylizedSkyMesh.name = 'StylizedSkyDome';
    this.stylizedSkyMesh.renderOrder = -100;
    this.stylizedSkyMesh.frustumCulled = false;
    this.group.add(this.stylizedSkyMesh);
  }

  _initMilkyWay() {
    this.milkyWayMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: {
        uNight: { value: 0 },
        uBrightness: { value: 1 },
        uCloudOcclusion: { value: 0 },
        uHasTex: { value: 0 },
        uMap: { value: null },
      },
      vertexShader: `
        varying vec3 vLocalDir;
        varying vec3 vWorldDir;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vLocalDir = normalize(position);
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(worldPos.xyz - cameraPosition);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vLocalDir;
        varying vec3 vWorldDir;
        varying vec2 vUv;
        uniform float uNight;
        uniform float uBrightness;
        uniform float uCloudOcclusion;
        uniform float uHasTex;
        uniform sampler2D uMap;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                     mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }

        void main() {
          float horizonFade = smoothstep(0.02, 0.25, vWorldDir.y);
          float vis = uNight * uBrightness * horizonFade * (1.0 - 0.85 * uCloudOcclusion);
          if (vis < 0.005) discard;

          vec3 col = vec3(0.0);
          if (uHasTex > 0.5) {
            col = texture2D(uMap, vUv).rgb * 0.45;
          } else {
            // Subtle galactic plane tilted across celestial sphere
            vec3 galNormal = normalize(vec3(0.35, 0.82, 0.45));
            float bandDist = abs(dot(normalize(vLocalDir), galNormal));
            float band = exp(-bandDist * bandDist * 18.0);
            vec2 nuv = vec2(atan(vLocalDir.z, vLocalDir.x) * 2.5, vLocalDir.y * 5.0);
            float dust = 0.6 * vnoise(nuv * 2.0) + 0.4 * vnoise(nuv * 5.5);
            col = mix(vec3(0.16, 0.24, 0.46), vec3(0.34, 0.36, 0.58), dust) * band * dust * 0.26;
          }
          gl_FragColor = vec4(col * vis, 1.0);
        }
      `,
    });
    this.milkyWayMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), this.milkyWayMat);
    this.milkyWayMesh.name = 'MilkyWayDome';
    this.milkyWayMesh.renderOrder = -98;
    this.milkyWayMesh.frustumCulled = false;
    this.group.add(this.milkyWayMesh);
  }

  _initStars() {
    const count = 1800;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    const ranks = new Float32Array(count);
    const rng = seededRandom(747796405);
    const spectralPalette = [
      new THREE.Color('#cad8ff'),
      new THREE.Color('#e6edff'),
      new THREE.Color('#fff5ea'),
      new THREE.Color('#ffe0ba'),
    ];

    for (let i = 0; i < count; i += 1) {
      const u = rng();
      const v = rng();
      const theta = 2 * Math.PI * u;
      const cosPhi = 2 * v - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      positions[i * 3] = sinPhi * Math.cos(theta);
      positions[i * 3 + 1] = cosPhi;
      positions[i * 3 + 2] = sinPhi * Math.sin(theta);

      const tint = spectralPalette[Math.floor(rng() * spectralPalette.length)];
      colors[i * 3] = tint.r;
      colors[i * 3 + 1] = tint.g;
      colors[i * 3 + 2] = tint.b;

      const mag = Math.pow(rng(), 2.2);
      sizes[i] = 1.4 + mag * 3.4;
      phases[i] = rng() * Math.PI * 2;
      ranks[i] = i / count;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geo.setAttribute('aRank', new THREE.BufferAttribute(ranks, 1));

    this.starsMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: {
        uNight: { value: 0 },
        uDensity: { value: 1 },
        uBrightness: { value: 1 },
        uTwinkle: { value: 0.3 },
        uTime: { value: 0 },
        uCloudOcclusion: { value: 0 },
        uPixelRatio: { value: 1 },
      },
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aPhase;
        attribute float aRank;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uNight;
        uniform float uDensity;
        uniform float uBrightness;
        uniform float uTwinkle;
        uniform float uTime;
        uniform float uCloudOcclusion;
        uniform float uPixelRatio;

        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vec3 worldDir = normalize(worldPos.xyz - cameraPosition);
          float horizonFade = smoothstep(0.01, 0.24, worldDir.y);
          float densityKeep = step(aRank, clamp(uDensity, 0.0, 1.0));
          float twinkle = 1.0 - uTwinkle * 0.45 * (0.5 + 0.5 * sin(uTime * 2.3 + aPhase));
          vAlpha = uNight * uBrightness * horizonFade * densityKeep * twinkle * (1.0 - 0.85 * uCloudOcclusion);
          vColor = aColor;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
          gl_PointSize = clamp(aSize * uPixelRatio, 1.0, 6.0) * (vAlpha > 0.01 ? 1.0 : 0.0);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha < 0.01) discard;
          vec2 c = gl_PointCoord - vec2(0.5);
          float r = length(c) * 2.0;
          if (r > 1.0) discard;
          float core = smoothstep(1.0, 0.1, r);
          gl_FragColor = vec4(vColor * core, core * vAlpha);
        }
      `,
    });

    this.starsPoints = new THREE.Points(geo, this.starsMat);
    this.starsPoints.name = 'CelestialStarfield';
    this.starsPoints.renderOrder = -97;
    this.starsPoints.frustumCulled = false;
    this.group.add(this.starsPoints);
  }

  _initMoon() {
    this.moonMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, -1, 0) },
        uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
        uMoonTint: { value: new THREE.Color('#cfd8ff') },
        uPhaseAngle: { value: Math.PI },
        uUseSunDirForPhase: { value: 0 },
        uOpacity: { value: 1 },
        uHasTex: { value: 0 },
        uMap: { value: null },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv * 2.0 - 1.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        uniform vec3 uSunDir;
        uniform vec3 uMoonDir;
        uniform vec3 uMoonTint;
        uniform float uPhaseAngle;
        uniform float uUseSunDirForPhase;
        uniform float uOpacity;
        uniform float uHasTex;
        uniform sampler2D uMap;

        float hash(vec2 p) { return fract(sin(dot(p, vec2(41.1, 289.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                     mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }

        void main() {
          float r = length(vUv);
          if (r > 1.65) discard;

          // Halo ring outside disc
          float halo = exp(-max(0.0, r - 0.55) * 4.5) * 0.28;
          float discMask = 1.0 - smoothstep(0.60, 0.64, r);

          vec3 col = uMoonTint * halo;
          float alpha = halo * uOpacity;

          if (discMask > 0.001) {
            vec2 sp = vUv / 0.62;
            float z = sqrt(max(0.0, 1.0 - dot(sp, sp)));
            vec3 localN = normalize(vec3(sp.x, sp.y, z));

            vec3 lightLocal;
            if (uUseSunDirForPhase > 0.5) {
              vec3 fwd = normalize(-uMoonDir);
              vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd));
              vec3 up = cross(fwd, right);
              lightLocal = normalize(vec3(dot(uSunDir, right), dot(uSunDir, up), dot(uSunDir, -fwd)));
            } else {
              // Phase angle 0 = New Moon (backlit), PI = Full Moon (frontlit)
              lightLocal = normalize(vec3(sin(uPhaseAngle), 0.12, -cos(uPhaseAngle)));
            }

            float ndl = smoothstep(-0.08, 0.22, dot(localN, lightLocal));
            vec3 albedo;
            if (uHasTex > 0.5) {
              albedo = texture2D(uMap, sp * 0.5 + 0.5).rgb;
            } else {
              float maria = 0.65 * noise(sp * 3.8 + 1.2) + 0.35 * noise(sp * 8.5 + 4.0);
              albedo = mix(vec3(0.58, 0.61, 0.68), vec3(0.94, 0.96, 1.0), maria);
            }
            vec3 litDisc = albedo * uMoonTint * (0.045 + 1.35 * ndl);
            col = mix(col, litDisc, discMask);
            alpha = max(alpha, discMask * uOpacity);
          }

          if (alpha < 0.005) discard;
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.moonMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.moonMat);
    this.moonMesh.name = 'PhasedMoonDisc';
    this.moonMesh.renderOrder = -96;
    this.moonMesh.frustumCulled = false;
    this.group.add(this.moonMesh);
  }

  _initClouds() {
    this.cloudMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uCoverage: { value: 0.45 },
        uSoftness: { value: 0.6 },
        uOctaves: { value: 4.0 },
        uCloudTint: { value: new THREE.Color('#ffffff') },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color('#fff5d6') },
        uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
        uMoonColor: { value: new THREE.Color('#cfd8ff') },
        uWindDir: { value: new THREE.Vector2(1, 0.3) },
        uNight: { value: 0 },
        uTwilight: { value: 0 },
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
        uniform float uTime;
        uniform float uCoverage;
        uniform float uSoftness;
        uniform float uOctaves;
        uniform vec3 uCloudTint;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uMoonDir;
        uniform vec3 uMoonColor;
        uniform vec2 uWindDir;
        uniform float uNight;
        uniform float uTwilight;

        float hash21(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
            mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float fbm(vec2 p) {
          float sum = 0.55 * vnoise(p);
          sum += 0.28 * vnoise(p * 2.13 + vec2(17.1, 31.7));
          if (uOctaves > 2.5) {
            sum += 0.12 * vnoise(p * 4.41 + vec2(52.3, 11.9));
            sum += 0.05 * vnoise(p * 8.87 + vec2(9.2, 74.5));
          }
          return sum;
        }

        void main() {
          vec3 d = normalize(vDir);
          if (d.y < 0.015) discard;

          // Project onto planar cloud layer at unit height for natural perspective perspective foreshortening
          vec2 proj = d.xz / max(0.08, d.y + 0.14);
          vec2 drift = normalize(uWindDir + vec2(0.0001)) * uTime;
          float n = fbm(proj * 0.85 + drift) * 0.72 + fbm(proj * 1.9 - drift * 0.45) * 0.28;

          float thresh = 1.0 - clamp(uCoverage, 0.0, 1.0);
          float edge = max(0.03, uSoftness * 0.35);
          float alpha = smoothstep(thresh - edge, thresh + edge, n);
          float horizonFade = smoothstep(0.02, 0.22, d.y);
          alpha *= horizonFade * 0.82;
          if (alpha < 0.01) discard;

          float sunScatter = pow(max(dot(d, normalize(uSunDir)), 0.0), 6.0) * (1.0 - uNight);
          float moonScatter = pow(max(dot(d, normalize(uMoonDir)), 0.0), 8.0) * uNight;
          vec3 col = uCloudTint + uSunColor * sunScatter * (0.35 + uTwilight * 0.55) + uMoonColor * moonScatter * 0.25;

          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.cloudMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), this.cloudMat);
    this.cloudMesh.name = 'Phase7BCloudDome';
    this.cloudMesh.renderOrder = -94;
    this.cloudMesh.frustumCulled = false;
    this.group.add(this.cloudMesh);
  }

  setVisible(visible) {
    this.group.visible = Boolean(visible);
  }

  setMoonTexture(texture) {
    if (this._moonTexture && this._moonTexture !== texture) {
      this._moonTexture.dispose?.();
    }
    this._moonTexture = texture || null;
    this.moonMat.uniforms.uMap.value = this._moonTexture;
    this.moonMat.uniforms.uHasTex.value = this._moonTexture ? 1.0 : 0.0;
  }

  setMilkyWayTexture(texture) {
    if (this._milkyWayTexture && this._milkyWayTexture !== texture) {
      this._milkyWayTexture.dispose?.();
    }
    this._milkyWayTexture = texture || null;
    this.milkyWayMat.uniforms.uMap.value = this._milkyWayTexture;
    this.milkyWayMat.uniforms.uHasTex.value = this._milkyWayTexture ? 1.0 : 0.0;
  }

  /**
   * Keeps all domes centered at camera.position and scaled cleanly inside camera.far.
   */
  syncCamera(camera) {
    if (!camera) return;
    const r = computeDomeRadius(camera);
    this._domeRadius = r;
    this.group.position.copy(camera.position);
    this.stylizedSkyMesh.scale.setScalar(r);
    this.milkyWayMesh.scale.setScalar(r * 0.985);
    this.starsPoints.scale.setScalar(r * 0.975);
    this.cloudMesh.scale.setScalar(r * 0.93);
    this._positionMoon(camera);
  }

  _positionMoon(camera) {
    if (!this.moonMesh.visible) return;
    const dist = this._domeRadius * 0.955;
    const dir = this.moonMat.uniforms.uMoonDir.value;
    this.moonMesh.position.set(dir.x * dist, dir.y * dist, dir.z * dist);
    const sizeDeg = Number(this._moonSizeDeg ?? 0.6);
    const visualRadius = Math.max(dist * 0.025, Math.tan(sizeDeg * 0.5 * DEG) * dist * 4.2);
    this.moonMesh.scale.setScalar(visualRadius);
    if (camera) {
      // lookAt expects world coordinates; since moonMesh sits inside group at camera.position,
      // camera.position is local (0,0,0) -> world camera.position
      this.moonMesh.lookAt(camera.position);
    }
  }

  update({
    vars,
    environment,
    camera = null,
    skyStyle = 'stylized',
    quality = 'medium',
    elapsedSec = 0,
    pixelRatio = 1,
    isPanorama = false,
  }) {
    this.setVisible(true);
    const timeCfg = environment?.time || {};
    const cel = environment?.celestial || {};
    const sunCfg = cel.sun || {};
    const moonCfg = cel.moon || {};
    const starsCfg = cel.stars || {};
    const cloudsCfg = environment?.clouds || {};

    // 1. Stylized sky visible when style === 'stylized' OR night/twilight crossfade fallback behind physical sky
    const showStylized = !isPanorama && (skyStyle === 'stylized' || skyStyle === 'gradient');
    this.stylizedSkyMesh.visible = showStylized;
    if (showStylized) {
      const u = this.stylizedSkyMat.uniforms;
      u.uZenithColor.value.set(vars.skyZenith);
      u.uHorizonColor.value.set(vars.skyHorizon);
      u.uGroundColor.value.set(vars.fogColor).multiplyScalar(0.65);
      u.uSunDir.value.set(...vars.sunDir);
      u.uSunColor.value.set(vars.sunColor);
      u.uSunSizeRad.value = Math.max(0.1, Number(sunCfg.sizeDeg ?? 0.53)) * DEG;
      u.uSunGlow.value = Number(sunCfg.glow ?? 0.6);
      u.uSunDisc.value = sunCfg.enabled !== false && sunCfg.disc !== false ? 1.0 : 0.0;
      u.uDaylight.value = vars.daylight;
      u.uTwilight.value = vars.twilight;
      u.uNight.value = vars.night;
      u.uGoldenHour.value = vars.goldenHour;
      u.uSunOcclusion.value = vars.sunOcclusion;
    }

    // 2. Stars + Milky Way (rotate around tilted celestial pole by latitude & sidereal time)
    const starsOn = starsCfg.enabled !== false && !isPanorama;
    const starAlpha = starsOn ? Math.max(0, vars.night * 0.95 + vars.twilight * 0.25 - vars.daylight * 0.85) : 0;
    this.starsPoints.visible = starsOn && starAlpha > 0.01;
    this.milkyWayMesh.visible = this.starsPoints.visible;
    if (this.starsPoints.visible) {
      const latRad = (90 - Number(timeCfg.latitude ?? 21)) * DEG;
      const siderealAngle = ((vars.time / 24) + (vars.dayOfYear / 365.25)) * Math.PI * 2;
      this.starsPoints.rotation.set(latRad, siderealAngle, 0, 'YXZ');
      this.milkyWayMesh.rotation.copy(this.starsPoints.rotation);

      const su = this.starsMat.uniforms;
      su.uNight.value = starAlpha;
      su.uDensity.value = Math.max(0, Math.min(1, Number(starsCfg.density ?? 1) * (quality === 'low' ? 0.35 : 1)));
      su.uBrightness.value = Number(starsCfg.brightness ?? 1);
      su.uTwinkle.value = quality === 'low' ? 0 : Number(starsCfg.twinkle ?? 0.3);
      su.uTime.value = elapsedSec;
      su.uCloudOcclusion.value = cloudsCfg.on ? vars.cloudCoverage : 0;
      su.uPixelRatio.value = pixelRatio || 1;

      const mu = this.milkyWayMat.uniforms;
      mu.uNight.value = starAlpha;
      mu.uBrightness.value = Number(starsCfg.brightness ?? 1);
      mu.uCloudOcclusion.value = cloudsCfg.on ? vars.cloudCoverage : 0;
    }

    // 3. Phased Moon
    const moonOn = moonCfg.enabled !== false && !isPanorama;
    this.moonMesh.visible = moonOn && vars.moonElevation > -6;
    if (this.moonMesh.visible) {
      this._moonSizeDeg = Number(moonCfg.sizeDeg ?? 0.6);
      const mmu = this.moonMat.uniforms;
      mmu.uSunDir.value.set(...vars.sunDir);
      mmu.uMoonDir.value.set(...vars.moonDir);
      mmu.uMoonTint.value.set(vars.moonColor || '#cfd8ff');
      mmu.uPhaseAngle.value = vars.moonPhase * Math.PI * 2;
      mmu.uUseSunDirForPhase.value = moonCfg.phaseMode === 'manual' ? 0.0 : 0.0;
      const horizonFade = THREE.MathUtils.smoothstep(vars.moonElevation, -5, 4);
      const dayFade = 1.0 - vars.daylight * 0.72;
      mmu.uOpacity.value = horizonFade * dayFade * (1 - (cloudsCfg.on ? vars.cloudCoverage * 0.55 : 0));
    }

    // 4. Camera-following Clouds
    const cloudsOn = Boolean(cloudsCfg.on) && !isPanorama;
    this.cloudMesh.visible = cloudsOn;
    if (cloudsOn) {
      const cu = this.cloudMat.uniforms;
      cu.uTime.value = elapsedSec * Number(cloudsCfg.speed ?? 0.02) * 1.4;
      cu.uCoverage.value = THREE.MathUtils.clamp(vars.cloudCoverage, 0, 1);
      cu.uSoftness.value = THREE.MathUtils.clamp(Number(cloudsCfg.softness ?? 0.6), 0.01, 1);
      cu.uOctaves.value = quality === 'low' ? 2.0 : 4.0;
      cu.uCloudTint.value.set(vars.cloudTint);
      cu.uSunDir.value.set(...vars.sunDir);
      cu.uSunColor.value.set(vars.sunColor);
      cu.uMoonDir.value.set(...vars.moonDir);
      cu.uMoonColor.value.set(vars.moonColor || '#cfd8ff');
      cu.uWindDir.value.set(vars.windDirection[0] ?? 1, vars.windDirection[2] ?? 0.3);
      cu.uNight.value = vars.night;
      cu.uTwilight.value = vars.twilight;
    }

    if (camera) {
      this.syncCamera(camera);
    }
  }

  dispose() {
    this.scene.remove(this.group);
    this.stylizedSkyMesh.geometry.dispose();
    this.stylizedSkyMat.dispose();
    this.milkyWayMesh.geometry.dispose();
    this.milkyWayMat.dispose();
    this.starsPoints.geometry.dispose();
    this.starsMat.dispose();
    this.moonMesh.geometry.dispose();
    this.moonMat.dispose();
    this.cloudMesh.geometry.dispose();
    this.cloudMat.dispose();
    this._moonTexture?.dispose?.();
    this._milkyWayTexture?.dispose?.();
  }
}
