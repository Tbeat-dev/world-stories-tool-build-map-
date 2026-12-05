import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyRendererLook, sunDirection } from './environment.js';
import { validate } from '../ai/generators/environment.js';

test('environment generator preserves legacy fields and clamps Look Dev settings', () => {
  const { params } = validate({
    timeOfDay: 'dusk',
    sunIntensity: 2.4,
    ambient: 0.7,
    look: 'golden_hour',
    timeOfDayHours: 27,
    quality: 'ultra',
    sky: { sunElevation: 120, sunAzimuth: -10, mode: 'procedural' },
    fog: { mode: 'height', density: 1 },
  });
  assert.equal(params.timeOfDay, 'dusk');
  assert.equal(params.ambient, 0.7);
  assert.equal(params.look, 'golden_hour');
  assert.equal(params.timeOfDayHours, 3);
  assert.equal(params.quality, 'ultra');
  assert.equal(params.sky.sunElevation, 90);
  assert.equal(params.sky.sunAzimuth, 0);
  assert.equal(params.fog.mode, 'height');
  assert.equal(params.fog.density, 0.05);
});

test('sun direction is normalized and derived consistently from elevation and azimuth', () => {
  const direction = sunDirection(28, 140);
  assert.ok(Math.abs(direction.length() - 1) < 1e-10);
  assert.ok(direction.y > 0);
  assert.ok(direction.x > 0);
});

test('renderer look applies sRGB, bounded pixel ratio, and supported tone mapping', () => {
  const calls = [];
  const renderer = {
    setPixelRatio: (value) => calls.push(value),
    outputColorSpace: null,
    toneMapping: null,
    toneMappingExposure: null,
  };
  applyRendererLook(renderer, { renderer: { toneMapping: 'Neutral', exposure: 1.3, pixelRatioCap: 1.5 } });
  assert.equal(renderer.outputColorSpace, THREE.SRGBColorSpace);
  assert.equal(renderer.toneMapping, THREE.NeutralToneMapping);
  assert.equal(renderer.toneMappingExposure, 1.3);
  assert.deepEqual(calls, [1]);
});
