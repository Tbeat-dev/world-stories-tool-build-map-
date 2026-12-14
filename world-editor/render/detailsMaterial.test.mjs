import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState, migrateWorldToLatest } from '../state.js';
import {
  ApplyDetailsMaterialCommand,
  CommandManager,
  CreateMaterialCommand,
  CreateObjectCommand,
  CreateTerrainCommand,
} from '../commands.js';
import { validateWorld } from '../validation.js';
import { build as buildPrimitive } from '../ai/generators/primitive.js';
import { ensureBoxProjectionUv } from './pbrMaterial.js';
import { isTerrainMaterialTarget, resolveMaterialTargetsState } from '../ui/detailsMaterial.js';

function createTestWorld() {
  const ws = new WorldState();
  const cmd = new CommandManager(ws);
  ws.replaceWorldData({
    version: '2.0',
    activeZoneId: 'zone_0001',
    zones: [{ zoneId: 'zone_0001', name: 'Zone_001', bounds: { min: [-200, -10, -200], max: [200, 120, 200] }, terrainId: null }],
    assets: [
      {
        assetId: 'asset_model_crate',
        name: 'Crate',
        path: 'asset://sha256/' + 'a'.repeat(64),
        type: 'model',
        hash: 'a'.repeat(64),
        tags: ['prop'],
        size: [2, 2, 2],
      },
      {
        assetId: 'asset_tex_grass',
        name: 'Grass_Albedo',
        path: 'asset://sha256/' + 'b'.repeat(64),
        type: 'texture',
        hash: 'b'.repeat(64),
        mimeType: 'image/png',
        usage: 'Albedo',
        tags: ['texture', 'grass'],
        size: [1, 1, 1],
      },
      {
        assetId: 'asset_tex_stone',
        name: 'Stone_Albedo',
        path: 'asset://sha256/' + 'c'.repeat(64),
        type: 'texture',
        hash: 'c'.repeat(64),
        mimeType: 'image/png',
        usage: 'Albedo',
        tags: ['texture', 'stone'],
        size: [1, 1, 1],
      },
    ],
    objects: [],
    materials: [],
    lights: [],
    spawnPoints: [],
    triggers: [],
    prefabs: [],
    terrains: [],
  });
  return { ws, cmd };
}

test('ensureBoxProjectionUv generates orthogonal UVs for UV-less geometry such as Ramp primitive', () => {
  const rampGroup = buildPrimitive({ shape: 'ramp', size: [4, 2, 6] });
  const rampMesh = rampGroup.children[0];
  assert.equal(rampMesh.geometry.attributes.uv, undefined);

  const generated = ensureBoxProjectionUv(rampMesh.geometry);
  assert.equal(generated, true);
  const uv = rampMesh.geometry.attributes.uv;
  assert.ok(uv && uv.count === rampMesh.geometry.attributes.position.count);
  for (let i = 0; i < uv.count; i += 1) {
    assert.ok(Number.isFinite(uv.getX(i)) && uv.getX(i) >= -1e-5 && uv.getX(i) <= 1.0001);
    assert.ok(Number.isFinite(uv.getY(i)) && uv.getY(i) >= -1e-5 && uv.getY(i) <= 1.0001);
  }
  // Subsequent call should be a no-op because UVs already exist
  assert.equal(ensureBoxProjectionUv(rampMesh.geometry), false);
});

test('Terrain_01 and terrain targets default to 20x20 Repeat while normal objects default to 1x1', () => {
  const { ws, cmd } = createTestWorld();
  const obj = cmd.execute(new CreateObjectCommand({ assetId: 'asset_model_crate', name: 'Crate_01' }));
  const tr = cmd.execute(new CreateTerrainCommand({ name: 'Terrain_01', width: 100, depth: 100, resolution: 17 }));

  assert.equal(isTerrainMaterialTarget(obj), false);
  assert.equal(isTerrainMaterialTarget({ kind: 'terrain', ...tr }), true);
  assert.equal(isTerrainMaterialTarget({ name: 'Terrain_01' }), true);

  const objState = resolveMaterialTargetsState(ws, { objectIds: [obj.objectId] });
  assert.deepEqual(objState.defaultRepeat, [1, 1]);
  assert.equal(objState.repeatX, 1);
  assert.equal(objState.repeatY, 1);

  const terState = resolveMaterialTargetsState(ws, { terrainId: tr.terrainId });
  assert.deepEqual(terState.defaultRepeat, [20, 20]);
  assert.equal(terState.repeatX, 20);
  assert.equal(terState.repeatY, 20);
});

test('ApplyDetailsMaterialCommand updates object/terrain material, asset usage count, clear X, Undo/Redo, and Save/Load', () => {
  const { ws, cmd } = createTestWorld();
  const obj = cmd.execute(new CreateObjectCommand({ assetId: 'asset_model_crate', name: 'Crate_01' }));
  const tr = cmd.execute(new CreateTerrainCommand({ name: 'Terrain_01', width: 100, depth: 100, resolution: 17 }));
  const untouchedTr = cmd.execute(new CreateTerrainCommand({ name: 'Slope_02', width: 40, depth: 40, resolution: 9 }));

  assert.equal(ws.getAssetUsageCount('asset_tex_grass'), 0);

  // Assign texture to Crate_01
  cmd.execute(new ApplyDetailsMaterialCommand({
    objectId: obj.objectId,
    patch: { textureAssetId: 'asset_tex_grass' },
    defaultRepeat: [1, 1],
  }));
  assert.equal(ws.getAssetUsageCount('asset_tex_grass'), 1);

  // Edit color, roughness, repeat on Crate_01 in place
  cmd.execute(new ApplyDetailsMaterialCommand({
    objectId: obj.objectId,
    patch: { color: '#ff8844', roughness: 0.25, uvTile: [3, 4] },
  }));
  const crateState = resolveMaterialTargetsState(ws, { objectIds: [obj.objectId] });
  assert.equal(crateState.color, '#ff8844');
  assert.equal(crateState.roughness, 0.25);
  assert.equal(crateState.repeatX, 3);
  assert.equal(crateState.repeatY, 4);
  assert.equal(crateState.textureAssetId, 'asset_tex_grass');

  // Assign grass texture to Terrain_01 -> defaults to 20x20 and increments usage count to 2
  cmd.execute(new ApplyDetailsMaterialCommand({
    terrainId: tr.terrainId,
    patch: { textureAssetId: 'asset_tex_grass' },
    defaultRepeat: [20, 20],
  }));
  assert.equal(ws.getAssetUsageCount('asset_tex_grass'), 2);
  const trState = resolveMaterialTargetsState(ws, { terrainId: tr.terrainId });
  assert.equal(trState.repeatX, 20);
  assert.equal(trState.repeatY, 20);
  assert.equal(trState.textureAssetId, 'asset_tex_grass');

  // Validate + Save/Load round-trip
  const serialized = ws.serializeWorld();
  assert.equal(validateWorld(serialized).valid, true);
  assert.equal('materialRef' in serialized.terrains.find((t) => t.terrainId === untouchedTr.terrainId), false);
  const migrated = migrateWorldToLatest(serialized);
  const reloaded = new WorldState();
  reloaded.replaceWorldData(migrated);
  const reloadedTrState = resolveMaterialTargetsState(reloaded, { terrainId: tr.terrainId });
  assert.equal(reloadedTrState.textureAssetId, 'asset_tex_grass');
  assert.equal(reloadedTrState.repeatX, 20);
  assert.equal(reloadedTrState.repeatY, 20);
  assert.equal(reloaded.getAssetUsageCount('asset_tex_grass'), 2);

  // Clear Crate_01 texture with X -> maps.albedo becomes null & usage drops back to 1
  cmd.execute(new ApplyDetailsMaterialCommand({
    objectId: obj.objectId,
    patch: { textureAssetId: null },
  }));
  assert.equal(ws.getAssetUsageCount('asset_tex_grass'), 1);
  assert.equal(resolveMaterialTargetsState(ws, { objectIds: [obj.objectId] }).textureAssetId, null);

  // Undo clear -> usage returns to 2, then Redo clear -> usage back to 1
  cmd.undo();
  assert.equal(ws.getAssetUsageCount('asset_tex_grass'), 2);
  assert.equal(resolveMaterialTargetsState(ws, { objectIds: [obj.objectId] }).textureAssetId, 'asset_tex_grass');
  cmd.redo();
  assert.equal(ws.getAssetUsageCount('asset_tex_grass'), 1);
});

test('ApplyDetailsMaterialCommand handles multi-select without double-counting shared Material Assets', () => {
  const { ws, cmd } = createTestWorld();
  const matAsset = cmd.execute(new CreateMaterialCommand({
    name: 'SharedPbrAsset',
    color: '#abcdef',
    maps: { albedo: { textureAssetId: 'asset_tex_stone', texCoord: 0 } },
  }));
  // Material created via CreateMaterialCommand should count asset_tex_stone ONCE (not double-counted)
  assert.equal(ws.getAssetUsageCount('asset_tex_stone'), 1);

  const o1 = cmd.execute(new CreateObjectCommand({ assetId: 'asset_model_crate', name: 'C1' }));
  const o2 = cmd.execute(new CreateObjectCommand({ assetId: 'asset_model_crate', name: 'C2' }));

  // Give o1 a custom color, leave o2 pointing to shared Material Asset
  ws._patchObject(o2.objectId, { materialRef: matAsset.materialId });
  cmd.execute(new ApplyDetailsMaterialCommand({
    objectId: o1.objectId,
    patch: { color: '#ff0000' },
  }));

  // Multi-select edit on both objects assigning asset_tex_grass
  cmd.execute(new ApplyDetailsMaterialCommand({
    objectIds: [o1.objectId, o2.objectId],
    patch: { textureAssetId: 'asset_tex_grass', roughness: 0.35 },
  }));

  assert.equal(ws.getAssetUsageCount('asset_tex_grass'), 2);
  assert.equal(resolveMaterialTargetsState(ws, { objectIds: [o1.objectId] }).color, '#ff0000');
  assert.equal(resolveMaterialTargetsState(ws, { objectIds: [o2.objectId] }).color, '#abcdef');
  const multi = resolveMaterialTargetsState(ws, { objectIds: [o1.objectId, o2.objectId] });
  assert.equal(multi.colorMixed, true);
  assert.equal(multi.roughnessMixed, false);
  assert.equal(multi.roughness, 0.35);
  assert.equal(multi.textureMixed, false);
  assert.equal(multi.textureAssetId, 'asset_tex_grass');

  // Shared Material Asset itself stays untouched (o2 forked to its own inline material)
  assert.equal(ws.getMaterial(matAsset.materialId).maps.albedo.textureAssetId, 'asset_tex_stone');
});
