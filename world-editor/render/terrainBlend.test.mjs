import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState } from '../state.js';
import {
  CommandManager,
  CreateMaterialCommand,
  CreateTerrainCommand,
  CreateTerrainTileSetCommand,
  UpdateTerrainLayersCommand,
} from '../commands.js';
import { validateWorld } from '../validation.js';
import {
  MAX_TERRAIN_BLEND_LAYERS,
  computeTerrainBlendLayersSignature,
  computeTerrainLayerWeights,
  computeTriplanarBlendWeights,
  normalizeTerrainBlendLayers,
  planTerrainBlendShader,
} from './terrainBlend.js';

function createWorldWithMaterials() {
  const ws = new WorldState();
  const cmd = new CommandManager(ws);
  ws.replaceWorldData({
    version: 5,
    schemaVersion: 2,
    worldSettings: {
      cellSize: 256,
      worldSize: [512, 512],
      worldOrigin: [0, 0],
      activeLayerId: 'layer_default',
    },
    layers: [{ layerId: 'layer_default', name: 'Default', visible: true, locked: false }],
    regions: [],
    assets: [
      { assetId: 'tex_grass', name: 'Grass_base', path: 'asset://sha256/' + '1'.repeat(64), type: 'texture', hash: '1'.repeat(64), usage: 'Albedo' },
      { assetId: 'tex_grass_n', name: 'Grass_norm', path: 'asset://sha256/' + '2'.repeat(64), type: 'texture', hash: '2'.repeat(64), usage: 'Normal' },
      { assetId: 'tex_rock', name: 'Cliff_base', path: 'asset://sha256/' + '3'.repeat(64), type: 'texture', hash: '3'.repeat(64), usage: 'Albedo' },
      { assetId: 'tex_rock_n', name: 'Cliff_norm', path: 'asset://sha256/' + '4'.repeat(64), type: 'texture', hash: '4'.repeat(64), usage: 'Normal' },
      { assetId: 'tex_sand', name: 'Sand_base', path: 'asset://sha256/' + '5'.repeat(64), type: 'texture', hash: '5'.repeat(64), usage: 'Albedo' },
      { assetId: 'tex_snow', name: 'Snow_base', path: 'asset://sha256/' + '6'.repeat(64), type: 'texture', hash: '6'.repeat(64), usage: 'Albedo' },
    ],
    objects: [],
    materials: [],
    lights: [],
    spawnPoints: [],
    triggers: [],
    prefabs: [],
    terrains: [],
    terrainTileSets: [],
    instanceGroups: [],
    cellIndex: { '0,0': { objects: [], groups: [], instanceGroups: [], version: 1 } },
  });
  const mGrass = cmd.execute(new CreateMaterialCommand({
    name: 'Grass',
    color: '#558844',
    maps: { albedo: { textureAssetId: 'tex_grass', texCoord: 0 }, normal: { textureAssetId: 'tex_grass_n', texCoord: 0 } },
  }));
  const mRock = cmd.execute(new CreateMaterialCommand({
    name: 'Rock',
    color: '#666666',
    maps: { albedo: { textureAssetId: 'tex_rock', texCoord: 0 }, normal: { textureAssetId: 'tex_rock_n', texCoord: 0 } },
  }));
  const mSand = cmd.execute(new CreateMaterialCommand({
    name: 'Sand',
    color: '#d8c28a',
    maps: { albedo: { textureAssetId: 'tex_sand', texCoord: 0 } },
  }));
  const mSnow = cmd.execute(new CreateMaterialCommand({
    name: 'Snow',
    color: '#eef6ff',
    maps: { albedo: { textureAssetId: 'tex_snow', texCoord: 0 } },
  }));
  return { ws, cmd, mats: [mGrass, mRock, mSand, mSnow] };
}

test('normalizeTerrainBlendLayers caps at 4 layers and clamps ranges', () => {
  const input = [
    { materialId: 'm1', tile: 10, heightMin: -10, heightMax: 30, slopeMin: 0, slopeMax: 25 },
    { materialId: 'm2', tile: 0.01, heightMin: 20, heightMax: 5, slopeMin: -5, slopeMax: 120 },
    { materialId: 'm3' },
    { materialId: 'm4' },
    { materialId: 'm5_overflow' },
  ];
  const out = normalizeTerrainBlendLayers(input);
  assert.equal(out.length, MAX_TERRAIN_BLEND_LAYERS);
  assert.equal(out[1].tile, 0.25);
  assert.equal(out[1].heightMax, 20);
  assert.equal(out[1].slopeMin, 0);
  assert.equal(out[1].slopeMax, 90);
  assert.equal(out[2].triplanar, true);
});

test('computeTerrainLayerWeights & computeTriplanarBlendWeights blend height, slope, and steep cliffs accurately', () => {
  const layers = [
    { materialId: 'sand', heightMin: -10, heightMax: 4, slopeMin: 0, slopeMax: 30, blendSharpness: 4 },
    { materialId: 'grass', heightMin: 4, heightMax: 40, slopeMin: 0, slopeMax: 35, blendSharpness: 4 },
    { materialId: 'cliff', heightMin: -100, heightMax: 200, slopeMin: 42, slopeMax: 90, blendSharpness: 6 },
    { materialId: 'snow', heightMin: 45, heightMax: 200, slopeMin: 0, slopeMax: 40, blendSharpness: 4 },
  ];

  // Low flat ground -> Sand dominates
  const wLow = computeTerrainLayerWeights({ height: 0, slopeDeg: 5, layers });
  assert.ok(wLow[0] > 0.85, `Expected sand to dominate low elevation, got ${wLow}`);

  // Mid elevation gentle slope -> Grass dominates
  const wMid = computeTerrainLayerWeights({ height: 20, slopeDeg: 10, layers });
  assert.ok(wMid[1] > 0.85, `Expected grass to dominate mid elevation, got ${wMid}`);

  // Steep cliff at mid elevation -> Cliff dominates
  const wSteep = computeTerrainLayerWeights({ height: 20, slopeDeg: 65, layers });
  assert.ok(wSteep[2] > 0.85, `Expected cliff to dominate steep slope, got ${wSteep}`);

  // High elevation gentle slope -> Snow dominates
  const wHigh = computeTerrainLayerWeights({ height: 70, slopeDeg: 12, layers });
  assert.ok(wHigh[3] > 0.85, `Expected snow to dominate high elevation, got ${wHigh}`);

  // Slope-driven triplanar: flat top uses pure XZ [0,1,0], steep wall activates X/Z
  assert.deepEqual(computeTriplanarBlendWeights([0, 0.95, 0.3]), [0, 1, 0]);
  const cliffTri = computeTriplanarBlendWeights([0.92, 0.2, 0.34]);
  assert.ok(cliffTri[0] > 0.7 && cliffTri[1] < 0.05, `Expected side X projection on cliff, got ${cliffTri}`);
});

test('planTerrainBlendShader checks renderer.capabilities.maxTextures and degrades cleanly', () => {
  const { ws, mats } = createWorldWithMaterials();
  const layers = mats.map((m, idx) => ({ materialId: m.materialId, tile: 8 + idx }));
  const defs = mats.map((m) => ws.getMaterial(m.materialId));

  // Normal GPU (maxTextures=16 => cap=14): 4 albedo + 2 normal = 6 samplers -> full-pbr-blend
  const full = planTerrainBlendShader({ layers, materialDefs: defs, maxTextures: 16 });
  assert.equal(full.mode, 'full-pbr-blend');
  assert.equal(full.samplerCount, 6);
  assert.equal(full.useNormal, true);

  // Tight GPU (maxTextures=6 => cap=4): 4 albedos fit, 2 normals dropped -> albedo-blend
  const tight = planTerrainBlendShader({ layers, materialDefs: defs, maxTextures: 6 });
  assert.equal(tight.mode, 'albedo-blend');
  assert.equal(tight.samplerCount, 4);
  assert.equal(tight.useAlbedo, true);
  assert.equal(tight.useNormal, false);
  assert.equal(tight.reason, 'sampler-budget-dropped-normals');

  // Very low GPU cap (maxTextures=4 => cap=2): 4 albedos exceed cap -> clean baseColor fallback
  const fallback = planTerrainBlendShader({ layers, materialDefs: defs, maxTextures: 4 });
  assert.equal(fallback.mode, 'baseColor');
  assert.equal(fallback.samplerCount, 0);
  assert.equal(fallback.reason, 'maxTextures-exceeded');
});

test('UpdateTerrainLayersCommand updates Terrain & TerrainTileSet with Undo/Redo and validates <= 4 layers', () => {
  const { ws, cmd, mats } = createWorldWithMaterials();

  const ter = cmd.execute(new CreateTerrainCommand({ name: 'TestTerrain', width: 64, depth: 64, resolution: 17 }));
  const ts = cmd.execute(new CreateTerrainTileSetCommand({ name: 'OpenTiles' }));

  const fourLayers = mats.map((m, idx) => ({
    name: `L${idx + 1}`,
    materialId: m.materialId,
    tile: 6 + idx * 2,
    heightMin: idx * 10 - 20,
    heightMax: idx * 10 + 40,
    slopeMin: idx === 1 ? 35 : 0,
    slopeMax: idx === 1 ? 90 : 40,
    triplanar: true,
  }));

  // Reject > 4 layers
  assert.throws(
    () => cmd.execute(new UpdateTerrainLayersCommand({ terrainId: ter.terrainId, layers: [...fourLayers, fourLayers[0]] })),
    /tối đa 4/
  );
  // Reject unknown materialId
  assert.throws(
    () => cmd.execute(new UpdateTerrainLayersCommand({ terrainSetId: ts.terrainSetId, layers: [{ materialId: 'missing_mat' }] })),
    /không tồn tại/
  );

  // Apply to legacy terrain + TerrainTileSet and verify signatures + Undo/Redo
  cmd.execute(new UpdateTerrainLayersCommand({ terrainId: ter.terrainId, layers: fourLayers }));
  cmd.execute(new UpdateTerrainLayersCommand({ terrainSetId: ts.terrainSetId, layers: fourLayers }));

  assert.equal(ws.getTerrain(ter.terrainId).layers.length, 4);
  assert.equal(ws.getTerrainTileSet(ts.terrainSetId).layers.length, 4);
  assert.equal(validateWorld(ws.serializeWorld()).valid, true);

  const sigBefore = computeTerrainBlendLayersSignature(ws.getTerrain(ter.terrainId).layers, ws);
  assert.ok(sigBefore.includes(mats[0].materialId));

  // Undo TileSet layers
  cmd.undo();
  assert.equal((ws.getTerrainTileSet(ts.terrainSetId).layers || []).length, 0);
  cmd.redo();
  assert.equal(ws.getTerrainTileSet(ts.terrainSetId).layers.length, 4);

  // Validation rejects world snapshot with 5 layers on TerrainTileSet
  const badSnap = ws.serializeWorld();
  badSnap.terrainTileSets[0].layers.push({ ...fourLayers[0] });
  const badCheck = validateWorld(badSnap);
  assert.equal(badCheck.valid, false);
  assert.ok(badCheck.errors.some((e) => e.includes('vượt quá tối đa 4')));
});
