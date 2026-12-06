import test from 'node:test';
import assert from 'node:assert/strict';

// Keep unfinished Phase 10 cases visible in the test report. Each must be
// replaced with a generated fixture and executable assertions when implemented.
const unavailableCases = [
  ['IMP-G1-CANCEL', 'Import dialog cancellation and per-file progress', 'The pipeline has hooks, but no user-facing progress/cancel controls are wired.'],
  ['IMP-G1-MIXED-TX', 'Mixed model + media import commits as one transaction', 'GLTF model import and non-model import still use separate commands.'],
  ['IMP-M1-EXTRACT', 'Extract embedded GLB textures/materials into deduplicated Assets', 'The existing GLTF path does not extract embedded resources as separate Assets.'],
  ['IMP-M2', 'OBJ+MTL decode, URI grouping, and relink missing textures', 'OBJ/MTL loaders are not registered.'],
  ['IMP-M3', 'FBX unit scale, up-axis conversion, and reimport preserving assetId', 'FBX loader and mesh reimport are not implemented.'],
  ['IMP-M4', 'DAE/STL/PLY decoding, PLY vertex colors, and STL normals', 'DAE, STL, and PLY loaders are not registered.'],
  ['IMP-T2-GPU', 'Apply texture import options to runtime THREE.Texture', 'The importer records settings; it does not yet bind them to loaded runtime textures.'],
  ['SKY-3-PIXELS', 'Exact six-direction panorama pixel and rotation checks', 'The browser test confirms texture installation, but does not measure rendered pixels.'],
  ['SKY-6', 'Cubemap six-face grouping, axis orientation, and render checks', 'Cubemap face grouping and CubeTexture loading are not implemented.'],
  ['SKY-7', 'HDR/EXR float decode retaining values above 1', 'Radiance HDR and OpenEXR decoders are not registered.'],
  ['SKY-8-ARCHIVE', 'Export/import project archive with content blobs and missing-blob recovery', 'Project archive asset-binary export/import is not implemented.'],
  ['ROCK-1-DSP', 'Apply forceMono, trimSilence, fade, and sample-rate processing to playback', 'Audio import stores these options and WAV analysis; the playback processing path is absent.'],
  ['ROCK-4', 'OfflineAudioContext attenuation curves and PannerNode placement', 'There is no world AudioEngine; only metadata and a direct preview control exist.'],
  ['ROCK-5', 'Autoplay/onNear/onEvent triggers, cooldown, and one-shot behavior', 'World audio trigger scheduling is not implemented.'],
  ['ROCK-6', 'Master/Music/SFX/Ambient/UI buses, mute/solo, and gesture resume', 'Audio buses and shared AudioContext lifecycle are not implemented.'],
  ['ROCK-10', 'Virtual voices and nearest-listener max-voice budget', 'Voice culling and voice-budget management are not implemented.'],
  ['IMP-E1', 'Material Assets, slot/channel assignment, and terrain-layer texture binding', 'Material asset/editor and texture assignment commands are not implemented.'],
  ['IMP-S1-GENERAL', 'Smart Assign material, terrain, region audio, and overwrite matrix', 'Current heuristic supports panorama Sky and rock-named Object audio only.'],
  ['IMP-S1-LLM', 'LLM Assign Plan payload, preview, and free-only guard', 'No LLM Smart Assign request path exists.'],
];

for (const [id, label, reason] of unavailableCases) {
  test(`${id}: ${label}`, { skip: `SKIPPED: ${reason}` }, () => {
    assert.fail('Replace this skipped case with a generated-fixture implementation test when the feature is ready.');
  });
}
