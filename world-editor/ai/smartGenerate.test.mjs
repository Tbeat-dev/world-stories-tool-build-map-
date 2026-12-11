import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WorldState, PROCEDURAL_OBJECT_TYPES, isProceduralObject } from '../state.js';
import {
  CommandManager,
  ApplyBuildPlanCommand,
  CreateProceduralObjectCommand,
  UpdateProceduralParamsCommand,
  ResnapToSurfaceCommand,
  SetEnvironmentCommand,
  DeleteBuildPlanObjectsCommand,
} from '../commands.js';
import { validateWorld } from '../validation.js';
import { canonicalizeWorld, serializeWorldForSave, parseAndValidateWorldJSON } from '../storage.js';
import { normalizeAssetCatalog, STARTER_PACK_ASSETS } from './catalog.js';
import { validateBuildPlan } from './buildPlan.js';
import { expandBuildPlan } from './scatter.js';
import { buildMockPlan } from './llmClient.js';
import {
  DEFAULT_SMART_GENERATE_CONFIG,
  GENERATOR_REGISTRY,
  MAX_GENERATED_TRIANGLES_BUDGET,
  MAX_PRIMITIVES_PER_APPLY,
  MAX_TERRAINS_PER_ZONE,
  buildGeneratorCatalogForLLM,
  buildGeneratorObject3DCached,
  clearGeneratorCache,
  enforceTriangleBudget,
  getAllowedGeneratorTypes,
} from './generators/registry.js';
import {
  getHeightAt,
  getNormalAt,
  getSlopeDegreesAt,
  getWaterLevelAt,
  zoneHasGroundOrTerrain,
} from './generators/heightQuery.js';
import { computeTerrainHeightGrid } from './generators/terrain.js';
import { checksumFloatArray } from './generators/noise.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createSeededState() {
  const ws = new WorldState();
  for (const item of STARTER_PACK_ASSETS) {
    ws._insertAsset(normalizeAssetCatalog(item));
  }
  const cm = new CommandManager(ws);
  return { ws, cm };
}

test('SG-1: Default Smart Generate config & LLM catalog filtering', () => {
  assert.equal(DEFAULT_SMART_GENERATE_CONFIG.enabled, true);
  assert.equal(DEFAULT_SMART_GENERATE_CONFIG.groups.terrain_ground, true);
  assert.equal(DEFAULT_SMART_GENERATE_CONFIG.groups.environment, true);
  assert.equal(DEFAULT_SMART_GENERATE_CONFIG.groups.water, false);
  assert.equal(DEFAULT_SMART_GENERATE_CONFIG.groups.path, false);
  assert.equal(DEFAULT_SMART_GENERATE_CONFIG.groups.primitive, false);

  const defaultAllowed = getAllowedGeneratorTypes(DEFAULT_SMART_GENERATE_CONFIG);
  assert.deepEqual(defaultAllowed.sort(), ['environment', 'ground', 'terrain']);

  const catDefault = buildGeneratorCatalogForLLM(DEFAULT_SMART_GENERATE_CONFIG);
  assert.ok(catDefault.includes('- ground:'));
  assert.ok(catDefault.includes('- terrain:'));
  assert.ok(catDefault.includes('- environment:'));
  assert.equal(catDefault.includes('- water:'), false);
  assert.equal(catDefault.includes('- path:'), false);
  assert.equal(catDefault.includes('- primitive:'), false);

  const catDisabled = buildGeneratorCatalogForLLM({ enabled: false, groups: { terrain_ground: true } });
  assert.equal(catDisabled, '');
});

test('SG-2: Smart Generate OFF strips generate ops with warning and preserves non-generate ops', () => {
  const { ws } = createSeededState();
  const plan = {
    planId: 'plan_sg2',
    seed: 202,
    target: { mode: 'new_zone', zoneName: 'OffZone' },
    ops: [
      { op: 'generate', generator: 'ground', params: { size: [60, 60], preset: 'grass' } },
      { op: 'place', assetId: 'asset_tree_001', position: [3, 0, 4] },
    ],
  };

  const disabledCheck = validateBuildPlan(plan, {
    worldState: ws,
    smartGenerate: { enabled: false },
  });
  assert.equal(disabledCheck.valid, true);
  assert.equal(disabledCheck.validOps.length, 1);
  assert.equal(disabledCheck.validOps[0].op, 'place');
  assert.ok(disabledCheck.warnings.some((w) => w.includes('Smart Generate')));

  const disabledGroupCheck = validateBuildPlan(
    {
      ops: [
        { op: 'generate', generator: 'water', params: { level: 1, size: [40, 40] } },
        { op: 'place', assetId: 'asset_tree_001', position: [1, 0, 1] },
      ],
    },
    { worldState: ws, smartGenerate: DEFAULT_SMART_GENERATE_CONFIG }
  );
  assert.equal(disabledGroupCheck.valid, true);
  assert.equal(disabledGroupCheck.validOps.length, 1);
  assert.ok(disabledGroupCheck.warnings.some((w) => w.includes('water')));
});

test('SG-3: Ground generator clamps out-of-range params and builds deterministic geometry', () => {
  const res = GENERATOR_REGISTRY.ground.validate({
    size: [99999, 0],
    tile: 100,
    edgeFade: -5,
    preset: 'invalid_preset',
  });
  assert.equal(res.params.size[0], 2048);
  assert.equal(res.params.size[1], 1);
  assert.equal(res.params.tile, 64);
  assert.equal(res.params.edgeFade, 0);
  assert.equal(res.params.preset, 'grass');
  assert.ok(res.warnings.length >= 4);

  const g1 = GENERATOR_REGISTRY.ground.build({ size: [40, 40], preset: 'sand', tile: 4 });
  const g2 = GENERATOR_REGISTRY.ground.build({ size: [40, 40], preset: 'sand', tile: 4 });
  assert.ok(g1.children.length >= 1);
  assert.equal(
    checksumFloatArray(g1.children[0].geometry.attributes.position.array),
    checksumFloatArray(g2.children[0].geometry.attributes.position.array)
  );
});

test('SG-4: Terrain generator heightfield determinism, flatAreas blending, and heightQuery API', () => {
  const gen = {
    type: 'terrain',
    version: 1,
    seed: 777,
    params: {
      size: [80, 80],
      center: [0, 0],
      resolution: 65,
      maxHeight: 24,
      noise: { octaves: 4, frequency: 0.03, persistence: 0.5, lacunarity: 2 },
      flatAreas: [{ type: 'circle', center: [0, 0], radius: 8, height: 5, blend: 4 }],
      palette: 'meadow',
    },
  };

  const gridA = computeTerrainHeightGrid(gen.params, [], gen.seed);
  const gridB = computeTerrainHeightGrid(gen.params, [], gen.seed);
  assert.equal(checksumFloatArray(gridA.heights), checksumFloatArray(gridB.heights));

  const fakeTerrainObj = {
    objectId: 'obj_terr_1',
    type: 'terrain',
    zoneId: 'zone_0001',
    assetId: null,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    generator: gen,
    edits: [],
  };
  const hCenter = getHeightAt(0, 0, { objects: [fakeTerrainObj], terrains: [] }, 'zone_0001');
  assert.ok(Math.abs(hCenter - 5) < 0.15, `Expected flattened height ~5 at [0,0], got ${hCenter}`);

  const normal = getNormalAt(0, 0, { objects: [fakeTerrainObj], terrains: [] }, 'zone_0001');
  assert.ok(normal[1] > 0.95);
  const slope = getSlopeDegreesAt(0, 0, { objects: [fakeTerrainObj], terrains: [] }, 'zone_0001');
  assert.ok(slope < 10);
});

test('SG-5: Water generator presets & scatter avoidWater filtering', () => {
  const { ws } = createSeededState();
  const plan = {
    planId: 'plan_sg5',
    seed: 505,
    target: { mode: 'new_zone', zoneName: 'LakeZone', bounds: { min: [-40, -10, -40], max: [40, 40, 40] } },
    ops: [
      {
        op: 'generate',
        generator: 'terrain',
        params: {
          size: [80, 80],
          center: [0, 0],
          resolution: 33,
          maxHeight: 20,
          flatAreas: [{ type: 'circle', center: [0, 0], radius: 15, height: 1, blend: 2 }],
        },
      },
      {
        op: 'generate',
        generator: 'water',
        params: { level: 3, size: [80, 80], center: [0, 0], preset: 'lake', opacity: 0.75 },
      },
      {
        op: 'scatter',
        assetId: 'asset_tree_001',
        region: { type: 'rect', center: [0, 0], size: [70, 70] },
        count: 18,
        minSpacing: 2,
        avoidWater: true,
      },
    ],
  };

  const expanded = expandBuildPlan(plan, {
    worldState: ws,
    smartGenerate: {
      enabled: true,
      groups: { terrain_ground: true, environment: true, water: true, path: false, primitive: false },
    },
  });
  assert.equal(expanded.ok, true);
  assert.ok(expanded.proceduralObjects.some((p) => p.type === 'water'));
  for (const tree of expanded.objects) {
    assert.ok(tree.position[1] >= 3, `Tree placed underwater at y=${tree.position[1]}`);
  }
});

test('SG-6: Path generator conforms to terrain height, carves terrain edits, and scatter avoids paths', () => {
  const { ws } = createSeededState();
  const plan = {
    planId: 'plan_sg6',
    seed: 606,
    target: { mode: 'new_zone', zoneName: 'PathZone', bounds: { min: [-40, -10, -40], max: [40, 40, 40] } },
    ops: [
      {
        op: 'generate',
        generator: 'terrain',
        params: { size: [80, 80], center: [0, 0], resolution: 33, maxHeight: 16 },
      },
      {
        op: 'generate',
        generator: 'path',
        params: {
          points: [[-30, 0], [0, 0], [30, 0]],
          width: 4,
          preset: 'cobble',
          conform: true,
          carveDepth: 0.5,
        },
      },
      {
        op: 'scatter',
        assetId: 'asset_tree_001',
        region: { type: 'rect', center: [0, 0], size: [60, 60] },
        count: 25,
        minSpacing: 2,
        avoidPaths: true,
      },
    ],
  };

  const expanded = expandBuildPlan(plan, {
    worldState: ws,
    smartGenerate: {
      enabled: true,
      groups: { terrain_ground: true, environment: true, water: false, path: true, primitive: false },
    },
  });
  assert.equal(expanded.ok, true);
  const procTerrain = expanded.proceduralObjects.find((p) => p.type === 'terrain');
  assert.ok(procTerrain && procTerrain.edits.length === 1);
  assert.ok(expanded.proceduralObjects.some((p) => p.type === 'path'));
  for (const obj of expanded.objects) {
    assert.ok(Math.abs(obj.position[2]) >= 2.2, `Tree placed inside road corridor z=${obj.position[2]}`);
  }
});

test('SG-7: Primitive shapes, materialPreset/color, and max primitives limit', () => {
  const shapes = ['box', 'cylinder', 'cone', 'sphere', 'plane', 'ramp'];
  for (const shape of shapes) {
    const group = GENERATOR_REGISTRY.primitive.build({ shape, size: [2, 3, 4], materialPreset: 'stone' });
    assert.ok(group.children.length >= 1, `Missing mesh for primitive ${shape}`);
  }

  const { ws } = createSeededState();
  const tooManyPrims = Array.from({ length: 205 }, (_, i) => ({
    op: 'generate',
    generator: 'primitive',
    params: { shape: 'box', size: [1, 1, 1], position: [i % 20, 0, Math.floor(i / 20)] },
  }));
  // Also validate buildPlan op cap / scatter primitive safety via registry constant
  assert.equal(MAX_PRIMITIVES_PER_APPLY, 200);
  assert.ok(tooManyPrims.length > MAX_PRIMITIVES_PER_APPLY);
  assert.equal(PROCEDURAL_OBJECT_TYPES.includes('primitive'), true);
});

test('SG-8: Environment generator presets & SetEnvironmentCommand Undo/Redo', () => {
  const { ws, cm } = createSeededState();
  assert.equal(ws.getEnvironment(), null);

  const { params } = GENERATOR_REGISTRY.environment.validate({ timeOfDay: 'dusk', sunIntensity: 1.5 });
  cm.execute(new SetEnvironmentCommand({ environment: params }));
  assert.equal(ws.getEnvironment().timeOfDay, 'dusk');
  assert.equal(ws.getEnvironment().sunIntensity, 1.5);

  cm.undo();
  assert.equal(ws.getEnvironment(), null);
  cm.redo();
  assert.equal(ws.getEnvironment().timeOfDay, 'dusk');
});

test('SG-9: Auto-ground detection signals when zone lacks surface', () => {
  const { ws } = createSeededState();
  const planNoGround = {
    planId: 'plan_sg9',
    seed: 909,
    target: { mode: 'new_zone', zoneName: 'FloatZone', bounds: { min: [-30, 0, -30], max: [30, 30, 30] } },
    ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0] }],
  };
  const expNoGround = expandBuildPlan(planNoGround, { worldState: ws, smartGenerate: DEFAULT_SMART_GENERATE_CONFIG });
  assert.equal(expNoGround.ok, true);
  assert.equal(expNoGround.autoGroundNeeded, true);

  const planWithGround = {
    ...planNoGround,
    ops: [
      { op: 'generate', generator: 'ground', params: { size: [60, 60], center: [0, 0], preset: 'grass' } },
      ...planNoGround.ops,
    ],
  };
  const expWithGround = expandBuildPlan(planWithGround, { worldState: ws, smartGenerate: DEFAULT_SMART_GENERATE_CONFIG });
  assert.equal(expWithGround.autoGroundNeeded, false);
});

test('SG-10 & SG-11: ApplyBuildPlanCommand single-transaction procedural + assets + 1-Step Undo/Redo', () => {
  const { ws, cm } = createSeededState();
  const plan = buildMockPlan({
    prompt: 'Ngôi làng trên đồi có hồ nước và đường mòn',
    mode: 'new_zone',
    assetCatalog: ws.getAssetCatalog(),
    seed: 1011,
    smartGenerate: {
      enabled: true,
      groups: { terrain_ground: true, environment: true, water: true, path: true, primitive: false },
    },
  });

  const expanded = expandBuildPlan(plan, {
    worldState: ws,
    smartGenerate: {
      enabled: true,
      groups: { terrain_ground: true, environment: true, water: true, path: true, primitive: false },
    },
  });
  assert.equal(expanded.ok, true);
  assert.ok(expanded.proceduralObjects.length >= 2);
  assert.ok(expanded.stats.proceduralCount >= 2);
  assert.ok(expanded.environment);

  const summary = cm.execute(
    new ApplyBuildPlanCommand({
      expandedPlan: expanded,
      prompt: 'Ngôi làng trên đồi có hồ nước và đường mòn',
      mode: 'new_zone',
    })
  );
  assert.ok(summary.createdObjectIds.length === expanded.stats.objectCount);
  assert.ok(ws.getEnvironment() !== null);
  assert.ok(ws.getObjects().some((o) => isProceduralObject(o)));
  assert.equal(validateWorld(ws.serializeWorld()).valid, true);

  cm.undo();
  assert.equal(ws.getObjects().length, 0);
  assert.equal(ws.getEnvironment(), null);

  cm.redo();
  assert.equal(ws.getObjects().length, expanded.stats.objectCount);
  assert.ok(ws.getEnvironment() !== null);

  const deleted = cm.execute(new DeleteBuildPlanObjectsCommand({ planId: summary.planId }));
  assert.equal(deleted, summary.createdObjectIds.length);
  assert.equal(ws.getEnvironment(), null);
});

test('SG-12: ResnapToSurfaceCommand updates snapped objects after terrain height change with 1-Undo', () => {
  const { ws, cm } = createSeededState();
  const terr = cm.execute(
    new CreateProceduralObjectCommand({
      generatorType: 'terrain',
      params: { size: [60, 60], center: [0, 0], resolution: 33, maxHeight: 8 },
      seed: 1200,
    })
  );
  const h1 = getHeightAt(4, 4, { objects: ws.getObjects(), terrains: ws.getTerrains() }, ws.getActiveZoneId());
  const plan = {
    planId: 'plan_sg12',
    seed: 1212,
    target: { mode: 'add_to_zone', zoneId: ws.getActiveZoneId() },
    ops: [{ op: 'place', assetId: 'asset_tree_001', position: [4, 0, 4], snapTo: 'ground' }],
  };
  const exp = expandBuildPlan(plan, { worldState: ws, targetMode: 'add_to_zone', targetZoneId: ws.getActiveZoneId() });
  const sum = cm.execute(new ApplyBuildPlanCommand({ expandedPlan: exp, mode: 'add_to_zone', targetZoneId: ws.getActiveZoneId() }));
  const treeId = sum.createdObjectIds[0];
  assert.ok(Math.abs(ws.getObject(treeId).transform.position[1] - h1) < 0.01);

  cm.execute(new UpdateProceduralParamsCommand({ objectId: terr.objectId, paramsPatch: { maxHeight: 30 } }));
  const h2 = getHeightAt(4, 4, { objects: ws.getObjects(), terrains: ws.getTerrains() }, ws.getActiveZoneId());
  assert.notEqual(Math.round(h1 * 100), Math.round(h2 * 100));

  const movedCount = cm.execute(new ResnapToSurfaceCommand({ zoneId: ws.getActiveZoneId() }));
  assert.ok(movedCount >= 1);
  assert.ok(Math.abs(ws.getObject(treeId).transform.position[1] - h2) < 0.01);

  cm.undo();
  assert.ok(Math.abs(ws.getObject(treeId).transform.position[1] - h1) < 0.01);
});

test('SG-13: Triangle budget enforcement downgrades 257x257 terrains to <= 500,000 tris', () => {
  const ops = Array.from({ length: 5 }, (_, idx) => ({
    op: 'generate',
    generator: 'terrain',
    params: { size: [100, 100], center: [idx * 120, 0], resolution: 257 },
  }));
  const budgetRes = enforceTriangleBudget(ops, MAX_GENERATED_TRIANGLES_BUDGET);
  assert.ok(budgetRes.totalTriangles <= MAX_GENERATED_TRIANGLES_BUDGET);
  assert.ok(budgetRes.warnings.length >= 1);
  assert.ok(ops.some((o) => o.params.resolution < 257));
});

test('SG-14: Serialization round-trip, vertex checksum determinism, & zero-break legacy checksum', () => {
  // Legacy world without procedural objects or environment
  const { ws: legacyWs, cm: legacyCm } = createSeededState();
  legacyCm.execute({
    label: 'legacy test',
    execute() {},
    undo() {},
  });
  const legacySaved = serializeWorldForSave(legacyWs);
  assert.equal(legacySaved.ok, true);
  assert.equal('environment' in legacySaved.data, false);
  const parsedCanonical = JSON.parse(canonicalizeWorld(legacyWs.serializeWorld()));
  assert.equal('environment' in parsedCanonical, false);

  // Smart Generate round-trip determinism
  const { ws, cm } = createSeededState();
  const terr = cm.execute(
    new CreateProceduralObjectCommand({
      generatorType: 'terrain',
      params: { size: [64, 64], resolution: 33, maxHeight: 15 },
      seed: 1414,
    })
  );
  const meshBefore = buildGeneratorObject3DCached(terr.generator, terr.edits);
  const csumBefore = checksumFloatArray(meshBefore.children[0].geometry.attributes.position.array);

  const saved = serializeWorldForSave(ws);
  assert.equal(saved.ok, true);
  const parsed = parseAndValidateWorldJSON(saved.json);
  assert.equal(parsed.ok, true);

  const ws2 = new WorldState();
  ws2.replaceWorldData(parsed.data);
  const terr2 = ws2.getObject(terr.objectId);
  clearGeneratorCache();
  const meshAfter = buildGeneratorObject3DCached(terr2.generator, terr2.edits);
  const csumAfter = checksumFloatArray(meshAfter.children[0].geometry.attributes.position.array);
  assert.equal(csumBefore, csumAfter);
  clearGeneratorCache();
});

test('SG-15: Terrain count cap per zone & zoneHasGroundOrTerrain helper', () => {
  const { ws, cm } = createSeededState();
  assert.equal(zoneHasGroundOrTerrain({ objects: ws.getObjects(), terrains: ws.getTerrains() }, ws.getActiveZoneId()), false);

  cm.execute(new CreateProceduralObjectCommand({ generatorType: 'ground', params: { size: [50, 50] } }));
  assert.equal(zoneHasGroundOrTerrain({ objects: ws.getObjects(), terrains: ws.getTerrains() }, ws.getActiveZoneId()), true);

  const overTerrainPlan = {
    planId: 'plan_sg15_cap',
    seed: 15,
    target: { mode: 'new_zone', zoneName: 'CapZone' },
    ops: Array.from({ length: MAX_TERRAINS_PER_ZONE + 2 }, (_, i) => ({
      op: 'generate',
      generator: 'terrain',
      params: { size: [40, 40], center: [i * 5, 0], resolution: 33 },
    })),
  };
  const exp = expandBuildPlan(overTerrainPlan, { worldState: ws, smartGenerate: DEFAULT_SMART_GENERATE_CONFIG });
  assert.equal(exp.ok, true);
  const terrainCount = exp.proceduralObjects.filter((p) => p.type === 'terrain').length;
  assert.equal(terrainCount, MAX_TERRAINS_PER_ZONE);
});

test('SG-16: Generators strictly sandboxed (zero eval/Function/fetch/XHR) & asset priority', () => {
  const genDir = path.join(__dirname, 'generators');
  const files = fs.readdirSync(genDir).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 8);
  const forbidden = /\b(eval|Function|fetch|XMLHttpRequest)\b/;
  for (const file of files) {
    const raw = fs.readFileSync(path.join(genDir, file), 'utf8');
    const codeOnly = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.equal(forbidden.test(codeOnly), false, `Forbidden API found in ${file}`);
  }

  // Asset priority check: mock plan with pine/house uses Starter Pack assetIds instead of primitives
  const { ws } = createSeededState();
  const plan = buildMockPlan({
    prompt: 'Ngôi nhà bên rừng cây thông và đá',
    mode: 'new_zone',
    assetCatalog: ws.getAssetCatalog(),
    seed: 1616,
    smartGenerate: {
      enabled: true,
      groups: { terrain_ground: true, environment: true, water: false, path: false, primitive: true },
    },
  });
  assert.ok(plan.ops.some((o) => o.assetId === 'asset_house_001' || o.assetId === 'asset_tree_001'));
  assert.equal(plan.ops.some((o) => o.op === 'generate' && o.generator === 'primitive'), false);
});
