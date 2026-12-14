/**
 * Environment Bindings Engine (Phase 7B)
 * Connects Env variables (daylight, night, twilight, sunElevation, time, ...)
 * to Scene Lights, Object/Material Emissives, Object Visibility, Audio Volume, and Regions
 * without mutating WorldState or CommandManager during preview/runtime ticks.
 */

import { evaluateScalarCurve, ensurePeriodicKeys } from './curves.js';

export const BINDING_TARGET_TYPES = ['light', 'object', 'material', 'audio', 'region'];
export const BINDING_SOURCE_VARS = [
  'night',
  'daylight',
  'twilight',
  'goldenHour',
  'sunElevation',
  'moonElevation',
  'moonIllumination',
  'time',
  'cloudCoverage',
  'sunOcclusion',
  'fogDensity',
];

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function normalizeBinding(raw = {}, index = 0) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const targetType = BINDING_TARGET_TYPES.includes(b.targetType) ? b.targetType : 'light';
  const defaultProp =
    targetType === 'light'
      ? 'intensity'
      : targetType === 'material'
        ? 'emissiveIntensity'
        : targetType === 'audio'
          ? 'volume'
          : targetType === 'region'
            ? 'enabled'
            : 'visible';
  return {
    bindingId: typeof b.bindingId === 'string' && b.bindingId.trim() ? b.bindingId.trim() : `bind_${index + 1}`,
    enabled: b.enabled !== false,
    targetType,
    targetId: typeof b.targetId === 'string' ? b.targetId.trim() : '',
    property: typeof b.property === 'string' && b.property.trim() ? b.property.trim() : defaultProp,
    source: typeof b.source === 'string' && b.source.trim() ? b.source.trim() : 'night',
    mode: b.mode === 'curve' ? 'curve' : 'threshold',
    threshold: Number.isFinite(Number(b.threshold)) ? Number(b.threshold) : 0.45,
    hysteresis: Math.max(0, Math.min(0.45, Number.isFinite(Number(b.hysteresis)) ? Number(b.hysteresis) : 0.05)),
    invert: Boolean(b.invert),
    minVal: Number.isFinite(Number(b.minVal)) ? Number(b.minVal) : 0,
    maxVal: Number.isFinite(Number(b.maxVal)) ? Number(b.maxVal) : 1,
    fadeSpeed: Math.max(0.1, Number.isFinite(Number(b.fadeSpeed)) ? Number(b.fadeSpeed) : 4.0),
    curve: Array.isArray(b.curve) ? b.curve.map((pt) => ({ t: Number(pt?.t) || 0, v: Number(pt?.v) || 0 })) : null,
  };
}

export class BindingEvaluator {
  constructor() {
    this._thresholdStates = new Map(); // bindingId -> boolean
    this._smoothedValues = new Map(); // bindingId -> number
    this._baselineMaterials = new WeakMap(); // THREE.Material -> { emissiveIntensity, emissiveHex }
    this._baselineLights = new WeakMap(); // THREE.Light -> { intensity, visible }
    this._baselineObjects = new WeakMap(); // THREE.Object3D -> { visible }
  }

  reset() {
    this._thresholdStates.clear();
    this._smoothedValues.clear();
  }

  evaluateSingle(rawBinding, envVars = {}, dtSec = 0) {
    const b = normalizeBinding(rawBinding);
    if (!b.enabled || !b.targetId) return null;

    let rawVal = Number(envVars?.[b.source]);
    if (!Number.isFinite(rawVal)) rawVal = 0;

    let factor = 0;
    let active = false;

    if (b.mode === 'curve' && Array.isArray(b.curve) && b.curve.length > 0) {
      if (b.source === 'time') {
        const periodic = ensurePeriodicKeys(b.curve);
        factor = evaluateScalarCurve(periodic, rawVal, 'smoothstep', b.minVal);
      } else {
        const sorted = [...b.curve]
          .filter((pt) => Number.isFinite(Number(pt.t)) && Number.isFinite(Number(pt.v)))
          .sort((x, y) => x.t - y.t);
        if (sorted.length === 1) factor = sorted[0].v;
        else if (sorted.length > 1) {
          if (rawVal <= sorted[0].t) factor = sorted[0].v;
          else if (rawVal >= sorted[sorted.length - 1].t) factor = sorted[sorted.length - 1].v;
          else {
            for (let i = 0; i < sorted.length - 1; i += 1) {
              const p1 = sorted[i];
              const p2 = sorted[i + 1];
              if (rawVal >= p1.t && rawVal <= p2.t) {
                const u = (rawVal - p1.t) / Math.max(1e-6, p2.t - p1.t);
                factor = lerp(p1.v, p2.v, u);
                break;
              }
            }
          }
        }
      }
      if (b.invert) factor = 1 - factor;
      active = factor > 0.05;
    } else {
      const prev = this._thresholdStates.get(b.bindingId);
      const hi = b.threshold + b.hysteresis;
      const lo = b.threshold - b.hysteresis;
      const effectiveVal = b.invert ? -rawVal : rawVal;
      const effHi = b.invert ? -lo : hi;
      const effLo = b.invert ? -hi : lo;

      if (typeof prev === 'boolean') {
        if (prev && effectiveVal <= effLo) active = false;
        else if (!prev && effectiveVal >= effHi) active = true;
        else active = prev;
      } else {
        active = effectiveVal >= (b.invert ? -b.threshold : b.threshold);
      }
      this._thresholdStates.set(b.bindingId, active);

      const targetFactor = active ? 1 : 0;
      const prevSmooth = this._smoothedValues.get(b.bindingId);
      if (prevSmooth === undefined || dtSec <= 0) {
        factor = targetFactor;
      } else {
        const alpha = 1 - Math.exp(-b.fadeSpeed * Math.min(0.25, dtSec));
        factor = lerp(prevSmooth, targetFactor, alpha);
      }
      this._smoothedValues.set(b.bindingId, factor);
    }

    const numericValue =
      b.mode === 'curve'
        ? lerp(b.minVal, b.maxVal, clamp01(factor))
        : lerp(b.minVal, b.maxVal, clamp01(factor));

    const boolValue = b.property === 'visible' || b.property === 'enabled' ? active : undefined;

    return {
      bindingId: b.bindingId,
      targetType: b.targetType,
      targetId: b.targetId,
      property: b.property,
      active,
      factor: clamp01(factor),
      value: boolValue !== undefined ? boolValue : numericValue,
      numericValue,
    };
  }

  evaluateAll(bindings = [], envVars = {}, dtSec = 0) {
    if (!Array.isArray(bindings) || bindings.length === 0) return [];
    const results = [];
    for (let i = 0; i < bindings.length; i += 1) {
      const res = this.evaluateSingle({ bindingId: `bind_${i + 1}`, ...bindings[i] }, envVars, dtSec);
      if (res) results.push(res);
    }
    return results;
  }

  /**
   * Non-destructively applies evaluated runtime overrides to live Three.js viewport objects/lights/materials.
   * Never modifies WorldState!
   */
  applyToViewport(viewport, results = [], { isUnlit = false, elapsedSec = 0 } = {}) {
    if (!viewport || !Array.isArray(results) || results.length === 0) return false;
    let changed = false;

    for (const r of results) {
      if (r.targetType === 'light' && viewport.lightEntryMap) {
        const entry = viewport.lightEntryMap.get(r.targetId);
        const light = entry?.light;
        if (!light) continue;
        if (!this._baselineLights.has(light)) {
          this._baselineLights.set(light, { intensity: light.intensity, visible: light.visible });
        }
        const lightRecord = viewport.worldState?.getLights?.().find((l) => l.lightId === r.targetId);
        let intensityMult = r.numericValue;
        const flickerAmp = Number(lightRecord?.metadata?.flicker ?? 0);
        if (flickerAmp > 0 && r.active) {
          const wave = 0.85 + 0.15 * Math.sin(elapsedSec * 11.3 + r.targetId.length) * Math.cos(elapsedSec * 4.7);
          intensityMult *= 1 - flickerAmp * (1 - wave);
        }
        if (r.property === 'visible') {
          light.visible = Boolean(r.value) && !isUnlit;
          changed = true;
        } else {
          const nextIntensity = isUnlit ? 0 : Math.max(0, intensityMult);
          if (Math.abs(light.intensity - nextIntensity) > 1e-4) {
            light.intensity = nextIntensity;
            changed = true;
          }
        }
      } else if (r.targetType === 'object' && viewport.object3DMap) {
        const wrapper = viewport.object3DMap.get(r.targetId);
        if (!wrapper) continue;
        if (!this._baselineObjects.has(wrapper)) {
          this._baselineObjects.set(wrapper, { visible: wrapper.visible });
        }
        if (r.property === 'visible') {
          const nextVis = Boolean(r.value);
          if (wrapper.visible !== nextVis) {
            wrapper.visible = nextVis;
            changed = true;
          }
        } else if (r.property === 'emissiveIntensity') {
          wrapper.traverse((node) => {
            if (!node.isMesh || !node.material) return;
            const mats = Array.isArray(node.material) ? node.material : [node.material];
            for (const mat of mats) {
              if (!mat || typeof mat.emissiveIntensity !== 'number') continue;
              if (Math.abs(mat.emissiveIntensity - r.numericValue) > 1e-4) {
                mat.emissiveIntensity = r.numericValue;
                changed = true;
              }
            }
          });
        }
      } else if (r.targetType === 'material' && viewport.object3DMap) {
        for (const obj of viewport.worldState?.getObjects?.() || []) {
          const usesMat =
            obj.materialRef === r.targetId ||
            (obj.materialSlots && Object.values(obj.materialSlots).includes(r.targetId));
          if (!usesMat) continue;
          const wrapper = viewport.object3DMap.get(obj.objectId);
          if (!wrapper) continue;
          wrapper.traverse((node) => {
            if (!node.isMesh || !node.material) return;
            const mats = Array.isArray(node.material) ? node.material : [node.material];
            for (const mat of mats) {
              if (!mat || typeof mat.emissiveIntensity !== 'number') continue;
              if (!this._baselineMaterials.has(mat)) {
                this._baselineMaterials.set(mat, { emissiveIntensity: mat.emissiveIntensity });
              }
              if (Math.abs(mat.emissiveIntensity - r.numericValue) > 1e-4) {
                mat.emissiveIntensity = r.numericValue;
                changed = true;
              }
            }
          });
        }
      }
    }
    return changed;
  }
}
