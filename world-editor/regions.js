const EPSILON = 1e-9;

function validPoint(point) {
  return Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
}

function cross(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointOnSegment(point, a, b) {
  return (
    Math.abs(cross(a, b, point)) <= EPSILON &&
    point[0] >= Math.min(a[0], b[0]) - EPSILON &&
    point[0] <= Math.max(a[0], b[0]) + EPSILON &&
    point[1] >= Math.min(a[1], b[1]) - EPSILON &&
    point[1] <= Math.max(a[1], b[1]) + EPSILON
  );
}

function segmentsIntersect(a, b, c, d) {
  const abC = cross(a, b, c);
  const abD = cross(a, b, d);
  const cdA = cross(c, d, a);
  const cdB = cross(c, d, b);
  if (((abC > EPSILON && abD < -EPSILON) || (abC < -EPSILON && abD > EPSILON)) &&
      ((cdA > EPSILON && cdB < -EPSILON) || (cdA < -EPSILON && cdB > EPSILON))) return true;
  return (
    (Math.abs(abC) <= EPSILON && pointOnSegment(c, a, b)) ||
    (Math.abs(abD) <= EPSILON && pointOnSegment(d, a, b)) ||
    (Math.abs(cdA) <= EPSILON && pointOnSegment(a, c, d)) ||
    (Math.abs(cdB) <= EPSILON && pointOnSegment(b, c, d))
  );
}

export function polygonArea(points) {
  if (!Array.isArray(points) || points.length < 3 || points.some((point) => !validPoint(point))) return 0;
  let twiceArea = 0;
  for (let i = 0; i < points.length; i += 1) {
    const current = points[i];
    const next = points[(i + 1) % points.length];
    twiceArea += current[0] * next[1] - next[0] * current[1];
  }
  return Math.abs(twiceArea) / 2;
}

export function validateSimplePolygon(points) {
  const errors = [];
  if (!Array.isArray(points) || points.length < 3) {
    return ['Polygon phải có ít nhất 3 điểm.'];
  }
  if (points.some((point) => !validPoint(point))) {
    return ['Mỗi điểm Polygon phải gồm tọa độ X/Z hữu hạn.'];
  }
  if (polygonArea(points) <= EPSILON) errors.push('Polygon phải có diện tích lớn hơn 0.');
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    for (let j = i + 1; j < points.length; j += 1) {
      const adjacent = j === i || j === i + 1 || (i === 0 && j === points.length - 1);
      if (adjacent) continue;
      const c = points[j];
      const d = points[(j + 1) % points.length];
      if (segmentsIntersect(a, b, c, d)) {
        errors.push(`Polygon tự cắt giữa cạnh ${i} và cạnh ${j}.`);
      }
    }
  }
  return errors;
}

export function validateRegion(region) {
  const errors = [];
  if (!region || typeof region !== 'object') return ['Region không hợp lệ.'];
  if (typeof region.regionId !== 'string' || !region.regionId.trim()) errors.push('Region thiếu regionId.');
  if (typeof region.name !== 'string' || !region.name.trim()) errors.push(`Region "${region.regionId || '?'}" thiếu tên.`);
  if (region.priority !== undefined && !Number.isFinite(region.priority)) errors.push(`Region "${region.regionId}" có priority không hợp lệ.`);
  if (region.blend !== undefined && (!Number.isFinite(region.blend) || region.blend < 0)) errors.push(`Region "${region.regionId}" có blend không hợp lệ.`);

  const shape = region.shape;
  if (!shape || typeof shape !== 'object') return [...errors, `Region "${region.regionId}" thiếu shape.`];
  if (shape.type === 'polygon') {
    errors.push(...validateSimplePolygon(shape.points).map((message) => `Region "${region.regionId}": ${message}`));
  } else if (shape.type === 'rectangle' || shape.type === 'rect') {
    const min = shape.min || shape.bounds?.min;
    const max = shape.max || shape.bounds?.max;
    if (!validPoint(min) || !validPoint(max) || min[0] >= max[0] || min[1] >= max[1]) {
      errors.push(`Region "${region.regionId}" có rectangle không hợp lệ.`);
    }
  } else if (shape.type === 'circle') {
    if (!validPoint(shape.center) || !Number.isFinite(shape.radius) || shape.radius <= 0) {
      errors.push(`Region "${region.regionId}" có circle không hợp lệ.`);
    }
  } else {
    errors.push(`Region "${region.regionId}" có shape.type không hỗ trợ: "${shape.type}".`);
  }
  return errors;
}

export function pointInRegion(position, region) {
  if (!Array.isArray(position) || !Number.isFinite(position[0]) || !Number.isFinite(position[2])) return false;
  if (validateRegion(region).length) return false;
  const point = [position[0], position[2]];
  const shape = region.shape;
  if (shape.type === 'circle') {
    return (point[0] - shape.center[0]) ** 2 + (point[1] - shape.center[1]) ** 2 <= shape.radius ** 2 + EPSILON;
  }
  if (shape.type === 'rectangle' || shape.type === 'rect') {
    const min = shape.min || shape.bounds.min;
    const max = shape.max || shape.bounds.max;
    return point[0] >= min[0] && point[0] <= max[0] && point[1] >= min[1] && point[1] <= max[1];
  }

  const points = shape.points;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[j];
    const b = points[i];
    if (pointOnSegment(point, a, b)) return true;
    const intersects = (b[1] > point[1]) !== (a[1] > point[1]) &&
      point[0] < ((a[0] - b[0]) * (point[1] - b[1])) / (a[1] - b[1]) + b[0];
    if (intersects) inside = !inside;
  }
  return inside;
}

export function getRegionIdsAt(position, regions = []) {
  return regions
    .filter((region) => pointInRegion(position, region))
    .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.regionId.localeCompare(b.regionId))
    .map((region) => region.regionId);
}

export function resolveRegionAt(position, regions = []) {
  const regionId = getRegionIdsAt(position, regions)[0];
  return regionId ? regions.find((region) => region.regionId === regionId) || null : null;
}
