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

export const textureImporter = {
  id: 'texture-raster',
  types: ['texture'],
  extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'svg'],
  settingsSchema: {
    usage: { type: 'select', options: TEXTURE_USAGE },
    maxSize: { type: 'select', options: [512, 1024, 2048, 4096] },
    flipY: { type: 'boolean' },
    generateMipmaps: { type: 'boolean' },
    wrap: { type: 'select', options: ['repeat', 'clamp', 'mirror'] },
    filter: { type: 'select', options: ['linear', 'nearest'] },
    anisotropy: { type: 'number', min: 1, max: 16 },
    premultiplyAlpha: { type: 'boolean' },
  },
  defaultSettings(usageHint = {}) {
    return {
      usage: usageHint.usage || 'Auto', maxSize: 4096, flipY: false,
      generateMipmaps: true, wrap: 'repeat', filter: 'linear',
      anisotropy: 4, premultiplyAlpha: false,
    };
  },
  accepts(file, head) {
    const bytes = head instanceof Uint8Array ? head : new Uint8Array(head || []);
    return isRasterSignature(bytes) || /\.(png|jpe?g|webp|bmp|gif|svg)$/i.test(file?.name || '');
  },
  group(files) { return files.map((file) => [file]); },
  async import(file, settings = {}, context = {}) {
    const bytes = await file.arrayBuffer();
    const mimeType = context.mimeType || file.type || 'application/octet-stream';
    if (mimeType === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
      const text = await file.text();
      if (/<script\b|\bon\w+\s*=|javascript:/i.test(text)) throw new Error('SVG chứa script hoặc event handler không an toàn.');
      const maxSize = Number(settings.maxSize) || 4096;
      const matchW = text.match(/\bwidth=["']([\d.]+)/i);
      const matchH = text.match(/\bheight=["']([\d.]+)/i);
      const viewBox = text.match(/\bviewBox=["']\s*([\d.+-]+)[,\s]+([\d.+-]+)[,\s]+([\d.+-]+)[,\s]+([\d.+-]+)/i);
      const width = Math.min(maxSize, Number(matchW?.[1] || viewBox?.[3] || 512));
      const height = Math.min(maxSize, Number(matchH?.[1] || viewBox?.[4] || 512));
      return { type: 'texture', mimeType: 'image/svg+xml', byteLength: bytes.byteLength, width, height, usage: settings.usage === 'Auto' ? 'Sprite/UI' : settings.usage, colorSpace: textureColorSpace(settings.usage === 'Auto' ? 'Sprite/UI' : settings.usage), settings, warnings: [] };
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
      const maxSize = Number(settings.maxSize) || 4096;
      const scale = Math.min(1, maxSize / Math.max(width, height));
      const usage = settings.usage && settings.usage !== 'Auto'
        ? settings.usage
        : inferTextureUsage(file.name, width, height);
      const warning = scale < 1 ? [`Ảnh sẽ được thu nhỏ khi nạp: ${width}×${height} → ${Math.round(width * scale)}×${Math.round(height * scale)}.`] : [];
      return { type: 'texture', mimeType, byteLength: bytes.byteLength, width: Math.round(width * scale), height: Math.round(height * scale), sourceWidth: width, sourceHeight: height, usage, colorSpace: textureColorSpace(usage), settings: { ...settings, usage }, warnings: warning };
    } finally {
      bitmap.close?.();
    }
  },
  analyze(result) { return { dimensions: [result.width, result.height], usage: result.usage, colorSpace: result.colorSpace }; },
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
