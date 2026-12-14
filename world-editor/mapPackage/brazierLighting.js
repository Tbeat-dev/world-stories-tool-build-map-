/**
 * Pure runtime helpers for Sylvan Brazier lighting:
 * - Caps active dynamic THREE.PointLight instances to the N (default 4) nearest to the camera
 * - Modulates warm flicker, emissive intensity, and additive glow sprite opacity from Phase 7B `night` variable
 */

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

export function selectNearestBrazierLightIds(brazierLights = [], cameraPosition = [0, 0, 0], maxActive = 4) {
  const cap = Math.max(0, Math.floor(Number(maxActive) || 4));
  if (cap === 0 || !Array.isArray(brazierLights) || brazierLights.length === 0) {
    return new Set();
  }
  const cx = Array.isArray(cameraPosition) ? Number(cameraPosition[0]) || 0 : Number(cameraPosition?.x) || 0;
  const cy = Array.isArray(cameraPosition) ? Number(cameraPosition[1]) || 0 : Number(cameraPosition?.y) || 0;
  const cz = Array.isArray(cameraPosition) ? Number(cameraPosition[2]) || 0 : Number(cameraPosition?.z) || 0;

  const ranked = [];
  for (const light of brazierLights) {
    if (!light || light.visible === false) continue;
    const pos = light.position || [0, 0, 0];
    const dx = (Number(pos[0]) || 0) - cx;
    const dy = (Number(pos[1]) || 0) - cy;
    const dz = (Number(pos[2]) || 0) - cz;
    ranked.push({
      lightId: light.lightId,
      distSq: dx * dx + dy * dy + dz * dz,
    });
  }

  ranked.sort((a, b) => a.distSq - b.distSq || String(a.lightId).localeCompare(String(b.lightId)));
  return new Set(ranked.slice(0, cap).map((r) => r.lightId));
}

export function computeBrazierFrameState({
  lights = [],
  cameraPosition = [0, 0, 0],
  nightFactor = 0,
  manualBoost = 0,
  timeSec = 0,
  maxActiveLights = 4,
} = {}) {
  const activeIds = selectNearestBrazierLightIds(lights, cameraPosition, maxActiveLights);
  const nightMix = clamp01(Math.max(Number(nightFactor) || 0, Number(manualBoost) || 0));
  const envMult = 0.25 + 0.75 * nightMix;
  const perLight = new Map();

  for (let i = 0; i < lights.length; i += 1) {
    const l = lights[i];
    if (!l) continue;
    const seedPhase = ((Number(l.metadata?.brazierIndex) || i) * 1.913) + 0.7;
    const wave =
      0.62 * Math.sin(timeSec * 6.4 + seedPhase) +
      0.38 * Math.sin(timeSec * 14.3 + seedPhase * 1.7);
    const flicker = 0.88 + 0.12 * wave;
    const baseIntensity = Number(l.intensity ?? 3.2) || 3.2;
    const isLightActive = l.visible !== false && activeIds.has(l.lightId);

    perLight.set(l.lightId, {
      isLightActive,
      flicker,
      lightIntensity: isLightActive ? baseIntensity * envMult * flicker : 0,
      emissiveIntensity: (0.65 + 1.55 * nightMix) * flicker,
      spriteOpacity: (0.32 + 0.56 * nightMix) * flicker,
      spriteScale: (1.25 + 0.35 * nightMix) * (0.94 + 0.08 * wave),
    });
  }

  return {
    activeLightIds: activeIds,
    nightMix,
    perLight,
  };
}

export function shouldEnableBrazierFireParticles({
  quality = 'auto',
  isSoftwareGl = false,
  shadingMode = 'lit',
} = {}) {
  if (isSoftwareGl) return false;
  if (shadingMode === 'wireframe') return false;
  if (String(quality || 'auto').toLowerCase() === 'low') return false;
  return true;
}

