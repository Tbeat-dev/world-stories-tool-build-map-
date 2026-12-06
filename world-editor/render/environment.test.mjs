import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyRendererLook, EnvironmentRenderer, sunDirection } from './environment.js';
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

test('world sync after adding an object preserves the loaded panorama background', () => {
  const scene = new THREE.Scene();
  const renderer = {
    setPixelRatio() {},
    shadowMap: {},
  };
  const sun = new THREE.DirectionalLight();
  const hemi = new THREE.HemisphereLight();
  const environmentRenderer = new EnvironmentRenderer(scene, renderer, sun, hemi);
  const panorama = new THREE.Texture();
  environmentRenderer._panoramaTexture = panorama;
  environmentRenderer._skyLoadKey = 'sky-hash:0:1:false';
  scene.background = panorama;

  environmentRenderer.sync({
    sky: { mode: 'panorama', textureHash: 'sky-hash', rotation: 0, exposure: 1 },
    ambientSettings: { ibl: false },
  });

  assert.equal(scene.background, panorama);
  environmentRenderer.dispose();
  panorama.dispose();
});
