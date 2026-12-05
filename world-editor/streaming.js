import { getCellKey } from './migration.js';

export const DEFAULT_OPEN_WORLD_SETTINGS = Object.freeze({
  cellSize: 256,
  worldSize: [4096, 4096],
  worldOrigin: [0, 0],
  loadRadiusCells: 2,
  streamBudgetMs: 4,
  memoryBudgetMB: 512,
  foliageInstanceLimit: 2_000_000,
  manualObjectLimit: 20_000,
  floatingOriginThreshold: 2_000,
  worldSeed: 1,
});

export function normalizeOpenWorldSettings(input = {}, fallbackLayerId = 'layer_default') {
  const source = input && typeof input === 'object' ? input : {};
  const positive = (value, fallback, min, max = Infinity) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  };
  const pair = (value, fallback) => Array.isArray(value) && value.length >= 2 &&
    value.slice(0, 2).every((number) => Number.isFinite(Number(number)))
    ? value.slice(0, 2).map(Number)
    : [...fallback];
  const cellCandidate = positive(source.cellSize, DEFAULT_OPEN_WORLD_SETTINGS.cellSize, 128, 512);
  const cellSize = [128, 256, 512].reduce((best, value) =>
    Math.abs(value - cellCandidate) < Math.abs(best - cellCandidate) ? value : best,
  128);
  return {
    ...source,
    cellSize,
    worldSize: pair(source.worldSize, DEFAULT_OPEN_WORLD_SETTINGS.worldSize)
      .map((value) => positive(value, 4096, 1, 32_000)),
    worldOrigin: pair(source.worldOrigin, DEFAULT_OPEN_WORLD_SETTINGS.worldOrigin),
    loadRadiusCells: Math.round(positive(source.loadRadiusCells, 2, 1, 4)),
    streamBudgetMs: positive(source.streamBudgetMs, 4, 1, 8),
    memoryBudgetMB: positive(source.memoryBudgetMB, 512, 64, 8192),
    foliageInstanceLimit: Math.round(positive(source.foliageInstanceLimit, 2_000_000, 1, 2_000_000)),
    manualObjectLimit: Math.round(positive(source.manualObjectLimit, 20_000, 1, 20_000)),
    floatingOriginThreshold: positive(source.floatingOriginThreshold, 2_000, 512, 8_000),
    worldSeed: Number.isInteger(source.worldSeed) ? source.worldSeed : 1,
    activeLayerId: typeof source.activeLayerId === 'string' && source.activeLayerId
      ? source.activeLayerId
      : fallbackLayerId,
  };
}

export function isSingleCellWorld(settings = {}) {
  const normalized = normalizeOpenWorldSettings(settings);
  return normalized.worldSize[0] <= normalized.cellSize && normalized.worldSize[1] <= normalized.cellSize;
}

function parseCellKey(cellKey) {
  const [x, z] = String(cellKey).split(',').map(Number);
  return Number.isInteger(x) && Number.isInteger(z) ? [x, z] : null;
}

function distanceToCell(center, cellX, cellZ, cellSize) {
  const minX = cellX * cellSize;
  const maxX = minX + cellSize;
  const minZ = cellZ * cellSize;
  const maxZ = minZ + cellSize;
  const dx = center[0] < minX ? minX - center[0] : center[0] > maxX ? center[0] - maxX : 0;
  const dz = center[1] < minZ ? minZ - center[1] : center[1] > maxZ ? center[1] - maxZ : 0;
  return Math.hypot(dx, dz);
}

export class CellStreamingController {
  constructor(settings = {}, { clock = () => globalThis.performance?.now?.() ?? Date.now() } = {}) {
    this.settings = normalizeOpenWorldSettings(settings);
    this.loaded = new Set();
    this.pinned = new Set();
    this.memoryCellLimit = Infinity;
    this.lastCenterCell = null;
    this.clock = clock;
    this.totalLoads = 0;
    this.totalUnloads = 0;
  }

  configure(settings = {}) {
    this.settings = normalizeOpenWorldSettings({ ...this.settings, ...settings });
  }

  getLoadedCellKeys() {
    return [...this.loaded].sort();
  }

  isLoaded(cellKey) {
    return this.loaded.has(cellKey);
  }

  setPinnedCells(cellKeys = []) {
    this.pinned = new Set((cellKeys || []).filter((key) => typeof key === 'string'));
  }

  setMemoryCellLimit(count) {
    const value = Number(count);
    this.memoryCellLimit = Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : Infinity;
  }

  _desiredCells(center, cellKeys) {
    const settings = this.settings;
    if (isSingleCellWorld(settings)) return new Set(cellKeys);
    const radius = settings.loadRadiusCells * settings.cellSize;
    const desired = new Set();
    for (const cellKey of cellKeys) {
      const cell = parseCellKey(cellKey);
      if (!cell) continue;
      if (distanceToCell(center, cell[0], cell[1], settings.cellSize) <= radius) desired.add(cellKey);
    }
    for (const key of this.pinned) desired.add(key);
    const centerCell = getCellKey(center[0], center[1], settings.cellSize);
    desired.add(centerCell);
    if (desired.size > this.memoryCellLimit) {
      const prioritized = [...desired]
        .map((key) => ({ key, cell: parseCellKey(key) }))
        .filter((item) => item.cell)
        .sort((a, b) => distanceToCell(center, ...a.cell, settings.cellSize) - distanceToCell(center, ...b.cell, settings.cellSize));
      const limited = new Set(this.pinned);
      limited.add(centerCell);
      for (const { key } of prioritized) {
        if (limited.size >= this.memoryCellLimit) break;
        limited.add(key);
      }
      return limited;
    }
    return desired;
  }

  update(centerXZ, cellKeys, { onLoad = () => {}, onUnload = () => {}, force = false } = {}) {
    const center = [Number(centerXZ?.[0]) || 0, Number(centerXZ?.[1]) || 0];
    const keys = [...new Set(cellKeys || [])];
    const desired = this._desiredCells(center, keys);
    const centerCell = getCellKey(center[0], center[1], this.settings.cellSize);
    const centerChanged = centerCell !== this.lastCenterCell;
    this.lastCenterCell = centerCell;
    const unloadRadius = (this.settings.loadRadiusCells + 1) * this.settings.cellSize;
    const loads = [...desired]
      .filter((key) => !this.loaded.has(key))
      .map((key) => ({ key, cell: parseCellKey(key) }))
      .filter((item) => item.cell)
      .sort((a, b) => distanceToCell(center, ...a.cell, this.settings.cellSize) - distanceToCell(center, ...b.cell, this.settings.cellSize));
    const unloads = [...this.loaded]
      .filter((key) => !desired.has(key) && !this.pinned.has(key) && (!keys.includes(key) || distanceToCell(center, ...parseCellKey(key), this.settings.cellSize) > unloadRadius))
      .map((key) => ({ key, cell: parseCellKey(key) }))
      .filter((item) => item.cell)
      .sort((a, b) => distanceToCell(center, ...b.cell, this.settings.cellSize) - distanceToCell(center, ...a.cell, this.settings.cellSize));

    const start = this.clock();
    const deadline = start + this.settings.streamBudgetMs;
    let loaded = 0;
    let unloaded = 0;
    const maxOps = Math.max(1, Math.ceil(this.settings.streamBudgetMs * 2));
    for (const { key } of unloads) {
      if (!force && (this.clock() >= deadline || loaded + unloaded >= maxOps)) break;
      if (!this.loaded.delete(key)) continue;
      onUnload(key);
      unloaded += 1;
      this.totalUnloads += 1;
    }
    for (const { key } of loads) {
      if (!force && (this.clock() >= deadline || loaded + unloaded >= maxOps)) break;
      if (this.loaded.has(key)) continue;
      this.loaded.add(key);
      onLoad(key);
      loaded += 1;
      this.totalLoads += 1;
    }
    if (Number.isFinite(this.memoryCellLimit)) {
      const farthest = [...this.loaded]
        .filter((key) => !this.pinned.has(key))
        .map((key) => ({ key, cell: parseCellKey(key) }))
        .filter((item) => item.cell)
        .sort((a, b) => distanceToCell(center, ...b.cell, this.settings.cellSize) - distanceToCell(center, ...a.cell, this.settings.cellSize));
      while (this.loaded.size > this.memoryCellLimit && farthest.length && (force || loaded + unloaded < maxOps)) {
        const { key } = farthest.shift();
        if (!this.loaded.delete(key)) continue;
        onUnload(key);
        unloaded += 1;
        this.totalUnloads += 1;
      }
    }
    return {
      loaded,
      unloaded,
      loadedCellCount: this.loaded.size,
      desiredCellCount: desired.size,
      centerCell,
      centerChanged,
      elapsedMs: Math.max(0, this.clock() - start),
      withinBudget: this.clock() - start <= this.settings.streamBudgetMs,
    };
  }

  evictFarthest(centerXZ, estimatedCellBytes, maxBytes) {
    const center = [Number(centerXZ?.[0]) || 0, Number(centerXZ?.[1]) || 0];
    const bytes = Math.max(0, Number(estimatedCellBytes) || 0);
    const budget = Math.max(0, Number(maxBytes) || 0);
    const maxCells = bytes > 0 ? Math.max(1, Math.floor(budget / bytes)) : Infinity;
    if (this.loaded.size <= maxCells) return [];
    const evicted = [...this.loaded]
      .map((key) => ({ key, cell: parseCellKey(key) }))
      .filter((item) => item.cell)
      .sort((a, b) => distanceToCell(center, ...b.cell, this.settings.cellSize) - distanceToCell(center, ...a.cell, this.settings.cellSize));
    const result = [];
    while (this.loaded.size > maxCells && evicted.length) {
      const { key } = evicted.shift();
      this.loaded.delete(key);
      result.push(key);
    }
    return result;
  }
}

export function getFloatingOrigin(cameraXZ, currentOrigin = [0, 0], threshold = 2_000, quantum = 1_024) {
  const camera = [Number(cameraXZ?.[0]) || 0, Number(cameraXZ?.[1]) || 0];
  const origin = [Number(currentOrigin?.[0]) || 0, Number(currentOrigin?.[1]) || 0];
  if (Math.hypot(camera[0] - origin[0], camera[1] - origin[1]) <= threshold) return origin;
  const step = Math.max(1, Number(quantum) || 1024);
  return camera.map((value) => Math.round(value / step) * step);
}

export function getAdaptiveCameraPlanes(cameraHeight, cameraDistance = 0) {
  const height = Math.max(0, Number(cameraHeight) || 0);
  const distance = Math.max(0, Number(cameraDistance) || 0);
  return {
    near: Math.min(5, Math.max(0.1, 0.05 * height)),
    far: Math.min(20_000, Math.max(5_000, distance * 100)),
  };
}
