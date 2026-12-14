/**
 * Celestial math (Sun & Moon) for Phase 7B.
 * Coordinate convention: North = -Z, East = +X, Up = +Y.
 */

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const SYNODIC_MONTH = 29.530588;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function wrapDeg360(d) {
  return ((d % 360) + 360) % 360;
}

/**
 * Converts horizontal elevation (deg) and azimuth clockwise from North (deg)
 * into a normalized 3D unit vector with North = -Z, East = +X, Up = +Y.
 */
export function horizontalToDirection(elevationDeg, azimuthDeg) {
  const el = elevationDeg * DEG;
  const az = azimuthDeg * DEG;
  const cosEl = Math.cos(el);
  const x = cosEl * Math.sin(az);
  const y = Math.sin(el);
  const z = -cosEl * Math.cos(az);
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

export function solarDeclinationDeg(dayOfYear = 172) {
  const N = clamp(Number(dayOfYear) || 172, 1, 366);
  return 23.44 * Math.sin((2 * Math.PI * (284 + N)) / 365);
}

/**
 * Computes sun elevation, azimuth (clockwise from North, +northOffset),
 * and normalized sunDir [x, y, z].
 */
export function computeSunPosition({
  mode = 'astronomical',
  timeOfDay = 12,
  dayOfYear = 172,
  latitude = 21.0,
  northOffset = 0,
  artistic = {},
  manual = {},
} = {}) {
  const t = ((Number(timeOfDay) || 0) % 24 + 24) % 24;
  const nOff = Number(northOffset) || 0;

  if (mode === 'manual') {
    const elevation = clamp(Number(manual.elevation ?? 35), -90, 90);
    const azimuth = wrapDeg360(Number(manual.azimuth ?? 140) + nOff);
    return {
      elevation,
      azimuth,
      dir: horizontalToDirection(elevation, azimuth),
    };
  }

  if (mode === 'artistic') {
    const sunrise = clamp(Number(artistic.sunriseHour ?? 6), 1, 11);
    const sunset = clamp(Number(artistic.sunsetHour ?? 18), Math.max(sunrise + 2, 13), 23);
    const maxEl = clamp(Number(artistic.maxElevation ?? 62), 10, 89.5);
    const minEl = clamp(Number(artistic.minElevation ?? -52), -89.5, -10);
    const sweep = clamp(Number(artistic.azimuthSweep ?? 180), 30, 340);
    const startAz = 180 - sweep * 0.5; // centered on South (180°), sunrise East-ish -> sunset West-ish

    const daySpan = sunset - sunrise;
    const nightSpan = 24 - daySpan;
    let elevation = 0;
    let azimuth = 180;

    if (t >= sunrise && t <= sunset) {
      const u = (t - sunrise) / daySpan; // 0..1
      elevation = Math.sin(u * Math.PI) * maxEl;
      azimuth = startAz + u * sweep;
    } else {
      const dtNight = t > sunset ? t - sunset : (t + 24) - sunset;
      const u = dtNight / nightSpan; // 0..1
      elevation = Math.sin(u * Math.PI) * minEl;
      azimuth = startAz + sweep + u * (360 - sweep);
    }

    const finalAz = wrapDeg360(azimuth + nOff);
    return {
      elevation,
      azimuth: finalAz,
      dir: horizontalToDirection(elevation, finalAz),
    };
  }

  // Astronomical solar position
  const lat = clamp(Number(latitude) || 0, -90, 90);
  const phi = lat * DEG;
  const decl = solarDeclinationDeg(dayOfYear) * DEG;
  const H = 15 * (t - 12) * DEG;

  const sinH = clamp(
    Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(H),
    -1,
    1
  );
  const elRad = Math.asin(sinH);
  const elevation = elRad * RAD;
  const cosEl = Math.cos(elRad);

  let azDeg = 180;
  if (Math.abs(cosEl) > 1e-6) {
    // East (+X) positive in morning (H < 0)
    const sinAz = (-Math.cos(decl) * Math.sin(H)) / cosEl;
    const cosAz = (Math.cos(phi) * Math.sin(decl) - Math.sin(phi) * Math.cos(decl) * Math.cos(H)) / cosEl;
    azDeg = wrapDeg360(Math.atan2(sinAz, cosAz) * RAD);
  }
  const finalAz = wrapDeg360(azDeg + nOff);
  return {
    elevation,
    azimuth: finalAz,
    dir: horizontalToDirection(elevation, finalAz),
  };
}

/**
 * Computes approximate sunrise/sunset hours and polar day/night flags.
 */
export function computeSunriseSunsetHours({
  mode = 'astronomical',
  dayOfYear = 172,
  latitude = 21.0,
  artistic = {},
} = {}) {
  if (mode === 'artistic') {
    const sunrise = clamp(Number(artistic.sunriseHour ?? 6), 1, 11);
    const sunset = clamp(Number(artistic.sunsetHour ?? 18), Math.max(sunrise + 2, 13), 23);
    return { sunriseHour: sunrise, sunsetHour: sunset, polarDay: false, polarNight: false };
  }
  if (mode === 'manual') {
    return { sunriseHour: null, sunsetHour: null, polarDay: false, polarNight: false };
  }

  const phi = clamp(Number(latitude) || 0, -90, 90) * DEG;
  const decl = solarDeclinationDeg(dayOfYear) * DEG;
  const denom = Math.cos(phi) * Math.cos(decl);
  if (Math.abs(denom) < 1e-6) {
    const alwaysUp = Math.sin(phi) * Math.sin(decl) >= 0;
    return { sunriseHour: null, sunsetHour: null, polarDay: alwaysUp, polarNight: !alwaysUp };
  }
  const cosH0 = -(Math.sin(phi) * Math.sin(decl)) / denom;
  if (cosH0 <= -1) {
    return { sunriseHour: null, sunsetHour: null, polarDay: true, polarNight: false };
  }
  if (cosH0 >= 1) {
    return { sunriseHour: null, sunsetHour: null, polarDay: false, polarNight: true };
  }
  const H0Deg = Math.acos(clamp(cosH0, -1, 1)) * RAD;
  const halfDayHours = H0Deg / 15;
  return {
    sunriseHour: 12 - halfDayHours,
    sunsetHour: 12 + halfDayHours,
    polarDay: false,
    polarNight: false,
  };
}

/**
 * Computes Moon position, direction, phase [0..1), and illumination fraction [0..1].
 * phase = 0 (new), 0.25 (first quarter), 0.5 (full), 0.75 (last quarter).
 */
export function computeMoonPosition({
  timeOfDay = 0,
  dayOfYear = 172,
  latitude = 21.0,
  northOffset = 0,
  mode = 'astronomical',
  artistic = {},
  celestialMoon = {},
} = {}) {
  const phaseMode = celestialMoon.phaseMode === 'manual' ? 'manual' : 'auto';
  const phase =
    phaseMode === 'manual'
      ? ((Number(celestialMoon.phase ?? 0.5) % 1) + 1) % 1
      : ((((Number(dayOfYear) || 172) - 1) % SYNODIC_MONTH) / SYNODIC_MONTH + 1) % 1;

  const orbitOffsetHours = Number(celestialMoon.orbitOffsetHours ?? 0.8) || 0;
  // Moon sits ~12 hours + orbitOffset opposite the Sun in hour angle
  const moonEquivTime = ((Number(timeOfDay) || 0) + 12 + orbitOffsetHours) % 24;
  const sunMirror = computeSunPosition({
    mode: mode === 'manual' ? 'astronomical' : mode,
    timeOfDay: moonEquivTime,
    dayOfYear,
    latitude,
    northOffset,
    artistic,
  });

  // Subtle ~5.14° inclination offset based on synodic phase
  const inclOffset = Math.sin(phase * Math.PI * 2) * 5.14;
  const elevation = clamp(sunMirror.elevation + inclOffset * 0.5, -90, 90);
  const azimuth = wrapDeg360(sunMirror.azimuth + Math.cos(phase * Math.PI * 2) * 4.0);
  const illumination = 0.5 * (1 - Math.cos(phase * Math.PI * 2));

  return {
    elevation,
    azimuth,
    dir: horizontalToDirection(elevation, azimuth),
    phase,
    illumination,
  };
}

/**
 * Converts a color temperature in Kelvin (1000..20000) to an sRGB hex string.
 */
export function kelvinToHex(kelvin = 5600) {
  const k = clamp(Number(kelvin) || 5600, 1000, 20000) / 100;
  let r;
  let g;
  let b;
  if (k <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(Math.max(1, k)) - 161.1195681661;
    b = k <= 19 ? 0 : 138.5177312231 * Math.log(k - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(k - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(k - 60, -0.0755148492);
    b = 255;
  }
  const toByte = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const hex = (v) => toByte(v).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}
