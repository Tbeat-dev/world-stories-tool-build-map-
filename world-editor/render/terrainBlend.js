/**
 * Terrain 4-Layer PBR Blend Shader & Texture Budget Planner (IMP-E1(b))
 * - Supports up to 4 layers for legacy Terrains and Open World TerrainTileSets.
 * - Height + Slope masking + Slope-driven Triplanar projection on steep cliffs.
 * - Checks renderer.capabilities.maxTextures BEFORE shader compilation and cleanly
 *   degrades (dropping normals first, then falling back to baseColor) without WebGL errors.
 */

import * as THREE from 'three';
import {
  computeMaterialDefinitionSignature,
  normalizePbrMaterialParams,
  resolveMaterialRecord,
} from './pbrMaterial.js';
import { decodePngRgbaNonPremultiplied } from '../mapPackage/pngDecoder.js';
import { getContentBlobFromIDB } from '../storage.js';

export const MAX_TERRAIN_BLEND_LAYERS = 4;

let _dummyWhiteTex = null;
function getDummyWhiteTexture() {
  if (!_dummyWhiteTex) {
    _dummyWhiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    _dummyWhiteTex.needsUpdate = true;
  }
  return _dummyWhiteTex;
}

let _dummyFlatNormalTex = null;
function getDummyFlatNormalTexture() {
  if (!_dummyFlatNormalTex) {
    _dummyFlatNormalTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, THREE.RGBAFormat);
    _dummyFlatNormalTex.needsUpdate = true;
  }
  return _dummyFlatNormalTex;
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeHexColor(val, fallback = '#ffffff') {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    return val.trim().toLowerCase();
  }
  return fallback;
}

export function normalizeTerrainBlendLayer(layer = {}, index = 0) {
  const src = layer && typeof layer === 'object' ? layer : {};
  const heightMin = clamp(src.heightMin, -10000, 10000, -10000);
  const heightMax = Math.max(heightMin, clamp(src.heightMax, -10000, 10000, 10000));
  const slopeMin = clamp(src.slopeMin, 0, 90, 0);
  const slopeMax = Math.max(slopeMin, clamp(src.slopeMax, 0, 90, 90));
  return {
    layerIndex: index,
    name: typeof src.name === 'string' && src.name.trim() ? src.name.trim() : `Layer ${index + 1}`,
    materialId: typeof src.materialId === 'string' && src.materialId.trim() ? src.materialId.trim() : null,
    tile: clamp(src.tile, 0.25, 256, 8),
    tint: normalizeHexColor(src.tint, '#ffffff'),
    heightMin,
    heightMax,
    slopeMin,
    slopeMax,
    blendSharpness: clamp(src.blendSharpness, 0.5, 16, 4),
    weight: clamp(src.weight, 0, 2, 1),
    triplanar: src.triplanar !== false,
  };
}

export function normalizeTerrainBlendLayers(layers = []) {
  if (!Array.isArray(layers)) return [];
  return layers.slice(0, MAX_TERRAIN_BLEND_LAYERS).map((layer, idx) => normalizeTerrainBlendLayer(layer, idx));
}

function smoothRangeMask(val, minVal, maxVal, edgeWidth) {
  let lo = 1;
  if (minVal > -9990) {
    const t = clamp((val - (minVal - edgeWidth)) / Math.max(1e-4, edgeWidth), 0, 1, 1);
    lo = t * t * (3 - 2 * t);
  }
  let hi = 1;
  if (maxVal < 9990) {
    const t = clamp(((maxVal + edgeWidth) - val) / Math.max(1e-4, edgeWidth), 0, 1, 1);
    hi = t * t * (3 - 2 * t);
  }
  return lo * hi;
}

/**
 * Pure CPU equivalent of the terrain blend weight calculation for deterministic tests.
 */
export function computeTerrainLayerWeights({ height = 0, slopeDeg = 0, layers = [] } = {}) {
  const norm = normalizeTerrainBlendLayers(layers);
  if (norm.length === 0) return [];
  const raw = norm.map((l) => {
    const hBand = Math.max(1.5, 20 / l.blendSharpness);
    const sBand = Math.max(2.0, 24 / l.blendSharpness);
    const hw = smoothRangeMask(height, l.heightMin, l.heightMax, hBand);
    const sw = smoothRangeMask(slopeDeg, l.slopeMin, l.slopeMax, sBand);
    const combined = hw * sw * l.weight;
    return Math.pow(Math.max(0, combined), Math.min(4, l.blendSharpness * 0.45));
  });
  const total = raw.reduce((acc, v) => acc + v, 0);
  if (total <= 1e-5) {
    return norm.map((_, idx) => (idx === 0 ? 1 : 0));
  }
  return raw.map((v) => v / total);
}

/**
 * Pure CPU equivalent of slope-driven triplanar projection weights.
 * Gentle slopes (|ny| >= slopeThresholdCos) keep XZ planar for crisp perf & detail;
 * steep cliffs smoothly engage XY/ZY projections to eliminate UV stretching.
 */
export function computeTriplanarBlendWeights(normalVec3 = [0, 1, 0], { sharpness = 4, slopeThresholdCos = 0.78 } = {}) {
  const len = Math.hypot(normalVec3[0] || 0, normalVec3[1] || 0, normalVec3[2] || 0) || 1;
  const ax = Math.abs(normalVec3[0] || 0) / len;
  const ay = Math.abs(normalVec3[1] || 0) / len;
  const az = Math.abs(normalVec3[2] || 0) / len;

  if (ay >= slopeThresholdCos) {
    return [0, 1, 0];
  }
  const steepT = clamp((slopeThresholdCos - ay) / 0.25, 0, 1, 1);
  const wx = Math.pow(ax, sharpness) * steepT;
  const wy = Math.pow(ay, sharpness);
  const wz = Math.pow(az, sharpness) * steepT;
  const sum = wx + wy + wz;
  if (sum <= 1e-5) return [0, 1, 0];
  return [wx / sum, wy / sum, wz / sum];
}

/**
 * Plans GPU texture sampler allocation BEFORE shader compilation so we never exceed
 * `renderer.capabilities.maxTextures`. Reserve 2 units for Three.js shadow/env maps.
 */
export function planTerrainBlendShader({ layers = [], materialDefs = [], maxTextures = 16, hasSplatMap = false } = {}) {
  const safeCap = Math.max(0, Math.floor((Number.isFinite(Number(maxTextures)) ? Number(maxTextures) : 16) - 2));
  const useSplat = Boolean(hasSplatMap && safeCap >= 2);
  const layerCap = Math.max(0, safeCap - (useSplat ? 1 : 0));
  const normLayers = normalizeTerrainBlendLayers(layers);

  const entries = [];
  for (let i = 0; i < normLayers.length; i += 1) {
    const layer = normLayers[i];
    const def = materialDefs[i] ? normalizePbrMaterialParams(materialDefs[i]) : null;
    if (!layer.materialId && !def) continue;
    const hasAlbedo = Boolean(def?.maps?.albedo?.textureAssetId);
    const hasNormal = Boolean(def?.maps?.normal?.textureAssetId);
    entries.push({
      layer,
      matDef: def || normalizePbrMaterialParams({ color: layer.tint }),
      wantAlbedo: hasAlbedo,
      wantNormal: hasNormal,
      useAlbedo: false,
      useNormal: false,
    });
  }

  if (entries.length === 0) {
    return {
      mode: 'fallback',
      reason: 'no-active-layers',
      layerCount: 0,
      samplerCount: 0,
      maxSamplers: safeCap,
      useAlbedo: false,
      useNormal: false,
      useSplatMap: false,
      entries: [],
    };
  }

  const albedoNeeded = entries.reduce((sum, e) => sum + (e.wantAlbedo ? 1 : 0), 0);
  const normalNeeded = entries.reduce((sum, e) => sum + (e.wantNormal ? 1 : 0), 0);

  if (albedoNeeded === 0 && normalNeeded === 0) {
    return {
      mode: 'baseColor',
      reason: 'scalar-only-layers',
      layerCount: entries.length,
      samplerCount: useSplat ? 1 : 0,
      maxSamplers: safeCap,
      useAlbedo: false,
      useNormal: false,
      useSplatMap: useSplat,
      entries,
    };
  }

  // Exceeds even albedo-only cap -> clean baseColor fallback without compiling multi-sampler shader
  if (albedoNeeded > layerCap) {
    return {
      mode: 'baseColor',
      reason: 'maxTextures-exceeded',
      layerCount: entries.length,
      samplerCount: 0,
      maxSamplers: safeCap,
      useAlbedo: false,
      useNormal: false,
      useSplatMap: false,
      entries,
    };
  }

  let budgetLeft = layerCap;
  for (const e of entries) {
    if (e.wantAlbedo && budgetLeft > 0) {
      e.useAlbedo = true;
      budgetLeft -= 1;
    }
  }

  let droppedNormals = false;
  for (const e of entries) {
    if (e.wantNormal) {
      if (budgetLeft > 0) {
        e.useNormal = true;
        budgetLeft -= 1;
      } else {
        droppedNormals = true;
      }
    }
  }

  const usedAlbedos = entries.filter((e) => e.useAlbedo).length;
  const usedNormals = entries.filter((e) => e.useNormal).length;
  const samplerCount = usedAlbedos + usedNormals + (useSplat ? 1 : 0);

  return {
    mode: usedNormals > 0 ? 'full-pbr-blend' : 'albedo-blend',
    reason: droppedNormals ? 'sampler-budget-dropped-normals' : 'within-budget',
    layerCount: entries.length,
    samplerCount,
    maxSamplers: safeCap,
    useAlbedo: usedAlbedos > 0,
    useNormal: usedNormals > 0,
    useSplatMap: useSplat,
    entries,
  };
}

export function computeTerrainBlendLayersSignature(layers = [], worldState = null, options = {}) {
  const norm = normalizeTerrainBlendLayers(layers);
  const maxTextures = options.maxTextures ?? 16;
  const wireframe = options.wireframe ? 1 : 0;
  const fallbackColor = options.baseColor ?? 0x496d45;
  const splatSuffix = options.splatTextureAssetId
    ? `|splat=${options.splatTextureAssetId}@${(options.splatWorldOrigin || [-180, -180]).join(',')}:${options.splatWorldSize ?? 360}`
    : '';
  const layerSigs = norm.map((l) => {
    const def = l.materialId && worldState ? resolveMaterialRecord(worldState, l.materialId) : null;
    return [
      l.materialId || '',
      l.tile,
      l.tint,
      l.heightMin,
      l.heightMax,
      l.slopeMin,
      l.slopeMax,
      l.blendSharpness,
      l.weight,
      l.triplanar ? 1 : 0,
      def ? computeMaterialDefinitionSignature(def) : '__MISSING_MAT__',
    ].join(':');
  });
  return `TB|cap=${maxTextures}|wf=${wireframe}|fc=${fallbackColor}${splatSuffix}|${layerSigs.join('||')}`;
}

function mixHexColors(entries, baseColorHex) {
  if (!entries.length) return new THREE.Color(baseColorHex);
  const accum = new THREE.Color(0x000000);
  const tmp = new THREE.Color();
  const cTint = new THREE.Color();
  for (const e of entries) {
    tmp.set(e.matDef?.color || '#ffffff');
    cTint.set(e.layer.tint || '#ffffff');
    tmp.multiply(cTint);
    accum.add(tmp);
  }
  accum.multiplyScalar(1 / entries.length);
  return accum;
}

/**
 * Builds a Three.js terrain material supporting up to 4 PBR layers with height/slope masking
 * and slope-driven triplanar projection, or falls back cleanly to baseColor.
 */
export async function buildTerrainBlendMaterial({
  layers = [],
  worldState = null,
  textureManager = null,
  renderer = null,
  ownerKey = null,
  baseColor = 0x496d45,
  roughness = 0.88,
  metalness = 0.04,
  wireframe = false,
  splatTextureAssetId = null,
  splatWorldOrigin = [-180, -180],
  splatWorldSize = 360,
} = {}) {
  const norm = normalizeTerrainBlendLayers(layers);
  const matDefs = norm.map((l) => (l.materialId && worldState ? resolveMaterialRecord(worldState, l.materialId) : null));
  const maxTextures = renderer?.capabilities?.maxTextures ?? 16;
  const plan = planTerrainBlendShader({
    layers: norm,
    materialDefs: matDefs,
    maxTextures,
    hasSplatMap: Boolean(splatTextureAssetId),
  });

  if (plan.mode === 'fallback' || plan.mode === 'baseColor') {
    const color = plan.mode === 'baseColor'
      ? mixHexColors(plan.entries, baseColor)
      : new THREE.Color(baseColor);
    const avgRough = plan.entries.length
      ? plan.entries.reduce((s, e) => s + (e.matDef?.roughness ?? roughness), 0) / plan.entries.length
      : roughness;
    const avgMetal = plan.entries.length
      ? plan.entries.reduce((s, e) => s + (e.matDef?.metalness ?? metalness), 0) / plan.entries.length
      : metalness;
    const mat = new THREE.MeshStandardMaterial({
      color,
      roughness: avgRough,
      metalness: avgMetal,
      side: THREE.DoubleSide,
      wireframe: Boolean(wireframe),
    });
    mat.userData = {
      ...(mat.userData || {}),
      terrainBlendMode: plan.mode,
      terrainBlendReason: plan.reason,
      terrainBlendSamplerCount: 0,
      terrainBlendLayerCount: plan.layerCount,
    };
    return mat;
  }

  // Acquire approved textures safely; if a blob is missing, drop that map slot gracefully
  const albedoTextures = [getDummyWhiteTexture(), getDummyWhiteTexture(), getDummyWhiteTexture(), getDummyWhiteTexture()];
  const normalTextures = [getDummyFlatNormalTexture(), getDummyFlatNormalTexture(), getDummyFlatNormalTexture(), getDummyFlatNormalTexture()];
  const hasAlbedoFlag = [0, 0, 0, 0];
  const hasNormalFlag = [0, 0, 0, 0];

  if (textureManager && worldState) {
    await Promise.all(plan.entries.map(async (entry, idx) => {
      if (idx >= MAX_TERRAIN_BLEND_LAYERS) return;
      if (entry.useAlbedo && entry.matDef.maps.albedo?.textureAssetId) {
        const texAsset = worldState.getAsset?.(entry.matDef.maps.albedo.textureAssetId);
        if (texAsset && texAsset.status !== 'missing') {
          try {
            const tex = await textureManager.acquireTexture(texAsset, { ownerKey });
            if (tex) {
              albedoTextures[idx] = tex;
              hasAlbedoFlag[idx] = 1;
            }
          } catch {
            // keep dummy fallback
          }
        }
      }
      if (entry.useNormal && entry.matDef.maps.normal?.textureAssetId) {
        const texAsset = worldState.getAsset?.(entry.matDef.maps.normal.textureAssetId);
        if (texAsset && texAsset.status !== 'missing') {
          try {
            const tex = await textureManager.acquireTexture(texAsset, { ownerKey });
            if (tex) {
              normalTextures[idx] = tex;
              hasNormalFlag[idx] = 1;
            }
          } catch {
            // keep dummy fallback
          }
        }
      }
    }));
  }

  // Acquire splat texture cleanly WITHOUT alpha premultiplication & WITH NoColorSpace
  let splatTexture = getDummyWhiteTexture();
  let ownedSplatTexture = null;
  let splatActive = 0;
  if (plan.useSplatMap && splatTextureAssetId && worldState) {
    const splatAsset = worldState.getAsset?.(splatTextureAssetId);
    if (splatAsset?.hash) {
      try {
        const rec = await getContentBlobFromIDB(splatAsset.hash);
        if (rec?.blob) {
          const bytes = new Uint8Array(await rec.blob.arrayBuffer());
          const decoded = await decodePngRgbaNonPremultiplied(bytes);
          ownedSplatTexture = new THREE.DataTexture(decoded.data, decoded.width, decoded.height, THREE.RGBAFormat);
          ownedSplatTexture.colorSpace = THREE.NoColorSpace;
          ownedSplatTexture.flipY = false;
          ownedSplatTexture.wrapS = THREE.ClampToEdgeWrapping;
          ownedSplatTexture.wrapT = THREE.ClampToEdgeWrapping;
          ownedSplatTexture.magFilter = THREE.LinearFilter;
          ownedSplatTexture.minFilter = THREE.LinearFilter;
          ownedSplatTexture.needsUpdate = true;
          splatTexture = ownedSplatTexture;
          splatActive = 1;
        }
      } catch {
        // Fall back to height/slope if splat asset cannot be decoded
      }
    }
  }

  const anyTextureBound = hasAlbedoFlag.some((v) => v > 0) || hasNormalFlag.some((v) => v > 0);
  if (!anyTextureBound) {
    ownedSplatTexture?.dispose?.();
    const color = mixHexColors(plan.entries, baseColor);
    const mat = new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness,
      side: THREE.DoubleSide,
      wireframe: Boolean(wireframe),
    });
    mat.userData = {
      ...(mat.userData || {}),
      terrainBlendMode: 'baseColor',
      terrainBlendReason: 'no-textures-loaded',
      terrainBlendSamplerCount: 0,
      terrainBlendLayerCount: plan.layerCount,
    };
    return mat;
  }

  const paramsArr = [];
  const metaArr = [];
  const colorArr = [];
  const rmArr = [];
  for (let i = 0; i < MAX_TERRAIN_BLEND_LAYERS; i += 1) {
    const e = plan.entries[i];
    if (!e) {
      paramsArr.push(new THREE.Vector4(-10000, 10000, 0, 90));
      metaArr.push(new THREE.Vector4(8, 4, 1, 0));
      colorArr.push(new THREE.Vector3(1, 1, 1));
      rmArr.push(new THREE.Vector3(roughness, metalness, 1));
    } else {
      const l = e.layer;
      const d = e.matDef;
      paramsArr.push(new THREE.Vector4(l.heightMin, l.heightMax, l.slopeMin, l.slopeMax));
      metaArr.push(new THREE.Vector4(l.tile, l.blendSharpness, l.triplanar ? 1 : 0, l.weight));
      const c = new THREE.Color(d.color || '#ffffff');
      c.multiply(new THREE.Color(l.tint || '#ffffff'));
      colorArr.push(new THREE.Vector3(c.r, c.g, c.b));
      rmArr.push(new THREE.Vector3(d.roughness ?? roughness, d.metalness ?? metalness, d.normalScale ?? 1));
    }
  }

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness,
    metalness,
    side: THREE.DoubleSide,
    wireframe: Boolean(wireframe),
  });

  const activeNormalsCount = hasNormalFlag.reduce((a, b) => a + b, 0);
  const uniforms = {
    uTbLayerCount: { value: plan.layerCount },
    uTbParams: { value: paramsArr },
    uTbMeta: { value: metaArr },
    uTbColor: { value: colorArr },
    uTbRoughMetal: { value: rmArr },
    uTbHasAlbedo: { value: new THREE.Vector4(...hasAlbedoFlag) },
    uTbHasNormal: { value: new THREE.Vector4(...hasNormalFlag) },
    uTbAlbedo0: { value: albedoTextures[0] },
    uTbAlbedo1: { value: albedoTextures[1] },
    uTbAlbedo2: { value: albedoTextures[2] },
    uTbAlbedo3: { value: albedoTextures[3] },
    uTbNormal0: { value: normalTextures[0] },
    uTbNormal1: { value: normalTextures[1] },
    uTbNormal2: { value: normalTextures[2] },
    uTbNormal3: { value: normalTextures[3] },
    uTbUseSplatMap: { value: splatActive },
    uTbSplatOrigin: { value: new THREE.Vector2(splatWorldOrigin?.[0] ?? -180, splatWorldOrigin?.[1] ?? -180) },
    uTbSplatSize: { value: Math.max(1, Number(splatWorldSize) || 360) },
    uTbSplatMap: { value: splatTexture },
  };

  mat.customProgramCacheKey = () => `terrain-blend-v1-n${activeNormalsCount > 0 ? 1 : 0}-s${splatActive}`;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTbWorldPos;
varying vec3 vTbWorldNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 tbWorldPos4 = modelMatrix * vec4(transformed, 1.0);
vTbWorldPos = tbWorldPos4.xyz;
vTbWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTbWorldPos;
varying vec3 vTbWorldNormal;
uniform int uTbLayerCount;
uniform int uTbUseSplatMap;
uniform vec2 uTbSplatOrigin;
uniform float uTbSplatSize;
uniform sampler2D uTbSplatMap;
uniform vec4 uTbParams[4];
uniform vec4 uTbMeta[4];
uniform vec3 uTbColor[4];
uniform vec3 uTbRoughMetal[4];
uniform vec4 uTbHasAlbedo;
uniform vec4 uTbHasNormal;
uniform sampler2D uTbAlbedo0;
uniform sampler2D uTbAlbedo1;
uniform sampler2D uTbAlbedo2;
uniform sampler2D uTbAlbedo3;
uniform sampler2D uTbNormal0;
uniform sampler2D uTbNormal1;
uniform sampler2D uTbNormal2;
uniform sampler2D uTbNormal3;

float tbSmoothRange(float val, float minV, float maxV, float edgeW) {
  float lo = 1.0;
  if (minV > -9990.0) {
    lo = smoothstep(minV - edgeW, minV, val);
  }
  float hi = 1.0;
  if (maxV < 9990.0) {
    hi = smoothstep(maxV + edgeW, maxV, val);
  }
  return lo * hi;
}

vec3 tbSampleTriplanarColor(sampler2D tex, vec3 wPos, vec3 wNorm, float tileSize, float triEnabled) {
  float invTile = 1.0 / max(tileSize, 0.25);
  vec2 uvXZ = wPos.xz * invTile;
  vec3 cXZ = texture2D(tex, uvXZ).rgb;
  vec3 an = abs(wNorm);
  if (triEnabled < 0.5 || an.y >= 0.78) {
    return cXZ;
  }
  float steepT = clamp((0.78 - an.y) / 0.25, 0.0, 1.0);
  vec3 weights = pow(an, vec3(4.0));
  weights.x *= steepT;
  weights.z *= steepT;
  float sumW = max(weights.x + weights.y + weights.z, 1e-4);
  weights /= sumW;
  vec3 cZY = texture2D(tex, wPos.zy * invTile).rgb;
  vec3 cXY = texture2D(tex, wPos.xy * invTile).rgb;
  return cZY * weights.x + cXZ * weights.y + cXY * weights.z;
}

vec3 tbSampleTriplanarWorldNormal(sampler2D tex, vec3 wPos, vec3 wNorm, float tileSize, float triEnabled, float nScale) {
  float invTile = 1.0 / max(tileSize, 0.25);
  vec3 tXZ = texture2D(tex, wPos.xz * invTile).xyz * 2.0 - 1.0;
  tXZ.xy *= nScale;
  vec3 nXZ = vec3(tXZ.x + wNorm.x, wNorm.y, tXZ.y + wNorm.z);
  vec3 an = abs(wNorm);
  if (triEnabled < 0.5 || an.y >= 0.78) {
    return normalize(nXZ);
  }
  float steepT = clamp((0.78 - an.y) / 0.25, 0.0, 1.0);
  vec3 weights = pow(an, vec3(4.0));
  weights.x *= steepT;
  weights.z *= steepT;
  float sumW = max(weights.x + weights.y + weights.z, 1e-4);
  weights /= sumW;
  vec3 tZY = texture2D(tex, wPos.zy * invTile).xyz * 2.0 - 1.0;
  tZY.xy *= nScale;
  vec3 nZY = vec3(wNorm.x, tZY.y + wNorm.y, tZY.x + wNorm.z);
  vec3 tXY = texture2D(tex, wPos.xy * invTile).xyz * 2.0 - 1.0;
  tXY.xy *= nScale;
  vec3 nXY = vec3(tXY.x + wNorm.x, tXY.y + wNorm.y, wNorm.z);
  return normalize(nZY * weights.x + nXZ * weights.y + nXY * weights.z);
}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
vec3 tbN = normalize(vTbWorldNormal);
float tbHeight = vTbWorldPos.y;
float tbSlopeDeg = acos(clamp(abs(tbN.y), 0.0, 1.0)) * 57.2957795;

float tbW0 = 0.0;
float tbW1 = 0.0;
float tbW2 = 0.0;
float tbW3 = 0.0;

if (uTbUseSplatMap > 0) {
  vec2 splatUv = clamp((vTbWorldPos.xz - uTbSplatOrigin) / max(uTbSplatSize, 1.0), 0.0, 1.0);
  vec4 sw = texture2D(uTbSplatMap, splatUv);
  tbW0 = uTbLayerCount > 0 ? sw.r : 0.0;
  tbW1 = uTbLayerCount > 1 ? sw.g : 0.0;
  tbW2 = uTbLayerCount > 2 ? sw.b : 0.0;
  tbW3 = uTbLayerCount > 3 ? sw.a : 0.0;
} else {
  if (uTbLayerCount > 0) {
    float hB = max(1.5, 20.0 / uTbMeta[0].y);
    float sB = max(2.0, 24.0 / uTbMeta[0].y);
    float r0 = tbSmoothRange(tbHeight, uTbParams[0].x, uTbParams[0].y, hB) * tbSmoothRange(tbSlopeDeg, uTbParams[0].z, uTbParams[0].w, sB) * uTbMeta[0].w;
    tbW0 = pow(max(0.0, r0), min(4.0, uTbMeta[0].y * 0.45));
  }
  if (uTbLayerCount > 1) {
    float hB = max(1.5, 20.0 / uTbMeta[1].y);
    float sB = max(2.0, 24.0 / uTbMeta[1].y);
    float r1 = tbSmoothRange(tbHeight, uTbParams[1].x, uTbParams[1].y, hB) * tbSmoothRange(tbSlopeDeg, uTbParams[1].z, uTbParams[1].w, sB) * uTbMeta[1].w;
    tbW1 = pow(max(0.0, r1), min(4.0, uTbMeta[1].y * 0.45));
  }
  if (uTbLayerCount > 2) {
    float hB = max(1.5, 20.0 / uTbMeta[2].y);
    float sB = max(2.0, 24.0 / uTbMeta[2].y);
    float r2 = tbSmoothRange(tbHeight, uTbParams[2].x, uTbParams[2].y, hB) * tbSmoothRange(tbSlopeDeg, uTbParams[2].z, uTbParams[2].w, sB) * uTbMeta[2].w;
    tbW2 = pow(max(0.0, r2), min(4.0, uTbMeta[2].y * 0.45));
  }
  if (uTbLayerCount > 3) {
    float hB = max(1.5, 20.0 / uTbMeta[3].y);
    float sB = max(2.0, 24.0 / uTbMeta[3].y);
    float r3 = tbSmoothRange(tbHeight, uTbParams[3].x, uTbParams[3].y, hB) * tbSmoothRange(tbSlopeDeg, uTbParams[3].z, uTbParams[3].w, sB) * uTbMeta[3].w;
    tbW3 = pow(max(0.0, r3), min(4.0, uTbMeta[3].y * 0.45));
  }
}

float tbTotalW = tbW0 + tbW1 + tbW2 + tbW3;
if (tbTotalW <= 1e-5) {
  tbW0 = 1.0; tbW1 = 0.0; tbW2 = 0.0; tbW3 = 0.0;
} else {
  float invW = 1.0 / tbTotalW;
  tbW0 *= invW; tbW1 *= invW; tbW2 *= invW; tbW3 *= invW;
}

vec3 tbAccumColor = vec3(0.0);
if (tbW0 > 1e-4) {
  vec3 c0 = uTbHasAlbedo.x > 0.5 ? tbSampleTriplanarColor(uTbAlbedo0, vTbWorldPos, tbN, uTbMeta[0].x, uTbMeta[0].z) : vec3(1.0);
  tbAccumColor += c0 * uTbColor[0] * tbW0;
}
if (tbW1 > 1e-4) {
  vec3 c1 = uTbHasAlbedo.y > 0.5 ? tbSampleTriplanarColor(uTbAlbedo1, vTbWorldPos, tbN, uTbMeta[1].x, uTbMeta[1].z) : vec3(1.0);
  tbAccumColor += c1 * uTbColor[1] * tbW1;
}
if (tbW2 > 1e-4) {
  vec3 c2 = uTbHasAlbedo.z > 0.5 ? tbSampleTriplanarColor(uTbAlbedo2, vTbWorldPos, tbN, uTbMeta[2].x, uTbMeta[2].z) : vec3(1.0);
  tbAccumColor += c2 * uTbColor[2] * tbW2;
}
if (tbW3 > 1e-4) {
  vec3 c3 = uTbHasAlbedo.w > 0.5 ? tbSampleTriplanarColor(uTbAlbedo3, vTbWorldPos, tbN, uTbMeta[3].x, uTbMeta[3].z) : vec3(1.0);
  tbAccumColor += c3 * uTbColor[3] * tbW3;
}
diffuseColor.rgb = tbAccumColor;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = clamp(
  uTbRoughMetal[0].x * tbW0 + uTbRoughMetal[1].x * tbW1 + uTbRoughMetal[2].x * tbW2 + uTbRoughMetal[3].x * tbW3,
  0.04, 1.0
);`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
metalnessFactor = clamp(
  uTbRoughMetal[0].y * tbW0 + uTbRoughMetal[1].y * tbW1 + uTbRoughMetal[2].y * tbW2 + uTbRoughMetal[3].y * tbW3,
  0.0, 1.0
);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
if (uTbHasNormal.x + uTbHasNormal.y + uTbHasNormal.z + uTbHasNormal.w > 0.5) {
  vec3 tbAccumWN = vec3(0.0);
  if (tbW0 > 1e-4) {
    tbAccumWN += (uTbHasNormal.x > 0.5 ? tbSampleTriplanarWorldNormal(uTbNormal0, vTbWorldPos, tbN, uTbMeta[0].x, uTbMeta[0].z, uTbRoughMetal[0].z) : tbN) * tbW0;
  }
  if (tbW1 > 1e-4) {
    tbAccumWN += (uTbHasNormal.y > 0.5 ? tbSampleTriplanarWorldNormal(uTbNormal1, vTbWorldPos, tbN, uTbMeta[1].x, uTbMeta[1].z, uTbRoughMetal[1].z) : tbN) * tbW1;
  }
  if (tbW2 > 1e-4) {
    tbAccumWN += (uTbHasNormal.z > 0.5 ? tbSampleTriplanarWorldNormal(uTbNormal2, vTbWorldPos, tbN, uTbMeta[2].x, uTbMeta[2].z, uTbRoughMetal[2].z) : tbN) * tbW2;
  }
  if (tbW3 > 1e-4) {
    tbAccumWN += (uTbHasNormal.w > 0.5 ? tbSampleTriplanarWorldNormal(uTbNormal3, vTbWorldPos, tbN, uTbMeta[3].x, uTbMeta[3].z, uTbRoughMetal[3].z) : tbN) * tbW3;
  }
  if (length(tbAccumWN) > 1e-4) {
    normal = normalize((viewMatrix * vec4(normalize(tbAccumWN), 0.0)).xyz);
    #ifdef DOUBLE_SIDED
      normal = normal * faceDirection;
    #endif
  }
}`
      );
  };

  mat.userData = {
    ...(mat.userData || {}),
    terrainBlendMode: plan.mode,
    terrainBlendReason: plan.reason,
    terrainBlendSamplerCount: hasAlbedoFlag.reduce((a, b) => a + b, 0) + activeNormalsCount + splatActive,
    terrainBlendLayerCount: plan.layerCount,
    terrainUseSplatMap: Boolean(splatActive),
    _ownedSplatTexture: ownedSplatTexture,
  };
  mat.needsUpdate = true;
  return mat;
}

export function disposeTerrainBlendMaterial(mat) {
  if (!mat) return;
  mat.userData?._ownedSplatTexture?.dispose?.();
  if (mat.userData) mat.userData._ownedSplatTexture = null;
  mat.dispose?.();
}
