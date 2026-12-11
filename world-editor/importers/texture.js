export const TEXTURE_USAGE = [
  'Auto', 'Albedo', 'Normal', 'Roughness', 'Metallic', 'AO', 'Height',
  'Emissive', 'Opacity', 'ORM', 'Sprite/UI', 'HDRI', 'Panorama (bầu trời)',
  'Cubemap face', 'Heightmap',
];

const USAGE_PATTERNS = [
  [/(^|[^a-z0-9])(albedo|base.?color|diffuse|color)([^a-z0-9]|$)/i, 'Albedo'],
  [/(^|[^a-z0-9])(normal|nrm|nor)([^a-z0-9]|$)/i, 'Normal'],
  [/(^|[^a-z0-9])(rough|roughness)([^a-z0-9]|$)/i, 'Roughness'],
  [/(^|[^a-z0-9])(metal|metallic)([^a-z0-9]|$)/i, 'Metallic'],
  [/(^|[^a-z0-9])(ao|occlusion)([^a-z0-9]|$)/i, 'AO'],
  [/(^|[^a-z0-9])(height|disp|displacement)([^a-z0-9]|$)/i, 'Height'],
  [/(^|[^a-z0-9])(emissive|emission)([^a-z0-9]|$)/i, 'Emissive'],
  [/(^|[^a-z0-9])(opacity|alpha|mask)([^a-z0-9]|$)/i, 'Opacity'],
  [/(^|[^a-z0-9])(orm|arm)([^a-z0-9]|$)/i, 'ORM'],
];

export function inferTextureUsage(name, width, height) {
  const base = String(name || '').replace(/\.[^.]+$/, '');
  for (const [pattern, usage] of USAGE_PATTERNS) if (pattern.test(base)) return usage;
  const isEquirectangular = Number(width) / Number(height) === 2;
  const skyNamed = /(^|[^a-z0-9])(sky|panorama|equirect)([^a-z0-9]|$)/i.test(base);
  if (isEquirectangular && ((Number(width) >= 1024 && Number(height) >= 512) || (skyNamed && Number(width) >= 512 && Number(height) >= 256))) {
    return 'Panorama (bầu trời)';
  }
  return 'Auto';
}

export function textureColorSpace(usage) {
  return ['Albedo', 'Emissive', 'Sprite/UI', 'Panorama (bầu trời)'].includes(usage)
    ? 'srgb'
    : 'linear';
}

export function normalizeTextureSettings(settings = {}, fallbackUsage = 'Auto') {
  const usage = TEXTURE_USAGE.includes(settings?.usage) ? settings.usage : (TEXTURE_USAGE.includes(fallbackUsage) ? fallbackUsage : 'Auto');
  const rawMax = Number(settings?.maxSize);
  const maxSize = Number.isFinite(rawMax) && rawMax >= 16 ? Math.min(8192, Math.round(rawMax)) : 4096;
  const wrap = ['repeat', 'clamp', 'mirror'].includes(settings?.wrap) ? settings.wrap : 'repeat';
  const filter = ['linear', 'nearest'].includes(settings?.filter) ? settings.filter : 'linear';
  const rawAniso = Number(settings?.anisotropy);
  const anisotropy = Number.isFinite(rawAniso) ? Math.max(1, Math.min(16, Math.round(rawAniso))) : 4;
  return {
    usage,
    maxSize,
    flipY: settings?.flipY !== undefined ? Boolean(settings.flipY) : true,
    generateMipmaps: settings?.generateMipmaps !== undefined ? Boolean(settings.generateMipmaps) : true,
    wrap,
    filter,
    anisotropy,
    premultiplyAlpha: Boolean(settings?.premultiplyAlpha),
    flipGreen: Boolean(settings?.flipGreen),
    alphaIsTransparency: Boolean(settings?.alphaIsTransparency),
  };
}

export function estimateTextureGpuBytes({ width = 0, height = 0, generateMipmaps = true, bytesPerPixel = 4 } = {}) {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  if (!w || !h) return 0;
  return Math.round(w * h * bytesPerPixel * (generateMipmaps ? 4 / 3 : 1));
}

export const textureImporter = {
  id: 'texture-raster',
  types: ['texture'],
  extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'svg'],
  settingsSchema: {
    usage: { type: 'select', options: TEXTURE_USAGE },
    maxSize: { type: 'select', options: [256, 512, 1024, 2048, 4096] },
    flipY: { type: 'boolean' },
    generateMipmaps: { type: 'boolean' },
    wrap: { type: 'select', options: ['repeat', 'clamp', 'mirror'] },
    filter: { type: 'select', options: ['linear', 'nearest'] },
    anisotropy: { type: 'number', min: 1, max: 16 },
    premultiplyAlpha: { type: 'boolean' },
    flipGreen: { type: 'boolean' },
    alphaIsTransparency: { type: 'boolean' },
  },
  defaultSettings(usageHint = {}) {
    return normalizeTextureSettings({
      usage: usageHint.usage || 'Auto',
      maxSize: 4096,
      flipY: usageHint.flipY !== undefined ? Boolean(usageHint.flipY) : true,
      generateMipmaps: true,
      wrap: 'repeat',
      filter: 'linear',
      anisotropy: 4,
      premultiplyAlpha: false,
      flipGreen: false,
      alphaIsTransparency: false,
    });
  },
  accepts(file, head) {
    const bytes = head instanceof Uint8Array ? head : new Uint8Array(head || []);
    return isRasterSignature(bytes) || /\.(png|jpe?g|webp|bmp|gif|svg)$/i.test(file?.name || '');
  },
  group(files) { return files.map((file) => [file]); },
  async import(file, settings = {}, context = {}) {
    const bytes = await file.arrayBuffer();
    const mimeType = context.mimeType || file.type || 'application/octet-stream';
    const normalized = normalizeTextureSettings(settings);
    if (mimeType === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
      const text = await file.text();
      if (/<script\b|\bon\w+\s*=|javascript:/i.test(text)) throw new Error('SVG chứa script hoặc event handler không an toàn.');
      const maxSize = normalized.maxSize;
      const matchW = text.match(/\bwidth=["']([\d.]+)/i);
      const matchH = text.match(/\bheight=["']([\d.]+)/i);
      const viewBox = text.match(/\bviewBox=["']\s*([\d.+-]+)[,\s]+([\d.+-]+)[,\s]+([\d.+-]+)[,\s]+([\d.+-]+)/i);
      const width = Math.min(maxSize, Number(matchW?.[1] || viewBox?.[3] || 512));
      const height = Math.min(maxSize, Number(matchH?.[1] || viewBox?.[4] || 512));
      const usage = normalized.usage === 'Auto' ? 'Sprite/UI' : normalized.usage;
      const finalSettings = normalizeTextureSettings({ ...normalized, usage });
      return {
        type: 'texture',
        mimeType: 'image/svg+xml',
        byteLength: bytes.byteLength,
        width,
        height,
        sourceWidth: width,
        sourceHeight: height,
        usage,
        colorSpace: textureColorSpace(usage),
        estimatedGpuBytes: estimateTextureGpuBytes({ width, height, generateMipmaps: finalSettings.generateMipmaps }),
        settings: finalSettings,
        warnings: [],
      };
    }
    let bitmap;
    try {
      if (typeof createImageBitmap !== 'function') throw new Error('createImageBitmap không có trong môi trường này.');
      bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
    } catch (error) {
      throw new Error(`Không giải mã được ảnh ${file.name}: ${error.message}`);
    }
    try {
      const width = bitmap.width;
      const height = bitmap.height;
      const maxSize = normalized.maxSize;
      const scale = Math.min(1, maxSize / Math.max(width, height));
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      const usage = normalized.usage && normalized.usage !== 'Auto'
        ? normalized.usage
        : inferTextureUsage(file.name, width, height);
      const finalSettings = normalizeTextureSettings({ ...normalized, usage });
      const warning = scale < 1 ? [`Ảnh sẽ được thu nhỏ khi nạp: ${width}×${height} → ${targetWidth}×${targetHeight}.`] : [];
      return {
        type: 'texture',
        mimeType,
        byteLength: bytes.byteLength,
        width: targetWidth,
        height: targetHeight,
        sourceWidth: width,
        sourceHeight: height,
        usage,
        colorSpace: textureColorSpace(usage),
        estimatedGpuBytes: estimateTextureGpuBytes({ width: targetWidth, height: targetHeight, generateMipmaps: finalSettings.generateMipmaps }),
        settings: finalSettings,
        warnings: warning,
      };
    } finally {
      bitmap.close?.();
    }
  },
  analyze(result) {
    return {
      dimensions: [result.width, result.height],
      usage: result.usage,
      colorSpace: result.colorSpace,
      estimatedGpuBytes: result.estimatedGpuBytes ?? estimateTextureGpuBytes({ width: result.width, height: result.height, generateMipmaps: result.settings?.generateMipmaps !== false }),
    };
  },
  thumbnail(result) { return { kind: 'texture', width: result.width, height: result.height }; },
  validate(result) { return result?.width > 0 && result?.height > 0 ? [] : ['Texture phải có kích thước hợp lệ.']; },
  dispose() {},
};

export function isRasterSignature(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return true;
  if (bytes.length >= 2 && String.fromCharCode(...bytes.slice(0, 2)) === 'BM') return true;
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.slice(0, 6)))) return true;
  return false;
}
