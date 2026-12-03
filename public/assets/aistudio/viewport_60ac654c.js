/**
 * Viewport Module (Phase 1)
 * Purely reads from WorldState and reflects it in a Three.js Scene.
 * User interactions (selection, gizmo release) dispatch Commands via CommandManager.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import {
  TerrainBrushCommand,
  UpdateObjectCommand,
  UpdateObjectsBatchCommand,
  decodeHeightmapRLE,
} from './commands.js';
import { resolveRelativePath } from './folderImport.js';
import { getAssetBundleFromIDB } from './storage.js';

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function createErrorLabelTexture(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#7f1d1d';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 40px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function createErrorPlaceholderGroup(labelText = 'MODEL LOAD FAILED') {
  const group = new THREE.Group();
  group.name = 'ModelLoadFailedPlaceholder';

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const boxMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    roughness: 0.65,
    metalness: 0.1,
  });
  const box = new THREE.Mesh(boxGeo, boxMat);
  box.position.y = 0.5;
  box.castShadow = true;
  box.receiveShadow = true;
  group.add(box);

  const labelTex = createErrorLabelTexture(labelText);
  const spriteMat = new THREE.SpriteMaterial({ map: labelTex, depthTest: false });
  const sprite = new THREE.Sprite(spriteMat);
  sprite.position.set(0, 1.45, 0);
  sprite.scale.set(2.2, 0.55, 1);
  group.add(sprite);

  group.userData.isErrorPlaceholder = true;
  return group;
}

function createLoadingPlaceholder() {
  const geo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
  const mat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    wireframe: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.3;
  mesh.userData.isPlaceholder = true;
  return mesh;
}

function hasSkinnedMesh(root) {
  let found = false;
  root.traverse((node) => {
    if (node.isSkinnedMesh) found = true;
  });
  return found;
}

function cloneTemplate(template, { cloneMaterial = false } = {}) {
  const cloned = hasSkinnedMesh(template)
    ? SkeletonUtils.clone(template)
    : template.clone(true);

  if (cloneMaterial) {
    const ownedMaterials = [];
    cloned.traverse((node) => {
      if (!node.isMesh || !node.material) return;
      if (Array.isArray(node.material)) {
        node.material = node.material.map((m) => {
          const copy = m.clone();
          ownedMaterials.push(copy);
          return copy;
        });
      } else {
        const copy = node.material.clone();
        ownedMaterials.push(copy);
        node.material = copy;
      }
    });
    cloned.userData.ownedMaterials = ownedMaterials;
  }

  return cloned;
}

function countGeometryStats(root) {
  let meshCount = 0;
  let vertexCount = 0;
  if (!root) return { meshCount, vertexCount };
  root.traverse((node) => {
    if (node.isMesh && node.geometry) {
      meshCount += 1;
      const posAttr = node.geometry.getAttribute('position');
      if (posAttr) vertexCount += posAttr.count;
    }
  });
  return { meshCount, vertexCount };
}

function disposeInstanceOwnedResources(modelRoot) {
  if (!modelRoot) return;
  if (modelRoot.userData?.isPlaceholder || modelRoot.userData?.isErrorPlaceholder) {
    disposeObjectResources(modelRoot);
    return;
  }
  const ownedMats = modelRoot.userData?.ownedMaterials;
  if (Array.isArray(ownedMats)) {
    for (const mat of ownedMats) {
      if (mat && typeof mat.dispose === 'function') {
        mat.dispose();
      }
    }
  }
}

function createBundleFromFiles(files) {
  const fileList = Array.from(files || []);
  if (fileList.length === 0) {
    throw new Error('Không có file nào được chọn.');
  }

  const mainFile =
    fileList.find((f) => /\.glb$/i.test(f.name)) ||
    fileList.find((f) => /\.gltf$/i.test(f.name));

  if (!mainFile) {
    throw new Error('Vui lòng chọn ít nhất một file .glb hoặc .gltf.');
  }

  const exactMap = new Map();
  const baseMap = new Map();
  const lowerBaseMap = new Map();
  const blobUrls = [];

  for (const file of fileList) {
    const blobUrl = URL.createObjectURL(file);
    blobUrls.push(blobUrl);
    const relPath = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
    exactMap.set(relPath, blobUrl);
    baseMap.set(file.name, blobUrl);
    lowerBaseMap.set(file.name.toLowerCase(), blobUrl);
  }

  const mainUrl = baseMap.get(mainFile.name);
  return {
    mainFileName: mainFile.name,
    mainUrl,
    exactMap,
    baseMap,
    lowerBaseMap,
    blobUrls,
  };
}

function revokeBundle(bundle) {
  if (!bundle) return;
  if (bundle.ownsMainUrl && bundle.mainUrl) {
    URL.revokeObjectURL(bundle.mainUrl);
    return;
  }
  if (Array.isArray(bundle.ownedBlobUrls)) {
    for (const url of bundle.ownedBlobUrls) {
      URL.revokeObjectURL(url);
    }
  } else if (Array.isArray(bundle.blobUrls)) {
    for (const url of bundle.blobUrls) {
      URL.revokeObjectURL(url);
    }
  }
}

function disposeObjectResources(root) {
  if (!root) return;
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();

  root.traverse((node) => {
    if (node.geometry) {
      geometries.add(node.geometry);
    }
    if (node.material) {
      const mats = Array.isArray(node.material)
        ? node.material
        : [node.material];
      for (const mat of mats) {
        if (!mat) continue;
        materials.add(mat);
        for (const key of Object.keys(mat)) {
          const val = mat[key];
          if (val && val.isTexture) {
            textures.add(val);
          }
        }
      }
    }
  });

  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geo of geometries) geo.dispose();
}

export class Viewport {
  constructor({ container, worldState, commandManager, onStatus }) {
    this.container = container;
    this.worldState = worldState;
    this.commandManager = commandManager;
    this.onStatus = onStatus || (() => {});

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b111c);

    this.zoneRoot = new THREE.Group();
    this.zoneRoot.name = 'ZoneRoot';
    this.scene.add(this.zoneRoot);

    this.worldRoot = new THREE.Group();
    this.worldRoot.name = 'WorldRoot';
    this.scene.add(this.worldRoot);

    this.lightRoot = new THREE.Group();
    this.lightRoot.name = 'WorldLightsRoot';
    this.scene.add(this.lightRoot);

    this.spawnRoot = new THREE.Group();
    this.spawnRoot.name = 'SpawnPointsRoot';
    this.scene.add(this.spawnRoot);

    this.triggerRoot = new THREE.Group();
    this.triggerRoot.name = 'TriggersRoot';
    this.scene.add(this.triggerRoot);

    this.collisionRoot = new THREE.Group();
    this.collisionRoot.name = 'CollisionWireframesRoot';
    this.collisionRoot.visible = false;
    this.scene.add(this.collisionRoot);

    this.terrainRoot = new THREE.Group();
    this.terrainRoot.name = 'TerrainsRoot';
    this.scene.add(this.terrainRoot);

    this.multiPivotGroup = new THREE.Group();
    this.multiPivotGroup.name = 'MultiSelectPivot';
    this.scene.add(this.multiPivotGroup);

    const width = Math.max(container.clientWidth || 800, 1);
    const height = Math.max(container.clientHeight || 600, 1);

    this.camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 1000);
    this.camera.position.set(10, 8, 12);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    this._setupLightsAndGrid();
    this._setupControls();

    this.gltfLoader = new GLTFLoader();
    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = null;

    // Runtime state derived solely from WorldState
    this.object3DMap = new Map(); // objectId -> THREE.Group wrapper
    this.zoneHelperMap = new Map(); // zoneId -> THREE.Box3Helper
    this.lightEntryMap = new Map(); // lightId -> { group, light, helper }
    this.spawnMarkerMap = new Map(); // spawnId -> THREE.Group
    this.triggerHelperMap = new Map(); // triggerId -> { group, boxHelper, fillMesh }
    this.collisionHelperMap = new Map(); // objectId -> THREE.LineSegments
    this.terrainMeshMap = new Map(); // terrainId -> THREE.Mesh
    this._collisionVisible = false;
    this._brushConfig = {
      enabled: false,
      mode: 'raise',
      radius: 6,
      strength: 0.6,
      flattenHeight: 0,
    };
    this._brushStroke = null;
    this._brushCursor = this._createBrushCursor();
    this.scene.add(this._brushCursor);
    this.assetTemplateCache = new Map(); // assetId -> { promise, template, isErrorPlaceholder }
    this.runtimeAssetBundles = new Map(); // assetId -> bundle ({ mainUrl, exactMap, baseMap, blobUrls })
    this.sharedResourceBlobUrls = new Map(); // resourceKey -> shared blob: URL
    this.placeholderAssets = new Set(); // assetId explicitly approved by user to render red error placeholder
    this.onAssetLoadError = null; // optional callback ({ asset, error })
    this.onAssetLoadStateChanged = null; // optional callback (assetId, state)

    this.selectionHelpers = [];
    this.selectionHelper = null;
    this._attachedObjectId = null;
    this._dragStartTransform = null;
    this._multiDragEntries = null;
    this._pivotStartInv = null;
    this._toolMode = 'translate'; // 'select' | 'translate' | 'rotate' | 'scale'
    this._shadingMode = 'lit'; // 'lit' | 'wireframe'
    this.onCameraTick = null;
    this._disposed = false;
    this._animFrameId = null;

    this._bindEvents();
    this._bindTerrainBrushEvents();
    this.syncFromWorldState();
    this._startLoop();
  }

  _setupLightsAndGrid() {
    const ambient = new THREE.AmbientLight(0xffffff, 0.7);
    this.scene.add(ambient);

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x334155, 0.55);
    this.scene.add(hemi);

    const dirLight = new THREE.DirectionalLight(0xfff7ed, 1.35);
    dirLight.position.set(14, 24, 16);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    this.scene.add(dirLight);

    this.gridHelper = new THREE.GridHelper(60, 60, 0x2a3d63, 0x16223a);
    this.gridHelper.position.y = 0;
    if (this.gridHelper.material) {
      const mats = Array.isArray(this.gridHelper.material)
        ? this.gridHelper.material
        : [this.gridHelper.material];
      for (const m of mats) {
        m.transparent = true;
        m.opacity = 0.45;
      }
    }
    this.scene.add(this.gridHelper);

    this.axesHelper = new THREE.AxesHelper(2);
    this.axesHelper.position.y = 0.01;
    this.scene.add(this.axesHelper);
  }

  _setupControls() {
    this.orbitControls = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbitControls.enableDamping = true;
    this.orbitControls.dampingFactor = 0.08;
    this.orbitControls.target.set(0, 1, 0);

    this.transformControls = new TransformControls(
      this.camera,
      this.renderer.domElement
    );
    this.transformControls.setMode('translate');
    this.transformControls.setSize(0.85);

    const gizmoHelper =
      typeof this.transformControls.getHelper === 'function'
        ? this.transformControls.getHelper()
        : this.transformControls;
    this.scene.add(gizmoHelper);

    this.transformControls.addEventListener('dragging-changed', (event) => {
      const isDragging = Boolean(event.value);
      this.orbitControls.enabled = !isDragging;
      if (isDragging) {
        this._onGizmoDragStart();
      } else {
        this._onGizmoDragEnd();
      }
    });

    this.transformControls.addEventListener('objectChange', () => {
      if (this._multiDragEntries) {
        this._applyMultiDragDelta();
      }
      for (const helper of this.selectionHelpers) {
        helper.update();
      }
    });
  }

  _bindEvents() {
    this._unsubWorld = this.worldState.subscribe((eventType) => {
      if (eventType === 'world:changed' || eventType === 'assets:changed') {
        this.syncFromWorldState();
      } else if (eventType === 'selection:changed') {
        this.syncSelection();
      } else if (eventType === 'zone:active-changed') {
        this.syncZones();
      }
    });

    this._onPointerDown = (e) => {
      if (e.button !== 0) return;
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    this._onPointerUp = (e) => {
      if (e.button !== 0 || !this.pointerDownPos) return;
      const dx = e.clientX - this.pointerDownPos.x;
      const dy = e.clientY - this.pointerDownPos.y;
      this.pointerDownPos = null;
      if (Math.hypot(dx, dy) > 5) return;
      if (this.transformControls.dragging || this.transformControls.axis !== null) {
        return;
      }
      this._pickObjectAt(e.clientX, e.clientY, e);
    };

    this.renderer.domElement.addEventListener('pointerdown', this._onPointerDown);
    this.renderer.domElement.addEventListener('pointerup', this._onPointerUp);

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(this.container);
  }

  resize() {
    if (this._disposed) return;
    const width = Math.max(this.container.clientWidth || 1, 1);
    const height = Math.max(this.container.clientHeight || 1, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  _startLoop() {
    const tick = () => {
      if (this._disposed) return;
      this._animFrameId = requestAnimationFrame(tick);
      this.orbitControls.update();
      for (const helper of this.selectionHelpers) {
        if (helper.visible) helper.update();
      }
      if (this.onCameraTick) {
        this.onCameraTick(this.camera.quaternion);
      }
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }

  setGizmoMode(mode) {
    if (mode === 'select') {
      this._toolMode = 'select';
      this.syncSelection();
      this.onStatus('Công cụ: Select (Q)');
      return;
    }
    if (!['translate', 'rotate', 'scale'].includes(mode)) return;
    this._toolMode = mode;
    this.transformControls.setMode(mode);
    this.syncSelection();
    this.onStatus(`Gizmo: ${mode}`);
  }

  getGizmoMode() {
    return this._toolMode === 'select' ? 'select' : this.transformControls.getMode();
  }

  setGridVisible(visible) {
    if (this.gridHelper) this.gridHelper.visible = Boolean(visible);
  }

  setAxesVisible(visible) {
    if (this.axesHelper) this.axesHelper.visible = Boolean(visible);
  }

  setCameraPreset(preset) {
    const target = this.orbitControls.target.clone();
    const dist = Math.max(this.camera.position.distanceTo(target), 8);
    if (preset === 'top') {
      this.camera.position.set(target.x, target.y + dist, target.z + 0.001);
    } else if (preset === 'front') {
      this.camera.position.set(target.x, target.y + 1.5, target.z + dist);
    } else if (preset === 'right') {
      this.camera.position.set(target.x + dist, target.y + 1.5, target.z);
    } else {
      this.camera.position.set(target.x + 10, target.y + 7, target.z + 12);
    }
    this.camera.lookAt(target);
    this.orbitControls.update();
  }

  focusSelection() {
    const selectedId = this.worldState.getSelectedObjectId();
    const selectedGroup = selectedId ? this.object3DMap.get(selectedId) : null;
    if (!selectedGroup) {
      this.orbitControls.target.set(0, 1, 0);
      this.camera.position.set(10, 8, 12);
      this.orbitControls.update();
      return;
    }
    const box = new THREE.Box3().setFromObject(selectedGroup);
    if (box.isEmpty()) {
      const pos = selectedGroup.getWorldPosition(new THREE.Vector3());
      this.orbitControls.target.copy(pos);
      this.camera.position.copy(pos).add(new THREE.Vector3(5, 4, 6));
      this.orbitControls.update();
      return;
    }
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const dist = maxDim * 2.4;
    const dir = this.camera.position
      .clone()
      .sub(this.orbitControls.target)
      .normalize();
    if (dir.lengthSq() < 0.001) dir.set(1, 0.7, 1).normalize();
    this.orbitControls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.orbitControls.update();
  }

  setShadingMode(mode) {
    this._shadingMode = mode === 'wireframe' ? 'wireframe' : 'lit';
    const isWire = this._shadingMode === 'wireframe';
    for (const group of this.object3DMap.values()) {
      const modelRoot = group.userData?.modelRoot;
      if (!modelRoot) continue;
      modelRoot.traverse((node) => {
        if (!node.isMesh || !node.material) return;
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const mat of mats) {
          if (mat && 'wireframe' in mat) mat.wireframe = isWire;
        }
      });
    }
  }

  /**
   * Live visual preview during Inspector scrub drag (before single Command on mouseUp).
   */
  previewObjectTransform(objectId, transform) {
    const group = this.object3DMap.get(objectId);
    if (!group || !transform) return;
    group.position.set(...transform.position);
    group.rotation.set(
      THREE.MathUtils.degToRad(transform.rotation[0]),
      THREE.MathUtils.degToRad(transform.rotation[1]),
      THREE.MathUtils.degToRad(transform.rotation[2]),
      'XYZ'
    );
    group.scale.set(...transform.scale);
    if (this.selectionHelper && this._attachedObjectId === objectId) {
      this.selectionHelper.update();
    }
  }

  async acquireTempModelForThumbnail(asset) {
    if (!asset) return null;
    const cached = this.assetTemplateCache.get(asset.assetId);
    if (cached && cached.template && !cached.isErrorPlaceholder) {
      return cloneTemplate(cached.template);
    }

    let bundle = this.runtimeAssetBundles.get(asset.assetId) || null;
    if (!bundle) {
      try {
        const idbBundle = await getAssetBundleFromIDB(asset.assetId);
        if (idbBundle) {
          bundle = idbBundle.mainFile
            ? this._buildBundleFromResolvedResources({
                mainFile: idbBundle.mainFile,
                mainPath: idbBundle.mainPath || idbBundle.mainFileName,
                dependencies: idbBundle.resolvedResources,
              })
            : createBundleFromFiles(idbBundle.files);
          this.runtimeAssetBundles.set(asset.assetId, bundle);
        }
      } catch {
        // Ignore IDB miss
      }
    }

    const loadUrl = bundle ? bundle.mainUrl : asset.path;
    const fileName = bundle ? bundle.mainFileName : asset.path;
    try {
      const model = await this._loadGltfScene({ loadUrl, fileName, bundle });
      model.userData._isTempThumbnailModel = true;
      return model;
    } catch {
      return null;
    }
  }

  releaseTempModelForThumbnail(assetId, tempModel) {
    if (!tempModel) return;
    if (tempModel.userData?._isTempThumbnailModel) {
      disposeObjectResources(tempModel);
    } else {
      disposeInstanceOwnedResources(tempModel);
    }
  }

  _pickObjectAt(clientX, clientY, event = null) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );

    this.raycaster.setFromCamera(ndc, this.camera);
    const intersects = this.raycaster.intersectObjects(this.worldRoot.children, true);

    let hitObjectId = null;
    for (const hit of intersects) {
      let cur = hit.object;
      while (cur && cur !== this.worldRoot) {
        if (cur.userData && cur.userData.objectId) {
          hitObjectId = cur.userData.objectId;
          break;
        }
        cur = cur.parent;
      }
      if (hitObjectId) break;
    }

    const additive = Boolean(event && (event.ctrlKey || event.metaKey || event.shiftKey));
    if (additive) {
      if (!hitObjectId) return;
      const current = this.worldState.getSelection();
      if (current.includes(hitObjectId)) {
        this.worldState.setSelection(current.filter((id) => id !== hitObjectId));
      } else {
        this.worldState.setSelection([...current, hitObjectId]);
      }
      return;
    }

    this.worldState.setSelection(hitObjectId ? [hitObjectId] : []);
  }

  _applyMultiDragDelta() {
    if (!this._multiDragEntries || !this._pivotStartInv) return;
    this.multiPivotGroup.updateMatrixWorld(true);
    const deltaMat = this.multiPivotGroup.matrixWorld
      .clone()
      .multiply(this._pivotStartInv);

    for (const entry of this._multiDragEntries) {
      const targetWorld = deltaMat.clone().multiply(entry.startWorldMatrix);
      if (entry.group.parent) {
        entry.group.parent.updateMatrixWorld(true);
        const parentInv = entry.group.parent.matrixWorld.clone().invert();
        const localMat = parentInv.multiply(targetWorld);
        localMat.decompose(
          entry.group.position,
          entry.group.quaternion,
          entry.group.scale
        );
      } else {
        targetWorld.decompose(
          entry.group.position,
          entry.group.quaternion,
          entry.group.scale
        );
      }
    }
  }

  _onGizmoDragStart() {
    if (this._attachedObjectId === '__MULTI__') {
      const selection = this.worldState.getSelection();
      const selectedSet = new Set(selection);
      const topIds = selection.filter((id) => {
        let cur = this.worldState.getObject(id);
        const seen = new Set();
        while (cur && cur.parentId && !seen.has(cur.objectId)) {
          seen.add(cur.objectId);
          if (selectedSet.has(cur.parentId)) return false;
          cur = this.worldState.getObject(cur.parentId);
        }
        return true;
      });

      this.multiPivotGroup.updateMatrixWorld(true);
      this._pivotStartInv = this.multiPivotGroup.matrixWorld.clone().invert();
      this._multiDragEntries = [];
      for (const id of topIds) {
        const group = this.object3DMap.get(id);
        const obj = this.worldState.getObject(id);
        if (!group || !obj) continue;
        group.updateMatrixWorld(true);
        this._multiDragEntries.push({
          objectId: id,
          group,
          startWorldMatrix: group.matrixWorld.clone(),
          startTransform: obj.transform,
        });
      }
      this._dragStartTransform = null;
      return;
    }

    const objectId = this._attachedObjectId;
    if (!objectId) {
      this._dragStartTransform = null;
      return;
    }
    const obj = this.worldState.getObject(objectId);
    if (obj) {
      this._dragStartTransform = obj.transform;
    }
  }

  _onGizmoDragEnd() {
    if (this._multiDragEntries) {
      const entries = this._multiDragEntries;
      this._multiDragEntries = null;
      this._pivotStartInv = null;

      const updates = [];
      for (const entry of entries) {
        const g = entry.group;
        const nextTransform = {
          position: [
            round4(g.position.x),
            round4(g.position.y),
            round4(g.position.z),
          ],
          rotation: [
            round4(THREE.MathUtils.radToDeg(g.rotation.x)),
            round4(THREE.MathUtils.radToDeg(g.rotation.y)),
            round4(THREE.MathUtils.radToDeg(g.rotation.z)),
          ],
          scale: [
            Math.max(0.0001, round4(g.scale.x)),
            Math.max(0.0001, round4(g.scale.y)),
            Math.max(0.0001, round4(g.scale.z)),
          ],
        };
        if (JSON.stringify(nextTransform) !== JSON.stringify(entry.startTransform)) {
          updates.push({ objectId: entry.objectId, patch: { transform: nextTransform } });
        }
      }

      if (updates.length > 0) {
        try {
          this.commandManager.execute(
            new UpdateObjectsBatchCommand({
              updates,
              label: `Move/Transform ${updates.length} Objects`,
            })
          );
        } catch (err) {
          this.onStatus(`Lỗi transform: ${err.message}`, true);
          this.syncFromWorldState();
        }
      }
      return;
    }

    const objectId = this._attachedObjectId;
    const group = objectId ? this.object3DMap.get(objectId) : null;
    if (!objectId || !group || !this._dragStartTransform) {
      this._dragStartTransform = null;
      return;
    }

    const nextTransform = {
      position: [
        round4(group.position.x),
        round4(group.position.y),
        round4(group.position.z),
      ],
      rotation: [
        round4(THREE.MathUtils.radToDeg(group.rotation.x)),
        round4(THREE.MathUtils.radToDeg(group.rotation.y)),
        round4(THREE.MathUtils.radToDeg(group.rotation.z)),
      ],
      scale: [
        Math.max(0.0001, round4(group.scale.x)),
        Math.max(0.0001, round4(group.scale.y)),
        Math.max(0.0001, round4(group.scale.z)),
      ],
    };

    const changed =
      JSON.stringify(nextTransform) !== JSON.stringify(this._dragStartTransform);
    this._dragStartTransform = null;

    if (changed) {
      try {
        this.commandManager.execute(
          new UpdateObjectCommand({
            objectId,
            patch: { transform: nextTransform },
          })
        );
      } catch (err) {
        this.onStatus(`Lỗi transform: ${err.message}`, true);
        this.syncFromWorldState();
      }
    }
  }

  /**
   * Used by Self-Test 2 and programmatic gizmo tests to simulate releasing the gizmo
   * after manipulating the Three.js Object3D in Viewport.
   */
  simulateGizmoTransform(objectId, nextTransform) {
    const group = this.object3DMap.get(objectId);
    if (!group) {
      throw new Error(`Viewport không tìm thấy Object3D cho "${objectId}".`);
    }
    this.worldState.setSelection([objectId]);
    this._onGizmoDragStart();
    group.position.set(...nextTransform.position);
    group.rotation.set(
      THREE.MathUtils.degToRad(nextTransform.rotation[0]),
      THREE.MathUtils.degToRad(nextTransform.rotation[1]),
      THREE.MathUtils.degToRad(nextTransform.rotation[2]),
      'XYZ'
    );
    group.scale.set(...nextTransform.scale);
    this._onGizmoDragEnd();
  }

  simulateMultiGizmoMove(objectIds, deltaPosition) {
    this.worldState.setSelection(objectIds);
    this._onGizmoDragStart();
    this.multiPivotGroup.position.x += deltaPosition[0];
    this.multiPivotGroup.position.y += deltaPosition[1];
    this.multiPivotGroup.position.z += deltaPosition[2];
    this._applyMultiDragDelta();
    this._onGizmoDragEnd();
  }

  _createLoaderForBundle(bundle) {
    if (!bundle) {
      return { loader: new GLTFLoader(), resourceErrors: [] };
    }
    const manager = new THREE.LoadingManager();
    const resourceErrors = [];
    manager.onError = (url) => {
      resourceErrors.push(url);
    };

    const blobSet = new Set(bundle.blobUrls);
    const originPrefix =
      bundle.mainUrl && bundle.mainUrl.startsWith('blob:')
        ? `${bundle.mainUrl.slice(0, bundle.mainUrl.lastIndexOf('/') + 1)}`
        : '';

    manager.setURLModifier((url) => {
      if (blobSet.has(url)) return url;

      let candidate = url;
      if (originPrefix && candidate.startsWith(originPrefix)) {
        candidate = candidate.slice(originPrefix.length);
      }

      const clean = decodeURIComponent(candidate.split('?')[0].split('#')[0])
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      const lowerClean = clean.toLowerCase();

      if (bundle.uriMap && bundle.uriMap.has(lowerClean)) {
        return bundle.uriMap.get(lowerClean);
      }
      if (bundle.exactMap.has(clean)) {
        return bundle.exactMap.get(clean);
      }
      if (bundle.exactMap.has(lowerClean)) {
        return bundle.exactMap.get(lowerClean);
      }
      const base = clean.split('/').pop();
      if (base && bundle.baseMap.has(base)) {
        return bundle.baseMap.get(base);
      }
      if (base && bundle.lowerBaseMap.has(base.toLowerCase())) {
        return bundle.lowerBaseMap.get(base.toLowerCase());
      }
      return url;
    });

    return { loader: new GLTFLoader(manager), resourceErrors };
  }

  _getOrCreateSharedBlobUrl(resourceKey, file) {
    if (this.sharedResourceBlobUrls.has(resourceKey)) {
      return this.sharedResourceBlobUrls.get(resourceKey);
    }
    const url = URL.createObjectURL(file);
    this.sharedResourceBlobUrls.set(resourceKey, url);
    return url;
  }

  _buildBundleFromResolvedResources({
    mainFile,
    mainPath,
    dependencies,
  }) {
    const mainUrl = URL.createObjectURL(mainFile);
    const exactMap = new Map();
    const baseMap = new Map();
    const lowerBaseMap = new Map();
    const uriMap = new Map();
    const blobUrls = [mainUrl];

    for (const dep of dependencies || []) {
      const depFile = dep.file || dep.entry?.file;
      if (!depFile) continue;
      const depUrl = this._getOrCreateSharedBlobUrl(dep.resourceKey, depFile);
      blobUrls.push(depUrl);

      const resolvedFull = (dep.path || dep.entry?.path || depFile.name).replace(
        /\\/g,
        '/'
      );
      const base = depFile.name;
      exactMap.set(resolvedFull, depUrl);
      exactMap.set(resolvedFull.toLowerCase(), depUrl);
      baseMap.set(base, depUrl);
      lowerBaseMap.set(base.toLowerCase(), depUrl);

      if (dep.uri) {
        const cleanRaw = decodeURIComponent(
          dep.uri.split('?')[0].split('#')[0]
        )
          .replace(/\\/g, '/')
          .replace(/^\.\//, '')
          .toLowerCase();
        uriMap.set(cleanRaw, depUrl);
        const collapsedFromRoot = resolveRelativePath('', dep.uri).toLowerCase();
        uriMap.set(collapsedFromRoot, depUrl);
      }
    }

    return {
      mainFileName: mainPath || mainFile.name,
      mainUrl,
      exactMap,
      baseMap,
      lowerBaseMap,
      uriMap,
      blobUrls,
      ownedBlobUrls: [mainUrl],
    };
  }

  /**
   * Registers a folder-scanned asset WITHOUT loading geometry or textures yet ("Chưa nạp").
   * Shared resources are deduplicated in RAM via sharedResourceBlobUrls.
   */
  registerLazyFolderAssetBundle(assetId, descriptor) {
    const prevBundle = this.runtimeAssetBundles.get(assetId);
    if (prevBundle) revokeBundle(prevBundle);

    const bundle = this._buildBundleFromResolvedResources({
      mainFile: descriptor.mainEntry.file,
      mainPath: descriptor.path,
      dependencies: descriptor.dependencies,
    });
    this.runtimeAssetBundles.set(assetId, bundle);
    this.placeholderAssets.delete(assetId);
  }

  getAssetLoadState(assetId) {
    if (this.placeholderAssets.has(assetId)) return 'error';
    const cached = this.assetTemplateCache.get(assetId);
    if (!cached) return 'unloaded';
    if (cached.isErrorPlaceholder) return 'error';
    if (cached.template) return 'loaded';
    return 'loading';
  }

  _loadGltfScene({ loadUrl, fileName, bundle }) {
    return new Promise((resolve, reject) => {
      const { loader, resourceErrors } = this._createLoaderForBundle(bundle);
      loader.load(
        loadUrl,
        (gltf) => {
          if (resourceErrors.length > 0) {
            const failedNames = resourceErrors.map((u) => u.split('/').pop());
            reject(
              new Error(
                `Thiếu hoặc lỗi tải tài nguyên đi kèm (${failedNames.join(', ')})`
              )
            );
            return;
          }
          const model = gltf.scene || (gltf.scenes && gltf.scenes[0]);
          if (!model) {
            reject(new Error('File GLB/GLTF không chứa scene hợp lệ.'));
            return;
          }
          model.traverse((child) => {
            if (child.isMesh) {
              child.castShadow = true;
              child.receiveShadow = true;
            }
          });
          resolve(model);
        },
        undefined,
        (err) => {
          const reason = err?.message || 'Không thể parse hoặc đọc file GLB/GLTF';
          reject(new Error(`Lỗi tải "${fileName}": ${reason}`));
        }
      );
    });
  }

  /**
   * Pre-validates and caches a newly imported .glb / multi-file .gltf bundle under assetId.
   * Rejects with clear error (filename + reason) without adding any fallback/placeholder.
   */
  async importFilesAsAsset(assetId, files) {
    const bundle = createBundleFromFiles(files);
    try {
      const model = await this._loadGltfScene({
        loadUrl: bundle.mainUrl,
        fileName: bundle.mainFileName,
        bundle,
      });

      const prevBundle = this.runtimeAssetBundles.get(assetId);
      if (prevBundle) revokeBundle(prevBundle);
      this.runtimeAssetBundles.set(assetId, bundle);

      const prevCached = this.assetTemplateCache.get(assetId);
      if (prevCached?.template) disposeObjectResources(prevCached.template);

      this.placeholderAssets.delete(assetId);
      this.assetTemplateCache.set(assetId, {
        promise: Promise.resolve(model),
        template: model,
        isErrorPlaceholder: false,
      });

      const stats = countGeometryStats(model);
      return {
        mainFileName: bundle.mainFileName,
        ...stats,
      };
    } catch (err) {
      revokeBundle(bundle);
      throw err;
    }
  }

  markAssetUsePlaceholder(assetId, enabled = true) {
    const cached = this.assetTemplateCache.get(assetId);
    if (cached?.template) {
      disposeObjectResources(cached.template);
    }
    this.assetTemplateCache.delete(assetId);

    if (enabled) {
      this.placeholderAssets.add(assetId);
    } else {
      this.placeholderAssets.delete(assetId);
    }
    this.syncFromWorldState();
  }

  releaseAssetBundle(assetId) {
    const bundle = this.runtimeAssetBundles.get(assetId);
    if (bundle) {
      revokeBundle(bundle);
      this.runtimeAssetBundles.delete(assetId);
    }
    this.placeholderAssets.delete(assetId);
    const cached = this.assetTemplateCache.get(assetId);
    if (cached?.template) {
      disposeObjectResources(cached.template);
    }
    this.assetTemplateCache.delete(assetId);
  }

  async resolveAssetsForLoad(assets) {
    const missing = [];
    for (const asset of assets) {
      if (this.runtimeAssetBundles.has(asset.assetId)) continue;

      try {
        const idbBundle = await getAssetBundleFromIDB(asset.assetId);
        if (idbBundle) {
          const bundle = idbBundle.mainFile
            ? this._buildBundleFromResolvedResources({
                mainFile: idbBundle.mainFile,
                mainPath: idbBundle.mainPath || idbBundle.mainFileName,
                dependencies: idbBundle.resolvedResources,
              })
            : createBundleFromFiles(idbBundle.files);
          this.runtimeAssetBundles.set(asset.assetId, bundle);
          continue;
        }
      } catch (err) {
        console.warn('[Viewport] Lỗi đọc IndexedDB asset:', err);
      }

      // Check if relative URL path exists on server
      try {
        const resp = await fetch(asset.path, { method: 'HEAD' });
        if (resp.ok) continue;
      } catch {
        // Fallback check failed
      }

      missing.push(asset);
    }
    return missing;
  }

  /**
   * Clones material on a specific instance when per-instance color override is needed,
   * while continuing to share geometry with the cached asset template.
   */
  setInstanceMaterialColor(objectId, hexColor) {
    const wrapper = this.object3DMap.get(objectId);
    const modelRoot = wrapper?.userData?.modelRoot;
    if (!modelRoot) return false;

    if (!Array.isArray(modelRoot.userData.ownedMaterials)) {
      const owned = [];
      modelRoot.traverse((node) => {
        if (!node.isMesh || !node.material) return;
        if (Array.isArray(node.material)) {
          node.material = node.material.map((m) => {
            const copy = m.clone();
            owned.push(copy);
            return copy;
          });
        } else {
          const copy = node.material.clone();
          owned.push(copy);
          node.material = copy;
        }
      });
      modelRoot.userData.ownedMaterials = owned;
    }

    for (const mat of modelRoot.userData.ownedMaterials) {
      if (mat.color) mat.color.set(hexColor);
    }
    return true;
  }

  _loadAssetTemplate(asset) {
    const existing = this.assetTemplateCache.get(asset.assetId);
    if (existing) {
      return existing.promise;
    }

    const entry = {
      promise: null,
      template: null,
      isErrorPlaceholder: false,
    };

    entry.promise = (async () => {
      if (this.placeholderAssets.has(asset.assetId)) {
        const placeholder = createErrorPlaceholderGroup('MODEL LOAD FAILED');
        entry.template = placeholder;
        entry.isErrorPlaceholder = true;
        return placeholder;
      }

      let bundle = this.runtimeAssetBundles.get(asset.assetId) || null;
      if (!bundle) {
        try {
          const idbBundle = await getAssetBundleFromIDB(asset.assetId);
          if (idbBundle) {
            bundle = idbBundle.mainFile
              ? this._buildBundleFromResolvedResources({
                  mainFile: idbBundle.mainFile,
                  mainPath: idbBundle.mainPath || idbBundle.mainFileName,
                  dependencies: idbBundle.resolvedResources,
                })
              : createBundleFromFiles(idbBundle.files);
            this.runtimeAssetBundles.set(asset.assetId, bundle);
          }
        } catch {
          // Ignore IDB miss
        }
      }

      const loadUrl = bundle ? bundle.mainUrl : asset.path;
      const fileName = bundle ? bundle.mainFileName : asset.path;

      try {
        const model = await this._loadGltfScene({ loadUrl, fileName, bundle });
        if (
          this._disposed ||
          this.assetTemplateCache.get(asset.assetId) !== entry
        ) {
          disposeObjectResources(model);
          return null;
        }
        entry.template = model;
        if (this.onAssetLoadStateChanged) {
          this.onAssetLoadStateChanged(asset.assetId, 'loaded');
        }
        return model;
      } catch (err) {
        if (
          this._disposed ||
          this.assetTemplateCache.get(asset.assetId) !== entry
        ) {
          return null;
        }
        // Remove failed cache entry so it doesn't silently stick
        this.assetTemplateCache.delete(asset.assetId);
        console.error(`[Viewport] ${err.message}`);
        if (this.onAssetLoadStateChanged) {
          this.onAssetLoadStateChanged(asset.assetId, 'error');
        }

        if (this.placeholderAssets.has(asset.assetId)) {
          const placeholder = createErrorPlaceholderGroup('MODEL LOAD FAILED');
          return placeholder;
        }
        if (this.onAssetLoadError) {
          this.onAssetLoadError({ asset, error: err });
        } else {
          this.onStatus(err.message, true);
        }
        return null;
      }
    })();

    this.assetTemplateCache.set(asset.assetId, entry);
    return entry.promise;
  }

  _attachModelToWrapper(wrapper, asset) {
    const placeholder = createLoadingPlaceholder();
    placeholder.userData.objectId = wrapper.userData.objectId;
    placeholder.userData.assetId = asset.assetId;
    wrapper.userData.modelRoot = placeholder;
    wrapper.userData.boundAssetId = asset.assetId;
    wrapper.add(placeholder);

    this._loadAssetTemplate(asset).then((template) => {
      if (this._disposed) return;
      const latest = this.worldState.getObject(wrapper.userData.objectId);
      if (!latest || latest.assetId !== asset.assetId) return;
      if (this.object3DMap.get(wrapper.userData.objectId) !== wrapper) return;

      if (wrapper.userData.modelRoot) {
        wrapper.remove(wrapper.userData.modelRoot);
        disposeInstanceOwnedResources(wrapper.userData.modelRoot);
        wrapper.userData.modelRoot = null;
      }

      if (!template) {
        return;
      }

      const cloned = cloneTemplate(template);
      cloned.userData.objectId = wrapper.userData.objectId;
      cloned.userData.assetId = asset.assetId;
      const isWire = this._shadingMode === 'wireframe';
      cloned.traverse((node) => {
        node.userData.objectId = wrapper.userData.objectId;
        node.userData.assetId = asset.assetId;
        if (isWire && node.isMesh && node.material) {
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          for (const mat of mats) {
            if (mat && 'wireframe' in mat) mat.wireframe = true;
          }
        }
      });
      wrapper.userData.modelRoot = cloned;
      wrapper.add(cloned);
      const currentObj = this.worldState.getObject(wrapper.userData.objectId);
      if (currentObj) {
        this._applyObjectMaterialOverride(wrapper, currentObj);
      }

      if (
        this._attachedObjectId === wrapper.userData.objectId &&
        this.selectionHelper
      ) {
        this.selectionHelper.update();
      }
    });
  }

  _applyObjectMaterialOverride(wrapper, obj) {
    const modelRoot = wrapper?.userData?.modelRoot;
    if (!modelRoot || modelRoot.userData?.isPlaceholder || modelRoot.userData?.isErrorPlaceholder) {
      return;
    }
    const matRef = obj?.materialRef || null;
    const matDef = matRef ? this.worldState.getMaterial(matRef) : null;
    const sig = matDef
      ? `${matDef.materialId}|${matDef.color}|${matDef.roughness}|${matDef.metalness}`
      : '__DEFAULT__';

    if (wrapper.userData._appliedMatSig === sig) return;
    wrapper.userData._appliedMatSig = sig;

    // Dispose any previously created per-instance override materials
    if (Array.isArray(wrapper.userData._overrideMaterials)) {
      for (const m of wrapper.userData._overrideMaterials) {
        if (m && typeof m.dispose === 'function') m.dispose();
      }
    }
    wrapper.userData._overrideMaterials = [];

    modelRoot.traverse((node) => {
      if (!node.isMesh || !node.material) return;
      if (node.userData._baseMaterial === undefined) {
        node.userData._baseMaterial = node.material;
      }

      if (!matDef) {
        node.material = node.userData._baseMaterial;
        return;
      }

      const cloneWithProps = (srcMat) => {
        const copy = typeof srcMat?.clone === 'function'
          ? srcMat.clone()
          : new THREE.MeshStandardMaterial();
        if (copy.color && typeof copy.color.set === 'function') {
          copy.color.set(matDef.color || '#ffffff');
        }
        if ('roughness' in copy) copy.roughness = Number(matDef.roughness ?? 0.6);
        if ('metalness' in copy) copy.metalness = Number(matDef.metalness ?? 0.1);
        copy.wireframe = this._shadingMode === 'wireframe';
        copy.needsUpdate = true;
        wrapper.userData._overrideMaterials.push(copy);
        return copy;
      };

      const baseMat = node.userData._baseMaterial;
      node.material = Array.isArray(baseMat)
        ? baseMat.map(cloneWithProps)
        : cloneWithProps(baseMat);
    });
  }

  setCollisionVisible(visible) {
    this._collisionVisible = Boolean(visible);
    this.collisionRoot.visible = this._collisionVisible;
    if (this._collisionVisible) {
      this.syncCollisions();
    }
    return this._collisionVisible;
  }

  getCollisionVisible() {
    return this._collisionVisible;
  }

  setTerrainBrushConfig(cfg = {}) {
    Object.assign(this._brushConfig, cfg);
    this._brushConfig.enabled = Boolean(this._brushConfig.enabled);
    if (!this._brushConfig.enabled) {
      this._brushCursor.visible = false;
      this._brushStroke = null;
      this.orbitControls.enabled = true;
    } else {
      this.orbitControls.enabled = false;
    }
    const r = Math.max(0.5, Number(this._brushConfig.radius) || 6);
    this._brushCursor.scale.set(r, r, 1);
  }

  _createBrushCursor() {
    const geo = new THREE.RingGeometry(0.92, 1, 48);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x3dd6ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = false;
    mesh.renderOrder = 10;
    return mesh;
  }

  _bindTerrainBrushEvents() {
    const dom = this.renderer.domElement;

    const getTerrainHit = (ev) => {
      const rect = dom.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((ev.clientX - rect.left) / rect.width) * 2 - 1,
        -((ev.clientY - rect.top) / rect.height) * 2 + 1
      );
      this.raycaster.setFromCamera(ndc, this.camera);
      const meshes = Array.from(this.terrainMeshMap.values());
      if (meshes.length === 0) return null;
      const hits = this.raycaster.intersectObjects(meshes, false);
      return hits[0] || null;
    };

    const applyBrushAtHit = (hit) => {
      if (!this._brushStroke || !hit) return;
      const ter = this.worldState.getTerrain(this._brushStroke.terrainId);
      const mesh = this.terrainMeshMap.get(this._brushStroke.terrainId);
      if (!ter || !mesh) return;

      const res = ter.resolution;
      const cx = ter.position?.[0] ?? 0;
      const baseY = ter.position?.[1] ?? 0;
      const cz = ter.position?.[2] ?? 0;
      const radius = Math.max(0.5, Number(this._brushConfig.radius) || 6);
      const strength = Number(this._brushConfig.strength) || 0.6;
      const mode = this._brushConfig.mode || 'raise';
      const flattenTarget = Number(this._brushConfig.flattenHeight) || 0;

      const localX = hit.point.x - cx;
      const localZ = hit.point.z - cz;
      const grid = this._brushStroke.currentGrid;
      const posAttr = mesh.geometry.attributes.position;

      let touchedAny = false;
      for (let iz = 0; iz < res; iz += 1) {
        const vz = -ter.depth * 0.5 + (iz / (res - 1)) * ter.depth;
        for (let ix = 0; ix < res; ix += 1) {
          const vx = -ter.width * 0.5 + (ix / (res - 1)) * ter.width;
          const dx = vx - localX;
          const dz = vz - localZ;
          const dist = Math.hypot(dx, dz);
          if (dist > radius) continue;

          const idx = iz * res + ix;
          const falloff = 1 - dist / radius;
          const prevH = grid[idx];
          let nextH = prevH;
          if (mode === 'raise') {
            nextH = round4(prevH + strength * falloff * 0.5);
          } else if (mode === 'lower') {
            nextH = round4(prevH - strength * falloff * 0.5);
          } else if (mode === 'flatten') {
            nextH = round4(prevH + (flattenTarget - prevH) * Math.min(1, falloff * 0.5));
          }
          if (nextH !== prevH) {
            if (!this._brushStroke.initialValues.has(idx)) {
              this._brushStroke.initialValues.set(idx, prevH);
            }
            grid[idx] = nextH;
            posAttr.setZ(idx, nextH);
            touchedAny = true;
          }
        }
      }

      if (touchedAny) {
        posAttr.needsUpdate = true;
        mesh.geometry.computeVertexNormals();
        this._brushCursor.position.set(hit.point.x, hit.point.y + 0.08, hit.point.z);
        this._brushCursor.position.y = baseY + (hit.point.y - baseY) + 0.08;
      }
    };

    this._onBrushPointerDown = (ev) => {
      if (!this._brushConfig.enabled || ev.button !== 0) return;
      const hit = getTerrainHit(ev);
      if (!hit) return;
      const terrainId = hit.object.userData?.terrainId;
      const ter = this.worldState.getTerrain(terrainId);
      if (!ter) return;

      const grid = decodeHeightmapRLE(ter.heights, ter.resolution * ter.resolution);
      this._brushStroke = {
        terrainId,
        currentGrid: grid,
        initialValues: new Map(),
      };
      this.orbitControls.enabled = false;
      applyBrushAtHit(hit);
    };

    this._onBrushPointerMove = (ev) => {
      if (!this._brushConfig.enabled) return;
      const hit = getTerrainHit(ev);
      if (hit) {
        this._brushCursor.visible = true;
        this._brushCursor.position.set(hit.point.x, hit.point.y + 0.08, hit.point.z);
      } else {
        this._brushCursor.visible = false;
      }
      if (this._brushStroke && hit) {
        applyBrushAtHit(hit);
      }
    };

    this._onBrushPointerUp = () => {
      if (!this._brushStroke) return;
      const stroke = this._brushStroke;
      this._brushStroke = null;
      const deltas = [];
      for (const [index, oldVal] of stroke.initialValues.entries()) {
        const newVal = stroke.currentGrid[index];
        if (newVal !== oldVal) {
          deltas.push({ index, oldVal, newVal });
        }
      }
      if (deltas.length > 0 && this.commandManager) {
        this.commandManager.execute(
          new TerrainBrushCommand({
            terrainId: stroke.terrainId,
            deltas,
            mode: this._brushConfig.mode || 'raise',
          })
        );
      }
    };

    dom.addEventListener('pointerdown', this._onBrushPointerDown, true);
    dom.addEventListener('pointermove', this._onBrushPointerMove);
    window.addEventListener('pointerup', this._onBrushPointerUp);
  }

  syncZones() {
    const zones = this.worldState.getZones();
    const activeZoneId = this.worldState.getActiveZoneId();
    const zoneMap = new Map(zones.map((z) => [z.zoneId, z]));

    for (const [zoneId, helper] of this.zoneHelperMap.entries()) {
      if (!zoneMap.has(zoneId)) {
        this.zoneRoot.remove(helper);
        helper.dispose();
        this.zoneHelperMap.delete(zoneId);
      }
    }

    for (const zone of zones) {
      const box = new THREE.Box3(
        new THREE.Vector3(...zone.bounds.min),
        new THREE.Vector3(...zone.bounds.max)
      );
      const color = zone.zoneId === activeZoneId ? 0x3dd6ff : 0x2a3d63;
      let helper = this.zoneHelperMap.get(zone.zoneId);
      if (!helper) {
        helper = new THREE.Box3Helper(box, color);
        helper.userData.zoneId = zone.zoneId;
        this.zoneHelperMap.set(zone.zoneId, helper);
        this.zoneRoot.add(helper);
      } else {
        helper.box.copy(box);
        if (helper.material?.color) {
          helper.material.color.setHex(color);
        }
      }
    }
  }

  getZoneHelper(zoneId) {
    return this.zoneHelperMap.get(zoneId) || null;
  }

  syncLights() {
    const lights = this.worldState.getLights ? this.worldState.getLights() : [];
    const activeIds = new Set(lights.map((l) => l.lightId));

    for (const [lightId, entry] of this.lightEntryMap.entries()) {
      if (!activeIds.has(lightId)) {
        this.lightRoot.remove(entry.group);
        if (entry.helper && typeof entry.helper.dispose === 'function') entry.helper.dispose();
        if (entry.light && typeof entry.light.dispose === 'function') entry.light.dispose();
        this.lightEntryMap.delete(lightId);
      }
    }

    for (const l of lights) {
      let entry = this.lightEntryMap.get(l.lightId);
      if (!entry || entry.kind !== l.kind) {
        if (entry) {
          this.lightRoot.remove(entry.group);
          if (entry.helper?.dispose) entry.helper.dispose();
          if (entry.light?.dispose) entry.light.dispose();
        }
        const grp = new THREE.Group();
        grp.userData.lightId = l.lightId;
        let light;
        let helper = null;
        const col = new THREE.Color(l.color || '#fff4d6');
        if (l.kind === 'directional') {
          light = new THREE.DirectionalLight(col, l.intensity);
          grp.add(light);
          helper = new THREE.DirectionalLightHelper(light, 1.2, 0xfacc15);
          grp.add(helper);
        } else if (l.kind === 'ambient') {
          light = new THREE.AmbientLight(col, l.intensity);
          grp.add(light);
          const geo = new THREE.OctahedronGeometry(0.45, 0);
          const mat = new THREE.MeshBasicMaterial({ color: col, wireframe: true });
          helper = new THREE.Mesh(geo, mat);
          grp.add(helper);
        } else {
          light = new THREE.PointLight(col, l.intensity, 45);
          grp.add(light);
          helper = new THREE.PointLightHelper(light, 0.55, 0xfacc15);
          grp.add(helper);
        }
        this.lightRoot.add(grp);
        entry = { kind: l.kind, group: grp, light, helper };
        this.lightEntryMap.set(l.lightId, entry);
      }

      entry.light.color.set(l.color || '#fff4d6');
      entry.light.intensity = Number(l.intensity ?? 1);
      if (l.kind === 'ambient') {
        entry.helper?.position.set(...(l.position || [0, 4, 0]));
        entry.helper?.material?.color?.set(l.color || '#fff4d6');
      } else {
        entry.light.position.set(...(l.position || [0, 6, 0]));
        if (entry.helper?.update) entry.helper.update();
      }
    }
  }

  syncSpawnPoints() {
    const spawns = this.worldState.getSpawnPoints ? this.worldState.getSpawnPoints() : [];
    const activeIds = new Set(spawns.map((s) => s.spawnId));

    for (const [spawnId, grp] of this.spawnMarkerMap.entries()) {
      if (!activeIds.has(spawnId)) {
        this.spawnRoot.remove(grp);
        disposeObjectResources(grp);
        this.spawnMarkerMap.delete(spawnId);
      }
    }

    for (const sp of spawns) {
      let grp = this.spawnMarkerMap.get(sp.spawnId);
      if (!grp) {
        grp = new THREE.Group();
        grp.userData.spawnId = sp.spawnId;
        const pad = new THREE.Mesh(
          new THREE.CylinderGeometry(0.55, 0.65, 0.14, 16),
          new THREE.MeshBasicMaterial({ color: 0x00ffaa, wireframe: true })
        );
        pad.position.y = 0.07;
        const body = new THREE.Mesh(
          new THREE.CylinderGeometry(0.24, 0.24, 1.3, 12),
          new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x064e3b })
        );
        body.position.y = 0.78;
        const arrow = new THREE.Mesh(
          new THREE.ConeGeometry(0.18, 0.45, 8),
          new THREE.MeshBasicMaterial({ color: 0x3dd6ff })
        );
        arrow.rotation.x = Math.PI / 2;
        arrow.position.set(0, 0.9, 0.48);
        grp.add(pad, body, arrow);
        this.spawnRoot.add(grp);
        this.spawnMarkerMap.set(sp.spawnId, grp);
      }
      grp.position.set(...(sp.position || [0, 0, 0]));
      const rot = sp.rotation || [0, 0, 0];
      grp.rotation.set(
        THREE.MathUtils.degToRad(rot[0] || 0),
        THREE.MathUtils.degToRad(rot[1] || 0),
        THREE.MathUtils.degToRad(rot[2] || 0),
        'XYZ'
      );
    }
  }

  syncCollisions() {
    if (!this._collisionVisible) return;
    const objects = this.worldState.getObjects();
    const boxObjs = objects.filter(
      (o) => o.visible && o.type === 'object' && o.collision?.type === 'box'
    );
    const activeIds = new Set(boxObjs.map((o) => o.objectId));

    for (const [objId, mesh] of this.collisionHelperMap.entries()) {
      if (!activeIds.has(objId)) {
        this.collisionRoot.remove(mesh);
        mesh.geometry?.dispose();
        mesh.material?.dispose();
        this.collisionHelperMap.delete(objId);
      }
    }

    for (const obj of boxObjs) {
      const grp = this.object3DMap.get(obj.objectId);
      if (!grp) continue;
      grp.updateMatrixWorld(true);
      const worldPos = new THREE.Vector3();
      grp.getWorldPosition(worldPos);
      const size = obj.collision.size || [1, 1, 1];
      const sx = Math.max(0.05, Number(size[0]) || 1);
      const sy = Math.max(0.05, Number(size[1]) || 1);
      const sz = Math.max(0.05, Number(size[2]) || 1);

      let wire = this.collisionHelperMap.get(obj.objectId);
      if (!wire) {
        const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
        const mat = new THREE.LineBasicMaterial({ color: 0xf59e0b });
        wire = new THREE.LineSegments(edges, mat);
        wire.userData.objectId = obj.objectId;
        this.collisionRoot.add(wire);
        this.collisionHelperMap.set(obj.objectId, wire);
      }
      wire.scale.set(sx, sy, sz);
      wire.position.set(worldPos.x, worldPos.y + sy * 0.5, worldPos.z);
    }
  }

  syncTriggers() {
    const triggers = this.worldState.getTriggers ? this.worldState.getTriggers() : [];
    const activeIds = new Set(triggers.map((t) => t.triggerId));

    for (const [triggerId, entry] of this.triggerHelperMap.entries()) {
      if (!activeIds.has(triggerId)) {
        this.triggerRoot.remove(entry.group);
        entry.boxHelper?.dispose();
        entry.fillMesh?.geometry?.dispose();
        entry.fillMesh?.material?.dispose();
        this.triggerHelperMap.delete(triggerId);
      }
    }

    for (const tr of triggers) {
      const box = new THREE.Box3(
        new THREE.Vector3(...tr.bounds.min),
        new THREE.Vector3(...tr.bounds.max)
      );
      const center = new THREE.Vector3();
      const size = new THREE.Vector3();
      box.getCenter(center);
      box.getSize(size);

      let entry = this.triggerHelperMap.get(tr.triggerId);
      if (!entry) {
        const grp = new THREE.Group();
        grp.userData.triggerId = tr.triggerId;
        const boxHelper = new THREE.Box3Helper(box, 0x00ffaa);
        const fillMesh = new THREE.Mesh(
          new THREE.BoxGeometry(1, 1, 1),
          new THREE.MeshBasicMaterial({
            color: 0x00ffaa,
            transparent: true,
            opacity: 0.14,
            depthWrite: false,
          })
        );
        grp.add(boxHelper, fillMesh);
        this.triggerRoot.add(grp);
        entry = { group: grp, boxHelper, fillMesh };
        this.triggerHelperMap.set(tr.triggerId, entry);
      } else {
        entry.boxHelper.box.copy(box);
      }
      entry.fillMesh.position.copy(center);
      entry.fillMesh.scale.set(
        Math.max(0.05, size.x),
        Math.max(0.05, size.y),
        Math.max(0.05, size.z)
      );
    }
  }

  syncTerrains() {
    const terrains = this.worldState.getTerrains ? this.worldState.getTerrains() : [];
    const activeIds = new Set(terrains.map((t) => t.terrainId));

    for (const [terId, mesh] of this.terrainMeshMap.entries()) {
      if (!activeIds.has(terId)) {
        this.terrainRoot.remove(mesh);
        mesh.geometry?.dispose();
        mesh.material?.dispose();
        this.terrainMeshMap.delete(terId);
      }
    }

    for (const ter of terrains) {
      const res = ter.resolution;
      const grid = decodeHeightmapRLE(ter.heights, res * res);
      let mesh = this.terrainMeshMap.get(ter.terrainId);
      const sig = `${ter.width}|${ter.depth}|${res}`;

      if (!mesh || mesh.userData.geomSig !== sig) {
        if (mesh) {
          this.terrainRoot.remove(mesh);
          mesh.geometry?.dispose();
          mesh.material?.dispose();
        }
        const geo = new THREE.PlaneGeometry(ter.width, ter.depth, res - 1, res - 1);
        const mat = new THREE.MeshStandardMaterial({
          color: 0x264438,
          roughness: 0.88,
          metalness: 0.05,
          side: THREE.DoubleSide,
          wireframe: this._shadingMode === 'wireframe',
        });
        mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.receiveShadow = true;
        mesh.userData.terrainId = ter.terrainId;
        mesh.userData.geomSig = sig;
        this.terrainRoot.add(mesh);
        this.terrainMeshMap.set(ter.terrainId, mesh);
      }

      const pos = mesh.geometry.attributes.position;
      const len = Math.min(pos.count, grid.length);
      for (let i = 0; i < len; i += 1) {
        pos.setZ(i, grid[i]);
      }
      pos.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.position.set(...(ter.position || [0, 0, 0]));
    }
  }

  syncFromWorldState() {
    this.syncZones();
    this.syncLights();
    this.syncSpawnPoints();
    this.syncTriggers();
    this.syncTerrains();
    const objects = this.worldState.getObjects();
    const assets = this.worldState.getAssets();
    const assetMap = new Map(assets.map((a) => [a.assetId, a]));
    const objectMap = new Map(objects.map((o) => [o.objectId, o]));

    // 1. Remove deleted objects from scene and map
    for (const [objectId, group] of this.object3DMap.entries()) {
      const obj = objectMap.get(objectId);
      const isContainer = obj && (obj.type === 'group' || obj.type === 'building');
      const expectedAssetId = obj && !isContainer ? obj.assetId : null;
      const currentBound = group.userData.boundAssetId ?? null;
      if (!obj || expectedAssetId !== currentBound || obj.type !== group.userData.entityType) {
        if (this._attachedObjectId === objectId) {
          this.transformControls.detach();
          this._attachedObjectId = null;
        }
        group.removeFromParent();
        if (Array.isArray(group.userData._overrideMaterials)) {
          for (const m of group.userData._overrideMaterials) {
            if (m && typeof m.dispose === 'function') m.dispose();
          }
        }
        if (group.userData.modelRoot) {
          disposeInstanceOwnedResources(group.userData.modelRoot);
        }
        this.object3DMap.delete(objectId);
      }
    }

    // 2. Ensure wrapper groups exist for every WorldState object, group, or building
    for (const obj of objects) {
      if (!this.object3DMap.has(obj.objectId)) {
        const isContainer = obj.type === 'group' || obj.type === 'building';
        const wrapper = new THREE.Group();
        wrapper.name = obj.name;
        wrapper.userData.objectId = obj.objectId;
        wrapper.userData.entityType = obj.type || 'object';
        wrapper.userData.assetId = isContainer ? null : obj.assetId;
        wrapper.userData.boundAssetId = wrapper.userData.assetId;
        this.object3DMap.set(obj.objectId, wrapper);

        if (!isContainer) {
          const asset = assetMap.get(obj.assetId);
          if (asset) {
            this._attachModelToWrapper(wrapper, asset);
          }
        }
      }
    }

    // 3. Apply hierarchy parents, transforms, and Phase 4 material overrides strictly from WorldState
    for (const obj of objects) {
      const group = this.object3DMap.get(obj.objectId);
      if (!group) continue;
      const isContainer = obj.type === 'group' || obj.type === 'building';

      group.name = obj.name;
      group.userData.objectId = obj.objectId;
      group.userData.entityType = obj.type || 'object';
      group.userData.assetId = isContainer ? null : obj.assetId;

      const desiredParent =
        obj.parentId && this.object3DMap.has(obj.parentId)
          ? this.object3DMap.get(obj.parentId)
          : this.worldRoot;

      if (group.parent !== desiredParent) {
        desiredParent.add(group);
      }

      group.position.set(...obj.transform.position);
      group.rotation.set(
        THREE.MathUtils.degToRad(obj.transform.rotation[0]),
        THREE.MathUtils.degToRad(obj.transform.rotation[1]),
        THREE.MathUtils.degToRad(obj.transform.rotation[2]),
        'XYZ'
      );
      group.scale.set(...obj.transform.scale);
      group.visible = Boolean(obj.visible);

      if (!isContainer) {
        this._applyObjectMaterialOverride(group, obj);
      }
    }

    // 4. Dispose unused asset templates whose instance count dropped to 0
    const usedAssetIds = new Set(
      objects
        .filter((o) => o.type !== 'group' && o.type !== 'building' && o.assetId)
        .map((o) => o.assetId)
    );
    for (const [assetId, cached] of this.assetTemplateCache.entries()) {
      if (!usedAssetIds.has(assetId)) {
        if (cached.template) {
          disposeObjectResources(cached.template);
        }
        this.assetTemplateCache.delete(assetId);
      }
    }

    this.syncCollisions();
    this.syncSelection();
  }

  syncSelection() {
    for (const helper of this.selectionHelpers) {
      this.scene.remove(helper);
      helper.dispose();
    }
    this.selectionHelpers = [];
    this.selectionHelper = null;

    const selection = this.worldState.getSelection();
    const selectedGroups = selection
      .map((id) => this.object3DMap.get(id))
      .filter(Boolean);

    if (selectedGroups.length === 0) {
      this.transformControls.detach();
      this._attachedObjectId = null;
      return;
    }

    for (const grp of selectedGroups) {
      grp.updateMatrixWorld(true);
      const helper = new THREE.BoxHelper(grp, 0x2f7bff);
      this.scene.add(helper);
      this.selectionHelpers.push(helper);
    }
    this.selectionHelper = this.selectionHelpers[0] || null;

    if (selectedGroups.length === 1) {
      this._attachedObjectId = selection[0];
      if (this._toolMode === 'select') {
        this.transformControls.detach();
      } else {
        this.transformControls.attach(selectedGroups[0]);
      }
      return;
    }

    // Multi-select pivot at centroid of world positions
    const centroid = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    for (const grp of selectedGroups) {
      grp.getWorldPosition(tmp);
      centroid.add(tmp);
    }
    centroid.divideScalar(selectedGroups.length);

    this.multiPivotGroup.position.copy(centroid);
    this.multiPivotGroup.rotation.set(0, 0, 0);
    this.multiPivotGroup.scale.set(1, 1, 1);
    this.multiPivotGroup.updateMatrixWorld(true);

    this._attachedObjectId = '__MULTI__';
    if (this._toolMode === 'select') {
      this.transformControls.detach();
    } else {
      this.transformControls.attach(this.multiPivotGroup);
    }
  }

  getObject3D(objectId) {
    return this.object3DMap.get(objectId) || null;
  }

  getObjectGeometryStats(objectId) {
    const group = this.object3DMap.get(objectId);
    const modelRoot = group?.userData?.modelRoot || null;
    const stats = countGeometryStats(modelRoot);
    return {
      ...stats,
      objectId,
      assetId: group?.userData?.assetId || null,
      modelRootAssetId: modelRoot?.userData?.assetId || null,
      isLoadingPlaceholder: Boolean(modelRoot?.userData?.isPlaceholder),
      isErrorPlaceholder: Boolean(modelRoot?.userData?.isErrorPlaceholder),
    };
  }

  async waitForObjectLoaded(objectId, timeoutMs = 6000) {
    const start = performance.now();
    while (performance.now() - start < timeoutMs) {
      const group = this.object3DMap.get(objectId);
      const modelRoot = group?.userData?.modelRoot;
      if (modelRoot && !modelRoot.userData?.isPlaceholder) {
        return this.getObjectGeometryStats(objectId);
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Hết thời gian chờ model cho "${objectId}" tải xong.`);
  }

  getSceneStats() {
    return {
      trackedObjectCount: this.object3DMap.size,
      cachedAssetTemplates: this.assetTemplateCache.size,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  dispose() {
    this._disposed = true;
    if (this._animFrameId !== null) cancelAnimationFrame(this._animFrameId);
    if (this._unsubWorld) this._unsubWorld();
    if (this._resizeObserver) this._resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this._onPointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this._onPointerUp);
    this.renderer.domElement.removeEventListener('pointerdown', this._onBrushPointerDown, true);
    this.renderer.domElement.removeEventListener('pointermove', this._onBrushPointerMove);
    window.removeEventListener('pointerup', this._onBrushPointerUp);

    for (const [, cached] of this.assetTemplateCache.entries()) {
      if (cached.template) disposeObjectResources(cached.template);
    }
    this.assetTemplateCache.clear();
    for (const [, bundle] of this.runtimeAssetBundles.entries()) {
      revokeBundle(bundle);
    }
    this.runtimeAssetBundles.clear();
    for (const [, url] of this.sharedResourceBlobUrls.entries()) {
      URL.revokeObjectURL(url);
    }
    this.sharedResourceBlobUrls.clear();
    this.transformControls.dispose();
    this.orbitControls.dispose();
    this.renderer.dispose();
  }
}
