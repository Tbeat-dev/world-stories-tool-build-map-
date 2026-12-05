import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApplyBuildPlanCommand, CommandManager, CreateLayerCommand, CreateObjectCommand, UpdateLayerCommand, UpdateObjectCommand } from './commands.js';
import { expandBuildPlan } from './ai/scatter.js';
import { migrateZoneWorldToV2 } from './migration.js';
import { WorldState } from './state.js';
import { validateWorld } from './validation.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/zone-world-v1.json', import.meta.url), 'utf8'));
const targetArea = {
  type: 'selection',
  shape: { type: 'rectangle', min: [0, 0], max: [50, 50] },
};
const targetBounds = { min: [0, -50, 0], max: [100, 50, 100] };

function createOpenWorld() {
  const migrated = migrateZoneWorldToV2(fixture);
  assert.equal(migrated.ok, true);
  const state = new WorldState();
  state.replaceWorldData(migrated.data);
  return state;
}

function addObject(state, objectId, position, metadata = {}) {
  state._insertObject({
    objectId,
    type: 'object',
    name: objectId,
    assetId: 'asset_tree',
    zoneId: 'zone_north',
    parentId: null,
    transform: { position, rotation: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
    metadata,
  });
}

test('Spatial index follows configured Cell size after loading a v2 world', () => {
  const state = createOpenWorld();
  const snapshot = state.serializeWorld();
  snapshot.worldSettings.cellSize = 128;
  state.replaceWorldData(snapshot);
  addObject(state, 'custom_cell_object', [-129, 0, 257]);
  assert.equal(state.serializeWorld().objects.find((object) => object.objectId === 'custom_cell_object').cellKey, '-2,2');
  assert.equal(state.queryObjectsRadius([-129, 0, 257], 0)[0].objectId, 'custom_cell_object');
});

test('Locked Layers block object edits while visibility state remains editable and undoable', () => {
  const state = createOpenWorld();
  const layer = new CommandManager(state).execute(new CreateLayerCommand({ name: 'Active Layer' }));
  state.setActiveLayerId(layer.layerId);
  const created = new CommandManager(state).execute(new CreateObjectCommand({ assetId: 'asset_tree' }));
  assert.equal(state.getObject(created.objectId).layerId, layer.layerId);
  const objectId = state.getObjects()[0].objectId;
  const commands = new CommandManager(state);
  commands.execute(new UpdateLayerCommand({ layerId: 'layer_default', patch: { visible: false } }));
  assert.equal(state.isLayerVisible('layer_default'), false);
  commands.execute(new UpdateLayerCommand({ layerId: 'layer_default', patch: { visible: true, locked: true } }));
  assert.equal(state.isLayerLocked('layer_default'), true);
  assert.throws(() => commands.execute(new UpdateObjectCommand({ objectId, patch: { name: 'Should Fail' } })), /Layer.*locked|Layer.*khóa/i);
  commands.undo();
  assert.equal(state.isLayerLocked('layer_default'), false);
});

test('Open World manual Object cap blocks new creation without blocking load or preserving existing data', () => {
  const source = new WorldState();
  const migrated = migrateZoneWorldToV2(source.serializeWorld());
  assert.equal(migrated.ok, true);
  const state = new WorldState();
  state.replaceWorldData(migrated.data);
  state.updateWorldSettings({ manualObjectLimit: 1 });
  const commands = new CommandManager(state);
  commands.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
  assert.throws(() => commands.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' })), /giới hạn 1 Object/);
  assert.equal(state.getObjects().length, 1);
  assert.equal(validateWorld(state.serializeWorld()).valid, true);
});

test('AI Target Area filters generated items to the selected shape', () => {
  const state = createOpenWorld();
  const result = expandBuildPlan({
    seed: 9,
    target: { mode: 'add_to_area' },
    ops: [
      { op: 'place', assetId: 'asset_tree', name: 'Inside', position: [25, 0, 25], snapTo: 'none' },
      { op: 'place', assetId: 'asset_tree', name: 'Outside Shape', position: [75, 0, 75], snapTo: 'none' },
    ],
  }, {
    worldState: state,
    targetMode: 'add_to_area',
    targetArea,
    targetBounds,
  });
  assert.equal(result.ok, true, result.errors?.join('; '));
  assert.deepEqual(result.objects.map((object) => object.name), ['Inside']);
  assert.deepEqual(result.plan.target.bounds, targetBounds);
  assert.equal(result.plan.target.area.type, 'selection');
});

test('Replace Area removes only unedited AI objects inside the selected area', () => {
  const state = createOpenWorld();
  addObject(state, 'user_inside', [10, 0, 10]);
  addObject(state, 'ai_inside', [20, 0, 20], { generatedBy: { source: 'ai_builder', edited: false } });
  addObject(state, 'ai_edited_inside', [30, 0, 30], { generatedBy: { source: 'ai_builder', edited: true } });
  addObject(state, 'ai_outside', [200, 0, 200], { generatedBy: { source: 'ai_builder', edited: false } });

  const expandedPlan = expandBuildPlan({
    seed: 10,
    target: { mode: 'replace_area' },
    ops: [{ op: 'place', assetId: 'asset_tree', name: 'Replacement', position: [48, 0, 48], snapTo: 'none' }],
  }, {
    worldState: state,
    targetMode: 'replace_area',
    targetArea,
    targetBounds,
  });
  assert.equal(expandedPlan.ok, true, expandedPlan.errors?.join('; '));

  new ApplyBuildPlanCommand({
    expandedPlan,
    mode: 'replace_area',
    replaceEdited: false,
    preserveEdited: true,
  }).execute(state);

  const ids = new Set(state.getObjects().map((object) => object.objectId));
  assert(ids.has('user_inside'));
  assert(!ids.has('ai_inside'));
  assert(ids.has('ai_edited_inside'));
  assert(ids.has('ai_outside'));
  assert(ids.has('obj_negative_cell'));
  assert.equal(validateWorld(state.serializeWorld()).valid, true, validateWorld(state.serializeWorld()).errors.join('; '));
});
