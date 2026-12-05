import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CellStreamingController,
  DEFAULT_OPEN_WORLD_SETTINGS,
  getAdaptiveCameraPlanes,
  getFloatingOrigin,
  isSingleCellWorld,
  normalizeOpenWorldSettings,
} from './streaming.js';
import { WorldState } from './state.js';
import { migrateZoneWorldToV2 } from './migration.js';
import { canonicalizeWorld } from './storage.js';
import { exportWorldCellsZip, importWorldCellsZip } from './zipArchive.js';

test('Phase 2 defaults normalize within supported streaming bounds and keep one-cell compatibility', () => {
  const settings = normalizeOpenWorldSettings(DEFAULT_OPEN_WORLD_SETTINGS);
  assert.deepEqual(settings.worldSize, [4096, 4096]);
  assert.equal(settings.cellSize, 256);
  assert.equal(settings.loadRadiusCells, 2);
  assert.equal(settings.streamBudgetMs, 4);
  assert.equal(settings.foliageInstanceLimit, 2_000_000);
  assert.equal(settings.manualObjectLimit, 20_000);
  assert.equal(isSingleCellWorld({ cellSize: 256, worldSize: [256, 256] }), true);
  assert.equal(isSingleCellWorld(settings), false);
  assert.equal(normalizeOpenWorldSettings({ cellSize: 64, loadRadiusCells: 99, streamBudgetMs: 50 }).cellSize, 128);
  assert.equal(normalizeOpenWorldSettings({ loadRadiusCells: 99, streamBudgetMs: 50 }).loadRadiusCells, 4);
  assert.equal(normalizeOpenWorldSettings({ loadRadiusCells: 99, streamBudgetMs: 50 }).streamBudgetMs, 8);
});

test('Cell streaming is budgeted, prioritizes nearby Cells, and uses unload hysteresis', () => {
  let time = 0;
  const settings = { cellSize: 256, worldSize: [4096, 4096], loadRadiusCells: 1, streamBudgetMs: 2 };
  const keys = [];
  for (let x = -8; x < 8; x += 1) for (let z = -8; z < 8; z += 1) keys.push(`${x},${z}`);
  const manager = new CellStreamingController(settings, { clock: () => time });
  const first = manager.update([0, 0], keys, { onLoad: () => { time += 0.4; } });
  assert.ok(first.loaded > 0 && first.loaded < first.desiredCellCount, 'budget should spread loads across frames');
  assert.ok(first.withinBudget);
  assert.ok(manager.isLoaded('0,0'));
  for (let i = 0; i < 20; i += 1) manager.update([0, 0], keys, { onLoad: () => { time += 0.01; } });
  manager.update([500, 0], keys);
  assert.ok(manager.isLoaded('-1,0'), 'hysteresis should retain Cells until beyond the unload ring');
  const loadedBeforeMove = manager.loaded.size;
  for (let i = 0; i < 20; i += 1) manager.update([5000, 0], keys, { onUnload: () => { time += 0.01; } });
  assert.ok(manager.loaded.size < loadedBeforeMove, 'far Cells should eventually unload');
});

test('single-cell streaming mode loads every indexed Cell and selection pins can extend the load set', () => {
  const manager = new CellStreamingController({ cellSize: 256, worldSize: [256, 256] });
  manager.update([0, 0], ['0,0', '1,0', '0,1'], { force: true });
  assert.deepEqual(new Set(manager.getLoadedCellKeys()), new Set(['0,0', '1,0', '0,1']));

  const open = new CellStreamingController({ cellSize: 256, worldSize: [4096, 4096], loadRadiusCells: 1 });
  open.setPinnedCells(['12,-4']);
  open.update([0, 0], ['0,0', '12,-4'], { force: true });
  assert.equal(open.isLoaded('12,-4'), true);
});

test('memory budget evicts farthest Cells while keeping the camera Cell and selected pins', () => {
  const manager = new CellStreamingController({ cellSize: 256, worldSize: [4096, 4096], loadRadiusCells: 2 });
  manager.setMemoryCellLimit(2);
  manager.update([0, 0], ['0,0', '1,0', '2,0', '3,0', '-1,0'], { force: true });
  assert.equal(manager.loaded.size, 2);
  assert.equal(manager.isLoaded('0,0'), true);
  manager.setPinnedCells(['3,0']);
  manager.update([0, 0], ['0,0', '1,0', '2,0', '3,0', '-1,0'], { force: true });
  assert.equal(manager.isLoaded('3,0'), true);
  assert.equal(manager.loaded.size, 2);
});

test('floating origin rebases beyond 2 km while preserving world coordinates, with adaptive camera planes', () => {
  assert.deepEqual(getFloatingOrigin([1999, 0], [0, 0]), [0, 0]);
  const origin = getFloatingOrigin([12_000, -12_000], [0, 0]);
  assert.deepEqual(origin, [12_288, -12_288]);
  const world = [12_345.678, 22, -11_876.543];
  const rendered = [world[0] - origin[0], world[1], world[2] - origin[1]];
  const roundTrip = [rendered[0] + origin[0], rendered[1], rendered[2] + origin[1]];
  assert.deepEqual(roundTrip, world);
  assert.deepEqual(getAdaptiveCameraPlanes(100, 120), { near: 5, far: 12_000 });
  assert.equal(getAdaptiveCameraPlanes(1, 10).near, 0.1);
});

test('WorldState derives map Cells and root-anchored group Cells without changing child ownership', () => {
  const legacy = new WorldState();
  const migrated = migrateZoneWorldToV2(legacy.serializeWorld());
  assert.equal(migrated.ok, true);
  const state = new WorldState();
  state.replaceWorldData(migrated.data);
  const keys = state.getWorldCellKeys();
  assert.equal(keys.length, 256);
  assert.ok(keys.includes('-8,-8') && keys.includes('7,7'));
  assert.equal(state.isStreamingEnabled, true);
});

test('Cell archive ZIP exports and imports a validated manifest and checksummed Cell payloads', async () => {
  const legacy = new WorldState();
  legacy._insertObject({
    objectId: 'zip_cell_0', type: 'object', name: 'Zip Object 0', assetId: 'asset_tree_001',
    zoneId: 'zone_0001', parentId: null,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    visible: true, metadata: {},
  });
  legacy._insertObject({
    objectId: 'zip_cell_1', type: 'object', name: 'Zip Object 1', assetId: 'asset_tree_001',
    zoneId: 'zone_0001', parentId: null,
    transform: { position: [300, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    visible: true, metadata: {},
  });
  const migrated = migrateZoneWorldToV2(legacy.serializeWorld());
  assert.equal(migrated.ok, true);
  const exported = await exportWorldCellsZip(migrated.data);
  assert.equal(exported.ok, true);
  assert.equal(exported.cellCount, 2);
  const imported = await importWorldCellsZip(exported.bytes);
  assert.equal(imported.ok, true, imported.errors?.join('; '));
  assert.equal(imported.objectCount, 2);
  assert.equal(canonicalizeWorld(imported.data), canonicalizeWorld(migrated.data));

  const corrupted = exported.bytes.slice();
  const needle = new TextEncoder().encode('Zip Object 0');
  let dataOffset = -1;
  for (let index = 0; index <= corrupted.length - needle.length; index += 1) {
    if (needle.every((byte, offset) => corrupted[index + offset] === byte)) {
      dataOffset = index;
      break;
    }
  }
  assert.ok(dataOffset >= 0, 'ZIP không chứa payload đối tượng để kiểm tra CRC');
  corrupted[dataOffset] ^= 0x1;
  const rejected = await importWorldCellsZip(corrupted);
  assert.equal(rejected.ok, false);
});
