import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState } from '../state.js';
import {
  CommandManager,
  CreateMaterialCommand,
  CreateObjectCommand,
  CreateProceduralObjectCommand,
  CreateRegionCommand,
  CreateTerrainTileSetCommand,
  ImportAssetsCommand,
  SmartAssignAssetsCommand,
} from '../commands.js';
import { migrateZoneWorldToV2 } from '../migration.js';
import {
  computeSmartAssignPlan,
  parseSynonymsFromText,
  serializeSynonymsToText,
} from './smartAssignRules.js';

function createRichTestWorld() {
  const ws = new WorldState();
  const mig = migrateZoneWorldToV2(ws.serializeWorld(), { worldSize: [512, 512], cellSize: 256 });
  ws.replaceWorldData(mig.data);
  const cmd = new CommandManager(ws);

  cmd.execute(new ImportAssetsCommand({
    assets: [
      { assetId: 'tex_sky', name: 'sunset_sky_pano', path: 'asset://sha256/' + '1'.repeat(64), type: 'texture', hash: '1'.repeat(64), usage: 'Panorama (bầu trời)' },
      { assetId: 'tex_dirt_base', name: 'Dirt_06_base', path: 'asset://sha256/' + '2'.repeat(64), type: 'texture', hash: '2'.repeat(64), usage: 'Albedo' },
      { assetId: 'tex_dirt_nrm', name: 'Dirt_06_normal', path: 'asset://sha256/' + '3'.repeat(64), type: 'texture', hash: '3'.repeat(64), usage: 'Normal' },
      { assetId: 'tex_grass', name: 'Meadow_Grass_albedo', path: 'asset://sha256/' + '4'.repeat(64), type: 'texture', hash: '4'.repeat(64), usage: 'Albedo' },
      { assetId: 'aud_stream', name: 'tieng_suoi_chay', path: 'asset://sha256/' + '5'.repeat(64), type: 'audio', usage: 'Ambient', importSettings: { class: 'Ambient' } },
      { assetId: 'aud_music', name: 'forest_bgm', path: 'asset://sha256/' + '6'.repeat(64), type: 'audio', usage: 'Music', importSettings: { class: 'Music' } },
      { assetId: 'mdl_crate', name: 'WoodenCrate', path: 'asset://crate', type: 'model', materialSlots: [{ slotIndex: 0, name: 'WoodSlot' }, { slotIndex: 1, name: 'MetalTrim' }] },
      { assetId: 'mdl_rock', name: 'RiverStone', path: 'asset://rock', type: 'model' },
      { assetId: 'mdl_pine', name: 'PineTree_01', path: 'asset://pine', type: 'model' },
    ],
  }));

  const matWood = cmd.execute(new CreateMaterialCommand({ name: 'Oak_Wood_Mat', color: '#8b5a2b' }));
  const matDirt = cmd.execute(new CreateMaterialCommand({ name: 'Dirt_06_Mat', color: '#705030' }));

  const ground = cmd.execute(new CreateProceduralObjectCommand({
    generatorType: 'ground',
    name: 'Ground_01',
    params: { preset: 'dirt', tile: 4, uvRotation: 0 },
  }));
  const crate = cmd.execute(new CreateObjectCommand({ assetId: 'mdl_crate', name: 'WoodCrate_01' }));
  const stone = cmd.execute(new CreateObjectCommand({ assetId: 'mdl_rock', name: 'StreamBoulder_01' }));
  const pine = cmd.execute(new CreateObjectCommand({ assetId: 'mdl_pine', name: 'Pine_Forest_01' }));
  const region = cmd.execute(new CreateRegionCommand({
    name: 'Forest Clearing',
    shape: { type: 'circle', center: [0, 0], radius: 80 },
  }));
  const tileSet = cmd.execute(new CreateTerrainTileSetCommand({ name: 'Meadow Open Terrain', palette: 'meadow' }));

  return { ws, cmd, matWood, matDirt, ground, crate, stone, pine, region, tileSet };
}

test('computeSmartAssignPlan handles EN+VI synonyms, compatibility matrix, and scoring tiers', () => {
  const { ws, crate, stone, region, tileSet, matWood, matDirt } = createRichTestWorld();

  const plan = computeSmartAssignPlan(ws);
  const byAsset = new Map(plan.items.map((i) => [i.assetId, i]));

  // Panorama -> Sky (auto >= 0.8)
  assert.equal(byAsset.get('tex_sky')?.kind, 'sky');
  assert.equal(byAsset.get('tex_sky')?.tier, 'auto');

  // Dirt_06_normal -> Dirt_06_Mat.normal (stem + channel match >= 0.9)
  assert.equal(byAsset.get('tex_dirt_nrm')?.kind, 'material-channel');
  assert.equal(byAsset.get('tex_dirt_nrm')?.materialId, matDirt.materialId);
  assert.equal(byAsset.get('tex_dirt_nrm')?.channel, 'normal');
  assert.equal(byAsset.get('tex_dirt_nrm')?.tier, 'auto');

  // VI 'tieng_suoi_chay' -> StreamBoulder_01 via 'water/suoi/stream' EN+VI synonym
  assert.equal(byAsset.get('aud_stream')?.kind, 'audio');
  assert.equal(byAsset.get('aud_stream')?.objectId, stone.objectId);
  assert.equal(byAsset.get('aud_stream')?.tier, 'auto');

  // Music must NEVER target 3D object; goes to Region 'Forest Clearing' instead
  assert.equal(byAsset.get('aud_music')?.kind, 'region-audio');
  assert.equal(byAsset.get('aud_music')?.regionId, region.regionId);

  // Oak_Wood_Mat -> WoodCrate_01 slot 0 (WoodSlot)
  const woodAssetId = ws.getMaterial(matWood.materialId).assetId;
  assert.equal(byAsset.get(woodAssetId)?.kind, 'object-slot');
  assert.equal(byAsset.get(woodAssetId)?.objectId, crate.objectId);
  assert.equal(byAsset.get(woodAssetId)?.slotIndex, 0);

  // Meadow_Grass_albedo -> Meadow Open Terrain layer
  assert.equal(byAsset.get('tex_grass')?.kind, 'terrain-layer');
  assert.equal(byAsset.get('tex_grass')?.terrainSetId, tileSet.terrainSetId);

  // Non-panorama texture is never assigned to Sky
  assert.ok(!plan.items.some((i) => i.kind === 'sky' && i.assetId !== 'tex_sky'));
});

test('SmartAssignAssetsCommand executes multi-target plan atomically in 1 Undo, preserves manual edits, and stays idempotent', () => {
  const { ws, cmd, ground, stone, region, tileSet, matDirt } = createRichTestWorld();

  // Manual assignment on ground before Smart Assign
  const matCustom = cmd.execute(new CreateMaterialCommand({ name: 'ManualGround', color: '#445566' }));
  cmd.execute(new SmartAssignAssetsCommand({
    assignments: [{ kind: 'ground-material', materialId: matCustom.materialId, objectId: ground.objectId }],
  }));

  const plan1 = computeSmartAssignPlan(ws);
  const skyItem = plan1.items.find((i) => i.kind === 'sky');
  const streamItem = plan1.items.find((i) => i.kind === 'audio' && i.assetId === 'aud_stream');
  const grassItem = plan1.items.find((i) => i.kind === 'terrain-layer' && i.assetId === 'tex_grass');
  const nrmItem = plan1.items.find((i) => i.kind === 'material-channel' && i.assetId === 'tex_dirt_nrm');
  const musicItem = plan1.items.find((i) => i.kind === 'region-audio' && i.assetId === 'aud_music');

  // Execute batch of 5 diverse items in ONE command
  cmd.execute(new SmartAssignAssetsCommand({
    assignments: [skyItem, streamItem, grassItem, nrmItem, musicItem],
    overwrite: false,
  }));

  assert.equal(ws.getEnvironment().sky.textureAssetId, 'tex_sky');
  assert.equal(ws.getObject(stone.objectId).audio.assetId, 'aud_stream');
  assert.equal(ws.getTerrainTileSet(tileSet.terrainSetId).layers.length, 1);
  assert.equal(ws.getMaterial(matDirt.materialId).maps.normal.textureAssetId, 'tex_dirt_nrm');
  assert.equal(ws.getRegions().find((r) => r.regionId === region.regionId).audio.assetId, 'aud_music');

  // Manual Ground_01 assignment MUST remain untouched when trying without overwrite
  assert.throws(() => cmd.execute(new SmartAssignAssetsCommand({
    assignments: [{ kind: 'ground-texture', assetId: 'tex_dirt_base', objectId: ground.objectId }],
    overwrite: false,
  })), /Overwrite/);
  assert.equal(ws.getObject(ground.objectId).generator.params.materialId, matCustom.materialId);

  // Idempotent: re-computing plan does NOT duplicate sky / stream / grass / nrm / music
  const planAfter = computeSmartAssignPlan(ws);
  assert.equal(planAfter.items.some((i) => i.assetId === 'tex_sky'), false);
  assert.equal(planAfter.items.some((i) => i.assetId === 'tex_dirt_nrm'), false);
  assert.equal(planAfter.items.some((i) => i.assetId === 'aud_music'), false);

  // 1 Undo reverts all 5 targets + any temporary Material created for grass layer
  cmd.undo();
  assert.equal(ws.getEnvironment(), null);
  assert.equal(ws.getObject(stone.objectId).audio, undefined);
  assert.equal((ws.getTerrainTileSet(tileSet.terrainSetId).layers || []).length, 0);
  assert.equal(ws.getMaterial(matDirt.materialId).maps.normal, undefined);
  assert.equal(ws.getRegions().find((r) => r.regionId === region.regionId).audio, undefined);

  // Redo restores identically
  cmd.redo();
  assert.equal(ws.getEnvironment().sky.textureAssetId, 'tex_sky');
  assert.equal(ws.getObject(stone.objectId).audio.assetId, 'aud_stream');
  assert.equal(ws.getTerrainTileSet(tileSet.terrainSetId).layers.length, 1);
});

test('near-tie competing targets are classified as ambiguous ("Cần chọn") and custom synonym serializer round-trips', () => {
  const ws = new WorldState();
  const cmd = new CommandManager(ws);
  cmd.execute(new ImportAssetsCommand({
    assets: [
      { assetId: 'aud_tie', name: 'stone_step', path: 'asset://aud', type: 'audio', importSettings: { class: 'SFX' } },
      { assetId: 'mdl_s', name: 'Stone', path: 'asset://s', type: 'model' },
    ],
  }));
  cmd.execute(new CreateObjectCommand({ assetId: 'mdl_s', name: 'StoneArch_A' }));
  cmd.execute(new CreateObjectCommand({ assetId: 'mdl_s', name: 'StoneArch_B' }));

  const plan = computeSmartAssignPlan(ws, { assetIds: ['aud_tie'] });
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].tier, 'ambiguous');
  assert.equal(plan.items[0].isTie, true);
  assert.equal(plan.items[0].checked, false);
  assert.equal(plan.items[0].alternatives.length, 2);

  // Editable EN/VI synonym table serialize + parse
  const text = serializeSynonymsToText([{ groupId: 'mystic', label: 'Mystic', words: ['rune', 'ma thuật'] }]);
  const parsed = parseSynonymsFromText(text);
  assert.equal(parsed[0].groupId, 'mystic');
  assert.deepEqual(parsed[0].words, ['rune', 'ma thuat']);
});
