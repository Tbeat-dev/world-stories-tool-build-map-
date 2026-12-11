import { getRegionIdsAt } from './regions.js';

/**
 * Non-destructive Zone → World migration preparation.
 * Phase 0 deliberately provides inspection and backup metadata only; it never
 * converts or mutates the supplied world.
 */

export const ZONE_WORLD_SCHEMA_VERSION = 1;
export const OPEN_WORLD_SCHEMA_VERSION = 2;
export const CURRENT_MAX_SCHEMA_VERSION = OPEN_WORLD_SCHEMA_VERSION;
export const DEFAULT_WORLD_CELL_SIZE = 256;
const MAX_TERRAIN_CELL_EXPANSION = 100_000;

export function getWorldSchemaVersion(worldData) {
  return Number.isInteger(worldData?.schemaVersion)
    ? worldData.schemaVersion
    : ZONE_WORLD_SCHEMA_VERSION;
}

export function getCellKey(x, z, cellSize = DEFAULT_WORLD_CELL_SIZE) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new TypeError('Tọa độ Cell phải là số hữu hạn.');
  }
  if (!Number.isFinite(cellSize) || cellSize <= 0) {
    throw new RangeError('cellSize phải là số hữu hạn lớn hơn 0.');
  }
  return `${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`;
}

function getPosition(record) {
  if (Array.isArray(record?.transform?.position)) return record.transform.position;
  if (Array.isArray(record?.position)) return record.position;
  return null;
}

function isInsideBounds(position, bounds) {
  return (
    Array.isArray(position) &&
    position.length === 3 &&
    bounds?.min?.length === 3 &&
    bounds?.max?.length === 3 &&
    position.every(Number.isFinite) &&
    position[0] >= bounds.min[0] && position[0] <= bounds.max[0] &&
    position[1] >= bounds.min[1] && position[1] <= bounds.max[1] &&
    position[2] >= bounds.min[2] && position[2] <= bounds.max[2]
  );
}

function boundsOverlapXZ(a, b) {
  return (
    Array.isArray(a?.min) && Array.isArray(a?.max) &&
    Array.isArray(b?.min) && Array.isArray(b?.max) &&
    [a.min[0], a.max[0], a.min[2], a.max[2], b.min[0], b.max[0], b.min[2], b.max[2]].every(Number.isFinite) &&
    a.min[0] < b.max[0] && a.max[0] > b.min[0] &&
    a.min[2] < b.max[2] && a.max[2] > b.min[2]
  );
}

function sourceFingerprint(worldData) {
  const text = JSON.stringify(worldData);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function getTerrainSize(terrain) {
  const direct = [terrain?.width, terrain?.depth];
  if (direct.every((value) => Number.isFinite(value) && value > 0)) return direct;
  const generated = terrain?.generator?.params?.size;
  if (Array.isArray(generated) && generated.length >= 2 && generated.every((value) => Number.isFinite(value) && value > 0)) {
    return generated.slice(0, 2);
  }
  return null;
}

/**
 * Read-only inventory of risks and projected cells for a legacy Zone world.
 * Nothing in `worldData` is modified; the returned report contains summaries.
 */
export function dryRunZoneWorldMigration(
  worldData,
  { cellSize = DEFAULT_WORLD_CELL_SIZE } = {}
) {
  if (!worldData || typeof worldData !== 'object' || Array.isArray(worldData)) {
    return { ok: false, readOnly: true, errors: ['Dữ liệu world phải là JSON object.'] };
  }
  if (!Number.isFinite(cellSize) || cellSize <= 0) {
    return { ok: false, readOnly: true, errors: ['cellSize phải là số hữu hạn lớn hơn 0.'] };
  }

  const schemaVersion = getWorldSchemaVersion(worldData);
  if (schemaVersion !== ZONE_WORLD_SCHEMA_VERSION) {
    return {
      ok: false,
      readOnly: true,
      schemaVersion,
      errors: [`Dry-run Zone chỉ hỗ trợ schemaVersion ${ZONE_WORLD_SCHEMA_VERSION}; nhận ${schemaVersion}.`],
    };
  }

  const zones = Array.isArray(worldData.zones) ? worldData.zones : [];
  const objects = Array.isArray(worldData.objects) ? worldData.objects : [];
  const assets = Array.isArray(worldData.assets) ? worldData.assets : [];
  const zoneById = new Map(zones.filter((zone) => zone?.zoneId).map((zone) => [zone.zoneId, zone]));
  const assetIds = new Set(assets.filter((asset) => asset?.assetId).map((asset) => asset.assetId));
  const objectById = new Map(objects.filter((obj) => obj?.objectId).map((obj) => [obj.objectId, obj]));

  const projectedCellKeys = new Set();
  const positionedRecords = [
    ...objects,
    ...(Array.isArray(worldData.lights) ? worldData.lights : []),
    ...(Array.isArray(worldData.spawnPoints) ? worldData.spawnPoints : []),
    ...(Array.isArray(worldData.terrains) ? worldData.terrains : []),
  ];
  for (const record of positionedRecords) {
    const position = getPosition(record);
    if (position && Number.isFinite(position[0]) && Number.isFinite(position[2])) {
      projectedCellKeys.add(getCellKey(position[0], position[2], cellSize));
    }
  }

  const objectsOutsideZones = objects.flatMap((obj) => {
    const position = getPosition(obj);
    if (!position || !position.every(Number.isFinite)) return [];
    if (zones.some((zone) => isInsideBounds(position, zone?.bounds))) return [];
    return [{ objectId: obj.objectId || null, name: obj.name || null, position: [...position], zoneId: obj.zoneId || null }];
  });

  const overlappingZones = [];
  for (let i = 0; i < zones.length; i += 1) {
    for (let j = i + 1; j < zones.length; j += 1) {
      if (boundsOverlapXZ(zones[i]?.bounds, zones[j]?.bounds)) {
        overlappingZones.push({ zoneIds: [zones[i].zoneId || null, zones[j].zoneId || null] });
      }
    }
  }

  const terrainRecords = [
    ...(Array.isArray(worldData.terrains) ? worldData.terrains : []),
    ...objects.filter((obj) => obj?.type === 'terrain' || obj?.generator?.type === 'terrain'),
  ];
  const terrainFootprintOverflow = [];
  for (const terrain of terrainRecords) {
    const size = getTerrainSize(terrain);
    const position = getPosition(terrain);
    if (!size || !position || !Number.isFinite(position[0]) || !Number.isFinite(position[2])) continue;
    const minCellX = Math.floor((position[0] - size[0] / 2) / cellSize);
    const maxCellX = Math.floor((position[0] + size[0] / 2) / cellSize);
    const minCellZ = Math.floor((position[2] - size[1] / 2) / cellSize);
    const maxCellZ = Math.floor((position[2] + size[1] / 2) / cellSize);
    const cellsWide = maxCellX - minCellX + 1;
    const cellsDeep = maxCellZ - minCellZ + 1;
    const cellsCovered = cellsWide * cellsDeep;
    if (!Number.isSafeInteger(cellsCovered) || cellsCovered > MAX_TERRAIN_CELL_EXPANSION) {
      terrainFootprintOverflow.push({
        terrainId: terrain.terrainId || terrain.objectId || null,
        estimatedCells: Number.isFinite(cellsCovered) ? cellsCovered : null,
      });
      continue;
    }
    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      for (let cellZ = minCellZ; cellZ <= maxCellZ; cellZ += 1) {
        projectedCellKeys.add(`${cellX},${cellZ}`);
      }
    }
  }
  const oversizedTerrains = terrainRecords.flatMap((terrain) => {
    const size = getTerrainSize(terrain);
    if (!size || (size[0] <= cellSize && size[1] <= cellSize)) return [];
    const position = getPosition(terrain);
    const cellsWide = position && Number.isFinite(position[0])
      ? Math.floor((position[0] + size[0] / 2) / cellSize) - Math.floor((position[0] - size[0] / 2) / cellSize) + 1
      : Math.ceil(size[0] / cellSize);
    const cellsDeep = position && Number.isFinite(position[2])
      ? Math.floor((position[2] + size[1] / 2) / cellSize) - Math.floor((position[2] - size[1] / 2) / cellSize) + 1
      : Math.ceil(size[1] / cellSize);
    return [{
      terrainId: terrain.terrainId || terrain.objectId || null,
      name: terrain.name || null,
      width: size[0],
      depth: size[1],
      cellsWide,
      cellsDeep,
      cellsCovered: cellsWide * cellsDeep,
    }];
  });

  const invalidReferences = [];
  for (const obj of objects) {
    if (!obj?.zoneId || !zoneById.has(obj.zoneId)) {
      invalidReferences.push({ kind: 'object-zone', id: obj?.objectId || null, reference: obj?.zoneId || null });
    }
    if (obj?.assetId && !assetIds.has(obj.assetId)) {
      invalidReferences.push({ kind: 'object-asset', id: obj.objectId || null, reference: obj.assetId });
    }
    if (obj?.parentId && !objectById.has(obj.parentId)) {
      invalidReferences.push({ kind: 'object-parent', id: obj.objectId || null, reference: obj.parentId });
    }
    const parent = obj?.parentId ? objectById.get(obj.parentId) : null;
    if (parent && obj.zoneId && parent.zoneId && parent.zoneId !== obj.zoneId) {
      invalidReferences.push({ kind: 'parent-zone-mismatch', id: obj.objectId || null, reference: parent.objectId });
    }
  }
  for (const [collection, kind, idKey] of [
    ['lights', 'light-zone', 'lightId'],
    ['spawnPoints', 'spawn-zone', 'spawnId'],
    ['triggers', 'trigger-zone', 'triggerId'],
    ['terrains', 'terrain-zone', 'terrainId'],
  ]) {
    for (const record of Array.isArray(worldData[collection]) ? worldData[collection] : []) {
      if (!record?.zoneId || !zoneById.has(record.zoneId)) {
        invalidReferences.push({ kind, id: record?.[idKey] || null, reference: record?.zoneId || null });
      }
    }
  }

  const risks = [];
  if (objectsOutsideZones.length) risks.push(`${objectsOutsideZones.length} Object nằm ngoài mọi Zone; cần tạo Region phù hợp hoặc để trống Region.`);
  if (overlappingZones.length) risks.push(`${overlappingZones.length} cặp Zone chồng lấn; cần xác định priority/blend cho Region.`);
  if (oversizedTerrains.length) risks.push(`${oversizedTerrains.length} Terrain lớn hơn Cell ${cellSize} m; cần giữ legacy cho đến khi Convert Terrain to Tiles.`);
  if (invalidReferences.length) risks.push(`${invalidReferences.length} tham chiếu bất thường cần rà soát trước khi di trú.`);
  if (terrainFootprintOverflow.length) risks.push(`${terrainFootprintOverflow.length} Terrain có phạm vi quá lớn để đếm Cell an toàn; cần kiểm tra thủ công.`);

  let fingerprint;
  try {
    fingerprint = sourceFingerprint(worldData);
  } catch {
    return { ok: false, readOnly: true, errors: ['Không thể tạo fingerprint cho dữ liệu world.'] };
  }

  return {
    ok: true,
    readOnly: true,
    converted: false,
    schemaVersion,
    cellSize,
    sourceFingerprint: fingerprint,
    counts: {
      zones: zones.length,
      objects: objects.length,
      projectedCells: projectedCellKeys.size,
      objectsOutsideZones: objectsOutsideZones.length,
      overlappingZonePairs: overlappingZones.length,
      oversizedTerrains: oversizedTerrains.length,
      invalidReferences: invalidReferences.length,
      terrainFootprintOverflow: terrainFootprintOverflow.length,
    },
    projectedCellKeys: [...projectedCellKeys].sort(),
    objectsOutsideZones,
    overlappingZones,
    oversizedTerrains,
    invalidReferences,
    terrainFootprintOverflow,
    risks,
  };
}

function nextUniqueId(prefix, reserved) {
  let index = 1;
  let id = `${prefix}${String(index).padStart(4, '0')}`;
  while (reserved.has(id)) {
    index += 1;
    id = `${prefix}${String(index).padStart(4, '0')}`;
  }
  reserved.add(id);
  return id;
}

/**
 * Create a separate schema v2 copy from a Zone world. The input is never
 * changed. This function does not write storage or replace the running world.
 */
export function migrateZoneWorldToV2(
  worldData,
  { cellSize = DEFAULT_WORLD_CELL_SIZE, worldSeed = 1 } = {}
) {
  const dryRun = dryRunZoneWorldMigration(worldData, { cellSize });
  if (!dryRun.ok) return { ok: false, errors: dryRun.errors, dryRun };

  let source;
  try {
    source = JSON.parse(JSON.stringify(worldData));
  } catch {
    return { ok: false, errors: ['Không thể sao chép an toàn dữ liệu Zone.'], dryRun };
  }

  const legacyZones = Array.isArray(source.zones) ? source.zones : [];
  const reservedIds = new Set([
    ...(source.assets || []).map((asset) => asset?.assetId).filter(Boolean),
    ...(source.objects || []).map((object) => object?.objectId).filter(Boolean),
    ...(source.materials || []).map((material) => material?.materialId).filter(Boolean),
    ...(source.prefabs || []).map((prefab) => prefab?.prefabId).filter(Boolean),
    ...(source.lights || []).map((light) => light?.lightId).filter(Boolean),
    ...(source.spawnPoints || []).map((spawn) => spawn?.spawnId).filter(Boolean),
    ...(source.triggers || []).map((trigger) => trigger?.triggerId).filter(Boolean),
    ...(source.terrains || []).map((terrain) => terrain?.terrainId).filter(Boolean),
  ]);
  const regionIdByLegacyZone = new Map();
  const regions = legacyZones.map((zone, index) => {
    const regionId = nextUniqueId('reg_migrated_', reservedIds);
    regionIdByLegacyZone.set(zone.zoneId, regionId);
    const min = zone.bounds?.min || [0, 0, 0];
    const max = zone.bounds?.max || [0, 0, 0];
    const metadata = zone.metadata && typeof zone.metadata === 'object' ? zone.metadata : {};
    return {
      regionId,
      name: typeof zone.name === 'string' && zone.name.trim() ? zone.name : `Region ${index + 1}`,
      shape: {
        type: 'polygon',
        points: [[min[0], min[2]], [max[0], min[2]], [max[0], max[2]], [min[0], max[2]]],
      },
      priority: Number.isFinite(metadata.priority) ? metadata.priority : 0,
      biome: typeof metadata.biome === 'string' ? metadata.biome : 'unknown',
      overrides: metadata.overrides && typeof metadata.overrides === 'object' ? metadata.overrides : {},
      gameplay: metadata.gameplay && typeof metadata.gameplay === 'object' ? metadata.gameplay : {},
      blend: Number.isFinite(metadata.blend) && metadata.blend >= 0 ? metadata.blend : 0,
      legacyZoneId: zone.zoneId,
      legacyMetadata: metadata,
    };
  });

  const layerId = reservedIds.has('layer_default')
    ? nextUniqueId('layer_migrated_', reservedIds)
    : 'layer_default';
  reservedIds.add(layerId);
  const layers = [{ layerId, name: 'Default', visible: true, locked: false }];
  const objects = (Array.isArray(source.objects) ? source.objects : []).map((object) => {
    const migrated = { ...(object || {}) };
    const position = getPosition(object);
    const legacyZoneId = object.legacyZoneId ?? object.zoneId ?? null;
    migrated.legacyZoneId = legacyZoneId;
    migrated.regionIds = position ? getRegionIdsAt(position, regions) : [];
    migrated.cellKey = position && Number.isFinite(position[0]) && Number.isFinite(position[2])
      ? getCellKey(position[0], position[2], cellSize)
      : null;
    migrated.layerId = layers.some((layer) => layer.layerId === object.layerId)
      ? object.layerId
      : layerId;
    delete migrated.zoneId;
    return migrated;
  });

  const cellIndex = {};
  for (const object of objects) {
    if (typeof object.cellKey !== 'string') continue;
    if (!cellIndex[object.cellKey]) {
      cellIndex[object.cellKey] = { objects: [], groups: [], bytes: 0, checksum: null, version: 1 };
    }
    const entry = cellIndex[object.cellKey];
    entry.objects.push(object.objectId);
    if (object.type === 'group' || object.type === 'building') entry.groups.push(object.objectId);
    entry.bytes += JSON.stringify(object).length;
  }

  const moveLegacyZoneRefs = (records) => (Array.isArray(records) ? records : []).map((record) => {
    const migrated = { ...record, legacyZoneId: record.legacyZoneId ?? record.zoneId ?? null };
    delete migrated.zoneId;
    return migrated;
  });
  const result = {
    ...source,
    schemaVersion: OPEN_WORLD_SCHEMA_VERSION,
    regions,
    layers,
    worldSettings: {
      ...(source.worldSettings || {}),
      worldSize: [4096, 4096],
      worldOrigin: [0, 0],
      loadRadiusCells: 2,
      streamBudgetMs: 4,
      memoryBudgetMB: 512,
      foliageInstanceLimit: 2_000_000,
      manualObjectLimit: 20_000,
      floatingOriginThreshold: 2_000,
      ...(source.worldSettings || {}),
      cellSize,
      worldSeed: Number.isInteger(worldSeed) ? worldSeed : 1,
      activeLayerId: layerId,
    },
    cellIndex,
    legacyZones,
    objects,
    lights: moveLegacyZoneRefs(source.lights),
    spawnPoints: moveLegacyZoneRefs(source.spawnPoints),
    triggers: moveLegacyZoneRefs(source.triggers),
    terrains: moveLegacyZoneRefs(source.terrains),
    terrainTileSets: Array.isArray(source.terrainTileSets) ? JSON.parse(JSON.stringify(source.terrainTileSets)) : [],
    instanceGroups: Array.isArray(source.instanceGroups) ? JSON.parse(JSON.stringify(source.instanceGroups)) : [],
    terrainMode: 'legacy',
  };
  delete result.zones;

  return {
    ok: true,
    data: result,
    dryRun,
    warnings: [...dryRun.risks],
    legacyZoneRegionMap: Object.fromEntries(regionIdByLegacyZone),
  };
}
