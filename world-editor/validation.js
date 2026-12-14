/**
 * Validation Module (Phase 4 + Phase 5 Catalog, PromptHistory & Smart Generate checks)
 * Enforces Data Integrity First across all Phase 1–5 entities.
 */

import { PROCEDURAL_OBJECT_TYPES, isProceduralType } from './state.js';
import { CURRENT_MAX_SCHEMA_VERSION, OPEN_WORLD_SCHEMA_VERSION, ZONE_WORLD_SCHEMA_VERSION, getCellKey } from './migration.js';
import { getRegionIdsAt, validateRegion } from './regions.js';
import { validateTerrainTileSet } from './terrainTiles.js';
import { validateInstanceGroup, instanceGroupPartitionKey, MAX_CELL_INSTANCE_COUNT } from './instanceGroups.js';
import { validateWorldBlueprint } from './ai/worldBlueprint.js';

export function isValidVec3(vec) {
  return (
    Array.isArray(vec) &&
    vec.length === 3 &&
    Number.isFinite(vec[0]) &&
    Number.isFinite(vec[1]) &&
    Number.isFinite(vec[2])
  );
}

export function validateTransform(transform, contextLabel = 'Transform') {
  const errors = [];
  if (!transform || typeof transform !== 'object') {
    errors.push(`${contextLabel}: thiếu object transform.`);
    return errors;
  }
  if (!isValidVec3(transform.position)) {
    errors.push(`${contextLabel}: position phải gồm 3 số hữu hạn.`);
  }
  if (!isValidVec3(transform.rotation)) {
    errors.push(`${contextLabel}: rotation phải gồm 3 số hữu hạn.`);
  }
  if (!isValidVec3(transform.scale)) {
    errors.push(`${contextLabel}: scale phải gồm 3 số hữu hạn.`);
  } else if (
    transform.scale[0] <= 0 ||
    transform.scale[1] <= 0 ||
    transform.scale[2] <= 0
  ) {
    errors.push(`${contextLabel}: mọi trục của scale phải lớn hơn 0.`);
  }
  return errors;
}

export function validateZoneBounds(bounds, contextLabel = 'Zone') {
  const errors = [];
  if (!bounds || typeof bounds !== 'object') {
    errors.push(`${contextLabel}: thiếu bounds.`);
    return errors;
  }
  if (!isValidVec3(bounds.min) || !isValidVec3(bounds.max)) {
    errors.push(`${contextLabel}: bounds min/max phải gồm 3 số hữu hạn.`);
    return errors;
  }
  if (
    bounds.min[0] >= bounds.max[0] ||
    bounds.min[1] >= bounds.max[1] ||
    bounds.min[2] >= bounds.max[2]
  ) {
    errors.push(`${contextLabel}: bounds.min phải nhỏ hơn bounds.max trên cả 3 trục.`);
  }
  return errors;
}

function validateWorldV2(worldSnapshot) {
  const errors = [];
  const warnings = [];
  if (!Number.isInteger(worldSnapshot.version) || worldSnapshot.version < 1) {
    errors.push(`Phiên bản world (version) không hợp lệ: ${worldSnapshot.version}`);
  }
  if (!worldSnapshot.worldSettings || typeof worldSnapshot.worldSettings !== 'object') {
    errors.push('World v2 thiếu worldSettings.');
  }
  const cellSize = worldSnapshot.worldSettings?.cellSize;
  if (!Number.isFinite(cellSize) || ![128, 256, 512].includes(cellSize)) {
    errors.push('worldSettings.cellSize phải là 128, 256 hoặc 512.');
  }
  const settings = worldSnapshot.worldSettings || {};
  const validatePair = (value, key, min, max) => {
    if (value === undefined) {
      warnings.push(`worldSettings.${key} thiếu; khi Load sẽ dùng mặc định Phase 9.`);
      return;
    }
    if (!Array.isArray(value) || value.length !== 2 || value.some((number) => !Number.isFinite(number) || number < min || number > max)) {
      errors.push(`worldSettings.${key} phải là cặp số trong [${min}, ${max}].`);
    }
  };
  validatePair(settings.worldSize, 'worldSize', 1, 32_000);
  validatePair(settings.worldOrigin, 'worldOrigin', -16_000, 16_000);
  if (settings.loadRadiusCells !== undefined && (!Number.isInteger(settings.loadRadiusCells) || settings.loadRadiusCells < 1 || settings.loadRadiusCells > 4)) {
    errors.push('worldSettings.loadRadiusCells phải là số nguyên từ 1 đến 4.');
  }
  if (settings.streamBudgetMs !== undefined && (!Number.isFinite(settings.streamBudgetMs) || settings.streamBudgetMs < 1 || settings.streamBudgetMs > 8)) {
    errors.push('worldSettings.streamBudgetMs phải từ 1 đến 8 ms.');
  }
  if (settings.memoryBudgetMB !== undefined && (!Number.isFinite(settings.memoryBudgetMB) || settings.memoryBudgetMB < 64 || settings.memoryBudgetMB > 8192)) {
    errors.push('worldSettings.memoryBudgetMB phải từ 64 đến 8192 MB.');
  }
  if (settings.foliageInstanceLimit !== undefined && (!Number.isInteger(settings.foliageInstanceLimit) || settings.foliageInstanceLimit < 1 || settings.foliageInstanceLimit > 2_000_000)) {
    errors.push('worldSettings.foliageInstanceLimit phải từ 1 đến 2.000.000.');
  }
  if (settings.manualObjectLimit !== undefined && (!Number.isInteger(settings.manualObjectLimit) || settings.manualObjectLimit < 1 || settings.manualObjectLimit > 20_000)) {
    errors.push('worldSettings.manualObjectLimit phải từ 1 đến 20.000.');
  }
  if (!Array.isArray(worldSnapshot.regions)) errors.push('World v2 thiếu mảng regions.');
  if (!Array.isArray(worldSnapshot.layers) || worldSnapshot.layers.length === 0) {
    errors.push('World v2 phải có ít nhất một Layer.');
  }
  if (!Array.isArray(worldSnapshot.assets)) errors.push('Thiếu danh sách assets hợp lệ.');
  if (!Array.isArray(worldSnapshot.objects)) errors.push('Thiếu danh sách objects hợp lệ.');
  if (worldSnapshot.legacyZones !== undefined && !Array.isArray(worldSnapshot.legacyZones)) {
    errors.push('legacyZones phải là mảng nếu được cung cấp.');
  }
  if (errors.length) return { valid: false, errors, warnings };

  const globalIds = new Map();
  const register = (id, kind) => {
    if (typeof id !== 'string' || !id.trim()) {
      errors.push(`${kind} thiếu ID hợp lệ.`);
      return false;
    }
    if (globalIds.has(id)) {
      errors.push(`Trùng ID "${id}" giữa ${kind} và ${globalIds.get(id)}.`);
      return false;
    }
    globalIds.set(id, kind);
    return true;
  };

  const regionMap = new Map();
  for (const region of worldSnapshot.regions) {
    if (!register(region?.regionId, 'Region')) continue;
    errors.push(...validateRegion(region));
    regionMap.set(region.regionId, region);
  }
  if (worldSnapshot.worldBlueprint !== undefined && worldSnapshot.worldBlueprint !== null) {
    const blueprintValidation = validateWorldBlueprint(worldSnapshot.worldBlueprint, { worldSettings: settings });
    errors.push(...blueprintValidation.errors.map((message) => `WorldBlueprint: ${message}`));
  }

  const layerMap = new Map();
  for (const layer of worldSnapshot.layers) {
    if (!register(layer?.layerId, 'Layer')) continue;
    if (typeof layer.name !== 'string' || !layer.name.trim()) errors.push(`Layer "${layer.layerId}" thiếu tên.`);
    if (typeof layer.visible !== 'boolean') errors.push(`Layer "${layer.layerId}" visible phải là boolean.`);
    if (typeof layer.locked !== 'boolean') errors.push(`Layer "${layer.layerId}" locked phải là boolean.`);
    layerMap.set(layer.layerId, layer);
  }
  if (worldSnapshot.terrainTileSets !== undefined && !Array.isArray(worldSnapshot.terrainTileSets)) {
    errors.push('terrainTileSets must be an array when provided.');
  }
  for (const tileSet of Array.isArray(worldSnapshot.terrainTileSets) ? worldSnapshot.terrainTileSets : []) {
    if (register(tileSet?.terrainSetId, 'Terrain Tile Set')) {
      errors.push(...validateTerrainTileSet(tileSet).errors.map((message) => `${tileSet.terrainSetId}: ${message}`));
    }
  }
  if (worldSnapshot.worldSettings?.activeLayerId && !layerMap.has(worldSnapshot.worldSettings.activeLayerId)) {
    errors.push(`worldSettings.activeLayerId tham chiếu Layer không tồn tại: "${worldSnapshot.worldSettings.activeLayerId}".`);
  }

  const assetMap = new Map();
  for (const asset of worldSnapshot.assets) {
    if (!register(asset?.assetId, 'Asset')) continue;
    if (typeof asset.name !== 'string' || !asset.name.trim()) errors.push(`Asset "${asset.assetId}" thiếu name.`);
    if (typeof asset.path !== 'string' || !asset.path.trim()) errors.push(`Asset "${asset.assetId}" thiếu path.`);
    if (asset.status !== undefined && !['ok', 'missing'].includes(asset.status)) errors.push(`Asset "${asset.assetId}" có status không hợp lệ.`);
    assetMap.set(asset.assetId, asset);
  }

  const materialMap = new Map();
  for (const material of worldSnapshot.materials || []) {
    if (!register(material?.materialId, 'Material')) continue;
    materialMap.set(material.materialId, material);
    if (material.assetId) materialMap.set(material.assetId, material);
  }
  for (const asset of worldSnapshot.assets || []) {
    if (asset?.type === 'material') {
      materialMap.set(asset.assetId, asset);
      if (asset.materialId) materialMap.set(asset.materialId, asset);
    }
  }

  const objectMap = new Map();
  for (const object of worldSnapshot.objects) {
    if (!register(object?.objectId, object?.type || 'Object')) continue;
    objectMap.set(object.objectId, object);
  }
  const groupIds = new Set();
  const instancePartitions = new Set();
  const instanceIds = new Set();
  const foliageByCell = new Map();
  let foliageInstanceCount = 0;
  for (const group of Array.isArray(worldSnapshot.instanceGroups) ? worldSnapshot.instanceGroups : []) {
    const shape = validateInstanceGroup(group);
    errors.push(...shape.errors.map((message) => `${group?.groupId || 'Instance Group'}: ${message}`));
    if (!group || typeof group !== 'object') continue;
    if (groupIds.has(group.groupId)) errors.push(`Duplicate Instance Group ID "${group.groupId}".`);
    groupIds.add(group.groupId);
    const partitionKey = instanceGroupPartitionKey(group);
    if (instancePartitions.has(partitionKey)) errors.push(`Duplicate Instance Group partition "${partitionKey}".`);
    instancePartitions.add(partitionKey);
    if (!assetMap.has(group.assetId)) errors.push(`Instance Group "${group.groupId}" references unknown Asset "${group.assetId}".`);
    if (!layerMap.has(group.layerId)) errors.push(`Instance Group "${group.groupId}" references unknown Layer "${group.layerId}".`);
    const transformData = group.transforms || [];
    const idData = group.instanceIds || [];
    for (let index = 0; index < Math.min(idData.length, Math.floor(transformData.length / 8)); index += 1) {
      const instanceId = Number(idData[index]);
      if (instanceIds.has(instanceId)) errors.push(`Duplicate foliage instance ID ${instanceId}.`);
      instanceIds.add(instanceId);
      const worldX = Number(transformData[index * 8]);
      const worldZ = Number(transformData[index * 8 + 2]);
      if (Number.isFinite(worldX) && Number.isFinite(worldZ) && getCellKey(worldX, worldZ, cellSize) !== group.cellKey) {
        errors.push(`Instance Group "${group.groupId}" has an instance outside anchor Cell ${group.cellKey}.`);
      }
    }
    foliageInstanceCount += Number(group.count) || 0;
    foliageByCell.set(group.cellKey, (foliageByCell.get(group.cellKey) || 0) + (Number(group.count) || 0));
  }
  for (const [cellKey, count] of foliageByCell) {
    if (count > MAX_CELL_INSTANCE_COUNT) errors.push(`Cell ${cellKey} foliage count ${count} exceeds limit ${MAX_CELL_INSTANCE_COUNT}.`);
  }
  if (foliageInstanceCount > (settings.foliageInstanceLimit ?? 2_000_000)) {
    errors.push(`World foliage count ${foliageInstanceCount} exceeds limit ${settings.foliageInstanceLimit ?? 2_000_000}.`);
  }
  const manualObjectCount = worldSnapshot.objects.filter((object) => !object.generatedBy && !object.metadata?.generatedBy).length;
  if (Number.isInteger(settings.manualObjectLimit) && manualObjectCount > settings.manualObjectLimit) {
    warnings.push(`World có ${manualObjectCount} Object thủ công, vượt giới hạn mới ${settings.manualObjectLimit}; dữ liệu hiện có vẫn được giữ.`);
  }
  for (const [objectId, object] of objectMap) {
    const objectType = object.type ?? 'object';
    const isContainer = objectType === 'group' || objectType === 'building';
    const isProcedural = isProceduralType(objectType) || Boolean(object.generator);
    if (!['object', 'group', 'building', ...PROCEDURAL_OBJECT_TYPES].includes(objectType)) {
      errors.push(`Object "${objectId}" có type không hợp lệ: "${objectType}".`);
    }
    if (typeof object.name !== 'string' || !object.name.trim()) errors.push(`Object "${objectId}" có tên rỗng.`);
    errors.push(...validateTransform(object.transform, `Object "${objectId}"`));
    if (isContainer || isProcedural) {
      if (object.assetId !== null && object.assetId !== undefined) errors.push(`Object "${objectId}" dạng ${objectType} phải có assetId = null.`);
    } else if (typeof object.assetId !== 'string' || !assetMap.has(object.assetId)) {
      errors.push(`Object "${objectId}" tham chiếu assetId không tồn tại: "${object.assetId}".`);
    }
    if (typeof object.cellKey !== 'string' || !isValidVec3(object.transform?.position)) {
      errors.push(`Object "${objectId}" thiếu cellKey hoặc position hợp lệ.`);
    } else if (cellSize > 0 && object.cellKey !== getCellKey(object.transform.position[0], object.transform.position[2], cellSize)) {
      errors.push(`Object "${objectId}" có cellKey không khớp vị trí.`);
    }
    if (typeof object.layerId !== 'string' || !layerMap.has(object.layerId)) {
      errors.push(`Object "${objectId}" tham chiếu layerId không tồn tại: "${object.layerId}".`);
    }
    if (!Array.isArray(object.regionIds) || object.regionIds.some((regionId) => !regionMap.has(regionId))) {
      errors.push(`Object "${objectId}" có regionIds không hợp lệ.`);
    } else if (isValidVec3(object.transform?.position)) {
      const expected = getRegionIdsAt(object.transform.position, worldSnapshot.regions);
      if (JSON.stringify(object.regionIds) !== JSON.stringify(expected)) {
        errors.push(`Object "${objectId}" có regionIds không khớp truy vấn không gian.`);
      }
    }
    if (object.legacyZoneId !== undefined && object.legacyZoneId !== null && typeof object.legacyZoneId !== 'string') {
      errors.push(`Object "${objectId}" có legacyZoneId không hợp lệ.`);
    }
    if (object.materialRef && !materialMap.has(object.materialRef)) errors.push(`Object "${objectId}" tham chiếu material không tồn tại.`);
    if (object.materialSlots && typeof object.materialSlots === 'object') {
      for (const [slotIdx, matId] of Object.entries(object.materialSlots)) {
        if (matId && !materialMap.has(matId)) errors.push(`Object "${objectId}" materialSlots[${slotIdx}] tham chiếu material không tồn tại: "${matId}".`);
      }
    }
    if (object.generator?.type === 'ground' && object.generator?.params?.materialId && !materialMap.has(object.generator.params.materialId)) {
      errors.push(`Ground "${objectId}" tham chiếu material không tồn tại: "${object.generator.params.materialId}".`);
    }
    if (object.parentId !== null && object.parentId !== undefined) {
      if (!objectMap.has(object.parentId)) errors.push(`Object "${objectId}" có parentId không tồn tại: "${object.parentId}".`);
      else if (object.parentId === objectId) errors.push(`Object "${objectId}" không thể làm parent của chính nó.`);
    }
    if (typeof object.visible !== 'boolean') errors.push(`Object "${objectId}" visible phải là boolean.`);
    if (object.locked !== undefined && typeof object.locked !== 'boolean') errors.push(`Object "${objectId}" locked phải là boolean.`);
    if (object.order !== undefined && (!Number.isFinite(object.order))) errors.push(`Object "${objectId}" order phải là số hữu hạn.`);
    if (object.metadata !== undefined && (!object.metadata || typeof object.metadata !== 'object' || Array.isArray(object.metadata))) {
      errors.push(`Object "${objectId}" có metadata không hợp lệ.`);
    }
  }

  // Parent/child may span semantic Regions. Only graph validity is enforced.
  const colors = new Map();
  for (const objectId of objectMap.keys()) {
    if (colors.get(objectId) === 2) continue;
    const chain = [];
    let currentId = objectId;
    while (currentId && objectMap.has(currentId)) {
      const color = colors.get(currentId) || 0;
      if (color === 2) break;
      if (color === 1) {
        errors.push(`Phát hiện vòng lặp parent trong World v2 tại "${currentId}".`);
        break;
      }
      colors.set(currentId, 1);
      chain.push(currentId);
      currentId = objectMap.get(currentId).parentId;
    }
    for (const id of chain) colors.set(id, 2);
  }

  const cellIndex = worldSnapshot.cellIndex;
  if (!cellIndex || typeof cellIndex !== 'object' || Array.isArray(cellIndex)) {
    errors.push('World v2 thiếu cellIndex hợp lệ.');
  } else {
    const indexedObjects = new Map();
    const indexedInstanceGroups = new Map();
    for (const [cellKey, entry] of Object.entries(cellIndex)) {
      if (!entry || typeof entry !== 'object' || !Array.isArray(entry.objects)) {
        errors.push(`Cell "${cellKey}" có entry không hợp lệ.`);
        continue;
      }
      for (const objectId of entry.objects) {
        if (indexedObjects.has(objectId)) errors.push(`Object "${objectId}" xuất hiện nhiều lần trong cellIndex.`);
        indexedObjects.set(objectId, cellKey);
        const object = objectMap.get(objectId);
        if (!object) errors.push(`Cell "${cellKey}" tham chiếu Object không tồn tại: "${objectId}".`);
        else if (object.cellKey !== cellKey) errors.push(`CellIndex của Object "${objectId}" không khớp cellKey.`);
      }
      const expectedGroups = entry.objects.filter((id) => ['group', 'building'].includes(objectMap.get(id)?.type));
      if (!Array.isArray(entry.groups) || JSON.stringify([...entry.groups].sort()) !== JSON.stringify([...expectedGroups].sort())) {
        errors.push(`Cell "${cellKey}" có groups không khớp objects.`);
      }
      const expectedInstanceGroups = (Array.isArray(worldSnapshot.instanceGroups) ? worldSnapshot.instanceGroups : [])
        .filter((group) => group.cellKey === cellKey)
        .map((group) => group.groupId)
        .sort();
      const indexedGroupIds = Array.isArray(entry.instanceGroups) ? entry.instanceGroups : [];
      for (const groupId of indexedGroupIds) {
        if (indexedInstanceGroups.has(groupId)) errors.push(`Instance Group "${groupId}" appears more than once in cellIndex.`);
        indexedInstanceGroups.set(groupId, cellKey);
      }
      if (JSON.stringify([...indexedGroupIds].sort()) !== JSON.stringify(expectedInstanceGroups)) {
        errors.push(`Cell "${cellKey}" instanceGroups do not match the world groups.`);
      }
      if (!Number.isInteger(entry.version) || entry.version < 1) errors.push(`Cell "${cellKey}" có version không hợp lệ.`);
    }
    for (const object of worldSnapshot.objects) {
      if (indexedObjects.get(object.objectId) !== object.cellKey) {
        errors.push(`Object "${object.objectId}" thiếu hoặc lệch trong cellIndex.`);
      }
    }
    for (const group of Array.isArray(worldSnapshot.instanceGroups) ? worldSnapshot.instanceGroups : []) {
      if (indexedInstanceGroups.get(group.groupId) !== group.cellKey) errors.push(`Instance Group "${group.groupId}" is missing or indexed in the wrong Cell.`);
    }
  }

  if (worldSnapshot.promptHistory !== undefined && !Array.isArray(worldSnapshot.promptHistory)) errors.push('promptHistory phải là một mảng hợp lệ.');
  validateCameraBookmarks(worldSnapshot.cameraBookmarks, errors);
  if (worldSnapshot.environment !== undefined && worldSnapshot.environment !== null &&
      (typeof worldSnapshot.environment !== 'object' || Array.isArray(worldSnapshot.environment))) {
    errors.push('environment phải là một object hợp lệ.');
  }
  validateEnvironmentBlock(worldSnapshot.environment, {
    assetMap,
    materialMap,
    lightMap: new Map(),
    objectMap,
    regionMap,
  }, errors);
  validatePbrReferences(worldSnapshot, assetMap, materialMap, errors);
  return { valid: errors.length === 0, errors, warnings };
}

function validateEnvironmentBlock(environment, { assetMap, materialMap, lightMap, objectMap, regionMap }, errors) {
  if (!environment || typeof environment !== 'object' || Array.isArray(environment)) return;
  const checkRange = (value, min, max, label) => {
    if (value !== undefined && (!Number.isFinite(value) || value < min || value > max)) {
      errors.push(`environment.${label} phải nằm trong [${min}, ${max}].`);
    }
  };
  if (environment.timeOfDayHours !== undefined) checkRange(environment.timeOfDayHours, 0, 24, 'timeOfDayHours');
  if (environment.timeOfDayHours === 24) errors.push('environment.timeOfDayHours phải nhỏ hơn 24.');
  if (environment.quality !== undefined && !['auto', 'low', 'medium', 'high', 'ultra'].includes(environment.quality)) {
    errors.push('environment.quality không hợp lệ.');
  }
  if (environment.look !== undefined && !['stylized_forest_day', 'golden_hour', 'overcast', 'foggy_morning', 'dusk', 'night_moon', 'desert_noon', 'snow_day'].includes(environment.look)) {
    errors.push('environment.look không hợp lệ.');
  }

  const sky = environment.sky;
  if (sky && typeof sky === 'object') {
    if (sky.mode !== undefined && !['procedural', 'gradient', 'hdri', 'panorama', 'cubemap'].includes(sky.mode)) errors.push('environment.sky.mode không hợp lệ.');
    if (sky.style !== undefined && !['physical', 'stylized', 'gradient', 'panorama'].includes(sky.style)) errors.push('environment.sky.style không hợp lệ.');
    checkRange(sky.sunElevation, -90, 90, 'sky.sunElevation');
    checkRange(sky.sunAzimuth, 0, 360, 'sky.sunAzimuth');
    checkRange(sky.turbidity, 1, 20, 'sky.turbidity');
    checkRange(sky.rayleigh, 0, 4, 'sky.rayleigh');
    if (sky.hdriAssetId && !assetMap.has(sky.hdriAssetId)) errors.push(`environment.sky.hdriAssetId không tồn tại: "${sky.hdriAssetId}".`);
    if (sky.textureAssetId && (!assetMap.has(sky.textureAssetId) || !['texture', 'hdr'].includes(assetMap.get(sky.textureAssetId).type))) errors.push(`environment.sky.textureAssetId phải tham chiếu Asset texture/HDR hợp lệ: "${sky.textureAssetId}".`);
    if (sky.mode === 'panorama' && !sky.textureAssetId) errors.push('environment.sky.panorama cần textureAssetId.');
    if (sky.mode === 'panorama' && assetMap.get(sky.textureAssetId)?.usage && assetMap.get(sky.textureAssetId).usage !== 'Panorama (bầu trời)') errors.push('Sky panorama chỉ nhận texture có usage Panorama (bầu trời).');
    if (sky.textureHash !== undefined && sky.textureHash !== null && (typeof sky.textureHash !== 'string' || !/^[a-f0-9]{64}$/i.test(sky.textureHash))) errors.push('environment.sky.textureHash phải là SHA-256 hợp lệ.');
    if (sky.textureHash && sky.textureAssetId && assetMap.get(sky.textureAssetId)?.hash !== sky.textureHash) errors.push('environment.sky.textureHash không khớp Asset được gán.');
    if (sky.mode === 'hdri' && sky.hdriAssetId && assetMap.get(sky.hdriAssetId)?.type !== 'hdr') errors.push('environment.sky.hdriAssetId phải tham chiếu Asset HDR.');
    checkRange(sky.rotation, -360, 360, 'sky.rotation');
    checkRange(sky.exposure, 0, 5, 'sky.exposure');
  }
  if (environment.fog && typeof environment.fog === 'object') {
    if (environment.fog.mode !== undefined && !['none', 'exp2', 'height'].includes(environment.fog.mode)) errors.push('environment.fog.mode không hợp lệ.');
    checkRange(environment.fog.density, 0, 0.05, 'fog.density');
  }
  if (environment.renderer && typeof environment.renderer === 'object') {
    if (environment.renderer.toneMapping !== undefined && !['ACES', 'Neutral', 'Reinhard', 'Off'].includes(environment.renderer.toneMapping)) errors.push('environment.renderer.toneMapping không hợp lệ.');
    checkRange(environment.renderer.exposure, 0.1, 3, 'renderer.exposure');
    checkRange(environment.renderer.pixelRatioCap, 1, 2, 'renderer.pixelRatioCap');
  }

  // Phase 7B: time
  if (environment.time !== undefined && environment.time !== null) {
    const t = environment.time;
    if (typeof t !== 'object' || Array.isArray(t)) {
      errors.push('environment.time phải là object hợp lệ.');
    } else {
      if (t.mode !== undefined && !['astronomical', 'artistic', 'manual'].includes(t.mode)) {
        errors.push('environment.time.mode không hợp lệ.');
      }
      if (t.timeOfDay !== undefined) {
        if (!Number.isFinite(t.timeOfDay) || t.timeOfDay < 0 || t.timeOfDay >= 24) {
          errors.push('environment.time.timeOfDay phải nằm trong [0, 24).');
        }
      }
      if (t.dayOfYear !== undefined) checkRange(t.dayOfYear, 1, 366, 'time.dayOfYear');
      if (t.latitude !== undefined) checkRange(t.latitude, -90, 90, 'time.latitude');
      if (t.northOffset !== undefined && !Number.isFinite(t.northOffset)) errors.push('environment.time.northOffset không hợp lệ.');
      if (t.dayLengthSec !== undefined && (!Number.isFinite(t.dayLengthSec) || t.dayLengthSec <= 0)) {
        errors.push('environment.time.dayLengthSec phải lớn hơn 0.');
      }
      if (t.speed !== undefined && (!Number.isFinite(t.speed) || t.speed < 0)) {
        errors.push('environment.time.speed phải >= 0.');
      }
      if (t.playing !== undefined && typeof t.playing !== 'boolean') {
        errors.push('environment.time.playing phải là boolean.');
      }
    }
  }

  // Phase 7B: celestial
  if (environment.celestial !== undefined && environment.celestial !== null) {
    const cel = environment.celestial;
    if (typeof cel !== 'object' || Array.isArray(cel)) {
      errors.push('environment.celestial phải là object hợp lệ.');
    } else {
      if (cel.moon && typeof cel.moon === 'object') {
        if (cel.moon.phaseMode !== undefined && !['auto', 'manual'].includes(cel.moon.phaseMode)) {
          errors.push('environment.celestial.moon.phaseMode không hợp lệ.');
        }
        checkRange(cel.moon.phase, 0, 1, 'celestial.moon.phase');
        if (cel.moon.textureAssetId) {
          const asset = assetMap.get(cel.moon.textureAssetId);
          if (!asset || asset.type !== 'texture') {
            errors.push(`environment.celestial.moon.textureAssetId phải tham chiếu Asset texture hợp lệ: "${cel.moon.textureAssetId}".`);
          }
        }
      }
      if (cel.stars && typeof cel.stars === 'object') {
        checkRange(cel.stars.density, 0, 3, 'celestial.stars.density');
        checkRange(cel.stars.brightness, 0, 3, 'celestial.stars.brightness');
        if (cel.stars.milkyWayAssetId) {
          const asset = assetMap.get(cel.stars.milkyWayAssetId);
          if (!asset || asset.type !== 'texture') {
            errors.push(`environment.celestial.stars.milkyWayAssetId phải tham chiếu Asset texture hợp lệ: "${cel.stars.milkyWayAssetId}".`);
          }
        }
      }
    }
  }

  // Phase 7B: tod curves
  if (environment.tod !== undefined && environment.tod !== null) {
    const tod = environment.tod;
    if (typeof tod !== 'object' || Array.isArray(tod)) {
      errors.push('environment.tod phải là object hợp lệ.');
    } else {
      if (tod.interp !== undefined && !['linear', 'smoothstep', 'catmull-rom'].includes(tod.interp)) {
        errors.push('environment.tod.interp không hợp lệ.');
      }
      if (tod.curves !== undefined) {
        if (!tod.curves || typeof tod.curves !== 'object' || Array.isArray(tod.curves)) {
          errors.push('environment.tod.curves phải là object.');
        } else {
          for (const [ch, pts] of Object.entries(tod.curves)) {
            if (!Array.isArray(pts)) {
              errors.push(`environment.tod.curves.${ch} phải là mảng.`);
              continue;
            }
            let prevT = -Infinity;
            for (const pt of pts) {
              if (!pt || !Number.isFinite(pt.t) || pt.t < 0 || pt.t > 24) {
                errors.push(`environment.tod.curves.${ch} có điểm t ngoài [0, 24].`);
                break;
              }
              if (pt.t < prevT) {
                errors.push(`environment.tod.curves.${ch} không được sắp xếp tăng dần theo t.`);
                break;
              }
              prevT = pt.t;
            }
            if (pts.length >= 2 && pts[0].t === 0 && pts[pts.length - 1].t === 24) {
              const v0 = pts[0].v;
              const v24 = pts[pts.length - 1].v;
              const match = typeof v0 === 'string' && typeof v24 === 'string'
                ? v0.trim().toLowerCase() === v24.trim().toLowerCase()
                : Number.isFinite(v0) && Number.isFinite(v24) && Math.abs(v0 - v24) < 1e-6;
              if (!match) {
                errors.push(`environment.tod.curves.${ch} không khép vòng tuần hoàn (t=0 khác t=24).`);
              }
            }
          }
        }
      }
    }
  }

  // Phase 7B: weather
  if (environment.weather !== undefined && environment.weather !== null) {
    const w = environment.weather;
    if (typeof w !== 'object' || Array.isArray(w)) {
      errors.push('environment.weather phải là object hợp lệ.');
    } else {
      checkRange(w.cloudCoverage, 0, 1, 'weather.cloudCoverage');
      checkRange(w.sunOcclusion, 0, 1, 'weather.sunOcclusion');
      checkRange(w.fogBoost, 0, 1, 'weather.fogBoost');
    }
  }

  // Phase 7B: bindings
  if (environment.bindings !== undefined && environment.bindings !== null) {
    if (!Array.isArray(environment.bindings)) {
      errors.push('environment.bindings phải là mảng.');
    } else {
      for (let i = 0; i < environment.bindings.length; i += 1) {
        const b = environment.bindings[i];
        if (!b || typeof b !== 'object') {
          errors.push(`environment.bindings[${i}] không hợp lệ.`);
          continue;
        }
        if (!['light', 'object', 'material', 'audio', 'region'].includes(b.targetType)) {
          errors.push(`environment.bindings[${i}].targetType không hợp lệ: "${b.targetType}".`);
          continue;
        }
        if (typeof b.targetId !== 'string' || !b.targetId.trim()) {
          errors.push(`environment.bindings[${i}].targetId bị rỗng.`);
          continue;
        }
        if (b.targetType === 'light' && !lightMap.has(b.targetId)) {
          errors.push(`environment.bindings[${i}] tham chiếu Light không tồn tại: "${b.targetId}".`);
        } else if ((b.targetType === 'object' || b.targetType === 'audio') && !objectMap.has(b.targetId)) {
          errors.push(`environment.bindings[${i}] tham chiếu Object không tồn tại: "${b.targetId}".`);
        } else if (b.targetType === 'material' && !materialMap.has(b.targetId)) {
          errors.push(`environment.bindings[${i}] tham chiếu Material không tồn tại: "${b.targetId}".`);
        } else if (b.targetType === 'region' && !regionMap.has(b.targetId)) {
          errors.push(`environment.bindings[${i}] tham chiếu Region không tồn tại: "${b.targetId}".`);
        }
      }
    }
  }
}

function validateCameraBookmarks(bookmarks, errors) {
  if (bookmarks === undefined || bookmarks === null) return;
  if (!Array.isArray(bookmarks)) {
    errors.push('cameraBookmarks phải là một mảng hợp lệ.');
    return;
  }
  const seenIds = new Set();
  for (let i = 0; i < bookmarks.length; i += 1) {
    const bm = bookmarks[i];
    if (!bm || typeof bm !== 'object' || Array.isArray(bm)) {
      errors.push(`cameraBookmarks[${i}] không hợp lệ.`);
      continue;
    }
    if (typeof bm.bookmarkId !== 'string' || !bm.bookmarkId.trim()) {
      errors.push(`cameraBookmarks[${i}] thiếu bookmarkId hợp lệ.`);
    } else if (seenIds.has(bm.bookmarkId)) {
      errors.push(`Trùng bookmarkId "${bm.bookmarkId}".`);
    } else {
      seenIds.add(bm.bookmarkId);
    }
    if (typeof bm.name !== 'string' || !bm.name.trim()) {
      errors.push(`cameraBookmarks[${i}] thiếu tên.`);
    }
    if (!isValidVec3(bm.position) || !isValidVec3(bm.target)) {
      errors.push(`cameraBookmarks[${i}] position và target phải là Vec3 hữu hạn.`);
    }
  }
}

function validatePbrReferences(worldSnapshot, assetMap, materialMap, errors) {
  const hasMat = (id) => Boolean(id && materialMap.has(id));
  const checkMapsObj = (maps, ownerLabel) => {
    if (!maps || typeof maps !== 'object') return;
    for (const [slot, ref] of Object.entries(maps)) {
      if (!ref?.textureAssetId) continue;
      const tex = assetMap.get(ref.textureAssetId);
      if (!tex || tex.type !== 'texture') {
        errors.push(`${ownerLabel} map "${slot}" tham chiếu Texture không tồn tại: "${ref.textureAssetId}".`);
      }
    }
  };
  for (const mat of worldSnapshot.materials || []) {
    checkMapsObj(mat?.maps, `Material "${mat?.materialId}"`);
  }
  for (const asset of worldSnapshot.assets || []) {
    if (asset?.type === 'material') {
      checkMapsObj(asset.materialParams?.maps, `Material Asset "${asset.assetId}"`);
    }
    if (Array.isArray(asset?.materialSlots)) {
      for (const slot of asset.materialSlots) {
        const refId = slot?.materialId || slot?.materialAssetId;
        if (refId && !hasMat(refId)) {
          errors.push(`Asset "${asset.assetId}" slot[${slot.slotIndex}] tham chiếu Material không tồn tại: "${refId}".`);
        }
      }
    }
  }
  for (const tr of worldSnapshot.terrains || []) {
    if (tr?.materialRef && !hasMat(tr.materialRef)) {
      errors.push(`Terrain "${tr.terrainId}" tham chiếu Material không tồn tại: "${tr.materialRef}".`);
    }
    if (tr?.splatTextureAssetId && !assetMap.has(tr.splatTextureAssetId)) {
      errors.push(`Terrain "${tr.terrainId}" tham chiếu splatTextureAssetId không tồn tại: "${tr.splatTextureAssetId}".`);
    }
    if (Array.isArray(tr?.layers)) {
      if (tr.layers.length > 4) errors.push(`Terrain "${tr.terrainId}" vượt quá tối đa 4 layer blend.`);
      for (const layer of tr.layers) {
        if (layer?.materialId && !hasMat(layer.materialId)) {
          errors.push(`Terrain "${tr.terrainId}" layer tham chiếu Material không tồn tại: "${layer.materialId}".`);
        }
      }
    }
  }
  for (const ts of worldSnapshot.terrainTileSets || []) {
    if (ts?.materialRef && !hasMat(ts.materialRef)) {
      errors.push(`TerrainTileSet "${ts.terrainSetId}" tham chiếu Material không tồn tại: "${ts.materialRef}".`);
    }
    if (Array.isArray(ts?.layers)) {
      if (ts.layers.length > 4) errors.push(`TerrainTileSet "${ts.terrainSetId}" vượt quá tối đa 4 layer blend.`);
      for (const layer of ts.layers) {
        if (layer?.materialId && !hasMat(layer.materialId)) {
          errors.push(`TerrainTileSet "${ts.terrainSetId}" layer tham chiếu Material không tồn tại: "${layer.materialId}".`);
        }
      }
    }
  }
}

export function validateWorld(worldSnapshot) {
  const errors = [];
  const warnings = [];

  if (!worldSnapshot || typeof worldSnapshot !== 'object') {
    return {
      valid: false,
      errors: ['Dữ liệu world không phải là JSON object hợp lệ.'],
      warnings,
    };
  }

  if (!Number.isInteger(worldSnapshot.version) || worldSnapshot.version < 1) {
    errors.push(`Phiên bản world (version) không hợp lệ: ${worldSnapshot.version}`);
  }
  if (Number.isInteger(worldSnapshot.schemaVersion) && worldSnapshot.schemaVersion > CURRENT_MAX_SCHEMA_VERSION) {
    errors.push(
      `schemaVersion ${worldSnapshot.schemaVersion} mới hơn phiên bản tối đa được hỗ trợ (${CURRENT_MAX_SCHEMA_VERSION}).`
    );
    return { valid: false, errors, warnings };
  }
  if (worldSnapshot.schemaVersion === OPEN_WORLD_SCHEMA_VERSION) {
    return validateWorldV2(worldSnapshot);
  }
  if (
    worldSnapshot.schemaVersion !== undefined &&
    worldSnapshot.schemaVersion !== ZONE_WORLD_SCHEMA_VERSION
  ) {
    errors.push(
      `schemaVersion không được hỗ trợ trong Zone validator: ${worldSnapshot.schemaVersion}.`
    );
  }

  if (!Array.isArray(worldSnapshot.assets)) {
    errors.push('Thiếu danh sách assets hợp lệ.');
  }
  if (!Array.isArray(worldSnapshot.objects)) {
    errors.push('Thiếu danh sách objects hợp lệ.');
  }

  const isPhase2OrAbove = (worldSnapshot.version ?? 1) >= 2;
  const isPhase4OrAbove = (worldSnapshot.version ?? 1) >= 4;
  if (isPhase2OrAbove) {
    if (!Array.isArray(worldSnapshot.zones) || worldSnapshot.zones.length === 0) {
      errors.push('World phải có ít nhất 1 Zone.');
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  const globalIdMap = new Map();
  const registerGlobalId = (id, kind) => {
    if (globalIdMap.has(id)) {
      errors.push(`Trùng ID "${id}" giữa ${kind} và ${globalIdMap.get(id)}.`);
      return false;
    }
    globalIdMap.set(id, kind);
    return true;
  };

  // 1. Zones
  const zoneMap = new Map();
  if (isPhase2OrAbove) {
    for (let i = 0; i < worldSnapshot.zones.length; i += 1) {
      const zone = worldSnapshot.zones[i];
      if (!zone || typeof zone !== 'object' || typeof zone.zoneId !== 'string' || !zone.zoneId.trim()) {
        errors.push(`Zone tại vị trí ${i} thiếu zoneId hợp lệ.`);
        continue;
      }
      if (!registerGlobalId(zone.zoneId, 'Zone')) continue;
      if (typeof zone.name !== 'string' || !zone.name.trim()) {
        errors.push(`Zone "${zone.zoneId}" có tên rỗng.`);
      }
      errors.push(...validateZoneBounds(zone.bounds, `Zone "${zone.zoneId}"`));
      zoneMap.set(zone.zoneId, zone);
    }
  }

  // 2. Assets (+ optional Phase 5 Catalog fields)
  const assetMap = new Map();
  for (let i = 0; i < worldSnapshot.assets.length; i += 1) {
    const asset = worldSnapshot.assets[i];
    if (!asset || typeof asset !== 'object' || typeof asset.assetId !== 'string' || !asset.assetId.trim()) {
      errors.push(`Asset tại vị trí ${i} thiếu assetId hợp lệ.`);
      continue;
    }
    if (assetMap.has(asset.assetId)) {
      errors.push(`Trùng assetId: "${asset.assetId}".`);
      continue;
    }
    if (typeof asset.name !== 'string' || !asset.name.trim()) {
      errors.push(`Asset "${asset.assetId}" thiếu name.`);
    }
    if (typeof asset.path !== 'string' || !asset.path.trim()) {
      errors.push(`Asset "${asset.assetId}" thiếu path.`);
    }
    if (asset.type !== undefined && !['model', 'texture', 'audio', 'hdr', 'material', 'heightmap', 'data'].includes(asset.type)) errors.push(`Asset "${asset.assetId}" có type không hợp lệ.`);
    if (asset.status !== undefined && !['ok', 'missing'].includes(asset.status)) errors.push(`Asset "${asset.assetId}" có status không hợp lệ.`);
    if (asset.hash !== undefined && (typeof asset.hash !== 'string' || !/^[a-f0-9]{64}$/i.test(asset.hash))) errors.push(`Asset "${asset.assetId}" có hash SHA-256 không hợp lệ.`);
    if (asset.byteLength !== undefined && (!Number.isSafeInteger(asset.byteLength) || asset.byteLength < 0)) errors.push(`Asset "${asset.assetId}" có byteLength không hợp lệ.`);
    if (asset.tags !== undefined && (!Array.isArray(asset.tags) || asset.tags.some((t) => typeof t !== 'string'))) {
      errors.push(`Asset "${asset.assetId}" có tags không hợp lệ.`);
    }
    if (asset.size !== undefined && (!isValidVec3(asset.size) || asset.size.some((s) => s <= 0))) {
      errors.push(`Asset "${asset.assetId}" có size không hợp lệ.`);
    }
    if (asset.footprintRadius !== undefined && (!Number.isFinite(asset.footprintRadius) || asset.footprintRadius <= 0)) {
      errors.push(`Asset "${asset.assetId}" có footprintRadius không hợp lệ.`);
    }
    if (asset.defaultScale !== undefined && (!Number.isFinite(asset.defaultScale) || asset.defaultScale <= 0)) {
      errors.push(`Asset "${asset.assetId}" có defaultScale không hợp lệ.`);
    }
    if (asset.placement !== undefined && !['ground', 'surface', 'air'].includes(asset.placement)) {
      errors.push(`Asset "${asset.assetId}" có placement không hợp lệ.`);
    }
    if (asset.role !== undefined && (typeof asset.role !== 'string' || !asset.role.trim())) {
      errors.push(`Asset "${asset.assetId}" có role không hợp lệ.`);
    }
    if (asset.style !== undefined && typeof asset.style !== 'string') {
      errors.push(`Asset "${asset.assetId}" có style không hợp lệ.`);
    }
    if (
      asset.module !== undefined &&
      (!asset.module ||
        typeof asset.module !== 'object' ||
        !Number.isFinite(asset.module.width) ||
        asset.module.width <= 0 ||
        !Number.isFinite(asset.module.height) ||
        asset.module.height <= 0 ||
        !Number.isFinite(asset.module.depth) ||
        asset.module.depth <= 0)
    ) {
      errors.push(`Asset "${asset.assetId}" có module {width,height,depth} không hợp lệ.`);
    }
    if (asset.pivot !== undefined && !['bottom_center', 'center', 'corner'].includes(asset.pivot)) {
      errors.push(`Asset "${asset.assetId}" có pivot không hợp lệ.`);
    }
    if (asset.facing !== undefined && !['+Z', '-Z', '+X', '-X', 'none'].includes(asset.facing)) {
      errors.push(`Asset "${asset.assetId}" có facing không hợp lệ.`);
    }
    if (asset.materials !== undefined && !Array.isArray(asset.materials)) {
      errors.push(`Asset "${asset.assetId}" có materials phải là mảng.`);
    }
    if (asset.confirmed !== undefined && typeof asset.confirmed !== 'boolean') {
      errors.push(`Asset "${asset.assetId}" có confirmed phải là boolean.`);
    }
    assetMap.set(asset.assetId, asset);
  }

  // 3. Phase 4 Collections
  const materialMap = new Map();
  const prefabMap = new Map();

  if (isPhase4OrAbove) {
    for (const mat of worldSnapshot.materials || []) {
      if (!mat || typeof mat.materialId !== 'string' || !mat.materialId.trim()) {
        errors.push('Material thiếu materialId hợp lệ.');
        continue;
      }
      if (!registerGlobalId(mat.materialId, 'Material')) continue;
      if (typeof mat.name !== 'string' || !mat.name.trim()) {
        errors.push(`Material "${mat.materialId}" có tên rỗng.`);
      }
      if (typeof mat.roughness !== 'number' || mat.roughness < 0 || mat.roughness > 1) {
        errors.push(`Material "${mat.materialId}" roughness phải nằm trong [0, 1].`);
      }
      if (typeof mat.metalness !== 'number' || mat.metalness < 0 || mat.metalness > 1) {
        errors.push(`Material "${mat.materialId}" metalness phải nằm trong [0, 1].`);
      }
      materialMap.set(mat.materialId, mat);
      if (mat.assetId) materialMap.set(mat.assetId, mat);
    }
    for (const asset of worldSnapshot.assets || []) {
      if (asset?.type === 'material') {
        materialMap.set(asset.assetId, asset);
        if (asset.materialId) materialMap.set(asset.materialId, asset);
      }
    }

    const lightMap = new Map();
    for (const light of worldSnapshot.lights || []) {
      if (!light || typeof light.lightId !== 'string' || !light.lightId.trim()) {
        errors.push('Light thiếu lightId hợp lệ.');
        continue;
      }
      if (!registerGlobalId(light.lightId, 'Light')) continue;
      if (!['directional', 'point', 'ambient'].includes(light.kind)) {
        errors.push(`Light "${light.lightId}" có kind không hợp lệ: "${light.kind}".`);
      }
      if (!zoneMap.has(light.zoneId)) {
        errors.push(`Light "${light.lightId}" tham chiếu zoneId không tồn tại: "${light.zoneId}".`);
      }
      if (!isValidVec3(light.position)) {
        errors.push(`Light "${light.lightId}" position phải gồm 3 số hữu hạn.`);
      }
      if (!Number.isFinite(light.intensity) || light.intensity < 0) {
        errors.push(`Light "${light.lightId}" intensity không hợp lệ.`);
      }
      lightMap.set(light.lightId, light);
    }

    for (const sp of worldSnapshot.spawnPoints || []) {
      if (!sp || typeof sp.spawnId !== 'string' || !sp.spawnId.trim()) {
        errors.push('SpawnPoint thiếu spawnId hợp lệ.');
        continue;
      }
      if (!registerGlobalId(sp.spawnId, 'SpawnPoint')) continue;
      if (!zoneMap.has(sp.zoneId)) {
        errors.push(`SpawnPoint "${sp.spawnId}" tham chiếu zoneId không tồn tại: "${sp.zoneId}".`);
      }
      if (!isValidVec3(sp.position) || !isValidVec3(sp.rotation)) {
        errors.push(`SpawnPoint "${sp.spawnId}" position/rotation không hợp lệ.`);
      }
    }

    for (const tr of worldSnapshot.triggers || []) {
      if (!tr || typeof tr.triggerId !== 'string' || !tr.triggerId.trim()) {
        errors.push('Trigger thiếu triggerId hợp lệ.');
        continue;
      }
      if (!registerGlobalId(tr.triggerId, 'Trigger')) continue;
      if (!zoneMap.has(tr.zoneId)) {
        errors.push(`Trigger "${tr.triggerId}" tham chiếu zoneId không tồn tại: "${tr.zoneId}".`);
      }
      errors.push(...validateZoneBounds(tr.bounds, `Trigger "${tr.triggerId}"`));
    }

    for (const pf of worldSnapshot.prefabs || []) {
      if (!pf || typeof pf.prefabId !== 'string' || !pf.prefabId.trim()) {
        errors.push('Prefab thiếu prefabId hợp lệ.');
        continue;
      }
      if (!registerGlobalId(pf.prefabId, 'Prefab')) continue;
      if (!Array.isArray(pf.nodes) || pf.nodes.length === 0) {
        errors.push(`Prefab "${pf.prefabId}" phải có ít nhất 1 node.`);
      } else {
        for (const node of pf.nodes) {
          if (node.type === 'object' && !assetMap.has(node.assetId)) {
            errors.push(`Prefab "${pf.prefabId}" tham chiếu assetId không tồn tại: "${node.assetId}".`);
          }
        }
      }
      prefabMap.set(pf.prefabId, pf);
    }

    for (const ter of worldSnapshot.terrains || []) {
      if (!ter || typeof ter.terrainId !== 'string' || !ter.terrainId.trim()) {
        errors.push('Terrain thiếu terrainId hợp lệ.');
        continue;
      }
      if (!registerGlobalId(ter.terrainId, 'Terrain')) continue;
      if (!zoneMap.has(ter.zoneId)) {
        errors.push(`Terrain "${ter.terrainId}" tham chiếu zoneId không tồn tại: "${ter.zoneId}".`);
      }
      if (!Number.isFinite(ter.width) || ter.width <= 0 || !Number.isFinite(ter.depth) || ter.depth <= 0) {
        errors.push(`Terrain "${ter.terrainId}" kích thước width/depth phải > 0.`);
      }
      if (!Number.isInteger(ter.resolution) || ter.resolution < 2) {
        errors.push(`Terrain "${ter.terrainId}" resolution phải là số nguyên >= 2.`);
      }
      if (!Array.isArray(ter.heights) || ter.heights.length === 0) {
        errors.push(`Terrain "${ter.terrainId}" thiếu dữ liệu heightmap.`);
      }
    }

    if (worldSnapshot.promptHistory !== undefined && !Array.isArray(worldSnapshot.promptHistory)) {
      errors.push('promptHistory phải là một mảng hợp lệ.');
    }
    if (
      worldSnapshot.environment !== undefined &&
      worldSnapshot.environment !== null &&
      (typeof worldSnapshot.environment !== 'object' || Array.isArray(worldSnapshot.environment))
    ) {
      errors.push('environment phải là một object hợp lệ.');
    }
  }

  // Note: lightMap is defined in Phase 4 block above; build fallback map if needed + regionMap
  const zoneValidationLightMap = new Map();
  for (const light of worldSnapshot.lights || []) {
    if (light?.lightId) zoneValidationLightMap.set(light.lightId, light);
  }
  const zoneValidationRegionMap = new Map();
  for (const region of worldSnapshot.regions || []) {
    if (region?.regionId) zoneValidationRegionMap.set(region.regionId, region);
  }

  // 4. Objects / Groups / Buildings / Procedural Objects
  const objectMap = new Map();
  for (let i = 0; i < worldSnapshot.objects.length; i += 1) {
    const obj = worldSnapshot.objects[i];
    if (!obj || typeof obj !== 'object' || typeof obj.objectId !== 'string' || !obj.objectId.trim()) {
      errors.push(`Object tại vị trí ${i} thiếu objectId hợp lệ.`);
      continue;
    }
    const kindLabel = obj.type === 'building' ? 'Building' : obj.type === 'group' ? 'Group' : 'Object';
    if (!registerGlobalId(obj.objectId, kindLabel)) continue;
    objectMap.set(obj.objectId, obj);
  }

  for (const [objectId, obj] of objectMap.entries()) {
    const objType = obj.type ?? 'object';
    if (!['object', 'group', 'building', ...PROCEDURAL_OBJECT_TYPES].includes(objType)) {
      errors.push(`Object "${objectId}" có type không hợp lệ: "${objType}".`);
    }
    const isContainer = objType === 'group' || objType === 'building';
    const isProcedural = isProceduralType(objType);

    if (typeof obj.name !== 'string' || !obj.name.trim()) {
      errors.push(`Object "${objectId}" có tên rỗng hoặc không hợp lệ.`);
    }

    if (isContainer) {
      if (obj.assetId !== null && obj.assetId !== undefined) {
        errors.push(`${objType} "${objectId}" phải có assetId = null.`);
      }
    } else if (isProcedural) {
      if (obj.assetId !== null && obj.assetId !== undefined) {
        errors.push(`Procedural object "${objectId}" (${objType}) phải có assetId = null.`);
      }
      if (
        !obj.generator ||
        typeof obj.generator !== 'object' ||
        typeof obj.generator.type !== 'string' ||
        !obj.generator.type.trim() ||
        !obj.generator.params ||
        typeof obj.generator.params !== 'object'
      ) {
        errors.push(`Procedural object "${objectId}" thiếu trường generator { type, params } hợp lệ.`);
      }
      if (obj.edits !== undefined && !Array.isArray(obj.edits)) {
        errors.push(`Procedural object "${objectId}" có edits phải là mảng.`);
      }
    } else if (typeof obj.assetId !== 'string' || !assetMap.has(obj.assetId)) {
      errors.push(
        `Object "${objectId}" (${obj.name || 'unnamed'}) tham chiếu assetId không tồn tại: "${obj.assetId}".`
      );
    } else if (assetMap.get(obj.assetId)?.type && assetMap.get(obj.assetId).type !== 'model') {
      errors.push(`Object "${objectId}" chỉ có thể tham chiếu Asset model.`);
    }

    if (isPhase2OrAbove) {
      if (typeof obj.zoneId !== 'string' || !zoneMap.has(obj.zoneId)) {
        errors.push(
          `Object "${objectId}" (${obj.name || 'unnamed'}) tham chiếu zoneId không tồn tại: "${obj.zoneId}".`
        );
      }
    }

    if (isPhase4OrAbove) {
      if (obj.materialRef !== null && obj.materialRef !== undefined) {
        if (!materialMap.has(obj.materialRef)) {
          errors.push(
            `Object "${objectId}" tham chiếu materialRef không tồn tại: "${obj.materialRef}".`
          );
        }
      }
      if (obj.materialSlots !== undefined && obj.materialSlots !== null) {
        if (typeof obj.materialSlots !== 'object' || Array.isArray(obj.materialSlots)) {
          errors.push(`Object "${objectId}" materialSlots phải là object map slotIndex -> materialId.`);
        } else {
          for (const [slotIdx, matId] of Object.entries(obj.materialSlots)) {
            if (matId && !materialMap.has(matId)) {
              errors.push(`Object "${objectId}" materialSlots[${slotIdx}] tham chiếu Material không tồn tại: "${matId}".`);
            }
          }
        }
      }
      if (obj.type === 'ground' && obj.generator?.params?.materialId) {
        const gMatId = obj.generator.params.materialId;
        if (!materialMap.has(gMatId)) {
          errors.push(`Ground "${objectId}" tham chiếu Material không tồn tại: "${gMatId}".`);
        }
      }
      if (obj.prefabRef !== null && obj.prefabRef !== undefined) {
        if (!obj.prefabRef.prefabId || !prefabMap.has(obj.prefabRef.prefabId)) {
          errors.push(
            `Object "${objectId}" tham chiếu prefabId không tồn tại: "${obj.prefabRef?.prefabId}".`
          );
        }
      }
      if (obj.collision !== undefined && obj.collision !== null) {
        if (!['box', 'none'].includes(obj.collision.type)) {
          errors.push(`Object "${objectId}" có collision.type không hợp lệ.`);
        }
        if (!isValidVec3(obj.collision.size) || obj.collision.size.some((s) => s < 0)) {
          errors.push(`Object "${objectId}" có collision.size không hợp lệ.`);
        }
      }
    }

    if (obj.parentId !== null && obj.parentId !== undefined) {
      if (typeof obj.parentId !== 'string' || !objectMap.has(obj.parentId)) {
        errors.push(
          `Object "${objectId}" (${obj.name || 'unnamed'}) có parentId không tồn tại: "${obj.parentId}".`
        );
      } else if (obj.parentId === objectId) {
        errors.push(`Object "${objectId}" không thể làm parent của chính nó.`);
      } else if (isPhase2OrAbove) {
        const parentObj = objectMap.get(obj.parentId);
        if (parentObj && parentObj.zoneId !== obj.zoneId) {
          errors.push(
            `Parent "${parentObj.objectId}" (zone "${parentObj.zoneId}") và Child "${objectId}" (zone "${obj.zoneId}") không cùng Zone.`
          );
        }
      }
    }

    if (typeof obj.visible !== 'boolean') {
      errors.push(`Object "${objectId}" có trường visible không phải boolean.`);
    }
    if (obj.locked !== undefined && typeof obj.locked !== 'boolean') {
      errors.push(`Object "${objectId}" có trường locked không phải boolean.`);
    }
    if (obj.order !== undefined && !Number.isFinite(obj.order)) {
      errors.push(`Object "${objectId}" có trường order không phải số hữu hạn.`);
    }
    if (obj.audio !== undefined && obj.audio !== null) {
      const audio = obj.audio;
      const asset = assetMap.get(audio.assetId);
      if (!asset || asset.type !== 'audio') errors.push(`Object "${objectId}" audio.assetId phải tham chiếu Asset audio tồn tại.`);
      if (audio.bus !== undefined && !['Master', 'Music', 'SFX', 'Ambient', 'UI'].includes(audio.bus)) errors.push(`Object "${objectId}" audio.bus không hợp lệ.`);
      if (audio.volume !== undefined && (!Number.isFinite(audio.volume) || audio.volume < 0 || audio.volume > 2)) errors.push(`Object "${objectId}" audio.volume phải nằm trong [0, 2].`);
      if (audio.pitch !== undefined && (!Number.isFinite(audio.pitch) || audio.pitch < 0.1 || audio.pitch > 4)) errors.push(`Object "${objectId}" audio.pitch phải nằm trong [0.1, 4].`);
      if (audio.refDistance !== undefined && (!Number.isFinite(audio.refDistance) || audio.refDistance <= 0)) errors.push(`Object "${objectId}" audio.refDistance phải lớn hơn 0.`);
      if (audio.maxDistance !== undefined && (!Number.isFinite(audio.maxDistance) || audio.maxDistance <= 0)) errors.push(`Object "${objectId}" audio.maxDistance phải lớn hơn 0.`);
      if (Number.isFinite(audio.refDistance) && Number.isFinite(audio.maxDistance) && audio.refDistance >= audio.maxDistance) errors.push(`Object "${objectId}" audio.refDistance phải nhỏ hơn maxDistance.`);
      if (audio.spatial === true && (audio.class === 'Music' || audio.bus === 'Music' || asset?.importSettings?.class === 'Music')) errors.push(`Object "${objectId}" Music không thể được gán làm audio 3D.`);
    }
    if (
      obj.metadata !== undefined &&
      (obj.metadata === null ||
        typeof obj.metadata !== 'object' ||
        Array.isArray(obj.metadata))
    ) {
      errors.push(`Object "${objectId}" có metadata không hợp lệ.`);
    }
    errors.push(...validateTransform(obj.transform, `Object "${objectId}"`));
  }

  // 5. Cycle detection
  const color = new Map();
  for (const objectId of objectMap.keys()) {
    if ((color.get(objectId) || 0) !== 0) continue;
    const chain = [];
    let cur = objectId;
    while (cur && objectMap.has(cur)) {
      const state = color.get(cur) || 0;
      if (state === 2) break;
      if (state === 1) {
        errors.push(
          `Phát hiện vòng lặp parent (cycle) liên quan đến: ${[...chain, cur].join(' -> ')}.`
        );
        break;
      }
      color.set(cur, 1);
      chain.push(cur);
      const nextParent = objectMap.get(cur).parentId;
      cur = nextParent && nextParent !== cur ? nextParent : null;
    }
    for (const nodeId of chain) {
      color.set(nodeId, 2);
    }
  }

  validateCameraBookmarks(worldSnapshot.cameraBookmarks, errors);
  validateEnvironmentBlock(worldSnapshot.environment, {
    assetMap,
    materialMap,
    lightMap: zoneValidationLightMap,
    objectMap,
    regionMap: zoneValidationRegionMap,
  }, errors);
  validatePbrReferences(worldSnapshot, assetMap, materialMap, errors);
  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
