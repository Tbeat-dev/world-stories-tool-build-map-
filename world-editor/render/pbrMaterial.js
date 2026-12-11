/**
 * PBR Material Schema, Signature & Three.js Compiler (IMP-E1)
 * - Normalizes PBR Material Asset & legacy WorldState._materials definitions.
 * - Compiles MeshStandardMaterial with ref-counted textures via TextureResourceManager.
 * - Preserves legacy monochrome compatibility (color, roughness, metalness) and glTF ORM channel rules.
 */

import * as THREE from 'three';

export const PBR_ALPHA_MODES = ['OPAQUE', 'MASK', 'BLEND'];
export const PBR_MAP_SLOTS = ['albedo', 'normal', 'roughness', 'metalness', 'ao', 'emissive', 'opacity'];

function clamp01(val, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function clampRange(val, min, max, fallback) {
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

export function normalizeMapRef(ref) {
  if (!ref) return null;
  if (typeof ref === 'string') {
    const clean = ref.trim();
    return clean ? { textureAssetId: clean, texCoord: 0 } : null;
  }
  if (typeof ref !== 'object' || typeof ref.textureAssetId !== 'string' || !ref.textureAssetId.trim()) {
    return null;
  }
  const out = {
    textureAssetId: ref.textureAssetId.trim(),
    texCoord: Number.isInteger(ref.texCoord) && ref.texCoord >= 0 ? ref.texCoord : 0,
  };
  if (['R', 'G', 'B', 'A'].includes(ref.channel)) out.channel = ref.channel;
  if (ref.transform && typeof ref.transform === 'object') {
    const offset = Array.isArray(ref.transform.offset) ? [Number(ref.transform.offset[0]) || 0, Number(ref.transform.offset[1]) || 0] : [0, 0];
    const scale = Array.isArray(ref.transform.scale) ? [Number(ref.transform.scale[0]) || 1, Number(ref.transform.scale[1]) || 1] : [1, 1];
    const rotation = Number.isFinite(Number(ref.transform.rotation)) ? Number(ref.transform.rotation) : 0;
    out.transform = { offset, scale, rotation };
  }
  if (Number.isFinite(Number(ref.scale))) out.scale = Number(ref.scale);
  if (Number.isFinite(Number(ref.strength))) out.strength = clamp01(ref.strength, 1);
  return out;
}

export function normalizePbrMaterialParams(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const srcMaps = src.maps && typeof src.maps === 'object' ? src.maps : {};
  const maps = {};
  for (const slot of PBR_MAP_SLOTS) {
    maps[slot] = normalizeMapRef(srcMaps[slot]);
  }
  const alphaMode = PBR_ALPHA_MODES.includes(src.alphaMode) ? src.alphaMode : 'OPAQUE';
  const rawTile = Array.isArray(src.uvTile) && src.uvTile.length >= 2 ? src.uvTile : [1, 1];
  const rawOff = Array.isArray(src.uvOffset) && src.uvOffset.length >= 2 ? src.uvOffset : [0, 0];
  return {
    ...(typeof src.materialId === 'string' && src.materialId ? { materialId: src.materialId } : {}),
    ...(typeof src.assetId === 'string' && src.assetId ? { assetId: src.assetId } : {}),
    name: typeof src.name === 'string' && src.name.trim() ? src.name.trim() : 'Material',
    color: normalizeHexColor(src.color ?? src.albedoTint, '#ffffff'),
    roughness: clamp01(src.roughness, 0.6),
    metalness: clamp01(src.metalness, 0.1),
    opacity: clamp01(src.opacity, 1),
    alphaMode,
    alphaCutoff: clamp01(src.alphaCutoff, 0.5),
    doubleSided: Boolean(src.doubleSided),
    emissiveColor: normalizeHexColor(src.emissiveColor, '#000000'),
    emissiveIntensity: clampRange(src.emissiveIntensity, 0, 20, 0),
    normalScale: clampRange(src.normalScale, -5, 5, 1),
    aoIntensity: clampRange(src.aoIntensity, 0, 2, 1),
    uvTile: [
      clampRange(rawTile[0], 0.01, 256, 1),
      clampRange(rawTile[1], 0.01, 256, 1),
    ],
    uvOffset: [
      clampRange(rawOff[0], -100, 100, 0),
      clampRange(rawOff[1], -100, 100, 0),
    ],
    uvRotation: clampRange(src.uvRotation, -360, 360, 0),
    maps,
  };
}

export function resolveMaterialRecord(worldState, idOrAssetId) {
  if (!worldState || !idOrAssetId) return null;
  const direct = worldState.getMaterial?.(idOrAssetId);
  const asset = worldState.getAsset?.(idOrAssetId) || (direct?.assetId ? worldState.getAsset?.(direct.assetId) : null);
  if (direct && asset?.type === 'material' && asset.materialParams) {
    return normalizePbrMaterialParams({
      ...direct,
      ...asset.materialParams,
      materialId: direct.materialId,
      assetId: asset.assetId,
      name: direct.name || asset.name,
    });
  }
  if (direct) {
    return normalizePbrMaterialParams(direct);
  }
  if (asset?.type === 'material') {
    return normalizePbrMaterialParams({
      ...(asset.materialParams || {}),
      materialId: asset.materialId || asset.assetId,
      assetId: asset.assetId,
      name: asset.name,
    });
  }
  return null;
}

export function computeMaterialDefinitionSignature(matDef) {
  if (!matDef) return '__NONE__';
  const norm = normalizePbrMaterialParams(matDef);
  const mapSig = PBR_MAP_SLOTS.map((slot) => {
    const m = norm.maps[slot];
    if (!m) return '';
    return `${slot}:${m.textureAssetId}:${m.channel || ''}:${m.texCoord || 0}:${JSON.stringify(m.transform || null)}`;
  }).join(';');
  return [
    norm.materialId || '',
    norm.color,
    norm.roughness,
    norm.metalness,
    norm.opacity,
    norm.alphaMode,
    norm.alphaCutoff,
    norm.doubleSided ? 1 : 0,
    norm.emissiveColor,
    norm.emissiveIntensity,
    norm.normalScale,
    norm.aoIntensity,
    norm.uvTile.join(','),
    norm.uvOffset.join(','),
    norm.uvRotation,
    mapSig,
  ].join('|');
}

/**
 * Resolves effective material override signature for a Scene Object (whole materialRef or per-slot overrides).
 */
export function resolveObjectSlotSignature(obj, asset, worldState) {
  if (!obj) return '__DEFAULT__';
  if (obj.materialRef) {
    const def = resolveMaterialRecord(worldState, obj.materialRef);
    return def ? `ALL:${computeMaterialDefinitionSignature(def)}` : '__DEFAULT__';
  }
  const instSlots = obj.materialSlots && typeof obj.materialSlots === 'object' ? obj.materialSlots : null;
  const assetSlots = Array.isArray(asset?.materialSlots) ? asset.materialSlots : null;
  if (!instSlots && !assetSlots) return '__DEFAULT__';

  const slotEntries = [];
  const maxIdx = Math.max(
    assetSlots ? assetSlots.length - 1 : -1,
    ...(instSlots ? Object.keys(instSlots).map((k) => Number(k)).filter(Number.isInteger) : [-1])
  );
  for (let i = 0; i <= maxIdx; i += 1) {
    const overrideId = instSlots?.[i] ?? instSlots?.[String(i)] ?? assetSlots?.[i]?.materialId ?? assetSlots?.[i]?.materialAssetId ?? null;
    if (!overrideId) continue;
    const def = resolveMaterialRecord(worldState, overrideId);
    if (def) slotEntries.push(`${i}=${computeMaterialDefinitionSignature(def)}`);
  }
  return slotEntries.length > 0 ? `SLOTS:${slotEntries.join('||')}` : '__DEFAULT__';
}

export function ensureUv1ForAo(geometry) {
  if (!geometry || !geometry.attributes) return;
  if (geometry.attributes.uv && !geometry.attributes.uv1) {
    geometry.setAttribute('uv1', geometry.attributes.uv);
  }
}

function applyUvTransformToTexture(tex, mapRef, matDef) {
  if (!tex) return tex;
  const tileX = Number(matDef?.uvTile?.[0]) || 1;
  const tileY = Number(matDef?.uvTile?.[1]) || 1;
  const offX = Number(matDef?.uvOffset?.[0]) || 0;
  const offY = Number(matDef?.uvOffset?.[1]) || 0;
  const rotDeg = Number(matDef?.uvRotation) || 0;
  const khr = mapRef?.transform;

  const repX = tileX * (khr?.scale?.[0] ?? 1);
  const repY = tileY * (khr?.scale?.[1] ?? 1);
  const oX = offX + (khr?.offset?.[0] ?? 0);
  const oY = offY + (khr?.offset?.[1] ?? 0);
  const rotRad = (rotDeg * Math.PI) / 180 + (khr?.rotation ?? 0);

  if (repX === 1 && repY === 1 && oX === 0 && oY === 0 && rotRad === 0) {
    return tex;
  }
  const cloned = tex.clone();
  cloned.repeat.set(repX, repY);
  cloned.offset.set(oX, oY);
  cloned.rotation = rotRad;
  cloned.center.set(0.5, 0.5);
  cloned.needsUpdate = true;
  return cloned;
}

/**
 * Builds or hydrates a THREE.MeshStandardMaterial from a normalized PBR Material definition.
 * Releases any previously acquired TextureResourceManager owner cleanly when re-building.
 */
export async function buildThreePbrMaterial({
  matDef,
  worldState,
  textureManager = null,
  ownerKey = null,
  baseMaterial = null,
  wireframe = false,
  tintVertexColors = false,
  baseTileOverride = null,
  baseRotationDegOverride = null,
} = {}) {
  const norm = normalizePbrMaterialParams(matDef || {});
  if (baseTileOverride && Array.isArray(baseTileOverride)) {
    norm.uvTile = [baseTileOverride[0], baseTileOverride[1]];
  }
  if (Number.isFinite(baseRotationDegOverride)) {
    norm.uvRotation = baseRotationDegOverride;
  }

  const mat = typeof baseMaterial?.clone === 'function'
    ? baseMaterial.clone()
    : new THREE.MeshStandardMaterial();

  mat.color.set(norm.color || '#ffffff');
  mat.roughness = norm.roughness;
  mat.metalness = norm.metalness;
  mat.opacity = norm.opacity;
  mat.transparent = norm.alphaMode === 'BLEND' || norm.opacity < 0.999;
  mat.alphaTest = norm.alphaMode === 'MASK' ? norm.alphaCutoff : 0;
  mat.side = norm.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
  if (mat.emissive) mat.emissive.set(norm.emissiveColor || '#000000');
  mat.emissiveIntensity = norm.emissiveIntensity;
  if (mat.normalScale) mat.normalScale.set(norm.normalScale, norm.normalScale);
  mat.aoMapIntensity = norm.aoIntensity;
  mat.vertexColors = Boolean(tintVertexColors);
  mat.wireframe = Boolean(wireframe);

  // Clear inherited maps unless explicitly supplied by PBR asset or if keeping baseMaterial without override maps
  const hasAnyMap = Object.values(norm.maps).some(Boolean);
  if (hasAnyMap) {
    mat.map = null;
    mat.normalMap = null;
    mat.roughnessMap = null;
    mat.metalnessMap = null;
    mat.aoMap = null;
    mat.emissiveMap = null;
    mat.alphaMap = null;
  }

  const clonedTransformTextures = [];

  if (textureManager && worldState) {
    const loadSlot = async (slotName) => {
      const ref = norm.maps[slotName];
      if (!ref?.textureAssetId) return null;
      const texAsset = worldState.getAsset?.(ref.textureAssetId);
      if (!texAsset || texAsset.status === 'missing') return null;
      try {
        const tex = await textureManager.acquireTexture(texAsset, { ownerKey });
        const finalTex = applyUvTransformToTexture(tex, ref, norm);
        if (finalTex && finalTex !== tex) clonedTransformTextures.push(finalTex);
        return { tex: finalTex, ref };
      } catch {
        return null;
      }
    };

    const [albedo, normal, roughness, metalness, ao, emissive, opacity] = await Promise.all([
      loadSlot('albedo'),
      loadSlot('normal'),
      loadSlot('roughness'),
      loadSlot('metalness'),
      loadSlot('ao'),
      loadSlot('emissive'),
      loadSlot('opacity'),
    ]);

    if (albedo?.tex) {
      mat.map = albedo.tex;
      if (norm.alphaMode === 'MASK' && albedo.tex.userData?.textureParams?.alphaIsTransparency) {
        mat.alphaTest = Math.max(0.05, norm.alphaCutoff || 0.5);
      }
    }
    if (normal?.tex) {
      mat.normalMap = normal.tex;
      mat.normalScale?.set(norm.normalScale, norm.normalScale);
    }
    if (roughness?.tex) mat.roughnessMap = roughness.tex;
    if (metalness?.tex) mat.metalnessMap = metalness.tex;
    if (ao?.tex) mat.aoMap = ao.tex;
    if (emissive?.tex) {
      mat.emissiveMap = emissive.tex;
      if (mat.emissive && norm.emissiveColor === '#000000') {
        mat.emissive.set('#ffffff');
        mat.emissiveIntensity = Math.max(1, norm.emissiveIntensity);
      }
    }
    if (opacity?.tex) {
      mat.alphaMap = opacity.tex;
      mat.transparent = true;
    }
  }

  mat.userData = {
    ...(mat.userData || {}),
    pbrMaterialId: norm.materialId || norm.assetId || null,
    _clonedTransformTextures: clonedTransformTextures,
  };
  mat.needsUpdate = true;
  return mat;
}

export function disposeCompiledPbrMaterial(mat) {
  if (!mat) return;
  const clones = mat.userData?._clonedTransformTextures || [];
  for (const t of clones) {
    t?.dispose?.();
  }
  mat.dispose?.();
}
