import assert from 'node:assert/strict';
import test from 'node:test';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import {
  AddFoliageInstancesCommand,
  ApplyBuildPlanCommand,
  CommandManager,
  DeleteFoliageInstancesCommand,
  DemoteObjectToFoliageCommand,
  PromoteFoliageInstanceCommand,
} from './commands.js';
import { buildInstanceMatrices, generateFoliageBrushInstances, MAX_CELL_INSTANCE_COUNT } from './instanceGroups.js';
import { migrateZoneWorldToV2 } from './migration.js';
import { WorldState } from './state.js';
import { validateWorld } from './validation.js';

function makeWorld() {
  const source = new WorldState();
  const migrated = migrateZoneWorldToV2(source.serializeWorld());
  assert.equal(migrated.ok, true);
  const world = new WorldState();
  world.replaceWorldData(migrated.data);
  return world;
}

function sampleInstances(count = 3, { cellKey = '0,0', x = 4 } = {}) {
  return Array.from({ length: count }, (_, index) => ({
    assetId: 'asset_tree_001',
    layerId: 'layer_default',
    cellKey,
    position: [x + index * 2, index, 8],
    rotationY: Math.PI / 4,
    scale: [1 + index * 0.1, 1, 1],
  }));
}

test('foliage brush jitter is repeatable and samples across Cell edges in world space', () => {
  const config = { center: [256, 10], radius: 12, density: 0.1, seed: 42, assetId: 'asset_tree_001', cellSize: 256 };
  const first = generateFoliageBrushInstances(config);
  const second = generateFoliageBrushInstances(config);
  assert.deepEqual(first, second);
  assert.ok(first.length > 20);
  assert.ok(first.some((instance) => instance.cellKey === '0,0'));
  assert.ok(first.some((instance) => instance.cellKey === '1,0'));
});

test('foliage worker matrices match Three.js yaw, position, and non-uniform scale', () => {
  const transform = [12, 4, -7, Math.PI / 3, 2, 0.5, 1.25, 0.2];
  const result = buildInstanceMatrices(transform, { includeColors: true });
  const expected = new Matrix4().compose(
    new Vector3(transform[0], transform[1], transform[2]),
    new Quaternion().setFromEuler(new Euler(0, transform[3], 0)),
    new Vector3(transform[4], transform[5], transform[6])
  );
  assert.equal(result.matrices.length, 16);
  assert.ok(result.matrices.every((value, index) => Math.abs(value - expected.elements[index]) < 1e-5));
  assert.equal(result.colors.length, 3);
  assert.equal(result.minY, 4);
  assert.equal(result.maxY, 4);
  assert.equal(result.maxScale, 2);
});

test('paint and multi-erase use one undo step and preserve packed instance records', () => {
  const world = makeWorld();
  const commands = new CommandManager(world);
  const painted = commands.execute(new AddFoliageInstancesCommand({ instances: sampleInstances(4) }));
  assert.equal(painted.instanceCount, 4);
  assert.equal(world.getFoliageInstanceCount(), 4);
  assert.equal(world.getInstanceGroups().length, 1);
  const original = world.getInstanceGroups()[0];
  assert.equal(original.transforms.length, 32);
  assert.equal(validateWorld(world.serializeWorld()).valid, true);

  commands.execute(new DeleteFoliageInstancesCommand({
    instances: original.instanceIds.slice(1, 3).map((instanceId) => ({ groupId: original.groupId, instanceId })),
  }));
  assert.equal(world.getFoliageInstanceCount(), 2);
  commands.undo();
  assert.deepEqual(world.getInstanceGroups()[0].instanceIds, original.instanceIds);
  commands.redo();
  assert.equal(world.getFoliageInstanceCount(), 2);
  commands.undo();
  commands.undo();
  assert.equal(world.getFoliageInstanceCount(), 0);
  commands.redo();
  assert.equal(world.getFoliageInstanceCount(), 4);
});

test('Promote and Demote preserve world transform and survive Undo/Redo', () => {
  const world = makeWorld();
  const commands = new CommandManager(world);
  commands.execute(new AddFoliageInstancesCommand({ instances: sampleInstances(1, { x: -5 }) }));
  const group = world.getInstanceGroups()[0];
  const instanceId = group.instanceIds[0];
  commands.execute(new PromoteFoliageInstanceCommand({ groupId: group.groupId, instanceId }));
  const promoted = world.getObjects().find((object) => object.assetId === 'asset_tree_001');
  assert.ok(promoted);
  assert.deepEqual(promoted.transform.position, [-5, 0, 8]);
  assert.equal(Math.round(promoted.transform.rotation[1]), 45);
  commands.undo();
  assert.equal(world.getFoliageInstanceCount(), 1);
  commands.redo();
  const promotedAgain = world.getObjects().find((object) => object.assetId === 'asset_tree_001');

  commands.execute(new DemoteObjectToFoliageCommand({ objectId: promotedAgain.objectId }));
  assert.equal(world.getFoliageInstanceCount(), 1);
  assert.equal(world.hasObject(promotedAgain.objectId), false);
  commands.undo();
  assert.equal(world.getObjects().some((object) => object.objectId === promotedAgain.objectId), true);
  commands.redo();
  assert.equal(world.hasObject(promotedAgain.objectId), false);
  assert.equal(validateWorld(world.serializeWorld()).valid, true);
});

test('AI scatter candidates are stored in Instance Groups with provenance and transactional Undo', () => {
  const world = makeWorld();
  const commands = new CommandManager(world);
  const zoneId = world.getActiveZoneId();
  const result = commands.execute(new ApplyBuildPlanCommand({
    mode: 'add_to_zone',
    targetZoneId: zoneId,
    expandedPlan: {
      ok: true,
      plan: { ops: [{ op: 'scatter', assetId: 'asset_tree_001', count: 0 }] },
      seed: 77,
      summary: 'Scatter trees',
      objects: sampleInstances(3).map((instance, index) => ({
        foliageCandidate: true,
        assetId: instance.assetId,
        name: `Tree ${index}`,
        position: instance.position,
        rotation: [0, 25, 0],
        scale: instance.scale,
        assetSize: [1, 1, 1],
      })),
    },
  }));
  assert.equal(result.createdInstanceCount, 3);
  assert.equal(world.getFoliageInstanceCount(), 3);
  assert.equal(world.getInstanceGroups()[0].source, 'ai');
  assert.equal(world.getInstanceGroups()[0].provenance[0].planId, result.planId);
  commands.undo();
  assert.equal(world.getFoliageInstanceCount(), 0);
  commands.redo();
  assert.equal(world.getFoliageInstanceCount(), 3);
});

test('per-Cell foliage limit is enforced before a group can exceed its cap', () => {
  const world = makeWorld();
  world.updateWorldSettings({ foliageInstanceLimit: 2_000_000 });
  world._insertLayer({ layerId: 'layer_limit_test', name: 'Cell Limit Test', visible: true, locked: false });
  for (const [groupId, layerId, firstId] of [
    ['igroup_limit_a', 'layer_default', 1],
    ['igroup_limit_b', 'layer_limit_test', 100_001],
  ]) {
    world._insertInstanceGroup({
      groupId,
      cellKey: '0,0',
      assetId: 'asset_tree_001',
      layerId,
      count: 100_000,
      transforms: new Float32Array(100_000 * 8),
      instanceIds: Uint32Array.from({ length: 100_000 }, (_, index) => firstId + index),
      provenance: Array(100_000).fill(null),
    });
  }
  assert.throws(
    () => new CommandManager(world).execute(new AddFoliageInstancesCommand({ instances: sampleInstances(1) })),
    /Cell 0,0 foliage limit/,
  );
  assert.equal(world.getFoliageInstanceCount(), MAX_CELL_INSTANCE_COUNT);
});
