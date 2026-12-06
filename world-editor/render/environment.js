import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { getContentBlobFromIDB } from '../storage.js';

const DEG = Math.PI / 180;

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
  constructor(scene, renderer, sunLight, hemiLight, worldState = null) {
    this.scene = scene;
    this.renderer = renderer;
    this.sunLight = sunLight;
    this.hemiLight = hemiLight;
    this.worldState = worldState;
    this.sky = new Sky();
    this.sky.name = 'ProceduralSky';
    this.sky.scale.setScalar(450000);
    this.sky.material.fog = false;
    this.scene.add(this.sky);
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
        vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
        vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
        vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
        vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
        float cnoise(vec3 P){
          vec3 a0=floor(P), d= P-a0; d=d*d*(3.0-2.0*d);
          vec4 x=a0.xxyy+vec4(0.0,1.0,0.0,1.0), y=a0.zzww+vec4(0.0,0.0,1.0,1.0);
          vec4 ix=mod289(x), iy=mod289(y); vec4 i=permute(permute(ix)+iy);
          vec4 gx=fract(i*(1.0/7.0)); vec4 gy=fract(floor(gx)*(1.0/7.0))-0.5; gx=fract(gx);
          vec4 gz=vec4(0.5)-abs(gx)-abs(gy); vec4 sz=step(gz,vec4(0.0)); gx-=sz*(step(0.0,gx)-0.5); gy-=sz*(step(0.0,gy)-0.5);
          vec3 g0=vec3(gx.x,gy.x,gz.x), g1=vec3(gx.y,gy.y,gz.y), g2=vec3(gx.z,gy.z,gz.z), g3=vec3(gx.w,gy.w,gz.w);
          vec4 norm=taylorInvSqrt(vec4(dot(g0,g0),dot(g1,g1),dot(g2,g2),dot(g3,g3))); g0*=norm.x; g1*=norm.y; g2*=norm.z; g3*=norm.w;
          float n0=dot(g0,d), n1=dot(g1,d-vec3(1.0,0.0,0.0)), n2=dot(g2,d-vec3(0.0,1.0,0.0)), n3=dot(g3,d-vec3(1.0,1.0,0.0));
          return 0.5+0.5*clamp(2.2*(n0+n1+n2+n3),-1.0,1.0);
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
  }

  sync(environment, isUnlit = false) {
    if (environment) applyRendererLook(this.renderer, environment);
    if (!environment) {
      this._setIblEnabled(false);
      this._skyLoadKey = null;
      this._skyLoadToken += 1;
      if (this._panoramaTexture) { this._panoramaTexture.image?.close?.(); this._panoramaTexture.dispose(); this._panoramaTexture = null; }
      this.scene.backgroundRotation?.set(0, 0, 0);
      this.scene.environmentRotation?.set(0, 0, 0);
      this.scene.backgroundIntensity = 1;
      this.cloudLayer.visible = false;
      this.sky.visible = false;
      this.scene.background = new THREE.Color(0x0b1936);
      this.scene.fog = new THREE.FogExp2(0x0b1936, 0.019);
      this.sunLight.position.set(16, 28, 18);
      this.sunLight.color.set(0xfff7ed);
      this.sunLight.intensity = isUnlit ? 0 : 1.45;
      this.sunLight.castShadow = !isUnlit;
      return;
    }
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

  async _loadPanoramaSky(assetId, sky, iblEnabled) {
    const rotation = Number(sky.rotation || 0);
    const key = `${assetId}:${rotation}:${sky.exposure ?? 1}:${iblEnabled}`;
    if (this._skyLoadKey === key) return;
    this._skyLoadKey = key;
    const token = ++this._skyLoadToken;
    try {
      const record = await getContentBlobFromIDB(assetId && String(assetId).includes(':') ? assetId.split(':').at(-1) : assetId);
      if (!record?.blob) throw new Error('Không tìm thấy dữ liệu panorama trong thư viện cục bộ.');
      if (typeof createImageBitmap !== 'function') throw new Error('Trình duyệt không hỗ trợ giải mã ảnh panorama.');
      const bitmap = await createImageBitmap(record.blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      const tintHex = sky.tint || '#ffffff';
      const tint = [1, 3, 5].map((offset) => parseInt(tintHex.slice(offset, offset + 2), 16) / 255);
      if (tint.some((channel) => channel < 1)) {
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        for (let index = 0; index < image.data.length; index += 4) {
          image.data[index] = Math.round(image.data[index] * tint[0]);
          image.data[index + 1] = Math.round(image.data[index + 1] * tint[1]);
          image.data[index + 2] = Math.round(image.data[index + 2] * tint[2]);
        }
        context.putImageData(image, 0, 0);
      }
      bitmap.close?.();
      const texture = new THREE.CanvasTexture(canvas);
      texture.mapping = THREE.EquirectangularReflectionMapping;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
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
    this.scene.remove(this.sky);
    this.scene.remove(this.cloudLayer);
    this.cloudLayer.geometry.dispose();
    this.cloudMaterial.dispose();
    this._setIblEnabled(false);
    this.sky.geometry.dispose();
    this.sky.material.dispose();
  }
}
