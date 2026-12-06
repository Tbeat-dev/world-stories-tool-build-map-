import { audioImporter } from './audio.js';
import { dataImporter } from './data.js';
import { textureImporter } from './texture.js';

const importers = new Map();

export const UNSUPPORTED_FORMATS = {
  fbx: 'FBX mesh loader chưa được triển khai.',
  obj: 'OBJ/MTL mesh loader và ghép texture chưa được triển khai.',
  mtl: 'MTL chỉ được hỗ trợ khi có OBJ importer; importer này chưa được triển khai.',
  dae: 'Collada/DAE loader chưa được triển khai.',
  stl: 'STL loader chưa được triển khai.',
  ply: 'PLY loader chưa được triển khai.',
  '3mf': '3MF loader chưa được triển khai.',
  hdr: 'Radiance HDR loader chưa được triển khai.',
  exr: 'OpenEXR loader chưa được triển khai.',
  ktx: 'KTX/KTX2 decoder chưa được triển khai.',
  ktx2: 'KTX/KTX2 decoder chưa được triển khai.',
  tga: 'TGA decoder chưa được triển khai.',
  dds: 'DDS decoder chưa được triển khai.',
  r16: 'RAW R16 heightmap importer chưa được triển khai.',
};

export function registerImporter(importer) {
  const required = ['id', 'types', 'extensions', 'accepts', 'group', 'defaultSettings', 'settingsSchema', 'import', 'analyze', 'thumbnail', 'validate', 'dispose'];
  const missing = required.filter((key) => importer?.[key] === undefined);
  if (missing.length) throw new Error(`Importer thiếu hợp đồng: ${missing.join(', ')}.`);
  if (importers.has(importer.id)) throw new Error(`Importer "${importer.id}" đã đăng ký.`);
  importers.set(importer.id, importer);
  return importer;
}

for (const importer of [textureImporter, audioImporter, dataImporter]) registerImporter(importer);

function detectModel(file, bytes) {
  if (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === 'glTF') return { id: 'model-gltf', type: 'model', confidence: 'magic' };
  if (/\.(gltf|glb)$/i.test(file.name || '')) return { id: 'model-gltf', type: 'model', confidence: 'extension' };
  return null;
}

export async function detectImporter(file) {
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const actual = [];
  for (const importer of importers.values()) {
    if (importer.accepts(file, head)) actual.push(importer);
  }
  const model = detectModel(file, head);
  if (model) return { ...model, importer: null, head, warnings: [] };
  const importer = actual[0];
  if (!importer) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const reason = UNSUPPORTED_FORMATS[ext];
    return { id: null, type: 'unsupported', importer: null, head, warnings: [reason ? `Đã nhận diện .${ext}, SKIPPED: ${reason}` : `Không nhận dạng được hoặc chưa hỗ trợ định dạng .${ext || '(không có đuôi)'}.`] };
  }
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const mimeType = sniffMimeType(file, head);
  const mimeExtensions = {
    'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'],
    'image/bmp': ['bmp'], 'image/gif': ['gif'], 'image/svg+xml': ['svg'],
    'audio/wav': ['wav'], 'audio/ogg': ['ogg', 'oga', 'opus'], 'audio/mpeg': ['mp3'],
  };
  const signatureExtensions = mimeExtensions[mimeType];
  const mismatchedSignature = signatureExtensions && !signatureExtensions.includes(ext);
  const warnings = !importer.extensions.includes(ext) || mismatchedSignature
    ? [`Nội dung tệp (${mimeType}) không khớp phần mở rộng .${ext}; đã nhận dạng theo chữ ký tệp.`]
    : [];
  return { id: importer.id, type: importer.types[0], importer, head, warnings };
}

export function sniffMimeType(file, head = new Uint8Array()) {
  const bytes = head instanceof Uint8Array ? head : new Uint8Array(head || []);
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  if (bytes.length >= 2 && String.fromCharCode(...bytes.slice(0, 2)) === 'BM') return 'image/bmp';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.slice(0, 6)))) return 'image/gif';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WAVE') return 'audio/wav';
  if (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === 'OggS') return 'audio/ogg';
  if (bytes.length >= 3 && String.fromCharCode(...bytes.slice(0, 3)) === 'ID3') return 'audio/mpeg';
  if (/\.svg$/i.test(file?.name || '')) return 'image/svg+xml';
  return file?.type || 'application/octet-stream';
}

export function getImporter(id) { return importers.get(id) || null; }
export function listImporters() { return [...importers.values()]; }
export function getSupportedExtensions() { return [...new Set([...importers.values()].flatMap((item) => item.extensions))].sort(); }

export async function sha256Hex(buffer) {
  const bytes = buffer instanceof ArrayBuffer ? buffer : await buffer.arrayBuffer();
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto SHA-256 không khả dụng; không thể nhập asset an toàn.');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

export function groupDetectedFiles(detections) {
  const groups = [];
  for (const detection of detections) {
    if (!detection.importer) { groups.push({ importerId: detection.id, type: detection.type, files: [detection.file], warnings: detection.warnings }); continue; }
    const grouped = detection.importer.group([detection.file]);
    for (const files of grouped) groups.push({ importerId: detection.id, type: detection.type, files, warnings: detection.warnings });
  }
  return groups;
}

export const IMPORT_PRESETS = {
  'Props (mét)': { unitScale: 1, pivot: 'bottom_center', usage: 'Auto' },
  Môi_trường: { unitScale: 1, pivot: 'bottom_center', usage: 'Panorama (bầu trời)' },
  'Sprite/UI': { usage: 'Sprite/UI', maxSize: 2048, premultiplyAlpha: true },
  SFX: { class: 'SFX', forceMono: true, normalize: false, loadType: 'auto' },
  Ambience: { class: 'Ambient', forceMono: true, loop: true, loadType: 'auto' },
  Nhạc: { class: 'Music', forceMono: false, loop: true, loadType: 'auto' },
};
