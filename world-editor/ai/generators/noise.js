/**
 * Deterministic PRNG, 2D Smooth Noise, fBm & Hashing Utilities
 * Strictly sandboxed: no eval, no Function, no fetch/network APIs.
 */

export function clampNumber(val, min, max, fallback = min) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

export function round4(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 10000) / 10000;
}

export function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function mulberry32(seed) {
  let a = (Math.floor(Number(seed)) || 12345) >>> 0;
  return function nextRandom() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashStringFNV1a(str) {
  let h = 2166136261;
  const s = String(str ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function canonicalSort(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalSort(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      if (value[key] === undefined) continue;
      out[key] = canonicalSort(value[key]);
    }
    return out;
  }
  return value;
}

export function hashParams(obj) {
  return hashStringFNV1a(JSON.stringify(canonicalSort(obj)));
}

export function checksumFloatArray(arr) {
  if (!arr || typeof arr.length !== 'number') return '00000000';
  let h = 2166136261;
  for (let i = 0; i < arr.length; i += 1) {
    const q = Math.round((Number(arr[i]) || 0) * 10000);
    h ^= q & 0xff;
    h = Math.imul(h, 16777619);
    h ^= (q >> 8) & 0xff;
    h = Math.imul(h, 16777619);
    h ^= (q >> 16) & 0xff;
    h = Math.imul(h, 16777619);
    h ^= (q >> 24) & 0xff;
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// Fast deterministic integer coordinate hash -> [-1, 1]
function hashCoord2D(ix, iz, seedInt) {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seedInt | 0, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 2147483648) - 1;
}

function fadeQuintic(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Deterministic 2D smooth value noise in [-1, 1]
 */
export function noise2D(x, z, seed = 12345) {
  const seedInt = (Math.floor(Number(seed)) || 0) | 0;
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const x1 = x0 + 1;
  const z1 = z0 + 1;

  const fx = fadeQuintic(x - x0);
  const fz = fadeQuintic(z - z0);

  const v00 = hashCoord2D(x0, z0, seedInt);
  const v10 = hashCoord2D(x1, z0, seedInt);
  const v01 = hashCoord2D(x0, z1, seedInt);
  const v11 = hashCoord2D(x1, z1, seedInt);

  const nx0 = lerp(v00, v10, fx);
  const nx1 = lerp(v01, v11, fx);
  return lerp(nx0, nx1, fz);
}

/**
 * Deterministic 2D Fractal Brownian Motion returning [0, 1]
 */
export function fbm2D(
  x,
  z,
  {
    seed = 12345,
    octaves = 4,
    frequency = 0.02,
    persistence = 0.5,
    lacunarity = 2.0,
  } = {}
) {
  const oct = Math.max(1, Math.min(6, Math.round(Number(octaves) || 4)));
  const baseFreq = clampNumber(frequency, 0.002, 0.2, 0.02);
  const pers = clampNumber(persistence, 0.2, 0.8, 0.5);
  const lac = clampNumber(lacunarity, 1.5, 3.0, 2.0);
  const baseSeed = Math.floor(Number(seed)) || 12345;

  let amplitude = 1.0;
  let freq = baseFreq;
  let sum = 0;
  let maxAmp = 0;

  for (let i = 0; i < oct; i += 1) {
    const n = noise2D(x * freq, z * freq, baseSeed + i * 1013);
    sum += n * amplitude;
    maxAmp += amplitude;
    amplitude *= pers;
    freq *= lac;
  }

  const normalized = maxAmp > 0 ? sum / maxAmp : 0;
  return clampNumber(normalized * 0.5 + 0.5, 0, 1, 0.5);
}
