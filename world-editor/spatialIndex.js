import { getCellKey } from './migration.js';

function objectPosition(object) {
  return object?.transform?.position || object?.position || null;
}

function isVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function distanceSquared(a, b) {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function grams(text, size) {
  const normalized = String(text || '').toLocaleLowerCase();
  const found = new Set();
  for (let i = 0; i <= normalized.length - size; i += 1) found.add(normalized.slice(i, i + size));
  return found;
}

/** Incremental XZ spatial hash for world objects. */
export class SpatialHashIndex {
  constructor({ cellSize = 256, getId = (object) => object?.objectId } = {}) {
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new RangeError('cellSize phải là số hữu hạn lớn hơn 0.');
    }
    this.cellSize = cellSize;
    this.getId = getId;
    this._cells = new Map();
    this._items = new Map();
    this._itemCells = new Map();
    this._textIndex = new Map();
    this._itemTextTerms = new Map();
  }

  get size() {
    return this._items.size;
  }

  get cellCount() {
    return this._cells.size;
  }

  clear() {
    this._cells.clear();
    this._items.clear();
    this._itemCells.clear();
    this._textIndex.clear();
    this._itemTextTerms.clear();
  }

  setCellSize(cellSize, objects = [...this._items.values()]) {
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new RangeError('cellSize phải là số hữu hạn lớn hơn 0.');
    }
    this.cellSize = cellSize;
    return this.rebuild(objects);
  }

  rebuild(objects = []) {
    this.clear();
    for (const object of objects) this.insert(object);
    return this;
  }

  insert(object) {
    const id = this.getId(object);
    const position = objectPosition(object);
    if (typeof id !== 'string' || !id || !isVec3(position)) return false;
    if (this._items.has(id)) this.remove(id);
    const cellKey = getCellKey(position[0], position[2], this.cellSize);
    let bucket = this._cells.get(cellKey);
    if (!bucket) {
      bucket = new Set();
      this._cells.set(cellKey, bucket);
    }
    bucket.add(id);
    this._items.set(id, object);
    this._itemCells.set(id, cellKey);
    const text = `${id} ${object.name || ''}`.toLocaleLowerCase();
    const terms = new Set([...grams(text, 1), ...grams(text, 2), ...grams(text, 3)]);
    this._itemTextTerms.set(id, terms);
    for (const term of terms) {
      if (!this._textIndex.has(term)) this._textIndex.set(term, new Set());
      this._textIndex.get(term).add(id);
    }
    return true;
  }

  remove(id) {
    const cellKey = this._itemCells.get(id);
    if (!cellKey) return false;
    const bucket = this._cells.get(cellKey);
    bucket?.delete(id);
    if (bucket?.size === 0) this._cells.delete(cellKey);
    this._itemCells.delete(id);
    this._items.delete(id);
    for (const term of this._itemTextTerms.get(id) || []) {
      const matches = this._textIndex.get(term);
      matches?.delete(id);
      if (matches?.size === 0) this._textIndex.delete(term);
    }
    this._itemTextTerms.delete(id);
    return true;
  }

  update(object) {
    return this.insert(object);
  }

  get(id) {
    return this._items.get(id) || null;
  }

  search(query) {
    const normalized = String(query || '').trim().toLocaleLowerCase();
    if (!normalized) return [];
    const size = normalized.length < 3 ? normalized.length : 3;
    const queryTerms = [...grams(normalized, size)];
    if (!queryTerms.length) return [];
    const termSets = queryTerms.map((term) => this._textIndex.get(term));
    if (termSets.some((set) => !set)) return [];
    termSets.sort((a, b) => a.size - b.size);
    const candidates = [...termSets[0]].filter((id) => termSets.every((set) => set.has(id)));
    return candidates
      .map((id) => this._items.get(id))
      .filter((object) => object && `${object.objectId} ${object.name || ''}`.toLocaleLowerCase().includes(normalized));
  }

  _cellRange(minX, maxX, minZ, maxZ) {
    if (![minX, maxX, minZ, maxZ].every(Number.isFinite) || minX > maxX || minZ > maxZ) {
      throw new RangeError('AABB XZ phải có giới hạn hữu hạn và min ≤ max.');
    }
    return {
      minCellX: Math.floor(minX / this.cellSize),
      maxCellX: Math.floor(maxX / this.cellSize),
      minCellZ: Math.floor(minZ / this.cellSize),
      maxCellZ: Math.floor(maxZ / this.cellSize),
    };
  }

  queryAABB(bounds) {
    const min = bounds?.min;
    const max = bounds?.max;
    if (!isVec3(min) || !isVec3(max) || min.some((value, i) => value > max[i])) {
      throw new RangeError('AABB cần min/max Vec3 hợp lệ với min ≤ max.');
    }
    const range = this._cellRange(min[0], max[0], min[2], max[2]);
    const candidateIds = new Set();
    for (let x = range.minCellX; x <= range.maxCellX; x += 1) {
      for (let z = range.minCellZ; z <= range.maxCellZ; z += 1) {
        const bucket = this._cells.get(`${x},${z}`);
        if (bucket) for (const id of bucket) candidateIds.add(id);
      }
    }
    const results = [];
    for (const id of candidateIds) {
      const object = this._items.get(id);
      const position = objectPosition(object);
      if (
        position &&
        position[0] >= min[0] && position[0] <= max[0] &&
        position[1] >= min[1] && position[1] <= max[1] &&
        position[2] >= min[2] && position[2] <= max[2]
      ) results.push(object);
    }
    return results;
  }

  queryRadius(center, radius) {
    if (!isVec3(center) || !Number.isFinite(radius) || radius < 0) {
      throw new RangeError('queryRadius cần tâm Vec3 hợp lệ và radius ≥ 0.');
    }
    const radiusSquared = radius * radius;
    const candidates = this.queryAABB({
      min: center.map((value) => value - radius),
      max: center.map((value) => value + radius),
    });
    return candidates.filter((object) => distanceSquared(objectPosition(object), center) <= radiusSquared);
  }

  nearest(position, { maxDistance = Infinity, predicate = null } = {}) {
    if (!isVec3(position) || (maxDistance !== Infinity && (!Number.isFinite(maxDistance) || maxDistance < 0))) {
      throw new RangeError('nearest cần vị trí Vec3 hợp lệ và maxDistance ≥ 0.');
    }
    const originCellX = Math.floor(position[0] / this.cellSize);
    const originCellZ = Math.floor(position[2] / this.cellSize);
    const cells = [...this._cells.entries()].map(([key, ids]) => {
      const [cellX, cellZ] = key.split(',').map(Number);
      const minX = cellX * this.cellSize;
      const maxX = minX + this.cellSize;
      const minZ = cellZ * this.cellSize;
      const maxZ = minZ + this.cellSize;
      const dx = position[0] < minX ? minX - position[0] : position[0] > maxX ? position[0] - maxX : 0;
      const dz = position[2] < minZ ? minZ - position[2] : position[2] > maxZ ? position[2] - maxZ : 0;
      return { ids, lowerBoundSquared: dx * dx + dz * dz };
    }).sort((a, b) => a.lowerBoundSquared - b.lowerBoundSquared);

    let best = null;
    let bestDistanceSquared = maxDistance * maxDistance;
    for (const cell of cells) {
      if (cell.lowerBoundSquared > bestDistanceSquared) break;
      for (const id of cell.ids) {
        const object = this._items.get(id);
        if (predicate && !predicate(object)) continue;
        const distance = distanceSquared(objectPosition(object), position);
        if (distance < bestDistanceSquared) {
          best = object;
          bestDistanceSquared = distance;
        }
      }
    }
    return best ? { object: best, distance: Math.sqrt(bestDistanceSquared) } : null;
  }

  raycast(origin, direction, { maxDistance = 20_000, radius = 1, predicate = null } = {}) {
    if (!isVec3(origin) || !isVec3(direction) || !Number.isFinite(maxDistance) || maxDistance <= 0 || !Number.isFinite(radius) || radius < 0) {
      throw new RangeError('raycast cần Vec3 hữu hạn, maxDistance > 0 và radius ≥ 0.');
    }
    const directionLength = Math.hypot(...direction);
    if (directionLength === 0) throw new RangeError('Hướng ray không được bằng 0.');
    const dir = direction.map((value) => value / directionLength);
    const end = origin.map((value, i) => value + dir[i] * maxDistance);
    const candidates = this.queryAABB({
      min: origin.map((value, i) => Math.min(value, end[i]) - radius),
      max: origin.map((value, i) => Math.max(value, end[i]) + radius),
    });

    let hit = null;
    for (const object of candidates) {
      if (predicate && !predicate(object)) continue;
      const center = objectPosition(object);
      const toCenter = center.map((value, i) => value - origin[i]);
      const projection = toCenter.reduce((sum, value, i) => sum + value * dir[i], 0);
      if (projection < 0 || projection > maxDistance) continue;
      const perpendicularSquared = Math.max(0, distanceSquared(toCenter, [0, 0, 0]) - projection * projection);
      if (perpendicularSquared > radius * radius) continue;
      const distance = Math.max(0, projection - Math.sqrt(radius * radius - perpendicularSquared));
      if (!hit || distance < hit.distance) {
        hit = {
          object,
          distance,
          point: origin.map((value, i) => value + dir[i] * distance),
        };
      }
    }
    return hit;
  }

  getCellKeyFor(id) {
    return this._itemCells.get(id) || null;
  }
}
