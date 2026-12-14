import { buildInstanceMatrices } from './instanceGroups.js';

const builds = new Map();

self.addEventListener('message', (event) => {
  const { generation, groupId, transforms, tilts = null, tintColors = null, includeColors, startIndex = 0, totalCount = 0 } = event.data || {};
  const key = `${generation}:${groupId}`;
  try {
    const packed = transforms instanceof Float32Array ? transforms : new Float32Array(transforms || []);
    const packedTilts = tilts ? (tilts instanceof Float32Array ? tilts : new Float32Array(tilts)) : null;
    const packedTintColors = tintColors ? (tintColors instanceof Float32Array ? tintColors : new Float32Array(tintColors)) : null;
    const result = buildInstanceMatrices(packed, { includeColors, tilts: packedTilts, tintColors: packedTintColors });
    const build = builds.get(key) || {
      matrices: new Float32Array(totalCount * 16),
      colors: includeColors ? new Float32Array(totalCount * 3) : null,
      minY: Infinity,
      maxY: -Infinity,
      maxScale: 1,
      nextIndex: 0,
    };
    if (startIndex !== build.nextIndex || startIndex + packed.length / 8 > totalCount) {
      throw new Error('Foliage build chunks arrived out of order.');
    }
    build.matrices.set(result.matrices, startIndex * 16);
    if (build.colors && result.colors) build.colors.set(result.colors, startIndex * 3);
    build.minY = Math.min(build.minY, result.minY);
    build.maxY = Math.max(build.maxY, result.maxY);
    build.maxScale = Math.max(build.maxScale, result.maxScale);
    build.nextIndex += packed.length / 8;
    if (build.nextIndex < totalCount) {
      builds.set(key, build);
      self.postMessage({ generation, groupId, nextIndex: build.nextIndex });
      return;
    }
    builds.delete(key);
    const transfer = [build.matrices.buffer];
    if (build.colors) transfer.push(build.colors.buffer);
    self.postMessage({
      generation,
      groupId,
      matrices: build.matrices.buffer,
      colors: build.colors?.buffer || null,
      minY: build.minY,
      maxY: build.maxY,
      maxScale: build.maxScale,
    }, transfer);
  } catch (error) {
    builds.delete(key);
    self.postMessage({ generation, groupId, error: error?.message || String(error) });
  }
});
