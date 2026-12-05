import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CommandManager,
  ConvertLegacyTerrainToTilesCommand,
  CreateTerrainTileSetCommand,
  TerrainTileBrushCommand,
} from './commands.js';
import { migrateZoneWorldToV2 } from './migration.js';
import { WorldState } from './state.js';
import { validateWorld } from './validation.js';
import { exportWorldCellsZip, importWorldCellsZip } from './zipArchive.js';
import {
  applyTerrainTileBrush,
  applyTerrainTileBrushChanges,
  buildTerrainTileMeshData,
  chooseTerrainTileLod,
  convertLegacyTerrainToTileSet,
  createTerrainTileSet,
  generateTerrainTileHeights,
  getTerrainTileKeys,
  sampleTerrainTileSetHeight,
  validateTerrainTileSet,
} from './terrainTiles.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/zone-world-v1.json', import.meta.url), 'utf8'));

function createOpenWorld() {
  const migrated = migrateZoneWorldToV2(fixture);
  const state = new WorldState();
  state.replaceWorldData(migrated.data);
  return state;
}

test('world-space terrain tiles have matching edges and normals regardless of build order', () => {
  const set = createTerrainTileSet({ seed: 90210, heightScale: 48 });
  const left = generateTerrainTileHeights(set, '-1,0');
  const right = generateTerrainTileHeights(set, '0,0');
  const res = set.resolution;
  for (let z = 0; z < res; z += 1) assert.equal(left[z * res + res - 1], right[z * res]);
  const leftMesh = buildTerrainTileMeshData(set, '-1,0', 2);
  const rightMesh = buildTerrainTileMeshData(set, '0,0', 2);
  const edge = leftMesh.cells + 1;
  for (let iz = 0; iz <= leftMesh.cells; iz += 1) {
    const leftIndex = iz * edge + leftMesh.cells;
    const rightIndex = iz * edge;
    assert.equal(leftMesh.positions[leftIndex * 3 + 1], rightMesh.positions[rightIndex * 3 + 1]);
    for (let axis = 0; axis < 3; axis += 1) {
      assert.equal(leftMesh.normals[leftIndex * 3 + axis], rightMesh.normals[rightIndex * 3 + axis]);
    }
  }
});

test('terrain LOD mesh has 1/2/4 sampling, upward normals, and a downward skirt', () => {
  const set = createTerrainTileSet({ seed: 77 });
  const fine = buildTerrainTileMeshData(set, '0,0', 1, 3);
  const medium = buildTerrainTileMeshData(set, '0,0', 2, 3);
  const coarse = buildTerrainTileMeshData(set, '0,0', 4, 3);
  assert.equal(fine.cells, 256);
  assert.equal(medium.cells, 128);
  assert.equal(coarse.cells, 64);
  assert.ok(fine.positions.length / 3 > fine.topVertexCount);
  assert.ok(fine.indices.length > (fine.cells * fine.cells * 6));
  for (let i = 1; i < fine.normals.length; i += 3) assert.ok(fine.normals[i] > 0);
  assert.equal(chooseTerrainTileLod(100, 256), 1);
  assert.equal(chooseTerrainTileLod(700, 256), 2);
  assert.equal(chooseTerrainTileLod(1400, 256), 4);
});

test('a brush at a four-tile corner updates shared world vertices and undo restores the exact field', () => {
  const set = createTerrainTileSet({
    seed: 42,
    worldBounds: { minX: -512, minZ: -512, maxX: 512, maxZ: 512 },
  });
  const before = sampleTerrainTileSetHeight(set, 0, 0);
  const result = applyTerrainTileBrush(set, { x: 0, z: 0, radius: 2.5, strength: 2 });
  assert.deepEqual(new Set(result.touchedTileKeys), new Set(['-1,-1', '0,-1', '-1,0', '0,0']));
  assert.ok(Object.keys(result.changes.after).length > 0);
  assert.notEqual(sampleTerrainTileSetHeight(result.terrainTileSet, 0, 0), before);
  const undone = applyTerrainTileBrushChanges(result.terrainTileSet, result.changes, 'before');
  assert.equal(sampleTerrainTileSetHeight(undone, 0, 0), before);
  assert.deepEqual(undone.heightOverrides, {});
  assert.equal(validateTerrainTileSet(undone).valid, true);
});

test('legacy terrain conversion keeps the original grid and partitions its bounds into Tiles', () => {
  const terrain = {
    terrainId: 'terrain_0001', name: 'Legacy Hill', width: 256, depth: 256,
    resolution: 3, position: [0, 7, 0], heights: [1, 0, 1, 1, 1, 2, 1, 3, 1, 4, 1, 5, 1, 6, 1, 7, 1, 8],
  };
  const converted = convertLegacyTerrainToTileSet(terrain, { tileSize: 256, seed: 12 });
  assert.deepEqual(converted.tileKeys.sort(), ['-1,-1', '-1,0', '0,-1', '0,0']);
  assert.equal(sampleTerrainTileSetHeight(converted.terrainTileSet, -128, -128), 7);
  assert.equal(sampleTerrainTileSetHeight(converted.terrainTileSet, 128, 128), 15);
  assert.equal(sampleTerrainTileSetHeight(converted.terrainTileSet, 129, 129), null);
  assert.equal(validateTerrainTileSet(converted.terrainTileSet).valid, true);
});

test('terrain tile key enumeration honors negative world coordinates and exclusive maximum bounds', () => {
  assert.deepEqual(
    getTerrainTileKeys({ minX: -256, minZ: -256, maxX: 256, maxZ: 256 }, 256).sort(),
    ['-1,-1', '-1,0', '0,-1', '0,0']
  );
});

test('WorldState persists tiled terrain and validates its map across save/load', () => {
  const state = createOpenWorld();
  const commands = new CommandManager(state);
  const set = commands.execute(new CreateTerrainTileSetCommand({ heightScale: 40, seed: 9 }));
  assert.equal(set.terrainSetId, 'tileset_0001');
  assert.equal(state.getTerrainTileSets().length, 1);
  assert.ok(state.getWorldCellKeys().includes('-8,-8'));
  assert.equal(validateWorld(state.serializeWorld()).valid, true);
  const restored = new WorldState();
  restored.replaceWorldData(state.serializeWorld());
  assert.equal(restored.getTerrainTileSet(set.terrainSetId).seed, 9);
  commands.undo();
  assert.equal(state.getTerrainTileSets().length, 0);
  commands.redo();
  assert.equal(state.getTerrainTileSets().length, 1);
});

test('Terrain Tile Brush is one cross-Cell Undo/Redo command', () => {
  const state = createOpenWorld();
  const commands = new CommandManager(state);
  const set = commands.execute(new CreateTerrainTileSetCommand({ heightScale: 40, seed: 19 }));
  const before = sampleTerrainTileSetHeight(state.getTerrainTileSet(set.terrainSetId), 0, 0);
  commands.execute(new TerrainTileBrushCommand({
    terrainSetId: set.terrainSetId,
    samples: [{ x: 0, z: 0, radius: 2.5, strength: 2 }],
  }));
  const edited = state.getTerrainTileSet(set.terrainSetId);
  assert.notEqual(sampleTerrainTileSetHeight(edited, 0, 0), before);
  assert.ok(state.getDirtyCellKeys().includes('-1,-1'));
  assert.ok(state.getDirtyCellKeys().includes('0,0'));
  commands.undo();
  assert.equal(sampleTerrainTileSetHeight(state.getTerrainTileSet(set.terrainSetId), 0, 0), before);
  commands.redo();
  assert.notEqual(sampleTerrainTileSetHeight(state.getTerrainTileSet(set.terrainSetId), 0, 0), before);
});

test('Convert Terrain to Tiles preserves source height data and can be undone/redone', () => {
  const state = createOpenWorld();
  for (const existing of state.getTerrains()) state._removeTerrainById(existing.terrainId);
  const terrain = {
    terrainId: 'terrain_legacy_1', name: 'Preserve Me', zoneId: 'zone_north',
    width: 64, depth: 64, resolution: 3, position: [0, 7, 0],
    heights: [1, 0, 1, 1, 1, 2, 1, 3, 1, 4, 1, 5, 1, 6, 1, 7, 1, 8],
  };
  state._insertTerrain(terrain);
  const before = state.getTerrain(terrain.terrainId);
  const commands = new CommandManager(state);
  commands.execute(new ConvertLegacyTerrainToTilesCommand({ seed: 7 }));
  const set = state.getTerrainTileSets().find((tileSet) => tileSet.legacySource?.sourceTerrainId === terrain.terrainId);
  assert.ok(set);
  assert.equal(state.getTerrain(terrain.terrainId), null);
  assert.equal(sampleTerrainTileSetHeight(state.getTerrainTileSet(set.terrainSetId), -32, -32), 7);
  assert.equal(validateWorld(state.serializeWorld()).valid, true);
  commands.undo();
  assert.deepEqual(state.getTerrain(terrain.terrainId), before);
  assert.equal(state.getTerrainTileSets().length, 0);
  commands.redo();
  assert.equal(state.getTerrain(terrain.terrainId), null);
  assert.equal(state.getTerrainTileSets().length, 1);
});

test('ZIP stores edited terrain tiles separately and round-trips terrain checksums', async () => {
  const state = createOpenWorld();
  state._insertTerrainTileSet(createTerrainTileSet({
    terrainSetId: 'tileset_zip',
    worldBounds: { minX: -256, minZ: -256, maxX: 256, maxZ: 256 },
  }));
  const edited = applyTerrainTileBrush(state.getTerrainTileSet('tileset_zip'), {
    x: 0, z: 0, radius: 2.5, strength: 2,
  });
  state._replaceTerrainTileSet(edited.terrainTileSet, edited.touchedTileKeys);
  const expected = state.serializeWorld();
  const exported = await exportWorldCellsZip(expected);
  assert.equal(exported.ok, true, exported.errors?.join('; '));
  const imported = await importWorldCellsZip(exported.bytes);
  assert.equal(imported.ok, true, imported.errors?.join('; '));
  assert.equal(canonicalTerrain(imported.data.terrainTileSets[0]), canonicalTerrain(expected.terrainTileSets[0]));
});

function canonicalTerrain(set) {
  return JSON.stringify({ ...set, heightOverrides: Object.fromEntries(Object.entries(set.heightOverrides || {}).sort(([a], [b]) => a.localeCompare(b))) });
}
