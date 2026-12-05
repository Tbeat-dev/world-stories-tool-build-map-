import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getRegionIdsAt,
  pointInRegion,
  polygonArea,
  resolveRegionAt,
  validateRegion,
  validateSimplePolygon,
} from './regions.js';

const square = {
  regionId: 'reg_square',
  name: 'Square',
  priority: 1,
  shape: { type: 'polygon', points: [[0, 0], [10, 0], [10, 10], [0, 10]] },
};

test('Region polygon validation rejects degenerate and self intersecting rings', () => {
  assert.equal(polygonArea(square.shape.points), 100);
  assert.deepEqual(validateSimplePolygon([[0, 0], [2, 2]]).length, 1);
  assert(validateSimplePolygon([[0, 0], [4, 4], [0, 4], [4, 0]]).some((error) => error.includes('tự cắt')));
  assert.deepEqual(validateRegion(square), []);
});

test('Regions support polygon, rectangle, and circle containment with boundary included', () => {
  assert.equal(pointInRegion([5, 0, 5], square), true);
  assert.equal(pointInRegion([0, 0, 5], square), true);
  assert.equal(pointInRegion([11, 0, 5], square), false);
  assert.equal(pointInRegion([5, 0, 11], {
    regionId: 'rect', name: 'Rect', shape: { type: 'rectangle', min: [0, 0], max: [10, 10] },
  }), false);
  assert.equal(pointInRegion([3, 0, 4], {
    regionId: 'circle', name: 'Circle', shape: { type: 'circle', center: [0, 0], radius: 5 },
  }), true);
});

test('Overlapping Regions are all queryable and priority resolution is deterministic', () => {
  const regions = [
    square,
    { regionId: 'reg_high', name: 'Higher Priority', priority: 10, shape: { type: 'circle', center: [5, 5], radius: 3 } },
  ];
  assert.deepEqual(getRegionIdsAt([5, 0, 5], regions), ['reg_high', 'reg_square']);
  assert.equal(resolveRegionAt([5, 0, 5], regions).regionId, 'reg_high');
  assert.equal(resolveRegionAt([100, 0, 100], regions), null);
});
