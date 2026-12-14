/**
 * Pure-JS PNG Decoder (non-premultiplied RGBA) & Heightmap/Splat Processors
 * - Works deterministically in Browser, Web Worker, and Node.js without Canvas 2D
 *   premultiplyAlpha corruption on low-alpha splat channels (e.g. A = 5).
 */

import { crc32Bytes } from '../packageArchive.js';

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

async function inflateZlib(zlibBytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream("deflate") không khả dụng trong môi trường này.');
  }
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const writePromise = (async () => {
    await writer.write(zlibBytes);
    await writer.close();
  })();
  const chunks = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value?.byteLength) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  await writePromise;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const ch of chunks) {
    out.set(ch, pos);
    pos += ch.byteLength;
  }
  return out;
}

/**
 * Decodes PNG bytes into non-premultiplied 8-bit RGBA Uint8Array.
 * Supports colorType 0 (G), 2 (RGB), 3 (PLTE+tRNS), 4 (GA), 6 (RGBA); bitDepth 8 or 16.
 */
export async function decodePngRgbaNonPremultiplied(inputBytes) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (bytes.length < 33) throw new Error('PNG quá ngắn hoặc bị hỏng.');
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIG[i]) throw new Error('Chữ ký PNG không hợp lệ.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];
  let idatTotal = 0;

  while (offset + 12 <= bytes.length) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) throw new Error(`PNG chunk ${type} bị cắt.`);

    if (type === 'IHDR') {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      const compMethod = bytes[dataStart + 10];
      const filterMethod = bytes[dataStart + 11];
      interlace = bytes[dataStart + 12];
      if (compMethod !== 0 || filterMethod !== 0) throw new Error('PNG compression/filter method không được hỗ trợ.');
      if (interlace !== 0) throw new Error('PNG interlaced (Adam7) chưa được hỗ trợ.');
      if (bitDepth !== 8 && bitDepth !== 16) throw new Error(`PNG bitDepth=${bitDepth} chưa được hỗ trợ (chỉ 8/16-bit).`);
    } else if (type === 'PLTE') {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'tRNS') {
      trns = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      const part = bytes.subarray(dataStart, dataEnd);
      idatChunks.push(part);
      idatTotal += part.byteLength;
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height || !idatTotal) throw new Error('PNG thiếu IHDR hoặc dữ liệu IDAT.');

  const zlibBuf = new Uint8Array(idatTotal);
  let pos = 0;
  for (const ch of idatChunks) {
    zlibBuf.set(ch, pos);
    pos += ch.byteLength;
  }
  const raw = await inflateZlib(zlibBuf);

  const channelsMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsMap[colorType];
  if (!channels) throw new Error(`PNG colorType=${colorType} không hợp lệ.`);

  const bytesPerSample = bitDepth === 16 ? 2 : 1;
  const bpp = channels * bytesPerSample;
  const stride = width * bpp;
  if (raw.length < height * (1 + stride)) {
    throw new Error('Dữ liệu IDAT PNG giải nén không đủ độ dài.');
  }

  const unfiltered = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const rowIn = y * (stride + 1);
    const filterType = raw[rowIn];
    const rowOut = y * stride;
    const prevRowOut = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const xVal = raw[rowIn + 1 + x];
      const a = x >= bpp ? unfiltered[rowOut + x - bpp] : 0;
      const b = y > 0 ? unfiltered[prevRowOut + x] : 0;
      const c = (y > 0 && x >= bpp) ? unfiltered[prevRowOut + x - bpp] : 0;
      let val = xVal;
      if (filterType === 1) val = (xVal + a) & 0xff;
      else if (filterType === 2) val = (xVal + b) & 0xff;
      else if (filterType === 3) val = (xVal + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (xVal + paethPredictor(a, b, c)) & 0xff;
      else if (filterType !== 0) throw new Error(`PNG filter type=${filterType} không hợp lệ.`);
      unfiltered[rowOut + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  const pixelCount = width * height;
  for (let i = 0; i < pixelCount; i += 1) {
    const src = i * bpp;
    const dst = i * 4;
    if (colorType === 6) {
      if (bytesPerSample === 1) {
        rgba[dst] = unfiltered[src];
        rgba[dst + 1] = unfiltered[src + 1];
        rgba[dst + 2] = unfiltered[src + 2];
        rgba[dst + 3] = unfiltered[src + 3];
      } else {
        rgba[dst] = unfiltered[src];
        rgba[dst + 1] = unfiltered[src + 2];
        rgba[dst + 2] = unfiltered[src + 4];
        rgba[dst + 3] = unfiltered[src + 6];
      }
    } else if (colorType === 2) {
      rgba[dst] = unfiltered[src];
      rgba[dst + 1] = unfiltered[src + bytesPerSample];
      rgba[dst + 2] = unfiltered[src + bytesPerSample * 2];
      rgba[dst + 3] = 255;
    } else if (colorType === 0) {
      const g = unfiltered[src];
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      const g = unfiltered[src];
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = unfiltered[src + bytesPerSample];
    } else if (colorType === 3) {
      const idx = unfiltered[src];
      if (!palette || idx * 3 + 2 >= palette.length) {
        rgba[dst] = 0;
        rgba[dst + 1] = 0;
        rgba[dst + 2] = 0;
        rgba[dst + 3] = 255;
      } else {
        rgba[dst] = palette[idx * 3];
        rgba[dst + 1] = palette[idx * 3 + 1];
        rgba[dst + 2] = palette[idx * 3 + 2];
        rgba[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }

  return { width, height, colorType, bitDepth, data: rgba };
}

function adler32(bytes) {
  let s1 = 1;
  let s2 = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i += 1) {
    s1 = (s1 + bytes[i]) % MOD;
    s2 = (s2 + s1) % MOD;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function makePngChunk(type, payload) {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  const crc = crc32Bytes(out.subarray(4, 8 + payload.length));
  view.setUint32(8 + payload.length, crc, false);
  return out;
}

/**
 * Deterministic uncompressed-zlib RGBA PNG encoder (works everywhere, exact bytes).
 */
export function encodeRawRgbaPng(rgba, width, height) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const src = rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba);
  if (src.length !== w * h * 4) throw new Error('RGBA buffer length mismatch for PNG encode.');

  const rowStride = w * 4 + 1;
  const scanlines = new Uint8Array(h * rowStride);
  for (let y = 0; y < h; y += 1) {
    const outOff = y * rowStride;
    scanlines[outOff] = 0;
    scanlines.set(src.subarray(y * w * 4, (y + 1) * w * 4), outOff + 1);
  }

  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(scanlines.length / maxBlock));
  const zlibLen = 2 + scanlines.length + blockCount * 5 + 4;
  const zlib = new Uint8Array(zlibLen);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let zp = 2;
  for (let off = 0; off < scanlines.length || (off === 0 && scanlines.length === 0); off += maxBlock) {
    const end = Math.min(scanlines.length, off + maxBlock);
    const len = end - off;
    const isLast = end >= scanlines.length;
    zlib[zp] = isLast ? 0x01 : 0x00;
    zlib[zp + 1] = len & 0xff;
    zlib[zp + 2] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    zlib[zp + 3] = nlen & 0xff;
    zlib[zp + 4] = (nlen >>> 8) & 0xff;
    zp += 5;
    zlib.set(scanlines.subarray(off, end), zp);
    zp += len;
    if (len === 0) break;
  }
  const adler = adler32(scanlines);
  new DataView(zlib.buffer).setUint32(zp, adler, false);

  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w, false);
  iv.setUint32(4, h, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const parts = [
    new Uint8Array(PNG_SIG),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', zlib),
    makePngChunk('IEND', new Uint8Array(0)),
  ];
  const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(totalLen);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

function cubicCatmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1) +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

/**
 * Bicubic Catmull-Rom heightmap resampling (512x512 -> 513x513) + gentle 3x3
 * smoothing pass to eliminate ~8.5 cm 8-bit quantization stair-stepping.
 */
export function heightmapPngToTerrainGrid(decodedPng, {
  minY = 0,
  maxY = 20,
  targetSize = 513,
  smoothPasses = 1,
  smoothBlend = 0.5,
} = {}) {
  const srcW = decodedPng.width;
  const srcH = decodedPng.height;
  const rgba = decodedPng.data;
  const span = Number(maxY) - Number(minY);
  const lo = Number(minY);
  const hi = Number(maxY);

  const sampleSrc = (ix, iy) => {
    const cx = Math.max(0, Math.min(srcW - 1, ix));
    const cy = Math.max(0, Math.min(srcH - 1, iy));
    const g = rgba[(cy * srcW + cx) * 4] / 255;
    return lo + g * span;
  };

  let grid = new Float32Array(targetSize * targetSize);
  for (let z = 0; z < targetSize; z += 1) {
    const sy = targetSize > 1 ? (z / (targetSize - 1)) * (srcH - 1) : 0;
    const iy = Math.floor(sy);
    const fy = sy - iy;
    for (let x = 0; x < targetSize; x += 1) {
      const sx = targetSize > 1 ? (x / (targetSize - 1)) * (srcW - 1) : 0;
      const ix = Math.floor(sx);
      const fx = sx - ix;

      const rowVals = new Array(4);
      for (let dy = -1; dy <= 2; dy += 1) {
        rowVals[dy + 1] = cubicCatmullRom(
          sampleSrc(ix - 1, iy + dy),
          sampleSrc(ix, iy + dy),
          sampleSrc(ix + 1, iy + dy),
          sampleSrc(ix + 2, iy + dy),
          fx
        );
      }
      const val = cubicCatmullRom(rowVals[0], rowVals[1], rowVals[2], rowVals[3], fy);
      grid[z * targetSize + x] = Math.max(Math.min(lo, hi), Math.min(Math.max(lo, hi), val));
    }
  }

  const passes = Math.max(0, Math.min(4, Math.round(Number(smoothPasses) || 0)));
  const alpha = Math.max(0, Math.min(1, Number(smoothBlend) ?? 0.5));
  for (let pass = 0; pass < passes; pass += 1) {
    const next = new Float32Array(grid.length);
    for (let z = 0; z < targetSize; z += 1) {
      for (let x = 0; x < targetSize; x += 1) {
        const idx = z * targetSize + x;
        const center = grid[idx];
        const l = grid[z * targetSize + Math.max(0, x - 1)];
        const r = grid[z * targetSize + Math.min(targetSize - 1, x + 1)];
        const u = grid[Math.max(0, z - 1) * targetSize + x];
        const d = grid[Math.min(targetSize - 1, z + 1) * targetSize + x];
        const avg = center * 0.5 + (l + r + u + d) * 0.125;
        next[idx] = Math.round((center * (1 - alpha) + avg * alpha) * 10000) / 10000;
      }
    }
    grid = next;
  }

  return Array.from(grid, (v) => Math.round(v * 10000) / 10000);
}

/**
 * Samples terrain grid bilinearly at world (x, z) for PKG-4 comparison against terrain.glb vertices.
 */
export function sampleTerrainGridAtWorld(grid, resolution, worldSize, x, z) {
  const half = worldSize * 0.5;
  const u = Math.max(0, Math.min(1, (x + half) / worldSize));
  const v = Math.max(0, Math.min(1, (z + half) / worldSize));
  const gx = u * (resolution - 1);
  const gz = v * (resolution - 1);
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const x1 = Math.min(resolution - 1, x0 + 1);
  const z1 = Math.min(resolution - 1, z0 + 1);
  const tx = gx - x0;
  const tz = gz - z0;
  const h00 = grid[z0 * resolution + x0] ?? 0;
  const h10 = grid[z0 * resolution + x1] ?? 0;
  const h01 = grid[z1 * resolution + x0] ?? 0;
  const h11 = grid[z1 * resolution + x1] ?? 0;
  const top = h00 * (1 - tx) + h10 * tx;
  const bot = h01 * (1 - tx) + h11 * tx;
  return top * (1 - tz) + bot * tz;
}

/**
 * Compares resampled heightmap grid against terrain.glb vertex coordinates [x, y, z, ...].
 */
export function compareTerrainGridWithGlbVertices(grid, resolution, worldSize, glbPositions) {
  const count = Math.floor((glbPositions?.length || 0) / 3);
  if (count === 0) return { sampleCount: 0, maxDiffM: 0, meanAbsDiffM: 0, rmseM: 0 };
  let maxDiffM = 0;
  let sumAbs = 0;
  let sumSq = 0;
  for (let i = 0; i < count; i += 1) {
    const vx = glbPositions[i * 3];
    const vy = glbPositions[i * 3 + 1];
    const vz = glbPositions[i * 3 + 2];
    const sampled = sampleTerrainGridAtWorld(grid, resolution, worldSize, vx, vz);
    const diff = Math.abs(sampled - vy);
    if (diff > maxDiffM) maxDiffM = diff;
    sumAbs += diff;
    sumSq += diff * diff;
  }
  return {
    sampleCount: count,
    maxDiffM: Math.round(maxDiffM * 10000) / 10000,
    meanAbsDiffM: Math.round((sumAbs / count) * 10000) / 10000,
    rmseM: Math.round(Math.sqrt(sumSq / count) * 10000) / 10000,
  };
}

/**
 * Resamples non-premultiplied RGBA splat_map (256->512) and normalizes per pixel
 * using largest-remainder integer rounding so R + G + B + A === 255 strictly.
 */
export function resampleAndNormalizeSplatRgba(decodedPng, optionsOrSize = {}) {
  const targetSize = typeof optionsOrSize === 'number'
    ? optionsOrSize
    : (Number(optionsOrSize?.targetSize) || 512);
  const srcW = decodedPng.width;
  const srcH = decodedPng.height;
  const src = decodedPng.data;
  const out = new Uint8Array(targetSize * targetSize * 4);

  const sampleChan = (fx, fy, c) => {
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(srcW - 1, x0 + 1);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const v00 = src[(y0 * srcW + x0) * 4 + c];
    const v10 = src[(y0 * srcW + x1) * 4 + c];
    const v01 = src[(y1 * srcW + x0) * 4 + c];
    const v11 = src[(y1 * srcW + x1) * 4 + c];
    const top = v00 * (1 - tx) + v10 * tx;
    const bot = v01 * (1 - tx) + v11 * tx;
    return top * (1 - ty) + bot * ty;
  };

  for (let y = 0; y < targetSize; y += 1) {
    const fy = targetSize > 1 ? (y / (targetSize - 1)) * (srcH - 1) : 0;
    for (let x = 0; x < targetSize; x += 1) {
      const fx = targetSize > 1 ? (x / (targetSize - 1)) * (srcW - 1) : 0;
      const r = sampleChan(fx, fy, 0);
      const g = sampleChan(fx, fy, 1);
      const b = sampleChan(fx, fy, 2);
      const a = sampleChan(fx, fy, 3);
      const sum = r + g + b + a;
      const dst = (y * targetSize + x) * 4;
      if (sum <= 1e-6) {
        out[dst] = 255;
        out[dst + 1] = 0;
        out[dst + 2] = 0;
        out[dst + 3] = 0;
        continue;
      }
      const exact = [
        (r / sum) * 255,
        (g / sum) * 255,
        (b / sum) * 255,
        (a / sum) * 255,
      ];
      const floors = exact.map((v) => Math.floor(v));
      let rem = 255 - (floors[0] + floors[1] + floors[2] + floors[3]);
      if (rem > 0) {
        const order = [0, 1, 2, 3].sort((i, j) => (exact[j] - floors[j]) - (exact[i] - floors[i]));
        for (let k = 0; k < rem; k += 1) {
          floors[order[k % 4]] += 1;
        }
      }
      out[dst] = floors[0];
      out[dst + 1] = floors[1];
      out[dst + 2] = floors[2];
      out[dst + 3] = floors[3];
    }
  }

  return { width: targetSize, height: targetSize, data: out };
}
