/**
 * Storage Module (Phase 1: JSON Save / Load)
 * Validates WorldState via validateWorld() before export and after import.
 */

import { migrateWorldToLatest } from './state.js';
import { validateWorld } from './validation.js';

// ---- Canonical Serialization & Checksum (Phase 3) ----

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
    objects: worldData.objects || [],
  };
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
  return {
    objects: objects.filter((o) => o.type !== 'group' && o.type !== 'building').length,
    groups: objects.filter((o) => o.type === 'group').length,
    buildings: objects.filter((o) => o.type === 'building').length,
    zones: Array.isArray(worldData.zones) ? worldData.zones.length : 0,
    assets: Array.isArray(worldData.assets) ? worldData.assets.length : 0,
    materials: Array.isArray(worldData.materials) ? worldData.materials.length : 0,
    lights: Array.isArray(worldData.lights) ? worldData.lights.length : 0,
    spawnPoints: Array.isArray(worldData.spawnPoints) ? worldData.spawnPoints.length : 0,
    triggers: Array.isArray(worldData.triggers) ? worldData.triggers.length : 0,
    prefabs: Array.isArray(worldData.prefabs) ? worldData.prefabs.length : 0,
    terrains: Array.isArray(worldData.terrains) ? worldData.terrains.length : 0,
  };
}

export async function buildManifest(worldData) {
  const checksum = await computeWorldChecksum(worldData);
  return {
    projectVersion: worldData.version ?? 4,
    savedAt: new Date().toISOString(),
    counts: computeWorldCounts(worldData),
    assets: (worldData.assets || []).map((a) => ({
      assetId: a.assetId,
      path: a.path,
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

  const actualCounts = computeWorldCounts(worldData);
  const mCounts = manifest.counts || {};
  for (const key of Object.keys(actualCounts)) {
    const expectedVal = mCounts[key] ?? 0;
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
const ASSET_DB_VERSION = 2;
const ASSET_STORE_NAME = 'assetBundles';
const SHARED_RESOURCE_STORE = 'sharedResources';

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
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Không mở được IndexedDB.'));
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

/**
 * Persists batch-imported folder assets while deduplicating shared resources
 * (textures/.bin) by normalized resourceKey so each shared file is read & stored ONCE.
 */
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

  // Read each unique shared resource binary ONCE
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

  // Read each main .gltf/.glb file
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

      // Legacy direct-import bundle format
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

      // Deduplicated folder bundle format referencing sharedResources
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
const PROJECT_DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_CHECKPOINTS = 'checkpoints';
const STORE_SESSION = 'sessionMeta';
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
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Không mở được Project DB.'));
  });
}

export async function readProjectSlot(slotId) {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).get(slotId);
    req.onsuccess = () => {
      db.close();
      resolve(req.result || null);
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

export async function deleteProjectSlot(slotId) {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).delete(slotId);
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

/**
 * Atomic Save:
 * 1. Stages into 'tempSave'.
 * 2. Runs validateWorld() + manifest checksum verification.
 * 3. Commits to 'main' and deletes 'tempSave' in one IndexedDB transaction.
 * If anything fails (or simulateError is true), 'main' stays untouched.
 */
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
    req.onsuccess = () => {
      db.close();
      const items = (req.result || []).sort(
        (a, b) => (a.orderKey || a.createdAt) - (b.orderKey || b.createdAt)
      );
      resolve(items);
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
      // Also check synchronous localStorage mirror in case tab closed before IDB finished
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

// ---- Optional Level C: Physical File Deletion via File System Access API ----

export function isPhysicalDeleteSupported() {
  return (
    typeof window !== 'undefined' &&
    typeof window.showDirectoryPicker === 'function'
  );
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


