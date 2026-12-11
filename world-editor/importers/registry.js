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

const packageCollectors = new Map();

export function registerAssetPackageCollector(type, collector) {
  if (typeof type !== 'string' || !type.trim() || typeof collector !== 'function') {
    throw new Error('Package collector phải có type hợp lệ và hàm xử lý.');
  }
  packageCollectors.set(type.trim(), collector);
}

export function listPackageCollectorTypes() {
  const types = new Set(packageCollectors.keys());
  for (const importer of importers.values()) {
    for (const type of importer.types || []) types.add(type);
  }
  return [...types];
}

function guessExtensionFromNameOrMime(name = '', mimeType = '', fallback = 'bin') {
  const match = String(name || '').match(/\.([a-z0-9]{1,8})$/i);
  if (match) return match[1].toLowerCase();
  const mime = String(mimeType || '').toLowerCase();
  const map = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'audio/wav': 'wav',
    'audio/mpeg': 'mp3',
    'audio/ogg': 'ogg',
    'application/json': 'json',
    'text/plain': 'txt',
    'text/csv': 'csv',
    'model/gltf-binary': 'glb',
    'model/gltf+json': 'gltf',
  };
  return map[mime] || fallback;
}

async function collectDefaultContentBlobAsset(asset, deps) {
  if (!asset?.hash) {
    return { ok: false, missing: true, reason: `Asset ${asset?.name || asset?.assetId} thiếu hash nội dung.` };
  }
  const blobRecord = await deps.getContentBlobFromIDB(asset.hash);
  if (!blobRecord?.blob) {
    return {
      ok: false,
      missing: true,
      expectedSha256: asset.hash.toLowerCase(),
      reason: `Thiếu dữ liệu blob (${asset.hash.slice(0, 10)}...) của ${asset.name}.`,
    };
  }
  const fileName = blobRecord.name || asset.source?.name || asset.name || 'asset';
  const mimeType = blobRecord.mimeType || asset.mimeType || 'application/octet-stream';
  const ext = guessExtensionFromNameOrMime(fileName, mimeType, 'bin');
  return {
    ok: true,
    kind: 'contentBlob',
    blobs: [{
      role: 'primary',
      sha256: asset.hash.toLowerCase(),
      ext,
      mimeType,
      name: fileName,
      blob: blobRecord.blob,
      byteLength: blobRecord.blob.size,
    }],
  };
}

registerAssetPackageCollector('material', async () => ({
  ok: true,
  kind: 'metadata-only',
  blobs: [],
}));

registerAssetPackageCollector('model', async (asset, deps) => {
  const bundle = await deps.getAssetBundleFromIDB(asset.assetId);
  if (bundle?.files?.length) {
    const blobs = [];
    let mainFileMeta = null;
    for (const file of bundle.files) {
      const buf = await file.arrayBuffer();
      const sha256 = await sha256Hex(buf);
      const ext = guessExtensionFromNameOrMime(file.name, file.type, 'bin');
      const mimeType = file.type || 'application/octet-stream';
      const isMain = file.name === bundle.mainFileName || file.name.split('/').pop() === String(bundle.mainFileName || '').split('/').pop();
      blobs.push({
        role: isMain ? 'bundle-main' : 'bundle-file',
        relativePath: file.name,
        sha256,
        ext,
        mimeType,
        name: file.name,
        blob: new Blob([buf], { type: mimeType }),
        byteLength: buf.byteLength,
      });
      if (isMain && !mainFileMeta) {
        mainFileMeta = { sha256, relativePath: file.name, name: file.name, mimeType };
      }
    }
    if (!mainFileMeta) {
      return { ok: false, missing: true, reason: `Không tìm thấy file chính của model ${asset.name} trong bundle.` };
    }
    return {
      ok: true,
      kind: 'modelBundleFiles',
      mainFile: mainFileMeta,
      blobs,
    };
  }
  if (bundle?.mainFile) {
    const blobs = [];
    const mainBuf = await bundle.mainFile.arrayBuffer();
    const mainSha256 = await sha256Hex(mainBuf);
    const mainMime = bundle.mainFile.type || asset.mimeType || 'model/gltf-binary';
    const mainPath = bundle.mainPath || bundle.mainFileName || `${asset.name}.glb`;
    blobs.push({
      role: 'bundle-main',
      relativePath: mainPath,
      sha256: mainSha256,
      ext: guessExtensionFromNameOrMime(mainPath, mainMime, 'glb'),
      mimeType: mainMime,
      name: bundle.mainFileName || asset.name,
      blob: new Blob([mainBuf], { type: mainMime }),
      byteLength: mainBuf.byteLength,
    });
    const resources = [];
    for (const res of bundle.resolvedResources || []) {
      const buf = await res.file.arrayBuffer();
      const sha256 = await sha256Hex(buf);
      const mime = res.file.type || 'application/octet-stream';
      const relPath = res.path || res.name;
      blobs.push({
        role: 'bundle-resource',
        uri: res.uri,
        resourceKey: res.resourceKey,
        relativePath: relPath,
        sha256,
        ext: guessExtensionFromNameOrMime(relPath, mime, 'bin'),
        mimeType: mime,
        name: res.name,
        blob: new Blob([buf], { type: mime }),
        byteLength: buf.byteLength,
      });
      resources.push({ uri: res.uri, resourceKey: res.resourceKey, path: relPath, name: res.name, sha256, mimeType: mime });
    }
    return {
      ok: true,
      kind: 'modelBundleResolved',
      mainFile: { sha256: mainSha256, relativePath: mainPath, name: bundle.mainFileName || asset.name, mimeType: mainMime },
      resources,
      blobs,
    };
  }
  if (asset.path && !/^[a-z][a-z0-9+.-]*:\/\//i.test(asset.path) && typeof deps.fetch === 'function') {
    try {
      const resp = await deps.fetch(asset.path);
      if (resp?.ok) {
        const buf = await resp.arrayBuffer();
        const sha256 = await sha256Hex(buf);
        const mimeType = resp.headers?.get?.('content-type') || asset.mimeType || 'model/gltf-binary';
        return {
          ok: true,
          kind: 'modelSingle',
          mainFile: { sha256, relativePath: asset.path, name: asset.path.split('/').pop() || asset.name, mimeType },
          blobs: [{
            role: 'bundle-main',
            relativePath: asset.path,
            sha256,
            ext: guessExtensionFromNameOrMime(asset.path, mimeType, 'glb'),
            mimeType,
            name: asset.path.split('/').pop() || asset.name,
            blob: new Blob([buf], { type: mimeType }),
            byteLength: buf.byteLength,
          }],
        };
      }
    } catch {
      // Static fetch unavailable
    }
  }
  return {
    ok: false,
    missing: true,
    expectedSha256: asset.bundleManifest?.mainSha256 || asset.hash || null,
    reason: `Thiếu file model ${asset.name} (${asset.assetId}).`,
  };
});

export async function collectAssetPackageBlobs(asset, deps) {
  const type = asset?.type || 'model';
  const custom = packageCollectors.get(type);
  if (custom) return custom(asset, deps);
  for (const importer of importers.values()) {
    if ((importer.types || []).includes(type)) {
      if (typeof importer.packageAssetCollector === 'function') {
        return importer.packageAssetCollector(asset, deps);
      }
      return collectDefaultContentBlobAsset(asset, deps);
    }
  }
  if (asset?.hash) return collectDefaultContentBlobAsset(asset, deps);
  return { ok: true, kind: 'metadata-only', blobs: [] };
}
