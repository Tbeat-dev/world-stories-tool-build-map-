import assert from 'node:assert/strict';
import test from 'node:test';
import { SpatialHashIndex } from './spatialIndex.js';

function makeObject(objectId, position) {
  return { objectId, transform: { position } };
}

function sortedIds(items) {
  return items.map((item) => item.objectId).sort();
}

test('spatial hash incrementally rehomes moved objects across Cell boundaries', () => {
  const index = new SpatialHashIndex({ cellSize: 256 });
  const tree = makeObject('tree', [255, 2, -1]);
  index.insert(tree);
  assert.equal(index.getCellKeyFor('tree'), '0,-1');
  tree.transform.position = [256, 2, -1];
  index.update(tree);
  assert.equal(index.getCellKeyFor('tree'), '1,-1');
  assert.equal(index.queryRadius([255, 2, -1], 0).length, 0);
  assert.equal(index.queryRadius([256, 2, -1], 0)[0].objectId, 'tree');
  assert.equal(index.remove('tree'), true);
  assert.equal(index.size, 0);
});

test('AABB, radius, nearest, and ray queries match brute force over 10,000 objects', () => {
  const index = new SpatialHashIndex({ cellSize: 256 });
  const objects = [];
  let seed = 90210;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  for (let i = 0; i < 10_000; i += 1) {
    const object = makeObject(`obj_${i}`, [
      (random() - 0.5) * 20_000,
      (random() - 0.5) * 2_000,
      (random() - 0.5) * 20_000,
    ]);
    objects.push(object);
  }
  index.rebuild(objects);

  const bounds = { min: [-640, -100, -512], max: [768, 100, 640] };
  const aabbExpected = objects.filter((object) => {
    const [x, y, z] = object.transform.position;
    return x >= bounds.min[0] && x <= bounds.max[0] && y >= bounds.min[1] && y <= bounds.max[1] && z >= bounds.min[2] && z <= bounds.max[2];
  });
  assert.deepEqual(sortedIds(index.queryAABB(bounds)), sortedIds(aabbExpected));

  const center = [120, 0, -80];
  const radius = 900;
  const radiusSquared = radius * radius;
  const radiusExpected = objects.filter((object) => {
    const [x, y, z] = object.transform.position;
    return (x - center[0]) ** 2 + (y - center[1]) ** 2 + (z - center[2]) ** 2 <= radiusSquared;
  });
  assert.deepEqual(sortedIds(index.queryRadius(center, radius)), sortedIds(radiusExpected));

  const bruteNearest = objects
    .map((object) => ({
      object,
      distance: Math.hypot(...object.transform.position.map((value, i) => value - center[i])),
    }))
    .sort((a, b) => a.distance - b.distance)[0];
  const indexedNearest = index.nearest(center);
  assert.equal(indexedNearest.object.objectId, bruteNearest.object.objectId);
  assert(Math.abs(indexedNearest.distance - bruteNearest.distance) < 1e-8);
  console.log(`[OW-3] Indexed 10,000 objects in ${index.cellCount} occupied cells; AABB=${aabbExpected.length}, radius=${radiusExpected.length}`);
});

test('raycast tests indexed candidates and returns the closest forward hit', () => {
  const index = new SpatialHashIndex({ cellSize: 64 });
  const far = makeObject('far', [0, 0, -30]);
  const near = makeObject('near', [0, 0, -12]);
  const miss = makeObject('miss', [20, 0, -6]);
  index.rebuild([far, near, miss]);
  const hit = index.raycast([0, 0, 0], [0, 0, -4], { maxDistance: 100, radius: 1 });
  assert.equal(hit.object.objectId, 'near');
  assert.equal(hit.distance, 11);
  assert.equal(index.raycast([0, 0, 0], [0, 0, 1], { maxDistance: 100, radius: 1 }), null);
});

test('incremental text index finds names and IDs without scanning unrelated objects', () => {
  const index = new SpatialHashIndex();
  const tree = { ...makeObject('obj_0001', [0, 0, 0]), name: 'Ancient Oak' };
  const rock = { ...makeObject('obj_0002', [512, 0, 0]), name: 'Basalt Rock' };
  index.rebuild([tree, rock]);
  assert.deepEqual(sortedIds(index.search('ancient')), ['obj_0001']);
  assert.deepEqual(sortedIds(index.search('0002')), ['obj_0002']);
  tree.name = 'Silver Birch';
  index.update(tree);
  assert.deepEqual(index.search('ancient'), []);
  assert.deepEqual(sortedIds(index.search('silver')), ['obj_0001']);
});
