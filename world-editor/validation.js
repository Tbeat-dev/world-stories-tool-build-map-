/**
 * Validation Module (Phase 4 + Phase 5 Catalog, PromptHistory & Smart Generate checks)
 * Enforces Data Integrity First across all Phase 1–5 entities.
 */

import { PROCEDURAL_OBJECT_TYPES, isProceduralType } from './state.js';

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
    }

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
    const environment = worldSnapshot.environment;
    if (environment && typeof environment === 'object' && !Array.isArray(environment)) {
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
        if (sky.mode !== undefined && !['procedural', 'gradient', 'hdri'].includes(sky.mode)) errors.push('environment.sky.mode không hợp lệ.');
        checkRange(sky.sunElevation, -90, 90, 'sky.sunElevation');
        checkRange(sky.sunAzimuth, 0, 360, 'sky.sunAzimuth');
        checkRange(sky.turbidity, 1, 20, 'sky.turbidity');
        checkRange(sky.rayleigh, 0, 4, 'sky.rayleigh');
        if (sky.hdriAssetId && !assetMap.has(sky.hdriAssetId)) errors.push(`environment.sky.hdriAssetId không tồn tại: "${sky.hdriAssetId}".`);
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
    }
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

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
