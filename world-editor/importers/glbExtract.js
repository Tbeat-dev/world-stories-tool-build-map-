/**
 * GLB / GLTF Embedded Texture & PBR Material Extractor (IMP-M1-EXTRACT)
 * - Reads GLB binary chunks (JSON + BIN) or glTF JSON + data-URIs / external buffers.
 * - Extracts original image bytes without re-encoding (byte-for-byte SHA-256 identical).
 * - Deduplicates extracted textures by SHA-256 against contentBlobs & existing assets.
 * - Preserves glTF PBR channel semantics (sRGB Albedo/Emissive, linear Normal/ORM/AO),
 *   shared ORM packing (roughness=G, metalness=B, occlusion=R), texCoord, and KHR_texture_transform.
 * - Gracefully handles corrupt/truncated embedded images with warnings and safe fallback.
 */

import { getAssetBundleFromIDB, saveContentBlobToIDB } from '../storage.js';
import { sha256Hex } from './registry.js';
import {
  estimateTextureGpuBytes,
  normalizeTextureSettings,
  textureColorSpace,
} from './texture.js';

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_CHUNK_JSON = 0x4e4f534a; // 'JSON'
const GLB_CHUNK_BIN = 0x004e4942; // 'BIN\0'

const GL_WRAP_TO_STRING = {
  10497: 'repeat',
  33071: 'clamp',
  33648: 'mirror',
};

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/ktx2': 'ktx2',
};

function clamp01(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, num));
}

function rgbFactorToHex(factor, fallback = '#ffffff') {
  if (!Array.isArray(factor) || factor.length < 3) return fallback;
  const r = Math.round(clamp01(factor[0], 1) * 255);
  const g = Math.round(clamp01(factor[1], 1) * 255);
  const b = Math.round(clamp01(factor[2], 1) * 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function sanitizeAssetName(raw, fallback = 'Asset') {
  const cleaned = String(raw || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[^\w\-. ]+/g, '_')
    .trim();
  return cleaned || fallback;
}

function generateUniqueName(baseName, usedNames) {
  const clean = sanitizeAssetName(baseName, 'Asset');
  if (!usedNames.has(clean)) {
    usedNames.add(clean);
    return clean;
  }
  let n = 2;
  while (true) {
    const candidate = `${clean}_${String(n).padStart(2, '0')}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
    n += 1;
  }
}

export function parseGlbContainer(buffer) {
  const view = buffer instanceof Uint8Array
    ? new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    : new DataView(buffer);
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  if (bytes.byteLength < 20) {
    throw new Error('File GLB quá nhỏ hoặc bị cắt header.');
  }
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error('Header GLB không hợp lệ (không phải magic glTF).');
  }
  const version = view.getUint32(4, true);
  if (version !== 2) {
    throw new Error(`GLB version ${version} chưa được hỗ trợ (chỉ hỗ trợ v2).`);
  }
  const totalLength = view.getUint32(8, true);
  if (totalLength > bytes.byteLength) {
    throw new Error(`GLB bị cắt: khai báo ${totalLength} bytes, thực tế ${bytes.byteLength} bytes.`);
  }

  let json = null;
  let binChunk = new Uint8Array(0);
  let cursor = 12;

  while (cursor + 8 <= totalLength) {
    const chunkLen = view.getUint32(cursor, true);
    const chunkType = view.getUint32(cursor + 4, true);
    const dataStart = cursor + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd > totalLength) {
      throw new Error('GLB chunk vượt quá độ dài tệp.');
    }
    if (chunkType === GLB_CHUNK_JSON && !json) {
      const jsonText = new TextDecoder().decode(bytes.subarray(dataStart, dataEnd));
      json = JSON.parse(jsonText);
    } else if (chunkType === GLB_CHUNK_BIN && binChunk.byteLength === 0) {
      binChunk = bytes.subarray(dataStart, dataEnd);
    }
    cursor = dataEnd;
  }

  if (!json || typeof json !== 'object') {
    throw new Error('GLB không chứa chunk JSON hợp lệ.');
  }
  return { json, binChunk };
}

export function parseGltfDataUri(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('data:')) return null;
  const commaIdx = uri.indexOf(',');
  if (commaIdx < 0) {
    throw new Error('Data URI bị hỏng (thiếu dấu phẩy ngăn cách).');
  }
  const meta = uri.slice(5, commaIdx);
  const body = uri.slice(commaIdx + 1);
  const isBase64 = /;base64$/i.test(meta) || /;base64;/i.test(meta);
  const mimeType = (meta.split(';')[0] || 'application/octet-stream').trim().toLowerCase();

  let bytes;
  if (isBase64) {
    if (typeof atob === 'function') {
      const binStr = atob(body.replace(/\s+/g, ''));
      bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i += 1) bytes[i] = binStr.charCodeAt(i);
    } else if (typeof Buffer !== 'undefined') {
      bytes = new Uint8Array(Buffer.from(body, 'base64'));
    } else {
      throw new Error('Không có bộ giải mã Base64.');
    }
  } else {
    const decoded = decodeURIComponent(body);
    bytes = new TextEncoder().encode(decoded);
  }
  return { bytes, mimeType };
}

export function sniffImageMimeAndDimensions(bytes, declaredMime = '') {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) {
    return { valid: false, reason: 'Dữ liệu ảnh quá ngắn hoặc rỗng.' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    const ihdrTag = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (ihdrTag !== 'IHDR') {
      return { valid: false, reason: 'PNG thiếu chunk IHDR hợp lệ.' };
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = dv.getUint32(16, false);
    const height = dv.getUint32(20, false);
    if (!width || !height || width > 32768 || height > 32768) {
      return { valid: false, reason: `Kích thước PNG không hợp lệ (${width}x${height}).` };
    }
    // Check IEND trailer only if normal PNG (at least 33 bytes)
    if (bytes.length < 33) {
      return { valid: false, reason: 'File PNG bị cắt cụt.' };
    }
    return { valid: true, mimeType: 'image/png', width, height };
  }

  // JPEG: FF D8 FF ... SOF0 (FFC0) / SOF2 (FFC2)
  if (bytes.length >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      offset += 2;
      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > bytes.length) break;
      const segLen = (bytes[offset] << 8) | bytes[offset + 1];
      if (segLen < 2 || offset + segLen > bytes.length) {
        return { valid: false, reason: 'Segment JPEG bị hỏng hoặc bị cắt.' };
      }
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb)) {
        if (segLen >= 7) {
          const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
          const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
          if (width > 0 && height > 0) {
            return { valid: true, mimeType: 'image/jpeg', width, height };
          }
        }
      }
      offset += segLen;
    }
    // Valid JPEG start & end marker fallback if SOF wasn't scanned
    return { valid: false, reason: 'JPEG thiếu header khung ảnh SOF hợp lệ (file bị hỏng).' };
  }

  // WEBP: RIFF....WEBP
  if (
    bytes.length >= 30 &&
    String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === 'RIFF' &&
    String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === 'WEBP'
  ) {
    const chunkId = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let width = 0;
    let height = 0;
    if (chunkId === 'VP8X' && bytes.length >= 30) {
      width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    } else if (chunkId === 'VP8 ' && bytes.length >= 30) {
      width = dv.getUint16(26, true) & 0x3fff;
      height = dv.getUint16(28, true) & 0x3fff;
    } else if (chunkId === 'VP8L' && bytes.length >= 25) {
      const b0 = bytes[21], b1 = bytes[22], b2 = bytes[23], b3 = bytes[24];
      width = 1 + (b0 | ((b1 & 0x3f) << 8));
      height = 1 + (((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)));
    }
    if (width > 0 && height > 0) {
      return { valid: true, mimeType: 'image/webp', width, height };
    }
    return { valid: false, reason: 'Header WebP không giải mã được kích thước.' };
  }

  // BMP / GIF basic support
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = Math.abs(dv.getInt32(18, true));
    const height = Math.abs(dv.getInt32(22, true));
    if (width > 0 && height > 0) return { valid: true, mimeType: 'image/bmp', width, height };
  }
  if (bytes.length >= 10 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.slice(0, 6)))) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = dv.getUint16(6, true);
    const height = dv.getUint16(8, true);
    if (width > 0 && height > 0) return { valid: true, mimeType: 'image/gif', width, height };
  }

  return {
    valid: false,
    reason: `Dữ liệu ảnh nhúng (${declaredMime || 'unknown'}) không khớp định dạng ảnh hợp lệ.`,
  };
}

function normalizeKhrTransform(ext) {
  if (!ext || typeof ext !== 'object') return null;
  const offset = Array.isArray(ext.offset) && ext.offset.length >= 2
    ? [Number(ext.offset[0]) || 0, Number(ext.offset[1]) || 0]
    : [0, 0];
  const scale = Array.isArray(ext.scale) && ext.scale.length >= 2
    ? [Number(ext.scale[0]) || 1, Number(ext.scale[1]) || 1]
    : [1, 1];
  const rotation = Number.isFinite(Number(ext.rotation)) ? Number(ext.rotation) : 0;
  const texCoord = Number.isInteger(ext.texCoord) ? ext.texCoord : null;
  return { offset, scale, rotation, texCoord };
}

function readTextureRefSpec(texInfo) {
  if (!texInfo || !Number.isInteger(texInfo.index)) return null;
  const khr = normalizeKhrTransform(texInfo.extensions?.KHR_texture_transform);
  const texCoord = khr?.texCoord ?? (Number.isInteger(texInfo.texCoord) ? texInfo.texCoord : 0);
  return {
    textureIndex: texInfo.index,
    texCoord,
    transform: khr,
    scale: Number.isFinite(Number(texInfo.scale)) ? Number(texInfo.scale) : undefined,
    strength: Number.isFinite(Number(texInfo.strength)) ? Number(texInfo.strength) : undefined,
  };
}

function collectUsedMaterialIndices(gltfJson) {
  const ordered = [];
  const seen = new Set();
  for (const mesh of gltfJson?.meshes || []) {
    for (const prim of mesh?.primitives || []) {
      const idx = Number.isInteger(prim?.material) ? prim.material : 0;
      if ((gltfJson?.materials || [])[idx] && !seen.has(idx)) {
        seen.add(idx);
        ordered.push(idx);
      }
    }
  }
  for (let i = 0; i < (gltfJson?.materials || []).length; i += 1) {
    if (!seen.has(i)) {
      seen.add(i);
      ordered.push(i);
    }
  }
  return ordered;
}

/**
 * Pure extractor: reads GLB buffer (or glTF JSON + BIN) and returns deduplicated texture
 * descriptors, material slot definitions, and warnings.
 */
export async function extractGltfEmbeddedData({
  glbBuffer = null,
  gltfJson = null,
  binChunk = null,
  externalResources = null,
  modelName = 'Model',
  decodeCheck = null,
} = {}) {
  let json = gltfJson;
  let bin = binChunk instanceof Uint8Array ? binChunk : (binChunk ? new Uint8Array(binChunk) : new Uint8Array(0));

  if (glbBuffer && !json) {
    const parsed = parseGlbContainer(glbBuffer);
    json = parsed.json;
    bin = parsed.binChunk;
  }
  if (!json || typeof json !== 'object') {
    throw new Error('Không tìm thấy dữ liệu glTF JSON để tách tài nguyên.');
  }

  const images = Array.isArray(json.images) ? json.images : [];
  const textures = Array.isArray(json.textures) ? json.textures : [];
  const samplers = Array.isArray(json.samplers) ? json.samplers : [];
  const bufferViews = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  const materials = Array.isArray(json.materials) ? json.materials : [];
  const buffers = Array.isArray(json.buffers) ? json.buffers : [];

  // Map imageIndex -> highest-priority usage & sampler settings from referencing textures/materials
  const imageRoleByIndex = new Map();
  const markImageRole = (texIndex, roleUsage) => {
    const tex = textures[texIndex];
    if (!tex || !Number.isInteger(tex.source)) return;
    const imgIdx = tex.source;
    const prev = imageRoleByIndex.get(imgIdx);
    const sampler = Number.isInteger(tex.sampler) ? (samplers[tex.sampler] || null) : null;
    const roles = prev?.roles || new Set();
    roles.add(roleUsage);

    let resolvedUsage = roleUsage;
    if (roles.has('Albedo')) resolvedUsage = 'Albedo';
    else if (roles.has('ORM') || (roles.has('Roughness') && roles.has('AO'))) resolvedUsage = 'ORM';
    else if (roles.has('Normal')) resolvedUsage = 'Normal';
    else if (roles.has('Emissive')) resolvedUsage = 'Emissive';
    else if (roles.has('AO')) resolvedUsage = 'AO';

    imageRoleByIndex.set(imgIdx, {
      roles,
      usage: resolvedUsage,
      sampler: prev?.sampler || sampler,
    });
  };

  for (const mat of materials) {
    const pbr = mat?.pbrMetallicRoughness || {};
    if (pbr.baseColorTexture) markImageRole(pbr.baseColorTexture.index, 'Albedo');
    if (pbr.metallicRoughnessTexture) markImageRole(pbr.metallicRoughnessTexture.index, 'ORM');
    if (mat?.normalTexture) markImageRole(mat.normalTexture.index, 'Normal');
    if (mat?.occlusionTexture) markImageRole(mat.occlusionTexture.index, 'AO');
    if (mat?.emissiveTexture) markImageRole(mat.emissiveTexture.index, 'Emissive');
  }

  const warnings = [];
  const skippedImages = [];
  const extractedTextureByImageIdx = new Map();
  const extractedBySha = new Map();
  const extractedTextures = [];

  const resolveBufferSlice = (bufferViewIndex) => {
    const bv = bufferViews[bufferViewIndex];
    if (!bv) throw new Error(`bufferView[${bufferViewIndex}] không tồn tại.`);
    const bufIdx = Number.isInteger(bv.buffer) ? bv.buffer : 0;
    const bufDef = buffers[bufIdx];
    let srcBytes = bin;
    if (bufDef?.uri) {
      if (bufDef.uri.startsWith('data:')) {
        srcBytes = parseGltfDataUri(bufDef.uri).bytes;
      } else if (externalResources instanceof Map && externalResources.has(bufDef.uri)) {
        srcBytes = externalResources.get(bufDef.uri);
      }
    }
    const byteOffset = Number(bv.byteOffset) || 0;
    const byteLength = Number(bv.byteLength) || 0;
    if (byteOffset < 0 || byteLength <= 0 || byteOffset + byteLength > srcBytes.byteLength) {
      throw new Error(`bufferView[${bufferViewIndex}] vượt quá phạm vi buffer nhị phân.`);
    }
    return srcBytes.subarray(byteOffset, byteOffset + byteLength);
  };

  for (let imgIdx = 0; imgIdx < images.length; imgIdx += 1) {
    const img = images[imgIdx];
    const roleMeta = imageRoleByIndex.get(imgIdx);
    const usage = roleMeta?.usage || 'Auto';
    const rawLabel = img?.name || `${sanitizeAssetName(modelName)}_tex_${imgIdx}`;

    try {
      let bytes = null;
      let mimeType = img?.mimeType || '';

      if (Number.isInteger(img?.bufferView)) {
        bytes = resolveBufferSlice(img.bufferView);
      } else if (typeof img?.uri === 'string') {
        if (img.uri.startsWith('data:')) {
          const parsedUri = parseGltfDataUri(img.uri);
          bytes = parsedUri.bytes;
          mimeType = mimeType || parsedUri.mimeType;
        } else if (externalResources instanceof Map && externalResources.has(img.uri)) {
          bytes = externalResources.get(img.uri);
        }
      }

      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        throw new Error(`Image[${imgIdx}] "${rawLabel}" không có dữ liệu nhúng.`);
      }

      const sniff = sniffImageMimeAndDimensions(bytes, mimeType);
      if (!sniff.valid) {
        throw new Error(`Image[${imgIdx}] "${rawLabel}": ${sniff.reason}`);
      }
      mimeType = sniff.mimeType || mimeType || 'image/png';

      if (typeof decodeCheck === 'function') {
        const decoded = await decodeCheck(bytes, mimeType);
        if (decoded && decoded.valid === false) {
          throw new Error(`Image[${imgIdx}] "${rawLabel}" không thể giải mã: ${decoded.reason || 'Corrupt image'}`);
        }
      }

      const copyBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const hash = await sha256Hex(copyBuf);

      let entry = extractedBySha.get(hash);
      if (!entry) {
        const sampler = roleMeta?.sampler;
        const wrap = GL_WRAP_TO_STRING[sampler?.wrapS] || GL_WRAP_TO_STRING[sampler?.wrapT] || 'repeat';
        const filter = sampler?.magFilter === 9728 ? 'nearest' : 'linear';
        const colorSpace = textureColorSpace(usage);
        const settings = normalizeTextureSettings({
          usage,
          maxSize: 4096,
          flipY: false, // glTF 2.0 UV convention!
          generateMipmaps: true,
          wrap,
          filter,
          anisotropy: 4,
        }, usage);

        const ext = MIME_TO_EXT[mimeType] || 'png';
        entry = {
          imageIndex: imgIdx,
          name: rawLabel,
          fileName: `${sanitizeAssetName(rawLabel)}.${ext}`,
          hash,
          mimeType,
          bytes: new Uint8Array(copyBuf),
          byteLength: copyBuf.byteLength,
          width: sniff.width,
          height: sniff.height,
          usage,
          colorSpace,
          settings,
        };
        extractedBySha.set(hash, entry);
        extractedTextures.push(entry);
      }
      extractedTextureByImageIdx.set(imgIdx, entry);
    } catch (err) {
      warnings.push(err.message);
      skippedImages.push({ imageIndex: imgIdx, name: rawLabel, reason: err.message });
    }
  }

  const orderedMatIndices = collectUsedMaterialIndices(json);
  const extractedMaterials = [];

  for (let slotIndex = 0; slotIndex < orderedMatIndices.length; slotIndex += 1) {
    const matIdx = orderedMatIndices[slotIndex];
    const mat = materials[matIdx] || {};
    const pbr = mat.pbrMetallicRoughness || {};
    const baseFactor = Array.isArray(pbr.baseColorFactor) ? pbr.baseColorFactor : [1, 1, 1, 1];
    const alphaMode = ['OPAQUE', 'MASK', 'BLEND'].includes(mat.alphaMode) ? mat.alphaMode : 'OPAQUE';
    const opacityFromAlpha = baseFactor.length >= 4 ? clamp01(baseFactor[3], 1) : 1;

    const mapTexSpec = (texInfo, forcedChannel = null) => {
      const spec = readTextureRefSpec(texInfo);
      if (!spec) return null;
      const texObj = textures[spec.textureIndex];
      const extractedTex = texObj && Number.isInteger(texObj.source)
        ? extractedTextureByImageIdx.get(texObj.source)
        : null;
      if (!extractedTex) return null;
      return {
        textureHash: extractedTex.hash,
        texCoord: spec.texCoord,
        channel: forcedChannel,
        transform: spec.transform,
        ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
        ...(spec.strength !== undefined ? { strength: spec.strength } : {}),
      };
    };

    const albedoRef = mapTexSpec(pbr.baseColorTexture, null);
    const normalRef = mapTexSpec(mat.normalTexture, null);
    // Standard glTF ORM channel mapping: Green = Roughness, Blue = Metalness, Red = AO
    const roughnessRef = mapTexSpec(pbr.metallicRoughnessTexture, 'G');
    const metalnessRef = mapTexSpec(pbr.metallicRoughnessTexture, 'B');
    const aoRef = mapTexSpec(mat.occlusionTexture, 'R');
    const emissiveRef = mapTexSpec(mat.emissiveTexture, null);
    const opacityRef = alphaMode === 'MASK' || alphaMode === 'BLEND'
      ? (albedoRef ? { ...albedoRef, channel: 'A' } : null)
      : null;

    const emissiveFactor = Array.isArray(mat.emissiveFactor) ? mat.emissiveFactor : [0, 0, 0];
    const emissiveHex = rgbFactorToHex(emissiveFactor, '#000000');
    const emissiveStrength = Number.isFinite(Number(mat.extensions?.KHR_materials_emissive_strength?.emissiveStrength))
      ? Number(mat.extensions.KHR_materials_emissive_strength.emissiveStrength)
      : (emissiveHex !== '#000000' || emissiveRef ? 1.0 : 0.0);

    extractedMaterials.push({
      slotIndex,
      sourceMaterialIndex: matIdx,
      name: mat.name || `${sanitizeAssetName(modelName)}_Mat_${slotIndex}`,
      color: rgbFactorToHex(baseFactor, '#ffffff'),
      roughness: pbr.roughnessFactor !== undefined ? clamp01(pbr.roughnessFactor, 1) : 1.0,
      metalness: pbr.metallicFactor !== undefined ? clamp01(pbr.metallicFactor, 1) : 1.0,
      opacity: opacityFromAlpha,
      alphaMode,
      alphaCutoff: Number.isFinite(Number(mat.alphaCutoff)) ? clamp01(mat.alphaCutoff, 0.5) : 0.5,
      doubleSided: Boolean(mat.doubleSided),
      emissiveColor: emissiveHex,
      emissiveIntensity: emissiveStrength,
      normalScale: normalRef?.scale ?? 1.0,
      aoIntensity: aoRef?.strength ?? 1.0,
      maps: {
        albedo: albedoRef,
        normal: normalRef,
        roughness: roughnessRef,
        metalness: metalnessRef,
        ao: aoRef,
        emissive: emissiveRef,
        opacity: opacityRef,
      },
    });
  }

  return {
    extractedTextures,
    extractedMaterials,
    warnings,
    skippedImages,
  };
}

/**
 * Prepares deduplicated Asset records (texture + material + materialSlots) ready to commit into
 * WorldState & IndexedDB, reusing any existing texture asset with matching SHA-256.
 */
export async function prepareExtractedGlbAssets({
  modelAssetId,
  modelName,
  parsedExtract,
  worldState,
  idbHooks = null,
} = {}) {
  const existingAssets = worldState.getAssets();
  const existingNames = new Set(existingAssets.map((a) => a.name));
  const existingTextureByHash = new Map();
  for (const a of existingAssets) {
    if (a.type === 'texture' && a.hash) existingTextureByHash.set(a.hash.toLowerCase(), a);
  }

  const allocatedAssetIds = new Set(existingAssets.map((a) => a.assetId));
  let assetSeq = existingAssets.length + 1;
  const nextAssetId = (prefix = 'asset') => {
    while (true) {
      const candidate = `${prefix}_${String(assetSeq).padStart(4, '0')}`;
      assetSeq += 1;
      if (!allocatedAssetIds.has(candidate)) {
        allocatedAssetIds.add(candidate);
        return candidate;
      }
    }
  };

  const existingMatIds = new Set(worldState.getMaterials().map((m) => m.materialId));
  let matSeq = existingMatIds.size + 1;
  const nextMaterialId = () => {
    while (true) {
      const candidate = `mat_${String(matSeq).padStart(4, '0')}`;
      matSeq += 1;
      if (!existingMatIds.has(candidate)) {
        existingMatIds.add(candidate);
        return candidate;
      }
    }
  };

  const saveBlob = idbHooks?.saveContentBlobToIDB || saveContentBlobToIDB;
  const textureIdByHash = new Map();
  const newTextureAssets = [];
  const reusedTextures = [];

  for (const tex of parsedExtract.extractedTextures || []) {
    const hashKey = tex.hash.toLowerCase();
    const existing = existingTextureByHash.get(hashKey);
    if (existing) {
      textureIdByHash.set(hashKey, existing.assetId);
      reusedTextures.push({ hash: hashKey, assetId: existing.assetId, name: existing.name });
      continue;
    }

    const buf = tex.bytes.buffer.slice(tex.bytes.byteOffset, tex.bytes.byteOffset + tex.bytes.byteLength);
    await saveBlob({
      hash: hashKey,
      buffer: buf,
      mimeType: tex.mimeType,
      name: tex.fileName,
    });

    const assetId = nextAssetId('asset_tex');
    const name = generateUniqueName(tex.name, existingNames);
    const texAsset = {
      assetId,
      name,
      path: `asset://sha256/${hashKey}`,
      type: 'texture',
      hash: hashKey,
      mimeType: tex.mimeType,
      byteLength: tex.byteLength,
      tags: ['texture', String(tex.usage || 'auto').toLowerCase(), 'glb-extracted'],
      size: [1, 1, 1],
      usage: tex.usage,
      importSettings: tex.settings,
      source: { name: tex.fileName, hash: hashKey, mimeType: tex.mimeType, extractedFrom: modelAssetId || modelName },
      importMetadata: {
        dimensions: [tex.width, tex.height],
        width: tex.width,
        height: tex.height,
        sourceWidth: tex.width,
        sourceHeight: tex.height,
        usage: tex.usage,
        colorSpace: tex.colorSpace,
        estimatedGpuBytes: estimateTextureGpuBytes({
          width: tex.width,
          height: tex.height,
          generateMipmaps: tex.settings?.generateMipmaps !== false,
        }),
      },
    };
    textureIdByHash.set(hashKey, assetId);
    existingTextureByHash.set(hashKey, texAsset);
    newTextureAssets.push(texAsset);
  }

  const resolveMapRef = (ref) => {
    if (!ref || !ref.textureHash) return null;
    const textureAssetId = textureIdByHash.get(ref.textureHash.toLowerCase());
    if (!textureAssetId) return null;
    return {
      textureAssetId,
      texCoord: ref.texCoord ?? 0,
      ...(ref.channel ? { channel: ref.channel } : {}),
      ...(ref.transform ? { transform: ref.transform } : {}),
      ...(ref.scale !== undefined ? { scale: ref.scale } : {}),
      ...(ref.strength !== undefined ? { strength: ref.strength } : {}),
    };
  };

  const newMaterialAssets = [];
  const newMaterialRecords = [];
  const materialSlots = [];
  const legacyMaterialSummaries = [];

  for (const matSpec of parsedExtract.extractedMaterials || []) {
    const assetId = nextAssetId('asset_mat');
    const materialId = nextMaterialId();
    const name = generateUniqueName(matSpec.name, existingNames);

    const resolvedMaps = {
      albedo: resolveMapRef(matSpec.maps?.albedo),
      normal: resolveMapRef(matSpec.maps?.normal),
      roughness: resolveMapRef(matSpec.maps?.roughness),
      metalness: resolveMapRef(matSpec.maps?.metalness),
      ao: resolveMapRef(matSpec.maps?.ao),
      emissive: resolveMapRef(matSpec.maps?.emissive),
      opacity: resolveMapRef(matSpec.maps?.opacity),
    };

    const materialParams = {
      materialId,
      name,
      color: matSpec.color,
      roughness: matSpec.roughness,
      metalness: matSpec.metalness,
      opacity: matSpec.opacity,
      alphaMode: matSpec.alphaMode,
      alphaCutoff: matSpec.alphaCutoff,
      doubleSided: matSpec.doubleSided,
      emissiveColor: matSpec.emissiveColor,
      emissiveIntensity: matSpec.emissiveIntensity,
      normalScale: matSpec.normalScale,
      aoIntensity: matSpec.aoIntensity,
      maps: resolvedMaps,
    };

    newMaterialRecords.push({
      ...materialParams,
      assetId,
    });

    newMaterialAssets.push({
      assetId,
      materialId,
      name,
      path: `asset://material/${assetId}`,
      type: 'material',
      tags: ['material', 'pbr', 'glb-extracted'],
      size: [1, 1, 1],
      materialParams,
      source: { extractedFrom: modelAssetId || modelName, slotIndex: matSpec.slotIndex },
    });

    materialSlots.push({
      slotIndex: matSpec.slotIndex,
      name: matSpec.name,
      materialAssetId: assetId,
      materialId,
      sourceMaterialIndex: matSpec.sourceMaterialIndex,
    });

    legacyMaterialSummaries.push({
      name: matSpec.name,
      color: matSpec.color,
      roughness: matSpec.roughness,
      metalness: matSpec.metalness,
    });
  }

  return {
    textureAssets: newTextureAssets,
    materialAssets: newMaterialAssets,
    materialRecords: newMaterialRecords,
    materialSlots,
    legacyMaterialSummaries,
    reusedTextures,
    warnings: parsedExtract.warnings || [],
    skippedImages: parsedExtract.skippedImages || [],
  };
}

/**
 * Extracts textures & materials from raw GLB/GLTF bytes for a model asset (used on import or on-demand Action).
 */
export async function extractGlbResourcesForModel({
  assetId = null,
  modelName = 'Model',
  glbBuffer = null,
  gltfJson = null,
  binChunk = null,
  externalResources = null,
  worldState,
  decodeCheck = null,
  idbHooks = null,
} = {}) {
  const defaultDecodeCheck = decodeCheck || (typeof createImageBitmap === 'function'
    ? async (bytes, mimeType) => {
        try {
          const bmp = await createImageBitmap(new Blob([bytes], { type: mimeType }));
          bmp.close?.();
          return { valid: true };
        } catch (err) {
          return { valid: false, reason: err?.message || 'createImageBitmap failed' };
        }
      }
    : null);

  const parsedExtract = await extractGltfEmbeddedData({
    glbBuffer,
    gltfJson,
    binChunk,
    externalResources,
    modelName,
    decodeCheck: defaultDecodeCheck,
  });

  const prepared = await prepareExtractedGlbAssets({
    modelAssetId: assetId,
    modelName,
    parsedExtract,
    worldState,
    idbHooks,
  });

  return {
    ok: true,
    ...prepared,
  };
}

/**
 * Reads an existing Library model asset (.glb/.gltf from IndexedDB or static path)
 * and prepares ExtractGlbMaterialsCommand payload.
 */
export async function extractResourcesFromExistingModelAsset({
  assetId,
  worldState,
  fetchFn = globalThis.fetch?.bind(globalThis),
  decodeCheck = null,
  idbHooks = null,
} = {}) {
  const asset = worldState.getAsset(assetId);
  if (!asset) throw new Error(`Asset "${assetId}" không tồn tại.`);
  if (asset.type && asset.type !== 'model') {
    throw new Error(`Chỉ model GLB/GLTF mới tách được material/texture (đang chọn: ${asset.type}).`);
  }

  const getBundle = idbHooks?.getAssetBundleFromIDB || getAssetBundleFromIDB;
  let glbBuffer = null;
  let gltfJson = null;
  const externalResources = new Map();

  const bundle = await getBundle(assetId).catch(() => null);
  if (bundle?.mainBuffer) {
    if (/\.glb$/i.test(bundle.mainFileName || asset.path || '')) {
      glbBuffer = bundle.mainBuffer;
    } else if (/\.gltf$/i.test(bundle.mainFileName || asset.path || '')) {
      gltfJson = JSON.parse(new TextDecoder().decode(new Uint8Array(bundle.mainBuffer)));
      for (const res of bundle.resources || []) {
        if (res?.buffer && res?.uri) {
          externalResources.set(res.uri, new Uint8Array(res.buffer));
        }
      }
    }
  } else if (asset.path && typeof fetchFn === 'function') {
    const url = asset.path.startsWith('/') ? asset.path : `/${asset.path}`;
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`Không tải được model "${asset.path}" (HTTP ${res.status}).`);
    const ab = await res.arrayBuffer();
    if (/\.glb$/i.test(asset.path)) {
      glbBuffer = ab;
    } else {
      gltfJson = JSON.parse(new TextDecoder().decode(new Uint8Array(ab)));
    }
  }

  if (!glbBuffer && !gltfJson) {
    throw new Error(`Không tìm thấy dữ liệu nhị phân GLB/GLTF cho "${asset.name}".`);
  }

  return extractGlbResourcesForModel({
    assetId,
    modelName: asset.name,
    glbBuffer,
    gltfJson,
    externalResources,
    worldState,
    decodeCheck,
    idbHooks,
  });
}
