import * as THREE from 'three';
import { getContentBlobFromIDB } from '../storage.js';
import {
  estimateTextureGpuBytes,
  normalizeTextureSettings,
  textureColorSpace,
} from '../importers/texture.js';

const WRAP_MODES = {
  repeat: THREE.RepeatWrapping,
  clamp: THREE.ClampToEdgeWrapping,
  mirror: THREE.MirroredRepeatWrapping,
};

export function computeTargetDimensions(width, height, maxSize = 4096) {
  const srcW = Math.max(1, Math.round(Number(width) || 1));
  const srcH = Math.max(1, Math.round(Number(height) || 1));
  const limit = Math.max(16, Math.min(8192, Math.round(Number(maxSize) || 4096)));
  const scale = Math.min(1, limit / Math.max(srcW, srcH));
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
    downscaled: scale < 1,
  };
}

export function invertNormalGreenChannel(pixelData) {
  if (!pixelData) return pixelData;
  for (let i = 0; i < pixelData.length; i += 4) {
    pixelData[i + 1] = 255 - pixelData[i + 1];
  }
  return pixelData;
}

export function resolveThreeTextureParams(assetOrSettings = {}, maxGpuAnisotropy = 16) {
  const isAsset = Boolean(assetOrSettings && typeof assetOrSettings === 'object' && ('assetId' in assetOrSettings || 'importSettings' in assetOrSettings));
  const rawSettings = isAsset ? (assetOrSettings.importSettings || {}) : (assetOrSettings || {});
  const fallbackUsage = isAsset ? (assetOrSettings.usage || 'Auto') : (rawSettings.usage || 'Auto');
  const settings = normalizeTextureSettings(
    {
      ...rawSettings,
      usage: rawSettings.usage && rawSettings.usage !== 'Auto' ? rawSettings.usage : fallbackUsage,
    },
    fallbackUsage
  );
  const usage = settings.usage;
  const colorSpaceName = textureColorSpace(usage);
  const colorSpace = colorSpaceName === 'srgb' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  const wrapS = WRAP_MODES[settings.wrap] ?? THREE.RepeatWrapping;
  const wrapT = wrapS;
  const generateMipmaps = Boolean(settings.generateMipmaps);
  const filter = settings.filter;
  const magFilter = filter === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter;
  const minFilter = generateMipmaps
    ? (filter === 'nearest' ? THREE.NearestMipmapNearestFilter : THREE.LinearMipmapLinearFilter)
    : (filter === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter);
  const gpuCap = Math.max(1, Number(maxGpuAnisotropy) || 1);
  const anisotropy = Math.max(1, Math.min(gpuCap, settings.anisotropy));
  const flipY = Boolean(settings.flipY);
  const premultiplyAlpha = Boolean(settings.premultiplyAlpha);
  const flipGreen = Boolean(settings.flipGreen) && usage === 'Normal';
  const alphaIsTransparency = Boolean(settings.alphaIsTransparency);
  const maxSize = settings.maxSize;
  const signature = [
    usage,
    maxSize,
    flipY ? 1 : 0,
    generateMipmaps ? 1 : 0,
    settings.wrap,
    filter,
    anisotropy,
    premultiplyAlpha ? 1 : 0,
    flipGreen ? 1 : 0,
    alphaIsTransparency ? 1 : 0,
  ].join('|');

  return {
    usage,
    colorSpaceName,
    colorSpace,
    wrap: settings.wrap,
    wrapS,
    wrapT,
    filter,
    generateMipmaps,
    magFilter,
    minFilter,
    anisotropy,
    flipY,
    premultiplyAlpha,
    flipGreen,
    alphaIsTransparency,
    maxSize,
    signature,
  };
}

export function applyTextureSettingsToThreeTexture(texture, assetOrSettings = {}, {
  renderer = null,
  maxAnisotropy = null,
  flipYOverride = undefined,
} = {}) {
  if (!texture) return null;
  const gpuMax = maxAnisotropy ?? renderer?.capabilities?.getMaxAnisotropy?.() ?? 16;
  const params = resolveThreeTextureParams(assetOrSettings, gpuMax);
  texture.colorSpace = params.colorSpace;
  texture.wrapS = params.wrapS;
  texture.wrapT = params.wrapT;
  texture.generateMipmaps = params.generateMipmaps;
  texture.magFilter = params.magFilter;
  texture.minFilter = params.minFilter;
  texture.anisotropy = params.anisotropy;
  texture.flipY = flipYOverride !== undefined ? Boolean(flipYOverride) : params.flipY;
  texture.premultiplyAlpha = params.premultiplyAlpha;
  texture.userData = {
    ...(texture.userData || {}),
    textureParams: params,
  };
  texture.needsUpdate = true;
  return params;
}

export function buildProcessedTextureCanvas({
  source,
  width,
  height,
  settings = {},
  usage = 'Auto',
  tintHex = null,
}) {
  const params = resolveThreeTextureParams({ usage, importSettings: { ...settings, usage } });
  const srcW = width || source?.width || 1;
  const srcH = height || source?.height || 1;
  const dims = computeTargetDimensions(srcW, srcH, params.maxSize);
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: Boolean(params.flipGreen || tintHex) });
  ctx.drawImage(source, 0, 0, dims.width, dims.height);

  const needsPixelPass = params.flipGreen || (tintHex && /^#[0-9a-fA-F]{6}$/.test(tintHex) && tintHex.toLowerCase() !== '#ffffff');
  if (needsPixelPass) {
    const image = ctx.getImageData(0, 0, dims.width, dims.height);
    if (params.flipGreen) {
      invertNormalGreenChannel(image.data);
    }
    if (tintHex && /^#[0-9a-fA-F]{6}$/.test(tintHex) && tintHex.toLowerCase() !== '#ffffff') {
      const tr = parseInt(tintHex.slice(1, 3), 16) / 255;
      const tg = parseInt(tintHex.slice(3, 5), 16) / 255;
      const tb = parseInt(tintHex.slice(5, 7), 16) / 255;
      for (let i = 0; i < image.data.length; i += 4) {
        image.data[i] = Math.round(image.data[i] * tr);
        image.data[i + 1] = Math.round(image.data[i + 1] * tg);
        image.data[i + 2] = Math.round(image.data[i + 2] * tb);
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  return {
    canvas,
    width: dims.width,
    height: dims.height,
    sourceWidth: srcW,
    sourceHeight: srcH,
    estimatedGpuBytes: estimateTextureGpuBytes({
      width: dims.width,
      height: dims.height,
      generateMipmaps: params.generateMipmaps,
    }),
  };
}

export class TextureResourceManager {
  constructor({
    renderer = null,
    getAsset = null,
    maxIdleBytes = 128 * 1024 * 1024,
    maxIdleEntries = 24,
    onTextureUpdated = null,
  } = {}) {
    this.renderer = renderer;
    this.getAsset = getAsset;
    this.maxIdleBytes = maxIdleBytes;
    this.maxIdleEntries = maxIdleEntries;
    this.onTextureUpdated = onTextureUpdated;
    this._entries = new Map(); // cacheKey -> { cacheKey, assetId, hash, texture, owners: Set, bytes, lastUsed, params }
    this._ownerKeys = new Map(); // ownerKey -> Set<cacheKey>
    this._pending = new Map(); // cacheKey -> Promise<THREE.Texture>
  }

  setRenderer(renderer) {
    this.renderer = renderer || this.renderer;
  }

  _maxGpuAnisotropy() {
    return this.renderer?.capabilities?.getMaxAnisotropy?.() ?? 16;
  }

  _cacheKey(asset, { mapping = THREE.UVMapping, tintHex = null, flipYOverride = undefined } = {}) {
    const params = resolveThreeTextureParams(asset, this._maxGpuAnisotropy());
    const fy = flipYOverride !== undefined ? (flipYOverride ? 1 : 0) : (params.flipY ? 1 : 0);
    return `${asset.assetId || asset.hash}|${asset.hash || ''}|${mapping}|${tintHex || ''}|${fy}|${params.signature}`;
  }

  _touch(entry) {
    entry.lastUsed = Date.now();
  }

  _evictIdleLru() {
    const idle = [...this._entries.values()]
      .filter((entry) => entry.owners.size === 0)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    let idleBytes = idle.reduce((sum, entry) => sum + entry.bytes, 0);
    let idleCount = idle.length;
    for (const entry of idle) {
      if (idleBytes <= this.maxIdleBytes && idleCount <= this.maxIdleEntries) break;
      this._disposeEntry(entry);
      idleBytes -= entry.bytes;
      idleCount -= 1;
    }
  }

  _disposeEntry(entry) {
    if (!entry) return;
    this._entries.delete(entry.cacheKey);
    try {
      entry.texture.image?.close?.();
    } catch {
      // Ignore close failure on canvas
    }
    entry.texture?.dispose?.();
  }

  async _decodeAssetTexture(asset, { mapping = THREE.UVMapping, tintHex = null, flipYOverride = undefined } = {}) {
    if (!asset?.hash) throw new Error(`Texture "${asset?.name || asset?.assetId}" thiếu hash blob.`);
    const record = await getContentBlobFromIDB(asset.hash);
    if (!record?.blob) throw new Error(`Thiếu dữ liệu texture "${asset.name || asset.assetId}" trong IndexedDB.`);
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
      throw new Error('Trình duyệt không hỗ trợ giải mã texture canvas.');
    }
    const bitmap = await createImageBitmap(record.blob);
    try {
      const processed = buildProcessedTextureCanvas({
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        settings: asset.importSettings,
        usage: asset.usage,
        tintHex,
      });
      const texture = new THREE.CanvasTexture(processed.canvas);
      texture.mapping = mapping;
      const params = applyTextureSettingsToThreeTexture(texture, asset, {
        renderer: this.renderer,
        maxAnisotropy: this._maxGpuAnisotropy(),
        flipYOverride,
      });
      texture.userData = {
        ...(texture.userData || {}),
        assetId: asset.assetId,
        hash: asset.hash,
        width: processed.width,
        height: processed.height,
        sourceWidth: processed.sourceWidth,
        sourceHeight: processed.sourceHeight,
        estimatedGpuBytes: processed.estimatedGpuBytes,
        textureParams: params,
      };
      return {
        texture,
        bytes: processed.estimatedGpuBytes,
        params,
        width: processed.width,
        height: processed.height,
      };
    } finally {
      bitmap.close?.();
    }
  }

  async acquireTexture(assetOrId, {
    ownerKey = null,
    mapping = THREE.UVMapping,
    tintHex = null,
    flipYOverride = undefined,
  } = {}) {
    const asset = typeof assetOrId === 'string' ? this.getAsset?.(assetOrId) : assetOrId;
    if (!asset) return null;
    const cacheKey = this._cacheKey(asset, { mapping, tintHex, flipYOverride });

    const bindOwner = (entry) => {
      this._touch(entry);
      if (ownerKey) {
        entry.owners.add(ownerKey);
        if (!this._ownerKeys.has(ownerKey)) this._ownerKeys.set(ownerKey, new Set());
        this._ownerKeys.get(ownerKey).add(cacheKey);
      }
      return entry.texture;
    };

    const existing = this._entries.get(cacheKey);
    if (existing) return bindOwner(existing);

    let promise = this._pending.get(cacheKey);
    if (!promise) {
      promise = this._decodeAssetTexture(asset, { mapping, tintHex, flipYOverride })
        .then((built) => {
          const entry = {
            cacheKey,
            assetId: asset.assetId,
            hash: asset.hash,
            texture: built.texture,
            bytes: built.bytes,
            params: built.params,
            width: built.width,
            height: built.height,
            owners: new Set(),
            lastUsed: Date.now(),
          };
          this._entries.set(cacheKey, entry);
          this._evictIdleLru();
          return entry;
        })
        .finally(() => {
          this._pending.delete(cacheKey);
        });
      this._pending.set(cacheKey, promise);
    }

    const entry = await promise;
    return bindOwner(entry);
  }

  releaseOwner(ownerKey) {
    if (!ownerKey) return;
    const keys = this._ownerKeys.get(ownerKey);
    if (!keys) return;
    for (const cacheKey of keys) {
      const entry = this._entries.get(cacheKey);
      if (entry) {
        entry.owners.delete(ownerKey);
        this._touch(entry);
      }
    }
    this._ownerKeys.delete(ownerKey);
    this._evictIdleLru();
  }

  invalidateAsset(assetId) {
    for (const [cacheKey, entry] of [...this._entries.entries()]) {
      if (entry.assetId !== assetId) continue;
      for (const owner of entry.owners) {
        this._ownerKeys.get(owner)?.delete(cacheKey);
      }
      this._disposeEntry(entry);
    }
  }

  async refreshAsset(assetOrId) {
    const asset = typeof assetOrId === 'string' ? this.getAsset?.(assetOrId) : assetOrId;
    if (!asset?.assetId) return false;
    const matching = [...this._entries.values()].filter((entry) => entry.assetId === asset.assetId);
    if (matching.length === 0) return false;
    const nextParams = resolveThreeTextureParams(asset, this._maxGpuAnisotropy());
    for (const entry of matching) {
      const needPixelRebuild =
        entry.params.maxSize !== nextParams.maxSize ||
        entry.params.flipGreen !== nextParams.flipGreen;
      if (!needPixelRebuild) {
        applyTextureSettingsToThreeTexture(entry.texture, asset, {
          renderer: this.renderer,
          maxAnisotropy: this._maxGpuAnisotropy(),
        });
        entry.params = nextParams;
        entry.bytes = estimateTextureGpuBytes({
          width: entry.width,
          height: entry.height,
          generateMipmaps: nextParams.generateMipmaps,
        });
        entry.texture.userData.estimatedGpuBytes = entry.bytes;
        this._touch(entry);
      } else if (asset.hash) {
        try {
          const rebuilt = await this._decodeAssetTexture(asset, {
            mapping: entry.texture.mapping,
          });
          entry.texture.image?.close?.();
          entry.texture.image = rebuilt.texture.image;
          applyTextureSettingsToThreeTexture(entry.texture, asset, {
            renderer: this.renderer,
            maxAnisotropy: this._maxGpuAnisotropy(),
          });
          entry.params = rebuilt.params;
          entry.width = rebuilt.width;
          entry.height = rebuilt.height;
          entry.bytes = rebuilt.bytes;
          entry.texture.userData.width = rebuilt.width;
          entry.texture.userData.height = rebuilt.height;
          entry.texture.userData.estimatedGpuBytes = rebuilt.bytes;
          rebuilt.texture.dispose();
          this._touch(entry);
        } catch {
          this.invalidateAsset(asset.assetId);
        }
      }
    }
    this.onTextureUpdated?.(asset.assetId);
    return true;
  }

  getAssetStats(assetId) {
    const entries = [...this._entries.values()].filter((entry) => entry.assetId === assetId);
    return {
      loadedCount: entries.length,
      refCount: entries.reduce((sum, entry) => sum + entry.owners.size, 0),
      gpuBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
      width: entries[0]?.width || 0,
      height: entries[0]?.height || 0,
    };
  }

  getStats() {
    let totalBytes = 0;
    let activeRefs = 0;
    for (const entry of this._entries.values()) {
      totalBytes += entry.bytes;
      activeRefs += entry.owners.size;
    }
    return {
      entryCount: this._entries.size,
      activeRefs,
      totalGpuBytes: totalBytes,
    };
  }

  dispose() {
    for (const entry of [...this._entries.values()]) {
      this._disposeEntry(entry);
    }
    this._entries.clear();
    this._ownerKeys.clear();
    this._pending.clear();
  }
}
