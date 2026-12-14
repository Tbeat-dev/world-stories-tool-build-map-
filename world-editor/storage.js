/**
 * Storage Module (Atomic Save, Manifest Checksum, Checkpoints, JSON Save/Load)
 * Validates WorldState via validateWorld() before export and after import.
 */

import { migrateWorldToLatest } from './state.js';
import { validateWorld } from './validation.js';
import { getTerrainTileBounds, getTerrainTileKeys } from './terrainTiles.js';

function canonicalSortValue(val) {
  if (Array.isArray(val)) {
    return val.map(canonicalSortValue);
  }
  if (val && typeof val === 'object') {
    const sorted = {};
    for (const key of Object.keys(val).sort()) {
      if (val[key] !== undefined) {
        sorted[key] = canonicalSortValue(val[key]);
      }
    }
    return sorted;
  }
  return val;
}

export function canonicalizeWorld(worldData) {
  const clean = {
    version: worldData.version ?? 4,
    zones: worldData.zones || [],
    assets: worldData.assets || [],
    materials: worldData.materials || [],
    lights: worldData.lights || [],
    spawnPoints: worldData.spawnPoints || [],
    triggers: worldData.triggers || [],
    prefabs: worldData.prefabs || [],
    terrains: worldData.terrains || [],
    promptHistory: worldData.promptHistory || [],
    ...(worldData.environment ? { environment: worldData.environment } : {}),
    objects: worldData.objects || [],
  };
  // Zone schema v1 is the legacy checksum shape. Keep its digest byte-for-byte
  // compatible with existing manifests; newer schemas include their marker.
  if (Number.isInteger(worldData.schemaVersion) && worldData.schemaVersion > 1) {
    clean.schemaVersion = worldData.schemaVersion;
    clean.regions = worldData.regions || [];
    clean.layers = worldData.layers || [];
    clean.worldSettings = worldData.worldSettings || {};
    clean.cellIndex = worldData.cellIndex || {};
    clean.legacyZones = worldData.legacyZones || [];
    clean.terrainMode = worldData.terrainMode || 'legacy';
    clean.terrainTileSets = worldData.terrainTileSets || [];
    clean.instanceGroups = worldData.instanceGroups || [];
  }
  return JSON.stringify(canonicalSortValue(clean));
}

function fnv1aHex(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0')
  );
}

export async function computeWorldChecksum(worldData) {
  const canonical = canonicalizeWorld(worldData);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    globalThis.crypto.subtle &&
    typeof TextEncoder !== 'undefined'
  ) {
    const bytes = new TextEncoder().encode(canonical);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return fnv1aHex(canonical);
}

export function computeWorldCounts(worldData) {
  const objects = Array.isArray(worldData.objects) ? worldData.objects : [];
  const assetsByType = (worldData.assets || []).reduce((counts, asset) => {
    const type = asset.type || 'model';
    counts[type] = (counts[type] || 0) + 1;
    return counts;
  }, {});
  return {
    objects: objects.filter((o) => o.type !== 'group' && o.type !== 'building').length,
    groups: objects.filter((o) => o.type === 'group').length,
    buildings: objects.filter((o) => o.type === 'building').length,
    zones: Array.isArray(worldData.zones) ? worldData.zones.length : 0,
    regions: Array.isArray(worldData.regions) ? worldData.regions.length : 0,
    layers: Array.isArray(worldData.layers) ? worldData.layers.length : 0,
    cells: worldData.cellIndex && typeof worldData.cellIndex === 'object'
      ? Object.keys(worldData.cellIndex).length
      : 0,
    assets: Array.isArray(worldData.assets) ? worldData.assets.length : 0,
    assetsByType,
    materials: Array.isArray(worldData.materials) ? worldData.materials.length : 0,
    lights: Array.isArray(worldData.lights) ? worldData.lights.length : 0,
    spawnPoints: Array.isArray(worldData.spawnPoints) ? worldData.spawnPoints.length : 0,
    triggers: Array.isArray(worldData.triggers) ? worldData.triggers.length : 0,
    prefabs: Array.isArray(worldData.prefabs) ? worldData.prefabs.length : 0,
    terrains: Array.isArray(worldData.terrains) ? worldData.terrains.length : 0,
    terrainTileSets: Array.isArray(worldData.terrainTileSets) ? worldData.terrainTileSets.length : 0,
    instanceGroups: Array.isArray(worldData.instanceGroups) ? worldData.instanceGroups.length : 0,
    foliageInstances: (worldData.instanceGroups || []).reduce((sum, group) => sum + (Number(group.count) || 0), 0),
  };
}

export async function buildManifest(worldData) {
  const checksum = await computeWorldChecksum(worldData);
  return {
    projectVersion: worldData.version ?? 4,
    schemaVersion: worldData.schemaVersion ?? 1,
    savedAt: new Date().toISOString(),
    counts: computeWorldCounts(worldData),
    assets: (worldData.assets || []).map((a) => ({
      assetId: a.assetId,
      path: a.path,
      ...(a.type ? { type: a.type } : {}),
      ...(a.hash ? { hash: a.hash } : {}),
      ...(a.mimeType ? { mimeType: a.mimeType } : {}),
      ...(Number.isFinite(a.byteLength) ? { byteLength: a.byteLength } : {}),
    })),
    checksum,
  };
}

export async function verifyManifest(worldData, manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest không hợp lệ hoặc bị thiếu.'] };
  }

  const worldVer = worldData.version ?? 4;
  if (manifest.projectVersion !== worldVer) {
    errors.push(
      `Sai projectVersion trong Manifest: ${manifest.projectVersion} ≠ ${worldVer}.`
    );
  }
  const schemaVer = worldData.schemaVersion ?? 1;
  if (manifest.schemaVersion !== undefined && manifest.schemaVersion !== schemaVer) {
    errors.push(
      `Sai schemaVersion trong Manifest: ${manifest.schemaVersion} ≠ ${schemaVer}.`
    );
  }

  const actualCounts = computeWorldCounts(worldData);
  const mCounts = manifest.counts || {};
  for (const key of Object.keys(actualCounts)) {
    if (!Object.hasOwn(mCounts, key)) continue;
    const expectedVal = mCounts[key];
    if (key === 'assetsByType') {
      if (JSON.stringify(expectedVal) !== JSON.stringify(actualCounts[key])) errors.push('Sai counts.assetsByType trong Manifest.');
      continue;
    }
    if (expectedVal !== actualCounts[key]) {
      errors.push(
        `Sai counts.${key} trong Manifest: ${expectedVal} ≠ thực tế ${actualCounts[key]}.`
      );
    }
  }

  const actualChecksum = await computeWorldChecksum(worldData);
  if (manifest.checksum !== actualChecksum) {
    errors.push(
      `Sai checksum trong Manifest (${manifest.checksum} ≠ ${actualChecksum}).`
    );
  }

  return { valid: errors.length === 0, errors };
}

export function serializeWorldForSave(worldState) {
  const snapshot = worldState.serializeWorld();
  const validation = validateWorld(snapshot);
  if (!validation.valid) {
    return {
      ok: false,
      errors: validation.errors,
      warnings: validation.warnings,
    };
  }
  const json = JSON.stringify(snapshot, null, 2);
  return {
    ok: true,
    data: snapshot,
    json,
    warnings: validation.warnings,
  };
}

export async function serializeWorldForSaveAsync(worldState) {
  const snapshot = worldState.serializeWorld();
  const validation = validateWorld(snapshot);
  if (!validation.valid) {
    return {
      ok: false,
      errors: validation.errors,
      warnings: validation.warnings,
    };
  }
  const manifest = await buildManifest(snapshot);
  const payload = {
    ...snapshot,
    manifest,
  };
  return {
    ok: true,
    data: snapshot,
    manifest,
    json: JSON.stringify(payload, null, 2),
    warnings: validation.warnings,
  };
}

export async function downloadWorldJSON(worldState, filename = 'world.json') {
  const result = await serializeWorldForSaveAsync(worldState);
  if (!result.ok) {
    return result;
  }

  const blob = new Blob([result.json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return result;
}

export function parseAndValidateWorldJSON(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      ok: false,
      errors: [`JSON không hợp lệ: ${err.message}`],
      warnings: [],
    };
  }

  const { manifest, ...worldPayload } = parsed || {};
  const rawValidation = validateWorld(worldPayload);
  if (!rawValidation.valid) {
    return {
      ok: false,
      errors: rawValidation.errors,
      warnings: rawValidation.warnings,
    };
  }

  const migratedFromOld = (worldPayload.version ?? 1) < 3;
  const normalizedData = migratedFromOld
    ? migrateWorldToLatest(worldPayload)
    : worldPayload;

  if (migratedFromOld) {
    const v3Validation = validateWorld(normalizedData);
    if (!v3Validation.valid) {
      return {
        ok: false,
        errors: v3Validation.errors,
        warnings: v3Validation.warnings,
      };
    }
  }

  return {
    ok: true,
    data: normalizedData,
    manifest: manifest || null,
    migratedFromV1: (worldPayload.version ?? 1) === 1,
    warnings: rawValidation.warnings,
  };
}

export async function parseAndValidateWorldJSONAsync(jsonText) {
  const baseResult = parseAndValidateWorldJSON(jsonText);
  if (!baseResult.ok) return baseResult;

  if (baseResult.manifest) {
    const manifestCheck = await verifyManifest(
      baseResult.data,
      baseResult.manifest
    );
    if (!manifestCheck.valid) {
      return {
        ok: false,
        errors: manifestCheck.errors,
        warnings: baseResult.warnings,
      };
    }
  }
  return baseResult;
}

const ASSET_DB_NAME = 'world-editor-assets-db';
const ASSET_DB_VERSION = 3;
const ASSET_STORE_NAME = 'assetBundles';
const SHARED_RESOURCE_STORE = 'sharedResources';
const CONTENT_BLOB_STORE = 'contentBlobs';

function openAssetDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB không khả dụng trong môi trường này.'));
      return;
    }
    const req = indexedDB.open(ASSET_DB_NAME, ASSET_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ASSET_STORE_NAME)) {
        db.createObjectStore(ASSET_STORE_NAME, { keyPath: 'assetId' });
      }
      if (!db.objectStoreNames.contains(SHARED_RESOURCE_STORE)) {
        db.createObjectStore(SHARED_RESOURCE_STORE, { keyPath: 'resourceKey' });
      }
      if (!db.objectStoreNames.contains(CONTENT_BLOB_STORE)) {
        db.createObjectStore(CONTENT_BLOB_STORE, { keyPath: 'hash' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Không mở được IndexedDB.'));
  });
}

export async function saveContentBlobToIDB({ hash, buffer, mimeType = 'application/octet-stream', name = '' }) {
  if (typeof indexedDB === 'undefined') throw new Error('IndexedDB không khả dụng; không thể lưu nội dung Asset nhị phân.');
  if (!/^[a-f0-9]{64}$/i.test(hash || '')) throw new Error('Hash SHA-256 của blob không hợp lệ.');
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CONTENT_BLOB_STORE, 'readwrite');
    tx.objectStore(CONTENT_BLOB_STORE).put({ hash: hash.toLowerCase(), buffer, mimeType, name, savedAt: Date.now() });
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Không lưu được blob Asset.')); };
  });
}

export async function getContentBlobFromIDB(hash) {
  if (typeof indexedDB === 'undefined' || !hash) return null;
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CONTENT_BLOB_STORE, 'readonly');
    const req = tx.objectStore(CONTENT_BLOB_STORE).get(String(hash).toLowerCase());
    req.onsuccess = () => {
      const record = req.result;
      db.close();
      resolve(record ? { ...record, blob: new Blob([record.buffer], { type: record.mimeType }) } : null);
    };
    req.onerror = () => { db.close(); reject(req.error || new Error('Không đọc được blob Asset.')); };
  });
}

export async function deleteContentBlobFromIDB(hash) {
  if (typeof indexedDB === 'undefined' || !hash) return false;
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CONTENT_BLOB_STORE, 'readwrite');
    tx.objectStore(CONTENT_BLOB_STORE).delete(String(hash).toLowerCase());
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Không xóa được blob Asset.')); };
  });
}

export async function hasContentBlobInIDB(hash) {
  if (typeof indexedDB === 'undefined' || !hash) return false;
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CONTENT_BLOB_STORE, 'readonly');
    const req = tx.objectStore(CONTENT_BLOB_STORE).getKey(String(hash).toLowerCase());
    req.onsuccess = () => { db.close(); resolve(Boolean(req.result)); };
    req.onerror = () => { db.close(); reject(req.error || new Error('Không kiểm tra được blob Asset.')); };
  });
}

export async function hasAssetBundleInIDB(assetId) {
  if (typeof indexedDB === 'undefined' || !assetId) return false;
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE_NAME, 'readonly');
    const req = tx.objectStore(ASSET_STORE_NAME).getKey(assetId);
    req.onsuccess = () => { db.close(); resolve(Boolean(req.result)); };
    req.onerror = () => { db.close(); reject(req.error || new Error('Không kiểm tra được assetBundle.')); };
  });
}

export async function saveSharedResourceRecordToIDB(record) {
  if (typeof indexedDB === 'undefined') throw new Error('IndexedDB không khả dụng.');
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARED_RESOURCE_STORE, 'readwrite');
    tx.objectStore(SHARED_RESOURCE_STORE).put(record);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Không lưu được sharedResource.')); };
  });
}

export async function saveAssetBundleRecordToIDB(record) {
  if (typeof indexedDB === 'undefined') throw new Error('IndexedDB không khả dụng.');
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE_NAME, 'readwrite');
    tx.objectStore(ASSET_STORE_NAME).put({ ...record, savedAt: Date.now() });
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Không lưu được assetBundle.')); };
  });
}

export async function saveAssetPackageBatchToIDB({
  contentBlobs = [],
  sharedResources = [],
  assetBundles = [],
} = {}) {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [CONTENT_BLOB_STORE, SHARED_RESOURCE_STORE, ASSET_STORE_NAME],
      'readwrite'
    );
    const blobStore = tx.objectStore(CONTENT_BLOB_STORE);
    const sharedStore = tx.objectStore(SHARED_RESOURCE_STORE);
    const bundleStore = tx.objectStore(ASSET_STORE_NAME);
    const now = Date.now();
    for (const b of contentBlobs) {
      blobStore.put({
        hash: String(b.hash || '').toLowerCase(),
        buffer: b.buffer,
        mimeType: b.mimeType || 'image/png',
        name: b.name || '',
        byteLength: b.buffer?.byteLength || 0,
        savedAt: now,
      });
    }
    for (const r of sharedResources) {
      sharedStore.put(r);
    }
    for (const a of assetBundles) {
      bundleStore.put({ ...a, savedAt: now });
    }
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Lưu batch asset gói map thất bại.')); };
  });
}

export async function saveAssetBundleToIDB({ assetId, mainFileName, files }) {
  if (typeof indexedDB === 'undefined') return false;
  const serializedFiles = await Promise.all(
    Array.from(files).map(async (f) => ({
      name: f.name,
      type: f.type || 'application/octet-stream',
      buffer: await f.arrayBuffer(),
    }))
  );
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE_NAME, 'readwrite');
    tx.objectStore(ASSET_STORE_NAME).put({
      assetId,
      mainFileName,
      files: serializedFiles,
      savedAt: Date.now(),
    });
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Lưu asset vào IndexedDB thất bại.'));
    };
  });
}

export async function saveFolderAssetsToIDB(assetDescriptors) {
  if (typeof indexedDB === 'undefined') {
    return { savedAssetCount: 0, savedSharedResourceKeys: [] };
  }

  const uniqueResourceEntries = new Map();
  for (const desc of assetDescriptors) {
    for (const dep of desc.dependencies || []) {
      if (!uniqueResourceEntries.has(dep.resourceKey)) {
        uniqueResourceEntries.set(dep.resourceKey, dep.entry);
      }
    }
  }

  const resourceRecords = [];
  for (const [resourceKey, entry] of uniqueResourceEntries.entries()) {
    const buffer = await entry.file.arrayBuffer();
    resourceRecords.push({
      resourceKey,
      path: entry.path,
      name: entry.baseName,
      type: entry.file.type || 'application/octet-stream',
      buffer,
    });
  }

  const bundleRecords = [];
  for (const desc of assetDescriptors) {
    const mainBuffer = await desc.mainFile.arrayBuffer();
    bundleRecords.push({
      assetId: desc.assetId,
      mainFileName: desc.mainFileName,
      mainPath: desc.mainPath,
      mainFileType: desc.mainFile.type || 'application/octet-stream',
      mainBuffer,
      resourceRefs: (desc.dependencies || []).map((d) => ({
        uri: d.uri,
        resourceKey: d.resourceKey,
        name: d.entry.baseName,
        path: d.entry.path,
      })),
      savedAt: Date.now(),
    });
  }

  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [ASSET_STORE_NAME, SHARED_RESOURCE_STORE],
      'readwrite'
    );
    const sharedStore = tx.objectStore(SHARED_RESOURCE_STORE);
    const bundleStore = tx.objectStore(ASSET_STORE_NAME);

    for (const rec of resourceRecords) {
      sharedStore.put(rec);
    }
    for (const rec of bundleRecords) {
      bundleStore.put(rec);
    }

    tx.oncomplete = () => {
      db.close();
      resolve({
        savedAssetCount: bundleRecords.length,
        savedSharedResourceKeys: resourceRecords.map((r) => r.resourceKey),
      });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Lưu folder asset vào IndexedDB thất bại.'));
    };
  });
}

export async function getAssetBundleFromIDB(assetId) {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [ASSET_STORE_NAME, SHARED_RESOURCE_STORE],
      'readonly'
    );
    const bundleReq = tx.objectStore(ASSET_STORE_NAME).get(assetId);
    bundleReq.onsuccess = () => {
      const record = bundleReq.result;
      if (!record) {
        db.close();
        resolve(null);
        return;
      }

      if (Array.isArray(record.files)) {
        db.close();
        const reconstructedFiles = record.files.map(
          (item) => new File([item.buffer], item.name, { type: item.type })
        );
        resolve({
          assetId: record.assetId,
          mainFileName: record.mainFileName,
          files: reconstructedFiles,
          resourceRefs: [],
        });
        return;
      }

      const refs = record.resourceRefs || [];
      const mainFile = new File([record.mainBuffer], record.mainFileName, {
        type: record.mainFileType || 'application/octet-stream',
      });

      if (refs.length === 0) {
        db.close();
        resolve({
          assetId: record.assetId,
          mainFileName: record.mainFileName,
          mainPath: record.mainPath,
          mainFile,
          resolvedResources: [],
        });
        return;
      }

      const sharedStore = tx.objectStore(SHARED_RESOURCE_STORE);
      const resolvedResources = [];
      let pending = refs.length;

      for (const ref of refs) {
        const resReq = sharedStore.get(ref.resourceKey);
        resReq.onsuccess = () => {
          const shared = resReq.result;
          if (shared) {
            resolvedResources.push({
              uri: ref.uri,
              resourceKey: ref.resourceKey,
              path: shared.path,
              name: shared.name,
              file: new File([shared.buffer], shared.name, {
                type: shared.type || 'application/octet-stream',
              }),
            });
          }
          pending -= 1;
          if (pending === 0) {
            db.close();
            resolve({
              assetId: record.assetId,
              mainFileName: record.mainFileName,
              mainPath: record.mainPath,
              mainFile,
              resolvedResources,
            });
          }
        };
        resReq.onerror = () => {
          pending -= 1;
          if (pending === 0) {
            db.close();
            resolve({
              assetId: record.assetId,
              mainFileName: record.mainFileName,
              mainPath: record.mainPath,
              mainFile,
              resolvedResources,
            });
          }
        };
      }
    };
    bundleReq.onerror = () => {
      db.close();
      reject(bundleReq.error || new Error('Đọc asset từ IndexedDB thất bại.'));
    };
  });
}

export async function getAllSharedResourceKeysFromIDB() {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARED_RESOURCE_STORE, 'readonly');
    const req = tx.objectStore(SHARED_RESOURCE_STORE).getAllKeys();
    req.onsuccess = () => {
      db.close();
      resolve(req.result || []);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error('Không đọc được danh sách sharedResources.'));
    };
  });
}

export async function deleteSharedResourceFromIDB(resourceKey) {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARED_RESOURCE_STORE, 'readwrite');
    tx.objectStore(SHARED_RESOURCE_STORE).delete(resourceKey);
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Không xóa được sharedResource.'));
    };
  });
}

export async function deleteAssetBundleFromIDB(assetId) {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openAssetDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE_NAME, 'readwrite');
    tx.objectStore(ASSET_STORE_NAME).delete(assetId);
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Xóa asset khỏi IndexedDB thất bại.'));
    };
  });
}

// =========================================================================
// PHASE 3: Project IndexedDB (Atomic Save, Auto Save, Checkpoints, Crash Recovery)
// =========================================================================

const PROJECT_DB_NAME = 'world-editor-project-db';
const PROJECT_DB_VERSION = 2;
const STORE_PROJECTS = 'projects';
const STORE_CHECKPOINTS = 'checkpoints';
const STORE_SESSION = 'sessionMeta';
const STORE_PROJECT_CELLS = 'projectCells';
export const MAX_CHECKPOINTS = 10;
const CLEAN_EXIT_LS_KEY = 'tbeat_world_clean_exit';

let _checkpointSeq = 0;

function openProjectDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB không khả dụng trong môi trường này.'));
      return;
    }
    const req = indexedDB.open(PROJECT_DB_NAME, PROJECT_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
        db.createObjectStore(STORE_CHECKPOINTS, { keyPath: 'checkpointId' });
      }
      if (!db.objectStoreNames.contains(STORE_SESSION)) {
        db.createObjectStore(STORE_SESSION, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_PROJECT_CELLS)) {
        db.createObjectStore(STORE_PROJECT_CELLS, { keyPath: 'recordId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Không mở được Project DB.'));
  });
}

function splitWorldCells(worldData) {
  if (worldData?.schemaVersion !== 2 || !Array.isArray(worldData.objects)) return null;
  const cells = new Map();
  const getCell = (cellKey) => {
    if (!cells.has(cellKey)) cells.set(cellKey, { objects: [], terrainTiles: [], instanceGroups: [] });
    return cells.get(cellKey);
  };
  for (const object of worldData.objects) {
    if (typeof object.cellKey !== 'string') continue;
    getCell(object.cellKey).objects.push(object);
  }
  const worldCellSize = worldData.worldSettings?.cellSize || 256;
  for (const set of worldData.terrainTileSets || []) {
    const tileKeys = getTerrainTileKeys(set.worldBounds || set.legacySource?.bounds, set.tileSize, set.origin);
    for (const tileKey of tileKeys) {
      const tileBounds = getTerrainTileBounds(set, tileKey);
      if (!tileBounds) continue;
      const cellKeys = getTerrainTileKeys(tileBounds, worldCellSize, [0, 0]);
      for (const cellKey of cellKeys) {
        const [cx, cz] = cellKey.split(',').map(Number);
        const cellBounds = { minX: cx * worldCellSize, maxX: (cx + 1) * worldCellSize, minZ: cz * worldCellSize, maxZ: (cz + 1) * worldCellSize };
        const heightOverrides = Object.entries(set.heightOverrides || {}).filter(([gridKey]) => {
          const [x, z] = gridKey.split(',').map(Number);
          return x >= Math.max(tileBounds.minX, cellBounds.minX) && x <= Math.min(tileBounds.maxX, cellBounds.maxX) &&
            z >= Math.max(tileBounds.minZ, cellBounds.minZ) && z <= Math.min(tileBounds.maxZ, cellBounds.maxZ);
        }).sort(([a], [b]) => a.localeCompare(b));
        if (heightOverrides.length > 0) getCell(cellKey).terrainTiles.push({ terrainSetId: set.terrainSetId, tileKey, heightOverrides: Object.fromEntries(heightOverrides) });
      }
    }
  }
  for (const group of worldData.instanceGroups || []) getCell(group.cellKey).instanceGroups.push(group);
  for (const cell of cells.values()) {
    cell.objects.sort((a, b) => a.objectId.localeCompare(b.objectId));
    cell.terrainTiles.sort((a, b) => `${a.terrainSetId}|${a.tileKey}`.localeCompare(`${b.terrainSetId}|${b.tileKey}`));
    cell.instanceGroups.sort((a, b) => a.groupId.localeCompare(b.groupId));
  }
  return cells;
}

function makePartitionedRecord(worldData, previousRecord, partitionId) {
  const cells = splitWorldCells(worldData);
  if (!cells) return null;
  const previousIndex = previousRecord?.worldData?.cellIndex || {};
  const cellIndex = {};
  const terrainTileIndex = {};
  const changedCells = [];
  let reusedCellCount = 0;
  for (const cellKey of [...cells.keys()].sort()) {
    const payload = cells.get(cellKey);
    const objects = payload.objects;
    const text = JSON.stringify(payload);
    const checksum = fnv1aHex(text);
    const previous = previousIndex[cellKey];
    let storageId = previous?.storageId;
    if (previous?.payloadVersion === 3 && previous?.checksum === checksum && typeof storageId === 'string') {
      reusedCellCount += 1;
    } else {
      storageId = `${partitionId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      changedCells.push({ storageId, cellKey, ...payload, checksum, bytes: text.length });
    }
    cellIndex[cellKey] = {
      ...(worldData.cellIndex?.[cellKey] || {}),
      objects: objects.map((object) => object.objectId),
      groups: objects.filter((object) => object.type === 'group' || object.type === 'building').map((object) => object.objectId),
      terrainTiles: payload.terrainTiles.map(({ terrainSetId, tileKey }) => ({ terrainSetId, tileKey })),
      instanceGroups: payload.instanceGroups.map((group) => group.groupId),
      bytes: text.length,
      checksum,
      storageId,
      payloadVersion: 3,
      version: previous?.checksum === checksum ? (previous.version || 1) : (previous?.version || 0) + 1,
    };
    for (const tile of payload.terrainTiles) {
      const key = `${tile.terrainSetId}|${tile.tileKey}`;
      (terrainTileIndex[key] ||= []).push(cellKey);
    }
  }
  const terrainTileSets = (worldData.terrainTileSets || []).map((set) => ({ ...set, heightOverrides: {} }));
  const instanceGroupHeaders = (worldData.instanceGroups || []).map(({ transforms, instanceIds, tilts, tintColors, provenance, ...header }) => ({
    ...header,
    transforms: [],
    instanceIds: [],
    provenance: [],
  }));
  const storedWorldData = {
    ...worldData,
    objects: [],
    cellIndex,
    terrainTileSets,
    terrainTileIndex,
    instanceGroups: instanceGroupHeaders,
  };
  return { storedWorldData, changedCells, reusedCellCount, cellCount: cells.size };
}

async function hydratePartitionedRecord(record) {
  if (!record?.partitionedCells || !record.worldData) return record;
  const db = await openProjectDB();
  const index = record.worldData.cellIndex || {};
  const objects = [];
  const tileOverrides = new Map();
  const instanceGroups = [];
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECT_CELLS, 'readonly');
      const store = tx.objectStore(STORE_PROJECT_CELLS);
      let remaining = Object.keys(index).length;
      if (remaining === 0) return resolve();
      for (const [cellKey, entry] of Object.entries(index)) {
        const storageId = entry.storageId;
        const req = store.get(`${storageId}|${cellKey}`);
        req.onsuccess = () => {
          const cell = req.result;
          const legacyChecksumValid = cell && !entry.payloadVersion && fnv1aHex(JSON.stringify(cell.objects)) === entry.checksum;
          const versionTwoValid = cell && entry.payloadVersion === 2 &&
            fnv1aHex(JSON.stringify({ objects: cell.objects || [], terrainTiles: cell.terrainTiles || [] })) === entry.checksum;
          const versionThreeValid = cell && entry.payloadVersion === 3 &&
            fnv1aHex(JSON.stringify({ objects: cell.objects || [], terrainTiles: cell.terrainTiles || [], instanceGroups: cell.instanceGroups || [] })) === entry.checksum;
          if (!cell || cell.checksum !== entry.checksum || !(legacyChecksumValid || versionTwoValid || versionThreeValid)) {
            reject(new Error(`Cell ${cellKey} thiếu hoặc sai checksum trong IndexedDB.`));
            try { tx.abort(); } catch {}
            return;
          }
          objects.push(...cell.objects);
          instanceGroups.push(...(cell.instanceGroups || []));
          for (const tile of cell.terrainTiles || []) {
            const key = `${tile.terrainSetId}|${tile.tileKey}`;
            const target = tileOverrides.get(key) || {};
            Object.assign(target, tile.heightOverrides || {});
            tileOverrides.set(key, target);
          }
          remaining -= 1;
          if (remaining === 0) resolve();
        };
        req.onerror = () => reject(req.error || new Error(`Không đọc được Cell ${cellKey}.`));
      }
    });
  } finally {
    db.close();
  }
  const terrainTileSets = (record.worldData.terrainTileSets || []).map((set) => {
    const heightOverrides = { ...(set.heightOverrides || {}) };
    for (const [key, values] of tileOverrides) {
      if (key.startsWith(`${set.terrainSetId}|`)) Object.assign(heightOverrides, values);
    }
    return { ...set, heightOverrides };
  });
  const groupsById = new Map(instanceGroups.map((group) => [group.groupId, group]));
  const hydratedGroups = (record.worldData.instanceGroups || []).map((header) => groupsById.get(header.groupId) || header);
  return { ...record, worldData: { ...record.worldData, objects, terrainTileSets, instanceGroups: hydratedGroups } };
}

function writePartitionCells(store, changedCells) {
  for (const cell of changedCells) {
    store.put({
      recordId: `${cell.storageId}|${cell.cellKey}`,
      storageId: cell.storageId,
      cellKey: cell.cellKey,
      objects: cell.objects,
      terrainTiles: cell.terrainTiles || [],
      instanceGroups: cell.instanceGroups || [],
      checksum: cell.checksum,
      bytes: cell.bytes,
      version: 1,
      writtenAt: Date.now(),
    });
  }
}

async function pruneUnreferencedProjectCells() {
  if (typeof indexedDB === 'undefined') return 0;
  const db = await openProjectDB();
  const [projects, checkpoints, cells] = await new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_PROJECTS, STORE_CHECKPOINTS, STORE_PROJECT_CELLS], 'readonly');
    const reqProjects = tx.objectStore(STORE_PROJECTS).getAll();
    const reqCheckpoints = tx.objectStore(STORE_CHECKPOINTS).getAll();
    const reqCells = tx.objectStore(STORE_PROJECT_CELLS).getAll();
    tx.oncomplete = () => resolve([reqProjects.result || [], reqCheckpoints.result || [], reqCells.result || []]);
    tx.onerror = () => reject(tx.error || new Error('Không thể kiểm tra Cell orphan trong IndexedDB.'));
  });
  db.close();
  const referenced = new Set();
  for (const record of [...projects, ...checkpoints]) {
    if (!record.partitionedCells) continue;
    for (const entry of Object.values(record.worldData?.cellIndex || {})) {
      if (typeof entry.storageId === 'string') referenced.add(entry.storageId);
    }
  }
  const orphanIds = cells.filter((cell) => !referenced.has(cell.storageId)).map((cell) => cell.recordId);
  if (orphanIds.length === 0) return 0;
  const cleanupDb = await openProjectDB();
  await new Promise((resolve, reject) => {
    const tx = cleanupDb.transaction(STORE_PROJECT_CELLS, 'readwrite');
    const store = tx.objectStore(STORE_PROJECT_CELLS);
    for (const id of orphanIds) store.delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('Không thể dọn Cell orphan.'));
  });
  cleanupDb.close();
  return orphanIds.length;
}

export async function readProjectSlot(slotId) {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).get(slotId);
    req.onsuccess = async () => {
      db.close();
      try {
        resolve(await hydratePartitionedRecord(req.result || null));
      } catch (error) {
        reject(error);
      }
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function writeProjectSlot(slotId, record) {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).put({ ...record, id: slotId });
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function checksumBackupText(text) {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    globalThis.crypto.subtle &&
    typeof TextEncoder !== 'undefined'
  ) {
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(text)
    );
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }
  return fnv1aHex(text);
}

let _migrationBackupSeq = 0;

/**
 * Store an untouched JSON snapshot under its own IndexedDB slot before any
 * migration. The caller must pass an explicit confirmation from the user.
 */
export async function createMigrationBackup(
  worldData,
  { confirmed = false, sourceName = 'world.json' } = {}
) {
  if (confirmed !== true) {
    return {
      ok: false,
      requiresConfirmation: true,
      errors: ['Cần người dùng xác nhận sao lưu trước khi chuẩn bị di trú.'],
    };
  }
  if (!worldData || typeof worldData !== 'object' || Array.isArray(worldData)) {
    return { ok: false, errors: ['Dữ liệu backup phải là JSON object.'] };
  }

  let json;
  let snapshot;
  try {
    snapshot = JSON.parse(JSON.stringify(worldData));
    if (!snapshot.manifest) {
      try {
        snapshot = { ...snapshot, manifest: await buildManifest(snapshot) };
      } catch {
        // Keep malformed legacy input recoverable even when a project
        // manifest cannot be derived from it.
      }
    }
    json = JSON.stringify(snapshot, null, 2);
    if (typeof json !== 'string') throw new Error('Không thể tuần tự hóa world.');
    snapshot = JSON.parse(json);
  } catch (error) {
    return { ok: false, errors: [`Không thể tạo backup JSON: ${error.message}`] };
  }
  if (typeof indexedDB === 'undefined') {
    return {
      ok: false,
      errors: ['IndexedDB không khả dụng; không thể xác nhận backup an toàn.'],
    };
  }

  const createdAt = Date.now();
  const checksum = await checksumBackupText(json);
  const safeSourceName = typeof sourceName === 'string' && sourceName.trim()
    ? sourceName.trim()
    : 'world.json';
  let backupId = null;
  let attempts = 0;
  do {
    _migrationBackupSeq += 1;
    const randomPart = Math.random().toString(36).slice(2, 9);
    const candidate = `migration-backup-${createdAt}-${_migrationBackupSeq}-${randomPart}`;
    attempts += 1;
    if (!(await readProjectSlot(candidate))) backupId = candidate;
  } while (!backupId && attempts < 10);
  if (!backupId) {
    return { ok: false, errors: ['Không thể tạo khóa backup mới mà không ghi đè bản cũ.'] };
  }

  try {
    const written = await writeProjectSlot(backupId, {
      recordType: 'zone-migration-backup',
      sourceName: safeSourceName,
      schemaVersion: snapshot.schemaVersion ?? 1,
      worldData: snapshot,
      checksum,
      createdAt,
    });
    if (!written) throw new Error('IndexedDB không ghi được backup.');

    const persisted = await readProjectSlot(backupId);
    const persistedJson = persisted ? JSON.stringify(persisted.worldData, null, 2) : '';
    if (
      !persisted ||
      persisted.recordType !== 'zone-migration-backup' ||
      (await checksumBackupText(persistedJson)) !== checksum
    ) {
      throw new Error('Không xác minh được backup sau khi ghi IndexedDB.');
    }

    return {
      ok: true,
      backupId,
      sourceName: safeSourceName,
      createdAt,
      checksum,
      json,
      filename: `world-zone-backup-${createdAt}.json`,
    };
  } catch (error) {
    return { ok: false, errors: [`Tạo backup thất bại: ${error.message}`] };
  }
}

export async function readMigrationBackup(backupId) {
  const record = await readProjectSlot(backupId);
  if (!record || record.recordType !== 'zone-migration-backup') return null;
  const json = JSON.stringify(record.worldData, null, 2);
  if (typeof json !== 'string') {
    return { ok: false, backupId, errors: ['Dữ liệu backup trong IndexedDB không hợp lệ.'] };
  }
  const checksum = await checksumBackupText(json);
  if (checksum !== record.checksum) {
    return {
      ok: false,
      backupId,
      errors: ['Checksum backup trong IndexedDB không khớp; không dùng bản backup này.'],
    };
  }
  return { ok: true, ...record, json };
}

export async function deleteMigrationBackup(backupId) {
  const record = await readProjectSlot(backupId);
  if (!record || record.recordType !== 'zone-migration-backup') return false;
  return deleteProjectSlot(backupId);
}

export function downloadMigrationBackup(backup, filename = null) {
  if (!backup?.ok || typeof backup.json !== 'string') {
    return { ok: false, errors: ['Không có backup đã xác minh để tải xuống.'] };
  }
  if (typeof document === 'undefined' || typeof globalThis.URL?.createObjectURL !== 'function') {
    return { ok: false, errors: ['Tải backup chỉ khả dụng trong trình duyệt.'] };
  }

  const blob = new Blob([backup.json], { type: 'application/json' });
  const url = globalThis.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || backup.filename || 'world-zone-backup.json';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => globalThis.URL.revokeObjectURL(url), 1000);
  return { ok: true, filename: anchor.download };
}

export async function deleteProjectSlot(slotId) {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).delete(slotId);
    tx.oncomplete = () => {
      db.close();
      pruneUnreferencedProjectCells().catch(() => {});
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function atomicSaveProject(
  worldState,
  { simulateError = false } = {}
) {
  const worldData = worldState.serializeWorld();
  const validation = validateWorld(worldData);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors };
  }

  const manifest = await buildManifest(worldData);
  const check = await verifyManifest(worldData, manifest);
  if (!check.valid) {
    return { ok: false, errors: check.errors };
  }

  const now = Date.now();
  if (worldData.schemaVersion === 2) {
    const previous = await readProjectSlot('main');
    const partition = makePartitionedRecord(worldData, previous, `main_${now.toString(36)}`);
    if (simulateError) throw new Error('Simulated error mid-save before atomic commit');
    const db = await openProjectDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_PROJECTS, STORE_PROJECT_CELLS], 'readwrite');
      const projects = tx.objectStore(STORE_PROJECTS);
      writePartitionCells(tx.objectStore(STORE_PROJECT_CELLS), partition.changedCells);
      projects.put({
        id: 'main',
        worldData: partition.storedWorldData,
        manifest,
        savedAt: now,
        partitionedCells: true,
        cellCount: partition.cellCount,
      });
      projects.delete('tempSave');
      tx.oncomplete = () => {
        db.close();
        pruneUnreferencedProjectCells().catch(() => {});
        resolve({
          ok: true,
          worldData,
          manifest,
          savedAt: now,
          writtenCellCount: partition.changedCells.length,
          reusedCellCount: partition.reusedCellCount,
        });
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error('Atomic Cell Save transaction failed'));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error || new Error('Atomic Cell Save transaction aborted'));
      };
    });
  }
  await writeProjectSlot('tempSave', {
    worldData,
    manifest,
    stagedAt: now,
  });

  if (simulateError) {
    throw new Error('Simulated error mid-save before atomic commit');
  }

  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    const store = tx.objectStore(STORE_PROJECTS);
    store.put({
      id: 'main',
      worldData,
      manifest,
      savedAt: now,
    });
    store.delete('tempSave');

    tx.oncomplete = () => {
      db.close();
      resolve({ ok: true, worldData, manifest, savedAt: now });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Atomic Save transaction failed'));
    };
  });
}

export async function writeAutoSave(worldState) {
  const worldData = worldState.serializeWorld();
  const validation = validateWorld(worldData);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors };
  }
  const manifest = await buildManifest(worldData);
  const now = Date.now();
  if (worldData.schemaVersion === 2) {
    const previous = await readProjectSlot('autosave');
    const partition = makePartitionedRecord(worldData, previous, `autosave_${now.toString(36)}`);
    const db = await openProjectDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_PROJECTS, STORE_PROJECT_CELLS], 'readwrite');
      writePartitionCells(tx.objectStore(STORE_PROJECT_CELLS), partition.changedCells);
      tx.objectStore(STORE_PROJECTS).put({
        id: 'autosave',
        worldData: partition.storedWorldData,
        manifest,
        updatedAt: now,
        partitionedCells: true,
        cellCount: partition.cellCount,
      });
      tx.oncomplete = () => {
        db.close();
        pruneUnreferencedProjectCells().catch(() => {});
        resolve({ ok: true, manifest, updatedAt: now, writtenCellCount: partition.changedCells.length, reusedCellCount: partition.reusedCellCount });
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error('Auto Save theo Cell thất bại.'));
      };
    });
  }
  await writeProjectSlot('autosave', {
    worldData,
    manifest,
    updatedAt: now,
  });
  return { ok: true, manifest, updatedAt: now };
}

export async function listCheckpoints() {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHECKPOINTS, 'readonly');
    const req = tx.objectStore(STORE_CHECKPOINTS).getAll();
    req.onsuccess = async () => {
      db.close();
      const items = (req.result || []).sort(
        (a, b) => (a.orderKey || a.createdAt) - (b.orderKey || b.createdAt)
      );
      try {
        resolve(await Promise.all(items.map((item) => hydratePartitionedRecord(item))));
      } catch (error) {
        reject(error);
      }
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function saveCheckpoint(worldState, name = null) {
  const worldData = worldState.serializeWorld();
  const validation = validateWorld(worldData);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors };
  }
  const manifest = await buildManifest(worldData);
  const now = Date.now();
  _checkpointSeq += 1;
  const orderKey = now * 10000 + (_checkpointSeq % 10000);
  const checkpointId = `cp_${orderKey}`;
  const cpName =
    typeof name === 'string' && name.trim() !== ''
      ? name.trim()
      : `Checkpoint ${new Date(now).toLocaleTimeString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })}`;

  const record = {
    checkpointId,
    name: cpName,
    worldData,
    manifest,
    objectCount: worldData.objects.length,
    createdAt: now,
    orderKey,
  };

  const existing = await listCheckpoints();
  if (worldData.schemaVersion === 2) {
    const previous = existing.at(-1) || null;
    const partition = makePartitionedRecord(worldData, previous, checkpointId);
    const db = await openProjectDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_CHECKPOINTS, STORE_PROJECT_CELLS], 'readwrite');
      const store = tx.objectStore(STORE_CHECKPOINTS);
      writePartitionCells(tx.objectStore(STORE_PROJECT_CELLS), partition.changedCells);
      store.put({ ...record, worldData: partition.storedWorldData, partitionedCells: true, cellCount: partition.cellCount });
      const totalAfterPut = existing.length + 1;
      if (totalAfterPut > MAX_CHECKPOINTS) {
        const toDeleteCount = totalAfterPut - MAX_CHECKPOINTS;
        for (let i = 0; i < toDeleteCount; i += 1) store.delete(existing[i].checkpointId);
      }
      tx.oncomplete = () => {
        db.close();
        pruneUnreferencedProjectCells().catch(() => {});
        resolve({
          ok: true,
          checkpoint: { ...record, writtenCellCount: partition.changedCells.length, reusedCellCount: partition.reusedCellCount },
        });
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error('Lưu Checkpoint theo Cell thất bại.'));
      };
    });
  }
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHECKPOINTS, 'readwrite');
    const store = tx.objectStore(STORE_CHECKPOINTS);
    store.put(record);

    const totalAfterPut = existing.length + 1;
    if (totalAfterPut > MAX_CHECKPOINTS) {
      const toDeleteCount = totalAfterPut - MAX_CHECKPOINTS;
      for (let i = 0; i < toDeleteCount; i += 1) {
        store.delete(existing[i].checkpointId);
      }
    }

    tx.oncomplete = () => {
      db.close();
      resolve({ ok: true, checkpoint: record });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Lưu Checkpoint thất bại.'));
    };
  });
}

export async function deleteCheckpoint(checkpointId) {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHECKPOINTS, 'readwrite');
    tx.objectStore(STORE_CHECKPOINTS).delete(checkpointId);
    tx.oncomplete = () => {
      db.close();
      pruneUnreferencedProjectCells().catch(() => {});
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function clearAllCheckpoints() {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHECKPOINTS, 'readwrite');
    tx.objectStore(STORE_CHECKPOINTS).clear();
    tx.oncomplete = () => {
      db.close();
      pruneUnreferencedProjectCells().catch(() => {});
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function setCleanExitFlag(cleanExit) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CLEAN_EXIT_LS_KEY, cleanExit ? '1' : '0');
    }
  } catch {
    // Ignore localStorage error
  }
  if (typeof indexedDB === 'undefined') return false;
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SESSION, 'readwrite');
    tx.objectStore(STORE_SESSION).put({
      id: 'session',
      cleanExit: Boolean(cleanExit),
      updatedAt: Date.now(),
    });
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function getCleanExitFlag() {
  if (typeof indexedDB !== 'undefined') {
    const db = await openProjectDB();
    const rec = await new Promise((resolve) => {
      const tx = db.transaction(STORE_SESSION, 'readonly');
      const req = tx.objectStore(STORE_SESSION).get('session');
      req.onsuccess = () => {
        db.close();
        resolve(req.result || null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
    if (rec && typeof rec.cleanExit === 'boolean') {
      try {
        if (typeof localStorage !== 'undefined') {
          const lsVal = localStorage.getItem(CLEAN_EXIT_LS_KEY);
          if (lsVal === '0') return false;
          if (lsVal === '1') return true;
        }
      } catch {
        // Ignore
      }
      return rec.cleanExit;
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const val = localStorage.getItem(CLEAN_EXIT_LS_KEY);
      if (val === null) return true;
      return val === '1';
    }
  } catch {
    // Ignore
  }
  return true;
}

export async function checkCrashRecovery() {
  const cleanExit = await getCleanExitFlag();
  if (cleanExit) return { needsRecovery: false, autosave: null };

  const [autosave, main] = await Promise.all([
    readProjectSlot('autosave'),
    readProjectSlot('main'),
  ]);

  if (!autosave || !autosave.worldData) {
    return { needsRecovery: false, autosave: null };
  }

  const mainTime = main?.savedAt || 0;
  const autoTime = autosave.updatedAt || 0;
  if (autoTime > mainTime) {
    return { needsRecovery: true, autosave, main };
  }
  return { needsRecovery: false, autosave: null };
}

export function isPhysicalDeleteSupported() {
  return (
    typeof window !== 'undefined' &&
    typeof window.showDirectoryPicker === 'function'
  );
}

const LOCAL_ASSET_FOLDER_DB = 'world-editor-local-asset-folder-db';
const LOCAL_ASSET_FOLDER_STORE = 'directoryHandles';
const LOCAL_ASSET_FOLDER_KEY = 'primary-assets-folder';

function openLocalAssetFolderDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB không khả dụng để lưu quyền thư mục.'));
      return;
    }
    const request = indexedDB.open(LOCAL_ASSET_FOLDER_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(LOCAL_ASSET_FOLDER_STORE)) {
        request.result.createObjectStore(LOCAL_ASSET_FOLDER_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Không mở được kho quyền thư mục.'));
  });
}

export async function saveLocalAssetsFolderHandle(handle) {
  if (!handle) throw new Error('Folder handle không hợp lệ.');
  const db = await openLocalAssetFolderDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCAL_ASSET_FOLDER_STORE, 'readwrite');
    tx.objectStore(LOCAL_ASSET_FOLDER_STORE).put(handle, LOCAL_ASSET_FOLDER_KEY);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Không lưu được quyền thư mục.')); };
  });
}

export async function getLocalAssetsFolderHandle() {
  const db = await openLocalAssetFolderDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCAL_ASSET_FOLDER_STORE, 'readonly');
    const request = tx.objectStore(LOCAL_ASSET_FOLDER_STORE).get(LOCAL_ASSET_FOLDER_KEY);
    request.onsuccess = () => { db.close(); resolve(request.result || null); };
    request.onerror = () => { db.close(); reject(request.error || new Error('Không đọc được quyền thư mục.')); };
  });
}

export async function clearLocalAssetsFolderHandle() {
  const db = await openLocalAssetFolderDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCAL_ASSET_FOLDER_STORE, 'readwrite');
    tx.objectStore(LOCAL_ASSET_FOLDER_STORE).delete(LOCAL_ASSET_FOLDER_KEY);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Không xóa được quyền thư mục.')); };
  });
}

export async function deletePhysicalFileFromDirectoryHandle(
  rootDirHandle,
  relativePath
) {
  if (!rootDirHandle) {
    throw new Error('Chưa cấp quyền thư mục để xóa file vật lý.');
  }
  const clean = String(relativePath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length === 0) {
    throw new Error('Đường dẫn file không hợp lệ.');
  }

  let dir = rootDirHandle;
  for (let i = 0; i < parts.length - 1; i += 1) {
    dir = await dir.getDirectoryHandle(parts[i], { create: false });
  }
  const fileName = parts[parts.length - 1];
  await dir.removeEntry(fileName);
  return fileName;
}
