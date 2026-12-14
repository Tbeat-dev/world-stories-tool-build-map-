/**
 * Time-of-Day Periodic Curves & Built-in Atmosphere Profiles (Phase 7B).
 * All curves live in [0, 24] with wrap continuity (t=0 === t=24).
 * Colors interpolate in linear RGB space.
 */

export const CURVE_CHANNELS = [
  'sunColor',
  'sunIntensity',
  'ambientColor',
  'ambientIntensity',
  'skyZenith',
  'skyHorizon',
  'fogColor',
  'fogDensity',
  'exposure',
  'cloudTint',
  'saturation',
  'bloomStrength',
];

export const COLOR_CURVE_CHANNELS = new Set([
  'sunColor',
  'ambientColor',
  'skyZenith',
  'skyHorizon',
  'fogColor',
  'cloudTint',
]);

function srgbChannelToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(c) {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

export function hexToLinearRgb(hex = '#ffffff') {
  const clean = typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex.trim())
    ? hex.trim()
    : '#ffffff';
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  return [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)];
}

export function linearRgbToHex(rgb) {
  const toByte = (v) => Math.max(0, Math.min(255, Math.round(linearChannelToSrgb(v) * 255)));
  const r = toByte(rgb[0]).toString(16).padStart(2, '0');
  const g = toByte(rgb[1]).toString(16).padStart(2, '0');
  const b = toByte(rgb[2]).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

function catmullRomScalar(p0, p1, p2, p3, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (
    2 * p1 +
    (-p0 + p2) * u +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * u3
  );
}

function smoothstep01(u) {
  const c = Math.max(0, Math.min(1, u));
  return c * c * (3 - 2 * c);
}

export function ensurePeriodicKeys(keys = []) {
  if (!Array.isArray(keys) || keys.length === 0) return [];
  const sorted = keys
    .filter((k) => k && Number.isFinite(Number(k.t)))
    .map((k) => ({ t: Math.max(0, Math.min(24, Number(k.t))), v: k.v }))
    .sort((a, b) => a.t - b.t);
  if (sorted.length === 0) return [];
  if (sorted[0].t > 0) {
    sorted.unshift({ t: 0, v: sorted[sorted.length - 1].v });
  }
  const last = sorted[sorted.length - 1];
  if (last.t < 24) {
    sorted.push({ t: 24, v: sorted[0].v });
  } else {
    sorted[sorted.length - 1] = { t: 24, v: sorted[0].v };
  }
  return sorted;
}

export function evaluateScalarCurve(rawKeys, timeOfDay, interp = 'smoothstep', fallback = 0) {
  const keys = ensurePeriodicKeys(rawKeys);
  if (keys.length === 0) return fallback;
  if (keys.length === 1) return Number(keys[0].v) || fallback;

  const t = ((Number(timeOfDay) || 0) % 24 + 24) % 24;
  let seg = 0;
  for (let i = 0; i < keys.length - 1; i += 1) {
    if (t >= keys[i].t && t <= keys[i + 1].t) {
      seg = i;
      break;
    }
  }

  const k1 = keys[seg];
  const k2 = keys[seg + 1];
  const span = Math.max(1e-6, k2.t - k1.t);
  const rawU = (t - k1.t) / span;
  const v1 = Number(k1.v);
  const v2 = Number(k2.v);

  if (interp === 'catmull-rom' && keys.length >= 3) {
    const nSeg = keys.length - 1;
    const k0 = keys[(seg - 1 + nSeg) % nSeg];
    const k3 = keys[(seg + 2) % nSeg];
    return catmullRomScalar(Number(k0.v), v1, v2, Number(k3.v), rawU);
  }
  const u = interp === 'linear' ? rawU : smoothstep01(rawU);
  return v1 + (v2 - v1) * u;
}

export function evaluateColorCurve(rawKeys, timeOfDay, interp = 'smoothstep', fallback = '#ffffff') {
  const keys = ensurePeriodicKeys(rawKeys);
  if (keys.length === 0) {
    const rgb = hexToLinearRgb(fallback);
    return { hex: fallback, linear: rgb };
  }
  if (keys.length === 1) {
    const hex = String(keys[0].v || fallback);
    return { hex, linear: hexToLinearRgb(hex) };
  }

  const t = ((Number(timeOfDay) || 0) % 24 + 24) % 24;
  let seg = 0;
  for (let i = 0; i < keys.length - 1; i += 1) {
    if (t >= keys[i].t && t <= keys[i + 1].t) {
      seg = i;
      break;
    }
  }
  const k1 = keys[seg];
  const k2 = keys[seg + 1];
  const span = Math.max(1e-6, k2.t - k1.t);
  const rawU = (t - k1.t) / span;

  const c1 = hexToLinearRgb(k1.v);
  const c2 = hexToLinearRgb(k2.v);
  let out;

  if (interp === 'catmull-rom' && keys.length >= 3) {
    const nSeg = keys.length - 1;
    const c0 = hexToLinearRgb(keys[(seg - 1 + nSeg) % nSeg].v);
    const c3 = hexToLinearRgb(keys[(seg + 2) % nSeg].v);
    out = [0, 1, 2].map((ch) => Math.max(0, Math.min(1, catmullRomScalar(c0[ch], c1[ch], c2[ch], c3[ch], rawU))));
  } else {
    const u = interp === 'linear' ? rawU : smoothstep01(rawU);
    out = [0, 1, 2].map((ch) => c1[ch] + (c2[ch] - c1[ch]) * u);
  }
  return { hex: linearRgbToHex(out), linear: out };
}

function makeColorKeys(points) {
  return ensurePeriodicKeys(points.map(([t, v]) => ({ t, v })));
}

function makeScalarKeys(points) {
  return ensurePeriodicKeys(points.map(([t, v]) => ({ t, v })));
}

export const TOD_CURVE_PROFILES = {
  stylized_fantasy: {
    label: 'Stylized Fantasy',
    interp: 'smoothstep',
    curves: {
      sunColor: makeColorKeys([
        [0, '#8ba9e8'],
        [5.5, '#ff9c6e'],
        [7.5, '#ffdca8'],
        [12, '#fff8e8'],
        [16.5, '#ffe6b8'],
        [18.2, '#ff7d4d'],
        [20, '#8ba9e8'],
        [24, '#8ba9e8'],
      ]),
      sunIntensity: makeScalarKeys([
        [0, 0.35], [5, 0.4], [6.5, 1.45], [12, 2.35], [17, 1.85], [18.5, 0.85], [20, 0.35], [24, 0.35],
      ]),
      ambientColor: makeColorKeys([
        [0, '#2a3e6b'], [5.5, '#ffb79e'], [8, '#b5d8ff'], [12, '#cce4ff'], [17.5, '#f2ad99'], [20, '#2a3e6b'], [24, '#2a3e6b'],
      ]),
      ambientIntensity: makeScalarKeys([
        [0, 0.34], [5.5, 0.52], [8, 0.72], [12, 0.82], [18, 0.55], [20.5, 0.34], [24, 0.34],
      ]),
      skyZenith: makeColorKeys([
        [0, '#091124'], [5, '#1b284a'], [6.5, '#3b6cb5'], [12, '#2d76d8'], [17.5, '#3b589c'], [19, '#192244'], [21, '#091124'], [24, '#091124'],
      ]),
      skyHorizon: makeColorKeys([
        [0, '#13203d'], [5.5, '#f08b65'], [7, '#ffd29d'], [12, '#99cef2'], [17.5, '#ff9863'], [19, '#483b66'], [21, '#13203d'], [24, '#13203d'],
      ]),
      fogColor: makeColorKeys([
        [0, '#121e38'], [5.8, '#e39678'], [7.5, '#f5d4b0'], [12, '#b0d8f2'], [17.8, '#eb9268'], [19.2, '#3d365c'], [21, '#121e38'], [24, '#121e38'],
      ]),
      fogDensity: makeScalarKeys([
        [0, 0.0028], [5.5, 0.0052], [8, 0.0026], [12, 0.0018], [18, 0.0034], [21, 0.0028], [24, 0.0028],
      ]),
      exposure: makeScalarKeys([
        [0, 0.85], [5.5, 0.95], [8, 1.02], [12, 0.98], [17.5, 1.05], [20, 0.88], [24, 0.85],
      ]),
      cloudTint: makeColorKeys([
        [0, '#2a3759'], [5.8, '#ffae8c'], [8, '#ffffff'], [12, '#ffffff'], [17.8, '#ffb082'], [19.5, '#47436b'], [21, '#2a3759'], [24, '#2a3759'],
      ]),
      saturation: makeScalarKeys([
        [0, 0.92], [6, 1.18], [12, 1.12], [18, 1.24], [21, 0.92], [24, 0.92],
      ]),
      bloomStrength: makeScalarKeys([
        [0, 0.42], [6, 0.52], [12, 0.28], [18, 0.62], [21, 0.42], [24, 0.42],
      ]),
    },
  },
  realistic_temperate: {
    label: 'Realistic Temperate',
    interp: 'smoothstep',
    curves: {
      sunColor: makeColorKeys([
        [0, '#96b3e0'], [6, '#ffab78'], [9, '#fff1d9'], [12, '#fffdf7'], [17, '#ffcf9c'], [18.5, '#ff8052'], [20, '#96b3e0'], [24, '#96b3e0'],
      ]),
      sunIntensity: makeScalarKeys([
        [0, 0.25], [5.5, 0.3], [7, 1.5], [12, 2.45], [17.5, 1.4], [19, 0.35], [24, 0.25],
      ]),
      ambientColor: makeColorKeys([
        [0, '#1f2e4d'], [6, '#d9a48f'], [12, '#bdd8f2'], [18, '#c78c82'], [20.5, '#1f2e4d'], [24, '#1f2e4d'],
      ]),
      ambientIntensity: makeScalarKeys([
        [0, 0.28], [6, 0.48], [12, 0.76], [18, 0.48], [20.5, 0.28], [24, 0.28],
      ]),
      skyZenith: makeColorKeys([
        [0, '#070d1c'], [6, '#395a8f'], [12, '#2c67b8'], [18, '#364d7d'], [20.5, '#070d1c'], [24, '#070d1c'],
      ]),
      skyHorizon: makeColorKeys([
        [0, '#10182b'], [6, '#e0916d'], [12, '#a7cce8'], [18, '#e3845d'], [20.5, '#10182b'], [24, '#10182b'],
      ]),
      fogColor: makeColorKeys([
        [0, '#10182b'], [6, '#d99a7c'], [12, '#b8d3e6'], [18, '#cf8870'], [20.5, '#10182b'], [24, '#10182b'],
      ]),
      fogDensity: makeScalarKeys([
        [0, 0.0024], [6, 0.0046], [12, 0.002], [18, 0.0032], [24, 0.0024],
      ]),
      exposure: makeScalarKeys([
        [0, 0.82], [6, 0.95], [12, 0.95], [18, 1.0], [24, 0.82],
      ]),
      cloudTint: makeColorKeys([
        [0, '#222d47'], [6, '#ffc2a3'], [12, '#f7f9fc'], [18, '#ffa885'], [20.5, '#222d47'], [24, '#222d47'],
      ]),
      saturation: makeScalarKeys([
        [0, 0.9], [6, 1.05], [12, 1.02], [18, 1.1], [24, 0.9],
      ]),
      bloomStrength: makeScalarKeys([
        [0, 0.35], [6, 0.42], [12, 0.22], [18, 0.48], [24, 0.35],
      ]),
    },
  },
  desert: {
    label: 'Desert',
    interp: 'smoothstep',
    curves: {
      sunColor: makeColorKeys([
        [0, '#8ca5d9'], [6, '#ffb86e'], [12, '#fff5db'], [18, '#ff7d3b'], [20, '#8ca5d9'], [24, '#8ca5d9'],
      ]),
      sunIntensity: makeScalarKeys([
        [0, 0.28], [6, 1.6], [12, 2.85], [18, 1.3], [20.5, 0.28], [24, 0.28],
      ]),
      ambientColor: makeColorKeys([
        [0, '#262d47'], [6, '#f2b88a'], [12, '#f5dec0'], [18, '#eb976a'], [20.5, '#262d47'], [24, '#262d47'],
      ]),
      ambientIntensity: makeScalarKeys([
        [0, 0.28], [12, 0.86], [24, 0.28],
      ]),
      skyZenith: makeColorKeys([
        [0, '#080e1f'], [6, '#4c6d9c'], [12, '#347ec9'], [18, '#544e7a'], [20.5, '#080e1f'], [24, '#080e1f'],
      ]),
      skyHorizon: makeColorKeys([
        [0, '#141b2e'], [6, '#f7b87c'], [12, '#ebd9b9'], [18, '#f59256'], [20.5, '#141b2e'], [24, '#141b2e'],
      ]),
      fogColor: makeColorKeys([
        [0, '#141b2e'], [6, '#eab684'], [12, '#e8d7ba'], [18, '#e89361'], [20.5, '#141b2e'], [24, '#141b2e'],
      ]),
      fogDensity: makeScalarKeys([
        [0, 0.002], [12, 0.0032], [18, 0.004], [24, 0.002],
      ]),
      exposure: makeScalarKeys([
        [0, 0.84], [12, 0.88], [18, 0.98], [24, 0.84],
      ]),
      cloudTint: makeColorKeys([
        [0, '#2a3047'], [6, '#ffcf99'], [12, '#fff6e8'], [18, '#ffa066'], [24, '#2a3047'],
      ]),
      saturation: makeScalarKeys([
        [0, 0.92], [12, 1.08], [18, 1.2], [24, 0.92],
      ]),
      bloomStrength: makeScalarKeys([
        [0, 0.34], [12, 0.35], [18, 0.58], [24, 0.34],
      ]),
    },
  },
  arctic: {
    label: 'Arctic',
    interp: 'smoothstep',
    curves: {
      sunColor: makeColorKeys([
        [0, '#a3c7ff'], [6, '#ffd4b8'], [12, '#f2f7ff'], [18, '#ffb09c'], [20, '#a3c7ff'], [24, '#a3c7ff'],
      ]),
      sunIntensity: makeScalarKeys([
        [0, 0.38], [6, 1.2], [12, 1.95], [18, 1.15], [20.5, 0.38], [24, 0.38],
      ]),
      ambientColor: makeColorKeys([
        [0, '#365080'], [6, '#b8cff0'], [12, '#d8ebff'], [18, '#b8a8db'], [20.5, '#365080'], [24, '#365080'],
      ]),
      ambientIntensity: makeScalarKeys([
        [0, 0.42], [12, 0.9], [24, 0.42],
      ]),
      skyZenith: makeColorKeys([
        [0, '#0a162b'], [6, '#3b6496'], [12, '#4f89c9'], [18, '#3d568a'], [20.5, '#0a162b'], [24, '#0a162b'],
      ]),
      skyHorizon: makeColorKeys([
        [0, '#182b4a'], [6, '#e0c7d1'], [12, '#cfe6fa'], [18, '#d4a3bd'], [20.5, '#182b4a'], [24, '#182b4a'],
      ]),
      fogColor: makeColorKeys([
        [0, '#182b4a'], [6, '#d9ccd9'], [12, '#d4e8f7'], [18, '#ccb0c7'], [20.5, '#182b4a'], [24, '#182b4a'],
      ]),
      fogDensity: makeScalarKeys([
        [0, 0.0032], [6, 0.0048], [12, 0.0035], [24, 0.0032],
      ]),
      exposure: makeScalarKeys([
        [0, 0.9], [12, 0.92], [24, 0.9],
      ]),
      cloudTint: makeColorKeys([
        [0, '#33486e'], [6, '#f2d9e0'], [12, '#ffffff'], [18, '#e6bfd4'], [24, '#33486e'],
      ]),
      saturation: makeScalarKeys([
        [0, 0.94], [12, 1.02], [24, 0.94],
      ]),
      bloomStrength: makeScalarKeys([
        [0, 0.36], [12, 0.3], [18, 0.45], [24, 0.36],
      ]),
    },
  },
};

export function getDefaultCurvesForProfile(profile = 'stylized_fantasy') {
  const chosen = TOD_CURVE_PROFILES[profile] || TOD_CURVE_PROFILES.stylized_fantasy;
  const out = {};
  for (const key of CURVE_CHANNELS) {
    out[key] = chosen.curves[key].map((pt) => ({ t: pt.t, v: pt.v }));
  }
  return out;
}

export function evaluateTodCurves(tod = {}, timeOfDay = 12) {
  const profileName = TOD_CURVE_PROFILES[tod?.profile] ? tod.profile : 'stylized_fantasy';
  const baseProfile = TOD_CURVE_PROFILES[profileName];
  const interp = ['linear', 'smoothstep', 'catmull-rom'].includes(tod?.interp)
    ? tod.interp
    : baseProfile.interp;
  const customCurves = tod?.curves && typeof tod.curves === 'object' ? tod.curves : {};

  const pickKeys = (key) => (Array.isArray(customCurves[key]) && customCurves[key].length > 0
    ? customCurves[key]
    : baseProfile.curves[key]);

  const sunColor = evaluateColorCurve(pickKeys('sunColor'), timeOfDay, interp, '#fff4dc');
  const ambientColor = evaluateColorCurve(pickKeys('ambientColor'), timeOfDay, interp, '#cce4ff');
  const skyZenith = evaluateColorCurve(pickKeys('skyZenith'), timeOfDay, interp, '#2d76d8');
  const skyHorizon = evaluateColorCurve(pickKeys('skyHorizon'), timeOfDay, interp, '#99cef2');
  const fogColor = evaluateColorCurve(pickKeys('fogColor'), timeOfDay, interp, '#b0d8f2');
  const cloudTint = evaluateColorCurve(pickKeys('cloudTint'), timeOfDay, interp, '#ffffff');

  return {
    profile: profileName,
    interp,
    sunColor: sunColor.hex,
    sunColorLinear: sunColor.linear,
    sunIntensity: Math.max(0, evaluateScalarCurve(pickKeys('sunIntensity'), timeOfDay, interp, 2.0)),
    ambientColor: ambientColor.hex,
    ambientColorLinear: ambientColor.linear,
    ambientIntensity: Math.max(0, evaluateScalarCurve(pickKeys('ambientIntensity'), timeOfDay, interp, 0.75)),
    skyZenith: skyZenith.hex,
    skyZenithLinear: skyZenith.linear,
    skyHorizon: skyHorizon.hex,
    skyHorizonLinear: skyHorizon.linear,
    fogColor: fogColor.hex,
    fogColorLinear: fogColor.linear,
    fogDensity: Math.max(0, evaluateScalarCurve(pickKeys('fogDensity'), timeOfDay, interp, 0.0022)),
    exposure: Math.max(0.1, evaluateScalarCurve(pickKeys('exposure'), timeOfDay, interp, 1.0)),
    cloudTint: cloudTint.hex,
    cloudTintLinear: cloudTint.linear,
    saturation: Math.max(0, evaluateScalarCurve(pickKeys('saturation'), timeOfDay, interp, 1.05)),
    bloomStrength: Math.max(0, evaluateScalarCurve(pickKeys('bloomStrength'), timeOfDay, interp, 0.35)),
  };
}
