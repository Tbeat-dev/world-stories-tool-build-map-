/**
 * WorldState — Single Source of Truth for the World Editor (Phase 4 + Phase 5 AI Builder).
 * Supports Objects, Groups, Buildings, Zones, Materials, Lights, Spawn Points,
 * Collision, Triggers, Prefabs, Terrains, Asset Catalog, and AI Prompt History.
 */

import { buildAssetCatalogForLLM, normalizeAssetCatalog } from './ai/catalog.js';
import { MAX_PROMPT_HISTORY, appendPromptHistory, isAiObject } from './ai/provenance.js';
import { getCellKey, OPEN_WORLD_SCHEMA_VERSION, ZONE_WORLD_SCHEMA_VERSION } from './migration.js';
import { getRegionIdsAt, resolveRegionAt } from './regions.js';
import { SpatialHashIndex } from './spatialIndex.js';
import { DEFAULT_OPEN_WORLD_SETTINGS, normalizeOpenWorldSettings } from './streaming.js';
import { getTerrainTileKeys } from './terrainTiles.js';
import { createInstanceGroup, serializeInstanceGroup, instanceGroupPartitionKey, MAX_CELL_INSTANCE_COUNT } from './instanceGroups.js';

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

export const DEFAULT_LAYER = {
  layerId: 'layer_default',
  name: 'Default',
  visible: true,
  locked: false,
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
  if (cloned.schemaVersion === OPEN_WORLD_SCHEMA_VERSION) return cloned;
  const defaultZone = deepClone(DEFAULT_ZONE);
  const zones =
    Array.isArray(cloned.zones) && cloned.zones.length > 0
      ? deepClone(cloned.zones)
      : [defaultZone];
  const fallbackZoneId = zones[0].zoneId;

  return {
    schemaVersion: ZONE_WORLD_SCHEMA_VERSION,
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
      ...(l.castShadow ? { castShadow: true } : {}),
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
      ...(Array.isArray(tr.layers) ? { layers: deepClone(tr.layers) } : {}),
      ...(tr.materialRef ? { materialRef: tr.materialRef } : {}),
      ...(tr.splatTextureAssetId ? { splatTextureAssetId: tr.splatTextureAssetId } : {}),
      ...(Array.isArray(tr.splatRepeat) ? { splatRepeat: [...tr.splatRepeat] } : {}),
      ...(tr.metadata && Object.keys(tr.metadata).length > 0 ? { metadata: deepClone(tr.metadata) } : {}),
    })),
    promptHistory: Array.isArray(cloned.promptHistory)
      ? deepClone(cloned.promptHistory).slice(0, MAX_PROMPT_HISTORY)
      : [],
    ...(Array.isArray(cloned.cameraBookmarks) && cloned.cameraBookmarks.length > 0
      ? { cameraBookmarks: deepClone(cloned.cameraBookmarks) }
      : {}),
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
        ...(o.materialSlots && typeof o.materialSlots === 'object' ? { materialSlots: deepClone(o.materialSlots) } : {}),
        collision: o.collision
          ? {
              type: o.collision.type === 'none' ? 'none' : 'box',
              size: [...(o.collision.size || defaultColSize)],
            }
          : createDefaultCollision(defaultColSize),
        prefabRef: o.prefabRef ? deepClone(o.prefabRef) : null,
        ...(o.audio ? { audio: deepClone(o.audio) } : {}),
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
    this._schemaVersion = ZONE_WORLD_SCHEMA_VERSION;
    this._zones = [deepClone(DEFAULT_ZONE)];
    this._regions = [];
    this._layers = [deepClone(DEFAULT_LAYER)];
    this._worldSettings = { cellSize: 256, worldSeed: 1, activeLayerId: DEFAULT_LAYER.layerId };
    this._worldBlueprint = null;
    this._worldBlueprintRevision = 0;
    this._assets = deepClone(DEFAULT_ASSETS);
    this._objects = [];
    this._objectById = new Map();
    this._dirtyCellKeys = new Set();
    this._materials = [];
    this._lights = [];
    this._spawnPoints = [];
    this._triggers = [];
    this._prefabs = [];
    this._terrains = [];
    this._terrainTileSets = [];
    this._instanceGroups = [];
    this._instanceIdCounter = 0;
    this._instanceGroupCounter = 0;
    this._selectedInstance = null;
    this._promptHistory = [];
    this._cameraBookmarks = [];
    this._environment = null;
    this._spatialIndex = new SpatialHashIndex({ cellSize: 256 });

    this._selection = [];
    this._primarySelectionId = null;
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
      terrainTileSetId: 0,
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

  get schemaVersion() {
    return this._schemaVersion;
  }

  get isOpenWorld() {
    return this._schemaVersion === OPEN_WORLD_SCHEMA_VERSION;
  }

  getCellSize() {
    return this._worldSettings?.cellSize || 256;
  }

  getWorldCellKeys() {
    const cellSize = this.getCellSize();
    const origin = this._worldSettings?.worldOrigin || [0, 0];
    const size = this._worldSettings?.worldSize || [cellSize, cellSize];
    const minX = Math.floor((origin[0] - size[0] / 2) / cellSize);
    const maxX = Math.floor((origin[0] + size[0] / 2 - 1e-9) / cellSize);
    const minZ = Math.floor((origin[1] - size[1] / 2) / cellSize);
    const maxZ = Math.floor((origin[1] + size[1] / 2 - 1e-9) / cellSize);
    const keys = new Set();
    for (let x = minX; x <= maxX; x += 1) {
      for (let z = minZ; z <= maxZ; z += 1) keys.add(`${x},${z}`);
    }
    for (const object of this._objects) if (typeof object.cellKey === 'string') keys.add(object.cellKey);
    for (const set of this._terrainTileSets) {
      const bounds = set.worldBounds || set.legacySource?.bounds;
      for (const key of getTerrainTileKeys(bounds, this.getCellSize(), [0, 0])) keys.add(key);
    }
    for (const group of this._instanceGroups) keys.add(group.cellKey);
    return [...keys];
  }

  getDirtyCellKeys() {
    return [...this._dirtyCellKeys].sort();
  }

  markAllCellsClean() {
    this._dirtyCellKeys.clear();
  }

  markAllCellsDirty() {
    for (const key of this.getWorldCellKeys()) this._dirtyCellKeys.add(key);
  }

  getObjectAnchorCellKey(objectId) {
    let object = this._objectById.get(objectId);
    const seen = new Set();
    while (object?.parentId && !seen.has(object.objectId)) {
      seen.add(object.objectId);
      const parent = this._objectById.get(object.parentId);
      if (!parent) break;
      object = parent;
    }
    return object?.cellKey || null;
  }

  getWorldSettings() {
    return deepClone(this._worldSettings);
  }

  getWorldBlueprint() {
    return this._worldBlueprint ? deepClone(this._worldBlueprint) : null;
  }

  getWorldBlueprintRevision() {
    return this._worldBlueprintRevision;
  }

  get isStreamingEnabled() {
    return this.isOpenWorld && (
      this._worldSettings.worldSize[0] > this.getCellSize() ||
      this._worldSettings.worldSize[1] > this.getCellSize()
    );
  }

  updateWorldSettings(patch = {}) {
    if (!this.isOpenWorld || !patch || typeof patch !== 'object') return false;
    const next = normalizeOpenWorldSettings({ ...this._worldSettings, ...deepClone(patch) }, this._layers[0]?.layerId);
    if (JSON.stringify(next) === JSON.stringify(this._worldSettings)) return false;
    const cellSizeChanged = next.cellSize !== this._worldSettings.cellSize;
    this._worldSettings = next;
    if (cellSizeChanged) {
      for (const object of this._objects) {
        if (typeof object.cellKey === 'string') this._dirtyCellKeys.add(object.cellKey);
        object.cellKey = getCellKey(object.transform.position[0], object.transform.position[2], next.cellSize);
        this._dirtyCellKeys.add(object.cellKey);
      }
      this._spatialIndex.setCellSize(next.cellSize, this._objects);
    }
    this.emit('world:changed', { reason: 'world-settings' });
    return true;
  }

  getManualObjectCount() {
    return this._objects.filter((object) => !object.generatedBy && !object.metadata?.generatedBy).length;
  }

  getRegions() {
    return deepClone(this._regions);
  }

  getRegion(regionId) {
    const found = this._regions.find((region) => region.regionId === regionId);
    return found ? deepClone(found) : null;
  }

  getLayers() {
    return deepClone(this._layers);
  }

  getActiveLayerId() {
    return this._layers.some((layer) => layer.layerId === this._worldSettings.activeLayerId)
      ? this._worldSettings.activeLayerId
      : this._layers[0]?.layerId || DEFAULT_LAYER.layerId;
  }

  setActiveLayerId(layerId) {
    if (!this._layers.some((layer) => layer.layerId === layerId) || this.getActiveLayerId() === layerId) return false;
    this._worldSettings.activeLayerId = layerId;
    this.emit('layers:active-changed', { layerId });
    return true;
  }

  getLayer(layerId) {
    const found = this._layers.find((layer) => layer.layerId === layerId);
    return found ? deepClone(found) : null;
  }

  isLayerVisible(layerId) {
    return this._layers.find((layer) => layer.layerId === layerId)?.visible !== false;
  }

  isLayerLocked(layerId) {
    return this._layers.find((layer) => layer.layerId === layerId)?.locked === true;
  }

  getRegionIdsAt(position) {
    return getRegionIdsAt(position, this._regions);
  }

  getRegionAt(position) {
    return deepClone(resolveRegionAt(position, this._regions));
  }

  getObjectsInRegion(regionId) {
    return deepClone(this._objects.filter((object) => this.getRegionIdsAt(object.transform?.position).includes(regionId)));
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

  getCameraBookmarks() {
    return deepClone(this._cameraBookmarks);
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

  queryObjectsAABB(bounds) {
    return deepClone(this._spatialIndex.queryAABB(bounds));
  }

  queryObjectsRadius(center, radius) {
    return deepClone(this._spatialIndex.queryRadius(center, radius));
  }

  queryNearestObject(position, options = {}) {
    const result = this._spatialIndex.nearest(position, options);
    return result ? { object: deepClone(result.object), distance: result.distance } : null;
  }

  raycastObjects(origin, direction, options = {}) {
    const result = this._spatialIndex.raycast(origin, direction, options);
    return result ? deepClone(result) : null;
  }

  getObject(objectId) {
    const found = this._objectById.get(objectId);
    return found ? deepClone(found) : null;
  }

  hasObject(objectId) {
    return this._objectById.has(objectId);
  }

  searchObjects(query) {
    return deepClone(this._spatialIndex.search(query));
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
      if (obj.audio?.assetId === assetId) count += 1;
      if (obj.generator?.params?.materialId === assetId || obj.materialRef === assetId) count += 1;
      if (obj.materialSlots && typeof obj.materialSlots === 'object') {
        for (const refId of Object.values(obj.materialSlots)) {
          if (refId === assetId) count += 1;
        }
      }
    }
    for (const mat of this._materials) {
      if (mat.assetId === assetId) continue;
      for (const mapRef of Object.values(mat.maps || {})) {
        if (mapRef?.textureAssetId === assetId) count += 1;
      }
    }
    for (const asset of this._assets) {
      if (asset.assetId === assetId) continue;
      if (asset.type === 'material') {
        const linkedInMaterials = this._materials.some((m) => m.assetId === asset.assetId);
        if (!linkedInMaterials) {
          for (const mapRef of Object.values(asset.materialParams?.maps || {})) {
            if (mapRef?.textureAssetId === assetId) count += 1;
          }
        }
      } else if (Array.isArray(asset.materialSlots)) {
        for (const slot of asset.materialSlots) {
          if (slot?.materialAssetId === assetId || slot?.materialId === assetId) count += 1;
        }
      }
    }
    for (const tr of this._terrains) {
      if (tr.materialRef === assetId) count += 1;
      for (const layer of tr.layers || []) {
        if (layer?.materialId === assetId) count += 1;
      }
    }
    for (const ts of this._terrainTileSets) {
      if (ts.materialRef === assetId) count += 1;
      for (const layer of ts.layers || []) {
        if (layer?.materialId === assetId) count += 1;
      }
    }
    if (
      this._environment?.sky?.textureAssetId === assetId ||
      this._environment?.sky?.hdriAssetId === assetId ||
      this._environment?.celestial?.moon?.textureAssetId === assetId ||
      this._environment?.celestial?.stars?.milkyWayAssetId === assetId
    ) {
      count += 1;
    }
    return count;
  }

  // ---- Materials (4A) ----
  getMaterials() {
    return deepClone(this._materials);
  }

  getMaterial(materialId) {
    const found = this._materials.find((m) => m.materialId === materialId || m.assetId === materialId);
    return found ? deepClone(found) : null;
  }

  hasMaterial(materialId) {
    return this._materials.some((m) => m.materialId === materialId || m.assetId === materialId);
  }

  getObjectsByMaterial(materialId) {
    const linkedAsset = this._materials.find((m) => m.materialId === materialId)?.assetId || materialId;
    return deepClone(this._objects.filter((o) => {
      if (o.materialRef === materialId || o.materialRef === linkedAsset) return true;
      if (o.generator?.params?.materialId === materialId || o.generator?.params?.materialId === linkedAsset) return true;
      if (o.materialSlots && typeof o.materialSlots === 'object') {
        return Object.values(o.materialSlots).some((id) => id === materialId || id === linkedAsset);
      }
      return false;
    }));
  }

  getMaterialUsageCount(materialId) {
    const mat = this._materials.find((m) => m.materialId === materialId || m.assetId === materialId);
    const ids = new Set([materialId, mat?.materialId, mat?.assetId].filter(Boolean));
    let count = this.getObjectsByMaterial(materialId).length;
    for (const tr of this._terrains) {
      if (ids.has(tr.materialRef)) count += 1;
      for (const layer of tr.layers || []) {
        if (ids.has(layer?.materialId)) count += 1;
      }
    }
    for (const ts of this._terrainTileSets) {
      if (ids.has(ts.materialRef)) count += 1;
      for (const layer of ts.layers || []) {
        if (ids.has(layer?.materialId)) count += 1;
      }
    }
    for (const asset of this._assets) {
      if (Array.isArray(asset.materialSlots)) {
        for (const slot of asset.materialSlots) {
          if (ids.has(slot?.materialId) || ids.has(slot?.materialAssetId)) count += 1;
        }
      }
    }
    return count;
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

  getTerrainTileSets() {
    return deepClone(this._terrainTileSets);
  }

  getTerrainTileSet(terrainSetId) {
    const found = this._terrainTileSets.find((set) => set.terrainSetId === terrainSetId);
    return found ? deepClone(found) : null;
  }

  hasTerrainTileSet(terrainSetId) {
    return this._terrainTileSets.some((set) => set.terrainSetId === terrainSetId);
  }

  getInstanceGroups() { return this._instanceGroups.map(serializeInstanceGroup); }
  getInstanceGroupsForRendering() { return this._instanceGroups; }
  getInstanceGroupSummaries() {
    return this._instanceGroups.map((group) => ({
      groupId: group.groupId,
      cellKey: group.cellKey,
      assetId: group.assetId,
      layerId: group.layerId,
      count: group.count,
      firstInstanceId: group.instanceIds[0] ?? null,
      firstPosition: group.count ? Array.from(group.transforms.slice(0, 3)) : [0, 0, 0],
      drawDistance: group.drawDistance,
      windSway: Boolean(group.windSway),
      source: group.source,
    }));
  }
  getInstanceGroupCellKey(groupId) { return this._instanceGroups.find((group) => group.groupId === groupId)?.cellKey || null; }
  getInstanceGroupSummary(groupId) {
    const group = this._instanceGroups.find((entry) => entry.groupId === groupId);
    if (!group) return null;
    return {
      groupId: group.groupId,
      cellKey: group.cellKey,
      assetId: group.assetId,
      layerId: group.layerId,
      count: group.count,
      firstInstanceId: group.instanceIds[0] ?? null,
      firstPosition: group.count ? [group.transforms[0], group.transforms[1], group.transforms[2]] : [0, 0, 0],
      drawDistance: group.drawDistance,
      windSway: Boolean(group.windSway),
      source: group.source,
    };
  }
  getInstanceData(groupId, instanceId) {
    const group = this._instanceGroups.find((entry) => entry.groupId === groupId);
    const index = group ? group.instanceIds.indexOf(Number(instanceId)) : -1;
    if (!group || index < 0) return null;
    const offset = index * 8;
    return {
      groupId,
      instanceId: Number(instanceId),
      transform: Array.from(group.transforms.slice(offset, offset + 8)),
      provenance: group.provenance[index] ? deepClone(group.provenance[index]) : null,
    };
  }
  getInstanceGroup(groupId) {
    const found = this._instanceGroups.find((group) => group.groupId === groupId);
    return found ? serializeInstanceGroup(found) : null;
  }
  hasInstanceGroup(groupId) { return this._instanceGroups.some((group) => group.groupId === groupId); }
  getFoliageInstanceCount() { return this._instanceGroups.reduce((sum, group) => sum + group.count, 0); }
  setSelectedInstance(selection) {
    const group = selection ? this._instanceGroups.find((entry) => entry.groupId === selection.groupId) : null;
    const next = group && Number.isInteger(Number(selection.instanceId)) && group.instanceIds.includes(Number(selection.instanceId))
      ? { groupId: selection.groupId, instanceId: Number(selection.instanceId) }
      : null;
    if (JSON.stringify(next) === JSON.stringify(this._selectedInstance)) return;
    if (next && this._selection.length > 0) {
      this._selection = [];
      this._primarySelectionId = null;
      this.emit('selection:changed', { selection: [], primaryId: null });
    }
    this._selectedInstance = next;
    this.emit('instance-selection:changed', { selection: next ? { ...next } : null });
  }
  getSelectedInstance() { return this._selectedInstance ? { ...this._selectedInstance } : null; }

  // ---- Multi-Select ----
  getSelection() {
    return [...this._selection];
  }

  getSelectionSet() {
    return new Set(this._selection);
  }

  getPrimarySelectionId() {
    if (this._primarySelectionId && this._selection.includes(this._primarySelectionId)) {
      return this._primarySelectionId;
    }
    return this._selection.length > 0 ? this._selection[0] : null;
  }

  getSelectedObjectId() {
    return this.getPrimarySelectionId();
  }

  setSelection(objectIds, { primaryId = undefined } = {}) {
    const validIds = [];
    const seen = new Set();
    for (const id of objectIds || []) {
      if (typeof id === 'string' && !seen.has(id) && this.hasObject(id)) {
        seen.add(id);
        validIds.push(id);
      }
    }
    if (this._selectedInstance) this.setSelectedInstance(null);
    let nextPrimary = null;
    if (validIds.length > 0) {
      if (typeof primaryId === 'string' && seen.has(primaryId)) {
        nextPrimary = primaryId;
      } else if (primaryId === null) {
        nextPrimary = validIds[validIds.length - 1];
      } else if (this._primarySelectionId && seen.has(this._primarySelectionId)) {
        nextPrimary = this._primarySelectionId;
      } else {
        nextPrimary = validIds[0];
      }
    }
    const prev = this._selection;
    const same =
      prev.length === validIds.length &&
      prev.every((v, i) => v === validIds[i]) &&
      this._primarySelectionId === nextPrimary;
    if (same) return;
    this._selection = validIds;
    this._primarySelectionId = nextPrimary;
    this.emit('selection:changed', {
      selection: [...this._selection],
      primaryId: this._primarySelectionId,
    });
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
      this.hasTerrain(id) ||
      this.hasTerrainTileSet(id)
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
  generateTerrainTileSetId() { return this._genUniqueId('terrainTileSetId', 'tileset_'); }
  generateInstanceGroupId() { this._instanceGroupCounter += 1; return `igroup_${String(this._instanceGroupCounter).padStart(5, '0')}`; }
  generateInstanceId() { this._instanceIdCounter += 1; return this._instanceIdCounter; }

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
    for (const set of this._terrainTileSets) {
      this._counters.terrainTileSetId = Math.max(this._counters.terrainTileSetId, parseNumericSuffix(set.terrainSetId, 'tileset_'));
    }
    for (const group of this._instanceGroups) {
      this._instanceGroupCounter = Math.max(this._instanceGroupCounter, parseNumericSuffix(group.groupId, 'igroup_'));
      for (const id of group.instanceIds) this._instanceIdCounter = Math.max(this._instanceIdCounter, id);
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
    const zoneWorld = {
      schemaVersion: this._schemaVersion,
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
        ...(m.assetId ? { assetId: m.assetId } : {}),
        ...(m.opacity !== undefined ? { opacity: m.opacity } : {}),
        ...(m.alphaMode ? { alphaMode: m.alphaMode } : {}),
        ...(m.alphaCutoff !== undefined ? { alphaCutoff: m.alphaCutoff } : {}),
        ...(m.doubleSided !== undefined ? { doubleSided: Boolean(m.doubleSided) } : {}),
        ...(m.emissiveColor ? { emissiveColor: m.emissiveColor } : {}),
        ...(m.emissiveIntensity !== undefined ? { emissiveIntensity: m.emissiveIntensity } : {}),
        ...(m.normalScale !== undefined ? { normalScale: m.normalScale } : {}),
        ...(m.aoIntensity !== undefined ? { aoIntensity: m.aoIntensity } : {}),
        ...(Array.isArray(m.uvTile) ? { uvTile: [...m.uvTile] } : {}),
        ...(Array.isArray(m.uvOffset) ? { uvOffset: [...m.uvOffset] } : {}),
        ...(m.uvRotation !== undefined ? { uvRotation: m.uvRotation } : {}),
        ...(m.maps ? { maps: deepClone(m.maps) } : {}),
      })),
      lights: this._lights.map((l) => ({
        lightId: l.lightId,
        name: l.name,
        kind: l.kind,
        zoneId: l.zoneId || l.legacyZoneId,
        color: l.color,
        intensity: l.intensity,
        position: [...l.position],
        rotation: [...(l.rotation || [-45, 30, 0])],
        visible: l.visible !== undefined ? Boolean(l.visible) : true,
        ...(l.castShadow ? { castShadow: true } : {}),
        metadata: deepClone(l.metadata || {}),
      })),
      spawnPoints: this._spawnPoints.map((s) => ({
        spawnId: s.spawnId,
        name: s.name,
        zoneId: s.zoneId || s.legacyZoneId,
        position: [...s.position],
        rotation: [...s.rotation],
        tag: s.tag,
        metadata: deepClone(s.metadata || {}),
      })),
      triggers: this._triggers.map((t) => ({
        triggerId: t.triggerId,
        name: t.name,
        zoneId: t.zoneId || t.legacyZoneId,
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
        zoneId: tr.zoneId || tr.legacyZoneId,
        width: tr.width,
        depth: tr.depth,
        resolution: tr.resolution,
        position: [...tr.position],
        heights: [...tr.heights],
        ...(Array.isArray(tr.layers) ? { layers: deepClone(tr.layers) } : {}),
        ...(tr.materialRef ? { materialRef: tr.materialRef } : {}),
        ...(tr.splatTextureAssetId ? { splatTextureAssetId: tr.splatTextureAssetId } : {}),
        ...(Array.isArray(tr.splatRepeat) ? { splatRepeat: [...tr.splatRepeat] } : {}),
        ...(tr.metadata && Object.keys(tr.metadata).length > 0 ? { metadata: deepClone(tr.metadata) } : {}),
      })),
      promptHistory: deepClone(this._promptHistory),
      ...(this._environment ? { environment: deepClone(this._environment) } : {}),
      ...(this._cameraBookmarks.length > 0 ? { cameraBookmarks: deepClone(this._cameraBookmarks) } : {}),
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
          ...(o.materialSlots && typeof o.materialSlots === 'object' ? { materialSlots: deepClone(o.materialSlots) } : {}),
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
          ...(o.audio ? { audio: deepClone(o.audio) } : {}),
          ...(o.generator ? { generator: deepClone(o.generator) } : {}),
          ...(Array.isArray(o.edits) && o.edits.length > 0 ? { edits: deepClone(o.edits) } : {}),
          metadata: deepClone(o.metadata || {}),
        };
      }),
    };
    if (!this.isOpenWorld) return zoneWorld;

    const objects = zoneWorld.objects.map((object, index) => {
      const stateObject = this._objects[index];
      const { zoneId, ...serialized } = object;
      const position = serialized.transform.position;
      return {
        ...serialized,
        legacyZoneId: stateObject.legacyZoneId ?? stateObject.zoneId ?? zoneId ?? null,
        cellKey: stateObject.cellKey || getCellKey(position[0], position[2], this.getCellSize()),
        layerId: stateObject.layerId || this._layers[0]?.layerId || DEFAULT_LAYER.layerId,
        regionIds: this.getRegionIdsAt(position),
      };
    });
    const cellIndex = {};
    for (const object of objects) {
      if (!cellIndex[object.cellKey]) {
        cellIndex[object.cellKey] = { objects: [], groups: [], bytes: 0, checksum: null, version: 1 };
      }
      const cell = cellIndex[object.cellKey];
      cell.objects.push(object.objectId);
      if (object.type === 'group' || object.type === 'building') cell.groups.push(object.objectId);
      cell.bytes += JSON.stringify(object).length;
    }
    const instanceGroups = this._instanceGroups.map(serializeInstanceGroup);
    for (const group of instanceGroups) {
      if (!cellIndex[group.cellKey]) cellIndex[group.cellKey] = { objects: [], groups: [], bytes: 0, checksum: null, version: 1 };
      const entry = cellIndex[group.cellKey];
      entry.instanceGroups ||= [];
      entry.instanceGroups.push(group.groupId);
      entry.bytes += JSON.stringify(group).length;
    }
    const convertLegacyRefs = (records) => records.map((record) => {
      const { zoneId, ...rest } = record;
      return { ...rest, legacyZoneId: record.legacyZoneId ?? zoneId ?? null };
    });
    const openWorld = {
      ...zoneWorld,
      schemaVersion: OPEN_WORLD_SCHEMA_VERSION,
      regions: deepClone(this._regions),
      layers: deepClone(this._layers),
      worldSettings: deepClone(this._worldSettings),
      ...(this._worldBlueprint ? { worldBlueprint: deepClone(this._worldBlueprint) } : {}),
      cellIndex,
      legacyZones: zoneWorld.zones,
      objects,
      lights: convertLegacyRefs(zoneWorld.lights),
      spawnPoints: convertLegacyRefs(zoneWorld.spawnPoints),
      triggers: convertLegacyRefs(zoneWorld.triggers),
      terrains: convertLegacyRefs(zoneWorld.terrains),
      terrainTileSets: deepClone(this._terrainTileSets),
      instanceGroups,
      terrainMode: this._terrainTileSets.length > 0
        ? (this._terrains.length > 0 ? 'hybrid' : 'tiled')
        : 'legacy',
    };
    delete openWorld.zones;
    return openWorld;
  }

  // ---- Internal mutation helpers (exclusively called by Commands / Storage) ----
  _insertObject(objData) {
    const normalized = deepClone(objData);
    if (
      this.isOpenWorld &&
      !normalized.generatedBy &&
      !normalized.metadata?.generatedBy &&
      this.getManualObjectCount() >= this._worldSettings.manualObjectLimit
    ) {
      throw new Error(`Đã đạt giới hạn ${this._worldSettings.manualObjectLimit.toLocaleString()} Object thủ công của World.`);
    }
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
    if (this.isOpenWorld) {
      normalized.legacyZoneId = normalized.legacyZoneId ?? normalized.zoneId;
      normalized.cellKey = getCellKey(
        normalized.transform.position[0],
        normalized.transform.position[2],
        this.getCellSize()
      );
      const requestedLayerId = normalized.layerId || this.getActiveLayerId();
      if (!normalized.layerId && this.isLayerLocked(requestedLayerId)) {
        throw new Error(`Layer "${this.getLayer(requestedLayerId)?.name || requestedLayerId}" đang bị khóa.`);
      }
      normalized.layerId = this._layers.some((layer) => layer.layerId === requestedLayerId)
        ? requestedLayerId
        : this._layers[0]?.layerId || DEFAULT_LAYER.layerId;
      normalized.regionIds = this.getRegionIdsAt(normalized.transform.position);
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
    if (normalized.locked !== undefined) normalized.locked = Boolean(normalized.locked);
    if (normalized.order !== undefined && !Number.isFinite(Number(normalized.order))) {
      delete normalized.order;
    } else if (normalized.order !== undefined) {
      normalized.order = Number(normalized.order);
    }
    if (Array.isArray(normalized.edits) && normalized.edits.length === 0) {
      delete normalized.edits;
    }
    this._objects.push(normalized);
    this._objectById.set(normalized.objectId, normalized);
    this._spatialIndex.insert(normalized);
    if (this.isOpenWorld && normalized.cellKey) this._dirtyCellKeys.add(normalized.cellKey);
    this._syncCounters();
  }

  _removeObjectsByIds(idSet) {
    for (const id of idSet) {
      const object = this._objectById.get(id);
      if (object?.cellKey) this._dirtyCellKeys.add(object.cellKey);
      this._spatialIndex.remove(id);
      this._objectById.delete(id);
    }
    this._objects = this._objects.filter((o) => !idSet.has(o.objectId));
    const nextSelection = this._selection.filter((id) => !idSet.has(id));
    if (nextSelection.length !== this._selection.length) {
      this._selection = nextSelection;
    }
    if (!this._selection.includes(this._primarySelectionId)) {
      this._primarySelectionId = this._selection[0] || null;
    }
  }

  _patchObject(objectId, patch) {
    const target = this._objects.find((o) => o.objectId === objectId);
    if (!target) return false;
    const previousCellKey = target.cellKey;
    if (patch.name !== undefined) target.name = patch.name;
    if (patch.visible !== undefined) target.visible = Boolean(patch.visible);
    if (patch.locked !== undefined) target.locked = Boolean(patch.locked);
    if (patch.order !== undefined) {
      if (patch.order === null) delete target.order;
      else if (Number.isFinite(Number(patch.order))) target.order = Number(patch.order);
    }
    if (patch.parentId !== undefined) target.parentId = patch.parentId ?? null;
    if (patch.zoneId !== undefined) target.zoneId = patch.zoneId;
    if (patch.layerId !== undefined && this.isOpenWorld && this._layers.some((layer) => layer.layerId === patch.layerId)) {
      target.layerId = patch.layerId;
    }
    if (patch.type !== undefined) target.type = normalizeObjectType(patch.type);
    if (patch.assetId !== undefined) target.assetId = patch.assetId;
    if (patch.materialRef !== undefined) target.materialRef = patch.materialRef ?? null;
    if (patch.materialSlots !== undefined) {
      if (patch.materialSlots && typeof patch.materialSlots === 'object' && Object.keys(patch.materialSlots).length > 0) {
        target.materialSlots = deepClone(patch.materialSlots);
      } else {
        delete target.materialSlots;
      }
    }
    if (patch.prefabRef !== undefined) {
      target.prefabRef = patch.prefabRef ? deepClone(patch.prefabRef) : null;
    }
    if (patch.audio !== undefined) {
      if (patch.audio) target.audio = deepClone(patch.audio);
      else delete target.audio;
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
    if (this.isOpenWorld) {
      target.legacyZoneId = target.legacyZoneId ?? target.zoneId ?? null;
      target.cellKey = getCellKey(target.transform.position[0], target.transform.position[2], this.getCellSize());
      target.regionIds = this.getRegionIdsAt(target.transform.position);
      if (previousCellKey) this._dirtyCellKeys.add(previousCellKey);
      if (target.cellKey) this._dirtyCellKeys.add(target.cellKey);
    }
    this._spatialIndex.update(target);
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

  _refreshObjectRegionIds() {
    if (!this.isOpenWorld) return;
    for (const object of this._objects) {
      object.regionIds = this.getRegionIdsAt(object.transform?.position);
    }
  }

  _setWorldBlueprint(blueprint) {
    if (!this.isOpenWorld) throw new Error('WorldBlueprint requires an Open World project.');
    this._worldBlueprint = blueprint ? deepClone(blueprint) : null;
    this._worldBlueprintRevision += 1;
    this.emit('world:changed', { reason: 'world-blueprint' });
  }

  _insertRegion(region) {
    this._regions.push(deepClone(region));
    this._refreshObjectRegionIds();
    this.emit('regions:changed', { reason: 'create', regionId: region.regionId });
  }

  _removeRegionById(regionId) {
    const prevLength = this._regions.length;
    this._regions = this._regions.filter((region) => region.regionId !== regionId);
    if (this._regions.length === prevLength) return false;
    this._refreshObjectRegionIds();
    this.emit('regions:changed', { reason: 'delete', regionId });
    return true;
  }

  _patchRegion(regionId, patch) {
    const target = this._regions.find((region) => region.regionId === regionId);
    if (!target) return false;
    Object.assign(target, deepClone(patch));
    this._refreshObjectRegionIds();
    this.emit('regions:changed', { reason: 'update', regionId });
    return true;
  }

  _insertLayer(layer) {
    this._layers.push(deepClone(layer));
    this.emit('layers:changed', { reason: 'create', layerId: layer.layerId });
  }

  _patchLayer(layerId, patch) {
    const target = this._layers.find((layer) => layer.layerId === layerId);
    if (!target) return false;
    Object.assign(target, deepClone(patch));
    this.emit('layers:changed', { reason: 'update', layerId });
    return true;
  }

  _removeLayerById(layerId) {
    if (this._layers.length <= 1 || !this._layers.some((layer) => layer.layerId === layerId)) return false;
    const fallbackLayerId = this._layers.find((layer) => layer.layerId !== layerId)?.layerId;
    this._layers = this._layers.filter((layer) => layer.layerId !== layerId);
    for (const object of this._objects) {
      if (object.layerId === layerId) object.layerId = fallbackLayerId;
    }
    this.emit('layers:changed', { reason: 'delete', layerId });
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
    if (patch.castShadow !== undefined) t.castShadow = Boolean(patch.castShadow);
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
    if (patch.layers !== undefined) t.layers = deepClone(patch.layers);
    if (patch.materialRef !== undefined) {
      if (patch.materialRef) t.materialRef = patch.materialRef;
      else delete t.materialRef;
    }
    this._syncCounters();
    return true;
  }

  _patchTerrainTileSet(id, patch = {}) {
    const t = this._terrainTileSets.find((x) => x.terrainSetId === id);
    if (!t) return false;
    if (patch.name !== undefined) t.name = patch.name;
    if (patch.layers !== undefined) t.layers = deepClone(patch.layers);
    if (patch.materialRef !== undefined) {
      if (patch.materialRef) t.materialRef = patch.materialRef;
      else delete t.materialRef;
    }
    if (patch.metadata !== undefined) t.metadata = deepClone(patch.metadata);
    const bounds = t.worldBounds || t.legacySource?.bounds;
    for (const key of getTerrainTileKeys(bounds, this.getCellSize(), [0, 0])) this._dirtyCellKeys.add(key);
    this._syncCounters();
    return true;
  }

  _insertTerrainTileSet(set) {
    if (this.hasTerrainTileSet(set?.terrainSetId)) throw new Error(`Terrain Tile Set "${set?.terrainSetId}" already exists.`);
    this._terrainTileSets.push(deepClone(set));
    const bounds = set.worldBounds || set.legacySource?.bounds;
    for (const key of getTerrainTileKeys(bounds, this.getCellSize(), [0, 0])) this._dirtyCellKeys.add(key);
    this._syncCounters();
  }
  _removeTerrainTileSetById(id) {
    const current = this._terrainTileSets.find((set) => set.terrainSetId === id);
    const bounds = current?.worldBounds || current?.legacySource?.bounds;
    for (const key of getTerrainTileKeys(bounds, this.getCellSize(), [0, 0])) this._dirtyCellKeys.add(key);
    this._terrainTileSets = this._terrainTileSets.filter((set) => set.terrainSetId !== id);
  }
  _replaceTerrainTileSet(set, tileKeys = []) {
    const index = this._terrainTileSets.findIndex((entry) => entry.terrainSetId === set?.terrainSetId);
    if (index < 0) return false;
    this._terrainTileSets[index] = deepClone(set);
    const keys = tileKeys.length ? tileKeys : getTerrainTileKeys(set.worldBounds || set.legacySource?.bounds, this.getCellSize(), [0, 0]);
    for (const key of keys) this._dirtyCellKeys.add(key);
    return true;
  }

  _insertInstanceGroup(group) {
    const normalized = createInstanceGroup(group);
    if (this.hasInstanceGroup(normalized.groupId)) throw new Error(`Instance Group "${normalized.groupId}" already exists.`);
    if (!this._layers.some((layer) => layer.layerId === normalized.layerId)) throw new Error(`Instance Group Layer "${normalized.layerId}" does not exist.`);
    if (!this.hasAsset(normalized.assetId)) throw new Error(`Instance Group Asset "${normalized.assetId}" does not exist.`);
    if (this._instanceGroups.some((entry) => instanceGroupPartitionKey(entry) === instanceGroupPartitionKey(normalized))) {
      throw new Error(`Instance Group for ${normalized.cellKey}, ${normalized.assetId}, ${normalized.layerId} already exists.`);
    }
    if (this.getFoliageInstanceCount() + normalized.count > this._worldSettings.foliageInstanceLimit) {
      throw new Error(`World foliage limit ${this._worldSettings.foliageInstanceLimit.toLocaleString()} would be exceeded.`);
    }
    const cellCount = this._instanceGroups.filter((entry) => entry.cellKey === normalized.cellKey).reduce((sum, entry) => sum + entry.count, 0);
    if (cellCount + normalized.count > MAX_CELL_INSTANCE_COUNT) throw new Error(`Cell ${normalized.cellKey} foliage limit ${MAX_CELL_INSTANCE_COUNT.toLocaleString()} would be exceeded.`);
    this._instanceGroups.push(normalized);
    this._dirtyCellKeys.add(normalized.cellKey);
    this._syncCounters();
  }

  _replaceInstanceGroup(group) {
    const index = this._instanceGroups.findIndex((entry) => entry.groupId === group?.groupId);
    if (index < 0) return false;
    const normalized = createInstanceGroup(group);
    const previous = this._instanceGroups[index];
    if (normalized.cellKey !== previous.cellKey || normalized.assetId !== previous.assetId || normalized.layerId !== previous.layerId) {
      throw new Error('Instance Group Cell, Asset, and Layer partition fields are immutable.');
    }
    if (this._instanceGroups.some((entry, entryIndex) => entryIndex !== index && instanceGroupPartitionKey(entry) === instanceGroupPartitionKey(normalized))) {
      throw new Error(`Instance Group for ${normalized.cellKey}, ${normalized.assetId}, ${normalized.layerId} already exists.`);
    }
    const total = this.getFoliageInstanceCount() - this._instanceGroups[index].count + normalized.count;
    if (total > this._worldSettings.foliageInstanceLimit) throw new Error(`World foliage limit ${this._worldSettings.foliageInstanceLimit.toLocaleString()} would be exceeded.`);
    const cellCount = this._instanceGroups.filter((entry) => entry.cellKey === normalized.cellKey).reduce((sum, entry) => sum + entry.count, 0) - this._instanceGroups[index].count + normalized.count;
    if (cellCount > MAX_CELL_INSTANCE_COUNT) throw new Error(`Cell ${normalized.cellKey} foliage limit ${MAX_CELL_INSTANCE_COUNT.toLocaleString()} would be exceeded.`);
    this._instanceGroups[index] = normalized;
    this._dirtyCellKeys.add(normalized.cellKey);
    this._syncCounters();
    return true;
  }

  _removeInstanceGroup(groupId) {
    const group = this._instanceGroups.find((entry) => entry.groupId === groupId);
    if (!group) return null;
    this._instanceGroups = this._instanceGroups.filter((entry) => entry.groupId !== groupId);
    this._dirtyCellKeys.add(group.cellKey);
    if (this._selectedInstance?.groupId === groupId) this.setSelectedInstance(null);
    return serializeInstanceGroup(group);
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
      this._schemaVersion = ZONE_WORLD_SCHEMA_VERSION;
      this._zones = [deepClone(DEFAULT_ZONE)];
      this._regions = [];
      this._layers = [deepClone(DEFAULT_LAYER)];
      this._worldSettings = { cellSize: 256, worldSeed: 1, activeLayerId: DEFAULT_LAYER.layerId };
      this._worldBlueprint = null;
      this._worldBlueprintRevision += 1;
      this._assets = deepClone(DEFAULT_ASSETS);
      this._objects = [];
      this._objectById.clear();
      this._dirtyCellKeys.clear();
      this._materials = [];
      this._lights = [];
      this._spawnPoints = [];
      this._triggers = [];
      this._prefabs = [];
      this._terrains = [];
      this._terrainTileSets = [];
      this._instanceGroups = [];
      this._selectedInstance = null;
      this._instanceIdCounter = 0;
      this._instanceGroupCounter = 0;
      this._promptHistory = [];
      this._cameraBookmarks = [];
      this._environment = null;
      this._spatialIndex.setCellSize(256, []);
      this._selection = [];
      this._primarySelectionId = null;
      this._activeZoneId = DEFAULT_ZONE.zoneId;
      this._counters = {
        objectId: 0, objectName: 0, groupName: 0, buildingName: 0,
        zoneId: 1, zoneName: 1, assetId: 1,
        materialId: 0, materialName: 0, lightId: 0, lightName: 0,
        spawnId: 0, spawnName: 0, triggerId: 0, triggerName: 0,
        prefabId: 0, prefabName: 0, terrainId: 0, terrainName: 0, terrainTileSetId: 0,
        promptId: 0, planId: 0,
      };
      this._syncCounters();
      this.emit('world:changed', { reason: 'reset' });
      this.emit('assets:changed', { reason: 'reset' });
      this.emit('selection:changed', { selection: [], primaryId: null });
      this.emit('zone:active-changed', { zoneId: this._activeZoneId });
      return;
    }

    const migrated = migrateWorldToLatest(worldJson);
    this._version = migrated.version ?? 4;
    this._schemaVersion = migrated.schemaVersion === OPEN_WORLD_SCHEMA_VERSION
      ? OPEN_WORLD_SCHEMA_VERSION
      : ZONE_WORLD_SCHEMA_VERSION;
    this._zones = this.isOpenWorld
      ? (Array.isArray(migrated.legacyZones) && migrated.legacyZones.length > 0
          ? deepClone(migrated.legacyZones)
          : [deepClone(DEFAULT_ZONE)])
      : (Array.isArray(migrated.zones) && migrated.zones.length > 0
          ? deepClone(migrated.zones)
          : [deepClone(DEFAULT_ZONE)]);
    this._regions = this.isOpenWorld ? deepClone(migrated.regions || []) : [];
    this._layers = this.isOpenWorld && Array.isArray(migrated.layers) && migrated.layers.length > 0
      ? deepClone(migrated.layers)
      : [deepClone(DEFAULT_LAYER)];
    this._worldSettings = this.isOpenWorld
      ? normalizeOpenWorldSettings({ ...DEFAULT_OPEN_WORLD_SETTINGS, ...(migrated.worldSettings || {}) }, this._layers[0]?.layerId)
      : { cellSize: 256, worldSeed: 1, activeLayerId: DEFAULT_LAYER.layerId };
    this._worldBlueprint = this.isOpenWorld && migrated.worldBlueprint
      ? deepClone(migrated.worldBlueprint)
      : null;
    this._worldBlueprintRevision += 1;
    const configuredCellSize = Number(this._worldSettings.cellSize);
    this._worldSettings.cellSize = Number.isFinite(configuredCellSize) && configuredCellSize > 0
      ? configuredCellSize
      : 256;
    if (!this._layers.some((layer) => layer.layerId === this._worldSettings.activeLayerId)) {
      this._worldSettings.activeLayerId = this._layers[0]?.layerId || DEFAULT_LAYER.layerId;
    }
    this._assets = deepClone(migrated.assets || []);
    this._materials = deepClone(migrated.materials || []);
    this._lights = deepClone(migrated.lights || []);
    this._spawnPoints = deepClone(migrated.spawnPoints || []);
    this._triggers = deepClone(migrated.triggers || []);
    this._prefabs = deepClone(migrated.prefabs || []);
    this._terrains = deepClone(migrated.terrains || []);
    this._terrainTileSets = this.isOpenWorld ? deepClone(migrated.terrainTileSets || []) : [];
    this._instanceGroups = this.isOpenWorld ? (migrated.instanceGroups || []).map((group) => createInstanceGroup(group)) : [];
    this._selectedInstance = null;
    this._promptHistory = deepClone(migrated.promptHistory || []);
    this._cameraBookmarks = Array.isArray(migrated.cameraBookmarks) ? deepClone(migrated.cameraBookmarks) : [];
    this._environment = migrated.environment ? deepClone(migrated.environment) : null;
    this._objects = deepClone(migrated.objects || []);
    this._dirtyCellKeys.clear();
    if (this.isOpenWorld) {
      const fallbackZoneId = this._zones[0]?.zoneId || DEFAULT_ZONE.zoneId;
      this._objects = this._objects.map((object) => {
        const position = object.transform?.position || [0, 0, 0];
        return {
          ...object,
          legacyZoneId: object.legacyZoneId ?? object.zoneId ?? null,
          zoneId: object.zoneId ?? object.legacyZoneId ?? fallbackZoneId,
          cellKey: getCellKey(position[0], position[2], this.getCellSize()),
          layerId: this._layers.some((layer) => layer.layerId === object.layerId)
            ? object.layerId
            : this._layers[0].layerId,
          regionIds: this.getRegionIdsAt(position),
        };
      });
    }
    this._objectById = new Map(this._objects.map((object) => [object.objectId, object]));
    this._spatialIndex.setCellSize(this.getCellSize(), this._objects);

    const fallbackZoneId = this._zones[0].zoneId;
    if (this.isOpenWorld) {
      this._lights = this._lights.map((item) => ({ ...item, zoneId: item.zoneId ?? item.legacyZoneId ?? fallbackZoneId }));
      this._spawnPoints = this._spawnPoints.map((item) => ({ ...item, zoneId: item.zoneId ?? item.legacyZoneId ?? fallbackZoneId }));
      this._triggers = this._triggers.map((item) => ({ ...item, zoneId: item.zoneId ?? item.legacyZoneId ?? fallbackZoneId }));
      this._terrains = this._terrains.map((item) => ({ ...item, zoneId: item.zoneId ?? item.legacyZoneId ?? fallbackZoneId }));
    }
    this._activeZoneId =
      activeZoneId && this.hasZone(activeZoneId) ? activeZoneId : fallbackZoneId;
    this._selection = (selection || []).filter((id) => this.hasObject(id));
    this._primarySelectionId = this._selection[0] || null;
    this._counters = {
      objectId: 0, objectName: 0, groupName: 0, buildingName: 0,
      zoneId: 0, zoneName: 0, assetId: 0,
      materialId: 0, materialName: 0, lightId: 0, lightName: 0,
      spawnId: 0, spawnName: 0, triggerId: 0, triggerName: 0,
      prefabId: 0, prefabName: 0, terrainId: 0, terrainName: 0, terrainTileSetId: 0,
      promptId: 0, planId: 0,
    };
    this._syncCounters();
    this.emit('assets:changed', { reason });
    this.emit('world:changed', { reason });
    this.emit('selection:changed', { selection: [...this._selection], primaryId: this._primarySelectionId });
    this.emit('zone:active-changed', { zoneId: this._activeZoneId });
  }
}
