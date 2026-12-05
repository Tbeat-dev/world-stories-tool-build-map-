import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ApplyWorldBlueprintCellBatchCommand,
  ApplyWorldBlueprintCommand,
  CommandManager,
} from './commands.js';
import { expandBuildPlan } from './ai/scatter.js';
import { AIWorldBuilderClient, WORLD_BLUEPRINT_SYSTEM_PROMPT } from './ai/llmClient.js';
import {
  buildWorldBlueprintCellJobs,
  clipPolylineToBounds,
  createMockWorldBlueprint,
  hashWorldSeed,
  validateWorldBlueprint,
} from './ai/worldBlueprint.js';
import { mergeExpandedCellPlans, WorldBlueprintCellQueue } from './ai/worldBlueprintQueue.js';
import { migrateZoneWorldToV2 } from './migration.js';
import { WorldState } from './state.js';
import { validateWorld } from './validation.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/zone-world-v1.json', import.meta.url), 'utf8'));

function createOpenWorld() {
  const migrated = migrateZoneWorldToV2(fixture);
  assert.equal(migrated.ok, true);
  const state = new WorldState();
  state.replaceWorldData(migrated.data);
  return state;
}

function cellPlan(state, cellX, seed) {
  const bounds = { min: [cellX * 256, 0, 0], max: [(cellX + 1) * 256, 128, 256] };
  const area = { type: 'blueprint_cell', shape: { type: 'rectangle', min: [bounds.min[0], 0], max: [bounds.max[0], 256] } };
  const expandedPlan = expandBuildPlan({
    seed,
    target: { mode: 'add_to_area' },
    ops: [{ op: 'place', assetId: 'asset_tree', name: `Cell_${cellX}`, position: [cellX * 256 + 32, 0, 32], snapTo: 'none' }],
  }, { worldState: state, targetMode: 'add_to_area', targetArea: area, targetBounds: bounds });
  assert.equal(expandedPlan.ok, true, expandedPlan.errors?.join('; '));
  return expandedPlan;
}

test('mock WorldBlueprint is bounded, deterministic, and expands to all streaming Cells', () => {
  const settings = { cellSize: 256, worldSize: [4096, 4096], worldOrigin: [0, 0] };
  const blueprint = createMockWorldBlueprint({ prompt: 'coastal forest village', worldSettings: settings, seed: 90210 });
  const checked = validateWorldBlueprint(blueprint, { worldSettings: settings });
  assert.equal(checked.valid, true, checked.errors.join('; '));
  assert.equal(blueprint.grid.cells.length, 16);
  assert.equal(blueprint.grid.cells[0].length, 16);
  assert.equal(blueprint.roads[0].points.length, 17);
  assert.deepEqual(createMockWorldBlueprint({ prompt: 'coastal forest village', worldSettings: settings, seed: 90210 }), blueprint);

  const jobs = buildWorldBlueprintCellJobs(blueprint, settings);
  assert.equal(jobs.length, 256);
  assert.equal(jobs[0].cellKey, '-8,-8');
  const [macroCol, macroRow] = jobs[0].macroCell;
  assert.deepEqual(jobs[0].neighbors, {
    north: blueprint.grid.cells[Math.max(0, macroRow - 1)][macroCol],
    east: blueprint.grid.cells[macroRow][Math.min(blueprint.grid.cols - 1, macroCol + 1)],
    south: blueprint.grid.cells[Math.min(blueprint.grid.rows - 1, macroRow + 1)][macroCol],
    west: blueprint.grid.cells[macroRow][Math.max(0, macroCol - 1)],
  });
  assert.equal(jobs[0].seed, hashWorldSeed(blueprint.worldSeed, '-8,-8'));
  assert.equal(jobs[0].seed, buildWorldBlueprintCellJobs(blueprint, settings)[0].seed);
});

test('macro road clipping shares the same world-space crossing point on adjacent Cells', () => {
  const left = clipPolylineToBounds([[0, 10], [20, 10]], { minX: 0, maxX: 10, minZ: 0, maxZ: 20 });
  const right = clipPolylineToBounds([[0, 10], [20, 10]], { minX: 10, maxX: 20, minZ: 0, maxZ: 20 });
  assert.deepEqual(left, [[[0, 10], [10, 10]]]);
  assert.deepEqual(right, [[[10, 10], [20, 10]]]);
  assert.deepEqual(left[0].at(-1), right[0][0]);
});

test('WorldBlueprint validation rejects invalid grid, biome, route references, and self-crossing Regions', () => {
  const settings = { cellSize: 256, worldSize: [4096, 4096], worldOrigin: [0, 0] };
  const blueprint = createMockWorldBlueprint({ worldSettings: settings, seed: 99 });
  blueprint.grid.cells[0][0] = 'unknown_biome';
  blueprint.roads[0].from = 'Missing settlement';
  blueprint.regions[0].polygon = [[-100, -100], [100, 100], [-100, 100], [100, -100]];
  const checked = validateWorldBlueprint(blueprint, { worldSettings: settings });
  assert.equal(checked.valid, false);
  assert(checked.errors.some((message) => message.includes('grid.cells')));
  assert(checked.errors.some((message) => message.includes('roads')));
  assert(checked.errors.some((message) => message.includes('regions')));
});

test('mock AI client returns a WorldBlueprint without making a network request', async () => {
  const client = new AIWorldBuilderClient();
  client.updateSettings({ provider: 'mock' });
  const result = await client.generateWorldBlueprint({
    prompt: 'river hills', seed: 412, worldSettings: { cellSize: 256, worldSize: [4096, 4096], worldOrigin: [0, 0] },
  });
  assert.equal(result.isMock, true);
  assert.equal(result.blueprint.worldSeed, 412);
  assert.equal(validateWorldBlueprint(result.blueprint, { worldSettings: { cellSize: 256, worldSize: [4096, 4096], worldOrigin: [0, 0] } }).valid, true);
});

test('Gemini WorldBlueprint request receives the default art direction and user style override rule', async () => {
  const settings = { cellSize: 256, worldSize: [4096, 4096], worldOrigin: [0, 0] };
  const blueprint = createMockWorldBlueprint({ prompt: 'coastal forest village', worldSettings: settings, seed: 73 });
  let requestBody;
  const client = new AIWorldBuilderClient({
    sleepFn: async () => {},
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(blueprint) }] } }],
        usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  client.setApiKey('AIzaSyBlueprintArtDirectionTest123456');

  const result = await client.generateWorldBlueprint({
    prompt: 'A coastal forest village in a hand-painted style',
    seed: 73,
    worldSettings: settings,
    worldSummary: {},
  });

  assert.equal(result.blueprint.blueprintId, blueprint.blueprintId);
  assert.equal(requestBody.systemInstruction.parts[0].text, WORLD_BLUEPRINT_SYSTEM_PROMPT);
  assert.match(requestBody.systemInstruction.parts[0].text, /ART DIRECTION SKILL/);
  assert.match(requestBody.contents[0].parts[0].text, /stylized storybook fantasy adventure/);
  assert.match(requestBody.contents[0].parts[0].text, /userStyleOverridesDefault/);
});

test('Cell generation queue caps each transaction at four Cells and 2,000 Objects, and commits progress only after Apply', async () => {
  const jobs = Array.from({ length: 6 }, (_, index) => ({ cellKey: `${index},0`, seed: index + 1, bounds: { min: [index * 256, 0, 0], max: [(index + 1) * 256, 128, 256] } }));
  const queue = new WorldBlueprintCellQueue(jobs);
  const first = await queue.prepareNextBatch({
    generatePlan: async (job) => job,
    expandPlan: async (plan) => ({ ok: true, plan, stats: { objectCount: 500 }, objects: [], proceduralObjects: [] }),
  });
  assert.equal(first.entries.length, 4);
  assert.equal(first.objectCount, 2000);
  assert.equal(queue.getProgress().completedCells, 0);
  assert.equal(queue.commitPendingBatch(), true);
  assert.equal(queue.getProgress().completedCells, 4);
  const second = await queue.prepareNextBatch({
    generatePlan: async (job) => job,
    expandPlan: async (plan) => ({ ok: true, plan, stats: { objectCount: 1 }, objects: [], proceduralObjects: [] }),
  });
  assert.equal(second.entries.length, 2);
  assert.equal(queue.getProgress().complete, false);
  queue.commitPendingBatch();
  assert.equal(queue.getProgress().complete, true);
});

test('cancelling a Cell queue during a planner request leaves the next Cell uncommitted', async () => {
  const queue = new WorldBlueprintCellQueue([{ cellKey: '2,3' }]);
  const result = await queue.prepareNextBatch({
    generatePlan: async () => { queue.cancel(); return {}; },
    expandPlan: async () => ({ ok: true, stats: { objectCount: 0 } }),
  });
  assert.equal(result.cancelled, true);
  assert.equal(queue.getProgress().completedCells, 0);
  assert.equal(queue.getProgress().nextCellKey, '2,3');
});

test('merged Cell plans retain a single bounded area and aggregate object counts', () => {
  const entries = [0, 1].map((index) => ({
    job: { cellKey: `${index},0`, seed: index + 1, bounds: { min: [index * 256, 0, 0], max: [(index + 1) * 256, 128, 256] } },
    expandedPlan: { plan: { ops: [{ op: 'place' }] }, stats: { objectCount: 3, proceduralTypes: [] }, objects: [{ name: `o${index}` }], proceduralObjects: [], warnings: [] },
  }));
  const merged = mergeExpandedCellPlans(entries);
  assert.equal(merged.stats.objectCount, 6);
  assert.equal(merged.objects.length, 2);
  assert.deepEqual(merged.target.bounds, { min: [0, 0, 0], max: [512, 512, 256] });
});

test('WorldBlueprint command applies Regions and shared terrain, then Undo/Redo restores the complete snapshot', () => {
  const state = createOpenWorld();
  const commands = new CommandManager(state);
  const before = state.serializeWorld();
  const blueprint = createMockWorldBlueprint({ worldSettings: state.getWorldSettings(), seed: 7654 });
  const result = commands.execute(new ApplyWorldBlueprintCommand({ blueprint }));
  assert.equal(state.getWorldBlueprint().blueprintId, blueprint.blueprintId);
  assert.equal(state.getRegions().filter((region) => region.metadata?.worldBlueprintId === blueprint.blueprintId).length, blueprint.regions.length);
  assert.equal(state.getTerrainTileSets().filter((set) => set.worldBlueprintId === blueprint.blueprintId).length, 1, JSON.stringify(state.getTerrainTileSets()));
  assert.equal(validateWorld(state.serializeWorld()).valid, true);
  commands.undo();
  assert.equal(state.getWorldBlueprint(), null);
  assert.equal(state.getRegions().length, before.regions.length);
  assert.equal(state.getTerrainTileSets().length, before.terrainTileSets.length);
  commands.redo();
  assert.equal(state.getWorldBlueprint().blueprintId, result.blueprintId);
});

test('one Cell batch applies atomically in one Undo step and rejects the configured caps', () => {
  const state = createOpenWorld();
  const commands = new CommandManager(state);
  const entries = [0, 1].map((cellX) => {
    const bounds = { min: [cellX * 256, 0, 0], max: [(cellX + 1) * 256, 128, 256] };
    return {
      job: { cellKey: `${cellX},0`, seed: cellX + 1, bounds },
      expandedPlan: cellPlan(state, cellX, cellX + 1),
      objectCount: 1,
    };
  });
  const result = commands.execute(new ApplyWorldBlueprintCellBatchCommand({ entries, prompt: 'nearby forest' }));
  assert.deepEqual(result.cellKeys, ['0,0', '1,0']);
  assert.equal(result.createdObjectIds.length, 2);
  assert.equal(state.getObjects().filter((object) => result.createdObjectIds.includes(object.objectId)).length, 2);
  commands.undo();
  assert.equal(result.createdObjectIds.some((id) => state.getObject(id)), false);
  commands.redo();
  assert.equal(result.createdObjectIds.every((id) => state.getObject(id)), true);

  assert.throws(() => new ApplyWorldBlueprintCellBatchCommand({ entries: Array.from({ length: 5 }, (_, index) => ({ job: { cellKey: `${index},2` }, expandedPlan: {}, objectCount: 0 })) }).execute(state), /1 and 4 Cells/);
  assert.throws(() => new ApplyWorldBlueprintCellBatchCommand({ entries: [{ job: { cellKey: '0,2' }, expandedPlan: {}, objectCount: 2001 }] }).execute(state), /2,000 Objects/);
});
