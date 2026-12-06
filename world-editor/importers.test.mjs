import test from 'node:test';
import assert from 'node:assert/strict';
import { audioImporter, parseWavMetadata } from './importers/audio.js';
import { inferTextureUsage, textureColorSpace } from './importers/texture.js';
import { detectImporter } from './importers/registry.js';
import { importNonModelFiles } from './importers/pipeline.js';
import { ImportAssetsCommand, CommandManager, CreateObjectCommand, UpdateObjectCommand, SmartAssignAssetsCommand } from './commands.js';
import { WorldState } from './state.js';
import { validateWorld } from './validation.js';

function createTestWav({ channels = 2, seconds = 1, sampleRate = 44100 } = {}) {
  const dataSize = seconds * sampleRate * channels * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const write = (offset, value) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, channels, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true); view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, dataSize, true);
  for (let frame = 0; frame < sampleRate * seconds; frame += 1) {
    const sample = Math.round(Math.sin(2 * Math.PI * 440 * frame / sampleRate) * 0x3000);
    for (let channel = 0; channel < channels; channel += 1) view.setInt16(44 + (frame * channels + channel) * 2, sample, true);
  }
  return buffer;
}

function namedBlob(buffer, name, type) {
  const blob = new Blob([buffer], { type });
  Object.defineProperty(blob, 'name', { value: name });
  return blob;
}

test('texture usage detection distinguishes panorama from PBR channels and assigns color space', () => {
  assert.equal(inferTextureUsage('sky_test_2to1.png', 512, 256), 'Panorama (bầu trời)');
  assert.equal(inferTextureUsage('sky_test.png', 1024, 512), 'Panorama (bầu trời)');
  assert.equal(inferTextureUsage('grass_albedo.png', 2048, 1024), 'Albedo');
  assert.equal(inferTextureUsage('grass_normal.png', 2048, 1024), 'Normal');
  assert.equal(textureColorSpace('Albedo'), 'srgb');
  assert.equal(textureColorSpace('Normal'), 'linear');
});

test('import detection trusts PNG magic bytes over an incorrect filename extension', async () => {
  const pngHeader = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const detection = await detectImporter(namedBlob(pngHeader, 'sky.jpg', 'image/jpeg'));
  assert.equal(detection.type, 'texture');
  assert.equal(detection.id, 'texture-raster');
  assert.match(detection.warnings.join(' '), /không khớp/i);
});

test('unsupported engine formats are reported as SKIPPED and never create placeholder Assets', async () => {
  const formats = ['FBX', 'OBJ', 'MTL', 'DAE', 'STL', 'PLY', '3MF', 'HDR', 'EXR', 'KTX2', 'TGA', 'DDS', 'R16'];
  const files = formats.map((extension) => namedBlob(new Uint8Array([1, 2, 3, 4]), `sample.${extension.toLowerCase()}`, 'application/octet-stream'));
  const worldState = {
    getAssets: () => [],
    generateAssetId: () => assert.fail('Không được tạo Asset từ định dạng chưa hỗ trợ.'),
  };
  const commandManager = { execute: () => assert.fail('Không được commit lô chỉ chứa định dạng chưa hỗ trợ.') };
  const report = await importNonModelFiles(files, { worldState, commandManager });
  assert.equal(report.imported.length, 0);
  assert.equal(report.errors.length, 0);
  assert.equal(report.skipped.length, formats.length);
  for (const item of report.skipped) {
    assert.match(item.reason, /SKIPPED/i, item.file);
    assert.match(item.reason, /chưa được triển khai/i, item.file);
  }
});

test('damaged texture and WAV headers fail cleanly instead of being imported', async () => {
  const damagedPng = namedBlob(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), 'broken.png', 'image/png');
  const damagedWav = namedBlob(new Uint8Array(48), 'broken.wav', 'audio/wav');
  const worldState = { getAssets: () => [], generateAssetId: () => assert.fail('Không được tạo Asset từ file hỏng.') };
  const commandManager = { execute: () => assert.fail('Không được commit file hỏng.') };
  const report = await importNonModelFiles([damagedPng, damagedWav], { worldState, commandManager });
  assert.equal(report.imported.length, 0);
  assert.equal(report.skipped.length, 0);
  assert.equal(report.errors.length, 2);
  assert.match(report.errors.find((item) => item.file === 'broken.png').reason, /giải mã/i);
  assert.match(report.errors.find((item) => item.file === 'broken.wav').reason, /WAV/i);
});

test('WAV importer reports stereo duration and selects decoded or streaming by thresholds', async () => {
  const wav = createTestWav();
  const metadata = parseWavMetadata(wav);
  assert.equal(metadata.channels, 2);
  assert.equal(metadata.sampleRate, 44100);
  assert.equal(metadata.duration, 1);
  const imported = await audioImporter.import(namedBlob(wav, 'rock_scrape.wav', 'audio/wav'), { ...audioImporter.defaultSettings(), normalize: true });
  assert.equal(imported.type, 'audio');
  assert.equal(imported.channels, 1); // SFX force-mono is recorded as the playback channel count.
  assert.equal(imported.originalChannels, 2);
  assert.equal(imported.loadType, 'decoded');
  assert.ok(imported.peak > 0.1);
  assert.ok(imported.rms > 0.1);
  assert.ok(imported.waveform.some((peak) => peak > 0));
  assert.ok(imported.gainOffsetDb > 0);
});

test('batch import command rolls back atomically and supports undo/redo', () => {
  const world = new WorldState();
  const command = new ImportAssetsCommand({ assets: [
    { assetId: 'asset_batch_test', name: 'one', path: 'asset://one', type: 'texture' },
    { assetId: 'asset_batch_test', name: 'duplicate', path: 'asset://two', type: 'texture' },
  ] });
  assert.throws(() => command.execute(world), /không hợp lệ|đã tồn tại/i);
  assert.equal(world.hasAsset('asset_batch_test'), false);

  const valid = new ImportAssetsCommand({ assets: [{ assetId: 'asset_audio_test', name: 'rock_scrape', path: 'asset://audio', type: 'audio' }] });
  valid.execute(world);
  assert.equal(world.getAsset('asset_audio_test').type, 'audio');
  valid.undo(world);
  assert.equal(world.hasAsset('asset_audio_test'), false);
  valid.execute(world);
  assert.equal(world.hasAsset('asset_audio_test'), true);
});

test('audio component is command-backed, serializes, validates references, and undoes cleanly', () => {
  const world = new WorldState();
  const manager = new CommandManager(world);
  manager.execute(new ImportAssetsCommand({ assets: [
    { assetId: 'asset_audio_test', name: 'rock_scrape', path: 'asset://audio', type: 'audio' },
    { assetId: 'asset_rock_test', name: 'rock', path: 'asset://model', type: 'model' },
  ] }));
  manager.execute(new CreateObjectCommand({ assetId: 'asset_rock_test', name: 'Rock_01' }));
  const rock = world.getObjects().find((object) => object.name === 'Rock_01');
  manager.execute(new UpdateObjectCommand({ objectId: rock.objectId, patch: { audio: { assetId: 'asset_audio_test', bus: 'SFX', volume: 1, spatial: true, refDistance: 5, maxDistance: 80 } } }));
  const snapshot = world.serializeWorld();
  assert.equal(snapshot.objects.find((object) => object.objectId === rock.objectId).audio.assetId, 'asset_audio_test');
  assert.equal(validateWorld(snapshot).valid, true);
  manager.undo();
  assert.equal(world.getObject(rock.objectId).audio, undefined);
  const broken = structuredClone(snapshot);
  broken.objects.find((object) => object.objectId === rock.objectId).audio.maxDistance = 5;
  assert.equal(validateWorld(broken).valid, false);
});

test('validation refuses a non-panorama texture in the Sky slot', () => {
  const world = new WorldState();
  world._insertAsset({ assetId: 'asset_normal_map', name: 'rock_normal', path: 'asset://normal', type: 'texture', usage: 'Normal' });
  const snapshot = world.serializeWorld();
  snapshot.environment = { sky: { mode: 'panorama', textureAssetId: 'asset_normal_map' } };
  const result = validateWorld(snapshot);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => /usage Panorama/i.test(error)));
});

test('Music audio Asset cannot be assigned as a spatial Object component', () => {
  const world = new WorldState();
  const manager = new CommandManager(world);
  manager.execute(new ImportAssetsCommand({ assets: [
    { assetId: 'asset_music_test', name: 'music', path: 'asset://music', type: 'audio', importSettings: { class: 'Music' } },
    { assetId: 'asset_rock_music_test', name: 'rock', path: 'asset://model', type: 'model' },
  ] }));
  const rock = manager.execute(new CreateObjectCommand({ assetId: 'asset_rock_music_test', name: 'Rock_01' }));
  assert.throws(() => manager.execute(new UpdateObjectCommand({ objectId: rock.objectId, patch: { audio: { assetId: 'asset_music_test', bus: 'SFX', class: 'SFX', spatial: true } } })), /Music không thể/i);
  assert.equal(world.getObject(rock.objectId).audio, undefined);
});

test('Smart Assign applies compatible sky/audio suggestions in one undoable command', () => {
  const world = new WorldState();
  const manager = new CommandManager(world);
  manager.execute(new ImportAssetsCommand({ assets: [
    { assetId: 'asset_audio_scrape', name: 'rock_scrape', path: 'asset://audio', type: 'audio', usage: 'SFX', importSettings: { class: 'SFX' } },
    { assetId: 'asset_sky_test', name: 'sky_test', path: 'asset://sky', type: 'texture', usage: 'Panorama (bầu trời)', hash: 'a'.repeat(64) },
    { assetId: 'asset_rock_target', name: 'Rock', path: 'asset://rock', type: 'model' },
  ] }));
  const rock = manager.execute(new CreateObjectCommand({ assetId: 'asset_rock_target', name: 'Rock_01' }));
  manager.execute(new SmartAssignAssetsCommand({ assignments: [
    { kind: 'sky', assetId: 'asset_sky_test' },
    { kind: 'audio', assetId: 'asset_audio_scrape', objectId: rock.objectId },
  ] }));
  assert.equal(world.getEnvironment().sky.textureAssetId, 'asset_sky_test');
  assert.equal(world.getObject(rock.objectId).audio.assetId, 'asset_audio_scrape');
  manager.undo();
  assert.equal(world.getEnvironment(), null);
  assert.equal(world.getObject(rock.objectId).audio, undefined);
});
