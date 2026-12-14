/**
 * SKY-8-ARCHIVE — Streaming / Chunked .tbeat Project Package Engine
 * Format: standard ZIP (.tbeat) containing:
 *  - manifest.json (package format, schemaVersion, worldChecksum, per-blob SHA-256 + CRC32)
 *  - world.json (metadata & scene graph ONLY; zero inline binary data)
 *  - assets/{sha256}.{ext} (deduplicated binary blobs discovered via importer registry)
 *
 * Designed for large archives (100MB+): writes and reads in streaming chunks + random-access
 * Central Directory slicing without allocating the entire archive in one contiguous buffer.
 */

import {
  buildManifest,
  deleteAssetBundleFromIDB,
  deleteContentBlobFromIDB,
  deleteSharedResourceFromIDB,
  getAssetBundleFromIDB,
  getContentBlobFromIDB,
  hasAssetBundleInIDB,
  hasContentBlobInIDB,
  saveAssetBundleRecordToIDB,
  saveContentBlobToIDB,
  saveSharedResourceRecordToIDB,
  verifyManifest,
} from './storage.js';
import { validateWorld } from './validation.js';
import {
  CURRENT_MAX_SCHEMA_VERSION,
  OPEN_WORLD_SCHEMA_VERSION,
  ZONE_WORLD_SCHEMA_VERSION,
  dryRunZoneWorldMigration,
  getWorldSchemaVersion,
  migrateZoneWorldToV2,
} from './migration.js';
import { collectAssetPackageBlobs, sha256Hex } from './importers/registry.js';
import { normalizeAssetCatalog } from './ai/catalog.js';
import { MergeProjectPackageCommand, RelinkAssetsCommand } from './commands.js';
import { deepClone } from './state.js';

export const TBEAT_PACKAGE_FORMAT = 'tbeat-project-package';
export const TBEAT_PACKAGE_VERSION = 2;
export const TBEAT_DEFAULT_CHUNK_SIZE = 1024 * 1024; // 1 MiB streaming chunks

const COMPRESSED_BINARY_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'mp3', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'webm', 'glb', 'zip', 'tbeat',
]);

// Precomputed fast IEEE 802.3 CRC32 table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Update(crc, bytes) {
  let c = crc >>> 0;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

export function crc32Bytes(bytes) {
  return (crc32Update(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

function safeArchivePath(value) {
  const normalized = String(value || '').replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) {
    throw new Error(`Đường dẫn entry không an toàn: ${value || '(trống)'}.`);
  }
  const parts = normalized.split('/').filter((part) => part && part !== '.');
  if (!parts.length || parts.some((part) => part === '..')) {
    throw new Error(`Đường dẫn entry không an toàn: ${value}.`);
  }
  return parts.join('/');
}

function guessExtension(name = '', mimeType = '', fallback = 'bin') {
  const clean = String(name || '').split('?')[0].split('#')[0];
  const m = clean.match(/\.([a-z0-9]{1,8})$/i);
  if (m) return m[1].toLowerCase();
  const mime = String(mimeType || '').toLowerCase();
  const byMime = {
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
  return byMime[mime] || fallback;
}

function hasDeflateStreams() {
  return typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
}

function shouldCompressEntry(name, compressOption) {
  if (!compressOption || !hasDeflateStreams()) return false;
  const ext = guessExtension(name, '', '');
  return !COMPRESSED_BINARY_EXTS.has(ext);
}

function toChunkSource(input) {
  if (typeof input === 'string') {
    const bytes = new TextEncoder().encode(input);
    return {
      size: bytes.byteLength,
      sliceBytes: async (start, end) => bytes.subarray(start, end),
    };
  }
  if (input instanceof Uint8Array) {
    return {
      size: input.byteLength,
      sliceBytes: async (start, end) => input.subarray(start, end),
    };
  }
  if (input instanceof ArrayBuffer) {
    const bytes = new Uint8Array(input);
    return {
      size: bytes.byteLength,
      sliceBytes: async (start, end) => bytes.subarray(start, end),
    };
  }
  if (input && typeof input.size === 'number' && typeof input.slice === 'function') {
    return {
      size: input.size,
      sliceBytes: async (start, end) => {
        const sliced = input.slice(start, end);
        if (sliced instanceof Uint8Array) return sliced;
        if (sliced instanceof ArrayBuffer) return new Uint8Array(sliced);
        if (typeof sliced?.arrayBuffer === 'function') return new Uint8Array(await sliced.arrayBuffer());
        return new Uint8Array(await sliced);
      },
    };
  }
  throw new Error('Nguồn dữ liệu ZIP không hỗ trợ chunking.');
}

async function* iterateSourceChunks(source, chunkSize = TBEAT_DEFAULT_CHUNK_SIZE, signal = null) {
  const adapter = toChunkSource(source);
  for (let offset = 0; offset < adapter.size; offset += chunkSize) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const end = Math.min(adapter.size, offset + chunkSize);
    yield await adapter.sliceBytes(offset, end);
  }
}

async function* deflateChunkStream(source, chunkSize, signal, onUncompressedChunk) {
  const ds = new CompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const pump = (async () => {
    try {
      for await (const chunk of iterateSourceChunks(source, chunkSize, signal)) {
        onUncompressedChunk?.(chunk);
        await writer.write(chunk);
      }
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => {});
      throw error;
    }
  })();

  let pumpError = null;
  pump.catch((err) => {
    pumpError = err;
  });

  while (true) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const { value, done } = await reader.read();
    if (done) break;
    if (value?.byteLength) yield value;
  }
  await pump;
  if (pumpError) throw pumpError;
}

/**
 * Streaming ZIP writer.
 * Writes entry-by-entry in bounded chunks to either a writable sink or an array of Blob/Uint8Array parts
 * (never copying all entries into one contiguous 100MB+ Uint8Array).
 */
export class StreamingZipWriter {
  constructor({ writeChunk, chunkSize = TBEAT_DEFAULT_CHUNK_SIZE, compress = true } = {}) {
    if (typeof writeChunk !== 'function') throw new Error('StreamingZipWriter requires writeChunk.');
    this._writeChunk = writeChunk;
    this._chunkSize = chunkSize;
    this._compress = Boolean(compress);
    this._offset = 0;
    this._records = [];
    this._encoder = new TextEncoder();
  }

  async _emit(bytes) {
    if (!bytes?.byteLength) return;
    await this._writeChunk(bytes);
    this._offset += bytes.byteLength;
  }

  async addEntry(rawName, source, { compress = this._compress, signal = null } = {}) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const name = safeArchivePath(rawName);
    const nameBytes = this._encoder.encode(name);
    const adapter = toChunkSource(source);
    const useDeflate = shouldCompressEntry(name, compress) && adapter.size > 0;
    const method = useDeflate ? 8 : 0;
    const flags = useDeflate ? (0x0800 | 0x0008) : 0x0800; // UTF-8 + Data Descriptor when deflated
    const localOffset = this._offset;

    const header = new Uint8Array(30 + nameBytes.length);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, 0x04034b50, true);
    hv.setUint16(4, 20, true);
    hv.setUint16(6, flags, true);
    hv.setUint16(8, method, true);
    hv.setUint32(14, 0, true); // CRC (filled in descriptor for deflate, or buffered/rewritten below? Wait: for method=0 we stream & write descriptor OR precompute CRC!)
    hv.setUint32(18, useDeflate ? 0 : adapter.size, true);
    hv.setUint32(22, useDeflate ? 0 : adapter.size, true);
    hv.setUint16(26, nameBytes.length, true);
    header.set(nameBytes, 30);

    // For method=0 (stored) we always use Data Descriptor (flag 0x0008) when source is streamed
    // so we compute CRC in a single pass! Wait: using flag 0x0008 on any streamed entry keeps single-pass O(chunkSize) RAM!
    // For small stored entries (< chunkSize) we can write exact header cleanly without 0x0008 for max interoperability.
    const smallSingleChunk = !useDeflate && adapter.size <= this._chunkSize;
    let crcAcc = 0xffffffff;
    let uncompressedSize = 0;
    let compressedSize = 0;

    if (smallSingleChunk) {
      const data = adapter.size > 0 ? await adapter.sliceBytes(0, adapter.size) : new Uint8Array(0);
      const crc = crc32Bytes(data);
      hv.setUint16(6, 0x0800, true);
      hv.setUint32(14, crc, true);
      hv.setUint32(18, data.byteLength, true);
      hv.setUint32(22, data.byteLength, true);
      await this._emit(header);
      await this._emit(data);
      crcAcc = crc;
      uncompressedSize = data.byteLength;
      compressedSize = data.byteLength;
    } else if (!useDeflate) {
      // Stored large stream using single-pass Data Descriptor (flag 0x0008)
      hv.setUint16(6, 0x0800 | 0x0008, true);
      hv.setUint32(18, 0, true);
      hv.setUint32(22, 0, true);
      await this._emit(header);
      for await (const chunk of iterateSourceChunks(source, this._chunkSize, signal)) {
        crcAcc = crc32Update(crcAcc, chunk);
        uncompressedSize += chunk.byteLength;
        compressedSize += chunk.byteLength;
        await this._emit(chunk);
      }
      crcAcc = (crcAcc ^ 0xffffffff) >>> 0;
      const desc = new Uint8Array(16);
      const dv = new DataView(desc.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(4, crcAcc, true);
      dv.setUint32(8, compressedSize, true);
      dv.setUint32(12, uncompressedSize, true);
      await this._emit(desc);
    } else {
      await this._emit(header);
      for await (const outChunk of deflateChunkStream(source, this._chunkSize, signal, (inChunk) => {
        crcAcc = crc32Update(crcAcc, inChunk);
        uncompressedSize += inChunk.byteLength;
      })) {
        compressedSize += outChunk.byteLength;
        await this._emit(outChunk);
      }
      crcAcc = (crcAcc ^ 0xffffffff) >>> 0;
      const desc = new Uint8Array(16);
      const dv = new DataView(desc.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(4, crcAcc, true);
      dv.setUint32(8, compressedSize, true);
      dv.setUint32(12, uncompressedSize, true);
      await this._emit(desc);
    }

    this._records.push({
      nameBytes,
      flags: smallSingleChunk ? 0x0800 : (0x0800 | 0x0008),
      method,
      crc: crcAcc >>> 0,
      compressedSize,
      uncompressedSize,
      localOffset,
    });
    return { crc: crcAcc >>> 0, compressedSize, uncompressedSize };
  }

  async finalize() {
    const cdOffset = this._offset;
    for (const rec of this._records) {
      const central = new Uint8Array(46 + rec.nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, rec.flags, true);
      cv.setUint16(10, rec.method, true);
      cv.setUint32(16, rec.crc, true);
      cv.setUint32(20, rec.compressedSize, true);
      cv.setUint32(24, rec.uncompressedSize, true);
      cv.setUint16(28, rec.nameBytes.length, true);
      cv.setUint32(42, rec.localOffset, true);
      central.set(rec.nameBytes, 46);
      await this._emit(central);
    }
    const cdSize = this._offset - cdOffset;
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, this._records.length, true);
    ev.setUint16(10, this._records.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, cdOffset, true);
    await this._emit(eocd);
    return { entryCount: this._records.length, totalBytes: this._offset };
  }
}

/**
 * Random-access ZIP archive reader that inspects only EOCD + Central Directory
 * and streams/slices individual entries on demand.
 */
export async function openZipArchiveReader(source) {
  const adapter = toChunkSource(source);
  if (adapter.size < 22) throw new Error('Tệp archive quá nhỏ hoặc bị hỏng (không có EOCD ZIP).');

  const tailLen = Math.min(65558, adapter.size);
  const tailStart = adapter.size - tailLen;
  const tailBytes = await adapter.sliceBytes(tailStart, adapter.size);
  const tailView = new DataView(tailBytes.buffer, tailBytes.byteOffset, tailBytes.byteLength);

  let eocdPos = -1;
  for (let i = tailBytes.length - 22; i >= 0; i -= 1) {
    if (tailView.getUint32(i, true) === 0x06054b50) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen === tailBytes.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) throw new Error('Tệp không phải ZIP/.tbeat hợp lệ (thiếu End of Central Directory).');

  const totalEntries = tailView.getUint16(eocdPos + 10, true);
  const cdSize = tailView.getUint32(eocdPos + 12, true);
  const cdOffset = tailView.getUint32(eocdPos + 16, true);
  if (cdOffset + cdSize > tailStart + eocdPos) {
    throw new Error('Central Directory ZIP vượt quá kích thước tệp.');
  }

  const cdBytes = await adapter.sliceBytes(cdOffset, cdOffset + cdSize);
  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map();
  let cursor = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdBytes.length || cdView.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Central Directory ZIP bị hỏng.');
    }
    const flags = cdView.getUint16(cursor + 8, true);
    const method = cdView.getUint16(cursor + 10, true);
    const crc32 = cdView.getUint32(cursor + 16, true);
    const compressedSize = cdView.getUint32(cursor + 20, true);
    const uncompressedSize = cdView.getUint32(cursor + 24, true);
    const nameLen = cdView.getUint16(cursor + 28, true);
    const extraLen = cdView.getUint16(cursor + 30, true);
    const commentLen = cdView.getUint16(cursor + 32, true);
    const localHeaderOffset = cdView.getUint32(cursor + 42, true);
    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdBytes.length) {
      throw new Error('Entry Central Directory bị cắt.');
    }
    const rawName = decoder.decode(cdBytes.subarray(cursor + 46, nameEnd));
    if (!rawName.endsWith('/')) {
      const safeName = safeArchivePath(rawName);
      entries.set(safeName, {
        name: safeName,
        flags,
        method,
        crc32,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }
    cursor = nameEnd + extraLen + commentLen;
  }

  async function resolveDataRange(entry) {
    if (entry.localHeaderOffset + 30 > adapter.size) {
      throw new Error(`Local Header của ${entry.name} bị cắt.`);
    }
    const lh = await adapter.sliceBytes(entry.localHeaderOffset, entry.localHeaderOffset + 30);
    const lv = new DataView(lh.buffer, lh.byteOffset, lh.byteLength);
    if (lv.getUint32(0, true) !== 0x04034b50) {
      throw new Error(`Local File Header của ${entry.name} không hợp lệ.`);
    }
    const nameLen = lv.getUint16(26, true);
    const extraLen = lv.getUint16(28, true);
    const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > adapter.size) {
      throw new Error(`Dữ liệu của ${entry.name} vượt quá kích thước archive.`);
    }
    return { dataStart, dataEnd };
  }

  async function* streamEntry(name, { chunkSize = TBEAT_DEFAULT_CHUNK_SIZE, signal = null } = {}) {
    const entry = entries.get(safeArchivePath(name));
    if (!entry) throw new Error(`Không tìm thấy entry "${name}" trong archive.`);
    if (entry.method !== 0 && entry.method !== 8) {
      throw new Error(`Phương thức nén ZIP (${entry.method}) của ${name} chưa được hỗ trợ.`);
    }
    const { dataStart, dataEnd } = await resolveDataRange(entry);
    let crcAcc = 0xffffffff;
    let totalOut = 0;

    if (entry.method === 0) {
      for (let off = dataStart; off < dataEnd; off += chunkSize) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const chunk = await adapter.sliceBytes(off, Math.min(dataEnd, off + chunkSize));
        totalOut += chunk.byteLength;
        if (totalOut > entry.uncompressedSize) {
          throw new Error(`Kích thước giải nén ${name} vượt quá khai báo (nghi vấn ZIP bomb).`);
        }
        crcAcc = crc32Update(crcAcc, chunk);
        yield chunk;
      }
    } else {
      if (typeof DecompressionStream !== 'function') {
        throw new Error('Trình duyệt/Node hiện tại không hỗ trợ DecompressionStream deflate-raw.');
      }
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const reader = ds.readable.getReader();
      let pumpErr = null;
      const pump = (async () => {
        try {
          for (let off = dataStart; off < dataEnd; off += chunkSize) {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            const slice = await adapter.sliceBytes(off, Math.min(dataEnd, off + chunkSize));
            await writer.write(slice);
          }
          await writer.close();
        } catch (err) {
          pumpErr = err;
          await writer.abort(err).catch(() => {});
        }
      })();

      while (true) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const { value, done } = await reader.read();
        if (done) break;
        if (value?.byteLength) {
          totalOut += value.byteLength;
          if (totalOut > entry.uncompressedSize) {
            throw new Error(`Kích thước giải nén ${name} vượt quá khai báo (${entry.uncompressedSize} bytes).`);
          }
          crcAcc = crc32Update(crcAcc, value);
          yield value;
        }
      }
      await pump;
      if (pumpErr) throw pumpErr;
    }

    if (totalOut !== entry.uncompressedSize) {
      throw new Error(`Kích thước ${name} không khớp (${totalOut} ≠ ${entry.uncompressedSize}).`);
    }
    const finalCrc = (crcAcc ^ 0xffffffff) >>> 0;
    if (finalCrc !== (entry.crc32 >>> 0)) {
      throw new Error(`CRC32 không khớp cho ${name} (${finalCrc.toString(16)} ≠ ${(entry.crc32 >>> 0).toString(16)}).`);
    }
  }

  async function readEntryBytes(name, opts = {}) {
    const entry = entries.get(safeArchivePath(name));
    if (!entry) throw new Error(`Không tìm thấy entry "${name}" trong archive.`);
    const chunks = [];
    let len = 0;
    for await (const ch of streamEntry(name, opts)) {
      chunks.push(ch);
      len += ch.byteLength;
    }
    const out = new Uint8Array(len);
    let pos = 0;
    for (const ch of chunks) {
      out.set(ch, pos);
      pos += ch.byteLength;
    }
    return out;
  }

  async function readEntryText(name, opts = {}) {
    return new TextDecoder().decode(await readEntryBytes(name, opts));
  }

  async function verifyEntryChecksum(name, { expectedSha256 = null, signal = null } = {}) {
    try {
      const bytes = await readEntryBytes(name, { signal });
      if (expectedSha256) {
        const actualSha256 = await sha256Hex(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        if (actualSha256.toLowerCase() !== expectedSha256.toLowerCase()) {
          return { ok: false, reason: `SHA-256 không khớp (${actualSha256.slice(0, 10)} ≠ ${expectedSha256.slice(0, 10)}).` };
        }
      }
      return { ok: true, byteLength: bytes.byteLength };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }

  return {
    size: adapter.size,
    entries,
    has: (name) => entries.has(safeArchivePath(name)),
    getEntry: (name) => entries.get(safeArchivePath(name)) || null,
    streamEntry,
    readEntryBytes,
    readEntryText,
    verifyEntryChecksum,
  };
}

function stripInlineBinariesFromWorld(worldData) {
  const cloned = deepClone(worldData);
  const cleanString = (val) => (typeof val === 'string' && /^data:[a-z0-9/+.-]+;base64,/i.test(val) ? '' : val);
  cloned.assets = (cloned.assets || []).map((asset) => {
    const copy = { ...asset };
    if (typeof copy.path === 'string' && /^data:/i.test(copy.path)) {
      copy.path = copy.hash ? `asset://sha256/${copy.hash}` : `asset://rel/${copy.assetId}`;
    }
    if (copy.source?.url) copy.source = { ...copy.source, url: cleanString(copy.source.url) };
    if (copy.importMetadata?.thumbnail) {
      const { thumbnail, ...restMeta } = copy.importMetadata;
      copy.importMetadata = restMeta;
    }
    return normalizeAssetCatalog(copy);
  });
  return cloned;
}

/**
 * Exports a .tbeat project archive with chunked ZIP streaming.
 * Uses importer registry to collect binary blobs without hardcoded type lists.
 */
export async function exportTbeatPackage(
  worldStateOrData,
  {
    onProgress = null,
    signal = null,
    allowMissingBlobs = false,
    writable = null,
    compress = true,
    chunkSize = TBEAT_DEFAULT_CHUNK_SIZE,
    staticFetcher = null,
    idbHooks = null,
  } = {}
) {
  const rawWorld = typeof worldStateOrData?.serializeWorld === 'function'
    ? worldStateOrData.serializeWorld()
    : deepClone(worldStateOrData);

  const validation = validateWorld(rawWorld);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors };
  }

  const worldData = stripInlineBinariesFromWorld(rawWorld);
  const assets = worldData.assets || [];
  const totalSteps = assets.length + 2;

  const uniqueBlobs = new Map(); // sha256 -> { archivePath, sha256, mimeType, byteLength, blob, name, crc32? }
  const manifestAssets = [];
  const missingAssets = [];

  try {
    for (let i = 0; i < assets.length; i += 1) {
      if (signal?.aborted) {
        return { ok: false, canceled: true, errors: ['Đã hủy export gói dự án.'] };
      }
      const asset = assets[i];
      onProgress?.({
        phase: 'collect',
        current: i + 1,
        total: totalSteps,
        label: `Thu thập ${asset.name} (${asset.type || 'model'})`,
      });

      const collected = await collectAssetPackageBlobs(asset, {
        getContentBlobFromIDB: idbHooks?.getContentBlobFromIDB || getContentBlobFromIDB,
        getAssetBundleFromIDB: idbHooks?.getAssetBundleFromIDB || getAssetBundleFromIDB,
        fetch: staticFetcher || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null),
      });

      if (!collected.ok) {
        missingAssets.push({
          assetId: asset.assetId,
          name: asset.name,
          type: asset.type || 'model',
          expectedSha256: collected.expectedSha256 || asset.hash || null,
          reason: collected.reason || `Thiếu blob của ${asset.name}.`,
        });
        manifestAssets.push({
          assetId: asset.assetId,
          type: asset.type || 'model',
          name: asset.name,
          status: 'missing',
          sha256: collected.expectedSha256 || asset.hash || null,
          archivePath: null,
          byteLength: asset.byteLength || 0,
          mimeType: asset.mimeType || 'application/octet-stream',
          reason: collected.reason,
        });
        continue;
      }

      if (collected.kind === 'metadata-only') {
        manifestAssets.push({
          assetId: asset.assetId,
          type: asset.type || 'material',
          name: asset.name,
          status: 'ok',
          kind: 'metadata-only',
          archivePath: null,
          sha256: null,
          byteLength: 0,
        });
        continue;
      }

      const blobEntries = [];
      for (const blobItem of collected.blobs || []) {
        const sha = String(blobItem.sha256).toLowerCase();
        const ext = blobItem.ext || guessExtension(blobItem.name, blobItem.mimeType, 'bin');
        const archivePath = safeArchivePath(`assets/${sha}.${ext}`);
        if (!uniqueBlobs.has(sha)) {
          uniqueBlobs.set(sha, {
            sha256: sha,
            archivePath,
            mimeType: blobItem.mimeType || 'application/octet-stream',
            byteLength: blobItem.byteLength ?? blobItem.blob?.size ?? 0,
            name: blobItem.name || `${sha}.${ext}`,
            blob: blobItem.blob,
          });
        }
        blobEntries.push({
          role: blobItem.role,
          sha256: sha,
          archivePath: uniqueBlobs.get(sha).archivePath,
          mimeType: blobItem.mimeType || 'application/octet-stream',
          byteLength: blobItem.byteLength ?? 0,
          relativePath: blobItem.relativePath || null,
          uri: blobItem.uri || null,
          resourceKey: blobItem.resourceKey || null,
          name: blobItem.name || null,
        });
      }

      const primary = blobEntries[0] || null;
      if (collected.kind !== 'contentBlob' && primary) {
        asset.bundleManifest = {
          kind: collected.kind,
          mainSha256: collected.mainFile?.sha256 || primary.sha256,
          mainPath: collected.mainFile?.relativePath || primary.relativePath || asset.path,
          mainName: collected.mainFile?.name || primary.name || asset.name,
          mainMimeType: collected.mainFile?.mimeType || primary.mimeType,
          files: blobEntries.map((entry) => ({
            role: entry.role,
            sha256: entry.sha256,
            relativePath: entry.relativePath,
            uri: entry.uri,
            resourceKey: entry.resourceKey,
            name: entry.name,
            mimeType: entry.mimeType,
            archivePath: entry.archivePath,
          })),
        };
      }

      manifestAssets.push({
        assetId: asset.assetId,
        type: asset.type || 'model',
        name: asset.name,
        status: 'ok',
        kind: collected.kind,
        archivePath: primary?.archivePath || null,
        sha256: primary?.sha256 || null,
        byteLength: blobEntries.reduce((sum, b) => sum + (b.byteLength || 0), 0),
        mimeType: primary?.mimeType || asset.mimeType || 'application/octet-stream',
        files: blobEntries,
      });
    }

    if (missingAssets.length > 0 && !allowMissingBlobs) {
      return {
        ok: false,
        missingAssets,
        errors: missingAssets.map((m) => m.reason),
      };
    }

    if (signal?.aborted) {
      return { ok: false, canceled: true, errors: ['Đã hủy export gói dự án.'] };
    }

    const parts = [];
    const sink = writable
      ? async (chunk) => writable.write(chunk)
      : async (chunk) => {
          // Copy slice into its own part chunk so Blob holds independent bounded chunks
          parts.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
        };

    const writer = new StreamingZipWriter({ writeChunk: sink, chunkSize, compress });

    const blobList = [...uniqueBlobs.values()];
    const blobChecksums = new Map();
    for (let i = 0; i < blobList.length; i += 1) {
      if (signal?.aborted) {
        return { ok: false, canceled: true, errors: ['Đã hủy export gói dự án.'] };
      }
      const b = blobList[i];
      onProgress?.({
        phase: 'write',
        current: i + 1,
        total: blobList.length + 2,
        label: `Đóng gói ${b.name} (${Math.round((b.byteLength || 0) / 1024)} KB)`,
      });
      const written = await writer.addEntry(b.archivePath, b.blob, { signal });
      blobChecksums.set(b.sha256, {
        crc32: written.crc,
        byteLength: written.uncompressedSize,
      });
    }

    for (const ma of manifestAssets) {
      if (ma.sha256 && blobChecksums.has(ma.sha256)) {
        ma.crc32 = blobChecksums.get(ma.sha256).crc32;
      }
      for (const f of ma.files || []) {
        if (f.sha256 && blobChecksums.has(f.sha256)) {
          f.crc32 = blobChecksums.get(f.sha256).crc32;
        }
      }
    }

    const worldJsonText = JSON.stringify(worldData, null, 2);
    const worldJsonBytes = new TextEncoder().encode(worldJsonText);
    const worldChecksum = await sha256Hex(worldJsonBytes.buffer);
    const worldManifest = await buildManifest(worldData);

    const packageManifest = {
      format: TBEAT_PACKAGE_FORMAT,
      packageVersion: TBEAT_PACKAGE_VERSION,
      schemaVersion: worldData.schemaVersion ?? ZONE_WORLD_SCHEMA_VERSION,
      minReaderVersion: 1,
      maxSupportedSchemaVersion: CURRENT_MAX_SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      worldFile: 'world.json',
      worldChecksum,
      worldManifest,
      assets: manifestAssets,
      blobChecksums: Object.fromEntries(
        blobList.map((b) => [b.sha256, { archivePath: b.archivePath, ...(blobChecksums.get(b.sha256) || {}) }])
      ),
    };

    onProgress?.({
      phase: 'write',
      current: blobList.length + 1,
      total: blobList.length + 2,
      label: 'Ghi world.json & manifest.json',
    });

    await writer.addEntry('world.json', worldJsonBytes, { compress: true, signal });
    await writer.addEntry('manifest.json', JSON.stringify(packageManifest, null, 2), { compress: true, signal });

    const { totalBytes } = await writer.finalize();
    if (writable && typeof writable.close === 'function') {
      await writable.close();
    }

    const blob = writable ? null : new Blob(parts, { type: 'application/octet-stream' });
    return {
      ok: true,
      blob,
      filename: 'world-project.tbeat',
      assetCount: manifestAssets.length,
      uniqueBlobCount: blobList.length,
      missingAssets,
      totalBytes,
      manifest: packageManifest,
    };
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) {
      return { ok: false, canceled: true, errors: ['Đã hủy export gói dự án.'] };
    }
    return { ok: false, errors: [error.message] };
  }
}

export async function downloadTbeatPackage(worldState, filename = 'world-project.tbeat', options = {}) {
  const result = await exportTbeatPackage(worldState, options);
  if (!result.ok) return result;
  if (typeof document === 'undefined' || typeof globalThis.URL?.createObjectURL !== 'function') {
    return { ...result };
  }
  const url = globalThis.URL.createObjectURL(result.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => globalThis.URL.revokeObjectURL(url), 2000);
  return { ...result, filename };
}

function collectWorldIds(worldData) {
  return {
    assets: new Set((worldData?.assets || []).map((a) => a.assetId).filter(Boolean)),
    materials: new Set((worldData?.materials || []).map((m) => m.materialId).filter(Boolean)),
    objects: new Set((worldData?.objects || []).map((o) => o.objectId).filter(Boolean)),
    zones: new Set((worldData?.zones || worldData?.legacyZones || []).map((z) => z.zoneId).filter(Boolean)),
    regions: new Set((worldData?.regions || []).map((r) => r.regionId).filter(Boolean)),
    layers: new Set((worldData?.layers || []).map((l) => l.layerId).filter(Boolean)),
    terrains: new Set((worldData?.terrains || []).map((t) => t.terrainId).filter(Boolean)),
    terrainTileSets: new Set((worldData?.terrainTileSets || []).map((t) => t.terrainSetId).filter(Boolean)),
    prefabs: new Set((worldData?.prefabs || []).map((p) => p.prefabId).filter(Boolean)),
    lights: new Set((worldData?.lights || []).map((l) => l.lightId).filter(Boolean)),
    spawnPoints: new Set((worldData?.spawnPoints || []).map((s) => s.spawnId).filter(Boolean)),
    triggers: new Set((worldData?.triggers || []).map((t) => t.triggerId).filter(Boolean)),
    instanceGroups: new Set((worldData?.instanceGroups || []).map((g) => g.groupId).filter(Boolean)),
  };
}

/**
 * Non-mutating Dry-Run inspection of a .tbeat (or legacy .zip) package before import.
 * Never mutates WorldState or IndexedDB.
 */
export async function dryRunImportTbeatPackage(
  fileOrSource,
  currentWorldState = null,
  { verifyChecksums = true, onProgress = null, signal = null } = {}
) {
  try {
    const reader = await openZipArchiveReader(fileOrSource);
    const isTbeat = reader.has('manifest.json') && reader.has('world.json');
    const isLegacyZip = !isTbeat && reader.has('package-manifest.json') && reader.has('world.json');
    if (!isTbeat && !isLegacyZip) {
      return {
        ok: false,
        errors: ['Gói không chứa manifest.json / package-manifest.json và world.json hợp lệ.'],
      };
    }

    const worldJsonBytes = await reader.readEntryBytes('world.json', { signal });
    const worldData = JSON.parse(new TextDecoder().decode(worldJsonBytes));
    const rawSchemaVersion = getWorldSchemaVersion(worldData);
    if (rawSchemaVersion > CURRENT_MAX_SCHEMA_VERSION) {
      return {
        ok: false,
        schemaVersion: rawSchemaVersion,
        errors: [
          `Gói dự án dùng schemaVersion ${rawSchemaVersion}, mới hơn phiên bản tối đa được hỗ trợ (${CURRENT_MAX_SCHEMA_VERSION}). Hãy cập nhật ứng dụng trước khi mở.`,
        ],
      };
    }

    let manifest = null;
    const errors = [];
    const warnings = [];
    const missingBlobs = [];
    const corruptBlobs = [];
    let normalizedManifestAssets = [];

    if (isTbeat) {
      manifest = JSON.parse(await reader.readEntryText('manifest.json', { signal }));
      if (manifest?.format !== TBEAT_PACKAGE_FORMAT) {
        return { ok: false, errors: [`Định dạng manifest không hợp lệ: ${manifest?.format || '(trống)'}.`] };
      }
      if (Number.isInteger(manifest.schemaVersion) && manifest.schemaVersion > CURRENT_MAX_SCHEMA_VERSION) {
        return {
          ok: false,
          schemaVersion: manifest.schemaVersion,
          errors: [
            `Manifest yêu cầu schemaVersion ${manifest.schemaVersion} (hỗ trợ tối đa v${CURRENT_MAX_SCHEMA_VERSION}).`,
          ],
        };
      }
      if (manifest.worldChecksum) {
        const actualWorldHash = await sha256Hex(worldJsonBytes.buffer.slice(worldJsonBytes.byteOffset, worldJsonBytes.byteOffset + worldJsonBytes.byteLength));
        if (actualWorldHash.toLowerCase() !== manifest.worldChecksum.toLowerCase()) {
          errors.push('world.json checksum SHA-256 không khớp với manifest.json.');
        }
      }
      if (manifest.worldManifest) {
        const wmCheck = await verifyManifest(worldData, manifest.worldManifest);
        if (!wmCheck.valid) errors.push(...wmCheck.errors);
      }

      normalizedManifestAssets = Array.isArray(manifest.assets) ? manifest.assets : [];
      for (let i = 0; i < normalizedManifestAssets.length; i += 1) {
        if (signal?.aborted) return { ok: false, canceled: true, errors: ['Đã hủy kiểm tra gói dự án.'] };
        const ma = normalizedManifestAssets[i];
        onProgress?.({
          phase: 'verify',
          current: i + 1,
          total: normalizedManifestAssets.length,
          label: `Kiểm tra ${ma.name || ma.assetId}`,
        });
        if (ma.kind === 'metadata-only') continue;
        if (ma.status === 'missing') {
          missingBlobs.push({
            assetId: ma.assetId,
            name: ma.name,
            sha256: ma.sha256 || null,
            archivePath: ma.archivePath || null,
            reason: ma.reason || 'Blob không có trong gói xuất.',
          });
          continue;
        }
        const filesToCheck = Array.isArray(ma.files) && ma.files.length > 0
          ? ma.files
          : ma.archivePath
          ? [{ archivePath: ma.archivePath, sha256: ma.sha256, crc32: ma.crc32, role: 'primary', name: ma.name }]
          : [];
        if (filesToCheck.length === 0) {
          missingBlobs.push({ assetId: ma.assetId, name: ma.name, sha256: ma.sha256 || null, archivePath: null, reason: 'Thiếu đường dẫn archivePath.' });
          continue;
        }
        for (const f of filesToCheck) {
          if (!f.archivePath || !reader.has(f.archivePath)) {
            missingBlobs.push({
              assetId: ma.assetId,
              name: f.name || ma.name,
              sha256: f.sha256 || null,
              archivePath: f.archivePath || null,
              reason: `Thiếu file ${f.archivePath || '(trống)'} trong gói.`,
            });
            continue;
          }
          if (verifyChecksums) {
            const check = await reader.verifyEntryChecksum(f.archivePath, { expectedSha256: f.sha256, signal });
            if (!check.ok) {
              corruptBlobs.push({
                assetId: ma.assetId,
                name: f.name || ma.name,
                sha256: f.sha256 || null,
                archivePath: f.archivePath,
                reason: check.reason,
              });
            }
          }
        }
      }
    } else {
      // Legacy world-project.zip compatibility
      manifest = JSON.parse(await reader.readEntryText('package-manifest.json', { signal }));
      if (worldData.manifest) {
        const wmCheck = await verifyManifest(worldData, worldData.manifest);
        if (!wmCheck.valid) errors.push(...wmCheck.errors);
      }
      for (const asset of worldData.assets || []) {
        if (asset.path && !/^[a-z]+:\/\//i.test(asset.path)) {
          if (!reader.has(asset.path)) {
            missingBlobs.push({ assetId: asset.assetId, name: asset.name, archivePath: asset.path, sha256: asset.hash || null, reason: `Thiếu file ${asset.path}` });
          } else {
            normalizedManifestAssets.push({
              assetId: asset.assetId,
              type: asset.type || 'model',
              name: asset.name,
              status: 'ok',
              kind: (asset.type && asset.type !== 'model') ? 'contentBlob' : 'legacyPath',
              archivePath: asset.path,
              sha256: asset.hash || null,
              files: [{ role: 'primary', archivePath: asset.path, sha256: asset.hash || null, name: asset.name, mimeType: asset.mimeType }],
            });
          }
        }
      }
    }

    const validation = validateWorld(worldData);
    if (!validation.valid) errors.push(...validation.errors);
    if (missingBlobs.length) warnings.push(`${missingBlobs.length} asset bị thiếu dữ liệu nhị phân (sẽ đánh dấu status='missing' và dùng placeholder/Relink).`);
    if (corruptBlobs.length) warnings.push(`${corruptBlobs.length} blob bị hỏng checksum (sẽ đánh dấu status='missing' nếu import từng phần).`);

    let estimatedBytes = 0;
    for (const entry of reader.entries.values()) estimatedBytes += entry.uncompressedSize;
    let quotaEstimate = null;
    let quotaWarning = null;
    if (globalThis.navigator?.storage?.estimate) {
      try {
        quotaEstimate = await navigator.storage.estimate();
        const quota = quotaEstimate?.quota || 0;
        const used = quotaEstimate?.usage || 0;
        if (quota > 0 && used + estimatedBytes > quota * 0.9) {
          quotaWarning = `Dung lượng ước tính (${Math.round(estimatedBytes / 1024 / 1024)} MB) có thể vượt hạn mức bộ nhớ trình duyệt.`;
          warnings.push(quotaWarning);
        }
      } catch {
        // Ignore unavailable estimate
      }
    }

    const currentSerialized = typeof currentWorldState?.serializeWorld === 'function'
      ? currentWorldState.serializeWorld()
      : currentWorldState;
    const idConflicts = {};
    let conflictCount = 0;
    if (currentSerialized) {
      const existing = collectWorldIds(currentSerialized);
      const incoming = collectWorldIds(worldData);
      for (const [key, set] of Object.entries(incoming)) {
        const existingSet = existing[key] || new Set();
        const collided = [...set].filter((id) => existingSet.has(id));
        if (collided.length > 0) {
          idConflicts[key] = collided;
          conflictCount += collided.length;
        }
      }
    }

    const v1MigrationReport = rawSchemaVersion === ZONE_WORLD_SCHEMA_VERSION
      ? dryRunZoneWorldMigration(worldData)
      : null;

    return {
      ok: errors.length === 0,
      readOnly: true,
      format: isTbeat ? TBEAT_PACKAGE_FORMAT : 'legacy-world-zip',
      packageVersion: manifest?.packageVersion || 1,
      schemaVersion: rawSchemaVersion,
      requiresMigration: rawSchemaVersion === ZONE_WORLD_SCHEMA_VERSION,
      v1MigrationReport,
      estimatedBytes,
      quotaEstimate,
      quotaWarning,
      worldData,
      manifest,
      manifestAssets: normalizedManifestAssets,
      missingBlobs,
      corruptBlobs,
      idConflicts,
      conflictCount,
      counts: {
        assets: (worldData.assets || []).length,
        objects: (worldData.objects || []).length,
        materials: (worldData.materials || []).length,
        zones: (worldData.zones || worldData.legacyZones || []).length,
        regions: (worldData.regions || []).length,
      },
      warnings,
      errors,
      _reader: reader,
    };
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) {
      return { ok: false, canceled: true, errors: ['Đã hủy kiểm tra gói dự án.'] };
    }
    return { ok: false, errors: [error.message] };
  }
}

function makeRemappedId(oldId, usedSet, prefixHint = 'imp_') {
  let candidate = oldId;
  let n = 1;
  while (usedSet.has(candidate)) {
    const clean = String(oldId).replace(/_\d+$/, '');
    candidate = `${clean || prefixHint}_m${n}`;
    n += 1;
  }
  usedSet.add(candidate);
  return candidate;
}

/**
 * Merges incomingWorldData into currentWorldData, remapping all colliding IDs across
 * the entire reference graph so merge never overwrites or corrupts references.
 */
export function buildMergedWorldPayload(currentWorldData, incomingWorldData) {
  const base = deepClone(currentWorldData);
  let inc = deepClone(incomingWorldData);

  const baseIsOpen = base.schemaVersion === OPEN_WORLD_SCHEMA_VERSION;
  const incIsOpen = inc.schemaVersion === OPEN_WORLD_SCHEMA_VERSION;
  if (baseIsOpen && !incIsOpen) {
    const mig = migrateZoneWorldToV2(inc, { cellSize: base.worldSettings?.cellSize || 256 });
    if (!mig.ok) throw new Error(`Không thể chuyển World v1 sang v2 khi Merge: ${mig.errors.join('; ')}`);
    inc = mig.data;
  } else if (!baseIsOpen && incIsOpen) {
    throw new Error('Không thể Merge gói Open World v2 vào Zone World v1. Hãy mở làm dự án mới hoặc chuyển World hiện tại sang Open World.');
  }

  const baseIds = collectWorldIds(base);
  const allUsed = new Set();
  for (const s of Object.values(baseIds)) {
    for (const id of s) allUsed.add(id);
  }

  const mapAsset = new Map();
  const mapMaterial = new Map();
  const mapObject = new Map();
  const mapZone = new Map();
  const mapRegion = new Map();
  const mapLayer = new Map();
  const mapPrefab = new Map();
  const mapLight = new Map();
  const mapSpawn = new Map();
  const mapTrigger = new Map();
  const mapTerrain = new Map();
  const mapTileSet = new Map();
  const mapGroup = new Map();

  const remapOrKeep = (id, map, prefix) => {
    if (!id) return id;
    if (map.has(id)) return map.get(id);
    if (!allUsed.has(id)) {
      allUsed.add(id);
      map.set(id, id);
      return id;
    }
    const next = makeRemappedId(id, allUsed, prefix);
    map.set(id, next);
    return next;
  };

  for (const a of inc.assets || []) remapOrKeep(a.assetId, mapAsset, 'asset');
  for (const m of inc.materials || []) remapOrKeep(m.materialId, mapMaterial, 'mat');
  for (const z of inc.zones || inc.legacyZones || []) remapOrKeep(z.zoneId, mapZone, 'zone');
  for (const r of inc.regions || []) remapOrKeep(r.regionId, mapRegion, 'reg');
  for (const l of inc.layers || []) remapOrKeep(l.layerId, mapLayer, 'layer');
  for (const p of inc.prefabs || []) remapOrKeep(p.prefabId, mapPrefab, 'prefab');
  for (const o of inc.objects || []) remapOrKeep(o.objectId, mapObject, 'obj');
  for (const l of inc.lights || []) remapOrKeep(l.lightId, mapLight, 'light');
  for (const s of inc.spawnPoints || []) remapOrKeep(s.spawnId, mapSpawn, 'spawn');
  for (const t of inc.triggers || []) remapOrKeep(t.triggerId, mapTrigger, 'trigger');
  for (const tr of inc.terrains || []) remapOrKeep(tr.terrainId, mapTerrain, 'terrain');
  for (const ts of inc.terrainTileSets || []) remapOrKeep(ts.terrainSetId, mapTileSet, 'tileset');
  for (const g of inc.instanceGroups || []) remapOrKeep(g.groupId, mapGroup, 'igroup');

  const mergedAssets = (inc.assets || []).map((a) => {
    const nextId = mapAsset.get(a.assetId);
    const out = { ...a, assetId: nextId };
    if (out.materialRef && mapMaterial.has(out.materialRef)) out.materialRef = mapMaterial.get(out.materialRef);
    if (out.maps && typeof out.maps === 'object') {
      const nextMaps = {};
      for (const [ch, ref] of Object.entries(out.maps)) {
        if (typeof ref === 'string') nextMaps[ch] = mapAsset.get(ref) || ref;
        else if (ref && typeof ref === 'object') nextMaps[ch] = { ...ref, assetId: mapAsset.get(ref.assetId) || ref.assetId };
        else nextMaps[ch] = ref;
      }
      out.maps = nextMaps;
    }
    return normalizeAssetCatalog(out);
  });

  const mergedMaterials = (inc.materials || []).map((m) => {
    const out = { ...m, materialId: mapMaterial.get(m.materialId) };
    if (out.maps && typeof out.maps === 'object') {
      const nextMaps = {};
      for (const [ch, ref] of Object.entries(out.maps)) {
        if (typeof ref === 'string') nextMaps[ch] = mapAsset.get(ref) || ref;
        else if (ref && typeof ref === 'object') nextMaps[ch] = { ...ref, assetId: mapAsset.get(ref.assetId) || ref.assetId };
        else nextMaps[ch] = ref;
      }
      out.maps = nextMaps;
    }
    return out;
  });

  const remapMaterialSlots = (slots) => {
    if (!slots || typeof slots !== 'object') return slots;
    const next = {};
    for (const [slotName, matId] of Object.entries(slots)) {
      next[slotName] = matId ? (mapMaterial.get(matId) || matId) : matId;
    }
    return next;
  };

  const mergedObjects = (inc.objects || []).map((o) => {
    const out = {
      ...o,
      objectId: mapObject.get(o.objectId),
      parentId: o.parentId ? (mapObject.get(o.parentId) || o.parentId) : null,
      assetId: o.assetId ? (mapAsset.get(o.assetId) || o.assetId) : null,
      materialRef: o.materialRef ? (mapMaterial.get(o.materialRef) || o.materialRef) : null,
    };
    if (out.zoneId) out.zoneId = mapZone.get(out.zoneId) || out.zoneId;
    if (out.legacyZoneId) out.legacyZoneId = mapZone.get(out.legacyZoneId) || out.legacyZoneId;
    if (out.layerId) out.layerId = mapLayer.get(out.layerId) || out.layerId;
    if (Array.isArray(out.regionIds)) out.regionIds = out.regionIds.map((rid) => mapRegion.get(rid) || rid);
    if (out.prefabRef?.prefabId) out.prefabRef = { ...out.prefabRef, prefabId: mapPrefab.get(out.prefabRef.prefabId) || out.prefabRef.prefabId };
    if (out.materialSlots) out.materialSlots = remapMaterialSlots(out.materialSlots);
    if (out.audio?.assetId) out.audio = { ...out.audio, assetId: mapAsset.get(out.audio.assetId) || out.audio.assetId };
    if (out.generator?.params?.materialId) {
      out.generator = {
        ...out.generator,
        params: {
          ...out.generator.params,
          materialId: mapMaterial.get(out.generator.params.materialId) || out.generator.params.materialId,
        },
      };
    }
    return out;
  });

  const mergedPrefabs = (inc.prefabs || []).map((p) => ({
    ...p,
    prefabId: mapPrefab.get(p.prefabId),
    nodes: (p.nodes || []).map((n) => ({
      ...n,
      assetId: n.assetId ? (mapAsset.get(n.assetId) || n.assetId) : n.assetId,
    })),
  }));

  base.assets = [...(base.assets || []), ...mergedAssets];
  base.materials = [...(base.materials || []), ...mergedMaterials];
  base.objects = [...(base.objects || []), ...mergedObjects];
  base.prefabs = [...(base.prefabs || []), ...mergedPrefabs];

  const remapZoneField = (item, idKey, map) => ({
    ...item,
    [idKey]: map.get(item[idKey]) || item[idKey],
    ...(item.zoneId ? { zoneId: mapZone.get(item.zoneId) || item.zoneId } : {}),
    ...(item.legacyZoneId ? { legacyZoneId: mapZone.get(item.legacyZoneId) || item.legacyZoneId } : {}),
  });

  if (baseIsOpen) {
    base.legacyZones = [...(base.legacyZones || []), ...(inc.legacyZones || []).map((z) => ({ ...z, zoneId: mapZone.get(z.zoneId) }))];
    base.regions = [...(base.regions || []), ...(inc.regions || []).map((r) => ({ ...r, regionId: mapRegion.get(r.regionId) }))];
    base.layers = [...(base.layers || []), ...(inc.layers || []).map((l) => ({ ...l, layerId: mapLayer.get(l.layerId) }))];
    base.terrainTileSets = [...(base.terrainTileSets || []), ...(inc.terrainTileSets || []).map((ts) => ({ ...ts, terrainSetId: mapTileSet.get(ts.terrainSetId) }))];

    let maxInstanceId = 0;
    for (const g of base.instanceGroups || []) {
      for (const id of g.instanceIds || []) maxInstanceId = Math.max(maxInstanceId, Number(id) || 0);
    }
    const mergedGroups = (inc.instanceGroups || []).map((g) => {
      const nextIds = (g.instanceIds || []).map(() => {
        maxInstanceId += 1;
        return maxInstanceId;
      });
      return {
        ...g,
        groupId: mapGroup.get(g.groupId),
        assetId: mapAsset.get(g.assetId) || g.assetId,
        layerId: mapLayer.get(g.layerId) || g.layerId,
        instanceIds: nextIds,
      };
    });
    base.instanceGroups = [...(base.instanceGroups || []), ...mergedGroups];
    // Rebuild cellIndex for merged Open World objects & groups cleanly
    const cellIndex = deepClone(base.cellIndex || {});
    for (const obj of mergedObjects) {
      if (!obj.cellKey) continue;
      if (!cellIndex[obj.cellKey]) cellIndex[obj.cellKey] = { objects: [], groups: [], instanceGroups: [], bytes: 0, checksum: null, version: 1 };
      cellIndex[obj.cellKey].objects.push(obj.objectId);
      if (obj.type === 'group' || obj.type === 'building') cellIndex[obj.cellKey].groups.push(obj.objectId);
    }
    for (const grp of mergedGroups) {
      if (!grp.cellKey) continue;
      if (!cellIndex[grp.cellKey]) cellIndex[grp.cellKey] = { objects: [], groups: [], instanceGroups: [], bytes: 0, checksum: null, version: 1 };
      cellIndex[grp.cellKey].instanceGroups ||= [];
      cellIndex[grp.cellKey].instanceGroups.push(grp.groupId);
    }
    base.cellIndex = cellIndex;
  } else {
    base.zones = [...(base.zones || []), ...(inc.zones || []).map((z) => ({ ...z, zoneId: mapZone.get(z.zoneId) }))];
  }

  base.lights = [...(base.lights || []), ...(inc.lights || []).map((l) => remapZoneField(l, 'lightId', mapLight))];
  base.spawnPoints = [...(base.spawnPoints || []), ...(inc.spawnPoints || []).map((s) => remapZoneField(s, 'spawnId', mapSpawn))];
  base.triggers = [...(base.triggers || []), ...(inc.triggers || []).map((t) => remapZoneField(t, 'triggerId', mapTrigger))];
  base.terrains = [...(base.terrains || []), ...(inc.terrains || []).map((tr) => remapZoneField(tr, 'terrainId', mapTerrain))];

  if (!base.environment && inc.environment) {
    const mergedEnv = deepClone(inc.environment);
    if (mergedEnv.sky?.textureAssetId) {
      mergedEnv.sky.textureAssetId = mapAsset.get(mergedEnv.sky.textureAssetId) || mergedEnv.sky.textureAssetId;
    }
    if (mergedEnv.sky?.hdriAssetId) {
      mergedEnv.sky.hdriAssetId = mapAsset.get(mergedEnv.sky.hdriAssetId) || mergedEnv.sky.hdriAssetId;
    }
    if (mergedEnv.celestial?.moon?.textureAssetId) {
      mergedEnv.celestial.moon.textureAssetId = mapAsset.get(mergedEnv.celestial.moon.textureAssetId) || mergedEnv.celestial.moon.textureAssetId;
    }
    if (mergedEnv.celestial?.stars?.milkyWayAssetId) {
      mergedEnv.celestial.stars.milkyWayAssetId = mapAsset.get(mergedEnv.celestial.stars.milkyWayAssetId) || mergedEnv.celestial.stars.milkyWayAssetId;
    }
    if (Array.isArray(mergedEnv.bindings)) {
      mergedEnv.bindings = mergedEnv.bindings.map((b) => {
        if (!b || !b.targetId) return b;
        const mapForType = b.targetType === 'light'
          ? mapLight
          : b.targetType === 'object' || b.targetType === 'audio'
            ? mapObject
            : b.targetType === 'material'
              ? mapMaterial
              : b.targetType === 'region'
                ? mapRegion
                : null;
        return {
          ...b,
          targetId: mapForType?.get(b.targetId) || b.targetId,
        };
      });
    }
    base.environment = mergedEnv;
  }

  return {
    mergedWorldData: base,
    idMaps: {
      assets: Object.fromEntries(mapAsset),
      materials: Object.fromEntries(mapMaterial),
      objects: Object.fromEntries(mapObject),
      zones: Object.fromEntries(mapZone),
    },
  };
}

/**
 * Applies a previously dry-run .tbeat package into IDB & WorldState with atomic rollback on error.
 */
export async function applyTbeatPackageImport(
  dryRunResult,
  {
    mode = 'replace',
    worldState,
    commandManager = null,
    onProgress = null,
    signal = null,
    allowPartialMissing = true,
    migrateToV2 = false,
    _simulateMidError = false,
    idbHooks = null,
  } = {}
) {
  if (!dryRunResult || !dryRunResult._reader || !dryRunResult.worldData) {
    return { ok: false, errors: ['Cần chạy Dry-run hợp lệ trước khi import gói dự án.'] };
  }
  if (!dryRunResult.ok) {
    return { ok: false, errors: dryRunResult.errors || ['Dry-run phát hiện lỗi; không thể import.'] };
  }
  if (!worldState) {
    return { ok: false, errors: ['Thiếu WorldState để áp dụng gói dự án.'] };
  }

  const hooks = {
    hasContentBlobInIDB,
    saveContentBlobToIDB,
    deleteContentBlobFromIDB,
    hasAssetBundleInIDB,
    saveAssetBundleRecordToIDB,
    saveSharedResourceRecordToIDB,
    deleteAssetBundleFromIDB,
    deleteSharedResourceFromIDB,
    ...(idbHooks || {}),
  };

  const reader = dryRunResult._reader;
  const manifestAssets = dryRunResult.manifestAssets || [];
  const missingSet = new Set((dryRunResult.missingBlobs || []).map((m) => m.assetId));
  const corruptSet = new Set((dryRunResult.corruptBlobs || []).map((m) => m.assetId));

  if (!allowPartialMissing && (missingSet.size > 0 || corruptSet.size > 0)) {
    return {
      ok: false,
      errors: ['Gói thiếu hoặc hỏng blob tài nguyên và chế độ partial missing đã tắt.'],
    };
  }

  const preSnapshot = worldState.serializeWorld();
  const preActiveZoneId = worldState.getActiveZoneId();
  const preSelection = worldState.getSelection();

  const staged = {
    contentHashes: [],
    bundleAssetIds: [],
    sharedKeys: [],
  };

  const rollbackStaged = async () => {
    for (const hash of staged.contentHashes) {
      await hooks.deleteContentBlobFromIDB(hash).catch(() => {});
    }
    for (const assetId of staged.bundleAssetIds) {
      await hooks.deleteAssetBundleFromIDB(assetId).catch(() => {});
    }
    for (const rKey of staged.sharedKeys) {
      await hooks.deleteSharedResourceFromIDB(rKey).catch(() => {});
    }
    worldState.replaceWorldData(preSnapshot, {
      activeZoneId: preActiveZoneId,
      selection: preSelection,
      reason: 'import-package-rollback',
    });
  };

  try {
    let incomingWorld = deepClone(dryRunResult.worldData);
    if (migrateToV2 && getWorldSchemaVersion(incomingWorld) === ZONE_WORLD_SCHEMA_VERSION) {
      const mig = migrateZoneWorldToV2(incomingWorld);
      if (!mig.ok) throw new Error(mig.errors.join('; '));
      incomingWorld = mig.data;
    }

    // Compute merge mapping BEFORE writing assetBundles so remapped assetId gets its IDB bundle under target assetId!
    let targetWorldForState = incomingWorld;
    let idMaps = { assets: {} };
    if (mode === 'merge') {
      const merged = buildMergedWorldPayload(preSnapshot, incomingWorld);
      targetWorldForState = merged.mergedWorldData;
      idMaps = merged.idMaps;
    }

    const assetStatusByOrigId = new Map();

    for (let i = 0; i < manifestAssets.length; i += 1) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (_simulateMidError && i >= Math.floor(manifestAssets.length / 2)) {
        throw new Error('Simulated mid-import error after partial IDB writes');
      }

      const ma = manifestAssets[i];
      onProgress?.({
        phase: 'restore',
        current: i + 1,
        total: manifestAssets.length + 1,
        label: `Khôi phục ${ma.name || ma.assetId}`,
      });

      if (ma.kind === 'metadata-only') {
        assetStatusByOrigId.set(ma.assetId, { status: 'ok' });
        continue;
      }

      if (missingSet.has(ma.assetId) || corruptSet.has(ma.assetId) || ma.status === 'missing') {
        if (!allowPartialMissing) {
          throw new Error(`Thiếu hoặc hỏng dữ liệu cho ${ma.name || ma.assetId}.`);
        }
        assetStatusByOrigId.set(ma.assetId, {
          status: 'missing',
          missingReason: corruptSet.has(ma.assetId)
            ? 'Blob checksum không khớp trong gói.'
            : 'Thiếu dữ liệu blob trong gói.',
        });
        continue;
      }

      const targetAssetId = mode === 'merge' ? (idMaps.assets?.[ma.assetId] || ma.assetId) : ma.assetId;
      const files = Array.isArray(ma.files) && ma.files.length > 0
        ? ma.files
        : ma.archivePath
        ? [{ role: 'primary', archivePath: ma.archivePath, sha256: ma.sha256, mimeType: ma.mimeType, name: ma.name }]
        : [];

      if (ma.kind === 'contentBlob') {
        const primary = files[0];
        const bytes = await reader.readEntryBytes(primary.archivePath, { signal });
        const actualSha = await sha256Hex(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        if (primary.sha256 && actualSha.toLowerCase() !== primary.sha256.toLowerCase()) {
          if (!allowPartialMissing) throw new Error(`SHA-256 sai cho ${ma.name}`);
          assetStatusByOrigId.set(ma.assetId, { status: 'missing', missingReason: 'SHA-256 blob bị hỏng.' });
          continue;
        }
        const alreadyStored = await hooks.hasContentBlobInIDB(actualSha);
        if (!alreadyStored) {
          await hooks.saveContentBlobToIDB({
            hash: actualSha,
            buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            mimeType: primary.mimeType || ma.mimeType || 'application/octet-stream',
            name: primary.name || ma.name,
          });
          staged.contentHashes.push(actualSha);
        }
        assetStatusByOrigId.set(ma.assetId, { status: 'ok', hash: actualSha });
      } else {
        // Model bundle restoration
        const mainItem = files.find((f) => f.role === 'bundle-main') || files[0];
        if (!mainItem) {
          assetStatusByOrigId.set(ma.assetId, { status: 'missing', missingReason: 'Thiếu file chính model.' });
          continue;
        }
        const mainBytes = await reader.readEntryBytes(mainItem.archivePath, { signal });
        const mainSha = await sha256Hex(mainBytes.buffer.slice(mainBytes.byteOffset, mainBytes.byteOffset + mainBytes.byteLength));
        if (mainItem.sha256 && mainSha.toLowerCase() !== mainItem.sha256.toLowerCase()) {
          if (!allowPartialMissing) throw new Error(`SHA-256 model sai cho ${ma.name}`);
          assetStatusByOrigId.set(ma.assetId, { status: 'missing', missingReason: 'File model bị hỏng checksum.' });
          continue;
        }

        const alreadyBundle = await hooks.hasAssetBundleInIDB(targetAssetId);
        if (ma.kind === 'modelBundleFiles') {
          const bundleFiles = [];
          for (const f of files) {
            const fb = await reader.readEntryBytes(f.archivePath, { signal });
            bundleFiles.push({
              name: f.relativePath || f.name || 'model.glb',
              type: f.mimeType || 'application/octet-stream',
              buffer: fb.buffer.slice(fb.byteOffset, fb.byteOffset + fb.byteLength),
            });
          }
          if (!alreadyBundle) staged.bundleAssetIds.push(targetAssetId);
          await hooks.saveAssetBundleRecordToIDB({
            assetId: targetAssetId,
            mainFileName: mainItem.name || mainItem.relativePath || `${ma.name}.glb`,
            files: bundleFiles,
          });
        } else {
          const resourceRefs = [];
          for (const f of files.filter((entry) => entry.role === 'bundle-resource')) {
            const rb = await reader.readEntryBytes(f.archivePath, { signal });
            const rKey = f.resourceKey || `pkg_${f.sha256}`;
            staged.sharedKeys.push(rKey);
            await hooks.saveSharedResourceRecordToIDB({
              resourceKey: rKey,
              path: f.relativePath || f.name,
              name: f.name || 'resource.bin',
              type: f.mimeType || 'application/octet-stream',
              buffer: rb.buffer.slice(rb.byteOffset, rb.byteOffset + rb.byteLength),
            });
            resourceRefs.push({
              uri: f.uri || f.name,
              resourceKey: rKey,
              name: f.name,
              path: f.relativePath || f.name,
            });
          }
          if (!alreadyBundle) staged.bundleAssetIds.push(targetAssetId);
          await hooks.saveAssetBundleRecordToIDB({
            assetId: targetAssetId,
            mainFileName: mainItem.name || `${ma.name}.glb`,
            mainPath: mainItem.relativePath || mainItem.name || `${ma.name}.glb`,
            mainFileType: mainItem.mimeType || 'model/gltf-binary',
            mainBuffer: mainBytes.buffer.slice(mainBytes.byteOffset, mainBytes.byteOffset + mainBytes.byteLength),
            resourceRefs,
          });
        }
        assetStatusByOrigId.set(ma.assetId, { status: 'ok' });
      }
    }

    if (_simulateMidError) {
      throw new Error('Simulated mid-import error before WorldState commit');
    }
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    // Apply status tags cleanly on targetWorldForState assets
    const reverseOrigByMergedId = new Map();
    if (mode === 'merge') {
      for (const [origId, mappedId] of Object.entries(idMaps.assets || {})) {
        reverseOrigByMergedId.set(mappedId, origId);
      }
    }
    targetWorldForState.assets = (targetWorldForState.assets || []).map((asset) => {
      const origId = mode === 'merge' ? (reverseOrigByMergedId.get(asset.assetId) || asset.assetId) : asset.assetId;
      const st = assetStatusByOrigId.get(origId);
      if (st?.status === 'missing') {
        return normalizeAssetCatalog({ ...asset, status: 'missing', missingReason: st.missingReason });
      }
      const next = { ...asset };
      if (next.status === 'missing') delete next.status;
      if (next.missingReason) delete next.missingReason;
      return normalizeAssetCatalog(next);
    });

    const check = validateWorld(targetWorldForState);
    if (!check.valid) {
      throw new Error(`Dữ liệu sau import không hợp lệ: ${check.errors.join('; ')}`);
    }

    onProgress?.({
      phase: 'commit',
      current: manifestAssets.length + 1,
      total: manifestAssets.length + 1,
      label: mode === 'merge' ? 'Gộp vào World hiện tại' : 'Mở World mới',
    });

    if (mode === 'merge') {
      if (commandManager) {
        commandManager.execute(new MergeProjectPackageCommand({ mergedWorldData: targetWorldForState }));
      } else {
        worldState.replaceWorldData(targetWorldForState, { reason: 'merge-project-package' });
      }
    } else {
      worldState.replaceWorldData(targetWorldForState, { reason: 'open-project-package' });
      commandManager?.clearHistory?.({ markClean: true });
    }

    const missingAssets = (targetWorldForState.assets || []).filter((a) => a.status === 'missing');
    return {
      ok: true,
      mode,
      worldData: targetWorldForState,
      restoredCount: manifestAssets.length - missingAssets.length,
      missingAssets,
      idMaps,
    };
  } catch (error) {
    await rollbackStaged();
    if (error?.name === 'AbortError' || signal?.aborted) {
      return { ok: false, canceled: true, rolledBack: true, errors: ['Đã hủy import; mọi dữ liệu đã được hoàn nguyên an toàn.'] };
    }
    return { ok: false, rolledBack: true, errors: [error.message] };
  }
}

/**
 * Matches user-supplied local files against assets with missing blobs by SHA-256 hash,
 * restores blobs to IndexedDB, and updates asset status cleanly via RelinkAssetsCommand.
 */
export async function relinkMissingAssets(
  worldState,
  files,
  { commandManager = null, onProgress = null, idbHooks = null } = {}
) {
  const fileList = [...(files || [])];
  if (!fileList.length) {
    return { ok: true, relinked: [], unmatchedFiles: [], stillMissing: [] };
  }

  const hooks = {
    saveContentBlobToIDB,
    saveAssetBundleRecordToIDB,
    ...idbHooks,
  };

  const filesBySha = new Map();
  for (let i = 0; i < fileList.length; i += 1) {
    const file = fileList[i];
    const buffer = await file.arrayBuffer();
    const sha256 = (await sha256Hex(buffer)).toLowerCase();
    filesBySha.set(sha256, { file, buffer, sha256 });
    onProgress?.({ phase: 'hash', current: i + 1, total: fileList.length, label: file.name });
  }

  const assets = worldState.getAssets();
  const matchedHashes = new Set();
  const updates = [];
  const relinked = [];

  for (const asset of assets) {
    const expectedHash = (asset.hash || asset.bundleManifest?.mainSha256 || '').toLowerCase();
    const needsRelink = asset.status === 'missing' || Boolean(asset.missingReason);
    if (!expectedHash) continue;

    // For model bundles, match mainSha256 (and optional extra files if all available)
    if ((!asset.type || asset.type === 'model') && asset.bundleManifest?.mainSha256) {
      const mainMatch = filesBySha.get(asset.bundleManifest.mainSha256.toLowerCase());
      if (mainMatch && (needsRelink || !(await hasAssetBundleInIDB(asset.assetId)))) {
        matchedHashes.add(mainMatch.sha256);
        await hooks.saveAssetBundleRecordToIDB({
          assetId: asset.assetId,
          mainFileName: asset.bundleManifest.mainName || mainMatch.file.name,
          mainPath: asset.bundleManifest.mainPath || mainMatch.file.name,
          mainFileType: mainMatch.file.type || asset.bundleManifest.mainMimeType || 'model/gltf-binary',
          mainBuffer: mainMatch.buffer,
          resourceRefs: [],
        });
        updates.push({
          assetId: asset.assetId,
          patch: { status: 'ok', missingReason: '', missingResources: [] },
        });
        relinked.push({ assetId: asset.assetId, name: asset.name, sha256: mainMatch.sha256 });
      }
      continue;
    }

    const match = filesBySha.get(expectedHash);
    if (match && (needsRelink || !(await hasContentBlobInIDB(expectedHash)))) {
      matchedHashes.add(expectedHash);
      await hooks.saveContentBlobToIDB({
        hash: expectedHash,
        buffer: match.buffer,
        mimeType: match.file.type || asset.mimeType || 'application/octet-stream',
        name: match.file.name,
      });
      updates.push({
        assetId: asset.assetId,
        patch: {
          status: 'ok',
          missingReason: '',
          path: `asset://sha256/${expectedHash}`,
        },
      });
      relinked.push({ assetId: asset.assetId, name: asset.name, sha256: expectedHash });
    }
  }

  if (updates.length > 0) {
    if (commandManager) {
      commandManager.execute(new RelinkAssetsCommand({ updates }));
    } else {
      for (const u of updates) worldState._patchAsset(u.assetId, u.patch);
      worldState.emit('assets:changed', { reason: 'relink-assets', assetIds: updates.map((u) => u.assetId) });
    }
  }

  const unmatchedFiles = [...filesBySha.values()]
    .filter((entry) => !matchedHashes.has(entry.sha256))
    .map((entry) => ({ name: entry.file.name, sha256: entry.sha256 }));

  const stillMissing = worldState.getAssets().filter((a) => a.status === 'missing');
  return { ok: true, relinked, unmatchedFiles, stillMissing };
}
