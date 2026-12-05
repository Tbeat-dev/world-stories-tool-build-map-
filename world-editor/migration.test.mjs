import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildManifest,
  canonicalizeWorld,
  parseAndValidateWorldJSONAsync,
  serializeWorldForSaveAsync,
  verifyManifest,
} from './storage.js';
import { WorldState } from './state.js';
import {
  DEFAULT_WORLD_CELL_SIZE,
  OPEN_WORLD_SCHEMA_VERSION,
  ZONE_WORLD_SCHEMA_VERSION,
  dryRunZoneWorldMigration,
  getCellKey,
  getWorldSchemaVersion,
  migrateZoneWorldToV2,
} from './migration.js';
import { validateWorld } from './validation.js';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/zone-world-v1.json', import.meta.url), 'utf8')
);

test('Phase 0 constants identify Zone schema v1 and planned Open World schema v2', () => {
  assert.equal(ZONE_WORLD_SCHEMA_VERSION, 1);
  assert.equal(OPEN_WORLD_SCHEMA_VERSION, 2);
  assert.equal(DEFAULT_WORLD_CELL_SIZE, 256);
  assert.equal(getWorldSchemaVersion({ version: 4 }), 1);
  assert.equal(getWorldSchemaVersion({ schemaVersion: 2 }), 2);
  const legacyShape = { version: 4, zones: [], assets: [], objects: [] };
  assert.equal(
    canonicalizeWorld({ ...legacyShape, schemaVersion: 1 }),
    canonicalizeWorld(legacyShape),
    'Explicit Zone schema marker must not invalidate old checksums'
  );
});

test('cell keys use floor for negative coordinates and validate inputs', () => {
  assert.equal(getCellKey(-0.001, -128, 128), '-1,-1');
  assert.equal(getCellKey(0, 0), '0,0');
  assert.throws(() => getCellKey(Number.NaN, 0), /hữu hạn/);
  assert.throws(() => getCellKey(0, 0, 0), /cellSize/);
});

test('Zone dry-run reports cells and migration risks without changing source data', () => {
  const before = JSON.stringify(fixture);
  const report = dryRunZoneWorldMigration(fixture);

  assert.equal(report.ok, true);
  assert.equal(report.readOnly, true);
  assert.equal(report.converted, false);
  assert.deepEqual(report.counts, {
    zones: 2,
    objects: 3,
    projectedCells: 10,
    objectsOutsideZones: 1,
    overlappingZonePairs: 1,
    oversizedTerrains: 1,
    invalidReferences: 0,
    terrainFootprintOverflow: 0,
  });
  assert.equal(report.projectedCellKeys.length, 10);
  assert(report.projectedCellKeys.includes('-1,-1'));
  assert(report.projectedCellKeys.includes('4,4'));
  assert.equal(report.objectsOutsideZones[0].objectId, 'obj_outside_zones');
  assert.equal(report.overlappingZones[0].zoneIds.length, 2);
  assert.deepEqual(
    [report.oversizedTerrains[0].cellsWide, report.oversizedTerrains[0].cellsDeep],
    [3, 3]
  );
  assert.equal(JSON.stringify(fixture), before);
  assert.equal(validateWorld(fixture).valid, true);
});

test('Zone dry-run surfaces broken references and rejects unsupported schemas', () => {
  const broken = structuredClone(fixture);
  broken.objects[0].zoneId = 'zone_missing';
  broken.objects[0].assetId = 'asset_missing';
  broken.objects[0].parentId = 'obj_missing';

  const report = dryRunZoneWorldMigration(broken);
  assert.equal(report.ok, true);
  assert.deepEqual(
    report.invalidReferences.map((item) => item.kind).sort(),
    ['object-asset', 'object-parent', 'object-zone']
  );
  assert.match(report.risks.join(' '), /tham chiếu bất thường/);

  const unsupported = dryRunZoneWorldMigration({ ...fixture, schemaVersion: 2 });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.readOnly, true);
  assert.match(unsupported.errors[0], /schemaVersion 1/);
});

test('WorldState keeps its spatial index in sync with insert, transform, remove, and load', () => {
  const state = new WorldState();
  const object = {
    objectId: 'indexed_object',
    type: 'object',
    name: 'Indexed Object',
    assetId: 'asset_tree_001',
    transform: { position: [1, 0, 1], rotation: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
    metadata: {},
  };
  state._insertObject(object);
  assert.equal(state.queryObjectsRadius([1, 0, 1], 0)[0].objectId, 'indexed_object');

  state._patchObject('indexed_object', { transform: { position: [300, 0, 1] } });
  assert.equal(state.queryObjectsRadius([1, 0, 1], 1).length, 0);
  assert.equal(state.queryObjectsRadius([300, 0, 1], 0)[0].objectId, 'indexed_object');

  const snapshot = state.serializeWorld();
  state._removeObjectsByIds(new Set(['indexed_object']));
  assert.equal(state.queryObjectsRadius([300, 0, 1], 1).length, 0);
  state.replaceWorldData(snapshot);
  assert.equal(state.queryObjectsRadius([300, 0, 1], 0)[0].objectId, 'indexed_object');
});

test('Zone migration creates an independent schema v2 copy with Regions, Layers, and Cell index', async () => {
  const source = structuredClone(fixture);
  source.lights = [{
    lightId: 'light_legacy', name: 'Legacy Point', kind: 'point', zoneId: 'zone_north',
    color: '#fff4d6', intensity: 1, position: [1, 6, 1], rotation: [0, 0, 0],
    visible: true, metadata: {},
  }];
  const child = structuredClone(source.objects[0]);
  child.objectId = 'obj_cross_zone_child';
  child.name = 'Cross Zone Child';
  child.zoneId = 'zone_river';
  child.parentId = 'obj_negative_cell';
  child.transform.position = [700, 0, 700];
  source.objects.push(child);
  const before = JSON.stringify(source);

  const migrated = migrateZoneWorldToV2(source);
  assert.equal(migrated.ok, true);
  assert.equal(migrated.data.schemaVersion, OPEN_WORLD_SCHEMA_VERSION);
  assert.equal('zones' in migrated.data, false);
  assert.equal(migrated.data.legacyZones.length, 2);
  assert.equal(migrated.data.regions.length, 2);
  assert.equal(migrated.data.layers[0].layerId, 'layer_default');
  assert.equal(migrated.data.objects.length, source.objects.length);
  const oldObject = source.objects[0];
  const newObject = migrated.data.objects.find((object) => object.objectId === oldObject.objectId);
  assert.equal(newObject.legacyZoneId, oldObject.zoneId);
  assert.equal('zoneId' in newObject, false);
  assert.equal(newObject.cellKey, '-1,-1');
  assert.deepEqual(newObject.transform, oldObject.transform);
  assert.equal(newObject.assetId, oldObject.assetId);
  assert.equal(migrated.data.objects.find((object) => object.objectId === child.objectId).legacyZoneId, 'zone_river');
  assert.equal(migrated.data.terrainMode, 'legacy');
  assert.equal(validateWorld(migrated.data).valid, true, validateWorld(migrated.data).errors.join('; '));
  assert.equal(JSON.stringify(source), before, 'Migration mutated the original world');

  const state = new WorldState();
  state.replaceWorldData(migrated.data);
  assert.equal(state.schemaVersion, OPEN_WORLD_SCHEMA_VERSION);
  state._patchObject(oldObject.objectId, { transform: { position: [300, 0, 300] } });
  const moved = state.serializeWorld();
  assert.equal(moved.objects.find((object) => object.objectId === oldObject.objectId).cellKey, '1,1');
  assert.equal(moved.lights[0].legacyZoneId, 'zone_north');
  assert.equal(validateWorld(moved).valid, true, validateWorld(moved).errors.join('; '));

  const removedRegionId = moved.regions[0].regionId;
  state._removeRegionById(removedRegionId);
  const afterRegionDelete = state.serializeWorld();
  assert(afterRegionDelete.objects.some((object) => object.objectId === oldObject.objectId));
  assert.equal(validateWorld(afterRegionDelete).valid, true, validateWorld(afterRegionDelete).errors.join('; '));

  const saved = await serializeWorldForSaveAsync(state);
  assert.equal(saved.ok, true, saved.errors?.join('; '));
  assert.equal(saved.manifest.counts.regions, afterRegionDelete.regions.length);
  assert.equal(saved.manifest.counts.cells, Object.keys(afterRegionDelete.cellIndex).length);
  assert.equal((await verifyManifest(saved.data, saved.manifest)).valid, true);
  const loaded = await parseAndValidateWorldJSONAsync(saved.json);
  assert.equal(loaded.ok, true, loaded.errors?.join('; '));
  assert.equal(loaded.data.schemaVersion, OPEN_WORLD_SCHEMA_VERSION);
  assert.deepEqual(loaded.data.regions, afterRegionDelete.regions);

  const manifest = await buildManifest(afterRegionDelete);
  assert.equal(manifest.schemaVersion, OPEN_WORLD_SCHEMA_VERSION);
});
