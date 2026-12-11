import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState } from '../state.js';
import {
  AssignObjectMaterialSlotsCommand,
  CommandManager,
  CreateMaterialCommand,
  CreateMaterialFromTextureCommand,
  CreateObjectCommand,
  DeleteMaterialCommand,
  UpdateAssetMaterialSlotsCommand,
  UpdateMaterialCommand,
  UpdateProceduralParamsCommand,
} from '../commands.js';
import { validateWorld } from '../validation.js';
import { build as buildGround } from '../ai/generators/ground.js';
import {
  computeMaterialDefinitionSignature,
  normalizePbrMaterialParams,
  resolveMaterialRecord,
  resolveObjectSlotSignature,
} from './pbrMaterial.js';

function createBaseWorldWithTextures() {
  const ws = new WorldState();
  const cmd = new CommandManager(ws);
  ws.replaceWorldData({
    version: '2.0',
    activeZoneId: 'zone_0001',
    zones: [{ zoneId: 'zone_0001', name: 'Zone_001', bounds: { min: [-200, -10, -200], max: [200, 120, 200] }, terrainId: null }],
    assets: [
      {
        assetId: 'asset_model_box',
        name: 'ModularCrate',
        path: 'asset://sha256/' + 'a'.repeat(64),
        type: 'model',
        hash: 'a'.repeat(64),
        tags: ['prop'],
        size: [2, 2, 2],
        materialSlots: [
          { slotIndex: 0, name: 'WoodSlot' },
          { slotIndex: 1, name: 'MetalTrim' },
        ],
      },
      {
        assetId: 'asset_tex_albedo',
        name: 'Dirt_06_base',
        path: 'asset://sha256/' + 'b'.repeat(64),
        type: 'texture',
        hash: 'b'.repeat(64),
        mimeType: 'image/png',
        usage: 'Albedo',
        tags: ['texture', 'albedo'],
        size: [1, 1, 1],
      },
      {
        assetId: 'asset_tex_normal',
        name: 'Dirt_06_normal',
        path: 'asset://sha256/' + 'c'.repeat(64),
        type: 'texture',
        hash: 'c'.repeat(64),
        mimeType: 'image/png',
        usage: 'Normal',
        tags: ['texture', 'normal'],
        size: [1, 1, 1],
      },
    ],
    objects: [
      {
        objectId: 'obj_ground_01',
        name: 'Ground_01',
        type: 'ground',
        assetId: null,
        zoneId: 'zone_0001',
        parentId: null,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        generator: {
          type: 'ground',
          version: 1,
          seed: 12345,
          params: { size: [100, 100], center: [0, 0], preset: 'dirt', materialId: null, tile: 4, uvRotation: 0, edgeFade: 0 },
        },
        visible: true,
        metadata: {},
      },
    ],
    materials: [],
    lights: [],
    spawnPoints: [],
    triggers: [],
    prefabs: [],
    terrains: [],
  });
  return { ws, cmd };
}

test('PBR schema normalization and signature differentiate channel & UV changes', () => {
  const base = normalizePbrMaterialParams({
    materialId: 'mat_01',
    name: 'Dirt PBR',
    color: '#ABCDEF',
    roughness: 1.5,
    metalness: -0.2,
    alphaMode: 'MASK',
    uvTile: [2, 2],
    maps: { albedo: { textureAssetId: 'asset_tex_albedo', texCoord: 0 } },
  });
  assert.equal(base.color, '#abcdef');
  assert.equal(base.roughness, 1);
  assert.equal(base.metalness, 0);
  assert.equal(base.alphaMode, 'MASK');
  assert.deepEqual(base.uvTile, [2, 2]);
  assert.equal(base.maps.albedo?.textureAssetId, 'asset_tex_albedo');

  const rotated = normalizePbrMaterialParams({ ...base, uvRotation: 45 });
  assert.notEqual(
    computeMaterialDefinitionSignature(base),
    computeMaterialDefinitionSignature(rotated)
  );
});

test('CreateMaterialCommand and UpdateMaterialCommand bridge _materials & Material Asset with clean Undo', () => {
  const { ws, cmd } = createBaseWorldWithTextures();

  const created = cmd.execute(new CreateMaterialCommand({
    name: 'CobblePBR',
    color: '#d8d0c8',
    roughness: 0.72,
    metalness: 0.05,
    uvTile: [3, 3],
    maps: {
      albedo: { textureAssetId: 'asset_tex_albedo', texCoord: 0 },
      normal: { textureAssetId: 'asset_tex_normal', texCoord: 0 },
    },
  }));
  const matAsset = ws.getAssets().find((a) => a.type === 'material' && a.materialId === created.materialId);
  assert.ok(matAsset, 'linked type:material asset should be created');
  assert.equal(matAsset.materialParams.maps.normal.textureAssetId, 'asset_tex_normal');
  assert.deepEqual(resolveMaterialRecord(ws, matAsset.assetId).uvTile, [3, 3]);

  assert.throws(() => cmd.execute(new UpdateMaterialCommand({
    materialId: created.materialId,
    patch: { maps: { albedo: { textureAssetId: 'nonexistent_tex' } } },
  })));

  cmd.execute(new UpdateMaterialCommand({
    materialId: created.materialId,
    patch: { emissiveColor: '#ffaa00', emissiveIntensity: 1.8, uvRotation: 30 },
  }));
  assert.equal(ws.getMaterial(created.materialId).emissiveIntensity, 1.8);
  assert.equal(ws.getAsset(matAsset.assetId).materialParams.uvRotation, 30);

  cmd.undo();
  assert.equal(ws.getMaterial(created.materialId).emissiveIntensity, 0);
  assert.equal(ws.getAsset(matAsset.assetId).materialParams.uvRotation, 0);

  cmd.undo();
  assert.equal(ws.getMaterials().length, 0);
  assert.equal(ws.getAssets().filter((a) => a.type === 'material').length, 0);
});

test('CreateMaterialFromTextureCommand applies Dirt_06_base directly onto Ground_01 in 1 undoable step', () => {
  const { ws, cmd } = createBaseWorldWithTextures();
  const created = cmd.execute(new CreateMaterialFromTextureCommand({
    textureAssetId: 'asset_tex_albedo',
    groundObjectId: 'obj_ground_01',
  }));
  const ground = ws.getObject('obj_ground_01');
  assert.equal(ground.generator.params.materialId, created.materialId);
  assert.equal(created.maps.albedo.textureAssetId, 'asset_tex_albedo');
  assert.equal(ws.getMaterialUsageCount(created.materialId), 1);

  cmd.undo();
  assert.equal(ws.getObject('obj_ground_01').generator.params.materialId, null);
  assert.equal(ws.getMaterial(created.materialId), null);
});

test('Model materialSlots support Instance scope vs Asset scope & signature batching separation', () => {
  const { ws, cmd } = createBaseWorldWithTextures();
  const matA = cmd.execute(new CreateMaterialCommand({ name: 'Oak', color: '#8b5a2b' }));
  const matB = cmd.execute(new CreateMaterialCommand({ name: 'Brass', color: '#d4af37', metalness: 0.9 }));

  const obj1 = cmd.execute(new CreateObjectCommand({ assetId: 'asset_model_box', name: 'Crate_1' }));
  const obj2 = cmd.execute(new CreateObjectCommand({ assetId: 'asset_model_box', name: 'Crate_2' }));

  // Asset-level slot 0 applies to both Crate_1 and Crate_2
  cmd.execute(new UpdateAssetMaterialSlotsCommand({
    assetId: 'asset_model_box',
    slotIndex: 0,
    materialId: matA.materialId,
  }));
  const asset = ws.getAsset('asset_model_box');
  const sig1Before = resolveObjectSlotSignature(ws.getObject(obj1.objectId), asset, ws);
  const sig2Before = resolveObjectSlotSignature(ws.getObject(obj2.objectId), asset, ws);
  assert.equal(sig1Before, sig2Before);
  assert.ok(sig1Before.startsWith('SLOTS:'));

  // Instance-level slot 1 on Crate_1 diverges Crate_1 signature from Crate_2
  cmd.execute(new AssignObjectMaterialSlotsCommand({
    objectId: obj1.objectId,
    slotIndex: 1,
    materialId: matB.materialId,
  }));
  const sig1After = resolveObjectSlotSignature(ws.getObject(obj1.objectId), asset, ws);
  const sig2After = resolveObjectSlotSignature(ws.getObject(obj2.objectId), asset, ws);
  assert.notEqual(sig1After, sig2After);
});

test('DeleteMaterialCommand enforces Used-by guard and supports Replace across ground/slots/objects + Undo', () => {
  const { ws, cmd } = createBaseWorldWithTextures();
  const mat1 = cmd.execute(new CreateMaterialCommand({ name: 'Primary', color: '#445566' }));
  const mat2 = cmd.execute(new CreateMaterialCommand({ name: 'Fallback', color: '#778899' }));

  cmd.execute(new UpdateProceduralParamsCommand({
    objectId: 'obj_ground_01',
    paramsPatch: { materialId: mat1.materialId },
  }));
  const crate = cmd.execute(new CreateObjectCommand({ assetId: 'asset_model_box', name: 'Crate_X' }));
  cmd.execute(new AssignObjectMaterialSlotsCommand({
    objectId: crate.objectId,
    slotIndex: 0,
    materialId: mat1.materialId,
  }));

  assert.equal(ws.getMaterialUsageCount(mat1.materialId), 2);
  assert.throws(() => cmd.execute(new DeleteMaterialCommand({ materialId: mat1.materialId, mode: 'block' })), /2 tham chiếu/);

  cmd.execute(new DeleteMaterialCommand({
    materialId: mat1.materialId,
    mode: 'replace',
    replacementMaterialId: mat2.materialId,
  }));
  assert.equal(ws.getMaterial(mat1.materialId), null);
  assert.equal(ws.getObject('obj_ground_01').generator.params.materialId, mat2.materialId);
  assert.equal(ws.getObject(crate.objectId).materialSlots['0'], mat2.materialId);

  cmd.undo();
  assert.ok(ws.getMaterial(mat1.materialId));
  assert.equal(ws.getObject('obj_ground_01').generator.params.materialId, mat1.materialId);
  assert.equal(ws.getObject(crate.objectId).materialSlots['0'], mat1.materialId);
});

test('ground.js builds rotated world-space UVs + uv1 and disables vertexColors override when materialId is assigned', () => {
  const grpDefault = buildGround({ size: [40, 40], center: [0, 0], preset: 'dirt', tile: 4, uvRotation: 0, materialId: null });
  const meshDefault = grpDefault.children[0];
  assert.equal(meshDefault.material.vertexColors, true);
  assert.ok(meshDefault.geometry.getAttribute('uv1'));

  const grpPbr = buildGround({ size: [40, 40], center: [0, 0], preset: 'dirt', tile: 8, uvRotation: 90, materialId: 'mat_0001' });
  const meshPbr = grpPbr.children[0];
  assert.equal(meshPbr.material.vertexColors, false);
  const uv = meshPbr.geometry.getAttribute('uv');
  // Vertex 0 is (-20, 0, -20). With tile=8 => rawU=-2.5, rawV=-2.5. Rot 90 deg => (+2.5, -2.5)
  assert.ok(Math.abs(uv.getX(0) - 2.5) < 1e-4);
  assert.ok(Math.abs(uv.getY(0) - (-2.5)) < 1e-4);
});

test('validateWorld catches missing texture/material slot/ground references', () => {
  const { ws, cmd } = createBaseWorldWithTextures();
  const mat = cmd.execute(new CreateMaterialCommand({ name: 'BadRefMat', color: '#ffffff' }));
  const snap = ws.serializeWorld();
  snap.materials[0].maps = { albedo: { textureAssetId: 'missing_tex', texCoord: 0 } };
  snap.objects[0].generator.params.materialId = 'missing_mat';
  const check = validateWorld(snap);
  assert.equal(check.valid, false);
  assert.ok(check.errors.some((e) => e.includes('missing_tex')));
  assert.ok(check.errors.some((e) => e.includes('missing_mat')));

  const snap2 = ws.serializeWorld();
  snap2.objects.push({
    objectId: 'obj_slot_bad',
    name: 'BadSlotCrate',
    type: 'object',
    assetId: 'asset_model_box',
    zoneId: 'zone_0001',
    parentId: null,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    materialSlots: { 0: 'missing_slot_mat' },
    visible: true,
    metadata: {},
  });
  const check2 = validateWorld(snap2);
  assert.equal(check2.valid, false);
  assert.ok(check2.errors.some((e) => e.includes('missing_slot_mat')));
});
