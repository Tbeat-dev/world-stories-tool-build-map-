/**
 * Viewport Module (Phase 1–5)
 * Purely reads from WorldState and reflects it in a Three.js Scene.
 * Phase 5 additions:
 * - Software WebGL probe (`isSoftwareGl`) + conditional antialias / shadow / on-demand render
 * - `aiPreviewRoot` for translucent non-destructive AI Build Plan Ghost Previews
 * - `instancedRoot` (`THREE.InstancedMesh`) batching >= 50 visible unselected same-asset objects + instanceId picking
 * - Automatic bounding-box measurement callback when GLTF asset templates first load
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import {
  TerrainBrushCommand,
  TerrainTileBrushCommand,
  AddFoliageInstancesCommand,
  DeleteFoliageInstancesCommand,
  UpdateObjectCommand,
  UpdateObjectsBatchCommand,
  decodeHeightmapRLE,
} from './commands.js';
import {
  buildGeneratorObject3DCached,
  clearGeneratorCache,
  getGeneratorCacheKey,
} from './ai/generators/registry.js';
import { getHeightAt } from './ai/generators/heightQuery.js';
import { buildInstanceMatrices, generateFoliageBrushInstances } from './instanceGroups.js';
import { resolveRelativePath } from './folderImport.js';
import { isProceduralType } from './state.js';
import { getAssetBundleFromIDB, getContentBlobFromIDB } from './storage.js';
import { EnvironmentRenderer } from './render/environment.js';
import { computeMoonPosition, computeSunPosition } from './environment/celestial.js';
import { computeBrazierFrameState, shouldEnableBrazierFireParticles } from './mapPackage/brazierLighting.js';
import {
  buildThreePbrMaterial,
  computeMaterialDefinitionSignature,
  disposeCompiledPbrMaterial,
  ensureBoxProjectionUv,
  ensureUv1ForAo,
  resolveMaterialRecord,
  resolveObjectSlotSignature,
} from './render/pbrMaterial.js';
import {
  buildTerrainBlendMaterial,
  computeTerrainBlendLayersSignature,
  disposeTerrainBlendMaterial,
} from './render/terrainBlend.js';
import { TextureResourceManager } from './render/textureApply.js';
import { CellStreamingController, getAdaptiveCameraPlanes, getFloatingOrigin } from './streaming.js';
import {
  buildTerrainTileMeshData,
  chooseTerrainTileLod,
  getTerrainTileBounds,
  getTerrainTileKeys,
  getTerrainTileSignature,
} from './terrainTiles.js';

const INSTANCING_THRESHOLD = 50;

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function detectSoftwareGl() {
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false });
    if (!gl) return true;
    const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = String(
      (debugExt && gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL)) ||
        gl.getParameter(gl.RENDERER) ||
        ''
    );
    const loseExt = gl.getExtension('WEBGL_lose_context');
    if (loseExt) loseExt.loseContext();
    return /SwiftShader|llvmpipe|Software Rasterizer|ANGLE.*SwiftShader/i.test(rendererStr);
  } catch {
    return false;
  }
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
    if (node.geometry && !node.userData?._sharedGeometry) {
      geometries.add(node.geometry);
    }
    if (node.material) {
      const mats = Array.isArray(node.material)
        ? node.material
        : [node.material];
      for (const mat of mats) {
        if (!mat || mat.userData?._sharedMaterial) continue;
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
    this.isSoftwareGl = detectSoftwareGl();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b111c);

    this.worldOriginRoot = new THREE.Group();
    this.worldOriginRoot.name = 'WorldRenderOrigin';
    this.scene.add(this.worldOriginRoot);
    this.renderOrigin = [0, 0];

    this.zoneRoot = new THREE.Group();
    this.zoneRoot.name = 'ZoneRoot';
    this.worldOriginRoot.add(this.zoneRoot);

    this.regionRoot = new THREE.Group();
    this.regionRoot.name = 'WorldRegionsRoot';
    this.worldOriginRoot.add(this.regionRoot);
    this._regionDrawing = null;
    this._regionDrawLine = null;

    this.blueprintRoot = new THREE.Group();
    this.blueprintRoot.name = 'WorldBlueprintFeaturesRoot';
    this.worldOriginRoot.add(this.blueprintRoot);
    this._blueprintRenderRevision = -1;

    this.worldRoot = new THREE.Group();
    this.worldRoot.name = 'WorldRoot';
    this.worldOriginRoot.add(this.worldRoot);

    this.instancedRoot = new THREE.Group();
    this.instancedRoot.name = 'InstancedWorldRoot';
    this.worldOriginRoot.add(this.instancedRoot);

    this.aiPreviewRoot = new THREE.Group();
    this.aiPreviewRoot.name = 'AIPreviewRoot';
    this.worldOriginRoot.add(this.aiPreviewRoot);

    this.coverageOverlayRoot = new THREE.Group();
    this.coverageOverlayRoot.name = 'ZoneCoverageOverlayRoot';
    this.coverageOverlayRoot.visible = false;
    this.worldOriginRoot.add(this.coverageOverlayRoot);

    this.lightRoot = new THREE.Group();
    this.lightRoot.name = 'WorldLightsRoot';
    this.worldOriginRoot.add(this.lightRoot);

    this.spawnRoot = new THREE.Group();
    this.spawnRoot.name = 'SpawnPointsRoot';
    this.worldOriginRoot.add(this.spawnRoot);

    this.triggerRoot = new THREE.Group();
    this.triggerRoot.name = 'TriggersRoot';
    this.worldOriginRoot.add(this.triggerRoot);

    this.collisionRoot = new THREE.Group();
    this.collisionRoot.name = 'CollisionWireframesRoot';
    this.collisionRoot.visible = false;
    this.worldOriginRoot.add(this.collisionRoot);

    this.terrainRoot = new THREE.Group();
    this.terrainRoot.name = 'TerrainsRoot';
    this.worldOriginRoot.add(this.terrainRoot);

    this.multiPivotGroup = new THREE.Group();
    this.multiPivotGroup.name = 'MultiSelectPivot';
    this.worldOriginRoot.add(this.multiPivotGroup);

    this.dropGhostRoot = new THREE.Group();
    this.dropGhostRoot.name = 'DropGhostRoot';
    this.worldOriginRoot.add(this.dropGhostRoot);

    this._initCelestialArcGizmo();

    const width = Math.max(container.clientWidth || 800, 1);
    const height = Math.max(container.clientHeight || 600, 1);
    const aspect = width / height;

    this.perspectiveCamera = new THREE.PerspectiveCamera(55, aspect, 0.1, 1000);
    this.perspectiveCamera.position.set(8.5, 4.2, 11.5);
    this._orthoHalfHeight = 14;
    this.orthoCamera = new THREE.OrthographicCamera(
      -this._orthoHalfHeight * aspect,
      this._orthoHalfHeight * aspect,
      this._orthoHalfHeight,
      -this._orthoHalfHeight,
      0.1,
      1000
    );
    this.camera = this.perspectiveCamera;
    this._cameraPreset = 'perspective';
    this.scene.add(this.perspectiveCamera, this.orthoCamera);

    this.renderer = new THREE.WebGLRenderer({ antialias: !this.isSoftwareGl });
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.container.appendChild(this.renderer.domElement);

    this._setupLightsAndGrid();
    this.textureManager = new TextureResourceManager({
      renderer: this.renderer,
      getAsset: (id) => this.worldState.getAsset(id),
      onTextureUpdated: () => {
        this._needsRender = true;
      },
    });
    this.environmentRenderer = new EnvironmentRenderer(
      this.scene,
      this.renderer,
      this._dirLight,
      this._hemiLight,
      this.worldState,
      this.textureManager
    );
    this._setupControls();

    this.gltfLoader = new GLTFLoader();
    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = null;
    this._pointerDownAlt = false;
    this._rmbDown = false;
    this._rmbLastPos = null;
    this._heldKeys = new Set();
    this._lastLoopTime = performance.now();

    // Runtime state derived solely from WorldState
    this.object3DMap = new Map(); // objectId -> THREE.Group wrapper
    this.zoneHelperMap = new Map(); // zoneId -> THREE.Box3Helper
    this.lightEntryMap = new Map(); // lightId -> { group, light, helper, glowSprite, lightDef }
    this._brazierGlowTexture = null;
    this._brazierManualBoost = 0;
    this.spawnMarkerMap = new Map(); // spawnId -> THREE.Group
    this.triggerHelperMap = new Map(); // triggerId -> { group, boxHelper, fillMesh }
    this.collisionHelperMap = new Map(); // objectId -> THREE.LineSegments
    this.terrainMeshMap = new Map(); // terrainId -> THREE.Mesh
    this.terrainTileMeshMap = new Map(); // `${terrainSetId}|${tileKey}` -> THREE.Mesh
    this.instancedBatches = []; // [{ assetId, mesh, objectIds }]
    this._instancedBatchMaterials = [];
    this._instancedBatchOwnerKeys = new Set();
    this._instancedBatchGen = 0;
    this.foliageBatches = []; // [{ groupId, assetId, mesh, center }]
    this._foliageBuildQueue = [];
    this._foliageBuildAllReady = false;
    this._foliageBuildPending = new Map();
    this._foliageBuildWorker = null;
    this._foliageBuildWorkerFailed = false;
    this._foliageBuildGeneration = 0;
    this._foliageBuildStats = { frames: 0, totalMs: 0, peakFrameMs: 0, peakSetupMs: 0, peakFillMs: 0, peakFinalizeMs: 0, builtInstances: 0 };
    this._foliageLoadPending = new Set();
    this._foliageLoadFailures = new Set();
    this._foliageMaterials = new Map();
    this._foliageGeometryCache = new Map();
    this._lastFoliageCullPosition = null;
    this._activeAiPreview = null;
    this._dropGhostAssetId = null;
    this._aiGhostMaterial = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      roughness: 0.6,
      metalness: 0.1,
    });
    this._aiGhostMaterial.userData._sharedMaterial = true;
    this._aiFallbackBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    this._aiFallbackBoxGeo.translate(0, 0.5, 0);
    this._aiFallbackBoxGeo.userData = { _sharedGeometry: true };

    this._collisionVisible = false;
    this._showFlags = {
      grid: true,
      axes: true,
      collision: false,
      bounds: true,
      helpers: true,
      gameView: false,
    };
    this._gizmoSpace = 'world';
    this._snapConfig = {
      gridEnabled: false,
      gridStep: 10,
      rotEnabled: false,
      rotStepDeg: 10,
      scaleEnabled: false,
      scaleStep: 0.25,
    };
    this._cameraSpeed = 4;
    this.onCameraSpeedChanged = null;

    this._brushConfig = {
      enabled: false,
      mode: 'raise',
      radius: 6,
      strength: 0.6,
      flattenHeight: 0,
    };
    this._brushStroke = null;
    this._foliageBrushConfig = { enabled: false, mode: 'paint', radius: 12, density: 0.1, assetId: null, drawDistance: 1500 };
    this._foliageBrushStroke = null;
    this._foliageBrushSequence = 0;
    this._brushCursor = this._createBrushCursor();
    this.scene.add(this._brushCursor);
    this.worldOriginRoot.add(this._brushCursor);
    this.assetTemplateCache = new Map(); // assetId -> { promise, template, isErrorPlaceholder }
    this.runtimeAssetBundles = new Map(); // assetId -> bundle
    this.sharedResourceBlobUrls = new Map(); // resourceKey -> shared blob: URL
    this.placeholderAssets = new Set();
    this.onAssetLoadError = null;
    this.onAssetLoadStateChanged = null;
    this.onAssetGeometryLoaded = null;

    this.selectionHelpers = [];
    this.selectionHelper = null;
    this._selectedInstanceHelper = null;
    this._attachedObjectId = null;
    this._dragStartTransform = null;
    this._multiDragEntries = null;
    this._pivotStartInv = null;
    this._toolMode = 'translate';
    this._shadingMode = 'lit';
    this.onCameraTick = null;
    this._disposed = false;
    this._animFrameId = null;
    this._needsRender = true;
    this.cellStreaming = new CellStreamingController(this.worldState.getWorldSettings());
    this._lastStreamStats = { loadedCellCount: 0, desiredCellCount: 0, elapsedMs: 0, withinBudget: true };
    this._gridAnchor = [NaN, NaN];

    this._bindEvents();
    this._bindTerrainBrushEvents();
    this._bindFoliageBrushEvents();
    this.syncFromWorldState();
    this._startLoop();
  }

  requestRender() {
    this._needsRender = true;
  }

  toRenderPosition(worldPosition) {
    return [worldPosition[0] - this.renderOrigin[0], worldPosition[1], worldPosition[2] - this.renderOrigin[1]];
  }

  toWorldPosition(renderPosition) {
    return new THREE.Vector3(renderPosition.x + this.renderOrigin[0], renderPosition.y, renderPosition.z + this.renderOrigin[1]);
  }

  getCameraWorldPosition() {
    return this.toWorldPosition(this.camera.position);
  }

  setCameraWorldPosition(position) {
    const rendered = this.toRenderPosition(position);
    this.camera.position.set(...rendered);
    this._needsRender = true;
  }

  getOrbitTargetWorldPosition() {
    return this.toWorldPosition(this.orbitControls.target);
  }

  setOrbitTargetWorldPosition(position) {
    const rendered = this.toRenderPosition(position);
    this.orbitControls.target.set(...rendered);
    this._needsRender = true;
  }

  getLoadedCellKeys() {
    return this.cellStreaming.getLoadedCellKeys();
  }

  getStreamStats() {
    return { ...this._lastStreamStats };
  }

  _reconcileCellStreaming() {
    const settings = this.worldState.getWorldSettings();
    const keys = this.worldState.getWorldCellKeys();
    if (!this.worldState.isStreamingEnabled) {
      const before = this.cellStreaming.loaded.size;
      this.cellStreaming.loaded = new Set(keys);
      this._lastStreamStats = {
        loadedCellCount: keys.length,
        desiredCellCount: keys.length,
        elapsedMs: 0,
        withinBudget: true,
        singleCellMode: true,
      };
      return before !== keys.length;
    }
    this.cellStreaming.configure(settings);
    const estimatedGpuMB = (this.renderer.info.memory.geometries || 0) * 0.25 + (this.renderer.info.memory.textures || 0) * 1.5;
    const estimatedMBPerLoadedCell = this.cellStreaming.loaded.size > 0
      ? Math.max(0.25, estimatedGpuMB / this.cellStreaming.loaded.size)
      : 0.25;
    this.cellStreaming.setMemoryCellLimit(Math.max(1, Math.floor(settings.memoryBudgetMB / estimatedMBPerLoadedCell)));
    this.cellStreaming.setPinnedCells(this.worldState.getSelection()
      .map((objectId) => this.worldState.getObjectAnchorCellKey(objectId))
      .concat(this.worldState.getSelectedInstance()?.groupId
        ? [this.worldState.getInstanceGroupCellKey(this.worldState.getSelectedInstance().groupId)]
        : [])
      .filter(Boolean));
    const cameraWorld = this.getCameraWorldPosition();
    const result = this.cellStreaming.update(
      [cameraWorld.x, cameraWorld.z],
      keys
    );
    this._lastStreamStats = result;
    return result.loaded > 0 || result.unloaded > 0;
  }

  _updateFloatingOrigin() {
    if (!this.worldState.isOpenWorld) return false;
    const settings = this.worldState.getWorldSettings();
    const cameraWorld = this.getCameraWorldPosition();
    const previousOrigin = [...this.renderOrigin];
    const next = getFloatingOrigin(
      [cameraWorld.x, cameraWorld.z],
      this.renderOrigin,
      settings.floatingOriginThreshold
    );
    const changed = next[0] !== this.renderOrigin[0] || next[1] !== this.renderOrigin[1];
    if (changed) {
      const shiftX = previousOrigin[0] - next[0];
      const shiftZ = previousOrigin[1] - next[1];
      this.camera.position.x += shiftX;
      this.camera.position.z += shiftZ;
      this.orbitControls.target.x += shiftX;
      this.orbitControls.target.z += shiftZ;
      this.renderOrigin = next;
      this.worldOriginRoot.position.set(-next[0], 0, -next[1]);
      this.worldOriginRoot.updateMatrixWorld(true);
      this.camera.updateMatrixWorld(true);
      this._needsRender = true;
    }
    const worldCamera = this.getCameraWorldPosition();
    const gridX = Math.floor(worldCamera.x / 100) * 100;
    const gridZ = Math.floor(worldCamera.z / 100) * 100;
    if (gridX !== this._gridAnchor[0] || gridZ !== this._gridAnchor[1]) {
      this._gridAnchor = [gridX, gridZ];
      this.gridHelper.position.set(gridX, 0, gridZ);
      this.axesHelper.position.set(gridX, 0.01, gridZ);
    }
    const planes = getAdaptiveCameraPlanes(
      Math.abs(this.camera.position.y),
      this.camera.position.distanceTo(this.orbitControls.target)
    );
    if (this.camera.near !== planes.near || this.camera.far !== planes.far) {
      this.camera.near = planes.near;
      this.camera.far = planes.far;
      this.camera.updateProjectionMatrix();
      this._needsRender = true;
    }
    if (this.scene.fog && this.worldState.isOpenWorld) this.scene.fog.density = 0.00012;
    return changed;
  }

  _setupLightsAndGrid() {
    // Rich twilight-sapphire studio sky backdrop & smooth horizon depth fog
    this.scene.background = new THREE.Color(0x0b1936);
    this.scene.fog = new THREE.FogExp2(0x0b1936, 0.019);

    const ambient = new THREE.AmbientLight(0xdbeafe, 0.75);
    this.scene.add(ambient);
    this._ambientLight = ambient;

    const hemi = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.72);
    this.scene.add(hemi);
    this._hemiLight = hemi;

    const dirLight = new THREE.DirectionalLight(0xfff7ed, 1.45);
    dirLight.position.set(16, 28, 18);
    dirLight.castShadow = !this.isSoftwareGl;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    this.scene.add(dirLight);
    this._dirLight = dirLight;

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.45);
    rimLight.position.set(-18, 12, -16);
    this.scene.add(rimLight);
    this._rimLight = rimLight;

    this.gridHelper = new THREE.GridHelper(100, 50, 0x3b82f6, 0x16315e);
    this.gridHelper.position.y = 0;
    if (this.gridHelper.material) {
      const mats = Array.isArray(this.gridHelper.material)
        ? this.gridHelper.material
        : [this.gridHelper.material];
      for (const m of mats) {
        m.transparent = true;
        m.opacity = 0.55;
      }
    }
    this.worldOriginRoot.add(this.gridHelper);

    this.axesHelper = new THREE.AxesHelper(2.2);
    this.axesHelper.position.y = 0.01;
    this.worldOriginRoot.add(this.axesHelper);
  }

  _setupControls() {
    this.orbitControls = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbitControls.enableDamping = !this.isSoftwareGl;
    this.orbitControls.dampingFactor = 0.08;
    // UE5 Viewport mouse convention: Alt+LMB orbits, MMB pans, Wheel zooms, RMB flies (no Orbit on plain LMB)
    this.orbitControls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: null,
    };
    this.orbitControls.enableRotate = false;
    this.orbitControls.target.set(0, 1.2, 0);
    this.orbitControls.addEventListener('change', () => {
      this._needsRender = true;
    });

    this.transformControls = new TransformControls(
      this.camera,
      this.renderer.domElement
    );
    this.transformControls.setMode('translate');
    this.transformControls.setSpace('world');
    this.transformControls.setSize(0.85);

    const gizmoHelper =
      typeof this.transformControls.getHelper === 'function'
        ? this.transformControls.getHelper()
        : this.transformControls;
    this._gizmoHelper = gizmoHelper;
    this.scene.add(gizmoHelper);

    this.transformControls.addEventListener('change', () => {
      this._needsRender = true;
    });

    this.transformControls.addEventListener('dragging-changed', (event) => {
      const isDragging = Boolean(event.value);
      this.orbitControls.enabled = !isDragging;
      this._needsRender = true;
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
      this._needsRender = true;
    });
  }

  _bindEvents() {
    this._unsubWorld = this.worldState.subscribe((eventType, payload) => {
      if (eventType === 'world:changed' || eventType === 'assets:changed') {
        if (eventType === 'assets:changed' && payload?.reason === 'update-import-settings') {
          for (const assetId of payload.assetIds || []) {
            this.textureManager?.refreshAsset(assetId)?.catch?.(() => {});
          }
        }
        if (eventType === 'assets:changed' && (payload?.reason === 'relink-assets' || payload?.reason === 'undo-relink-assets')) {
          for (const assetId of payload.assetIds || []) {
            this.markAssetUsePlaceholder(assetId, this.worldState.getAsset(assetId)?.status === 'missing');
            this.assetTemplateCache.delete(assetId);
            this.textureManager?.refreshAsset(assetId)?.catch?.(() => {});
          }
          for (const grp of this.object3DMap.values()) {
            grp.userData._appliedMatSig = null;
            grp.userData._appliedGroundMatSig = null;
          }
          for (const mesh of this.terrainMeshMap.values()) {
            mesh.userData.terrainBlendSig = null;
          }
          for (const mesh of this.terrainTileMeshMap.values()) {
            mesh.userData.terrainBlendSig = null;
          }
        }
        for (const asset of this.worldState.getAssets()) {
          if (asset.status === 'missing') this.placeholderAssets.add(asset.assetId);
        }
        if (eventType === 'world:changed' && payload?.reason === 'apply-zone-tile-progress') {
          return;
        }
        this.syncFromWorldState();
      } else if (eventType === 'selection:changed') {
        this.cellStreaming.setPinnedCells(this.worldState.getSelection()
          .map((objectId) => this.worldState.getObjectAnchorCellKey(objectId))
          .concat(this.worldState.getSelectedInstance()?.groupId
            ? [this.worldState.getInstanceGroupCellKey(this.worldState.getSelectedInstance().groupId)]
            : [])
          .filter(Boolean));
        this._syncInstancedBatches();
        this.syncSelection();
        this._needsRender = true;
      } else if (eventType === 'instance-selection:changed') {
        const selected = this.worldState.getSelectedInstance();
        const cellKey = selected ? this.worldState.getInstanceGroupCellKey(selected.groupId) : null;
        this.cellStreaming.setPinnedCells(cellKey ? [cellKey] : []);
        this._syncSelectedInstanceHelper();
        this._needsRender = true;
      } else if (eventType === 'zone:active-changed') {
        this.syncZones();
        this._needsRender = true;
      } else if (eventType === 'layers:changed') {
        this.syncFromWorldState();
      } else if (eventType === 'assets:changed') {
        this._foliageLoadFailures.clear();
        this.syncFromWorldState();
      } else if (eventType === 'regions:changed') {
        this.syncRegions();
        this._needsRender = true;
      }
    });

    const dom = this.renderer.domElement;

    // Capture phase sets enableRotate strictly when Alt+LMB is pressed (plain LMB only picks)
    this._onPointerDownCapture = (e) => {
      if (e.button === 0) {
        this.orbitControls.enableRotate = Boolean(
          e.altKey && !this.transformControls.dragging && this.transformControls.axis === null
        );
      }
    };

    this._onPointerDown = (e) => {
      if (e.button === 0) {
        if (this._tryStartCelestialArcDrag(e.clientX, e.clientY)) {
          return;
        }
        this.pointerDownPos = { x: e.clientX, y: e.clientY };
        this._pointerDownAlt = Boolean(e.altKey);
        if (
          !e.altKey &&
          !this.transformControls.dragging &&
          this.transformControls.axis === null &&
          !this._brushConfig.enabled &&
          !this._foliageBrushConfig?.enabled &&
          !this._regionDrawing
        ) {
          this._marqueeStart = { clientX: e.clientX, clientY: e.clientY };
          this._marqueeActive = false;
        } else {
          this._marqueeStart = null;
          this._marqueeActive = false;
        }
      } else if (e.button === 2) {
        this._rmbDown = true;
        this._rmbLastPos = { x: e.clientX, y: e.clientY };
      }
    };

    this._onPointerMove = (e) => {
      if (this._celestialArcDragging) {
        this._dragCelestialArcToPointer(e.clientX, e.clientY);
        return;
      }
      if (this._marqueeStart && !this._rmbDown) {
        const dist = Math.hypot(e.clientX - this._marqueeStart.clientX, e.clientY - this._marqueeStart.clientY);
        if (dist > 5) {
          this._marqueeActive = true;
          this._updateMarqueeBox(this._marqueeStart.clientX, this._marqueeStart.clientY, e.clientX, e.clientY);
        }
        return;
      }
      if (!this._rmbDown || !this._rmbLastPos) return;
      const dx = e.clientX - this._rmbLastPos.x;
      const dy = e.clientY - this._rmbLastPos.y;
      this._rmbLastPos = { x: e.clientX, y: e.clientY };
      if (dx === 0 && dy === 0) return;

      const euler = new THREE.Euler(0, 0, 0, 'YXZ');
      euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
      euler.y -= dx * 0.0035;
      euler.x = THREE.MathUtils.clamp(euler.x - dy * 0.0035, -Math.PI * 0.48, Math.PI * 0.48);
      this.camera.quaternion.setFromEuler(euler);

      const dist = Math.max(this.camera.position.distanceTo(this.orbitControls.target), 4);
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      this.orbitControls.target.copy(this.camera.position).addScaledVector(forward, dist);
      this._needsRender = true;
    };

    this._onPointerUp = (e) => {
      if (this._celestialArcDragging && e.button === 0) {
        this._celestialArcDragging = false;
        this.orbitControls.enabled = true;
        this._needsRender = true;
        return;
      }
      if (e.button === 2 && this._rmbDown) {
        this._rmbDown = false;
        this._rmbLastPos = null;
        this.orbitControls.update();
        this._needsRender = true;
      }
      if (e.button === 0) {
        this.orbitControls.enableRotate = false;
        if (this._marqueeActive && this._marqueeStart) {
          const rect = this.renderer.domElement.getBoundingClientRect();
          const x1 = this._marqueeStart.clientX - rect.left;
          const y1 = this._marqueeStart.clientY - rect.top;
          const x2 = e.clientX - rect.left;
          const y2 = e.clientY - rect.top;
          this._clearMarqueeBox();
          this._marqueeStart = null;
          this._marqueeActive = false;
          this.pointerDownPos = null;
          this._pointerDownAlt = false;
          const hitIds = this.pickObjectsInScreenRect(x1, y1, x2, y2);
          if (e.shiftKey) {
            const cur = this.worldState.getSelection();
            const merged = [...cur];
            for (const id of hitIds) {
              if (!merged.includes(id)) merged.push(id);
            }
            this.worldState.setSelection(merged, { primaryId: hitIds[hitIds.length - 1] || undefined });
          } else if (e.ctrlKey || e.metaKey) {
            const curSet = new Set(this.worldState.getSelection());
            for (const id of hitIds) {
              if (curSet.has(id)) curSet.delete(id);
              else curSet.add(id);
            }
            const next = [...curSet];
            this.worldState.setSelection(next, { primaryId: next[next.length - 1] || null });
          } else {
            this.worldState.setSelection(hitIds, { primaryId: hitIds[hitIds.length - 1] || null });
          }
          return;
        }
        this._clearMarqueeBox();
        this._marqueeStart = null;
        this._marqueeActive = false;
        if (!this.pointerDownPos) return;
        const dx = e.clientX - this.pointerDownPos.x;
        const dy = e.clientY - this.pointerDownPos.y;
        const wasAlt = this._pointerDownAlt;
        this.pointerDownPos = null;
        this._pointerDownAlt = false;
        if (wasAlt || Math.hypot(dx, dy) > 5) return;
        if (this.transformControls.dragging || this.transformControls.axis !== null) {
          return;
        }
        if (this._brushConfig.enabled || this._foliageBrushConfig?.enabled) return;
        if (this._regionDrawing) {
          const point = this.getDropWorldPosition(e.clientX, e.clientY);
          const last = this._regionDrawing.points.at(-1);
          if (!last || Math.hypot(point[0] - last[0], point[2] - last[1]) > 0.1) {
            this._regionDrawing.points.push([point[0], point[2]]);
            this._updateRegionDrawLine();
          }
          if (e.detail >= 2) this.finishRegionDrawing();
          return;
        }
        this._pickObjectAt(e.clientX, e.clientY, e);
      }
    };

    this._onRegionDoubleClick = () => {
      if (this._regionDrawing) this.finishRegionDrawing();
    };

    this._onWheelCapture = (e) => {
      if (!this._rmbDown) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY < 0 ? 1 : -1;
      this.setCameraSpeed(this._cameraSpeed + delta);
    };

    this._onContextMenu = (e) => {
      e.preventDefault();
    };

    this._onKeyDownFly = (e) => {
      if (e.key === 'Escape' && this._regionDrawing) {
        this.cancelRegionDrawing();
        return;
      }
      const k = e.key?.toLowerCase();
      if (k === 'w' || k === 'a' || k === 's' || k === 'd' || k === 'q' || k === 'e') {
        this._heldKeys.add(k);
      }
    };

    this._onKeyUpFly = (e) => {
      const k = e.key?.toLowerCase();
      if (k) this._heldKeys.delete(k);
    };

    this._onWindowBlur = () => {
      this._heldKeys.clear();
      this._rmbDown = false;
      this._rmbLastPos = null;
      this._marqueeStart = null;
      this._marqueeActive = false;
      this._clearMarqueeBox();
      this.orbitControls.enableRotate = false;
    };

    dom.addEventListener('pointerdown', this._onPointerDownCapture, true);
    dom.addEventListener('pointerdown', this._onPointerDown);
    dom.addEventListener('dblclick', this._onRegionDoubleClick);
    dom.addEventListener('wheel', this._onWheelCapture, { capture: true, passive: false });
    dom.addEventListener('contextmenu', this._onContextMenu);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('keydown', this._onKeyDownFly);
    window.addEventListener('keyup', this._onKeyUpFly);
    window.addEventListener('blur', this._onWindowBlur);

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(this.container);
  }

  stepFlyCamera(dtSec = 0.016) {
    if (!this._rmbDown || this._heldKeys.size === 0) return false;
    const dt = Math.min(0.05, Math.max(0.004, dtSec));
    const speed = this._cameraSpeed * 4.5 * dt;
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();
    const move = new THREE.Vector3();

    if (this._heldKeys.has('w')) move.addScaledVector(forward, speed);
    if (this._heldKeys.has('s')) move.addScaledVector(forward, -speed);
    if (this._heldKeys.has('d')) move.addScaledVector(right, speed);
    if (this._heldKeys.has('a')) move.addScaledVector(right, -speed);
    if (this._heldKeys.has('e')) move.y += speed;
    if (this._heldKeys.has('q')) move.y -= speed;

    if (move.lengthSq() > 0) {
      this.camera.position.add(move);
      this.orbitControls.target.add(move);
      this._needsRender = true;
      return true;
    }
    return false;
  }

  resize() {
    if (this._disposed) return;
    const width = Math.max(this.container.clientWidth || 1, 1);
    const height = Math.max(this.container.clientHeight || 1, 1);
    const aspect = width / height;

    this.perspectiveCamera.aspect = aspect;
    this.perspectiveCamera.updateProjectionMatrix();

    const halfH = this._orthoHalfHeight;
    this.orthoCamera.left = -halfH * aspect;
    this.orthoCamera.right = halfH * aspect;
    this.orthoCamera.top = halfH;
    this.orthoCamera.bottom = -halfH;
    this.orthoCamera.updateProjectionMatrix();

    this.renderer.setSize(width, height);
    this._needsRender = true;
  }

  _startLoop() {
    const tick = () => {
      if (this._disposed) return;
      this._animFrameId = requestAnimationFrame(tick);
      const now = performance.now();
      const dt = (now - (this._lastLoopTime || now)) / 1000;
      this._lastLoopTime = now;

      const flyMoved = this.stepFlyCamera(dt);
      const controlsMoved = this._rmbDown ? false : this.orbitControls.update();
      this._updateFloatingOrigin();
      if (this._processFoliageBuildQueue()) this._needsRender = true;
      if (this._updateFoliageDrawDistanceCulling()) this._needsRender = true;
      for (const material of this._foliageMaterials.values()) {
        const uniform = material.userData?._foliageWindUniform;
        if (uniform) uniform.value = now / 1000;
      }
      const cellsChanged = this._reconcileCellStreaming();
      if (cellsChanged) this.syncFromWorldState();
      for (const helper of this.selectionHelpers) {
        if (helper.visible) helper.update();
      }
      if (this.onCameraTick) {
        this.onCameraTick(this.camera.quaternion);
      }
      const envAdvanced = this.environmentRenderer?.tick(dt, {
        viewport: this,
        isUnlit: this._shadingMode === 'unlit',
      });
      if (envAdvanced) this._needsRender = true;
      if ((flyMoved || controlsMoved) && !envAdvanced) {
        this.environmentRenderer?.updateCameraShadowAndIbl(this);
      }
      const hasBrazierClusters = this._hasBrazierLights();
      if (hasBrazierClusters && (!this.isSoftwareGl || this._needsRender || flyMoved || controlsMoved || envAdvanced)) {
        this._updateBrazierLights(now / 1000);
        if (!this.isSoftwareGl) this._needsRender = true;
      }
      if (
        !this.isSoftwareGl ||
        this._needsRender ||
        flyMoved ||
        controlsMoved ||
        this.transformControls.dragging
      ) {
        this._needsRender = false;
        this.environmentRenderer?.syncCamera(this.camera);
        if (this._celestialArcVisible) this._updateCelestialArcGizmo();
        this.renderer.render(this.scene, this.camera);
      }
    };
    tick();
  }

  setGizmoMode(mode) {
    if (mode === 'select') {
      this._toolMode = 'select';
      this.syncSelection();
      this._needsRender = true;
      this.onStatus('Công cụ: Select (Q)');
      return;
    }
    if (!['translate', 'rotate', 'scale'].includes(mode)) return;
    this._toolMode = mode;
    this.transformControls.setMode(mode);
    this.syncSelection();
    this._needsRender = true;
    this.onStatus(`Gizmo: ${mode}`);
  }

  getGizmoMode() {
    return this._toolMode === 'select' ? 'select' : this.transformControls.getMode();
  }

  setGizmoSpace(space) {
    this._gizmoSpace = space === 'local' ? 'local' : 'world';
    this.transformControls.setSpace(this._gizmoSpace);
    this._needsRender = true;
    return this._gizmoSpace;
  }

  getGizmoSpace() {
    return this._gizmoSpace;
  }

  setSnapConfig(cfg = {}) {
    Object.assign(this._snapConfig, cfg);
    const gridStep = Math.max(0.05, Number(this._snapConfig.gridStep) || 10);
    const rotDeg = Math.max(1, Number(this._snapConfig.rotStepDeg) || 10);
    const scaleStep = Math.max(0.01, Number(this._snapConfig.scaleStep) || 0.25);
    this._snapConfig.gridStep = gridStep;
    this._snapConfig.rotStepDeg = rotDeg;
    this._snapConfig.scaleStep = scaleStep;

    this.transformControls.setTranslationSnap(
      this._snapConfig.gridEnabled ? gridStep : null
    );
    this.transformControls.setRotationSnap(
      this._snapConfig.rotEnabled ? THREE.MathUtils.degToRad(rotDeg) : null
    );
    this.transformControls.setScaleSnap(
      this._snapConfig.scaleEnabled ? scaleStep : null
    );
    this._needsRender = true;
    return this.getSnapConfig();
  }

  getSnapConfig() {
    return { ...this._snapConfig };
  }

  setCameraSpeed(speed) {
    const clamped = Math.min(8, Math.max(1, Math.round(Number(speed) || 4)));
    this._cameraSpeed = clamped;
    if (this.onCameraSpeedChanged) {
      this.onCameraSpeedChanged(clamped);
    }
    return clamped;
  }

  getCameraSpeed() {
    return this._cameraSpeed;
  }

  setGridVisible(visible) {
    this._showFlags.grid = Boolean(visible);
    if (this.gridHelper) {
      this.gridHelper.visible = !this._showFlags.gameView && this._showFlags.grid;
      this._needsRender = true;
    }
  }

  setAxesVisible(visible) {
    this._showFlags.axes = Boolean(visible);
    if (this.axesHelper) {
      this.axesHelper.visible = !this._showFlags.gameView && this._showFlags.axes;
      this._needsRender = true;
    }
  }

  setBoundsVisible(visible) {
    this._showFlags.bounds = Boolean(visible);
    this.zoneRoot.visible = !this._showFlags.gameView && this._showFlags.bounds;
    this._needsRender = true;
  }

  setHelpersVisible(visible) {
    this._showFlags.helpers = Boolean(visible);
    const vis = !this._showFlags.gameView && this._showFlags.helpers;
    this.lightRoot.visible = vis;
    this.spawnRoot.visible = vis;
    this.triggerRoot.visible = vis;
    this._needsRender = true;
  }

  setGameView(enabled) {
    this._showFlags.gameView = Boolean(enabled);
    const gv = this._showFlags.gameView;
    if (this.gridHelper) this.gridHelper.visible = !gv && this._showFlags.grid;
    if (this.axesHelper) this.axesHelper.visible = !gv && this._showFlags.axes;
    this.zoneRoot.visible = !gv && this._showFlags.bounds;
    this.lightRoot.visible = !gv && this._showFlags.helpers;
    this.spawnRoot.visible = !gv && this._showFlags.helpers;
    this.triggerRoot.visible = !gv && this._showFlags.helpers;
    this.collisionRoot.visible = !gv && this._collisionVisible;
    for (const h of this.selectionHelpers) h.visible = !gv;
    if (this._gizmoHelper) this._gizmoHelper.visible = !gv;
    this._needsRender = true;
    return gv;
  }

  getShowState() {
    return {
      ...this._showFlags,
      collision: this._collisionVisible,
    };
  }

  setCameraPreset(preset) {
    const target = this.orbitControls.target.clone();
    const dist = Math.max(this.camera.position.distanceTo(target), 12);
    const width = Math.max(this.container.clientWidth || 1, 1);
    const height = Math.max(this.container.clientHeight || 1, 1);
    const aspect = width / height;

    this._cameraPreset = preset || 'perspective';

    if (this._cameraPreset === 'perspective') {
      this.camera = this.perspectiveCamera;
      this.perspectiveCamera.position.set(target.x + 10, target.y + 7, target.z + 12);
      this.perspectiveCamera.up.set(0, 1, 0);
      this.perspectiveCamera.aspect = aspect;
      this.perspectiveCamera.lookAt(target);
      this.perspectiveCamera.updateProjectionMatrix();
    } else {
      this._orthoHalfHeight = Math.max(4, dist * 0.55);
      const halfH = this._orthoHalfHeight;
      this.orthoCamera.left = -halfH * aspect;
      this.orthoCamera.right = halfH * aspect;
      this.orthoCamera.top = halfH;
      this.orthoCamera.bottom = -halfH;
      this.orthoCamera.zoom = 1;

      if (this._cameraPreset === 'top') {
        this.orthoCamera.position.set(target.x, target.y + dist, target.z);
        this.orthoCamera.up.set(0, 0, -1);
      } else if (this._cameraPreset === 'bottom') {
        this.orthoCamera.position.set(target.x, target.y - dist, target.z);
        this.orthoCamera.up.set(0, 0, 1);
      } else if (this._cameraPreset === 'front') {
        this.orthoCamera.position.set(target.x, target.y, target.z + dist);
        this.orthoCamera.up.set(0, 1, 0);
      } else if (this._cameraPreset === 'back') {
        this.orthoCamera.position.set(target.x, target.y, target.z - dist);
        this.orthoCamera.up.set(0, 1, 0);
      } else if (this._cameraPreset === 'right') {
        this.orthoCamera.position.set(target.x + dist, target.y, target.z);
        this.orthoCamera.up.set(0, 1, 0);
      } else {
        // left
        this.orthoCamera.position.set(target.x - dist, target.y, target.z);
        this.orthoCamera.up.set(0, 1, 0);
      }

      this.orthoCamera.lookAt(target);
      this.orthoCamera.updateProjectionMatrix();
      this.camera = this.orthoCamera;
    }

    this.orbitControls.object = this.camera;
    this.transformControls.camera = this.camera;
    this.orbitControls.update();
    this._needsRender = true;
  }

  focusSelection() {
    const selectedId = this.worldState.getSelectedObjectId();
    const selectedGroup = selectedId ? this.object3DMap.get(selectedId) : null;
    if (!selectedGroup) {
      this.orbitControls.target.set(0, 1, 0);
      this.camera.position.set(10, 8, 12);
      this.orbitControls.update();
      this._needsRender = true;
      return;
    }
    const box = new THREE.Box3().setFromObject(selectedGroup);
    if (box.isEmpty()) {
      const pos = selectedGroup.getWorldPosition(new THREE.Vector3());
      this.orbitControls.target.copy(pos);
      this.camera.position.copy(pos).add(new THREE.Vector3(5, 4, 6));
      this.orbitControls.update();
      this._needsRender = true;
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
    if (this.camera.isOrthographicCamera) {
      this._orthoHalfHeight = Math.max(2.5, maxDim * 1.4);
      this.resize();
    }
    this.orbitControls.update();
    this._needsRender = true;
  }

  focusWorldPosition(position, height = 0) {
    const rendered = this.toRenderPosition([Number(position?.[0]) || 0, Number(height) || 0, Number(position?.[2]) || 0]);
    const target = new THREE.Vector3(...rendered);
    const delta = target.clone().sub(this.orbitControls.target);
    this.camera.position.add(delta);
    this.orbitControls.target.copy(target);
    this.orbitControls.update();
    this._needsRender = true;
    return target.toArray();
  }

  focusCameraPose(position, target) {
    const nextTarget = new THREE.Vector3(...this.toRenderPosition(target || [0, 0, 0]));
    const nextPos = new THREE.Vector3(...this.toRenderPosition(position || [0, 12, 24]));
    if (this.camera !== this.perspectiveCamera) {
      this.camera = this.perspectiveCamera;
      this._cameraPreset = 'perspective';
      this.orbitControls.object = this.camera;
      this.transformControls.camera = this.camera;
    }
    this.orbitControls.target.copy(nextTarget);
    this.perspectiveCamera.position.copy(nextPos);
    this.perspectiveCamera.up.set(0, 1, 0);
    this.perspectiveCamera.lookAt(nextTarget);
    this.perspectiveCamera.updateProjectionMatrix();
    this.orbitControls.update();
    this._needsRender = true;
    return { position: nextPos.toArray(), target: nextTarget.toArray() };
  }

  _computeTerrainHash() {
    const objs = this.worldState.getObjects ? this.worldState.getObjects() : [];
    const terrains = objs
      .filter((o) => o && o.visible !== false && (o.type === 'terrain' || o.type === 'ground'))
      .map((o) => ({
        id: o.objectId,
        type: o.type,
        pos: o.transform?.position,
        gen: o.generator,
        edits: o.edits || [],
      }));
    const legacy = this.worldState.getTerrains ? this.worldState.getTerrains() : [];
    if (terrains.length === 0 && legacy.length === 0) return 'none';
    return getGeneratorCacheKey({ type: '_terrainHash', params: { terrains, legacyCount: legacy.length } });
  }

  _syncEnvironment() {
    const env = this.worldState.getEnvironment ? this.worldState.getEnvironment() : null;
    const isUnlit = this._shadingMode === 'unlit';
    this.environmentRenderer?.sync(env, isUnlit, this);
    if (this._ambientLight) {
      if (env?.time || env?.tod || env?.celestial || env?.sky?.style) {
        const vars = this.environmentRenderer?.getEnvVars?.();
        this._ambientLight.color.set(vars?.ambientColor || '#dbeafe');
        this._ambientLight.intensity = isUnlit ? 2.15 : Math.max(0.05, Number(vars?.ambient ?? 0.35) * 0.4);
      } else {
        this._ambientLight.color.set(env?.ambientColor || '#dbeafe');
        this._ambientLight.intensity = isUnlit ? 2.15 : Number(env?.ambient ?? 0.25);
      }
    }
    if (this._rimLight) this._rimLight.intensity = isUnlit ? 0 : 0.25;
    if (this._celestialArcVisible) this._updateCelestialArcGizmo();
  }

  _initCelestialArcGizmo() {
    this._celestialArcVisible = false;
    this._celestialArcDragging = false;
    this.celestialArcRoot = new THREE.Group();
    this.celestialArcRoot.name = 'CelestialArcGizmoRoot';
    this.celestialArcRoot.visible = false;

    const sunPts = new Float32Array(49 * 3);
    const sunArcGeo = new THREE.BufferGeometry();
    sunArcGeo.setAttribute('position', new THREE.BufferAttribute(sunPts, 3));
    this._sunArcLine = new THREE.Line(
      sunArcGeo,
      new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.78, depthTest: false })
    );
    this._sunArcLine.renderOrder = 50;

    const moonPts = new Float32Array(49 * 3);
    const moonArcGeo = new THREE.BufferGeometry();
    moonArcGeo.setAttribute('position', new THREE.BufferAttribute(moonPts, 3));
    this._moonArcLine = new THREE.Line(
      moonArcGeo,
      new THREE.LineBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.55, depthTest: false })
    );
    this._moonArcLine.renderOrder = 50;

    const handleGeo = new THREE.SphereGeometry(1, 16, 12);
    this._sunArcHandle = new THREE.Mesh(
      handleGeo,
      new THREE.MeshBasicMaterial({ color: 0xfde047, depthTest: false })
    );
    this._sunArcHandle.renderOrder = 51;
    this._moonArcHandle = new THREE.Mesh(
      handleGeo,
      new THREE.MeshBasicMaterial({ color: 0xbfdbfe, depthTest: false })
    );
    this._moonArcHandle.renderOrder = 51;

    this.celestialArcRoot.add(this._sunArcLine, this._moonArcLine, this._sunArcHandle, this._moonArcHandle);
    this.scene.add(this.celestialArcRoot);
  }

  setCelestialArcVisible(visible) {
    this._celestialArcVisible = Boolean(visible);
    if (this.celestialArcRoot) {
      this.celestialArcRoot.visible = this._celestialArcVisible;
      if (this._celestialArcVisible) this._updateCelestialArcGizmo();
    }
    this._needsRender = true;
    return this._celestialArcVisible;
  }

  isCelestialArcVisible() {
    return Boolean(this._celestialArcVisible);
  }

  _updateCelestialArcGizmo() {
    if (!this.celestialArcRoot || !this._celestialArcVisible) return;
    const env = this.worldState.getEnvironment?.() || {};
    const timeCfg = env.time || {};
    const radius = THREE.MathUtils.clamp(
      this.camera.position.distanceTo(this.orbitControls.target) * 0.75,
      14,
      140
    );
    this.celestialArcRoot.position.copy(this.orbitControls.target);
    const handleScale = Math.max(0.55, radius * 0.045);
    this._sunArcHandle.scale.setScalar(handleScale);
    this._moonArcHandle.scale.setScalar(handleScale * 0.8);

    const sunPosAttr = this._sunArcLine.geometry.getAttribute('position');
    const moonPosAttr = this._moonArcLine.geometry.getAttribute('position');
    for (let i = 0; i <= 48; i += 1) {
      const h = (i / 48) * 24;
      const sun = computeSunPosition({
        mode: timeCfg.mode || 'astronomical',
        timeOfDay: h,
        dayOfYear: timeCfg.dayOfYear ?? 172,
        latitude: timeCfg.latitude ?? 21,
        northOffset: timeCfg.northOffset ?? 0,
        artistic: timeCfg.artistic || {},
      });
      const moon = computeMoonPosition({
        mode: timeCfg.mode || 'astronomical',
        timeOfDay: h,
        dayOfYear: timeCfg.dayOfYear ?? 172,
        latitude: timeCfg.latitude ?? 21,
        northOffset: timeCfg.northOffset ?? 0,
        artistic: timeCfg.artistic || {},
        celestialMoon: env.celestial?.moon || {},
      });
      sunPosAttr.setXYZ(i, sun.dir[0] * radius, sun.dir[1] * radius, sun.dir[2] * radius);
      moonPosAttr.setXYZ(i, moon.dir[0] * radius, moon.dir[1] * radius, moon.dir[2] * radius);
    }
    sunPosAttr.needsUpdate = true;
    moonPosAttr.needsUpdate = true;

    const vars = this.environmentRenderer?.getEnvVars?.();
    if (vars?.sunDir) {
      this._sunArcHandle.position.set(vars.sunDir[0] * radius, vars.sunDir[1] * radius, vars.sunDir[2] * radius);
    }
    if (vars?.moonDir) {
      this._moonArcHandle.position.set(vars.moonDir[0] * radius, vars.moonDir[1] * radius, vars.moonDir[2] * radius);
    }
  }

  _tryStartCelestialArcDrag(clientX, clientY) {
    if (!this._celestialArcVisible || !this._sunArcHandle || !this.environmentRenderer?._hasPhase7b) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObject(this._sunArcHandle, false);
    if (hits.length > 0) {
      this._celestialArcDragging = true;
      this.orbitControls.enabled = false;
      this._marqueeStart = null;
      this._marqueeActive = false;
      return true;
    }
    return false;
  }

  _dragCelestialArcToPointer(clientX, clientY) {
    if (!this._celestialArcDragging || !this.environmentRenderer) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const ray = this.raycaster.ray;
    const env = this.worldState.getEnvironment?.() || {};
    const timeCfg = env.time || {};
    const radius = THREE.MathUtils.clamp(
      this.camera.position.distanceTo(this.orbitControls.target) * 0.75,
      14,
      140
    );
    const origin = this.celestialArcRoot.position;
    let bestHour = 12;
    let bestDistSq = Infinity;
    const samplePt = new THREE.Vector3();
    for (let i = 0; i < 96; i += 1) {
      const h = (i / 96) * 24;
      const sun = computeSunPosition({
        mode: timeCfg.mode || 'astronomical',
        timeOfDay: h,
        dayOfYear: timeCfg.dayOfYear ?? 172,
        latitude: timeCfg.latitude ?? 21,
        northOffset: timeCfg.northOffset ?? 0,
        artistic: timeCfg.artistic || {},
      });
      samplePt.set(
        origin.x + sun.dir[0] * radius,
        origin.y + sun.dir[1] * radius,
        origin.z + sun.dir[2] * radius
      );
      const d2 = ray.distanceSqToPoint(samplePt);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestHour = h;
      }
    }
    this.environmentRenderer.setPreviewTime(bestHour, {
      viewport: this,
      isUnlit: this._shadingMode === 'unlit',
    });
    this._needsRender = true;
  }

  setShadingMode(mode) {
    this._shadingMode = ['lit', 'unlit', 'wireframe'].includes(mode) ? mode : 'lit';
    const isWire = this._shadingMode === 'wireframe';

    this._syncEnvironment();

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
    for (const batch of this.instancedBatches) {
      const mats = Array.isArray(batch.mesh.material)
        ? batch.mesh.material
        : [batch.mesh.material];
      for (const m of mats) {
        if (m && 'wireframe' in m) m.wireframe = isWire;
      }
    }
    for (const target of this.terrainMeshMap.values()) {
      if (target.isGroup) {
        if (target.userData._activeMaterial && 'wireframe' in target.userData._activeMaterial) {
          target.userData._activeMaterial.wireframe = isWire;
        }
        for (const ch of target.children) {
          if (ch.material && 'wireframe' in ch.material) ch.material.wireframe = isWire;
        }
      } else if (target.material && 'wireframe' in target.material) {
        target.material.wireframe = isWire;
      }
    }
    for (const mesh of this.terrainTileMeshMap.values()) {
      if (mesh.material && 'wireframe' in mesh.material) mesh.material.wireframe = isWire;
    }
    this._needsRender = true;
  }

  getDropWorldPosition(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1,
      -((clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1
    );
    this.camera.updateMatrixWorld(true);
    this.raycaster.setFromCamera(ndc, this.camera);

    const terrainMeshes = Array.from(this.terrainMeshMap.values());
    for (const grp of this.object3DMap.values()) {
      if (
        grp.visible &&
        grp.userData?.isProcedural &&
        (grp.userData.entityType === 'terrain' || grp.userData.entityType === 'ground') &&
        grp.userData.modelRoot
      ) {
        grp.userData.modelRoot.traverse((node) => {
          if (node.isMesh) terrainMeshes.push(node);
        });
      }
    }
    let pt = null;
    if (terrainMeshes.length > 0) {
      const hits = this.raycaster.intersectObjects(terrainMeshes, true);
      if (hits.length > 0) {
        pt = this.toWorldPosition(hits[0].point);
      }
    }
    if (!pt) {
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const out = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(plane, out)) {
        pt = this.toWorldPosition(out);
      } else {
        pt = this.orbitControls.target.clone();
        pt.y = 0;
      }
    }

    if (this._snapConfig.gridEnabled && this._snapConfig.gridStep > 0) {
      const step = this._snapConfig.gridStep;
      pt.x = Math.round(pt.x / step) * step;
      pt.z = Math.round(pt.z / step) * step;
    }

    return [round4(pt.x), round4(pt.y), round4(pt.z)];
  }

  beginRegionDrawing(onComplete) {
    this.cancelRegionDrawing();
    this._regionDrawing = { points: [], onComplete };
    this.transformControls.detach();
    this._regionDrawLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xf59e0b, depthTest: false })
    );
    this._regionDrawLine.renderOrder = 20;
    this.regionRoot.add(this._regionDrawLine);
    this._needsRender = true;
    return true;
  }

  _updateRegionDrawLine() {
    if (!this._regionDrawLine || !this._regionDrawing) return;
    this._regionDrawLine.geometry.dispose();
    this._regionDrawLine.geometry = new THREE.BufferGeometry().setFromPoints(
      this._regionDrawing.points.map(([x, z]) => new THREE.Vector3(x, 0.15, z))
    );
    this._needsRender = true;
  }

  finishRegionDrawing() {
    if (!this._regionDrawing || this._regionDrawing.points.length < 3) return false;
    const drawing = this._regionDrawing;
    const points = drawing.points.map((point) => [...point]);
    this.cancelRegionDrawing();
    drawing.onComplete?.(points);
    return true;
  }

  cancelRegionDrawing() {
    if (this._regionDrawLine) {
      this.regionRoot.remove(this._regionDrawLine);
      this._regionDrawLine.geometry.dispose();
      this._regionDrawLine.material.dispose();
      this._regionDrawLine = null;
    }
    this._regionDrawing = null;
    this._needsRender = true;
  }

  syncRegions() {
    for (const child of [...this.regionRoot.children]) {
      if (child === this._regionDrawLine) continue;
      this.regionRoot.remove(child);
      child.geometry?.dispose();
      child.material?.dispose();
    }
    for (const region of this.worldState.getRegions()) {
      const shape = region.shape;
      let points = [];
      if (shape.type === 'polygon') {
        points = shape.points;
      } else if (shape.type === 'circle') {
        points = Array.from({ length: 64 }, (_, index) => {
          const angle = (index / 64) * Math.PI * 2;
          return [shape.center[0] + Math.cos(angle) * shape.radius, shape.center[1] + Math.sin(angle) * shape.radius];
        });
      } else {
        const min = shape.min || shape.bounds?.min;
        const max = shape.max || shape.bounds?.max;
        points = [[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]];
      }
      if (points.length < 3) continue;
      const geometry = new THREE.BufferGeometry().setFromPoints(
        [...points, points[0]].map(([x, z]) => new THREE.Vector3(x, 0.12, z))
      );
      const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      }));
      line.userData.regionId = region.regionId;
      line.renderOrder = 19;
      this.regionRoot.add(line);
    }
  }

  getViewCenterGroundPos() {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return [
        round4(this.orbitControls.target.x),
        0,
        round4(this.orbitControls.target.z),
      ];
    }
    return this.getDropWorldPosition(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  previewAssetDropAtClientPos(assetId, clientX, clientY) {
    const pos = this.getDropWorldPosition(clientX, clientY);
    if (this._dropGhostAssetId !== assetId || this.dropGhostRoot.children.length === 0) {
      this.clearDropGhost();
      this._dropGhostAssetId = assetId;
      const cached = this.assetTemplateCache.get(assetId);
      let ghostNode = null;
      if (cached && cached.template && !cached.isErrorPlaceholder) {
        ghostNode = cloneTemplate(cached.template);
        ghostNode.traverse((node) => {
          if (node.isMesh) {
            node.material = this._aiGhostMaterial;
            node.castShadow = false;
            node.receiveShadow = false;
            node.userData._sharedGeometry = true;
          }
        });
      } else {
        const asset = this.worldState.getAsset(assetId);
        const sz = asset?.size || [1.6, 2.2, 1.6];
        const mesh = new THREE.Mesh(this._aiFallbackBoxGeo, this._aiGhostMaterial);
        mesh.scale.set(sz[0], sz[1], sz[2]);
        mesh.userData._sharedGeometry = true;
        ghostNode = new THREE.Group();
        ghostNode.add(mesh);
      }
      this.dropGhostRoot.add(ghostNode);
    }
    const ghost = this.dropGhostRoot.children[0];
    if (ghost) {
      ghost.position.set(pos[0], pos[1], pos[2]);
    }
    this._needsRender = true;
    return pos;
  }

  clearDropGhost() {
    this._dropGhostAssetId = null;
    while (this.dropGhostRoot.children.length > 0) {
      const ch = this.dropGhostRoot.children[0];
      this.dropGhostRoot.remove(ch);
      disposeObjectResources(ch);
    }
    this._needsRender = true;
  }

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
    this._needsRender = true;
  }

  // ---- Phase 5: AI Builder Ghost Preview ----

  clearCoverageOverlay() {
    this._coverageOverlayEnabled = false;
    if (!this.coverageOverlayRoot) return;
    while (this.coverageOverlayRoot.children.length > 0) {
      const child = this.coverageOverlayRoot.children[0];
      this.coverageOverlayRoot.remove(child);
      disposeObjectResources(child);
    }
    this.coverageOverlayRoot.visible = false;
    this._needsRender = true;
  }

  setCoverageOverlay(enabled, { zoneBounds = null, report = null } = {}) {
    this.clearCoverageOverlay();
    if (!enabled || !report || !Array.isArray(report.sectors)) {
      return false;
    }
    this._coverageOverlayEnabled = true;
    const baseY = Number(zoneBounds?.min?.[1] ?? 0) + 0.35;
    for (const rowCells of report.sectors) {
      for (const cell of rowCells) {
        const w = Math.max(0.5, Number(cell.size?.[0]) || 10);
        const d = Math.max(0.5, Number(cell.size?.[1]) || 10);
        const cx = Number(cell.center?.[0]) || 0;
        const cz = Number(cell.center?.[1]) || 0;
        const colorHex = !cell.groundCovered
          ? 0xef4444
          : cell.isSparse
          ? 0xf59e0b
          : 0x22c55e;
        const geo = new THREE.PlaneGeometry(Math.max(0.2, w * 0.96), Math.max(0.2, d * 0.96));
        geo.rotateX(-Math.PI / 2);
        const mat = new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: !cell.groundCovered ? 0.38 : cell.isSparse ? 0.34 : 0.22,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(cx, baseY, cz);
        mesh.userData.isCoverageOverlay = true;
        mesh.raycast = () => {};
        this.coverageOverlayRoot.add(mesh);
      }
    }
    this.coverageOverlayRoot.visible = true;
    this._needsRender = true;
    return true;
  }

  clearAiPreview() {
    this._activeAiPreview = null;
    while (this.aiPreviewRoot.children.length > 0) {
      const child = this.aiPreviewRoot.children[0];
      this.aiPreviewRoot.remove(child);
      if (child.type === 'Box3Helper' || child instanceof THREE.Box3Helper) {
        child.dispose();
      } else {
        disposeObjectResources(child);
      }
    }
    this._needsRender = true;
  }

  showAiPreview(expandedPlan) {
    this.clearAiPreview();
    if (!expandedPlan || !expandedPlan.ok) return;
    this._activeAiPreview = expandedPlan;

    // Zone bounds wireframe in emerald/cyan
    const bounds = expandedPlan.target?.bounds;
    if (bounds && bounds.min && bounds.max) {
      const zoneBox = new THREE.Box3(
        new THREE.Vector3(...bounds.min),
        new THREE.Vector3(...bounds.max)
      );
      const zoneHelper = new THREE.Box3Helper(zoneBox, 0x00ffaa);
      zoneHelper.userData.isAiPreview = true;
      zoneHelper.userData.isAiZoneBox = true;
      this.aiPreviewRoot.add(zoneHelper);
    }

    // Procedural ghost meshes (ground, terrain, water, path, primitive)
    const previewQuerySource = {
      objects: [
        ...(this.worldState?.getObjects ? this.worldState.getObjects() : []),
        ...(expandedPlan.proceduralObjects || []),
      ],
      terrains: this.worldState?.getTerrains ? this.worldState.getTerrains() : [],
    };
    const previewTerrainHash = getGeneratorCacheKey({
      type: '_previewTerrain',
      params: { count: (expandedPlan.proceduralObjects || []).length, seed: expandedPlan.seed },
    });

    for (const proc of expandedPlan.proceduralObjects || []) {
      if (!proc || !proc.generator) continue;
      try {
        const procGroup = buildGeneratorObject3DCached(proc.generator, proc.edits || [], {
          terrainHash: previewTerrainHash,
          getHeightAt: (x, z) => getHeightAt(x, z, previewQuerySource, null),
        });
        procGroup.traverse((node) => {
          if (!node.isMesh) return;
          node.castShadow = false;
          node.receiveShadow = false;
          if (node.material) {
            const mats = Array.isArray(node.material) ? node.material : [node.material];
            for (const m of mats) {
              m.transparent = true;
              m.opacity = proc.type === 'water' ? 0.45 : proc.type === 'primitive' ? 0.55 : 0.62;
              if (m.color && proc.type !== 'water') {
                m.emissive?.setHex(0x0ea5e9);
                m.emissiveIntensity = 0.16;
              }
              m.needsUpdate = true;
            }
          }
        });
        if (Array.isArray(proc.position)) {
          procGroup.position.set(...proc.position);
        }
        if (Array.isArray(proc.rotation)) {
          procGroup.rotation.set(
            THREE.MathUtils.degToRad(proc.rotation[0] || 0),
            THREE.MathUtils.degToRad(proc.rotation[1] || 0),
            THREE.MathUtils.degToRad(proc.rotation[2] || 0),
            'XYZ'
          );
        }
        if (Array.isArray(proc.scale)) {
          procGroup.scale.set(...proc.scale);
        }
        procGroup.userData.isAiPreview = true;
        procGroup.userData.isProceduralPreview = true;
        procGroup.userData.generatorType = proc.type;
        this.aiPreviewRoot.add(procGroup);
      } catch {
        // Ignore single malformed preview generator
      }
    }

    // Translucent ghost meshes (uses cached GLTF geometry if loaded, else box silhouette)
    const uniqueAssetsToLoad = new Set();
    for (const item of expandedPlan.objects || []) {
      if (item.type === 'building' || item.type === 'group' || !item.assetId) {
        continue;
      }
      const cached = this.assetTemplateCache.get(item.assetId);
      let ghostNode = null;
      if (cached && cached.template && !cached.isErrorPlaceholder) {
        ghostNode = cloneTemplate(cached.template);
        ghostNode.traverse((node) => {
          if (node.isMesh) {
            node.material = this._aiGhostMaterial;
            node.castShadow = false;
            node.receiveShadow = false;
            node.userData._sharedGeometry = true;
          }
        });
      } else {
        const asset = this.worldState.getAsset(item.assetId);
        if (asset && !cached) {
          uniqueAssetsToLoad.add(asset);
        }
        const sz = item.assetSize || asset?.size || [1.6, 2.4, 1.6];
        const mesh = new THREE.Mesh(this._aiFallbackBoxGeo, this._aiGhostMaterial);
        mesh.scale.set(sz[0], sz[1], sz[2]);
        mesh.userData._sharedGeometry = true;
        ghostNode = new THREE.Group();
        ghostNode.add(mesh);
      }

      ghostNode.position.set(...item.position);
      ghostNode.rotation.set(
        THREE.MathUtils.degToRad(item.rotation[0] || 0),
        THREE.MathUtils.degToRad(item.rotation[1] || 0),
        THREE.MathUtils.degToRad(item.rotation[2] || 0),
        'XYZ'
      );
      ghostNode.scale.multiply(new THREE.Vector3(...item.scale));
      ghostNode.userData.isAiPreview = true;
      ghostNode.userData.assetId = item.assetId;
      this.aiPreviewRoot.add(ghostNode);
    }

    // Trigger background load for preview assets not yet cached so preview upgrades cleanly
    for (const asset of uniqueAssetsToLoad) {
      this._loadAssetTemplate(asset).then((tpl) => {
        if (tpl && this._activeAiPreview === expandedPlan && !this._disposed) {
          this.showAiPreview(expandedPlan);
        }
      });
    }

    // Ghost Spawn markers
    for (const sp of expandedPlan.spawnPoints || []) {
      const marker = new THREE.Mesh(
        new THREE.CylinderGeometry(0.4, 0.5, 1.4, 10),
        this._aiGhostMaterial
      );
      marker.position.set(sp.position[0], sp.position[1] + 0.7, sp.position[2]);
      marker.userData.isAiPreview = true;
      this.aiPreviewRoot.add(marker);
    }

    // Ghost Trigger boxes
    for (const tr of expandedPlan.triggers || []) {
      const box = new THREE.Box3(
        new THREE.Vector3(...tr.bounds.min),
        new THREE.Vector3(...tr.bounds.max)
      );
      const helper = new THREE.Box3Helper(box, 0x38bdf8);
      helper.userData.isAiPreview = true;
      this.aiPreviewRoot.add(helper);
    }

    this._needsRender = true;
  }

  getAiPreviewStats() {
    let previewObjectCount = 0;
    let previewProceduralCount = 0;
    let hasZoneBox = false;
    for (const ch of this.aiPreviewRoot.children) {
      if (ch.userData?.isAiZoneBox || ch.type === 'Box3Helper' || ch instanceof THREE.Box3Helper) {
        hasZoneBox = true;
      } else if (ch.userData?.isProceduralPreview) {
        previewObjectCount += 1;
        previewProceduralCount += 1;
      } else if (ch.userData?.assetId) {
        previewObjectCount += 1;
      }
    }
    return {
      active: Boolean(this._activeAiPreview),
      previewObjectCount,
      previewProceduralCount,
      hasZoneBox,
      totalChildren: this.aiPreviewRoot.children.length,
    };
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
    const targets = [...this.worldRoot.children, ...this.instancedRoot.children];
    const intersects = this.raycaster.intersectObjects(targets, true);

    let hitObjectId = null;
    let hitInstance = null;
    for (const hit of intersects) {
      const foliage = this.resolveInstanceFromHit(hit);
      if (foliage) {
        hitInstance = foliage;
        break;
      }
      if (
        hit.object?.isInstancedMesh &&
        typeof hit.instanceId === 'number' &&
        Array.isArray(hit.object.userData?.instanceObjectIds)
      ) {
        const mappedId = hit.object.userData.instanceObjectIds[hit.instanceId];
        if (mappedId) {
          hitObjectId = mappedId;
          break;
        }
      }
      let cur = hit.object;
      while (cur && cur !== this.worldRoot && cur !== this.instancedRoot) {
        if (cur.userData && cur.userData.objectId) {
          hitObjectId = cur.userData.objectId;
          break;
        }
        cur = cur.parent;
      }
      if (hitObjectId) break;
    }

    if (hitInstance) {
      this.worldState.setSelectedInstance(hitInstance);
      return hitInstance;
    }

    return this._applyPickedObjectSelection(hitObjectId, event);
  }

  /**
   * Resolves a raycast hit (supports InstancedMesh instanceId -> objectId mapping).
   * Used both by pointer picking and automated InstancedMesh picking tests.
   */
  resolveObjectIdFromHit(hit) {
    if (!hit || !hit.object) return null;
    if (
      hit.object.isInstancedMesh &&
      typeof hit.instanceId === 'number' &&
      Array.isArray(hit.object.userData?.instanceObjectIds)
    ) {
      return hit.object.userData.instanceObjectIds[hit.instanceId] || null;
    }
    let cur = hit.object;
    while (cur && cur !== this.worldRoot && cur !== this.instancedRoot) {
      if (cur.userData?.objectId) return cur.userData.objectId;
      cur = cur.parent;
    }
    return null;
  }

  _updateMarqueeBox(cX1, cY1, cX2, cY2) {
    if (!this.container) return;
    const rect = this.container.getBoundingClientRect();
    const x1 = Math.max(0, Math.min(cX1, cX2) - rect.left);
    const y1 = Math.max(0, Math.min(cY1, cY2) - rect.top);
    const x2 = Math.min(rect.width, Math.max(cX1, cX2) - rect.left);
    const y2 = Math.min(rect.height, Math.max(cY1, cY2) - rect.top);
    if (!this._marqueeBoxEl) {
      const box = this.container.ownerDocument.createElement('div');
      box.className = 'vp-marquee-box';
      this.container.appendChild(box);
      this._marqueeBoxEl = box;
    }
    this._marqueeBoxEl.style.left = `${x1}px`;
    this._marqueeBoxEl.style.top = `${y1}px`;
    this._marqueeBoxEl.style.width = `${Math.max(1, x2 - x1)}px`;
    this._marqueeBoxEl.style.height = `${Math.max(1, y2 - y1)}px`;
  }

  _clearMarqueeBox() {
    if (this._marqueeBoxEl) {
      this._marqueeBoxEl.remove();
      this._marqueeBoxEl = null;
    }
  }

  pickObjectsInScreenRect(x1, y1, x2, y2) {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const width = rect.width || this.container?.clientWidth || 1;
    const height = rect.height || this.container?.clientHeight || 1;
    this.camera.updateMatrixWorld(true);

    const hits = [];
    const seen = new Set();
    const proj = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const tmpMat = new THREE.Matrix4();

    const isWorldPosInside = (worldVec) => {
      proj.copy(worldVec).project(this.camera);
      if (proj.z < -1 || proj.z > 1) return false;
      const sx = ((proj.x + 1) * 0.5) * width;
      const sy = ((1 - proj.y) * 0.5) * height;
      return sx >= minX && sx <= maxX && sy >= minY && sy <= maxY;
    };

    for (const [objectId, group] of this.object3DMap.entries()) {
      const obj = this.worldState.getObject(objectId);
      if (!obj || !obj.visible || !this.worldState.isLayerVisible(obj.layerId)) continue;
      if (group.userData?.instanced) continue;
      group.updateMatrixWorld(true);
      group.getWorldPosition(pos);
      if (isWorldPosInside(pos)) {
        seen.add(objectId);
        hits.push(objectId);
      }
    }

    for (const batch of this.instancedBatches || []) {
      const imesh = batch.mesh;
      const ids = batch.objectIds || [];
      if (!imesh || !ids.length) continue;
      imesh.updateMatrixWorld(true);
      for (let i = 0; i < ids.length; i += 1) {
        const objectId = ids[i];
        if (!objectId || seen.has(objectId)) continue;
        imesh.getMatrixAt(i, tmpMat);
        pos.setFromMatrixPosition(tmpMat).applyMatrix4(imesh.matrixWorld);
        if (isWorldPosInside(pos)) {
          seen.add(objectId);
          hits.push(objectId);
        }
      }
    }

    return hits;
  }

  _applyPickedObjectSelection(hitObjectId, event = null) {
    const additive = Boolean(event && (event.ctrlKey || event.metaKey || event.shiftKey));
    if (additive) {
      if (!hitObjectId) return null;
      const current = this.worldState.getSelection();
      if (current.includes(hitObjectId)) {
        this.worldState.setSelection(current.filter((id) => id !== hitObjectId), { primaryId: null });
      } else {
        this.worldState.setSelection([...current, hitObjectId], { primaryId: hitObjectId });
      }
      return hitObjectId;
    }

    this.worldState.setSelection(hitObjectId ? [hitObjectId] : [], { primaryId: hitObjectId || null });
    return hitObjectId;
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
              child.castShadow = !this.isSoftwareGl;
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

      const box = new THREE.Box3().setFromObject(model);
      const boxVec = new THREE.Vector3();
      box.getSize(boxVec);
      const boxSize = [
        round4(Math.max(0.05, boxVec.x || 1)),
        round4(Math.max(0.05, boxVec.y || 1)),
        round4(Math.max(0.05, boxVec.z || 1)),
      ];

      const stats = countGeometryStats(model);
      return {
        mainFileName: bundle.mainFileName,
        boxSize,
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
      if (asset.type === 'material' || String(asset.path || '').startsWith('asset://material/')) {
        continue;
      }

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

      const rawPath = String(asset.path || '');
      const contentHash =
        asset.hash ||
        (rawPath.startsWith('asset://sha256/') ? rawPath.slice('asset://sha256/'.length).trim() : null);
      if (contentHash) {
        try {
          const blobRec = await getContentBlobFromIDB(contentHash);
          if (blobRec?.blob) continue;
        } catch (err) {
          console.warn('[Viewport] Lỗi đọc contentBlob từ IndexedDB:', err);
        }
      }

      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawPath) && !/^https?:\/\//i.test(rawPath)) {
        missing.push(asset);
        continue;
      }

      if (rawPath) {
        try {
          const resp = await fetch(rawPath, { method: 'HEAD' });
          if (resp.ok) continue;
        } catch {
          // Fallback check failed
        }
      }

      missing.push(asset);
    }
    return missing;
  }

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
    this._needsRender = true;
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
      if (this.placeholderAssets.has(asset.assetId) || asset.status === 'missing') {
        this.placeholderAssets.add(asset.assetId);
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
        // Discover deterministic material slots matching traversal encounter order
        const seenMaterials = new Map(); // THREE.Material -> { slotIndex, name }
        const slotDescriptors = [];
        model.traverse((node) => {
          if (!node.isMesh || !node.material) return;
          const registerMat = (mat, fallbackIdx) => {
            if (!seenMaterials.has(mat)) {
              const slotIndex = slotDescriptors.length;
              const name = (mat?.name && String(mat.name).trim()) || `Slot_${slotIndex}`;
              const desc = { slotIndex, name };
              seenMaterials.set(mat, desc);
              slotDescriptors.push(desc);
              return slotIndex;
            }
            return seenMaterials.get(mat).slotIndex;
          };
          if (Array.isArray(node.material)) {
            node.userData._slotIndices = node.material.map((m, idx) => registerMat(m, idx));
          } else {
            node.userData._slotIndex = registerMat(node.material, 0);
          }
        });
        entry.slotDescriptors = slotDescriptors;
        if (this.onAssetGeometryLoaded) {
          const box = new THREE.Box3().setFromObject(model);
          const vec = new THREE.Vector3();
          box.getSize(vec);
          this.onAssetGeometryLoaded(asset.assetId, [
            round4(Math.max(0.05, vec.x || 1)),
            round4(Math.max(0.05, vec.y || 1)),
            round4(Math.max(0.05, vec.z || 1)),
          ]);
        }
        if (this.onAssetLoadStateChanged) {
          this.onAssetLoadStateChanged(asset.assetId, 'loaded');
        }
        this._syncInstancedBatches();
        this._needsRender = true;
        return model;
      } catch (err) {
        if (
          this._disposed ||
          this.assetTemplateCache.get(asset.assetId) !== entry
        ) {
          return null;
        }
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

      const currentObj = this.worldState.getObject(wrapper.userData.objectId);
      const glbNodeNames = Array.isArray(currentObj?.metadata?.glbNodeNames) ? currentObj.metadata.glbNodeNames : null;
      const cloned = cloneTemplate(template);
      let modelRoot = cloned;

      if (glbNodeNames && glbNodeNames.length > 0) {
        const wanted = new Set(glbNodeNames.map((n) => String(n)));
        const pivot = Array.isArray(currentObj?.metadata?.glbWorldPivot)
          ? currentObj.metadata.glbWorldPivot
          : [0, 0, 0];
        const invPivot = new THREE.Matrix4().makeTranslation(-Number(pivot[0]) || 0, -Number(pivot[1]) || 0, -Number(pivot[2]) || 0);
        cloned.updateMatrixWorld(true);

        const matchedMeshes = [];
        cloned.traverse((node) => {
          if (!node.isMesh) return;
          let cur = node;
          let hit = false;
          while (cur && cur !== cloned) {
            if (cur.name && wanted.has(cur.name)) {
              hit = true;
              break;
            }
            cur = cur.parent;
          }
          if (hit) matchedMeshes.push(node);
        });

        if (matchedMeshes.length > 0) {
          const extracted = new THREE.Group();
          extracted.name = currentObj.name || 'SanctumPart';
          const ownedMaterials = [];
          const isBrazier = currentObj?.metadata?.structureKind === 'brazier';
          const relMat = new THREE.Matrix4();

          for (const mesh of matchedMeshes) {
            relMat.multiplyMatrices(invPivot, mesh.matrixWorld);
            extracted.add(mesh);
            relMat.decompose(mesh.position, mesh.quaternion, mesh.scale);
            if (isBrazier && mesh.material && !Array.isArray(mesh.material)) {
              const matName = String(mesh.material.name || mesh.name || '').toLowerCase();
              const hasEmissive = mesh.material.emissive && mesh.material.emissive.getHex() > 0;
              if (hasEmissive || /ember|flame|fire|coal|glow/.test(matName)) {
                const copy = mesh.material.clone();
                if (copy.emissive && copy.emissive.getHex() === 0) copy.emissive.setHex(0xff7b24);
                mesh.material = copy;
                ownedMaterials.push(copy);
              }
            }
          }
          if (ownedMaterials.length > 0) extracted.userData.ownedMaterials = ownedMaterials;
          modelRoot = extracted;
        }
      }

      modelRoot.userData.objectId = wrapper.userData.objectId;
      modelRoot.userData.assetId = asset.assetId;
      const isWire = this._shadingMode === 'wireframe';
      modelRoot.traverse((node) => {
        node.userData.objectId = wrapper.userData.objectId;
        node.userData.assetId = asset.assetId;
        if (isWire && node.isMesh && node.material) {
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          for (const mat of mats) {
            if (mat && 'wireframe' in mat) mat.wireframe = true;
          }
        }
      });
      wrapper.userData.modelRoot = modelRoot;
      wrapper.add(modelRoot);
      if (currentObj) {
        this._applyObjectMaterialOverride(wrapper, currentObj);
        if (currentObj?.metadata?.structureKind === 'brazier') {
          this._updateBrazierLights((performance.now() || 0) / 1000);
        }
      }

      if (
        this._attachedObjectId === wrapper.userData.objectId &&
        this.selectionHelper
      ) {
        this.selectionHelper.update();
      }
      this._scheduleInstancedBatchSync();
      this._needsRender = true;
    });
  }

  getModelMaterialSlotDescriptors(assetId) {
    if (!assetId) return [];
    const asset = this.worldState.getAsset(assetId);
    const cached = this.assetTemplateCache.get(assetId);
    if (Array.isArray(asset?.materialSlots) && asset.materialSlots.length > 0) {
      return asset.materialSlots.map((s, idx) => ({
        slotIndex: Number.isInteger(s.slotIndex) ? s.slotIndex : idx,
        name: s.name || `Slot_${idx}`,
        materialId: s.materialId || s.materialAssetId || null,
      }));
    }
    if (Array.isArray(cached?.slotDescriptors)) {
      return cached.slotDescriptors.map((s) => ({ ...s, materialId: null }));
    }
    return [];
  }

  _disposeWrapperMaterialOverrides(wrapper) {
    if (!wrapper?.userData) return;
    if (Array.isArray(wrapper.userData._overrideMaterials)) {
      for (const m of wrapper.userData._overrideMaterials) {
        disposeCompiledPbrMaterial(m);
      }
    }
    wrapper.userData._overrideMaterials = [];
    if (wrapper.userData._pbrOwnerKey) {
      this.textureManager?.releaseOwner(wrapper.userData._pbrOwnerKey);
      wrapper.userData._pbrOwnerKey = null;
    }
  }

  _applyObjectMaterialOverride(wrapper, obj) {
    const modelRoot = wrapper?.userData?.modelRoot;
    if (!modelRoot || modelRoot.userData?.isPlaceholder || modelRoot.userData?.isErrorPlaceholder) {
      return;
    }
    const asset = obj?.assetId ? this.worldState.getAsset(obj.assetId) : null;
    const sig = resolveObjectSlotSignature(obj, asset, this.worldState);

    if (wrapper.userData._appliedMatSig === sig) return;
    wrapper.userData._appliedMatSig = sig;
    const buildGen = (wrapper.userData._matBuildGen || 0) + 1;
    wrapper.userData._matBuildGen = buildGen;

    this._disposeWrapperMaterialOverrides(wrapper);

    if (sig === '__DEFAULT__') {
      modelRoot.traverse((node) => {
        if (!node.isMesh) return;
        if (node.userData._baseMaterial !== undefined) {
          node.material = node.userData._baseMaterial;
        }
      });
      this._needsRender = true;
      return;
    }

    const wholeMatRef = obj?.materialRef || null;
    const wholeDef = wholeMatRef ? resolveMaterialRecord(this.worldState, wholeMatRef) : null;
    const instSlots = obj?.materialSlots && typeof obj.materialSlots === 'object' ? obj.materialSlots : null;
    const assetSlots = Array.isArray(asset?.materialSlots) ? asset.materialSlots : null;

    const resolveSlotDef = (slotIndex) => {
      if (wholeDef) return wholeDef;
      const overrideId =
        instSlots?.[slotIndex] ??
        instSlots?.[String(slotIndex)] ??
        assetSlots?.find((s) => Number(s.slotIndex) === Number(slotIndex))?.materialId ??
        assetSlots?.find((s) => Number(s.slotIndex) === Number(slotIndex))?.materialAssetId ??
        null;
      return overrideId ? resolveMaterialRecord(this.worldState, overrideId) : null;
    };

    const ownerKey = `pbr-obj:${obj.objectId}:${buildGen}`;
    wrapper.userData._pbrOwnerKey = ownerKey;

    const pendingBuilds = [];
    const compiledPromisesByKey = new Map();
    const getOrBuildForSlot = (def, baseMat) => {
      const key = `${computeMaterialDefinitionSignature(def)}|${baseMat?.uuid || 'std'}`;
      if (!compiledPromisesByKey.has(key)) {
        const p = buildThreePbrMaterial({
          matDef: def,
          worldState: this.worldState,
          textureManager: this.textureManager,
          ownerKey,
          baseMaterial: baseMat,
          wireframe: this._shadingMode === 'wireframe',
          tintVertexColors: false,
        }).then((compiled) => {
          wrapper.userData._overrideMaterials.push(compiled);
          return compiled;
        });
        compiledPromisesByKey.set(key, p);
      }
      return compiledPromisesByKey.get(key);
    };

    modelRoot.traverse((node) => {
      if (!node.isMesh || !node.material) return;
      if (node.userData._baseMaterial === undefined) {
        node.userData._baseMaterial = node.material;
      }
      const baseMat = node.userData._baseMaterial;
      if (Array.isArray(baseMat)) {
        const slotIdxs = Array.isArray(node.userData._slotIndices)
          ? node.userData._slotIndices
          : baseMat.map((_, idx) => idx);
        const defs = slotIdxs.map((idx) => resolveSlotDef(idx));
        if (defs.every((d) => !d)) {
          node.material = baseMat;
          return;
        }
        pendingBuilds.push(
          Promise.all(
            baseMat.map((subMat, i) => (defs[i] ? getOrBuildForSlot(defs[i], subMat) : Promise.resolve(subMat)))
          ).then((mats) => ({ node, mats, isArray: true, needsUv1: defs.some((d) => Boolean(d?.maps?.ao)) }))
        );
      } else {
        const slotIdx = Number.isInteger(node.userData._slotIndex) ? node.userData._slotIndex : 0;
        const def = resolveSlotDef(slotIdx);
        if (!def) {
          node.material = baseMat;
          return;
        }
        pendingBuilds.push(
          getOrBuildForSlot(def, baseMat).then((mat) => ({
            node,
            mats: mat,
            isArray: false,
            needsUv1: Boolean(def.maps?.ao),
          }))
        );
      }
    });

    if (pendingBuilds.length === 0) return;

    Promise.all(pendingBuilds).then((results) => {
      if (this._disposed || wrapper.userData._matBuildGen !== buildGen) {
        return;
      }
      for (const item of results) {
        ensureBoxProjectionUv(item.node.geometry);
        if (item.needsUv1) ensureUv1ForAo(item.node.geometry);
        item.node.material = item.mats;
      }
      this._needsRender = true;
    }).catch(() => {});
  }

  _clearInstancedBatchMaterials() {
    for (const m of this._instancedBatchMaterials || []) {
      disposeCompiledPbrMaterial(m);
    }
    this._instancedBatchMaterials = [];
    for (const key of this._instancedBatchOwnerKeys || []) {
      this.textureManager?.releaseOwner(key);
    }
    this._instancedBatchOwnerKeys = new Set();
  }

  _scheduleInstancedBatchSync() {
    if (this._instancedBatchSyncPending || this._disposed) return;
    this._instancedBatchSyncPending = true;
    queueMicrotask(() => {
      this._instancedBatchSyncPending = false;
      if (this._disposed) return;
      this._syncInstancedBatches();
      this._needsRender = true;
    });
  }

  _syncInstancedBatches() {
    this._instancedBatchGen += 1;
    const batchGen = this._instancedBatchGen;
    while (this.instancedRoot.children.length > 0) {
      const mesh = this.instancedRoot.children[0];
      this.instancedRoot.remove(mesh);
      if (typeof mesh.dispose === 'function') mesh.dispose();
    }
    this._clearInstancedBatchMaterials();
    for (const material of this._foliageMaterials.values()) material.dispose();
    this._foliageMaterials.clear();
    this.instancedBatches = [];
    this.foliageBatches = [];
    this._foliageBuildQueue = [];
    this._foliageBuildGeneration += 1;

    const allObjects = this.worldState.getObjects();
    const loadedCells = this.cellStreaming.loaded;
    const objects = this.worldState.isStreamingEnabled
      ? allObjects.filter((object) => loadedCells.has(this.worldState.getObjectAnchorCellKey(object.objectId)))
      : allObjects;
    const selectionSet = new Set(this.worldState.getSelection());
    const parentIds = new Set(objects.map((o) => o.parentId).filter(Boolean));
    const groupedByKey = new Map();

    for (const obj of objects) {
      const grp = this.object3DMap.get(obj.objectId);
      if (grp) {
        grp.userData.instanced = false;
        grp.visible = Boolean(obj.visible) && this.worldState.isLayerVisible(obj.layerId);
      }
      if (
        obj.type !== 'object' ||
        !obj.assetId ||
        !obj.visible ||
        !this.worldState.isLayerVisible(obj.layerId) ||
        selectionSet.has(obj.objectId) ||
        parentIds.has(obj.objectId) ||
        (Array.isArray(obj.metadata?.glbNodeNames) && obj.metadata.glbNodeNames.length > 0)
      ) {
        continue;
      }
      const asset = this.worldState.getAsset(obj.assetId);
      const slotSig = resolveObjectSlotSignature(obj, asset, this.worldState);
      const groupKey = `${obj.assetId}::${slotSig}`;
      if (!groupedByKey.has(groupKey)) {
        groupedByKey.set(groupKey, { assetId: obj.assetId, asset, slotSig, sampleObj: obj, list: [] });
      }
      groupedByKey.get(groupKey).list.push(obj);
    }

    const tmpMeshWorld = new THREE.Matrix4();
    const tmpSubLocal = new THREE.Matrix4();

    for (const [groupKey, groupData] of groupedByKey.entries()) {
      const { assetId, asset, slotSig, sampleObj, list } = groupData;
      if (list.length < INSTANCING_THRESHOLD) continue;
      const cached = this.assetTemplateCache.get(assetId);
      const template = cached?.template;
      if (!template || cached.isErrorPlaceholder || hasSkinnedMesh(template)) continue;

      template.updateMatrixWorld(true);
      const meshParts = [];
      template.traverse((node) => {
        if (node.isMesh && node.geometry) {
          meshParts.push(node);
        }
      });
      if (meshParts.length === 0) continue;

      const objectIds = list.map((o) => o.objectId);
      for (const obj of list) {
        const grp = this.object3DMap.get(obj.objectId);
        if (!grp) continue;
        grp.updateMatrixWorld(true);
        grp.userData.instanced = true;
        grp.visible = false;
      }

      const resolvePartSlotDef = (slotIndex) => {
        if (sampleObj.materialRef) return resolveMaterialRecord(this.worldState, sampleObj.materialRef);
        const instSlots = sampleObj.materialSlots && typeof sampleObj.materialSlots === 'object' ? sampleObj.materialSlots : null;
        const assetSlots = Array.isArray(asset?.materialSlots) ? asset.materialSlots : null;
        const overrideId =
          instSlots?.[slotIndex] ??
          instSlots?.[String(slotIndex)] ??
          assetSlots?.find((s) => Number(s.slotIndex) === Number(slotIndex))?.materialId ??
          assetSlots?.find((s) => Number(s.slotIndex) === Number(slotIndex))?.materialAssetId ??
          null;
        return overrideId ? resolveMaterialRecord(this.worldState, overrideId) : null;
      };

      const ownerKey = `pbr-batch:${groupKey}:${batchGen}`;
      this._instancedBatchOwnerKeys.add(ownerKey);

      for (const part of meshParts) {
        let initialMaterial = part.material;
        const hasOverrides = slotSig !== '__DEFAULT__';
        if (hasOverrides && !Array.isArray(part.material)) {
          const slotIdx = Number.isInteger(part.userData?._slotIndex) ? part.userData._slotIndex : 0;
          const def = resolvePartSlotDef(slotIdx);
          if (def) {
            const quickMat = new THREE.MeshStandardMaterial({
              color: def.color || '#ffffff',
              roughness: def.roughness,
              metalness: def.metalness,
              wireframe: this._shadingMode === 'wireframe',
            });
            this._instancedBatchMaterials.push(quickMat);
            initialMaterial = quickMat;
          }
        }

        const imesh = new THREE.InstancedMesh(part.geometry, initialMaterial, list.length);
        imesh.castShadow = !this.isSoftwareGl;
        imesh.receiveShadow = true;
        imesh.userData.assetId = assetId;
        imesh.userData.slotSignature = slotSig;
        imesh.userData.instanceObjectIds = objectIds;

        tmpSubLocal.copy(part.matrixWorld);
        for (let i = 0; i < list.length; i += 1) {
          const grp = this.object3DMap.get(list[i].objectId);
          if (!grp) continue;
          tmpMeshWorld.copy(grp.matrixWorld).multiply(tmpSubLocal);
          imesh.setMatrixAt(i, tmpMeshWorld);
        }
        imesh.instanceMatrix.needsUpdate = true;
        imesh.computeBoundingSphere();
        this.instancedRoot.add(imesh);
        this.instancedBatches.push({
          assetId,
          slotSignature: slotSig,
          mesh: imesh,
          objectIds,
        });

        if (hasOverrides) {
          if (Array.isArray(part.material)) {
            const slotIdxs = Array.isArray(part.userData?._slotIndices)
              ? part.userData._slotIndices
              : part.material.map((_, idx) => idx);
            const defs = slotIdxs.map((idx) => resolvePartSlotDef(idx));
            if (defs.some(Boolean)) {
              Promise.all(
                part.material.map((m, idx) => (
                  defs[idx]
                    ? buildThreePbrMaterial({
                        matDef: defs[idx],
                        worldState: this.worldState,
                        textureManager: this.textureManager,
                        ownerKey,
                        baseMaterial: m,
                        wireframe: this._shadingMode === 'wireframe',
                      }).then((compiled) => {
                        this._instancedBatchMaterials.push(compiled);
                        return compiled;
                      })
                    : Promise.resolve(m)
                ))
              ).then((compiledArr) => {
                if (this._disposed || this._instancedBatchGen !== batchGen) return;
                ensureBoxProjectionUv(part.geometry);
                if (defs.some((d) => Boolean(d?.maps?.ao))) ensureUv1ForAo(part.geometry);
                imesh.material = compiledArr;
                this._needsRender = true;
              }).catch(() => {});
            }
          } else {
            const slotIdx = Number.isInteger(part.userData?._slotIndex) ? part.userData._slotIndex : 0;
            const def = resolvePartSlotDef(slotIdx);
            if (def) {
              buildThreePbrMaterial({
                matDef: def,
                worldState: this.worldState,
                textureManager: this.textureManager,
                ownerKey,
                baseMaterial: part.material,
                wireframe: this._shadingMode === 'wireframe',
              }).then((compiled) => {
                if (this._disposed || this._instancedBatchGen !== batchGen) {
                  disposeCompiledPbrMaterial(compiled);
                  return;
                }
                ensureBoxProjectionUv(part.geometry);
                if (def.maps?.ao) ensureUv1ForAo(part.geometry);
                this._instancedBatchMaterials.push(compiled);
                imesh.material = compiled;
                this._needsRender = true;
              }).catch(() => {});
            }
          }
        }
      }
    }
    this._syncFoliageInstanceGroups();
    this._syncSelectedInstanceHelper();
    this._needsRender = true;
  }

  _syncSelectedInstanceHelper() {
    if (this._selectedInstanceHelper) {
      this.instancedRoot.remove(this._selectedInstanceHelper);
      this._selectedInstanceHelper.geometry.dispose();
      this._selectedInstanceHelper.material.dispose();
      this._selectedInstanceHelper = null;
    }
    const selection = this.worldState.getSelectedInstance();
    const instance = selection ? this.worldState.getInstanceData(selection.groupId, selection.instanceId) : null;
    if (!instance) return;
    const [x, y, z, yaw, sx, sy, sz] = instance.transform;
    const marker = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffd166, wireframe: true, depthTest: false })
    );
    marker.name = 'SelectedFoliageInstanceHelper';
    marker.position.set(x, y, z);
    marker.rotation.y = yaw;
    marker.scale.set(Math.max(1, Math.abs(sx) * 1.25), Math.max(1, Math.abs(sy) * 1.25), Math.max(1, Math.abs(sz) * 1.25));
    marker.renderOrder = 1000;
    marker.userData.instanceSelection = { ...selection };
    marker.visible = !this._showFlags.gameView;
    this.instancedRoot.add(marker);
    this._selectedInstanceHelper = marker;
  }

  _syncWorldBlueprint() {
    const revision = this.worldState.getWorldBlueprintRevision?.() ?? -1;
    if (revision === this._blueprintRenderRevision) return;
    this._blueprintRenderRevision = revision;
    while (this.blueprintRoot.children.length > 0) {
      const feature = this.blueprintRoot.children[0];
      this.blueprintRoot.remove(feature);
      feature.geometry?.dispose?.();
      if (Array.isArray(feature.material)) feature.material.forEach((material) => material.dispose?.());
      else feature.material?.dispose?.();
    }
    if (!this.worldState.isOpenWorld) return;
    const blueprint = this.worldState.getWorldBlueprint?.();
    if (!blueprint) return;
    const addPolyline = (points, color, y, name) => {
      if (!Array.isArray(points) || points.length < 2) return;
      const vertices = points.map(([x, z]) => new THREE.Vector3(x, y, z));
      const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
      const material = new THREE.LineBasicMaterial({ color, depthWrite: false, transparent: true, opacity: 0.9 });
      const line = new THREE.Line(geometry, material);
      line.name = name;
      line.userData.worldBlueprintFeature = true;
      this.blueprintRoot.add(line);
    };
    for (const road of blueprint.roads || []) addPolyline(road.points, road.type === 'paved' ? 0xd1d5db : 0x9b8a6d, 1.5, `BlueprintRoad:${road.from}-${road.to}`);
    for (const river of blueprint.rivers || []) addPolyline(river.points, 0x38bdf8, 1, `BlueprintRiver:${river.name}`);
    for (const settlement of blueprint.settlements || []) {
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(settlement.size === 'large' ? 7 : settlement.size === 'medium' ? 5 : 3.5, 8, 6),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24, depthWrite: false })
      );
      marker.name = `BlueprintSettlement:${settlement.name}`;
      marker.position.set(settlement.pos[0], 6, settlement.pos[1]);
      marker.userData.worldBlueprintFeature = true;
      this.blueprintRoot.add(marker);
    }
  }

  _getFoliageMaterial(baseMaterial, windSway) {
    const key = `${baseMaterial.uuid}|${windSway ? 'wind' : 'static'}`;
    if (this._foliageMaterials.has(key)) return this._foliageMaterials.get(key);
    const material = baseMaterial.clone();
    material.userData._foliageOwnedMaterial = true;
    if (windSway) {
      const windUniform = { value: 0 };
      material.userData._foliageWindUniform = windUniform;
      const originalKey = material.customProgramCacheKey?.bind(material);
      material.customProgramCacheKey = () => `${originalKey ? originalKey() : ''}|foliage-wind-v1`;
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uFoliageTime = windUniform;
        shader.vertexShader = `uniform float uFoliageTime;\n${shader.vertexShader}`;
        shader.vertexShader = shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\n#ifdef USE_INSTANCING\nfloat foliageWindHeight = clamp(max(position.y, 0.0) * 0.16, 0.0, 1.0);\nfloat foliageWindPhase = uFoliageTime * 1.35 + instanceMatrix[3].x * 0.11 + instanceMatrix[3].z * 0.09 + position.y * 0.2;\ntransformed.x += sin(foliageWindPhase) * foliageWindHeight * 0.05;\ntransformed.z += cos(foliageWindPhase * 0.83) * foliageWindHeight * 0.035;\n#endif`
        );
      };
    }
    this._foliageMaterials.set(key, material);
    return material;
  }

  _syncFoliageInstanceGroups() {
    const camera = this.getCameraWorldPosition();
    const groups = this.worldState.getInstanceGroupsForRendering?.() || [];
    this._foliageBuildQueue = [];
    this._foliageBuildAllReady = false;
    this._foliageBuildGeneration += 1;
    if (this._foliageBuildWorker && this._foliageBuildPending.size > 0) {
      this._foliageBuildWorker.terminate();
      this._foliageBuildWorker = null;
    }
    this._foliageBuildPending.clear();
    this._foliageBuildStats = { frames: 0, totalMs: 0, peakFrameMs: 0, peakSetupMs: 0, peakFillMs: 0, peakFinalizeMs: 0, builtInstances: 0 };
    const activeAssetIds = new Set(groups.map((group) => group.assetId));
    const assetMap = new Map(this.worldState.getAssets().map((asset) => [asset.assetId, asset]));
    const cellSize = this.worldState.getCellSize();
    const loadedCells = this.cellStreaming.loaded;

    for (const group of groups) {
      if (this.worldState.isStreamingEnabled && !loadedCells.has(group.cellKey)) continue;
      if (!this.worldState.isLayerVisible(group.layerId)) continue;
      const cached = this.assetTemplateCache.get(group.assetId);
      if (!cached?.template || cached.isErrorPlaceholder) {
        const asset = assetMap.get(group.assetId);
        if (asset && !cached && !this._foliageLoadPending.has(group.assetId) && !this._foliageLoadFailures.has(group.assetId)) {
          this._foliageLoadPending.add(group.assetId);
          this._loadAssetTemplate(asset).then((template) => {
            if (!template) this._foliageLoadFailures.add(group.assetId);
          }).catch(() => {
            this._foliageLoadFailures.add(group.assetId);
          }).finally(() => {
            this._foliageLoadPending.delete(group.assetId);
            if (!this._disposed && this.worldState.getInstanceGroupsForRendering().some((entry) => entry.assetId === group.assetId)) {
              this.syncFromWorldState();
            }
          });
        }
        continue;
      }
      const template = cached.template;
      template.updateMatrixWorld(true);
      const parts = [];
      template.traverse((node) => {
        if (!node.isMesh || !node.geometry || node.isSkinnedMesh) return;
        const geometryKey = `${group.assetId}|${node.uuid}`;
        let geometry = this._foliageGeometryCache.get(geometryKey);
        if (!geometry) {
          geometry = node.geometry.clone();
          geometry.applyMatrix4(node.matrixWorld);
          if (!geometry.boundingSphere) geometry.computeBoundingSphere();
          this._foliageGeometryCache.set(geometryKey, geometry);
        }
        parts.push({
          geometry,
          material: Array.isArray(node.material)
            ? node.material.map((material) => this._getFoliageMaterial(material, group.windSway))
            : this._getFoliageMaterial(node.material, group.windSway),
        });
      });
      if (parts.length === 0) continue;
      const [cellX, cellZ] = group.cellKey.split(',').map(Number);
      const centerX = (cellX + 0.5) * cellSize;
      const centerZ = (cellZ + 0.5) * cellSize;
      const center = [centerX, 0, centerZ];
      const cullRadius = cellSize * Math.SQRT1_2;
      const distance = Math.hypot(center[0] - camera.x, center[2] - camera.z);
      const inDrawDistance = distance <= group.drawDistance + cullRadius;

      if (group.count > 0) {
        this._foliageBuildQueue.push({
          group,
          parts,
          center,
          cullRadius,
          visible: inDrawDistance,
          tintEnabled: group.tintEnabled,
          generation: this._foliageBuildGeneration,
          nextIndex: 0,
          nextPart: 0,
          nextWorkerIndex: 0,
          instanceMatrix: null,
          instanceIds: group.instanceIds,
          meshes: [],
          minY: Infinity,
          maxY: -Infinity,
          maxScale: 1,
        });
      }
    }
    if (this._foliageBuildQueue.length > 0) {
      this._ensureFoliageBuildWorker();
    }
    this._lastFoliageCullPosition = [camera.x, camera.z];
  }

  _processFoliageBuildQueue() {
    if (this._foliageBuildQueue.length === 0) return false;
    const worker = this._ensureFoliageBuildWorker();
    if (!worker) return this._processFoliageBuildQueueMainThread();
    const start = performance.now();
    // InstancedMesh construction and postMessage serialization are indivisible
    // main-thread tasks. Do only one of them per frame so a multi-part asset
    // cannot combine several small tasks into a frame-budget spike.
    let setupMs = 0;
    let changed = false;
    while (this._foliageBuildQueue.length > 0) {
      const job = this._foliageBuildQueue[0];
      if (job.generation !== this._foliageBuildGeneration) {
        this._foliageBuildQueue.shift();
        continue;
      }
      if ((job.nextPart || 0) < job.parts.length) {
        const setupStart = performance.now();
        const part = job.parts[job.nextPart || 0];
        const group = job.group;
        const mesh = new THREE.InstancedMesh(part.geometry, part.material, 0);
        mesh.count = 0;
        mesh.castShadow = (group.castShadow !== false) && !this.isSoftwareGl;
        mesh.receiveShadow = true;
        mesh.userData.assetId = group.assetId;
        mesh.userData.instanceGroupId = group.groupId;
        mesh.userData.instanceIds = group.instanceIds;
        mesh.userData.instanceGroupCellKey = group.cellKey;
        mesh.userData.drawDistance = group.drawDistance;
        mesh.userData.windSway = Boolean(group.windSway);
        mesh.visible = false;
        job.meshes.push({ mesh, geometry: part.geometry });
        this.instancedRoot.add(mesh);
        this.foliageBatches.push({
          groupId: group.groupId,
          assetId: group.assetId,
          instanceStart: 0,
          mesh,
          center: job.center,
          cullRadius: job.cullRadius,
          drawDistance: group.drawDistance,
          ready: false,
        });
        job.nextPart = (job.nextPart || 0) + 1;
        setupMs += performance.now() - setupStart;
        changed = true;
        // Dispatch on a later frame, separate from mesh creation.
        break;
      }

      this._foliageBuildQueue.shift();
      const group = job.group;
      const key = `${job.generation}:${group.groupId}`;
      this._foliageBuildPending.set(key, job);
      const setupStart = performance.now();
      try {
        const startIndex = job.nextWorkerIndex || 0;
        const chunkCount = Math.min(1024, group.count - startIndex);
        const transforms = group.transforms.slice(startIndex * 8, (startIndex + chunkCount) * 8);
        const tilts = group.tilts ? group.tilts.slice(startIndex * 2, (startIndex + chunkCount) * 2) : null;
        const tintColors = group.tintColors ? group.tintColors.slice(startIndex * 3, (startIndex + chunkCount) * 3) : null;
        const transfers = [transforms.buffer];
        if (tilts) transfers.push(tilts.buffer);
        if (tintColors) transfers.push(tintColors.buffer);
        worker.postMessage({
          generation: job.generation,
          groupId: group.groupId,
          transforms,
          tilts,
          tintColors,
          includeColors: job.tintEnabled,
          startIndex,
          totalCount: group.count,
        }, transfers);
      } catch (error) {
        this._foliageBuildPending.delete(key);
        this._removeFoliageJobMeshes(job);
        job.nextWorkerIndex = 0;
        this._foliageBuildWorkerFailed = true;
        worker.terminate();
        this._foliageBuildWorker = null;
        this._foliageBuildQueue.unshift(job);
        break;
      }
      setupMs += performance.now() - setupStart;
      changed = true;
      break;
    }
    const elapsedMs = performance.now() - start;
    if (changed) {
      this._foliageBuildStats.frames += 1;
      this._foliageBuildStats.totalMs += elapsedMs;
      this._foliageBuildStats.peakFrameMs = Math.max(this._foliageBuildStats.peakFrameMs, elapsedMs);
      this._foliageBuildStats.peakSetupMs = Math.max(this._foliageBuildStats.peakSetupMs, setupMs);
    }
    return changed;
  }

  _ensureFoliageBuildWorker() {
    if (this._foliageBuildWorker) return this._foliageBuildWorker;
    if (this._foliageBuildWorkerFailed || typeof Worker !== 'function') return null;
    try {
      const worker = new Worker(new URL('./foliageWorker.js', import.meta.url), { type: 'module' });
      worker.addEventListener('message', (event) => {
        const data = event.data || {};
        const key = `${data.generation}:${data.groupId}`;
        const job = this._foliageBuildPending.get(key);
        if (!job || data.generation !== this._foliageBuildGeneration) return;
        this._foliageBuildPending.delete(key);
        if (data.error) {
          this.onStatus(`Foliage instance build failed: ${data.error}`);
          this._removeFoliageJobMeshes(job);
          job.nextWorkerIndex = 0;
          this._foliageBuildQueue.unshift(job);
          this._foliageBuildWorkerFailed = true;
          worker.terminate();
          this._foliageBuildWorker = null;
          this._needsRender = true;
          return;
        }
        if (Number.isInteger(data.nextIndex)) {
          job.nextWorkerIndex = data.nextIndex;
          this._foliageBuildQueue.unshift(job);
          return;
        }
        this._finishFoliageBuild(job, {
          matrices: new Float32Array(data.matrices),
          colors: data.colors ? new Float32Array(data.colors) : null,
          minY: data.minY,
          maxY: data.maxY,
          maxScale: data.maxScale,
        });
      });
      worker.addEventListener('error', (event) => {
        console.error('Foliage instance worker error:', event.message || event);
        worker.terminate();
        if (this._foliageBuildWorker === worker) this._foliageBuildWorker = null;
        this._foliageBuildWorkerFailed = true;
        for (const job of this._foliageBuildPending.values()) {
          job.nextWorkerIndex = 0;
          this._removeFoliageJobMeshes(job);
          this._foliageBuildQueue.unshift(job);
        }
        this._foliageBuildPending.clear();
        this._needsRender = true;
      });
      this._foliageBuildWorker = worker;
    } catch (error) {
      this._foliageBuildWorkerFailed = true;
      console.error('Unable to start foliage instance worker:', error);
    }
    return this._foliageBuildWorker;
  }

  _removeFoliageJobMeshes(job) {
    const meshes = new Set((job.meshes || []).map(({ mesh }) => mesh));
    for (const mesh of meshes) this.instancedRoot.remove(mesh);
    this.foliageBatches = this.foliageBatches.filter((batch) => !meshes.has(batch.mesh));
    job.meshes = [];
    job.nextPart = 0;
    job.instanceMatrix = null;
    job.nextIndex = 0;
    job.minY = Infinity;
    job.maxY = -Infinity;
    job.maxScale = 1;
  }

  _finishFoliageBuild(job, result) {
    if (job.generation !== this._foliageBuildGeneration) return;
    const start = performance.now();
    const instanceMatrix = new THREE.InstancedBufferAttribute(result.matrices, 16);
    instanceMatrix.needsUpdate = true;
    const instanceColor = result.colors ? new THREE.InstancedBufferAttribute(result.colors, 3) : null;
    if (instanceColor) instanceColor.needsUpdate = true;
    const centerY = Number.isFinite(result.minY) ? (result.minY + result.maxY) / 2 : 0;
    const verticalRadius = Number.isFinite(result.minY) ? (result.maxY - result.minY) / 2 : 0;
    for (const { mesh, geometry } of job.meshes) {
      mesh.instanceMatrix = instanceMatrix;
      mesh.count = job.group.count;
      if (instanceColor) mesh.instanceColor = instanceColor;
      const sphere = geometry.boundingSphere;
      const geometryRadius = sphere ? sphere.radius + sphere.center.length() : 10;
      mesh.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(job.center[0], centerY, job.center[2]),
        Math.hypot(job.cullRadius, verticalRadius) + geometryRadius * result.maxScale
      );
    }
    for (const batch of this.foliageBatches) {
      if (batch.groupId === job.group.groupId) batch.ready = true;
    }
    const elapsedMs = performance.now() - start;
    this._foliageBuildStats.frames += 1;
    this._foliageBuildStats.totalMs += elapsedMs;
    this._foliageBuildStats.peakFrameMs = Math.max(this._foliageBuildStats.peakFrameMs, elapsedMs);
    this._foliageBuildStats.peakFinalizeMs = Math.max(this._foliageBuildStats.peakFinalizeMs, elapsedMs);
    this._foliageBuildStats.builtInstances += job.group.count;
    this._revealFoliageBatchesIfReady();
    this._needsRender = true;
  }

  _processFoliageBuildQueueMainThread() {
    if (this._foliageBuildQueue.length === 0) return false;
    const start = performance.now();
    const budgetMs = this.worldState.getWorldSettings().streamBudgetMs || 4;
    const workSliceMs = budgetMs * 0.5;
    const chunkSize = 64;
    let frameSetupMs = 0;
    let frameFillMs = 0;
    let frameFinalizeMs = 0;
    let changed = false;
    while (this._foliageBuildQueue.length > 0 && performance.now() - start < workSliceMs) {
      const job = this._foliageBuildQueue.shift();
      if (job.generation !== this._foliageBuildGeneration) {
        continue;
      }
      const { group } = job;
      const startIndex = job.nextIndex;
      const count = Math.min(chunkSize, group.count - startIndex);
      if (count <= 0) continue;
      const setupStart = performance.now();
      if (!job.instanceMatrix) {
        job.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(group.count * 16), 16);
        for (const part of job.parts) {
          const mesh = new THREE.InstancedMesh(part.geometry, part.material, 0);
          mesh.instanceMatrix = job.instanceMatrix;
          mesh.count = 0;
          mesh.castShadow = (group.castShadow !== false) && !this.isSoftwareGl;
          mesh.receiveShadow = true;
          mesh.userData.assetId = group.assetId;
          mesh.userData.instanceGroupId = group.groupId;
          mesh.userData.instanceIds = job.instanceIds;
          mesh.userData.instanceGroupCellKey = group.cellKey;
          mesh.userData.drawDistance = group.drawDistance;
          mesh.userData.windSway = Boolean(group.windSway);
          mesh.visible = false;
          job.meshes.push({ mesh, geometry: part.geometry });
          this.instancedRoot.add(mesh);
          this.foliageBatches.push({
            groupId: group.groupId,
            assetId: group.assetId,
            instanceStart: 0,
            mesh,
            center: job.center,
            cullRadius: job.cullRadius,
            drawDistance: group.drawDistance,
            ready: false,
          });
        }
      }
      frameSetupMs += performance.now() - setupStart;
      const instanceMatrices = job.instanceMatrix.array;
      const colorAttributes = job.tintEnabled ? job.meshes.map(({ mesh }) => {
        if (!mesh.instanceColor) {
          mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(group.count * 3), 3);
        }
        return mesh.instanceColor.array;
      }) : [];
      const fillStart = performance.now();
      const transformsChunk = group.transforms.subarray(startIndex * 8, (startIndex + count) * 8);
      const tiltsChunk = group.tilts ? group.tilts.subarray(startIndex * 2, (startIndex + count) * 2) : null;
      const tintColorsChunk = group.tintColors ? group.tintColors.subarray(startIndex * 3, (startIndex + count) * 3) : null;
      const built = buildInstanceMatrices(transformsChunk, {
        includeColors: job.tintEnabled,
        tilts: tiltsChunk,
        tintColors: tintColorsChunk,
      });
      instanceMatrices.set(built.matrices, startIndex * 16);
      job.minY = Math.min(job.minY, built.minY);
      job.maxY = Math.max(job.maxY, built.maxY);
      job.maxScale = Math.max(job.maxScale, built.maxScale);
      if (job.tintEnabled && built.colors) {
        for (const colors of colorAttributes) {
          colors.set(built.colors, startIndex * 3);
        }
      }
      frameFillMs += performance.now() - fillStart;
      job.nextIndex += count;
      this._foliageBuildStats.builtInstances += count;
      if (job.nextIndex >= group.count) {
        const finalizeStart = performance.now();
        job.instanceMatrix.needsUpdate = true;
        const centerY = Number.isFinite(job.minY) ? (job.minY + job.maxY) / 2 : 0;
        const verticalRadius = Number.isFinite(job.minY) ? (job.maxY - job.minY) / 2 : 0;
        for (const { mesh, geometry } of job.meshes) {
          mesh.count = group.count;
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
          const sphere = geometry.boundingSphere;
          const geometryRadius = sphere ? sphere.radius + sphere.center.length() : 10;
          mesh.boundingSphere = new THREE.Sphere(
            new THREE.Vector3(job.center[0], centerY, job.center[2]),
            Math.hypot(job.cullRadius, verticalRadius) + geometryRadius * job.maxScale
          );
        }
        for (const batch of this.foliageBatches) {
          if (batch.groupId === group.groupId) batch.ready = true;
        }
        frameFinalizeMs += performance.now() - finalizeStart;
      } else {
        this._foliageBuildQueue.push(job);
      }
      changed = true;
    }
    const elapsedMs = performance.now() - start;
    this._foliageBuildStats.frames += 1;
    this._foliageBuildStats.totalMs += elapsedMs;
    this._foliageBuildStats.peakFrameMs = Math.max(this._foliageBuildStats.peakFrameMs, elapsedMs);
    this._foliageBuildStats.peakSetupMs = Math.max(this._foliageBuildStats.peakSetupMs, frameSetupMs);
    this._foliageBuildStats.peakFillMs = Math.max(this._foliageBuildStats.peakFillMs, frameFillMs);
    this._foliageBuildStats.peakFinalizeMs = Math.max(this._foliageBuildStats.peakFinalizeMs, frameFinalizeMs);
    this._revealFoliageBatchesIfReady();
    return changed;
  }

  _revealFoliageBatchesIfReady() {
    if (this._foliageBuildQueue.length > 0 || this._foliageBuildPending.size > 0) return false;
    this._foliageBuildAllReady = true;
    const camera = this.getCameraWorldPosition();
    const groups = new Map((this.worldState.getInstanceGroupsForRendering?.() || []).map((group) => [group.groupId, group]));
    for (const batch of this.foliageBatches) {
      const group = groups.get(batch.groupId);
      batch.mesh.visible = Boolean(batch.ready && group &&
        (!this.worldState.isStreamingEnabled || this.cellStreaming.isLoaded(group.cellKey)) &&
        this.worldState.isLayerVisible(group.layerId) &&
        Math.hypot(batch.center[0] - camera.x, batch.center[2] - camera.z) <= batch.drawDistance + batch.cullRadius);
    }
    return true;
  }

  _updateFoliageDrawDistanceCulling() {
    if (this.foliageBatches.length === 0) return false;
    if (!this._foliageBuildAllReady) return false;
    const camera = this.getCameraWorldPosition();
    const previous = this._lastFoliageCullPosition;
    if (previous && Math.hypot(camera.x - previous[0], camera.z - previous[1]) < 8) return false;
    this._lastFoliageCullPosition = [camera.x, camera.z];
    const groups = new Map((this.worldState.getInstanceGroupsForRendering?.() || []).map((group) => [group.groupId, group]));
    for (const batch of this.foliageBatches) {
      const group = groups.get(batch.groupId);
      batch.mesh.visible = Boolean(group && (!this.worldState.isStreamingEnabled || this.cellStreaming.isLoaded(group.cellKey)) &&
        this.worldState.isLayerVisible(group.layerId) &&
        Math.hypot(batch.center[0] - camera.x, batch.center[2] - camera.z) <= batch.drawDistance + batch.cullRadius);
    }
    return true;
  }

  getInstanceGroupMeshes(groupId) {
    return this.foliageBatches.filter((batch) => batch.groupId === groupId).map((batch) => batch.mesh);
  }

  getFoliageRenderStats() {
    const ranges = new Set();
    let loadedInstances = 0;
    for (const batch of this.foliageBatches) {
      const key = `${batch.groupId}:${batch.instanceStart}`;
      if (ranges.has(key)) continue;
      ranges.add(key);
      loadedInstances += batch.mesh.count;
    }
    return {
      loadedInstances,
      batchCount: this.foliageBatches.length,
      queuedBatches: this._foliageBuildQueue.length + this._foliageBuildPending.size,
      buildFrames: this._foliageBuildStats.frames,
      buildTotalMs: this._foliageBuildStats.totalMs,
      buildPeakFrameMs: this._foliageBuildStats.peakFrameMs,
      buildPeakSetupMs: this._foliageBuildStats.peakSetupMs,
      buildPeakFillMs: this._foliageBuildStats.peakFillMs,
      buildPeakFinalizeMs: this._foliageBuildStats.peakFinalizeMs,
    };
  }

  resolveInstanceFromHit(hit) {
    const mesh = hit?.object;
    if (!mesh?.isInstancedMesh || !mesh.userData?.instanceGroupId || !Number.isInteger(hit.instanceId)) return null;
    const instanceId = mesh.userData.instanceIds?.[hit.instanceId];
    return Number.isInteger(instanceId) ? { groupId: mesh.userData.instanceGroupId, instanceId } : null;
  }

  getInstancedStats() {
    const assetIds = [...new Set(this.instancedBatches.map((b) => b.assetId))];
    const totalInstances = assetIds.reduce((sum, aId) => {
      const batch = this.instancedBatches.find((b) => b.assetId === aId);
      return sum + (batch ? batch.objectIds.length : 0);
    }, 0);
    return {
      instancedAssetIds: assetIds,
      instancedMeshCount: this.instancedBatches.length,
      instancedInstanceCount: totalInstances,
    };
  }

  setCollisionVisible(visible) {
    this._collisionVisible = Boolean(visible);
    this._showFlags.collision = this._collisionVisible;
    this.collisionRoot.visible = !this._showFlags.gameView && this._collisionVisible;
    if (this._collisionVisible) {
      this.syncCollisions();
    }
    this._needsRender = true;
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
    this._needsRender = true;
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

  setFoliageBrushConfig(config = {}) {
    Object.assign(this._foliageBrushConfig, config);
    this._foliageBrushConfig.enabled = Boolean(this._foliageBrushConfig.enabled);
    this._foliageBrushConfig.mode = this._foliageBrushConfig.mode === 'erase' ? 'erase' : 'paint';
    this._foliageBrushConfig.radius = Math.max(1, Math.min(100, Number(this._foliageBrushConfig.radius) || 12));
    this._foliageBrushConfig.density = Math.max(0.001, Math.min(4, Number(this._foliageBrushConfig.density) || 0.1));
    if (this._foliageBrushConfig.enabled) {
      this._brushConfig.enabled = false;
      this._brushStroke = null;
      this.orbitControls.enabled = false;
      this._brushCursor.material.color.set(this._foliageBrushConfig.mode === 'erase' ? 0xff6b6b : 0x5ee6a8);
      this._brushCursor.scale.set(this._foliageBrushConfig.radius, this._foliageBrushConfig.radius, 1);
    } else {
      this._foliageBrushStroke = null;
      this.orbitControls.enabled = true;
      if (!this._brushConfig.enabled) this._brushCursor.visible = false;
    }
    this._needsRender = true;
    return { ...this._foliageBrushConfig };
  }

  _bindFoliageBrushEvents() {
    const dom = this.renderer.domElement;
    const getSurfaceHit = (event) => {
      const rect = dom.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      this.camera.updateMatrixWorld(true);
      this.raycaster.setFromCamera(ndc, this.camera);
      const meshes = [...this.terrainMeshMap.values(), ...this.terrainTileMeshMap.values()];
      const hit = meshes.length ? this.raycaster.intersectObjects(meshes, true)[0] : null;
      if (hit) return this.toWorldPosition(hit.point);
      const planeHit = new THREE.Vector3();
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const point = this.raycaster.ray.intersectPlane(plane, planeHit);
      return point ? this.toWorldPosition(point) : null;
    };
    const appendStrokePoint = (point) => {
      const stroke = this._foliageBrushStroke;
      if (!stroke || !point) return;
      const prev = stroke.points.at(-1);
      const spacing = Math.max(2, this._foliageBrushConfig.radius * 0.35);
      if (!prev || Math.hypot(point.x - prev[0], point.z - prev[1]) >= spacing) stroke.points.push([point.x, point.z]);
    };
    this._onFoliagePointerDown = (event) => {
      if (!this._foliageBrushConfig.enabled || event.button !== 0) return;
      const layerId = this.worldState.getActiveLayerId();
      if (this.worldState.isLayerLocked(layerId)) {
        this.onStatus('The active Layer is locked.', true);
        return;
      }
      if (this._foliageBrushConfig.mode === 'paint' && !this.worldState.hasAsset(this._foliageBrushConfig.assetId)) {
        this.onStatus('Choose a foliage Asset before painting.', true);
        return;
      }
      const point = getSurfaceHit(event);
      if (!point) return;
      this._foliageBrushStroke = { points: [], mode: this._foliageBrushConfig.mode, layerId, assetId: this._foliageBrushConfig.assetId };
      appendStrokePoint(point);
      this.orbitControls.enabled = false;
      this._brushCursor.visible = true;
      this._brushCursor.position.set(point.x, point.y + 0.08, point.z);
      this._needsRender = true;
      event.preventDefault();
    };
    this._onFoliagePointerMove = (event) => {
      if (!this._foliageBrushConfig.enabled) return;
      const point = getSurfaceHit(event);
      if (!point) {
        if (!this._foliageBrushStroke) this._brushCursor.visible = false;
        return;
      }
      this._brushCursor.visible = true;
      this._brushCursor.scale.set(this._foliageBrushConfig.radius, this._foliageBrushConfig.radius, 1);
      this._brushCursor.position.set(point.x, point.y + 0.08, point.z);
      appendStrokePoint(point);
      this._needsRender = true;
    };
    this._onFoliagePointerUp = () => {
      const stroke = this._foliageBrushStroke;
      if (!stroke) return;
      this._foliageBrushStroke = null;
      this.orbitControls.enabled = true;
      const radius = this._foliageBrushConfig.radius;
      try {
        if (stroke.mode === 'paint') {
          const seed = (this.worldState.getWorldSettings().worldSeed + (++this._foliageBrushSequence * 2654435761)) >>> 0;
          const seen = new Set();
          const instances = [];
          for (const center of stroke.points) {
            const scatter = generateFoliageBrushInstances({
              center,
              radius,
              density: this._foliageBrushConfig.density,
              seed,
              assetId: stroke.assetId,
              layerId: stroke.layerId,
              cellSize: this.worldState.getCellSize(),
              getHeightAt: (x, z) => getHeightAt(x, z, this.worldState, null),
            });
            for (const instance of scatter) {
              const key = `${Math.round(instance.position[0] * 10000)},${Math.round(instance.position[2] * 10000)}`;
              if (seen.has(key)) continue;
              seen.add(key);
              instances.push(instance);
            }
          }
          if (instances.length) this.commandManager.execute(new AddFoliageInstancesCommand({ instances, label: 'Paint Foliage' }));
        } else {
          const groups = this.worldState.getInstanceGroupsForRendering();
          const toRemove = [];
          for (const group of groups) {
            if (this.worldState.isLayerLocked(group.layerId)) continue;
            for (let index = 0; index < group.count; index += 1) {
              const x = group.transforms[index * 8];
              const z = group.transforms[index * 8 + 2];
              if (stroke.points.some(([cx, cz]) => (x - cx) ** 2 + (z - cz) ** 2 <= radius ** 2)) {
                toRemove.push({ groupId: group.groupId, instanceId: group.instanceIds[index] });
              }
            }
          }
          if (toRemove.length) this.commandManager.execute(new DeleteFoliageInstancesCommand({ instances: toRemove }));
        }
      } catch (error) {
        this.onStatus(error.message, true);
      }
    };
    dom.addEventListener('pointerdown', this._onFoliagePointerDown);
    window.addEventListener('pointermove', this._onFoliagePointerMove);
    window.addEventListener('pointerup', this._onFoliagePointerUp);
  }

  _bindTerrainBrushEvents() {
    const dom = this.renderer.domElement;

    const getTerrainHit = (ev) => {
      const rect = dom.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((ev.clientX - rect.left) / rect.width) * 2 - 1,
        -((ev.clientY - rect.top) / rect.height) * 2 + 1
      );
      this.camera.updateMatrixWorld(true);
      this.raycaster.setFromCamera(ndc, this.camera);
      const meshes = [...this.terrainMeshMap.values(), ...this.terrainTileMeshMap.values()];
      if (meshes.length === 0) return null;
      const hits = this.raycaster.intersectObjects(meshes, true);
      if (!hits[0]) return null;
      return { ...hits[0], point: this.toWorldPosition(hits[0].point) };
    };

    const applyBrushAtHit = (hit) => {
      if (!this._brushStroke || !hit) return;
      if (this._brushStroke.terrainSetId) {
        const radius = Math.max(0.5, Number(this._brushConfig.radius) || 6);
        const previous = this._brushStroke.samples[this._brushStroke.samples.length - 1];
        if (!previous || Math.hypot(previous.x - hit.point.x, previous.z - hit.point.z) >= radius * 0.35) {
          this._brushStroke.samples.push({
            x: hit.point.x,
            z: hit.point.z,
            radius,
            strength: Number(this._brushConfig.strength) || 0.6,
            mode: this._brushConfig.mode || 'raise',
            flattenHeight: Number(this._brushConfig.flattenHeight) || 0,
          });
        }
        this._brushCursor.position.set(hit.point.x, hit.point.y + 0.08, hit.point.z);
        this._needsRender = true;
        return;
      }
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
      const minIx = Math.max(0, Math.floor(((localX - radius + ter.width * 0.5) / ter.width) * (res - 1)));
      const maxIx = Math.min(res - 1, Math.ceil(((localX + radius + ter.width * 0.5) / ter.width) * (res - 1)));
      const minIz = Math.max(0, Math.floor(((localZ - radius + ter.depth * 0.5) / ter.depth) * (res - 1)));
      const maxIz = Math.min(res - 1, Math.ceil(((localZ + radius + ter.depth * 0.5) / ter.depth) * (res - 1)));

      const posAttr = mesh.userData?.isChunkedTerrain ? null : mesh.geometry?.attributes?.position;
      let touchedAny = false;
      for (let iz = minIz; iz <= maxIz; iz += 1) {
        const vz = -ter.depth * 0.5 + (iz / (res - 1)) * ter.depth;
        for (let ix = minIx; ix <= maxIx; ix += 1) {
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
            if (posAttr) posAttr.setZ(idx, nextH);
            touchedAny = true;
          }
        }
      }

      if (touchedAny) {
        if (mesh.userData?.isChunkedTerrain) {
          this._syncChunkedTerrainRegion(mesh, grid, res, ter.width, ter.depth, minIx, maxIx, minIz, maxIz);
        } else if (posAttr) {
          posAttr.needsUpdate = true;
          mesh.geometry.computeVertexNormals();
        }
        this._brushCursor.position.set(hit.point.x, hit.point.y + 0.08, hit.point.z);
        this._brushCursor.position.y = baseY + (hit.point.y - baseY) + 0.08;
        this._needsRender = true;
      }
    };

    this._onBrushPointerDown = (ev) => {
      if (!this._brushConfig.enabled || ev.button !== 0) return;
      const hit = getTerrainHit(ev);
      if (!hit) return;
      const terrainSetId = hit.object.userData?.terrainTileSetId;
      if (terrainSetId && this.worldState.getTerrainTileSet(terrainSetId)) {
        this._brushStroke = { terrainSetId, samples: [] };
        this.orbitControls.enabled = false;
        applyBrushAtHit(hit);
        return;
      }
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
        this._needsRender = true;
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
      this.orbitControls.enabled = true;
      if (stroke.terrainSetId) {
        if (stroke.samples.length > 0 && this.commandManager) {
          this.commandManager.execute(new TerrainTileBrushCommand({
            terrainSetId: stroke.terrainSetId,
            samples: stroke.samples,
            mode: this._brushConfig.mode || 'raise',
          }));
        }
        return;
      }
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

  _getBrazierGlowTexture() {
    if (this._brazierGlowTexture) return this._brazierGlowTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0.0, 'rgba(255, 240, 196, 1.0)');
    grad.addColorStop(0.28, 'rgba(255, 162, 56, 0.85)');
    grad.addColorStop(0.65, 'rgba(255, 96, 24, 0.30)');
    grad.addColorStop(1.0, 'rgba(255, 72, 12, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this._brazierGlowTexture = tex;
    return tex;
  }

  _hasBrazierLights() {
    for (const entry of this.lightEntryMap.values()) {
      if (entry.lightDef?.metadata?.brazierCluster) return true;
    }
    return false;
  }

  setBrazierManualGlow(enabled) {
    this._brazierManualBoost = enabled ? 1 : 0;
    this._updateBrazierLights((performance.now() || 0) / 1000);
    this._needsRender = true;
    return Boolean(this._brazierManualBoost);
  }

  getBrazierManualGlow() {
    return Boolean(this._brazierManualBoost);
  }

  _updateBrazierLights(timeSec = 0) {
    const brazierEntries = [];
    for (const entry of this.lightEntryMap.values()) {
      if (entry.lightDef?.metadata?.brazierCluster) brazierEntries.push(entry);
    }
    if (brazierEntries.length === 0) return false;

    const nightFactor = Number(this.environmentRenderer?.getEnvVars?.()?.night ?? 0) || 0;
    const env = this.worldState.getEnvironment ? this.worldState.getEnvironment() : null;
    const effectiveQuality = this.environmentRenderer?._resolveEffectiveQuality?.(env, this) ?? env?.quality ?? 'auto';
    const fireParticlesEnabled = shouldEnableBrazierFireParticles({
      quality: effectiveQuality,
      isSoftwareGl: this.isSoftwareGl,
      shadingMode: this._shadingMode,
    });
    const frameState = computeBrazierFrameState({
      lights: brazierEntries.map((e) => e.lightDef),
      cameraPosition: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      nightFactor,
      manualBoost: this._brazierManualBoost,
      timeSec,
      maxActiveLights: 4,
    });

    for (const entry of brazierEntries) {
      const def = entry.lightDef;
      const st = frameState.perLight.get(def.lightId);
      if (!st) continue;
      entry.light.visible = st.isLightActive && this._shadingMode !== 'unlit';
      entry.light.intensity = st.lightIntensity;
      const basePos = def.position || [0, 2, 0];
      if (entry.glowSprite) {
        entry.glowSprite.visible = def.visible !== false && this._shadingMode !== 'wireframe';
        entry.glowSprite.material.opacity = st.spriteOpacity;
        entry.glowSprite.scale.setScalar(st.spriteScale);
        entry.glowSprite.position.set(...basePos);
      }
      if (Array.isArray(entry.fireSprites)) {
        const seedOffset = Number(def.metadata?.brazierIndex) || 0;
        for (let k = 0; k < entry.fireSprites.length; k += 1) {
          const sp = entry.fireSprites[k];
          if (!fireParticlesEnabled || def.visible === false) {
            sp.visible = false;
            continue;
          }
          sp.visible = true;
          const phase = timeSec * (3.2 + k * 0.9) + seedOffset * 1.7 + k * 2.1;
          const life = (phase % 1 + 1) % 1;
          sp.position.set(
            (Number(basePos[0]) || 0) + Math.sin(phase * 1.3) * (0.09 + k * 0.03),
            (Number(basePos[1]) || 0) + 0.08 + life * 0.55,
            (Number(basePos[2]) || 0) + Math.cos(phase * 1.1) * (0.09 + k * 0.03)
          );
          const flameScale = (0.58 - k * 0.1) * (1 - life * 0.55) * (0.85 + 0.25 * frameState.nightMix);
          sp.scale.setScalar(Math.max(0.12, flameScale));
          sp.material.opacity = (1 - life) * st.spriteOpacity * 0.85;
        }
      }
      const linkedId = def.metadata?.linkedObjectId;
      const wrapper = linkedId ? this.object3DMap.get(linkedId) : null;
      const modelRoot = wrapper?.userData?.modelRoot;
      if (modelRoot) {
        modelRoot.traverse((node) => {
          if (!node.isMesh || !node.material || Array.isArray(node.material)) return;
          if ('emissiveIntensity' in node.material && node.material.emissive?.getHex?.() > 0) {
            node.material.emissiveIntensity = st.emissiveIntensity;
          }
        });
      }
    }
    return true;
  }

  syncLights() {
    const lights = this.worldState.getLights ? this.worldState.getLights() : [];
    const activeIds = new Set(lights.map((l) => l.lightId));

    for (const [lightId, entry] of this.lightEntryMap.entries()) {
      if (!activeIds.has(lightId)) {
        this.lightRoot.remove(entry.group);
        if (entry.glowSprite) entry.glowSprite.material?.dispose?.();
        if (Array.isArray(entry.fireSprites)) entry.fireSprites.forEach((sp) => sp.material?.dispose?.());
        if (entry.helper && typeof entry.helper.dispose === 'function') entry.helper.dispose();
        if (entry.light && typeof entry.light.dispose === 'function') entry.light.dispose();
        this.lightEntryMap.delete(lightId);
      }
    }

    for (const l of lights) {
      const isBrazier = Boolean(l.metadata?.brazierCluster);
      let entry = this.lightEntryMap.get(l.lightId);
      if (!entry || entry.kind !== l.kind || Boolean(entry.isBrazier) !== isBrazier) {
        if (entry) {
          this.lightRoot.remove(entry.group);
          if (entry.glowSprite) entry.glowSprite.material?.dispose?.();
          if (Array.isArray(entry.fireSprites)) entry.fireSprites.forEach((sp) => sp.material?.dispose?.());
          if (entry.helper?.dispose) entry.helper.dispose();
          if (entry.light?.dispose) entry.light.dispose();
        }
        const grp = new THREE.Group();
        grp.userData.lightId = l.lightId;
        let light;
        let helper = null;
        let glowSprite = null;
        let fireSprites = null;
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
          light = isBrazier
            ? new THREE.PointLight(col, l.intensity, 28, 2)
            : new THREE.PointLight(col, l.intensity, 45);
          grp.add(light);
          helper = new THREE.PointLightHelper(light, isBrazier ? 0.35 : 0.55, isBrazier ? 0xff9436 : 0xfacc15);
          grp.add(helper);
          if (isBrazier) {
            const glowTex = this._getBrazierGlowTexture();
            const glowMat = new THREE.SpriteMaterial({
              map: glowTex,
              color: new THREE.Color('#ffaa44'),
              blending: THREE.AdditiveBlending,
              transparent: true,
              depthWrite: false,
              opacity: 0.45,
            });
            glowSprite = new THREE.Sprite(glowMat);
            glowSprite.scale.setScalar(1.35);
            grp.add(glowSprite);

            fireSprites = ['#ffe08a', '#ff9b3d', '#ff6422'].map((tintHex) => {
              const spMat = new THREE.SpriteMaterial({
                map: glowTex,
                color: new THREE.Color(tintHex),
                blending: THREE.AdditiveBlending,
                transparent: true,
                depthWrite: false,
                opacity: 0.5,
              });
              const sp = new THREE.Sprite(spMat);
              sp.scale.setScalar(0.5);
              grp.add(sp);
              return sp;
            });
          }
        }
        this.lightRoot.add(grp);
        entry = { kind: l.kind, isBrazier, group: grp, light, helper, glowSprite, fireSprites, lightDef: l };
        this.lightEntryMap.set(l.lightId, entry);
      }

      entry.lightDef = l;
      entry.light.color.set(l.color || '#fff4d6');
      entry.light.intensity = Number(l.intensity ?? 1);
      if (l.kind !== 'ambient') {
        entry.light.castShadow = isBrazier
          ? false
          : Boolean(l.castShadow) && !this.isSoftwareGl && this._shadingMode !== 'unlit';
        if (entry.light.shadow) {
          if (entry.light.shadow.mapSize.width !== 512) {
            entry.light.shadow.mapSize.set(512, 512);
          }
          entry.light.shadow.bias = -0.0005;
        }
      }
      if (l.kind === 'ambient') {
        entry.helper?.position.set(...(l.position || [0, 4, 0]));
        entry.helper?.material?.color?.set(l.color || '#fff4d6');
      } else {
        entry.light.position.set(...(l.position || [0, 6, 0]));
        if (entry.glowSprite) entry.glowSprite.position.set(...(l.position || [0, 2, 0]));
        if (entry.helper?.update) entry.helper.update();
      }
    }
    this.environmentRenderer?.reapplyBindings?.(this);
    this._updateBrazierLights((performance.now() || 0) / 1000);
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
      worldPos.copy(this.toWorldPosition(worldPos));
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

  _disposeTerrainMeshBlendResources(mesh) {
    if (!mesh) return;
    if (mesh.userData?._overrideTerrainMat) {
      if (mesh.userData._overrideTerrainMat.userData?.terrainBlendMode) {
        disposeTerrainBlendMaterial(mesh.userData._overrideTerrainMat);
      } else {
        disposeCompiledPbrMaterial(mesh.userData._overrideTerrainMat);
      }
      mesh.userData._overrideTerrainMat = null;
    }
    if (mesh.userData?._terrainBlendOwnerKey) {
      this.textureManager?.releaseOwner(mesh.userData._terrainBlendOwnerKey);
      mesh.userData._terrainBlendOwnerKey = null;
    }
  }

  _applyMaterialToTerrainTarget(target, mat) {
    if (!target || !mat) return;
    if (target.isGroup) {
      target.userData._activeMaterial = mat;
      for (const ch of target.children) {
        if (ch.isMesh) ch.material = mat;
      }
    } else {
      target.material = mat;
    }
    if ('wireframe' in mat) {
      mat.wireframe = this._shadingMode === 'wireframe';
    }
  }

  _disposeTerrainTargetGeometry(target) {
    if (!target) return;
    this._disposeTerrainMeshBlendResources(target);
    this.terrainRoot.remove(target);
    if (target.isGroup) {
      for (const ch of target.children) {
        ch.geometry?.dispose?.();
      }
    } else {
      target.geometry?.dispose?.();
    }
    if (target.userData?._baseTerrainMat && target.userData._baseTerrainMat !== target.userData._activeMaterial) {
      target.userData._baseTerrainMat.dispose?.();
    }
    target.userData?._activeMaterial?.dispose?.();
  }

  _syncChunkedTerrainRegion(group, grid, res, width, depth, minIx = 0, maxIx = res - 1, minIz = 0, maxIz = res - 1) {
    const chunkCount = group.userData.chunkCount || 8;
    const chunkCells = group.userData.chunkCells || ((res - 1) / chunkCount);
    const stepX = width / (res - 1);
    const stepZ = depth / (res - 1);
    const nMinX = Math.max(0, minIx - 1);
    const nMaxX = Math.min(res - 1, maxIx + 1);
    const nMinZ = Math.max(0, minIz - 1);
    const nMaxZ = Math.min(res - 1, maxIz + 1);

    const minCc = Math.max(0, Math.floor(nMinX / chunkCells));
    const maxCc = Math.min(chunkCount - 1, Math.floor(nMaxX / chunkCells));
    const minCr = Math.max(0, Math.floor(nMinZ / chunkCells));
    const maxCr = Math.min(chunkCount - 1, Math.floor(nMaxZ / chunkCells));

    const chunkVerts = chunkCells + 1;
    const chunkMap = group.userData._chunkMap;
    for (let cr = minCr; cr <= maxCr; cr += 1) {
      for (let cc = minCc; cc <= maxCc; cc += 1) {
        const cMesh = chunkMap?.get(`${cr},${cc}`);
        if (!cMesh) continue;
        const pos = cMesh.geometry.attributes.position;
        const norm = cMesh.geometry.attributes.normal;
        const r0 = cr * chunkCells;
        const c0 = cc * chunkCells;
        for (let lr = 0; lr < chunkVerts; lr += 1) {
          const iz = r0 + lr;
          const izU = Math.max(0, iz - 1);
          const izD = Math.min(res - 1, iz + 1);
          const spanZ = Math.max(1e-5, (izD - izU) * stepZ);
          for (let lc = 0; lc < chunkVerts; lc += 1) {
            const ix = c0 + lc;
            const li = lr * chunkVerts + lc;
            pos.setZ(li, grid[iz * res + ix]);

            const ixL = Math.max(0, ix - 1);
            const ixR = Math.min(res - 1, ix + 1);
            const spanX = Math.max(1e-5, (ixR - ixL) * stepX);
            const dHx = grid[iz * res + ixR] - grid[iz * res + ixL];
            const dHz = grid[izD * res + ix] - grid[izU * res + ix];
            const nxW = -dHx / spanX;
            const nyW = 1;
            const nzW = -dHz / spanZ;
            const len = Math.hypot(nxW, nyW, nzW) || 1;
            // Plane space before rotation.x = -PI/2 maps (nx, -nz, ny) -> world (nx, ny, nz)
            norm.setXYZ(li, nxW / len, -nzW / len, nyW / len);
          }
        }
        pos.needsUpdate = true;
        norm.needsUpdate = true;
      }
    }
  }

  _hydrateTerrainBlendMaterial(mesh, {
    layers = [],
    materialRef = null,
    splatTextureAssetId = null,
    splatWorldOrigin = [-180, -180],
    splatWorldSize = 360,
    baseColor = 0x496d45,
    roughness = 0.88,
    metalness = 0.04,
    ownerKeyPrefix = 'terrain',
  } = {}) {
    if (!mesh) return;
    const normLayers = Array.isArray(layers) ? layers : [];
    const maxTextures = this.renderer?.capabilities?.maxTextures ?? 16;
    const isWire = this._shadingMode === 'wireframe';
    const singleDef = normLayers.length === 0 && materialRef
      ? resolveMaterialRecord(this.worldState, materialRef)
      : null;
    const sig = normLayers.length > 0
      ? computeTerrainBlendLayersSignature(normLayers, this.worldState, {
          maxTextures,
          baseColor,
          splatTextureAssetId,
          splatWorldOrigin,
          splatWorldSize,
        })
      : (singleDef ? `SINGLE:${computeMaterialDefinitionSignature(singleDef)}` : '__NO_BLEND_LAYERS__');

    if (mesh.userData.terrainBlendSig === sig) {
      const activeMat = mesh.userData._activeMaterial || mesh.material;
      if (activeMat && 'wireframe' in activeMat) {
        activeMat.wireframe = isWire;
      }
      return;
    }

    mesh.userData.terrainBlendSig = sig;
    const buildGen = (mesh.userData._terrainBlendBuildGen || 0) + 1;
    mesh.userData._terrainBlendBuildGen = buildGen;

    if (mesh.userData._baseTerrainMat === undefined) {
      mesh.userData._baseTerrainMat = mesh.material;
    }

    this._disposeTerrainMeshBlendResources(mesh);

    if (normLayers.length === 0 && !singleDef) {
      this._applyMaterialToTerrainTarget(mesh, mesh.userData._baseTerrainMat);
      this._needsRender = true;
      return;
    }

    if (normLayers.length === 0 && singleDef) {
      const ownerKey = `terrain-single:${ownerKeyPrefix}:${buildGen}`;
      buildThreePbrMaterial({
        matDef: { ...singleDef, doubleSided: true },
        worldState: this.worldState,
        textureManager: this.textureManager,
        ownerKey,
        wireframe: isWire,
        tintVertexColors: false,
      }).then((compiledMat) => {
        if (this._disposed || mesh.userData._terrainBlendBuildGen !== buildGen || !mesh.parent) {
          disposeCompiledPbrMaterial(compiledMat);
          this.textureManager?.releaseOwner(ownerKey);
          return;
        }
        if (mesh.isGroup) {
          for (const ch of mesh.children) {
            if (ch.isMesh && ch.geometry) {
              ensureBoxProjectionUv(ch.geometry);
              if (singleDef.maps?.ao) ensureUv1ForAo(ch.geometry);
            }
          }
        } else {
          ensureBoxProjectionUv(mesh.geometry);
          if (singleDef.maps?.ao) ensureUv1ForAo(mesh.geometry);
        }
        mesh.userData._overrideTerrainMat = compiledMat;
        mesh.userData._terrainBlendOwnerKey = ownerKey;
        this._applyMaterialToTerrainTarget(mesh, compiledMat);
        this._needsRender = true;
      }).catch(() => {
        this.textureManager?.releaseOwner(ownerKey);
      });
      return;
    }

    const ownerKey = `terrain-blend:${ownerKeyPrefix}:${buildGen}`;
    buildTerrainBlendMaterial({
      layers: normLayers,
      worldState: this.worldState,
      textureManager: this.textureManager,
      renderer: this.renderer,
      ownerKey,
      baseColor,
      roughness,
      metalness,
      wireframe: isWire,
      splatTextureAssetId,
      splatWorldOrigin,
      splatWorldSize,
    }).then((compiledMat) => {
      if (this._disposed || mesh.userData._terrainBlendBuildGen !== buildGen || !mesh.parent) {
        disposeTerrainBlendMaterial(compiledMat);
        this.textureManager?.releaseOwner(ownerKey);
        return;
      }
      mesh.userData._overrideTerrainMat = compiledMat;
      mesh.userData._terrainBlendOwnerKey = ownerKey;
      this._applyMaterialToTerrainTarget(mesh, compiledMat);
      this._needsRender = true;
    }).catch(() => {
      this.textureManager?.releaseOwner(ownerKey);
    });
  }

  syncTerrains() {
    const terrains = this.worldState.getTerrains ? this.worldState.getTerrains() : [];
    const activeIds = new Set(terrains.map((t) => t.terrainId));

    for (const [terId, target] of this.terrainMeshMap.entries()) {
      if (!activeIds.has(terId)) {
        this._disposeTerrainTargetGeometry(target);
        this.terrainMeshMap.delete(terId);
      }
    }

    for (const ter of terrains) {
      const res = ter.resolution;
      const grid = decodeHeightmapRLE(ter.heights, res * res);
      const wantChunkGrid = (ter.metadata?.chunkGrid === 8 || res >= 257) && ((res - 1) % 8 === 0);
      let mesh = this.terrainMeshMap.get(ter.terrainId);
      const sig = `${ter.width}|${ter.depth}|${res}|c${wantChunkGrid ? 8 : 1}`;

      if (!mesh || mesh.userData.geomSig !== sig) {
        if (mesh) {
          this._disposeTerrainTargetGeometry(mesh);
        }
        const mat = new THREE.MeshStandardMaterial({
          color: 0x264438,
          roughness: 0.88,
          metalness: 0.05,
          side: THREE.DoubleSide,
          wireframe: this._shadingMode === 'wireframe',
        });

        if (wantChunkGrid) {
          const chunkCount = 8;
          const chunkCells = (res - 1) / chunkCount;
          const chunkW = ter.width / chunkCount;
          const chunkD = ter.depth / chunkCount;
          const group = new THREE.Group();
          group.rotation.x = -Math.PI / 2;
          group.userData.terrainId = ter.terrainId;
          group.userData.geomSig = sig;
          group.userData.isChunkedTerrain = true;
          group.userData.chunkCount = chunkCount;
          group.userData.chunkCells = chunkCells;
          group.userData._baseTerrainMat = mat;
          group.userData._activeMaterial = mat;
          const chunkMap = new Map();
          for (let cr = 0; cr < chunkCount; cr += 1) {
            for (let cc = 0; cc < chunkCount; cc += 1) {
              const cGeo = new THREE.PlaneGeometry(chunkW, chunkD, chunkCells, chunkCells);
              const cMesh = new THREE.Mesh(cGeo, mat);
              cMesh.position.set(
                -ter.width * 0.5 + (cc + 0.5) * chunkW,
                ter.depth * 0.5 - (cr + 0.5) * chunkD,
                0
              );
              cMesh.receiveShadow = true;
              cMesh.userData.terrainId = ter.terrainId;
              cMesh.userData.chunkRow = cr;
              cMesh.userData.chunkCol = cc;
              group.add(cMesh);
              chunkMap.set(`${cr},${cc}`, cMesh);
            }
          }
          group.userData._chunkMap = chunkMap;
          mesh = group;
        } else {
          const geo = new THREE.PlaneGeometry(ter.width, ter.depth, res - 1, res - 1);
          const single = new THREE.Mesh(geo, mat);
          single.rotation.x = -Math.PI / 2;
          single.receiveShadow = true;
          single.userData.terrainId = ter.terrainId;
          single.userData.geomSig = sig;
          single.userData._baseTerrainMat = mat;
          mesh = single;
        }
        this.terrainRoot.add(mesh);
        this.terrainMeshMap.set(ter.terrainId, mesh);
      }

      if (mesh.userData.isChunkedTerrain) {
        this._syncChunkedTerrainRegion(mesh, grid, res, ter.width, ter.depth, 0, res - 1, 0, res - 1);
      } else {
        const pos = mesh.geometry.attributes.position;
        const len = Math.min(pos.count, grid.length);
        for (let i = 0; i < len; i += 1) {
          pos.setZ(i, grid[i]);
        }
        pos.needsUpdate = true;
        mesh.geometry.computeVertexNormals();
      }
      mesh.position.set(...(ter.position || [0, 0, 0]));
      this._hydrateTerrainBlendMaterial(mesh, {
        layers: ter.layers || [],
        materialRef: ter.materialRef || null,
        splatTextureAssetId: ter.splatTextureAssetId || null,
        splatWorldOrigin: [
          (ter.position?.[0] ?? 0) - ter.width * 0.5,
          (ter.position?.[2] ?? 0) - ter.depth * 0.5,
        ],
        splatWorldSize: Math.max(ter.width, ter.depth),
        baseColor: 0x264438,
        roughness: 0.88,
        metalness: 0.05,
        ownerKeyPrefix: ter.terrainId,
      });
    }
  }

  syncTerrainTileSets() {
    const sets = this.worldState.getTerrainTileSets?.() || [];
    const desired = new Set();
    const camera = this.getCameraWorldPosition();
    for (const set of sets) {
      const bounds = set.worldBounds || set.legacySource?.bounds;
      if (!bounds) continue;
      const fallbackColor = set.palette === 'desert' ? 0x9a7544 : set.palette === 'snow' ? 0xc7d6df : 0x496d45;
      const keys = getTerrainTileKeys(bounds, set.tileSize, set.origin);
      for (const tileKey of keys) {
        if (this.worldState.isStreamingEnabled && !this.cellStreaming.isLoaded(tileKey)) continue;
        const id = `${set.terrainSetId}|${tileKey}`;
        desired.add(id);
        const tileBounds = getTerrainTileBounds(set, tileKey);
        if (!tileBounds) continue;
        const centerX = (tileBounds.minX + tileBounds.maxX) / 2;
        const centerZ = (tileBounds.minZ + tileBounds.maxZ) / 2;
        const distance = Math.hypot(centerX - camera.x, centerZ - camera.z);
        const lodStep = chooseTerrainTileLod(distance, set.tileSize);
        const signature = getTerrainTileSignature(set, tileKey);
        const current = this.terrainTileMeshMap.get(id);
        if (current && current.userData.terrainSignature === signature && current.userData.lodStep === lodStep) {
          this._hydrateTerrainBlendMaterial(current, {
            layers: set.layers || [],
            materialRef: set.materialRef || null,
            baseColor: fallbackColor,
            roughness: 0.9,
            metalness: 0.02,
            ownerKeyPrefix: id,
          });
          continue;
        }
        if (current) {
          this._disposeTerrainMeshBlendResources(current);
          this.terrainRoot.remove(current);
          current.geometry?.dispose();
          if (current.userData._baseTerrainMat && current.userData._baseTerrainMat !== current.material) {
            current.userData._baseTerrainMat.dispose?.();
          }
          current.material?.dispose?.();
          this.terrainTileMeshMap.delete(id);
        }
        const data = buildTerrainTileMeshData(set, tileKey, lodStep);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
        geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        const material = new THREE.MeshStandardMaterial({
          color: fallbackColor,
          roughness: 0.9,
          metalness: 0.02,
          side: THREE.DoubleSide,
          wireframe: this._shadingMode === 'wireframe',
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(tileBounds.minX, 0, tileBounds.minZ);
        mesh.receiveShadow = true;
        mesh.name = `TerrainTile ${set.terrainSetId} ${tileKey}`;
        mesh.userData.terrainTileSetId = set.terrainSetId;
        mesh.userData.terrainTileKey = tileKey;
        mesh.userData.terrainSignature = signature;
        mesh.userData.lodStep = lodStep;
        mesh.userData._baseTerrainMat = material;
        this.terrainRoot.add(mesh);
        this.terrainTileMeshMap.set(id, mesh);
        this._hydrateTerrainBlendMaterial(mesh, {
          layers: set.layers || [],
          materialRef: set.materialRef || null,
          baseColor: fallbackColor,
          roughness: 0.9,
          metalness: 0.02,
          ownerKeyPrefix: id,
        });
      }
    }
    for (const [id, mesh] of this.terrainTileMeshMap.entries()) {
      if (desired.has(id)) continue;
      this._disposeTerrainMeshBlendResources(mesh);
      this.terrainRoot.remove(mesh);
      mesh.geometry?.dispose();
      if (mesh.userData._baseTerrainMat && mesh.userData._baseTerrainMat !== mesh.material) {
        mesh.userData._baseTerrainMat.dispose?.();
      }
      mesh.material?.dispose?.();
      this.terrainTileMeshMap.delete(id);
    }
  }

  _hydrateGroundMaterial(wrapper, obj) {
    if (!wrapper || !obj || obj.type !== 'ground') return;
    const modelRoot = wrapper.userData?.modelRoot;
    if (!modelRoot) return;
    const mesh = modelRoot.getObjectByName?.('ProceduralGroundMesh') || modelRoot.children?.[0];
    if (!mesh || !mesh.isMesh) return;

    const matId = obj.materialRef || obj.generator?.params?.materialId || null;
    const matDef = matId ? resolveMaterialRecord(this.worldState, matId) : null;
    const sig = matDef ? computeMaterialDefinitionSignature(matDef) : '__GROUND_PRESET__';

    if (wrapper.userData._appliedGroundMatSig === sig) return;
    wrapper.userData._appliedGroundMatSig = sig;
    const buildGen = (wrapper.userData._groundMatBuildGen || 0) + 1;
    wrapper.userData._groundMatBuildGen = buildGen;

    if (wrapper.userData._overrideGroundMat) {
      disposeCompiledPbrMaterial(wrapper.userData._overrideGroundMat);
      wrapper.userData._overrideGroundMat = null;
    }
    if (wrapper.userData._groundPbrOwnerKey) {
      this.textureManager?.releaseOwner(wrapper.userData._groundPbrOwnerKey);
      wrapper.userData._groundPbrOwnerKey = null;
    }

    if (mesh.userData._baseGroundMat === undefined) {
      mesh.userData._baseGroundMat = mesh.material;
    }

    if (!matDef) {
      mesh.material = mesh.userData._baseGroundMat;
      if (mesh.material && 'wireframe' in mesh.material) {
        mesh.material.wireframe = this._shadingMode === 'wireframe';
      }
      this._needsRender = true;
      return;
    }

    const ownerKey = `pbr-ground:${obj.objectId}:${buildGen}`;
    wrapper.userData._groundPbrOwnerKey = ownerKey;

    buildThreePbrMaterial({
      matDef,
      worldState: this.worldState,
      textureManager: this.textureManager,
      ownerKey,
      wireframe: this._shadingMode === 'wireframe',
      tintVertexColors: false,
    }).then((compiled) => {
      if (this._disposed || wrapper.userData._groundMatBuildGen !== buildGen) {
        disposeCompiledPbrMaterial(compiled);
        return;
      }
      ensureBoxProjectionUv(mesh.geometry);
      if (matDef.maps?.ao) ensureUv1ForAo(mesh.geometry);
      wrapper.userData._overrideGroundMat = compiled;
      mesh.material = compiled;
      this._needsRender = true;
    }).catch(() => {});
  }

  _disposeProcMaterialOverride(wrapper) {
    if (!wrapper?.userData) return;
    if (wrapper.userData._overrideProcMat) {
      disposeCompiledPbrMaterial(wrapper.userData._overrideProcMat);
      wrapper.userData._overrideProcMat = null;
    }
    if (wrapper.userData._procPbrOwnerKey) {
      this.textureManager?.releaseOwner(wrapper.userData._procPbrOwnerKey);
      wrapper.userData._procPbrOwnerKey = null;
    }
  }

  _applyProceduralMaterialOverride(wrapper, obj) {
    if (!wrapper || !obj) return;
    const modelRoot = wrapper.userData?.modelRoot;
    if (!modelRoot) return;
    const meshes = [];
    modelRoot.traverse((node) => {
      if (node.isMesh) meshes.push(node);
    });
    if (meshes.length === 0) return;

    const matDef = obj.materialRef ? resolveMaterialRecord(this.worldState, obj.materialRef) : null;
    const sig = matDef ? computeMaterialDefinitionSignature(matDef) : '__PROC_DEFAULT__';
    if (wrapper.userData._appliedProcMatSig === sig) return;
    wrapper.userData._appliedProcMatSig = sig;
    const buildGen = (wrapper.userData._procMatBuildGen || 0) + 1;
    wrapper.userData._procMatBuildGen = buildGen;

    this._disposeProcMaterialOverride(wrapper);

    for (const mesh of meshes) {
      if (mesh.userData._baseProcMat === undefined) {
        mesh.userData._baseProcMat = mesh.material;
      }
    }

    const isWire = this._shadingMode === 'wireframe';
    if (!matDef) {
      for (const mesh of meshes) {
        if (mesh.userData._baseProcMat !== undefined) {
          mesh.material = mesh.userData._baseProcMat;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            if (m && 'wireframe' in m) m.wireframe = isWire;
          }
        }
      }
      this._needsRender = true;
      return;
    }

    const ownerKey = `pbr-proc:${obj.objectId}:${buildGen}`;
    wrapper.userData._procPbrOwnerKey = ownerKey;
    const baseSample = meshes[0]?.userData._baseProcMat;
    const preserveDouble = Boolean(matDef.doubleSided || baseSample?.side === THREE.DoubleSide);

    buildThreePbrMaterial({
      matDef: { ...matDef, doubleSided: preserveDouble },
      worldState: this.worldState,
      textureManager: this.textureManager,
      ownerKey,
      wireframe: isWire,
      tintVertexColors: false,
    }).then((compiled) => {
      if (this._disposed || wrapper.userData._procMatBuildGen !== buildGen) {
        disposeCompiledPbrMaterial(compiled);
        return;
      }
      for (const mesh of meshes) {
        ensureBoxProjectionUv(mesh.geometry);
        if (matDef.maps?.ao) ensureUv1ForAo(mesh.geometry);
        mesh.material = compiled;
      }
      wrapper.userData._overrideProcMat = compiled;
      this._needsRender = true;
    }).catch(() => {});
  }

  _attachProceduralToWrapper(wrapper, obj, terrainHash) {
    const procGroup = buildGeneratorObject3DCached(obj.generator, obj.edits || [], {
      terrainHash,
      getHeightAt: (x, z) => getHeightAt(x, z, this.worldState, obj.zoneId),
    });
    const isWire = this._shadingMode === 'wireframe';
    procGroup.traverse((node) => {
      node.userData.objectId = wrapper.userData.objectId;
      node.userData.isProcedural = true;
      if (node.isMesh) {
        node.castShadow = !this.isSoftwareGl && obj.type === 'primitive';
        node.receiveShadow = true;
        if (node.material) {
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          for (const mat of mats) {
            if (mat && 'wireframe' in mat) mat.wireframe = isWire;
          }
        }
      }
    });
    wrapper.userData.modelRoot = procGroup;
    wrapper.userData.isProcedural = true;
    wrapper.userData._appliedGroundMatSig = null;
    wrapper.userData._appliedProcMatSig = null;
    wrapper.add(procGroup);
    if (obj.type === 'ground') {
      this._hydrateGroundMaterial(wrapper, obj);
    } else {
      this._applyProceduralMaterialOverride(wrapper, obj);
    }
  }

  syncFromWorldState() {
    this._reconcileCellStreaming();
    this._syncEnvironment();
    this.syncZones();
    this.syncLights();
    this.syncSpawnPoints();
    this.syncTriggers();
    this.syncTerrains();
    this.syncTerrainTileSets();
    this._syncWorldBlueprint();
    const allObjects = this.worldState.getObjects();
    const objects = this.worldState.isStreamingEnabled
      ? allObjects.filter((object) => this.cellStreaming.isLoaded(this.worldState.getObjectAnchorCellKey(object.objectId)))
      : allObjects;
    const assets = this.worldState.getAssets();
    const assetMap = new Map(assets.map((a) => [a.assetId, a]));
    const objectMap = new Map(objects.map((o) => [o.objectId, o]));
    const terrainHash = this._computeTerrainHash();

    for (const [objectId, group] of this.object3DMap.entries()) {
      const obj = objectMap.get(objectId);
      const isContainer = obj && (obj.type === 'group' || obj.type === 'building');
      const isProc = Boolean(obj && (isProceduralType(obj.type) || obj.generator));
      const expectedAssetId = obj && !isContainer && !isProc ? obj.assetId : null;
      const currentBound = group.userData.boundAssetId ?? null;
      const nextProcHash = isProc
        ? getGeneratorCacheKey(obj.generator, obj.edits || [], obj.type === 'path' ? terrainHash : '')
        : null;
      const procChanged = isProc && group.userData._procHash !== nextProcHash;

      if (
        !obj ||
        expectedAssetId !== currentBound ||
        obj.type !== group.userData.entityType ||
        Boolean(group.userData.isProcedural) !== isProc ||
        procChanged
      ) {
        if (this._attachedObjectId === objectId) {
          this.transformControls.detach();
          this._attachedObjectId = null;
        }
        group.removeFromParent();
        this._disposeWrapperMaterialOverrides(group);
        this._disposeProcMaterialOverride(group);
        if (group.userData._overrideGroundMat) {
          disposeCompiledPbrMaterial(group.userData._overrideGroundMat);
          group.userData._overrideGroundMat = null;
        }
        if (group.userData._groundPbrOwnerKey) {
          this.textureManager?.releaseOwner(group.userData._groundPbrOwnerKey);
          group.userData._groundPbrOwnerKey = null;
        }
        if (group.userData.modelRoot) {
          if (group.userData.isProcedural) {
            disposeObjectResources(group.userData.modelRoot);
          } else {
            disposeInstanceOwnedResources(group.userData.modelRoot);
          }
        }
        this.object3DMap.delete(objectId);
      }
    }

    for (const obj of objects) {
      if (!this.object3DMap.has(obj.objectId)) {
        const isContainer = obj.type === 'group' || obj.type === 'building';
        const isProc = isProceduralType(obj.type) || Boolean(obj.generator);
        const wrapper = new THREE.Group();
        wrapper.name = obj.name;
        wrapper.userData.objectId = obj.objectId;
        wrapper.userData.entityType = obj.type || 'object';
        wrapper.userData.isProcedural = isProc;
        wrapper.userData.assetId = isContainer || isProc ? null : obj.assetId;
        wrapper.userData.boundAssetId = wrapper.userData.assetId;
        this.object3DMap.set(obj.objectId, wrapper);

        if (isProc && obj.generator) {
          wrapper.userData._procHash = getGeneratorCacheKey(
            obj.generator,
            obj.edits || [],
            obj.type === 'path' ? terrainHash : ''
          );
          this._attachProceduralToWrapper(wrapper, obj, terrainHash);
        } else if (!isContainer) {
          const asset = assetMap.get(obj.assetId);
          if (asset) {
            this._attachModelToWrapper(wrapper, asset);
          }
        }
      }
    }

    for (const obj of objects) {
      const group = this.object3DMap.get(obj.objectId);
      if (!group) continue;
      const isContainer = obj.type === 'group' || obj.type === 'building';
      const isProc = isProceduralType(obj.type) || Boolean(obj.generator);

      group.name = obj.name;
      group.userData.objectId = obj.objectId;
      group.userData.entityType = obj.type || 'object';
      group.userData.isProcedural = isProc;
      group.userData.assetId = isContainer || isProc ? null : obj.assetId;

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

      if (!isContainer && !isProc) {
        this._applyObjectMaterialOverride(group, obj);
      } else if (obj.type === 'ground') {
        this._hydrateGroundMaterial(group, obj);
      } else if (isProc) {
        this._applyProceduralMaterialOverride(group, obj);
      }
    }

    const usedAssetIds = new Set(
      objects
        .filter((o) => o.type !== 'group' && o.type !== 'building' && !isProceduralType(o.type) && o.assetId)
        .map((o) => o.assetId)
    );
    for (const group of this.worldState.getInstanceGroupsForRendering?.() || []) usedAssetIds.add(group.assetId);
    if (this._activeAiPreview) {
      for (const item of this._activeAiPreview.objects || []) {
        if (item.assetId) usedAssetIds.add(item.assetId);
      }
    }
    for (const [assetId, cached] of this.assetTemplateCache.entries()) {
      if (!usedAssetIds.has(assetId)) {
        if (cached.template) {
          disposeObjectResources(cached.template);
        }
        this.assetTemplateCache.delete(assetId);
        for (const [geometryKey, geometry] of this._foliageGeometryCache) {
          if (geometryKey.startsWith(`${assetId}|`)) {
            geometry.dispose();
            this._foliageGeometryCache.delete(geometryKey);
          }
        }
      }
    }

    this._syncInstancedBatches();
    this.syncCollisions();
    this.syncSelection();
    this.syncRegions();
    this._needsRender = true;
  }

  syncSelection() {
    for (const helper of this.selectionHelpers) {
      this.scene.remove(helper);
      helper.dispose();
    }
    this.selectionHelpers = [];
    this.selectionHelper = null;

    const selection = this.worldState.getSelection();
    const allSelectedGroups = selection
      .map((id) => this.object3DMap.get(id))
      .filter(Boolean);
    const editableSelection = selection.filter((id) => {
      const object = this.worldState.getObject(id);
      return object && object.locked !== true && !this.worldState.isLayerLocked(object.layerId);
    });
    const selectedGroups = editableSelection
      .map((id) => this.object3DMap.get(id))
      .filter(Boolean);

    for (const grp of allSelectedGroups) {
      grp.updateMatrixWorld(true);
      const helper = new THREE.BoxHelper(grp, 0x2f7bff);
      helper.visible = !this._showFlags.gameView;
      this.scene.add(helper);
      this.selectionHelpers.push(helper);
    }
    this.selectionHelper = this.selectionHelpers[0] || null;

    if (selectedGroups.length === 0) {
      this.transformControls.detach();
      this._attachedObjectId = null;
      this._needsRender = true;
      return;
    }

    if (selectedGroups.length === 1) {
      this._attachedObjectId = editableSelection[0];
      if (this._toolMode === 'select') {
        this.transformControls.detach();
      } else {
        this.transformControls.attach(selectedGroups[0]);
      }
      if (this._gizmoHelper) this._gizmoHelper.visible = !this._showFlags.gameView;
      this._needsRender = true;
      return;
    }

    const centroid = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    for (const grp of selectedGroups) {
      grp.getWorldPosition(tmp);
      centroid.add(this.toWorldPosition(tmp));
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
    if (this._gizmoHelper) this._gizmoHelper.visible = !this._showFlags.gameView;
    this._needsRender = true;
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
      isInstanced: Boolean(group?.userData?.instanced),
    };
  }

  async waitForObjectLoaded(objectId, timeoutMs = 15000) {
    const start = performance.now();
    const getLoadedStats = () => {
      const group = this.object3DMap.get(objectId);
      const modelRoot = group?.userData?.modelRoot;
      if (modelRoot && !modelRoot.userData?.isPlaceholder) {
        return this.getObjectGeometryStats(objectId);
      }
      return null;
    };
    while (performance.now() - start < timeoutMs) {
      const stats = getLoadedStats();
      if (stats) return stats;
      await new Promise((r) => setTimeout(r, 30));
    }
    // The load promise can settle between the final timer wakeup and deadline check.
    const finalStats = getLoadedStats();
    if (finalStats) return finalStats;
    const object = this.worldState.getObject(objectId);
    const group = this.object3DMap.get(objectId);
    const modelRoot = group?.userData?.modelRoot;
    const cached = object?.assetId ? this.assetTemplateCache.get(object.assetId) : null;
    const state = modelRoot?.userData?.isErrorPlaceholder
      ? 'error-placeholder'
      : modelRoot?.userData?.isPlaceholder
        ? 'loading-placeholder'
        : modelRoot
          ? 'loaded-model'
          : 'missing-model-root';
    throw new Error(
      `Hết thời gian chờ model cho "${objectId}" tải xong ` +
      `(asset=${object?.assetId || 'missing'}, state=${state}, cache=${cached ? (cached.template ? 'loaded' : 'pending') : 'missing'}).`
    );
  }

  getSceneStats() {
    const inst = this.getInstancedStats();
    return {
      trackedObjectCount: this.object3DMap.size,
      cachedAssetTemplates: this.assetTemplateCache.size,
      instancedMeshCount: inst.instancedMeshCount,
      instancedInstanceCount: inst.instancedInstanceCount,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      loadedCellCount: this.cellStreaming.loaded.size,
      totalCellCount: this.worldState.getWorldCellKeys().length,
      streamElapsedMs: this._lastStreamStats.elapsedMs || 0,
      memoryBudgetMB: this.worldState.getWorldSettings().memoryBudgetMB || 512,
      renderOrigin: [...this.renderOrigin],
    };
  }

  dispose() {
    this._disposed = true;
    while (this.blueprintRoot?.children.length > 0) {
      const feature = this.blueprintRoot.children[0];
      this.blueprintRoot.remove(feature);
      feature.geometry?.dispose?.();
      if (Array.isArray(feature.material)) feature.material.forEach((material) => material.dispose?.());
      else feature.material?.dispose?.();
    }
    this._foliageBuildWorker?.terminate();
    this._foliageBuildWorker = null;
    this._foliageBuildPending.clear();
    if (this._selectedInstanceHelper) {
      this.instancedRoot.remove(this._selectedInstanceHelper);
      this._selectedInstanceHelper.geometry.dispose();
      this._selectedInstanceHelper.material.dispose();
      this._selectedInstanceHelper = null;
    }
    if (this._animFrameId !== null) cancelAnimationFrame(this._animFrameId);
    if (this._unsubWorld) this._unsubWorld();
    if (this._resizeObserver) this._resizeObserver.disconnect();
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this._onPointerDownCapture, true);
    dom.removeEventListener('pointerdown', this._onPointerDown);
    dom.removeEventListener('dblclick', this._onRegionDoubleClick);
    dom.removeEventListener('wheel', this._onWheelCapture, true);
    dom.removeEventListener('contextmenu', this._onContextMenu);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('keydown', this._onKeyDownFly);
    window.removeEventListener('keyup', this._onKeyUpFly);
    window.removeEventListener('blur', this._onWindowBlur);
    dom.removeEventListener('pointerdown', this._onBrushPointerDown, true);
    dom.removeEventListener('pointermove', this._onBrushPointerMove);
    window.removeEventListener('pointerup', this._onBrushPointerUp);
    dom.removeEventListener('pointerdown', this._onFoliagePointerDown);
    window.removeEventListener('pointermove', this._onFoliagePointerMove);
    window.removeEventListener('pointerup', this._onFoliagePointerUp);

    this.clearAiPreview();
    this.clearDropGhost();
    this._clearInstancedBatchMaterials();
    for (const grp of this.object3DMap.values()) {
      this._disposeWrapperMaterialOverrides(grp);
      if (grp.userData?._overrideGroundMat) {
        disposeCompiledPbrMaterial(grp.userData._overrideGroundMat);
        grp.userData._overrideGroundMat = null;
      }
    }
    for (const target of this.terrainMeshMap.values()) {
      this._disposeTerrainTargetGeometry(target);
    }
    for (const mesh of this.terrainTileMeshMap.values()) {
      this._disposeTerrainMeshBlendResources(mesh);
    }
    clearGeneratorCache();
    for (const [, cached] of this.assetTemplateCache.entries()) {
      if (cached.template) disposeObjectResources(cached.template);
    }
    for (const material of this._foliageMaterials.values()) material.dispose();
    this._foliageMaterials.clear();
    for (const geometry of this._foliageGeometryCache.values()) geometry.dispose();
    this._foliageGeometryCache.clear();
    this.assetTemplateCache.clear();
    for (const [, bundle] of this.runtimeAssetBundles.entries()) {
      revokeBundle(bundle);
    }
    this.runtimeAssetBundles.clear();
    for (const [, url] of this.sharedResourceBlobUrls.entries()) {
      URL.revokeObjectURL(url);
    }
    this.sharedResourceBlobUrls.clear();
    this._aiGhostMaterial.dispose();
    if (this._brazierGlowTexture) {
      this._brazierGlowTexture.dispose();
      this._brazierGlowTexture = null;
    }
    for (const entry of this.lightEntryMap.values()) {
      entry.glowSprite?.material?.dispose?.();
      if (Array.isArray(entry.fireSprites)) entry.fireSprites.forEach((sp) => sp.material?.dispose?.());
      entry.helper?.dispose?.();
      entry.light?.dispose?.();
    }
    this.lightEntryMap.clear();
    this.textureManager?.dispose();
    this.environmentRenderer?.dispose();
    this._aiFallbackBoxGeo.dispose();
    if (this.celestialArcRoot) {
      this.scene.remove(this.celestialArcRoot);
      this._sunArcLine?.geometry?.dispose?.();
      this._sunArcLine?.material?.dispose?.();
      this._moonArcLine?.geometry?.dispose?.();
      this._moonArcLine?.material?.dispose?.();
      this._sunArcHandle?.geometry?.dispose?.();
      this._sunArcHandle?.material?.dispose?.();
      this._moonArcHandle?.material?.dispose?.();
    }
    this.transformControls.dispose();
    this.orbitControls.dispose();
    this.renderer.dispose();
  }
}
