import { validateSimplePolygon } from '../regions.js';
import { getCellKey } from '../migration.js';

export const WORLD_BLUEPRINT_MAX_GRID_SIZE = 32;
export const WORLD_BLUEPRINT_MAX_SETTLEMENTS = 64;
export const WORLD_BLUEPRINT_MAX_ROADS = 256;
export const WORLD_BLUEPRINT_MAX_RIVERS = 128;
export const WORLD_BLUEPRINT_MAX_REGIONS = 64;

export const WORLD_BIOMES = Object.freeze([
  'ocean', 'plains', 'forest', 'hills', 'mountains', 'desert', 'wetlands', 'snow', 'urban',
]);

const BIOME_SET = new Set(WORLD_BIOMES);
const ROAD_TYPES = new Set(['dirt', 'stone', 'paved']);
const SETTLEMENT_SIZES = new Set(['small', 'medium', 'large']);

function finitePair(value) {
  return Array.isArray(value) && value.length >= 2 && value.slice(0, 2).every(Number.isFinite);
}

function insideWorld(point, bounds) {
  return finitePair(point) && point[0] >= bounds.minX && point[0] <= bounds.maxX && point[1] >= bounds.minZ && point[1] <= bounds.maxZ;
}

export function getBlueprintWorldBounds(worldSettings = {}) {
  const origin = Array.isArray(worldSettings.worldOrigin) ? worldSettings.worldOrigin : [0, 0];
  const size = Array.isArray(worldSettings.worldSize) ? worldSettings.worldSize : [4096, 4096];
  const width = Math.max(1, Number(size[0]) || 4096);
  const depth = Math.max(1, Number(size[1]) || 4096);
  const centerX = Number(origin[0]) || 0;
  const centerZ = Number(origin[1]) || 0;
  return {
    minX: centerX - width / 2,
    maxX: centerX + width / 2,
    minZ: centerZ - depth / 2,
    maxZ: centerZ + depth / 2,
    width,
    depth,
    centerX,
    centerZ,
  };
}

export function validateWorldBlueprint(raw, { worldSettings = {} } = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['WorldBlueprint must be a JSON object.'], blueprint: null };
  }
  const bounds = getBlueprintWorldBounds(worldSettings);
  const grid = raw.grid && typeof raw.grid === 'object' ? raw.grid : {};
  const cols = Number(grid.cols);
  const rows = Number(grid.rows);
  if (!Number.isInteger(cols) || cols < 1 || cols > WORLD_BLUEPRINT_MAX_GRID_SIZE) {
    errors.push(`grid.cols must be an integer from 1 to ${WORLD_BLUEPRINT_MAX_GRID_SIZE}.`);
  }
  if (!Number.isInteger(rows) || rows < 1 || rows > WORLD_BLUEPRINT_MAX_GRID_SIZE) {
    errors.push(`grid.rows must be an integer from 1 to ${WORLD_BLUEPRINT_MAX_GRID_SIZE}.`);
  }
  const rawCells = Array.isArray(grid.cells) ? grid.cells : [];
  const cells = rawCells.length && Array.isArray(rawCells[0])
    ? rawCells.flat().map((value) => String(value || '').trim().toLowerCase())
    : rawCells.map((value) => String(value || '').trim().toLowerCase());
  if (Number.isInteger(cols) && Number.isInteger(rows) && cells.length !== cols * rows) {
    errors.push(`grid.cells must contain exactly ${cols * rows} biome labels.`);
  }
  if (cells.some((biome) => !BIOME_SET.has(biome))) {
    errors.push(`grid.cells only accepts: ${WORLD_BIOMES.join(', ')}.`);
  }

  const worldSeed = Number(raw.worldSeed);
  if (!Number.isInteger(worldSeed) || worldSeed < 0 || worldSeed > 0xffffffff) {
    errors.push('worldSeed must be an unsigned 32-bit integer.');
  }

  const settlements = Array.isArray(raw.settlements) ? raw.settlements : [];
  if (settlements.length > WORLD_BLUEPRINT_MAX_SETTLEMENTS) errors.push(`settlements exceeds ${WORLD_BLUEPRINT_MAX_SETTLEMENTS}.`);
  const normalizedSettlements = [];
  const settlementNames = new Set();
  for (const [index, item] of settlements.entries()) {
    const name = String(item?.name || '').trim().slice(0, 80);
    const pos = item?.pos;
    if (!name || !insideWorld(pos, bounds)) {
      errors.push(`settlements[${index}] needs a name and an in-world [x,z] position.`);
      continue;
    }
    if (settlementNames.has(name.toLowerCase())) errors.push(`Settlement name "${name}" is duplicated.`);
    settlementNames.add(name.toLowerCase());
    const size = SETTLEMENT_SIZES.has(item.size) ? item.size : 'small';
    normalizedSettlements.push({ name, pos: [Number(pos[0]), Number(pos[1])], size });
  }

  const roads = Array.isArray(raw.roads) ? raw.roads : [];
  if (roads.length > WORLD_BLUEPRINT_MAX_ROADS) errors.push(`roads exceeds ${WORLD_BLUEPRINT_MAX_ROADS}.`);
  const settlementByName = new Map(normalizedSettlements.map((item) => [item.name.toLowerCase(), item]));
  const normalizedRoads = [];
  for (const [index, road] of roads.entries()) {
    const from = String(road?.from || '').trim();
    const to = String(road?.to || '').trim();
    const a = settlementByName.get(from.toLowerCase());
    const b = settlementByName.get(to.toLowerCase());
    if (!a || !b || a === b) {
      errors.push(`roads[${index}] must connect two different named settlements.`);
      continue;
    }
    normalizedRoads.push({ from: a.name, to: b.name, type: ROAD_TYPES.has(road.type) ? road.type : 'dirt' });
  }

  const rivers = Array.isArray(raw.rivers) ? raw.rivers : [];
  if (rivers.length > WORLD_BLUEPRINT_MAX_RIVERS) errors.push(`rivers exceeds ${WORLD_BLUEPRINT_MAX_RIVERS}.`);
  const normalizedRivers = [];
  for (const [index, river] of rivers.entries()) {
    const points = Array.isArray(river?.points) ? river.points : [];
    const width = Number(river?.width);
    if (points.length < 2 || points.length > 128 || points.some((point) => !insideWorld(point, bounds)) || !Number.isFinite(width) || width < 1 || width > 256) {
      errors.push(`rivers[${index}] needs 2–128 in-world points and a width from 1 to 256 m.`);
      continue;
    }
    normalizedRivers.push({
      name: String(river.name || `River ${index + 1}`).trim().slice(0, 80),
      points: points.map((point) => [Number(point[0]), Number(point[1])]),
      width,
    });
  }

  const regions = Array.isArray(raw.regions) ? raw.regions : [];
  if (regions.length > WORLD_BLUEPRINT_MAX_REGIONS) errors.push(`regions exceeds ${WORLD_BLUEPRINT_MAX_REGIONS}.`);
  const normalizedRegions = [];
  for (const [index, region] of regions.entries()) {
    const name = String(region?.name || '').trim().slice(0, 80);
    const biome = String(region?.biome || '').trim().toLowerCase();
    const polygon = Array.isArray(region?.polygon) ? region.polygon : [];
    if (!name || !BIOME_SET.has(biome) || validateSimplePolygon(polygon).length || polygon.some((point) => !insideWorld(point, bounds))) {
      errors.push(`regions[${index}] needs a valid biome, name, and simple in-world polygon.`);
      continue;
    }
    normalizedRegions.push({
      name,
      biome,
      polygon: polygon.map((point) => [Number(point[0]), Number(point[1])]),
      priority: Number.isFinite(region.priority) ? Math.max(-1000, Math.min(1000, region.priority)) : 0,
      blend: Number.isFinite(region.blend) ? Math.max(0, Math.min(1000, region.blend)) : 0,
    });
  }

  if (errors.length) return { valid: false, errors, blueprint: null };
  const gridCells = [];
  for (let row = 0; row < rows; row += 1) gridCells.push(cells.slice(row * cols, (row + 1) * cols));
  const blueprint = {
    blueprintId: String(raw.blueprintId || `world_blueprint_${(worldSeed >>> 0).toString(16)}`).slice(0, 100),
    name: String(raw.name || 'World Blueprint').trim().slice(0, 100),
    summary: String(raw.summary || '').trim().slice(0, 500),
    worldSeed: worldSeed >>> 0,
    grid: {
      cols,
      rows,
      cells: gridCells,
      origin: [bounds.centerX, bounds.centerZ],
      size: [bounds.width, bounds.depth],
    },
    settlements: normalizedSettlements,
    roads: normalizedRoads,
    rivers: normalizedRivers,
    regions: normalizedRegions,
  };
  blueprint.roads = resolveWorldBlueprintRoads(blueprint);
  return { valid: true, errors: [], blueprint };
}

export function hashWorldSeed(worldSeed, cellKey, opIndex = 0) {
  const text = `${Number(worldSeed) >>> 0}|${String(cellKey)}|${Number(opIndex) >>> 0}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function clipSegment(a, b, bounds) {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const p = [-dx, dx, -dz, dz];
  const q = [a[0] - bounds.minX, bounds.maxX - a[0], a[1] - bounds.minZ, bounds.maxZ - a[1]];
  for (let index = 0; index < 4; index += 1) {
    if (Math.abs(p[index]) < 1e-12) {
      if (q[index] < 0) return null;
      continue;
    }
    const ratio = q[index] / p[index];
    if (p[index] < 0) t0 = Math.max(t0, ratio);
    else t1 = Math.min(t1, ratio);
    if (t0 > t1) return null;
  }
  return [
    [a[0] + dx * t0, a[1] + dz * t0],
    [a[0] + dx * t1, a[1] + dz * t1],
  ];
}

export function clipPolylineToBounds(points, bounds) {
  const pieces = [];
  let active = null;
  for (let index = 0; index < points.length - 1; index += 1) {
    const clipped = clipSegment(points[index], points[index + 1], bounds);
    if (!clipped) {
      if (active?.length > 1) pieces.push(active);
      active = null;
      continue;
    }
    if (!active || Math.hypot(active[active.length - 1][0] - clipped[0][0], active[active.length - 1][1] - clipped[0][1]) > 1e-6) {
      if (active?.length > 1) pieces.push(active);
      active = [clipped[0], clipped[1]];
    } else {
      active.push(clipped[1]);
    }
  }
  if (active?.length > 1) pieces.push(active);
  return pieces;
}

export function buildWorldBlueprintCellJobs(blueprint, worldSettings = {}) {
  const bounds = getBlueprintWorldBounds(worldSettings);
  const cellSize = Math.max(1, Number(worldSettings.cellSize) || 256);
  const minCellX = Math.floor(bounds.minX / cellSize);
  const maxCellX = Math.floor((bounds.maxX - 1e-9) / cellSize);
  const minCellZ = Math.floor(bounds.minZ / cellSize);
  const maxCellZ = Math.floor((bounds.maxZ - 1e-9) / cellSize);
  const macro = blueprint.grid;
  const macroCellWidth = bounds.width / macro.cols;
  const macroCellDepth = bounds.depth / macro.rows;
  const jobs = [];

  for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
    for (let cellZ = minCellZ; cellZ <= maxCellZ; cellZ += 1) {
      const minX = Math.max(bounds.minX, cellX * cellSize);
      const maxX = Math.min(bounds.maxX, (cellX + 1) * cellSize);
      const minZ = Math.max(bounds.minZ, cellZ * cellSize);
      const maxZ = Math.min(bounds.maxZ, (cellZ + 1) * cellSize);
      const centerX = (minX + maxX) / 2;
      const centerZ = (minZ + maxZ) / 2;
      const col = Math.max(0, Math.min(macro.cols - 1, Math.floor((centerX - bounds.minX) / macroCellWidth)));
      const row = Math.max(0, Math.min(macro.rows - 1, Math.floor((bounds.maxZ - centerZ) / macroCellDepth)));
      const cellBounds = { minX, maxX, minZ, maxZ };
      jobs.push({
        cellKey: getCellKey(centerX, centerZ, cellSize),
        seed: hashWorldSeed(blueprint.worldSeed, `${cellX},${cellZ}`),
        biome: macro.cells[row][col],
        macroCell: [col, row],
        bounds: { min: [minX, 0, minZ], max: [maxX, 512, maxZ] },
        neighbors: {
          north: macro.cells[Math.max(0, row - 1)][col],
          east: macro.cells[row][Math.min(macro.cols - 1, col + 1)],
          south: macro.cells[Math.min(macro.rows - 1, row + 1)][col],
          west: macro.cells[row][Math.max(0, col - 1)],
        },
        settlements: blueprint.settlements.filter((item) => insideWorld(item.pos, cellBounds)),
        roads: blueprint.roads.map((road) => ({
          ...road,
          segments: clipPolylineToBounds(road.points, cellBounds),
        })).filter((road) => road.segments.length),
        rivers: blueprint.rivers.map((river) => ({
          ...river,
          segments: clipPolylineToBounds(river.points, cellBounds),
        })).filter((river) => river.segments.length),
      });
    }
  }
  return jobs;
}

function bezierRoadPoints(start, end, seed, bounds, samples = 16) {
  const dx = end[0] - start[0];
  const dz = end[1] - start[1];
  const side = (hashWorldSeed(seed, `${start[0]},${start[1]}:${end[0]},${end[1]}`) / 0xffffffff - 0.5) * Math.min(220, Math.hypot(dx, dz) * 0.22);
  const control = [
    Math.max(bounds.minX, Math.min(bounds.maxX, (start[0] + end[0]) / 2 - dz * side / Math.max(1, Math.hypot(dx, dz)))),
    Math.max(bounds.minZ, Math.min(bounds.maxZ, (start[1] + end[1]) / 2 + dx * side / Math.max(1, Math.hypot(dx, dz)))),
  ];
  return Array.from({ length: samples + 1 }, (_, index) => {
    const t = index / samples;
    const u = 1 - t;
    return [u * u * start[0] + 2 * u * t * control[0] + t * t * end[0], u * u * start[1] + 2 * u * t * control[1] + t * t * end[1]];
  });
}

export function resolveWorldBlueprintRoads(blueprint) {
  const settlements = new Map(blueprint.settlements.map((item) => [item.name, item.pos]));
  const origin = blueprint.grid.origin || [0, 0];
  const size = blueprint.grid.size || [4096, 4096];
  const bounds = {
    minX: origin[0] - size[0] / 2,
    maxX: origin[0] + size[0] / 2,
    minZ: origin[1] - size[1] / 2,
    maxZ: origin[1] + size[1] / 2,
  };
  return blueprint.roads.map((road) => ({
    ...road,
    points: bezierRoadPoints(settlements.get(road.from), settlements.get(road.to), blueprint.worldSeed, bounds),
  }));
}

export function createMockWorldBlueprint({ prompt = '', worldSettings = {}, seed = 12345 } = {}) {
  const bounds = getBlueprintWorldBounds(worldSettings);
  const cols = 16;
  const rows = 16;
  const lowerPrompt = String(prompt).toLowerCase();
  const cells = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x = (col + 0.5) / cols;
      const z = (row + 0.5) / rows;
      const coast = /coast|ocean|sea|biển|bờ biển/i.test(lowerPrompt) && row >= rows - 3;
      const biome = coast ? 'ocean'
        : /desert|sa mạc|cát/i.test(lowerPrompt) ? 'desert'
        : /snow|tuyết/i.test(lowerPrompt) && row < 3 ? 'snow'
        : Math.sin(x * Math.PI * 4 + seed * 0.001) + Math.cos(z * Math.PI * 3 - seed * 0.002) > 0.75 ? 'hills'
        : col > cols * 0.58 && row > rows * 0.3 && row < rows * 0.72 ? 'forest'
        : 'plains';
      cells.push(biome);
    }
  }
  const position = (u, v) => [bounds.minX + bounds.width * u, bounds.minZ + bounds.depth * v];
  const settlements = [
    { name: 'Northstead', pos: position(0.3, 0.22), size: 'small' },
    { name: 'Rivergate', pos: position(0.68, 0.55), size: 'medium' },
    { name: 'Eastport', pos: position(0.82, 0.76), size: 'small' },
  ];
  const riverX = bounds.minX + bounds.width * 0.48;
  const rivers = [{
    name: 'Bluewater River',
    points: Array.from({ length: 9 }, (_, index) => {
      const t = index / 8;
      return [riverX + Math.sin(t * Math.PI * 2 + seed * 0.01) * bounds.width * 0.08, bounds.minZ + bounds.depth * t];
    }),
    width: 18,
  }];
  const polygons = [
    { name: 'Western Plains', biome: 'plains', polygon: [position(0.02, 0.02), position(0.46, 0.02), position(0.46, 0.98), position(0.02, 0.98)] },
    { name: 'Eastern Woodland', biome: 'forest', polygon: [position(0.55, 0.1), position(0.98, 0.1), position(0.98, 0.9), position(0.55, 0.9)] },
  ];
  const raw = {
    blueprintId: `world_blueprint_${Number(seed) >>> 0}`,
    name: 'Generated World Blueprint',
    summary: `Offline macro layout for: ${String(prompt).trim().slice(0, 120)}`,
    worldSeed: Number(seed) >>> 0,
    grid: { cols, rows, cells },
    settlements,
    roads: [
      { from: 'Northstead', to: 'Rivergate', type: 'dirt' },
      { from: 'Rivergate', to: 'Eastport', type: 'stone' },
    ],
    rivers,
    regions: polygons,
  };
  const validated = validateWorldBlueprint(raw, { worldSettings });
  if (!validated.valid) throw new Error(validated.errors.join(' '));
  return validated.blueprint;
}
