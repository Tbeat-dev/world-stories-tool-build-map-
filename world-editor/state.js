/**
 * WorldState — Single Source of Truth for the World Editor (Phase 4 + Phase 5 AI Builder).
 * Supports Objects, Groups, Buildings, Zones, Materials, Lights, Spawn Points,
 * Collision, Triggers, Prefabs, Terrains, Asset Catalog, and AI Prompt History.
 */

import { buildAssetCatalogForLLM, normalizeAssetCatalog } from './ai/catalog.js';
import { MAX_PROMPT_HISTORY, appendPromptHistory, isAiObject } from './ai/provenance.js';

export const DEFAULT_ASSETS = [
  normalizeAssetCatalog({
    assetId: 'asset_tree_001',
    name: 'tree_001',
    path: 'assets/models/environment/CommonTree_1.gltf',
  }),
];

export const DEFAULT_ZONE = {
  zoneId: 'zone_0001',
  name: 'Zone_001',
  bounds: {
    min: [-50, 0, -50],
    max: [50, 50, 50],
  },
  metadata: {},
};

export function deepClone(value) {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

export function createDefaultTransform() {
  return {
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  };
}

export function createDefaultCollision(size = [1, 1, 1]) {
  return {
    type: 'box',
    size: [...size],
  };
}

function parseNumericSuffix(str, prefix) {
  if (typeof str !== 'string' || !str.startsWith(prefix)) return 0;
  const num = Number.parseInt(str.slice(prefix.length), 10);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export const PROCEDURAL_OBJECT_TYPES = [
  'terrain',
  'ground',
  'water',
  'path',
  'primitive',
];

export function isProceduralType(type) {
  return PROCEDURAL_OBJECT_TYPES.includes(type);
}

export function isProceduralObject(obj) {
  return Boolean(obj && (isProceduralType(obj.type) || obj.generator));
}

function normalizeObjectType(type) {
  if (type === 'group' || type === 'building' || PROCEDURAL_OBJECT_TYPES.includes(type)) {
    return type;
  }
  return 'object';
}

export function migrateWorldToLatest(worldJson) {
  const cloned = deepClone(worldJson || {});
  const defaultZone = deepClone(DEFAULT_ZONE);
  const zones =
    Array.isArray(cloned.zones) && cloned.zones.length > 0
      ? deepClone(cloned.zones)
      : [defaultZone];
  const fallbackZoneId = zones[0].zoneId;

  return {
    version: 4,
    zones,
    assets: (cloned.assets || []).map((a) => normalizeAssetCatalog(a)),
    materials: deepClone(cloned.materials || []),
    lights: (cloned.lights || []).map((l) => ({
      lightId: l.lightId,
      name: l.name,
      kind: l.kind,
      zoneId: l.zoneId || fallbackZoneId,
      color: l.color || '#fff4d6',
      intensity: l.intensity ?? 1,
      position: [...(l.position || [0, 6, 0])],
      rotation: [...(l.rotation || [-45, 30, 0])],
      visible: l.visible !== undefined ? Boolean(l.visible) : true,
      metadata: deepClone(l.metadata || {}),
    })),
    spawnPoints: (cloned.spawnPoints || []).map((s) => ({
      spawnId: s.spawnId,
      name: s.name,
      zoneId: s.zoneId || fallbackZoneId,
      position: [...(s.position || [0, 0, 0])],
      rotation: [...(s.rotation || [0, 0, 0])],
      tag: s.tag || 'PlayerStart',
      metadata: deepClone(s.metadata || {}),
    })),
    triggers: (cloned.triggers || []).map((t) => ({
      triggerId: t.triggerId,
      name: t.name,
      zoneId: t.zoneId || fallbackZoneId,
      bounds: {
        min: [...t.bounds.min],
        max: [...t.bounds.max],
      },
      onEnter: t.onEnter || '',
      onExit: t.onExit || '',
      metadata: deepClone(t.metadata || {}),
    })),
    prefabs: deepClone(cloned.prefabs || []),
    terrains: (cloned.terrains || []).map((tr) => ({
      terrainId: tr.terrainId,
      name: tr.name,
      zoneId: tr.zoneId || fallbackZoneId,
      width: tr.width,
      depth: tr.depth,
      resolution: tr.resolution,
      position: [...tr.position],
      heights: [...tr.heights],
    })),
    promptHistory: Array.isArray(cloned.promptHistory)
      ? deepClone(cloned.promptHistory).slice(0, MAX_PROMPT_HISTORY)
      : [],
    ...(cloned.environment ? { environment: deepClone(cloned.environment) } : {}),
    objects: (cloned.objects || []).map((o) => {
      const objType = normalizeObjectType(o.type);
      const isContainer = objType === 'group' || objType === 'building';
      const isProc = isProceduralType(objType) || Boolean(o.generator);
      const tf = deepClone(o.transform || createDefaultTransform());
      const defaultColSize = [
        Math.abs(tf.scale[0] || 1),
        Math.abs(tf.scale[1] || 1),
        Math.abs(tf.scale[2] || 1),
      ];
      return {
        objectId: o.objectId,
        type: objType,
        name: o.name,
        assetId: isContainer || isProc ? null : o.assetId,
        zoneId: o.zoneId || fallbackZoneId,
        parentId: o.parentId ?? null,
        transform: tf,
        visible: o.visible !== undefined ? Boolean(o.visible) : true,
        materialRef: o.materialRef ?? null,
        collision: o.collision
          ? {
              type: o.collision.type === 'none' ? 'none' : 'box',
              size: [...(o.collision.size || defaultColSize)],
            }
          : createDefaultCollision(defaultColSize),
        prefabRef: o.prefabRef ? deepClone(o.prefabRef) : null,
        ...(o.generator ? { generator: deepClone(o.generator) } : {}),
        ...(Array.isArray(o.edits) && o.edits.length > 0 ? { edits: deepClone(o.edits) } : {}),
        metadata: deepClone(o.metadata || {}),
      };
    }),
  };
}

export const migratePhase1ToPhase2 = migrateWorldToLatest;

export class WorldState {
  constructor() {
    this._version = 4;
    this._zones = [deepClone(DEFAULT_ZONE)];
    this._assets = deepClone(DEFAULT_ASSETS);
    this._objects = [];
    this._materials = [];
    this._lights = [];
    this._spawnPoints = [];
    this._triggers = [];
    this._prefabs = [];
    this._terrains = [];
    this._promptHistory = [];
    this._environment = null;

    this._selection = [];
    this._activeZoneId = DEFAULT_ZONE.zoneId;
    this._counters = {
      objectId: 0,
      objectName: 0,
      groupName: 0,
      buildingName: 0,
      zoneId: 1,
      zoneName: 1,
      assetId: 1,
      materialId: 0,
      materialName: 0,
      lightId: 0,
      lightName: 0,
      spawnId: 0,
      spawnName: 0,
      triggerId: 0,
      triggerName: 0,
      prefabId: 0,
      prefabName: 0,
      terrainId: 0,
      terrainName: 0,
      promptId: 0,
      planId: 0,
    };
    this._listeners = new Set();
    this._syncCounters();
  }

  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  emit(eventType, payload = {}) {
    for (const listener of this._listeners) {
      try {
        listener(eventType, payload, this);
      } catch (err) {
        console.error('[WorldState listener error]', err);
      }
    }
  }

  get version() {
    return this._version;
  }

  // ---- Zones ----
  getZones() {
    return deepClone(this._zones);
  }

  getZone(zoneId) {
    const found = this._zones.find((z) => z.zoneId === zoneId);
    return found ? deepClone(found) : null;
  }

  hasZone(zoneId) {
    return this._zones.some((z) => z.zoneId === zoneId);
  }

  getActiveZoneId() {
    if (this.hasZone(this._activeZoneId)) return this._activeZoneId;
    return this._zones[0]?.zoneId || DEFAULT_ZONE.zoneId;
  }

  setActiveZoneId(zoneId) {
    if (!this.hasZone(zoneId)) return;
    if (this._activeZoneId === zoneId) return;
    this._activeZoneId = zoneId;
    this.emit('zone:active-changed', { zoneId });
  }

  getObjectsInZone(zoneId) {
    return deepClone(this._objects.filter((o) => o.zoneId === zoneId));
  }

  getLightsInZone(zoneId) {
    return deepClone(this._lights.filter((l) => l.zoneId === zoneId));
  }

  getSpawnPointsInZone(zoneId) {
    return deepClone(this._spawnPoints.filter((s) => s.zoneId === zoneId));
  }

  getTriggersInZone(zoneId) {
    return deepClone(this._triggers.filter((t) => t.zoneId === zoneId));
  }

  getTerrainsInZone(zoneId) {
    return deepClone(this._terrains.filter((t) => t.zoneId === zoneId));
  }

  // ---- Assets & Phase 5 Asset Catalog ----
  getAssets() {
    return deepClone(this._assets);
  }

  getAsset(assetId) {
    const found = this._assets.find((a) => a.assetId === assetId);
    return found ? deepClone(found) : null;
  }

  hasAsset(assetId) {
    return this._assets.some((a) => a.assetId === assetId);
  }

  getAssetCatalog() {
    return buildAssetCatalogForLLM(this._assets);
  }

  getWorldSummary() {
    const hasProceduralSurface = this._objects.some(
      (o) => o.type === 'terrain' || o.type === 'ground' || o.generator?.type === 'terrain' || o.generator?.type === 'ground'
    );
    return {
      activeZoneId: this.getActiveZoneId(),
      hasTerrain: this._terrains.length > 0 || hasProceduralSurface,
      environment: this.getEnvironment(),
      totalObjects: this._objects.length,
      totalLights: this._lights.length,
      totalSpawns: this._spawnPoints.length,
      totalTriggers: this._triggers.length,
      materials: this._materials.map((m) => ({
        materialId: m.materialId,
        name: m.name,
        color: m.color,
        roughness: m.roughness,
        metalness: m.metalness,
      })),
      zones: this._zones.map((z) => {
        const zObjs = this._objects.filter((o) => o.zoneId === z.zoneId);
        const aiCount = zObjs.filter(isAiObject).length;
        const hasGround =
          this._terrains.some((t) => t.zoneId === z.zoneId) ||
          zObjs.some(
            (o) =>
              o.type === 'terrain' ||
              o.type === 'ground' ||
              o.generator?.type === 'terrain' ||
              o.generator?.type === 'ground'
          );
        return {
          zoneId: z.zoneId,
          name: z.name,
          bounds: deepClone(z.bounds),
          objectCount: zObjs.length,
          aiObjectCount: aiCount,
          userObjectCount: zObjs.length - aiCount,
          hasGround,
        };
      }),
    };
  }

  // ---- Environment (Phase 5 Smart Generate) ----
  getEnvironment() {
    return this._environment ? deepClone(this._environment) : null;
  }

  _setEnvironment(env) {
    this._environment = env ? deepClone(env) : null;
  }

  // ---- AI Prompt History (Phase 5) ----
  getPromptHistory() {
    return deepClone(this._promptHistory);
  }

  _appendPromptHistory(entry) {
    this._promptHistory = appendPromptHistory(this._promptHistory, entry, MAX_PROMPT_HISTORY);
    this._syncCounters();
  }

  _setPromptHistory(list) {
    this._promptHistory = Array.isArray(list)
      ? deepClone(list).slice(0, MAX_PROMPT_HISTORY)
      : [];
    this._syncCounters();
  }

  // ---- Objects / Groups / Buildings ----
  getObjects() {
    return deepClone(this._objects);
  }

  getObject(objectId) {
    const found = this._objects.find((o) => o.objectId === objectId);
    return found ? deepClone(found) : null;
  }

  hasObject(objectId) {
    return this._objects.some((o) => o.objectId === objectId);
  }

  getChildren(parentId) {
    return deepClone(this._objects.filter((o) => o.parentId === parentId));
  }

  getDescendants(rootId) {
    const byParent = new Map();
    for (const obj of this._objects) {
      const key = obj.parentId ?? null;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(obj);
    }

    const result = [];
    const visited = new Set([rootId]);
    const queue = [...(byParent.get(rootId) || [])];
    while (queue.length > 0) {
      const current = queue.shift();
      if (visited.has(current.objectId)) continue;
      visited.add(current.objectId);
      result.push(deepClone(current));
      const kids = byParent.get(current.objectId);
      if (kids) queue.push(...kids);
    }
    return result;
  }

  isDescendant(candidateId, ancestorId) {
    if (!candidateId || !ancestorId) return false;
    if (candidateId === ancestorId) return false;
    let current = this._objects.find((o) => o.objectId === candidateId);
    const seen = new Set();
    while (current && current.parentId) {
      if (current.parentId === ancestorId) return true;
      if (seen.has(current.objectId)) break;
      seen.add(current.objectId);
      current = this._objects.find((o) => o.objectId === current.parentId);
    }
    return false;
  }

  getInstancesByAsset(assetId) {
    return deepClone(
      this._objects.filter(
        (o) =>
          o.type !== 'group' &&
          o.type !== 'building' &&
          !isProceduralType(o.type) &&
          o.assetId === assetId
      )
    );
  }

  getAssetUsageCount(assetId) {
    let count = 0;
    for (const obj of this._objects) {
      if (
        obj.type !== 'group' &&
        obj.type !== 'building' &&
        !isProceduralType(obj.type) &&
        obj.assetId === assetId
      ) {
        count += 1;
      }
    }
    return count;
  }

  // ---- Materials (4A) ----
  getMaterials() {
    return deepClone(this._materials);
  }

  getMaterial(materialId) {
    const found = this._materials.find((m) => m.materialId === materialId);
    return found ? deepClone(found) : null;
  }

  hasMaterial(materialId) {
    return this._materials.some((m) => m.materialId === materialId);
  }

  getObjectsByMaterial(materialId) {
    return deepClone(this._objects.filter((o) => o.materialRef === materialId));
  }

  // ---- Lights (4A) ----
  getLights() {
    return deepClone(this._lights);
  }

  getLight(lightId) {
    const found = this._lights.find((l) => l.lightId === lightId);
    return found ? deepClone(found) : null;
  }

  hasLight(lightId) {
    return this._lights.some((l) => l.lightId === lightId);
  }

  // ---- Spawn Points (4A) ----
  getSpawnPoints() {
    return deepClone(this._spawnPoints);
  }

  getSpawnPoint(spawnId) {
    const found = this._spawnPoints.find((s) => s.spawnId === spawnId);
    return found ? deepClone(found) : null;
  }

  hasSpawnPoint(spawnId) {
    return this._spawnPoints.some((s) => s.spawnId === spawnId);
  }

  // ---- Triggers (4B) ----
  getTriggers() {
    return deepClone(this._triggers);
  }

  getTrigger(triggerId) {
    const found = this._triggers.find((t) => t.triggerId === triggerId);
    return found ? deepClone(found) : null;
  }

  hasTrigger(triggerId) {
    return this._triggers.some((t) => t.triggerId === triggerId);
  }

  // ---- Prefabs (4B) ----
  getPrefabs() {
    return deepClone(this._prefabs);
  }

  getPrefab(prefabId) {
    const found = this._prefabs.find((p) => p.prefabId === prefabId);
    return found ? deepClone(found) : null;
  }

  hasPrefab(prefabId) {
    return this._prefabs.some((p) => p.prefabId === prefabId);
  }

  getObjectsByPrefab(prefabId) {
    return deepClone(
      this._objects.filter((o) => o.prefabRef && o.prefabRef.prefabId === prefabId)
    );
  }

  // ---- Terrains (4C) ----
  getTerrains() {
    return deepClone(this._terrains);
  }

  getTerrain(terrainId) {
    const found = this._terrains.find((t) => t.terrainId === terrainId);
    return found ? deepClone(found) : null;
  }

  hasTerrain(terrainId) {
    return this._terrains.some((t) => t.terrainId === terrainId);
  }

  // ---- Multi-Select ----
  getSelection() {
    return [...this._selection];
  }

  getSelectedObjectId() {
    return this._selection.length > 0 ? this._selection[0] : null;
  }

  setSelection(objectIds) {
    const validIds = [];
    const seen = new Set();
    for (const id of objectIds || []) {
      if (typeof id === 'string' && !seen.has(id) && this.hasObject(id)) {
        seen.add(id);
        validIds.push(id);
      }
    }
    const prev = this._selection;
    const same =
      prev.length === validIds.length && prev.every((v, i) => v === validIds[i]);
    if (same) return;
    this._selection = validIds;
    this.emit('selection:changed', { selection: [...this._selection] });
  }

  // ---- Global ID Collision Check & Generators ----
  hasAnyEntityId(id) {
    return (
      this.hasObject(id) ||
      this.hasZone(id) ||
      this.hasMaterial(id) ||
      this.hasLight(id) ||
      this.hasSpawnPoint(id) ||
      this.hasTrigger(id) ||
      this.hasPrefab(id) ||
      this.hasTerrain(id)
    );
  }

  _genUniqueId(counterKey, prefix) {
    this._syncCounters();
    let candidate;
    do {
      this._counters[counterKey] += 1;
      candidate = `${prefix}${String(this._counters[counterKey]).padStart(4, '0')}`;
    } while (this.hasAnyEntityId(candidate));
    return candidate;
  }

  _genUniqueName(counterKey, prefix, existingList) {
    this._syncCounters();
    const existing = new Set(existingList.map((x) => x.name));
    let candidate;
    do {
      this._counters[counterKey] += 1;
      candidate = `${prefix}${String(this._counters[counterKey]).padStart(3, '0')}`;
    } while (existing.has(candidate));
    return candidate;
  }

  generateObjectId() { return this._genUniqueId('objectId', 'obj_'); }
  generateObjectName() { return this._genUniqueName('objectName', 'Object_', this._objects); }
  generateGroupName() { return this._genUniqueName('groupName', 'Group_', this._objects); }
  generateBuildingName() { return this._genUniqueName('buildingName', 'Building_', this._objects); }
  generateZoneId() { return this._genUniqueId('zoneId', 'zone_'); }
  generateZoneName() { return this._genUniqueName('zoneName', 'Zone_', this._zones); }
  generateMaterialId() { return this._genUniqueId('materialId', 'mat_'); }
  generateMaterialName() { return this._genUniqueName('materialName', 'Material_', this._materials); }
  generateLightId() { return this._genUniqueId('lightId', 'light_'); }
  generateLightName() { return this._genUniqueName('lightName', 'Light_', this._lights); }
  generateSpawnId() { return this._genUniqueId('spawnId', 'spawn_'); }
  generateSpawnName() { return this._genUniqueName('spawnName', 'Spawn_', this._spawnPoints); }
  generateTriggerId() { return this._genUniqueId('triggerId', 'trig_'); }
  generateTriggerName() { return this._genUniqueName('triggerName', 'Trigger_', this._triggers); }
  generatePrefabId() { return this._genUniqueId('prefabId', 'prefab_'); }
  generatePrefabName() { return this._genUniqueName('prefabName', 'Prefab_', this._prefabs); }
  generateTerrainId() { return this._genUniqueId('terrainId', 'terrain_'); }
  generateTerrainName() { return this._genUniqueName('terrainName', 'Terrain_', this._terrains); }

  generatePromptId() {
    this._syncCounters();
    this._counters.promptId += 1;
    return `prompt_${String(this._counters.promptId).padStart(4, '0')}`;
  }

  generatePlanId() {
    this._syncCounters();
    this._counters.planId += 1;
    return `plan_${String(this._counters.planId).padStart(4, '0')}`;
  }

  generateAssetId() {
    this._syncCounters();
    let candidate;
    do {
      this._counters.assetId += 1;
      candidate = `asset_${String(this._counters.assetId).padStart(4, '0')}`;
    } while (this.hasAsset(candidate));
    return candidate;
  }

  _syncCounters() {
    for (const obj of this._objects) {
      this._counters.objectId = Math.max(this._counters.objectId, parseNumericSuffix(obj.objectId, 'obj_'));
      this._counters.objectName = Math.max(this._counters.objectName, parseNumericSuffix(obj.name, 'Object_'));
      this._counters.groupName = Math.max(this._counters.groupName, parseNumericSuffix(obj.name, 'Group_'));
      this._counters.buildingName = Math.max(this._counters.buildingName, parseNumericSuffix(obj.name, 'Building_'));
    }
    for (const z of this._zones) {
      this._counters.zoneId = Math.max(this._counters.zoneId, parseNumericSuffix(z.zoneId, 'zone_'));
      this._counters.zoneName = Math.max(this._counters.zoneName, parseNumericSuffix(z.name, 'Zone_'));
    }
    for (const a of this._assets) {
      this._counters.assetId = Math.max(this._counters.assetId, parseNumericSuffix(a.assetId, 'asset_'));
    }
    for (const m of this._materials) {
      this._counters.materialId = Math.max(this._counters.materialId, parseNumericSuffix(m.materialId, 'mat_'));
      this._counters.materialName = Math.max(this._counters.materialName, parseNumericSuffix(m.name, 'Material_'));
    }
    for (const l of this._lights) {
      this._counters.lightId = Math.max(this._counters.lightId, parseNumericSuffix(l.lightId, 'light_'));
      this._counters.lightName = Math.max(this._counters.lightName, parseNumericSuffix(l.name, 'Light_'));
    }
    for (const s of this._spawnPoints) {
      this._counters.spawnId = Math.max(this._counters.spawnId, parseNumericSuffix(s.spawnId, 'spawn_'));
      this._counters.spawnName = Math.max(this._counters.spawnName, parseNumericSuffix(s.name, 'Spawn_'));
    }
    for (const t of this._triggers) {
      this._counters.triggerId = Math.max(this._counters.triggerId, parseNumericSuffix(t.triggerId, 'trig_'));
      this._counters.triggerName = Math.max(this._counters.triggerName, parseNumericSuffix(t.name, 'Trigger_'));
    }
    for (const p of this._prefabs) {
      this._counters.prefabId = Math.max(this._counters.prefabId, parseNumericSuffix(p.prefabId, 'prefab_'));
      this._counters.prefabName = Math.max(this._counters.prefabName, parseNumericSuffix(p.name, 'Prefab_'));
    }
    for (const tr of this._terrains) {
      this._counters.terrainId = Math.max(this._counters.terrainId, parseNumericSuffix(tr.terrainId, 'terrain_'));
      this._counters.terrainName = Math.max(this._counters.terrainName, parseNumericSuffix(tr.name, 'Terrain_'));
    }
    for (const h of this._promptHistory) {
      this._counters.promptId = Math.max(this._counters.promptId, parseNumericSuffix(h.promptId, 'prompt_'));
      this._counters.planId = Math.max(this._counters.planId, parseNumericSuffix(h.planId, 'plan_'));
    }
  }

  /**
   * Produces canonical serialized JSON data for world.json (Phase 4 + Phase 5).
   */
  serializeWorld() {
    return {
      version: this._version,
      zones: this._zones.map((z) => ({
        zoneId: z.zoneId,
        name: z.name,
        bounds: {
          min: [...z.bounds.min],
          max: [...z.bounds.max],
        },
        metadata: deepClone(z.metadata || {}),
      })),
      assets: this._assets.map((a) => normalizeAssetCatalog(a)),
      materials: this._materials.map((m) => ({
        materialId: m.materialId,
        name: m.name,
        color: m.color,
        roughness: m.roughness,
        metalness: m.metalness,
      })),
      lights: this._lights.map((l) => ({
        lightId: l.lightId,
        name: l.name,
        kind: l.kind,
        zoneId: l.zoneId,
        color: l.color,
        intensity: l.intensity,
        position: [...l.position],
        rotation: [...(l.rotation || [-45, 30, 0])],
        visible: l.visible !== undefined ? Boolean(l.visible) : true,
        metadata: deepClone(l.metadata || {}),
      })),
      spawnPoints: this._spawnPoints.map((s) => ({
        spawnId: s.spawnId,
        name: s.name,
        zoneId: s.zoneId,
        position: [...s.position],
        rotation: [...s.rotation],
        tag: s.tag,
        metadata: deepClone(s.metadata || {}),
      })),
      triggers: this._triggers.map((t) => ({
        triggerId: t.triggerId,
        name: t.name,
        zoneId: t.zoneId,
        bounds: {
          min: [...t.bounds.min],
          max: [...t.bounds.max],
        },
        onEnter: t.onEnter || '',
        onExit: t.onExit || '',
        metadata: deepClone(t.metadata || {}),
      })),
      prefabs: deepClone(this._prefabs),
      terrains: this._terrains.map((tr) => ({
        terrainId: tr.terrainId,
        name: tr.name,
        zoneId: tr.zoneId,
        width: tr.width,
        depth: tr.depth,
        resolution: tr.resolution,
        position: [...tr.position],
        heights: [...tr.heights],
      })),
      promptHistory: deepClone(this._promptHistory),
      ...(this._environment ? { environment: deepClone(this._environment) } : {}),
      objects: this._objects.map((o) => {
        const objType = normalizeObjectType(o.type);
        const isContainer = objType === 'group' || objType === 'building';
        const isProc = isProceduralType(objType) || Boolean(o.generator);
        return {
          objectId: o.objectId,
          type: objType,
          name: o.name,
          assetId: isContainer || isProc ? null : o.assetId,
          zoneId: o.zoneId || this._zones[0]?.zoneId || DEFAULT_ZONE.zoneId,
          parentId: o.parentId ?? null,
          transform: {
            position: [...o.transform.position],
            rotation: [...o.transform.rotation],
            scale: [...o.transform.scale],
          },
          visible: Boolean(o.visible),
          materialRef: o.materialRef ?? null,
          collision: o.collision
            ? {
                type: o.collision.type === 'none' ? 'none' : 'box',
                size: [...o.collision.size],
              }
            : createDefaultCollision([
                Math.abs(o.transform.scale[0] || 1),
                Math.abs(o.transform.scale[1] || 1),
                Math.abs(o.transform.scale[2] || 1),
              ]),
          prefabRef: o.prefabRef ? deepClone(o.prefabRef) : null,
          ...(o.generator ? { generator: deepClone(o.generator) } : {}),
          ...(Array.isArray(o.edits) && o.edits.length > 0 ? { edits: deepClone(o.edits) } : {}),
          metadata: deepClone(o.metadata || {}),
        };
      }),
    };
  }

  // ---- Internal mutation helpers (exclusively called by Commands / Storage) ----
  _insertObject(objData) {
    const normalized = deepClone(objData);
    normalized.type = normalizeObjectType(normalized.type);
    if (
      normalized.type === 'group' ||
      normalized.type === 'building' ||
      isProceduralType(normalized.type)
    ) {
      normalized.assetId = null;
    }
    if (!normalized.zoneId) {
      normalized.zoneId = this.getActiveZoneId();
    }
    if (normalized.materialRef === undefined) normalized.materialRef = null;
    if (!normalized.collision) {
      normalized.collision = createDefaultCollision([
        Math.abs(normalized.transform.scale[0] || 1),
        Math.abs(normalized.transform.scale[1] || 1),
        Math.abs(normalized.transform.scale[2] || 1),
      ]);
    }
    if (normalized.prefabRef === undefined) normalized.prefabRef = null;
    if (Array.isArray(normalized.edits) && normalized.edits.length === 0) {
      delete normalized.edits;
    }
    this._objects.push(normalized);
    this._syncCounters();
  }

  _removeObjectsByIds(idSet) {
    this._objects = this._objects.filter((o) => !idSet.has(o.objectId));
    const nextSelection = this._selection.filter((id) => !idSet.has(id));
    if (nextSelection.length !== this._selection.length) {
      this._selection = nextSelection;
    }
  }

  _patchObject(objectId, patch) {
    const target = this._objects.find((o) => o.objectId === objectId);
    if (!target) return false;
    if (patch.name !== undefined) target.name = patch.name;
    if (patch.visible !== undefined) target.visible = Boolean(patch.visible);
    if (patch.parentId !== undefined) target.parentId = patch.parentId ?? null;
    if (patch.zoneId !== undefined) target.zoneId = patch.zoneId;
    if (patch.type !== undefined) target.type = normalizeObjectType(patch.type);
    if (patch.assetId !== undefined) target.assetId = patch.assetId;
    if (patch.materialRef !== undefined) target.materialRef = patch.materialRef ?? null;
    if (patch.prefabRef !== undefined) {
      target.prefabRef = patch.prefabRef ? deepClone(patch.prefabRef) : null;
    }
    if (patch.collision !== undefined) {
      target.collision = {
        type: patch.collision.type === 'none' ? 'none' : 'box',
        size: [...patch.collision.size],
      };
    }
    if (patch.transform !== undefined) {
      if (patch.transform.position) target.transform.position = [...patch.transform.position];
      if (patch.transform.rotation) target.transform.rotation = [...patch.transform.rotation];
      if (patch.transform.scale) target.transform.scale = [...patch.transform.scale];
    }
    if (patch.metadata !== undefined) {
      target.metadata = deepClone(patch.metadata);
    }
    if (patch.generator !== undefined) {
      if (patch.generator) {
        target.generator = deepClone(patch.generator);
      } else {
        delete target.generator;
      }
    }
    if (patch.edits !== undefined) {
      if (Array.isArray(patch.edits) && patch.edits.length > 0) {
        target.edits = deepClone(patch.edits);
      } else {
        delete target.edits;
      }
    }
    this._syncCounters();
    return true;
  }

  _insertZone(zoneData) {
    this._zones.push(deepClone(zoneData));
    this._syncCounters();
  }

  _removeZoneById(zoneId) {
    this._zones = this._zones.filter((z) => z.zoneId !== zoneId);
    if (this._activeZoneId === zoneId) {
      this._activeZoneId = this._zones[0]?.zoneId || DEFAULT_ZONE.zoneId;
    }
  }

  _patchZone(zoneId, patch) {
    const target = this._zones.find((z) => z.zoneId === zoneId);
    if (!target) return false;
    if (patch.name !== undefined) target.name = patch.name;
    if (patch.bounds !== undefined) {
      target.bounds = { min: [...patch.bounds.min], max: [...patch.bounds.max] };
    }
    if (patch.metadata !== undefined) target.metadata = deepClone(patch.metadata);
    this._syncCounters();
    return true;
  }

  _insertAsset(assetData) {
    this._assets.push(normalizeAssetCatalog(assetData));
    this._syncCounters();
  }

  _patchAsset(assetId, patch) {
    const idx = this._assets.findIndex((a) => a.assetId === assetId);
    if (idx < 0) return false;
    const merged = {
      ...this._assets[idx],
      ...deepClone(patch),
      assetId,
    };
    this._assets[idx] = normalizeAssetCatalog(merged);
    this._syncCounters();
    return true;
  }

  _removeAssetById(assetId) {
    this._assets = this._assets.filter((a) => a.assetId !== assetId);
  }

  // ---- Material / Light / Spawn / Trigger / Prefab / Terrain mutators ----
  _insertMaterial(mat) { this._materials.push(deepClone(mat)); this._syncCounters(); }
  _removeMaterialById(id) { this._materials = this._materials.filter((m) => m.materialId !== id); }
  _patchMaterial(id, patch) {
    const t = this._materials.find((m) => m.materialId === id);
    if (!t) return false;
    Object.assign(t, deepClone(patch));
    this._syncCounters();
    return true;
  }

  _insertLight(light) { this._lights.push(deepClone(light)); this._syncCounters(); }
  _removeLightById(id) { this._lights = this._lights.filter((l) => l.lightId !== id); }
  _patchLight(id, patch) {
    const t = this._lights.find((l) => l.lightId === id);
    if (!t) return false;
    if (patch.name !== undefined) t.name = patch.name;
    if (patch.kind !== undefined) t.kind = patch.kind;
    if (patch.zoneId !== undefined) t.zoneId = patch.zoneId;
    if (patch.color !== undefined) t.color = patch.color;
    if (patch.intensity !== undefined) t.intensity = patch.intensity;
    if (patch.position !== undefined) t.position = [...patch.position];
    if (patch.rotation !== undefined) t.rotation = [...patch.rotation];
    if (patch.visible !== undefined) t.visible = Boolean(patch.visible);
    if (patch.metadata !== undefined) t.metadata = deepClone(patch.metadata);
    this._syncCounters();
    return true;
  }

  _insertSpawnPoint(sp) { this._spawnPoints.push(deepClone(sp)); this._syncCounters(); }
  _removeSpawnPointById(id) { this._spawnPoints = this._spawnPoints.filter((s) => s.spawnId !== id); }
  _patchSpawnPoint(id, patch) {
    const t = this._spawnPoints.find((s) => s.spawnId === id);
    if (!t) return false;
    if (patch.name !== undefined) t.name = patch.name;
    if (patch.zoneId !== undefined) t.zoneId = patch.zoneId;
    if (patch.tag !== undefined) t.tag = patch.tag;
    if (patch.position !== undefined) t.position = [...patch.position];
    if (patch.rotation !== undefined) t.rotation = [...patch.rotation];
    if (patch.metadata !== undefined) t.metadata = deepClone(patch.metadata);
    this._syncCounters();
    return true;
  }

  _insertTrigger(tr) { this._triggers.push(deepClone(tr)); this._syncCounters(); }
  _removeTriggerById(id) { this._triggers = this._triggers.filter((t) => t.triggerId !== id); }
  _patchTrigger(id, patch) {
    const t = this._triggers.find((x) => x.triggerId === id);
    if (!t) return false;
    if (patch.name !== undefined) t.name = patch.name;
    if (patch.zoneId !== undefined) t.zoneId = patch.zoneId;
    if (patch.bounds !== undefined) {
      t.bounds = { min: [...patch.bounds.min], max: [...patch.bounds.max] };
    }
    if (patch.onEnter !== undefined) t.onEnter = patch.onEnter;
    if (patch.onExit !== undefined) t.onExit = patch.onExit;
    if (patch.metadata !== undefined) t.metadata = deepClone(patch.metadata);
    this._syncCounters();
    return true;
  }

  _insertPrefab(pf) { this._prefabs.push(deepClone(pf)); this._syncCounters(); }
  _removePrefabById(id) { this._prefabs = this._prefabs.filter((p) => p.prefabId !== id); }
  _patchPrefab(id, patch) {
    const t = this._prefabs.find((p) => p.prefabId === id);
    if (!t) return false;
    if (patch.name !== undefined) t.name = patch.name;
    if (patch.nodes !== undefined) t.nodes = deepClone(patch.nodes);
    this._syncCounters();
    return true;
  }

  _insertTerrain(tr) { this._terrains.push(deepClone(tr)); this._syncCounters(); }
  _removeTerrainById(id) { this._terrains = this._terrains.filter((t) => t.terrainId !== id); }
  _patchTerrain(id, patch) {
    const t = this._terrains.find((x) => x.terrainId === id);
    if (!t) return false;
    if (patch.name !== undefined) t.name = patch.name;
    if (patch.zoneId !== undefined) t.zoneId = patch.zoneId;
    if (patch.heights !== undefined) t.heights = [...patch.heights];
    if (patch.position !== undefined) t.position = [...patch.position];
    this._syncCounters();
    return true;
  }

  replaceWorldData(
    worldJson,
    {
      resetToDefaultAssets = false,
      activeZoneId = null,
      selection = [],
      reason = 'load',
    } = {}
  ) {
    if (resetToDefaultAssets) {
      this._version = 4;
      this._zones = [deepClone(DEFAULT_ZONE)];
      this._assets = deepClone(DEFAULT_ASSETS);
      this._objects = [];
      this._materials = [];
      this._lights = [];
      this._spawnPoints = [];
      this._triggers = [];
      this._prefabs = [];
      this._terrains = [];
      this._promptHistory = [];
      this._environment = null;
      this._selection = [];
      this._activeZoneId = DEFAULT_ZONE.zoneId;
      this._counters = {
        objectId: 0, objectName: 0, groupName: 0, buildingName: 0,
        zoneId: 1, zoneName: 1, assetId: 1,
        materialId: 0, materialName: 0, lightId: 0, lightName: 0,
        spawnId: 0, spawnName: 0, triggerId: 0, triggerName: 0,
        prefabId: 0, prefabName: 0, terrainId: 0, terrainName: 0,
        promptId: 0, planId: 0,
      };
      this._syncCounters();
      this.emit('world:changed', { reason: 'reset' });
      this.emit('assets:changed', { reason: 'reset' });
      this.emit('selection:changed', { selection: [] });
      this.emit('zone:active-changed', { zoneId: this._activeZoneId });
      return;
    }

    const migrated = migrateWorldToLatest(worldJson);
    this._version = migrated.version ?? 4;
    this._zones =
      Array.isArray(migrated.zones) && migrated.zones.length > 0
        ? deepClone(migrated.zones)
        : [deepClone(DEFAULT_ZONE)];
    this._assets = deepClone(migrated.assets || []);
    this._materials = deepClone(migrated.materials || []);
    this._lights = deepClone(migrated.lights || []);
    this._spawnPoints = deepClone(migrated.spawnPoints || []);
    this._triggers = deepClone(migrated.triggers || []);
    this._prefabs = deepClone(migrated.prefabs || []);
    this._terrains = deepClone(migrated.terrains || []);
    this._promptHistory = deepClone(migrated.promptHistory || []);
    this._environment = migrated.environment ? deepClone(migrated.environment) : null;
    this._objects = deepClone(migrated.objects || []);

    const fallbackZoneId = this._zones[0].zoneId;
    this._activeZoneId =
      activeZoneId && this.hasZone(activeZoneId) ? activeZoneId : fallbackZoneId;
    this._selection = (selection || []).filter((id) => this.hasObject(id));
    this._counters = {
      objectId: 0, objectName: 0, groupName: 0, buildingName: 0,
      zoneId: 0, zoneName: 0, assetId: 0,
      materialId: 0, materialName: 0, lightId: 0, lightName: 0,
      spawnId: 0, spawnName: 0, triggerId: 0, triggerName: 0,
      prefabId: 0, prefabName: 0, terrainId: 0, terrainName: 0,
      promptId: 0, planId: 0,
    };
    this._syncCounters();
    this.emit('assets:changed', { reason });
    this.emit('world:changed', { reason });
    this.emit('selection:changed', { selection: [...this._selection] });
    this.emit('zone:active-changed', { zoneId: this._activeZoneId });
  }
}
