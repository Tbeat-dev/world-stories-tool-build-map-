import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState } from '../state.js';
import { CommandManager, UpdateZoneCommand } from '../commands.js';
import { normalizeAssetCatalog, STARTER_PACK_ASSETS } from './catalog.js';
import { validateBuildPlan } from './buildPlan.js';
import { expandBuildPlan, computeGeneratedExtent } from './scatter.js';

function createSeededState() {
  const ws = new WorldState();
  for (const item of STARTER_PACK_ASSETS) {
    ws._insertAsset(normalizeAssetCatalog(item));
  }
  const cm = new CommandManager(ws);
  return { ws, cm };
}

test('ZF-1 & ZF-9: validateBuildPlan overwrites stale AI bounds with fresh Zone bounds and reports clamp/extent metadata', () => {
  const { ws, cm } = createSeededState();
  const zoneId = ws.getActiveZoneId();
  cm.execute(
    new UpdateZoneCommand({
      zoneId,
      patch: { bounds: { min: [-200, 0, -200], max: [200, 80, 200] } },
    })
  );

  // LLM echoes stale [-40..40] target.bounds, which must be overwritten by fresh Zone bounds [-200..200]
  const rawPlan = {
    seed: 101,
    target: {
      mode: 'add_to_zone',
      zoneId,
      bounds: { min: [-40, 0, -40], max: [40, 30, 40] },
    },
    ops: [
      {
        op: 'generate',
        generator: 'ground',
        params: { size: [400, 400], center: [0, 0], preset: 'grass' },
      },
      {
        op: 'place',
        assetId: 'asset_tree_001',
        position: [260, 0, 0], // outside [-200..200], triggers explicit clamp warning
      },
    ],
  };

  const validation = validateBuildPlan(rawPlan, {
    worldState: ws,
    targetMode: 'add_to_zone',
    targetZoneId: zoneId,
    smartGenerate: { enabled: true, groups: { terrain_ground: true } },
  });

  assert.equal(validation.valid, true);
  assert.deepEqual(validation.normalizedPlan.target.bounds, {
    min: [-200, 0, -200],
    max: [200, 80, 200],
  });
  assert.deepEqual(validation.zoneBoundsAtGenerate, {
    min: [-200, 0, -200],
    max: [200, 80, 200],
  });
  assert.ok(validation.clampsAndSkips.some((c) => c.field === 'bounds'));

  const expanded = expandBuildPlan(rawPlan, {
    worldState: ws,
    targetMode: 'add_to_zone',
    targetZoneId: zoneId,
    smartGenerate: { enabled: true, groups: { terrain_ground: true } },
  });
  assert.equal(expanded.ok, true);
  assert.deepEqual(expanded.target.bounds, {
    min: [-200, 0, -200],
    max: [200, 80, 200],
  });
  // Clamped tree placed at 200 (Zone max X), NOT 40!
  assert.equal(expanded.objects[0].position[0], 200);
  assert.ok(expanded.clampsAndSkips.some((c) => c.op === 'place' && c.field === 'position'));
  assert.ok(expanded.generatedExtent);
  assert.equal(expanded.generatedExtent.min[0], -200);
  assert.ok(expanded.generatedExtent.max[0] >= 200); // clamped to 200 + tree half-width (1.6) = 201.6
});

import { ApplyBuildPlanCommand } from '../commands.js';
import {
  buildMockPlan,
  buildPlanContextPreview,
  computeZoneContextMetrics,
} from './llmClient.js';

test('ZF-1: computeGeneratedExtent accurately encompasses procedural surfaces, paths, and objects', () => {
  const extent = computeGeneratedExtent({
    proceduralObjects: [
      { type: 'ground', generator: { type: 'ground', params: { center: [10, -20], size: [120, 80] } } },
    ],
    objects: [
      { position: [90, 0, 30], assetSize: [2, 4, 2], scale: [1, 1, 1] },
    ],
  });
  assert.deepEqual(extent.min, [-50, 0, -60]);
  assert.deepEqual(extent.max, [91, 4, 31]);
});

test('ZF-2 & ZF-11: whole_zone mode, live Zone context metrics, and buildPlanContextPreview match updated Zone bounds', () => {
  const { ws, cm } = createSeededState();
  const zoneId = ws.getActiveZoneId();
  cm.execute(
    new UpdateZoneCommand({
      zoneId,
      patch: { bounds: { min: [-150, 0, -250], max: [250, 100, 150] } }, // 400 x 400 m = 16 ha
    })
  );
  const zone = ws.getZone(zoneId);
  const metrics = computeZoneContextMetrics(zone);
  assert.equal(metrics.widthM, 400);
  assert.equal(metrics.depthM, 400);
  assert.equal(metrics.areaHa, 16);
  assert.equal(metrics.totalTiles, 4); // 2x2 tiles at 256m

  const ctx = buildPlanContextPreview({
    prompt: 'Rừng thông toàn Zone',
    mode: 'whole_zone',
    targetZone: zone,
    assetCatalog: ws.getAssetCatalog(),
    seed: 777,
    smartGenerate: { enabled: true, groups: { terrain_ground: true, environment: true } },
  });
  assert.ok(ctx.userText.includes('"widthM": 400'));
  assert.ok(ctx.userText.includes('"areaHa": 16'));
  assert.ok(ctx.systemPrompt.includes('relative: true'));

  // Mock plan scales ground 100% to [400, 400] and tree density by 16 ha
  const mockPlan = buildMockPlan({
    prompt: 'Rừng thông bạt ngàn',
    mode: 'whole_zone',
    targetZone: zone,
    assetCatalog: ws.getAssetCatalog(),
    seed: 777,
    smartGenerate: { enabled: true, groups: { terrain_ground: true, environment: true } },
  });
  const groundOp = mockPlan.ops.find((o) => o.op === 'generate' && o.generator === 'ground');
  assert.deepEqual(groundOp.params.size, [400, 400]);
  assert.deepEqual(groundOp.params.center, [50, -50]);
  const treeOp = mockPlan.ops.find((o) => o.op === 'scatter');
  assert.ok(treeOp.count > 500); // scaled to 16 ha!
});

test('ZF-3 & ZF-7: normalized u/v coords, area-based density*coverage, and whole_zone ground sizing', () => {
  const { ws, cm } = createSeededState();
  const zoneId = ws.getActiveZoneId();
  cm.execute(
    new UpdateZoneCommand({
      zoneId,
      patch: { bounds: { min: [-200, 0, -200], max: [200, 80, 200] } }, // 400 x 400 m = 16 ha
    })
  );

  // LLM emits normalized u,v coords + small guessed ground size [40, 40] + density (10 trees/ha * 0.5 coverage)
  const rawPlan = {
    seed: 303,
    target: { mode: 'whole_zone', zoneId },
    ops: [
      {
        op: 'generate',
        generator: 'ground',
        params: { size: [40, 40], center: [0, 0], preset: 'grass' }, // AI guessed wrong size, whole_zone overrides to 400x400
      },
      {
        op: 'place',
        assetId: 'asset_house_001',
        relative: true,
        position: [0.9, 0, 0.1], // -> [160, 0, -160]
      },
      {
        op: 'scatter',
        assetId: 'asset_tree_001',
        region: { type: 'rect', relative: true, center: [0.5, 0.5], size: [1, 1] }, // 16 ha
        density: 10,
        densityUnit: 'per_ha',
        coverage: 0.5, // expected count = 10 * 16 * 0.5 = 80
        minSpacing: 3,
      },
      {
        op: 'generate',
        generator: 'path',
        params: {
          relative: true,
          points: [
            [0.0, 0.0],
            [1.0, 1.0],
          ],
          width: 4,
          preset: 'dirt',
        },
      },
    ],
  };

  const expanded = expandBuildPlan(rawPlan, {
    worldState: ws,
    targetMode: 'whole_zone',
    targetZoneId: zoneId,
    smartGenerate: { enabled: true, groups: { terrain_ground: true, path: true } },
  });

  assert.equal(expanded.ok, true);
  const ground = expanded.proceduralObjects.find((p) => p.type === 'ground');
  assert.deepEqual(ground.generator.params.size, [400, 400]);
  assert.deepEqual(ground.generator.params.center, [0, 0]);

  const path = expanded.proceduralObjects.find((p) => p.type === 'path');
  assert.deepEqual(path.generator.params.points, [
    [-200, -200],
    [200, 200],
  ]);

  const house = expanded.objects.find((o) => o.assetId === 'asset_house_001');
  assert.equal(house.position[0], 160);
  assert.equal(house.position[2], -160);

  const trees = expanded.objects.filter((o) => o.assetId === 'asset_tree_001');
  assert.equal(trees.length, 80);

  // Trees span across all 4 quadrants of the 400x400 Zone
  assert.ok(trees.some((t) => t.position[0] < -100 && t.position[2] < -100));
  assert.ok(trees.some((t) => t.position[0] > 100 && t.position[2] > 100));

  // ApplyBuildPlanCommand saves generatedExtent on both Zone metadata & PromptHistory
  const summary = cm.execute(
    new ApplyBuildPlanCommand({
      expandedPlan: expanded,
      prompt: 'Test whole zone',
      mode: 'whole_zone',
      targetZoneId: zoneId,
    })
  );
  assert.ok(summary.generatedExtent);
  const updatedZone = ws.getZone(zoneId);
  assert.deepEqual(updatedZone.metadata.generatedExtent, summary.generatedExtent);
  assert.deepEqual(ws.getPromptHistory()[0].generatedExtent, summary.generatedExtent);
});

import { ApplyZoneTileFillCommand } from '../commands.js';
import { computeTerrainHeightGrid } from './generators/terrain.js';
import {
  ZoneFillQueue,
  buildAutoCompleteGapPlan,
  buildTileLocalPlan,
  computeUncoveredRectangles,
  computeZoneCoverageReport,
  detectZoneExpansionGap,
  partitionBoundsIntoTiles,
} from './zoneTiling.js';

test('ZF-4: 1000x1000m Zone tiles into 4x4 (256m), stitches terrain <= 1mm at borders, and Undoes in 1 step', async () => {
  const { ws, cm } = createSeededState();
  const zoneId = ws.getActiveZoneId();
  const bigBounds = { min: [-500, 0, -500], max: [500, 120, 500] }; // 1000 x 1000 m = 100 ha
  cm.execute(new UpdateZoneCommand({ zoneId, patch: { bounds: bigBounds } }));

  const masterPlan = {
    seed: 9001,
    target: { mode: 'whole_zone', zoneId, bounds: bigBounds },
    ops: [
      {
        op: 'generate',
        generator: 'terrain',
        params: {
          size: [1000, 1000],
          center: [0, 0],
          resolution: 65,
          maxHeight: 24,
          palette: 'meadow',
          coverZone: true,
        },
      },
      {
        op: 'scatter',
        assetId: 'asset_tree_001',
        region: { type: 'rect', center: [0, 0], size: [1000, 1000] },
        count: 640,
        minSpacing: 4,
        snapTo: 'ground',
      },
    ],
  };

  const cmd = new ApplyZoneTileFillCommand({
    prompt: '1km tiled terrain + forest',
    mode: 'whole_zone',
    targetZoneId: zoneId,
    seed: 9001,
    replaceExisting: true,
  });

  const queue = new ZoneFillQueue({
    masterPlan,
    zoneBounds: bigBounds,
    worldState: ws,
    assets: ws.getAssets(),
    tileSize: 256,
    zoneSeed: 9001,
    smartGenerate: { enabled: true, groups: { terrain_ground: true } },
  });
  assert.equal(queue.tiles.length, 16); // ceil(1000/256) = 4 -> 4x4 = 16 tiles

  const progressLabels = [];
  cmd.begin(ws);
  const runRes = await queue.run({
    onTileReady: (tileResult) => {
      assert.ok(tileResult.expanded.objects.length <= 2000);
      cmd.commitTile(ws, tileResult.expanded);
    },
    onProgress: (p) => progressLabels.push(p.label),
    yieldMs: 0,
  });
  assert.equal(runRes.cancelled, false);
  const summary = cmd.finalize(ws);
  cm.recordExecuted(cmd);

  assert.equal(summary.committedTiles, 16);
  assert.ok(progressLabels.includes('Ô 16/16'));

  // Verify adjacent terrain tiles match <= 1mm along shared border (tx=0 vs tx=1 at tz=0)
  const terrains = ws.getObjectsInZone(zoneId).filter((o) => o.type === 'terrain');
  assert.equal(terrains.length, 16);
  const tile00 = terrains.find((t) => t.name.includes('0_0'));
  const tile10 = terrains.find((t) => t.name.includes('1_0'));
  assert.ok(tile00 && tile10);
  const g00 = computeTerrainHeightGrid(tile00.generator);
  const g10 = computeTerrainHeightGrid(tile10.generator);
  assert.equal(g00.resolution, 65);
  assert.ok(g00.resolution <= 257);
  let maxSeamDeltaM = 0;
  for (let iz = 0; iz < g00.resolution; iz += 1) {
    const hRightEdge = g00.heights[iz * g00.resolution + (g00.resolution - 1)];
    const hLeftEdge = g10.heights[iz * g10.resolution + 0];
    maxSeamDeltaM = Math.max(maxSeamDeltaM, Math.abs(hRightEdge - hLeftEdge));
  }
  assert.ok(maxSeamDeltaM <= 0.001, `Seam diff ${maxSeamDeltaM}m exceeded 1mm`);

  // Verify 1 single Undo reverts all 16 tiles cleanly, and 1 Redo restores them
  const totalBeforeUndo = ws.getObjectsInZone(zoneId).length;
  assert.ok(totalBeforeUndo > 500);
  assert.equal(cm.undo(), true);
  assert.equal(ws.getObjectsInZone(zoneId).length, 0);
  assert.equal(cm.redo(), true);
  assert.equal(ws.getObjectsInZone(zoneId).length, totalBeforeUndo);
});

test('ZF-8: ZoneFillQueue supports pause/resume and cancel keeps completed tiles in 1 Undo step', async () => {
  const { ws, cm } = createSeededState();
  const zoneId = ws.getActiveZoneId();
  const bounds = { min: [-256, 0, -256], max: [256, 60, 256] }; // 2x2 = 4 tiles at 256m
  cm.execute(new UpdateZoneCommand({ zoneId, patch: { bounds } }));

  const masterPlan = {
    seed: 555,
    target: { mode: 'whole_zone', zoneId, bounds },
    ops: [
      { op: 'generate', generator: 'ground', params: { size: [512, 512], center: [0, 0], preset: 'grass', coverZone: true } },
      { op: 'scatter', assetId: 'asset_tree_001', region: { type: 'rect', center: [0, 0], size: [512, 512] }, count: 40, minSpacing: 3 },
    ],
  };

  const cmd = new ApplyZoneTileFillCommand({
    prompt: 'Cancel mid-queue test',
    mode: 'whole_zone',
    targetZoneId: zoneId,
    seed: 555,
    replaceExisting: true,
  });
  const queue = new ZoneFillQueue({
    masterPlan,
    zoneBounds: bounds,
    worldState: ws,
    assets: ws.getAssets(),
    tileSize: 256,
    zoneSeed: 555,
    smartGenerate: { enabled: true, groups: { terrain_ground: true } },
  });
  assert.equal(queue.tiles.length, 4);

  cmd.begin(ws);
  let committed = 0;
  const res = await queue.run({
    onTileReady: (tileResult) => {
      cmd.commitTile(ws, tileResult.expanded);
      committed += 1;
      if (committed === 2) {
        queue.pause();
        assert.equal(queue.status, 'paused');
        queue.resume();
        queue.cancel(); // Cancel right after tile 2 finishes
      }
    },
    yieldMs: 0,
  });

  assert.equal(res.cancelled, true);
  assert.equal(res.completedTiles.length, 2);
  const summary = cmd.finalize(ws, { cancelled: true });
  cm.recordExecuted(cmd);

  assert.equal(summary.committedTiles, 2);
  assert.ok(ws.getObjectsInZone(zoneId).length > 0);
  // 1 Undo removes the 2 completed tiles
  cm.undo();
  assert.equal(ws.getObjectsInZone(zoneId).length, 0);
});

test('ZF-5 & ZF-12: detectZoneExpansionGap partitions uncovered area and keeps existing objects untouched', () => {
  const { ws, cm } = createSeededState();
  const zoneId = ws.getActiveZoneId();
  const initialBounds = { min: [-50, 0, -50], max: [50, 50, 50] };
  cm.execute(new UpdateZoneCommand({ zoneId, patch: { bounds: initialBounds } }));

  const firstPlan = expandBuildPlan(
    {
      seed: 101,
      target: { mode: 'whole_zone', zoneId },
      ops: [
        { op: 'generate', generator: 'ground', params: { size: [100, 100], center: [0, 0], preset: 'grass' } },
        { op: 'place', assetId: 'asset_house_001', position: [0, 0, 0] },
      ],
    },
    { worldState: ws, targetMode: 'whole_zone', targetZoneId: zoneId, smartGenerate: { enabled: true, groups: { terrain_ground: true } } }
  );
  cm.execute(new ApplyBuildPlanCommand({ expandedPlan: firstPlan, prompt: 'Initial', mode: 'whole_zone', targetZoneId: zoneId }));
  const houseBefore = ws.getObjectsInZone(zoneId).find((o) => o.assetId === 'asset_house_001');
  assert.ok(houseBefore);

  // Expand Zone to [-150..150]
  const expandedBounds = { min: [-150, 0, -150], max: [150, 60, 150] };
  cm.execute(new UpdateZoneCommand({ zoneId, patch: { bounds: expandedBounds } }));
  const gap = detectZoneExpansionGap(ws.getZone(zoneId));
  assert.equal(gap.expanded, true);
  assert.ok(gap.uncoveredRects.length >= 1 && gap.uncoveredRects.length <= 4);

  // Apply content only inside uncoveredRects
  const fillCmd = new ApplyZoneTileFillCommand({
    prompt: 'Fill expansion',
    mode: 'add_to_zone',
    targetZoneId: zoneId,
    seed: 202,
    replaceExisting: false,
  });
  fillCmd.begin(ws);
  for (const rectBounds of gap.uncoveredRects) {
    const subExpanded = expandBuildPlan(
      {
        seed: 202,
        target: { mode: 'add_to_zone', zoneId, bounds: rectBounds },
        ops: [
          {
            op: 'generate',
            generator: 'ground',
            params: { size: rectBounds.size, center: rectBounds.center, preset: 'grass' },
          },
          {
            op: 'scatter',
            assetId: 'asset_tree_001',
            region: { type: 'rect', center: rectBounds.center, size: rectBounds.size },
            count: 5,
            minSpacing: 3,
          },
        ],
      },
      {
        worldState: ws,
        targetMode: 'add_to_zone',
        targetZoneId: zoneId,
        targetBounds: rectBounds,
        smartGenerate: { enabled: true, groups: { terrain_ground: true } },
      }
    );
    assert.equal(subExpanded.ok, true);
    fillCmd.commitTile(ws, subExpanded);
  }
  fillCmd.finalize(ws);
  cm.recordExecuted(fillCmd);

  // Original house ID & transform untouched!
  const houseAfter = ws.getObject(houseBefore.objectId);
  assert.deepEqual(houseAfter.transform.position, houseBefore.transform.position);
  // New trees spawned strictly in uncovered strips outside [-50..50]
  const trees = ws.getObjectsInZone(zoneId).filter((o) => o.assetId === 'asset_tree_001');
  assert.ok(trees.length >= 10);
});

test('ZF-6 & ZF-10: computeZoneCoverageReport catches center-clustered sparse plan and Auto-Complete reaches 100%', () => {
  const { ws, cm } = createSeededState();
  const zoneId = ws.getActiveZoneId();
  const bounds = { min: [-200, 0, -200], max: [200, 80, 200] }; // 400 x 400
  cm.execute(new UpdateZoneCommand({ zoneId, patch: { bounds } }));

  // Simulated poor/sparse LLM plan: 40x40 ground + objects clustered in center in add_to_zone mode
  const sparsePlan = {
    seed: 404,
    target: { mode: 'add_to_zone', zoneId, bounds },
    ops: [
      { op: 'generate', generator: 'ground', params: { size: [40, 40], center: [0, 0], preset: 'grass' } },
      { op: 'scatter', assetId: 'asset_tree_001', region: { type: 'rect', center: [0, 0], size: [40, 40] }, count: 24, minSpacing: 2 },
    ],
  };

  const expandedSparse = expandBuildPlan(sparsePlan, {
    worldState: ws,
    targetMode: 'add_to_zone',
    targetZoneId: zoneId,
    smartGenerate: { enabled: true, groups: { terrain_ground: true } },
  });
  const sparseReport = computeZoneCoverageReport(bounds, {
    proceduralObjects: expandedSparse.proceduralObjects,
    objects: expandedSparse.objects,
  });
  assert.ok(sparseReport.groundCoveragePct < 95);
  assert.equal(sparseReport.underCovered, true);
  assert.ok(sparseReport.sparseSectorCount >= 12);

  // Run Auto-Complete
  const completedPlan = buildAutoCompleteGapPlan(sparseReport, bounds, {
    basePlan: sparsePlan,
    assetCatalog: ws.getAssetCatalog(),
    seed: 404,
  });
  const expandedCompleted = expandBuildPlan(completedPlan, {
    worldState: ws,
    targetMode: 'whole_zone',
    targetZoneId: zoneId,
    smartGenerate: { enabled: true, groups: { terrain_ground: true } },
  });
  const afterReport = computeZoneCoverageReport(bounds, {
    proceduralObjects: expandedCompleted.proceduralObjects,
    objects: expandedCompleted.objects,
  });
  assert.equal(afterReport.groundCoveragePct, 100);
  assert.equal(afterReport.sparseSectorCount, 0);
  assert.equal(afterReport.underCovered, false);
});


