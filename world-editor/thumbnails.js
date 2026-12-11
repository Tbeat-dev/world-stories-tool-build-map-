/**
 * Offscreen Asset Thumbnail Generator & IndexedDB Cache
 * - Uses a single offscreen WebGLRenderer (128x128, transparent background).
 * - Processes 1 asset at a time via queue, triggered by IntersectionObserver.
 * - Stores PNG dataURLs in a dedicated IndexedDB store ('world-editor-thumbnails-db')
 *   keyed by assetId + path.
 */

import * as THREE from 'three';
import { getContentBlobFromIDB } from './storage.js';

const THUMB_DB_NAME = 'world-editor-thumbnails-db';
const THUMB_DB_VERSION = 1;
const THUMB_STORE = 'thumbnails';

function openThumbDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(THUMB_DB_NAME, THUMB_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(THUMB_STORE)) {
        db.createObjectStore(THUMB_STORE, { keyPath: 'assetId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getCachedThumbnail(assetId, expectedPath) {
  try {
    if (typeof indexedDB === 'undefined') return null;
    const db = await openThumbDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(THUMB_STORE, 'readonly');
      const req = tx.objectStore(THUMB_STORE).get(assetId);
      req.onsuccess = () => {
        db.close();
        const rec = req.result;
        if (rec && rec.path === expectedPath && rec.dataUrl) {
          resolve(rec.dataUrl);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

export async function saveCachedThumbnail(assetId, path, dataUrl) {
  try {
    if (typeof indexedDB === 'undefined') return false;
    const db = await openThumbDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(THUMB_STORE, 'readwrite');
      tx.objectStore(THUMB_STORE).put({
        assetId,
        path,
        dataUrl,
        savedAt: Date.now(),
      });
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    });
  } catch {
    return false;
  }
}

export async function deleteCachedThumbnail(assetId) {
  try {
    if (typeof indexedDB === 'undefined') return false;
    const db = await openThumbDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(THUMB_STORE, 'readwrite');
      tx.objectStore(THUMB_STORE).delete(assetId);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    });
  } catch {
    return false;
  }
}

export class ThumbnailManager {
  constructor({ viewport, worldState }) {
    this.viewport = viewport;
    this.worldState = worldState;
    this.memoryCache = new Map();
    this._queue = [];
    this._queuedIds = new Set();
    this._processing = false;
    this._renderer = null;
    this._scene = null;
    this._camera = null;
  }

  _ensureOffscreenRenderer() {
    if (this._renderer) return;
    this._renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: !this.viewport?.isSoftwareGl,
      preserveDrawingBuffer: true,
    });
    this._renderer.setPixelRatio(1);
    this._renderer.setSize(128, 128, false);
    this._renderer.setClearColor(0x000000, 0);

    this._scene = new THREE.Scene();
    const amb = new THREE.AmbientLight(0xffffff, 0.9);
    const dir = new THREE.DirectionalLight(0xffffff, 1.35);
    dir.position.set(3, 5, 4);
    const rim = new THREE.DirectionalLight(0x88bbff, 0.5);
    rim.position.set(-3, 2, -3);
    this._scene.add(amb, dir, rim);

    this._camera = new THREE.PerspectiveCamera(38, 1, 0.05, 500);
  }

  getMemoryCached(asset) {
    const entry = this.memoryCache.get(asset.assetId);
    if (entry && entry.path === asset.path) {
      return entry.dataUrl;
    }
    return null;
  }

  enqueue(asset, onReady) {
    if (!asset) return;
    const assetType = String(asset.type || 'model').toLowerCase();
    if (assetType !== 'model' && assetType !== 'mesh' && assetType !== 'texture') {
      return;
    }
    const mem = this.getMemoryCached(asset);
    if (mem) {
      onReady(mem);
      return;
    }
    if (this._queuedIds.has(asset.assetId)) return;
    this._queuedIds.add(asset.assetId);
    this._queue.push({ asset, onReady });
    this._drainQueue();
  }

  async generateNow(asset) {
    if (!asset) return null;
    const mem = this.getMemoryCached(asset);
    if (mem) return mem;

    const cached = await getCachedThumbnail(asset.assetId, asset.path);
    if (cached) {
      this.memoryCache.set(asset.assetId, { path: asset.path, dataUrl: cached });
      return cached;
    }

    try {
      const dataUrl = await this._renderAssetThumbnail(asset);
      if (dataUrl) {
        this.memoryCache.set(asset.assetId, { path: asset.path, dataUrl });
        await saveCachedThumbnail(asset.assetId, asset.path, dataUrl);
      }
      return dataUrl;
    } catch {
      return null;
    }
  }

  async _drainQueue() {
    if (this._processing) return;
    this._processing = true;
    try {
      while (this._queue.length > 0) {
        const job = this._queue.shift();
        this._queuedIds.delete(job.asset.assetId);
        if (!this.worldState.hasAsset(job.asset.assetId)) continue;
        const url = await this.generateNow(job.asset);
        if (url && typeof job.onReady === 'function') {
          job.onReady(url);
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    } finally {
      this._processing = false;
    }
  }

  async _renderAssetThumbnail(asset) {
    if (asset.type === 'texture') {
      const record = await getContentBlobFromIDB(asset.hash);
      if (!record?.blob) return null;
      let bitmap;
      try {
        bitmap = await createImageBitmap(record.blob);
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 128;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        const scale = Math.min(128 / bitmap.width, 128 / bitmap.height);
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        ctx.drawImage(bitmap, (128 - width) / 2, (128 - height) / 2, width, height);
        return canvas.toDataURL('image/png');
      } finally {
        bitmap?.close?.();
      }
    }

    const assetType = String(asset.type || 'model').toLowerCase();
    if ((assetType !== 'model' && assetType !== 'mesh') || String(asset.path || '').startsWith('asset://')) {
      return null;
    }

    const modelClone = await this.viewport.acquireTempModelForThumbnail(asset);
    if (!modelClone) return null;

    this._ensureOffscreenRenderer();
    const wrapper = new THREE.Group();
    wrapper.add(modelClone);
    this._scene.add(wrapper);

    try {
      wrapper.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(wrapper);
      if (box.isEmpty()) {
        return null;
      }
      const center = new THREE.Vector3();
      const size = new THREE.Vector3();
      box.getCenter(center);
      box.getSize(size);
      const maxDim = Math.max(size.x, size.y, size.z, 0.01);
      const fovRad = THREE.MathUtils.degToRad(this._camera.fov);
      const dist = (maxDim / (2 * Math.tan(fovRad / 2))) * 1.45;

      const viewDir = new THREE.Vector3(1, 0.72, 1.2).normalize();
      this._camera.position.copy(center).addScaledVector(viewDir, dist);
      this._camera.near = Math.max(0.01, dist * 0.02);
      this._camera.far = Math.max(100, dist * 10);
      this._camera.lookAt(center);
      this._camera.updateProjectionMatrix();

      this._renderer.render(this._scene, this._camera);
      return this._renderer.domElement.toDataURL('image/png');
    } finally {
      this._scene.remove(wrapper);
      this.viewport.releaseTempModelForThumbnail(asset.assetId, modelClone);
    }
  }

  async removeFromCache(assetId) {
    this.memoryCache.delete(assetId);
    await deleteCachedThumbnail(assetId);
  }

  pruneRemovedAssets(activeAssetIds) {
    const activeSet = new Set(activeAssetIds);
    for (const key of this.memoryCache.keys()) {
      if (!activeSet.has(key)) {
        this.memoryCache.delete(key);
        deleteCachedThumbnail(key).catch(() => {});
      }
    }
  }

  dispose() {
    this._queue = [];
    this._queuedIds.clear();
    if (this._renderer) {
      this._renderer.dispose();
      this._renderer = null;
    }
  }
}
