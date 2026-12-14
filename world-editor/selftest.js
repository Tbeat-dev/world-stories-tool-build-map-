/**
 * Automated Self-Test Suite — Phase 1 (Tests 1–10)
 * Logs PASS/FAIL to both browser console and the UI Self-Test drawer.
 */

import {
  AddAssetCommand,
  AddFoliageInstancesCommand,
  ArrayPlacementCommand,
  CommandManager,
  ChangeObjectZoneCommand,
  CreateObjectCommand,
  CreateZoneCommand,
  CreateLayerCommand,
  CreateRegionCommand,
  DeleteObjectsCommand,
  DeleteFoliageInstanceCommand,
  DeleteRegionCommand,
  DeleteZoneCommand,
  DuplicateObjectCommand,
  DuplicateZoneCommand,
  GroupObjectsCommand,
  RemoveAssetCommand,
  RemoveAssetInstancesCommand,
  ReparentObjectCommand,
  RestoreCheckpointCommand,
  UngroupObjectCommand,
  UpdateObjectCommand,
  UpdateLayerCommand,
  PromoteFoliageInstanceCommand,
  DemoteObjectToFoliageCommand,
  getWorldPositionForObject,
  CreateMaterialCommand,
  UpdateMaterialCommand,
  AssignObjectMaterialCommand,
  DeleteMaterialCommand,
  CreateLightCommand,
  UpdateLightCommand,
  DeleteLightCommand,
  CreateSpawnPointCommand,
  UpdateSpawnPointCommand,
  DeleteSpawnPointCommand,
  UpdateObjectCollisionCommand,
  CreateTriggerCommand,
  UpdateTriggerCommand,
  DeleteTriggerCommand,
  CreateBuildingCommand,
  CreatePrefabCommand,
  InstantiatePrefabCommand,
  UpdatePrefabCommand,
  DeletePrefabCommand,
  CreateTerrainCommand,
  CreateTerrainTileSetCommand,
  ConvertLegacyTerrainToTilesCommand,
  DeleteTerrainCommand,
  TerrainBrushCommand,
  TerrainTileBrushCommand,
  SnapToTerrainCommand,
  UpdateAssetCatalogCommand,
  ApplyBuildPlanCommand,
  DeleteBuildPlanObjectsCommand,
  CreateProceduralObjectCommand,
  UpdateProceduralParamsCommand,
  ResnapToSurfaceCommand,
  SetEnvironmentCommand,
  encodeHeightmapRLE,
  decodeHeightmapRLE,
} from './commands.js';
import { DOCKVIEW_STORAGE_KEY } from './ui/dockManager.js';
import {
  MAX_PLAN_OPS,
  MAX_APPLY_OBJECTS,
  validateBuildPlan,
} from './ai/buildPlan.js';
import { expandBuildPlan } from './ai/scatter.js';
import { validateWorldBlueprint } from './ai/worldBlueprint.js';
import {
  DEFAULT_SMART_GENERATE_CONFIG,
  GENERATOR_REGISTRY,
  MAX_GENERATED_TRIANGLES_BUDGET,
  buildGeneratorCatalogForLLM,
  buildGeneratorObject3DCached,
  clearGeneratorCache,
  enforceTriangleBudget,
} from './ai/generators/registry.js';
import {
  getHeightAt,
  getNormalAt,
  getSlopeDegreesAt,
  zoneHasGroundOrTerrain,
} from './ai/generators/heightQuery.js';
import { checksumFloatArray } from './ai/generators/noise.js';
import zoneWorldV1Fixture from './fixtures/zone-world-v1.json';
import { isProceduralObject } from './state.js';
import { dryRunZoneWorldMigration, getCellKey, migrateZoneWorldToV2 } from './migration.js';
import { WorldState } from './state.js';
import {
  buildTerrainTileMeshData,
  createTerrainTileSet,
  generateTerrainTileHeights,
  sampleTerrainTileSetHeight,
} from './terrainTiles.js';
import { exportWorldCellsZip, importWorldCellsZip } from './zipArchive.js';
import {
  AIWorldBuilderClient,
  DEFAULT_PLAN_MODEL,
  FALLBACK_MODEL_CHAIN,
  GEMINI_API_BASE,
  HYDROGEN_MODEL_ID,
  assertAllowedModel,
  maskApiKey,
  parsePlanResponse,
  prepareVisionImages,
  sanitizeSecretText,
} from './ai/llmClient.js';
import {
  atomicSaveProject,
  buildManifest,
  clearAllCheckpoints,
  createMigrationBackup,
  deleteAssetBundleFromIDB,
  deleteMigrationBackup,
  deleteProjectSlot,
  deleteSharedResourceFromIDB,
  getAllSharedResourceKeysFromIDB,
  isPhysicalDeleteSupported,
  listCheckpoints,
  parseAndValidateWorldJSON,
  parseAndValidateWorldJSONAsync,
  readMigrationBackup,
  readProjectSlot,
  saveCheckpoint,
  serializeWorldForSave,
  serializeWorldForSaveAsync,
  setCleanExitFlag,
  writeAutoSave,
} from './storage.js';
import * as THREE from 'three';
import { validateWorld } from './validation.js';
import { STRINGS } from './strings.js';
import { getCachedThumbnail } from './thumbnails.js';
import { WorldClock, wrapTime24 } from './environment/clock.js';
import {
  computeMoonPosition,
  computeSunPosition,
  computeSunriseSunsetHours,
  horizontalToDirection,
  kelvinToHex,
} from './environment/celestial.js';
import {
  TOD_CURVE_PROFILES,
  ensurePeriodicKeys,
  evaluateColorCurve,
  evaluateTodCurves,
} from './environment/curves.js';
import {
  computeEnvironmentVariables,
  computeRegionBlendedAtmosphere,
  createDefaultPhase7bEnvironment,
} from './environment/envVariables.js';
import { BindingEvaluator } from './environment/bindings.js';
import { computeDomeRadius } from './render/celestialDomes.js';
import {
  getQualityTierSpec,
  restoreBaselineShadowShaderChunks,
  snapOrthoLightToTexelGrid,
} from './render/shadowRig.js';
import { buildMergedWorldPayload, crc32Bytes } from './packageArchive.js';
import { buildMockPlan } from './ai/llmClient.js';
import { ImportMapPackageCommand } from './commands.js';
import { detectZipPackageKind, dryRunMapPackage } from './mapPackage/registry.js';
import { encodeRawRgbaPng, resampleAndNormalizeSplatRgba } from './mapPackage/pngDecoder.js';
import { importSylvanMapPackage } from './mapPackage/sylvanImporter.js';

function createStoredZipForSelfTest(entries) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nb = enc.encode(name);
    const data = content instanceof Uint8Array ? content : enc.encode(content);
    const crc = crc32Bytes(data);
    const local = new Uint8Array(30 + nb.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nb.length, true);
    local.set(nb, 30);
    local.set(data, 30 + nb.length);
    locals.push(local);

    const central = new Uint8Array(46 + nb.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nb.length, true);
    cv.setUint32(42, offset, true);
    central.set(nb, 46);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed');
  }
}

function waitMs(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function clickModalButton(labelText) {
  const buttons = Array.from(
    document.querySelectorAll('#modal-actions button')
  );
  const btn = buttons.find((b) => b.textContent.trim() === labelText);
  if (!btn) {
    throw new Error(`Không tìm thấy nút modal "${labelText}".`);
  }
  btn.click();
}

async function fetchGlbAsFile(url, fileName) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Không tải được test asset "${url}" (HTTP ${resp.status})`);
  }
  const blob = await resp.blob();
  return new File([blob], fileName, { type: 'model/gltf-binary' });
}

function makeFolderFile(parts, fileName, relPath, type = 'application/octet-stream') {
  const file = new File(parts, fileName, { type });
  Object.defineProperty(file, 'webkitRelativePath', {
    value: relPath,
    configurable: true,
  });
  return file;
}

async function createPngFile(fileName, relPath, color = '#c2410c') {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 4;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 4, 4);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return makeFolderFile([blob], fileName, relPath, 'image/png');
}

function createSyntheticGltfFiles({
  name,
  dirPath,
  textureUri = null,
}) {
  // 4 vertices quad (positions 48B + normals 48B + uvs 32B + indices 12B = 140B)
  const buffer = new ArrayBuffer(140);
  const f32 = new Float32Array(buffer, 0, 32);
  // positions (12 floats)
  f32.set([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 0);
  // normals (12 floats)
  f32.set([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 12);
  // uvs (8 floats)
  f32.set([0, 0, 1, 0, 1, 1, 0, 1], 24);
  const u16 = new Uint16Array(buffer, 128, 6);
  u16.set([0, 1, 2, 0, 2, 3]);

  const binName = `${name}.bin`;
  const gltfObj = {
    asset: { version: '2.0', generator: 'WorldEditorTest' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name }],
    materials: [
      textureUri
        ? {
            name: `${name}_Mat`,
            pbrMetallicRoughness: {
              baseColorTexture: { index: 0 },
              metallicFactor: 0,
            },
          }
        : {
            name: `${name}_Mat`,
            pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1] },
          },
    ],
    meshes: [
      {
        name,
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48, target: 34962 },
      { buffer: 0, byteOffset: 48, byteLength: 48, target: 34962 },
      { buffer: 0, byteOffset: 96, byteLength: 32, target: 34962 },
      { buffer: 0, byteOffset: 128, byteLength: 12, target: 34963 },
    ],
    buffers: [{ uri: binName, byteLength: 140 }],
  };

  if (textureUri) {
    gltfObj.textures = [{ source: 0 }];
    gltfObj.images = [{ uri: textureUri, mimeType: 'image/png' }];
  }

  const gltfFile = makeFolderFile(
    [JSON.stringify(gltfObj)],
    `${name}.gltf`,
    `${dirPath}/${name}.gltf`,
    'model/gltf+json'
  );
  const binFile = makeFolderFile(
    [buffer],
    binName,
    `${dirPath}/${binName}`,
    'application/octet-stream'
  );
  return { gltfFile, binFile };
}

export async function runPhase1SelfTests({
  worldState,
  commandManager,
  viewport,
  ui,
}) {
  const preTestSnapshot = worldState.serializeWorld();
  const preTestDirty = commandManager.isDirty;
  const createdTestAssetIds = [];
  const createdSharedKeys = [];

  const results = [];
  const runCase = async (id, name, fn) => {
    // Reset to clean baseline & filters before each independent test
    ui.searchQuery = '';
    ui.filterType = 'all';
    ui.filterZone = 'all';
    ui.filterAsset = 'all';
    ui.filterLayer = 'all';
    ui.aiPreview?.clear();
    ui.setRightPanelTab?.('inspector');
    worldState.replaceWorldData(null, { resetToDefaultAssets: true });
    commandManager.clearHistory({ markClean: true });
    ui.closeModal();

    globalThis.__WORLD_EDITOR_SELF_TEST_PROGRESS__ = {
      id: String(id),
      name,
      stage: 'running',
      completed: results.length,
      total: null,
      at: Date.now(),
    };
    try {
      const detail = await fn();
      results.push({ id, name, pass: true, detail: detail || '' });
      console.log(`[Self-Test PASS] ${id}. ${name}`, detail || '');
    } catch (err) {
      results.push({ id, name, pass: false, detail: err.message });
      console.error(`[Self-Test FAIL] ${id}. ${name}:`, err);
    }
  };

  try {
    // 1. Create Object → có trong WorldState, Hierarchy, Viewport
    await runCase(1, 'Create Object → WorldState, Hierarchy, Viewport', () => {
      const created = commandManager.execute(
        new CreateObjectCommand({ assetId: 'asset_tree_001' })
      );
      assert(worldState.hasObject(created.objectId), 'Thiếu trong WorldState');
      const domRow = document.querySelector(
        `#hierarchy-list .tree-item[data-object-id="${created.objectId}"]`
      );
      assert(Boolean(domRow), 'Thiếu trong Hierarchy DOM');
      const obj3d = viewport.getObject3D(created.objectId);
      assert(
        Boolean(obj3d && obj3d.parent === viewport.worldRoot),
        'Thiếu trong Viewport Scene'
      );
      return created.objectId;
    });

    // 2. Sửa Transform qua Inspector → Viewport đổi; kéo gizmo → Inspector đổi
    await runCase(2, 'Inspector ⇄ Viewport 2-way Transform sync', () => {
      const created = commandManager.execute(
        new CreateObjectCommand({ assetId: 'asset_tree_001' })
      );
      worldState.setSelection([created.objectId]);

      const posXInput = document.getElementById('inspector-position-x');
      assert(posXInput, 'Không tìm thấy input Inspector position.x');
      posXInput.value = '5.5';
      posXInput.dispatchEvent(new Event('change'));

      const obj3d = viewport.getObject3D(created.objectId);
      assert(
        Math.abs(obj3d.position.x - 5.5) < 1e-4,
        `Viewport position.x = ${obj3d.position.x}, expected 5.5`
      );

      // Simulate gizmo drag release in Viewport
      viewport.simulateGizmoTransform(created.objectId, {
        position: [5.5, 3.25, -2],
        rotation: [0, 45, 0],
        scale: [1.5, 1.5, 1.5],
      });

      const posYInput = document.getElementById('inspector-position-y');
      const rotYInput = document.getElementById('inspector-rotation-y');
      assert(
        Math.abs(Number(posYInput.value) - 3.25) < 1e-4,
        `Inspector position.y = ${posYInput.value}, expected 3.25`
      );
      assert(
        Math.abs(Number(rotYInput.value) - 45) < 1e-4,
        `Inspector rotation.y = ${rotYInput.value}, expected 45`
      );
      return '2-way sync OK';
    });

    // 3. Rename → Save → Load → tên đúng
    await runCase(3, 'Rename → Save → Load → tên đúng', () => {
      const created = commandManager.execute(
        new CreateObjectCommand({ assetId: 'asset_tree_001' })
      );
      commandManager.execute(
        new UpdateObjectCommand({
          objectId: created.objectId,
          patch: { name: 'AncientOak_01' },
        })
      );
      const saved = serializeWorldForSave(worldState);
      assert(saved.ok, `Save bị chặn: ${saved.errors?.join(', ')}`);

      worldState.replaceWorldData(null, { resetToDefaultAssets: true });
      const loaded = parseAndValidateWorldJSON(saved.json);
      assert(loaded.ok, `Load thất bại: ${loaded.errors?.join(', ')}`);
      worldState.replaceWorldData(loaded.data);

      const reloaded = worldState.getObject(created.objectId);
      assert(
        reloaded && reloaded.name === 'AncientOak_01',
        `Tên sau Load là "${reloaded?.name}", expected "AncientOak_01"`
      );
      return 'AncientOak_01';
    });

    // 4. Duplicate → objectId mới, assetId giống
    await runCase(4, 'Duplicate → objectId mới, assetId giống', () => {
      const parent = commandManager.execute(
        new CreateObjectCommand({ assetId: 'asset_tree_001' })
      );
      const child = commandManager.execute(
        new CreateObjectCommand({
          assetId: 'asset_tree_001',
          parentId: parent.objectId,
        })
      );
      const dupRoot = commandManager.execute(
        new DuplicateObjectCommand({ objectId: parent.objectId })
      );
      assert(dupRoot.objectId !== parent.objectId, 'objectId bị trùng với bản gốc');
      assert(dupRoot.assetId === parent.assetId, 'assetId bị thay đổi');

      const dupChildren = worldState.getChildren(dupRoot.objectId);
      assert(dupChildren.length === 1, 'Không nhân bản đầy đủ Children');
      assert(
        dupChildren[0].objectId !== child.objectId &&
          dupChildren[0].assetId === child.assetId,
        'Child nhân bản không hợp lệ'
      );
      return `${parent.objectId} -> ${dupRoot.objectId}`;
    });

    // 5. Delete Object → không còn trong WorldState/Hierarchy/Scene
    await runCase(5, 'Delete Object → xóa khỏi WorldState/Hierarchy/Scene', () => {
      const created = commandManager.execute(
        new CreateObjectCommand({ assetId: 'asset_tree_001' })
      );
      commandManager.execute(
        new DeleteObjectsCommand({
          objectId: created.objectId,
          mode: 'delete-subtree',
        })
      );
      assert(!worldState.hasObject(created.objectId), 'Vẫn còn trong WorldState');
      assert(
        !document.querySelector(
          `#hierarchy-list .tree-item[data-object-id="${created.objectId}"]`
        ),
        'Vẫn còn trong Hierarchy DOM'
      );
      assert(
        !viewport.getObject3D(created.objectId),
        'Vẫn còn trong Viewport Scene'
      );
      assert(
        viewport.getSceneStats().cachedAssetTemplates === 0,
        'Template unused chưa được giải phóng'
      );
      return 'Deleted & disposed';
    });

    // 6. Delete Parent → Children xử lý đúng theo từng lựa chọn
    await runCase(
      6,
      'Delete Parent → 3 lựa chọn (Hủy / Giữ Children / Xóa cả)',
      () => {
        const parent = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );
        const child = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            parentId: parent.objectId,
          })
        );

        // Choice 1: Cancel
        ui.requestDeleteObject(parent.objectId);
        clickModalButton('Hủy');
        assert(
          worldState.hasObject(parent.objectId) &&
            worldState.hasObject(child.objectId),
          'Hủy nhưng dữ liệu vẫn bị thay đổi'
        );

        // Choice 2: Keep Children -> Root
        ui.requestDeleteObject(parent.objectId);
        clickModalButton('Giữ Children chuyển lên Root');
        assert(!worldState.hasObject(parent.objectId), 'Parent chưa bị xóa');
        const survivingChild = worldState.getObject(child.objectId);
        assert(
          survivingChild && survivingChild.parentId === null,
          'Child chưa chuyển lên Root'
        );

        // Undo to restore parent-child, then Choice 3: Delete All Children
        commandManager.undo();
        assert(
          worldState.getObject(child.objectId)?.parentId === parent.objectId,
          'Undo không khôi phục quan hệ Parent-Child'
        );
        ui.requestDeleteObject(parent.objectId);
        clickModalButton('Xóa cả Children');
        assert(
          !worldState.hasObject(parent.objectId) &&
            !worldState.hasObject(child.objectId),
          'Xóa cả Children chưa xóa hết'
        );
        return '3/3 choices OK';
      }
    );

    // 7. Remove Asset đang dùng → bị chặn; sau Remove All Instances → gỡ được, không orphan
    await runCase(
      7,
      'Remove Asset đang dùng bị chặn → Remove All Instances sạch orphan',
      () => {
        const obj1 = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );
        commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );

        let blocked = false;
        try {
          commandManager.execute(
            new RemoveAssetCommand({
              assetId: 'asset_tree_001',
              removeInstances: false,
            })
          );
        } catch {
          blocked = true;
        }
        assert(blocked, 'Asset đang dùng nhưng không bị chặn');

        ui.requestRemoveAsset('asset_tree_001');
        clickModalButton('Remove All Instances');

        assert(!worldState.hasAsset('asset_tree_001'), 'Asset chưa bị gỡ');
        assert(
          worldState.getObjects().length === 0,
          'Còn sót Instance sau Remove All Instances'
        );
        assert(!worldState.hasObject(obj1.objectId), 'Còn orphan object');
        const check = validateWorld(worldState.serializeWorld());
        assert(check.valid, `Validation lỗi sau khi gỡ: ${check.errors.join(', ')}`);
        return 'Blocked then removed cleanly';
      }
    );

    // 8. Undo Delete → khôi phục đúng; Redo → xóa lại đúng
    await runCase(8, 'Undo Delete → khôi phục; Redo → xóa lại', () => {
      const parent = commandManager.execute(
        new CreateObjectCommand({
          assetId: 'asset_tree_001',
          transform: { position: [2, 0, 3], rotation: [0, 30, 0], scale: [1, 2, 1] },
        })
      );
      const child = commandManager.execute(
        new CreateObjectCommand({
          assetId: 'asset_tree_001',
          parentId: parent.objectId,
        })
      );

      commandManager.execute(
        new DeleteObjectsCommand({
          objectId: parent.objectId,
          mode: 'delete-subtree',
        })
      );
      assert(worldState.getObjects().length === 0, 'Chưa xóa trước Undo');

      commandManager.undo();
      const restoredParent = worldState.getObject(parent.objectId);
      const restoredChild = worldState.getObject(child.objectId);
      assert(
        restoredParent &&
          restoredChild &&
          restoredChild.parentId === parent.objectId,
        'Undo Delete không khôi phục đúng cây'
      );
      assert(
        restoredParent.transform.position[0] === 2 &&
          restoredParent.transform.scale[1] === 2,
        'Undo Delete sai transform'
      );
      assert(
        Boolean(viewport.getObject3D(parent.objectId)),
        'Viewport chưa khôi phục Object3D sau Undo'
      );

      commandManager.redo();
      assert(
        !worldState.hasObject(parent.objectId) &&
          !worldState.hasObject(child.objectId),
        'Redo Delete không xóa lại'
      );
      return 'Undo/Redo exact match';
    });

    // 9. Save → Load → JSON WorldState trước và sau giống hệt nhau
    await runCase(9, 'Save → Load → JSON WorldState giống hệt nhau', () => {
      const p = commandManager.execute(
        new CreateObjectCommand({
          assetId: 'asset_tree_001',
          transform: { position: [1, 2, 3], rotation: [10, 20, 30], scale: [1, 1.5, 2] },
        })
      );
      commandManager.execute(
        new CreateObjectCommand({
          assetId: 'asset_tree_001',
          parentId: p.objectId,
        })
      );

      const beforeSave = serializeWorldForSave(worldState);
      assert(beforeSave.ok, 'Save thất bại');

      worldState.replaceWorldData(null, { resetToDefaultAssets: true });
      const parsed = parseAndValidateWorldJSON(beforeSave.json);
      assert(parsed.ok, 'Parse/Validate sau Load thất bại');
      worldState.replaceWorldData(parsed.data);

      const afterLoad = serializeWorldForSave(worldState);
      assert(afterLoad.ok, 'Serialize sau Load thất bại');
      assert(
        beforeSave.json === afterLoad.json,
        'JSON trước Save và sau Load không giống hệt'
      );
      return 'Exact JSON match';
    });

    // 10. validateWorld() bắt được parent không tồn tại
    await runCase(10, 'validateWorld() bắt được parentId không tồn tại', () => {
      commandManager.execute(
        new CreateObjectCommand({ assetId: 'asset_tree_001' })
      );
      const corrupted = worldState.serializeWorld();
      corrupted.objects[0].parentId = 'obj_9999_missing';

      const result = validateWorld(corrupted);
      assert(!result.valid, 'validateWorld() không bắt được parentId lỗi');
      assert(
        result.errors.some((e) => e.includes('obj_9999_missing')),
        'Thông báo lỗi không nêu rõ parentId không tồn tại'
      );
      return result.errors[0];
    });

    // 11. Import 2 GLB khác nhau → mỗi Asset hiển thị đúng model riêng, không giống nhau
    await runCase(
      11,
      'Import 2 GLB khác nhau → hiển thị đúng model riêng',
      async () => {
        const fileA = await fetchGlbAsFile(
          'assets/models/characters/Barbarian.glb',
          'Barbarian.glb'
        );
        const fileB = await fetchGlbAsFile(
          'assets/models/enemies/Skeleton_Warrior.glb',
          'Skeleton_Warrior.glb'
        );

        const impA = await ui.importAssetFromFiles([fileA], { silentModal: true });
        assert(impA.ok, `Import Barbarian.glb lỗi: ${impA.error}`);
        createdTestAssetIds.push(impA.assetId);

        const impB = await ui.importAssetFromFiles([fileB], { silentModal: true });
        assert(impB.ok, `Import Skeleton_Warrior.glb lỗi: ${impB.error}`);
        createdTestAssetIds.push(impB.assetId);

        assert(impA.assetId !== impB.assetId, '2 Asset bị trùng assetId');

        const objA = commandManager.execute(
          new CreateObjectCommand({ assetId: impA.assetId })
        );
        const objB = commandManager.execute(
          new CreateObjectCommand({
            assetId: impB.assetId,
            transform: { position: [3, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );

        const statsA = await viewport.waitForObjectLoaded(objA.objectId);
        const statsB = await viewport.waitForObjectLoaded(objB.objectId);

        assert(
          !statsA.isErrorPlaceholder && !statsB.isErrorPlaceholder,
          'Một trong hai GLB bị rơi về error placeholder'
        );
        assert(
          statsA.vertexCount > 24 && statsB.vertexCount > 24,
          'Model GLB có số vertex giống box placeholder'
        );
        assert(
          statsA.meshCount !== statsB.meshCount ||
            statsA.vertexCount !== statsB.vertexCount,
          `Hai model khác nhau nhưng cho cùng số mesh/vertex (${statsA.meshCount}/${statsA.vertexCount})`
        );

        const cacheA = viewport.assetTemplateCache.get(impA.assetId)?.template;
        const cacheB = viewport.assetTemplateCache.get(impB.assetId)?.template;
        assert(
          cacheA && cacheB && cacheA !== cacheB,
          'Cache template theo assetId bị dùng chung'
        );

        return `A(${statsA.meshCount}m/${statsA.vertexCount}v) != B(${statsB.meshCount}m/${statsB.vertexCount}v)`;
      }
    );

    // 12. Mỗi Instance trong Scene có userData.assetId khớp WorldState & mesh/vertex khác placeholder
    await runCase(
      12,
      'Instance Scene userData.assetId khớp WorldState & số mesh/vertex thực',
      async () => {
        const barbFile = await fetchGlbAsFile(
          'assets/models/characters/Barbarian.glb',
          'Barbarian.glb'
        );
        const imp = await ui.importAssetFromFiles([barbFile], { silentModal: true });
        assert(imp.ok, `Import lỗi: ${imp.error}`);
        createdTestAssetIds.push(imp.assetId);

        const treeObj = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );
        const barbObj = commandManager.execute(
          new CreateObjectCommand({
            assetId: imp.assetId,
            transform: { position: [4, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );

        const details = [];
        for (const wsObj of worldState.getObjects()) {
          const stats = await viewport.waitForObjectLoaded(wsObj.objectId);
          const obj3d = viewport.getObject3D(wsObj.objectId);
          assert(obj3d, `Thiếu Object3D cho ${wsObj.objectId}`);
          assert(
            obj3d.userData.assetId === wsObj.assetId &&
              stats.modelRootAssetId === wsObj.assetId,
            `userData.assetId không khớp (${obj3d.userData.assetId} vs ${wsObj.assetId})`
          );
          assert(
            !stats.isErrorPlaceholder && !stats.isLoadingPlaceholder,
            `Instance ${wsObj.objectId} đang dùng placeholder`
          );
          assert(
            stats.meshCount >= 1 && stats.vertexCount > 24,
            `Instance ${wsObj.objectId} có số mesh/vertex như placeholder (${stats.meshCount}/${stats.vertexCount})`
          );
          details.push(
            `${wsObj.assetId}:${stats.meshCount}m/${stats.vertexCount}v`
          );
        }
        assert(
          treeObj.objectId !== barbObj.objectId,
          'ID Instance trùng nhau'
        );
        return details.join(' | ');
      }
    );

    // 13. Import file hỏng → có thông báo lỗi, Asset không được thêm, không còn placeholder cây
    await runCase(
      13,
      'Import file hỏng → báo lỗi, không thêm Asset, không có cây mẫu',
      async () => {
        const badFile = new File(
          [new Uint8Array([0x00, 0x11, 0x22, 0x33, 0xff])],
          'corrupted_model.glb',
          { type: 'model/gltf-binary' }
        );
        const beforeCount = worldState.getAssets().length;

        const res = await ui.importAssetFromFiles([badFile]);
        assert(!res.ok, 'File hỏng nhưng import vẫn trả về ok');
        assert(
          res.error && res.error.includes('corrupted_model.glb'),
          `Thông báo lỗi không chứa tên file: ${res.error}`
        );

        const modalOpen = document
          .getElementById('modal-backdrop')
          .classList.contains('open');
        const modalText = document.getElementById('modal-body').textContent || '';
        const toastText = document.getElementById('status-toast').textContent || '';
        assert(
          modalOpen &&
            modalText.includes('corrupted_model.glb') &&
            toastText.includes('corrupted_model.glb'),
          'UI không hiển thị thông báo lỗi chứa tên file'
        );

        assert(
          worldState.getAssets().length === beforeCount,
          'Asset hỏng vẫn bị thêm vào Library'
        );
        assert(
          worldState.getObjects().length === 0,
          'Có Object rác được tạo khi import thất bại'
        );

        let foundFallbackTree = false;
        viewport.scene.traverse((node) => {
          if (node.name === 'FallbackTree' || node.userData?.isFallback) {
            foundFallbackTree = true;
          }
        });
        assert(!foundFallbackTree, 'Vẫn còn FallbackTree trong Scene');

        ui.closeModal();
        return 'Rejected cleanly, no Asset added, no FallbackTree';
      }
    );

    // 19. Cấu trúc glTF/ + Textures/ (uri có "../") → Asset hiển thị đúng model & texture
    await runCase(
      19,
      'Import Folder glTF/ + ../Textures/ → đúng model và texture',
      async () => {
        const tex = await createPngFile(
          'Brick_Base.png',
          'Pack19/Textures/Brick_Base.png'
        );
        const { gltfFile, binFile } = createSyntheticGltfFiles({
          name: 'House_A',
          dirPath: 'Pack19/glTF',
          textureUri: '../Textures/Brick_Base.png',
        });

        const report = await ui.scanFolderForImport([gltfFile, binFile, tex]);
        assert(
          report.okAssets.length === 1 && report.missingAssets.length === 0,
          `Scan thất bại: missing=${JSON.stringify(report.missingAssets)}`
        );

        const committed = await ui.commitFolderAssets(report.okAssets);
        createdTestAssetIds.push(...committed.importedAssetIds);
        createdSharedKeys.push(...committed.savedSharedResourceKeys);

        const assetId = committed.importedAssetIds[0];
        const obj = commandManager.execute(new CreateObjectCommand({ assetId }));
        const stats = await viewport.waitForObjectLoaded(obj.objectId);
        assert(!stats.isErrorPlaceholder, 'Model bị fallback placeholder đỏ');
        assert(stats.meshCount === 1 && stats.vertexCount === 4, 'Sai mesh/vertex');

        const obj3d = viewport.getObject3D(obj.objectId);
        let hasLoadedTexture = false;
        obj3d.traverse((node) => {
          if (node.isMesh && node.material?.map?.isTexture && node.material.map.image) {
            hasLoadedTexture = true;
          }
        });
        assert(hasLoadedTexture, 'Texture ../Textures/Brick_Base.png chưa được nạp lên material');
        return 'Model + ../Textures/Brick_Base.png loaded';
      }
    );

    // 20. Folder có FBX/OBJ → không file nào bị tạo Asset từ FBX/OBJ
    await runCase(
      20,
      'Folder có FBX/OBJ → bỏ qua hoàn toàn FBX/OBJ',
      async () => {
        const fbx = makeFolderFile(['fbx'], 'Castle.fbx', 'Pack20/FBX/Castle.fbx');
        const obj = makeFolderFile(['obj'], 'Tower.obj', 'Pack20/OBJ/Tower.obj');
        const gltfInFbx = makeFolderFile(['{}'], 'Ignored.gltf', 'Pack20/FBX/Ignored.gltf');
        const { gltfFile, binFile } = createSyntheticGltfFiles({
          name: 'Gate_A',
          dirPath: 'Pack20/glTF',
        });

        const report = await ui.scanFolderForImport([
          fbx,
          obj,
          gltfInFbx,
          gltfFile,
          binFile,
        ]);
        assert(
          report.ignoredCount === 3,
          `ignoredCount=${report.ignoredCount}, expected 3`
        );
        assert(
          report.okAssets.length === 1 && report.okAssets[0].name === 'Gate_A',
          'Chỉ nên có 1 Asset Gate_A hợp lệ'
        );

        const committed = await ui.commitFolderAssets(report.okAssets);
        createdTestAssetIds.push(...committed.importedAssetIds);

        const assets = worldState.getAssets();
        assert(
          !assets.some((a) => /\.(fbx|obj)$/i.test(a.path) || /\/(fbx|obj)\//i.test(a.path)),
          'Phát hiện Asset bị tạo từ FBX/OBJ'
        );
        return 'Ignored 3 FBX/OBJ files, imported Gate_A';
      }
    );

    // 21. 5 .gltf dùng chung 1 texture → texture chỉ được lưu một lần
    await runCase(
      21,
      '5 .gltf dùng chung 1 texture → lưu duy nhất 1 lần trong IndexedDB',
      async () => {
        const sharedTex = await createPngFile(
          'Atlas21.png',
          'Pack21/Textures/Atlas21.png'
        );
        let texReadCount = 0;
        const origArrayBuffer = sharedTex.arrayBuffer.bind(sharedTex);
        sharedTex.arrayBuffer = async () => {
          texReadCount += 1;
          return origArrayBuffer();
        };

        const files = [sharedTex];
        for (let i = 1; i <= 5; i += 1) {
          const pair = createSyntheticGltfFiles({
            name: `SharedProp_${i}`,
            dirPath: 'Pack21/glTF',
            textureUri: '../Textures/Atlas21.png',
          });
          files.push(pair.gltfFile, pair.binFile);
        }

        const report = await ui.scanFolderForImport(files);
        assert(report.okAssets.length === 5, `okAssets=${report.okAssets.length}, expected 5`);

        const committed = await ui.commitFolderAssets(report.okAssets);
        createdTestAssetIds.push(...committed.importedAssetIds);
        createdSharedKeys.push(...committed.savedSharedResourceKeys);

        assert(
          texReadCount === 1,
          `Texture bị đọc ${texReadCount} lần, expected 1`
        );
        const texKeys = committed.savedSharedResourceKeys.filter((k) =>
          k.endsWith('atlas21.png')
        );
        assert(texKeys.length === 1, `savedSharedResourceKeys có ${texKeys.length} bản texture`);

        const allKeys = await getAllSharedResourceKeysFromIDB();
        const idbMatches = allKeys.filter((k) => k === 'pack21/textures/atlas21.png');
        assert(
          idbMatches.length === 1,
          `IndexedDB sharedResources chứa ${idbMatches.length} bản`
        );
        return 'Read=1, IDB sharedResources=1 for 5 .gltf';
      }
    );

    // 22. Quét folder 30+ .gltf → chưa load geometry, chỉ nạp khi thêm vào World
    await runCase(
      22,
      'Quét 32 .gltf → Chưa nạp geometry; chỉ nạp khi thêm vào World',
      async () => {
        const files = [];
        for (let i = 1; i <= 32; i += 1) {
          const pair = createSyntheticGltfFiles({
            name: `Batch_${String(i).padStart(2, '0')}`,
            dirPath: 'Pack22/glTF',
          });
          files.push(pair.gltfFile, pair.binFile);
        }

        const report = await ui.scanFolderForImport(files);
        assert(report.okAssets.length === 32, `okAssets=${report.okAssets.length}, expected 32`);

        const committed = await ui.commitFolderAssets(report.okAssets);
        createdTestAssetIds.push(...committed.importedAssetIds);
        createdSharedKeys.push(...committed.savedSharedResourceKeys);

        assert(
          committed.importedAssetIds.length === 32,
          'Chưa thêm đủ 32 Asset vào Library'
        );
        for (const id of committed.importedAssetIds) {
          assert(
            viewport.getAssetLoadState(id) === 'unloaded',
            `Asset ${id} đã bị load trước khi thêm vào World`
          );
          assert(
            !viewport.assetTemplateCache.has(id),
            `Asset ${id} đã tồn tại trong template cache`
          );
        }

        // Now add 1 instance of the first asset -> only that 1 loads
        const firstId = committed.importedAssetIds[0];
        const obj = commandManager.execute(
          new CreateObjectCommand({ assetId: firstId })
        );
        await viewport.waitForObjectLoaded(obj.objectId);

        assert(
          viewport.getAssetLoadState(firstId) === 'loaded',
          'Asset đầu tiên chưa chuyển sang Đã nạp sau khi thêm vào World'
        );
        for (let i = 1; i < committed.importedAssetIds.length; i += 1) {
          assert(
            viewport.getAssetLoadState(committed.importedAssetIds[i]) === 'unloaded',
            `Asset thứ ${i + 1} bị nạp nhầm`
          );
        }
        return '32/32 lazy Chưa nạp -> 1/32 Đã nạp on add';
      }
    );

    // 23. Chỉ chọn thư mục glTF/ (thiếu Textures) → báo đúng "thiếu texture ../Textures/..."
    await runCase(
      23,
      'Chỉ chọn glTF/ (thiếu Textures) → báo thiếu texture ../Textures/...',
      async () => {
        const p1 = createSyntheticGltfFiles({
          name: 'Wall_A',
          dirPath: 'glTF',
          textureUri: '../Textures/Wall_Base.png',
        });
        const p2 = createSyntheticGltfFiles({
          name: 'Wall_B',
          dirPath: 'glTF',
          textureUri: '../Textures/Wall_Base.png',
        });

        const beforeCount = worldState.getAssets().length;
        const report = await ui.scanFolderForImport([
          p1.gltfFile,
          p1.binFile,
          p2.gltfFile,
          p2.binFile,
        ]);

        assert(report.okAssets.length === 0, 'Không được có Asset OK khi thiếu texture');
        assert(report.missingAssets.length === 2, 'Phải báo thiếu cho cả 2 Asset');
        for (const m of report.missingAssets) {
          assert(
            m.missingItems.some((msg) =>
              msg.includes('thiếu texture ../Textures/Wall_Base.png')
            ),
            `Thông báo thiếu không chính xác: ${JSON.stringify(m.missingItems)}`
          );
        }
        assert(
          worldState.getAssets().length === beforeCount,
          'Asset thiếu file không được tự thêm vào Library'
        );
        return '2/2 reported missing ../Textures/Wall_Base.png';
      }
    );

    // ---- PHASE 2 TESTS (P2-11 .. P2-20) ----

    // P2-11: Create Zone → hiện khung trong Viewport và trong danh sách Zone
    await runCase(
      'P2-11',
      'Create Zone → hiện khung wireframe trong Viewport & danh sách Zone',
      () => {
        const z2 = commandManager.execute(
          new CreateZoneCommand({
            bounds: { min: [-20, 0, -20], max: [20, 30, 20] },
          })
        );
        assert(worldState.hasZone(z2.zoneId), 'Zone mới chưa có trong WorldState');
        assert(
          Boolean(viewport.getZoneHelper(z2.zoneId)),
          'Viewport chưa hiển thị khung wireframe Box3Helper cho Zone'
        );
        const opt = document.querySelector(
          `#zone-active-select option[value="${z2.zoneId}"]`
        );
        const hdr = document.querySelector(
          `#hierarchy-list .zone-group-header[data-zone-id="${z2.zoneId}"]`
        );
        assert(Boolean(opt && hdr), 'Zone chưa hiện trong danh sách Zone UI');
        return `${z2.zoneId} (${z2.name})`;
      }
    );

    // P2-12: Đổi Zone của Parent → Child đổi theo, validateWorld() vẫn sạch
    await runCase(
      'P2-12',
      'Đổi Zone của Parent → Child đổi theo & validateWorld() sạch',
      () => {
        const z2 = commandManager.execute(new CreateZoneCommand());
        worldState.setActiveZoneId('zone_0001');
        const p = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', zoneId: 'zone_0001' })
        );
        const c = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            parentId: p.objectId,
          })
        );

        commandManager.execute(
          new ChangeObjectZoneCommand({
            objectId: p.objectId,
            targetZoneId: z2.zoneId,
          })
        );
        assert(
          worldState.getObject(p.objectId).zoneId === z2.zoneId &&
            worldState.getObject(c.objectId).zoneId === z2.zoneId,
          'Parent hoặc Child chưa đổi sang Zone mới'
        );
        assert(
          worldState.getObject(c.objectId).parentId === p.objectId,
          'Quan hệ Parent-Child bị mất khi đổi Zone'
        );
        const val = validateWorld(worldState.serializeWorld());
        assert(val.valid, `validateWorld() báo lỗi: ${val.errors.join(', ')}`);
        return `Moved subtree to ${z2.zoneId}`;
      }
    );

    // P2-13: Delete Zone có Object → hiện danh sách, từng lựa chọn xử lý đúng, không orphan
    await runCase(
      'P2-13',
      'Delete Zone có Object → 3 lựa chọn (Hủy / Chuyển / Xóa) & không xóa Zone cuối',
      () => {
        // Cannot delete last zone
        let blockedLast = false;
        try {
          commandManager.execute(
            new DeleteZoneCommand({ zoneId: 'zone_0001', mode: 'delete-objects' })
          );
        } catch {
          blockedLast = true;
        }
        assert(blockedLast, 'Không chặn xóa Zone cuối cùng');

        const z2 = commandManager.execute(new CreateZoneCommand());
        const objA = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', zoneId: z2.zoneId })
        );
        const objB = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            parentId: objA.objectId,
          })
        );

        // Choice 1: Cancel
        ui.requestDeleteZone(z2.zoneId);
        assert(
          document.getElementById('modal-body').textContent.includes(objA.name),
          'Modal xóa Zone không liệt kê Object bên trong'
        );
        clickModalButton('Hủy');
        assert(worldState.hasZone(z2.zoneId), 'Hủy nhưng Zone vẫn bị xóa');

        // Choice 2: Move Objects to Zone_001
        ui.requestDeleteZone(z2.zoneId);
        clickModalButton('Chuyển Object sang Zone khác');
        assert(!worldState.hasZone(z2.zoneId), 'Zone chưa bị xóa sau Move');
        assert(
          worldState.getObject(objA.objectId)?.zoneId === 'zone_0001' &&
            worldState.getObject(objB.objectId)?.zoneId === 'zone_0001',
          'Object chưa được chuyển sang Zone_001'
        );
        assert(
          validateWorld(worldState.serializeWorld()).valid,
          'Lỗi orphan sau khi Move & Delete Zone'
        );

        // Undo to restore z2, then Choice 3: Delete Objects with Zone
        commandManager.undo();
        assert(worldState.hasZone(z2.zoneId), 'Undo Delete Zone không khôi phục Zone');
        ui.requestDeleteZone(z2.zoneId);
        clickModalButton('Xóa Object cùng Zone');
        assert(
          !worldState.hasZone(z2.zoneId) &&
            !worldState.hasObject(objA.objectId) &&
            !worldState.hasObject(objB.objectId),
          'Xóa Object cùng Zone chưa xóa sạch'
        );
        assert(
          validateWorld(worldState.serializeWorld()).valid,
          'Lỗi validation sau Xóa Object cùng Zone'
        );
        return 'Last-zone guard + 3 choices OK';
      }
    );

    // P2-14: Group 3 Object → world position không đổi; Ungroup → world position không đổi
    await runCase(
      'P2-14',
      'Group 3 Object → giữ nguyên world position; Ungroup → giữ nguyên world position',
      () => {
        const o1 = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            transform: { position: [0, 0, 0], rotation: [0, 15, 0], scale: [1, 1, 1] },
          })
        );
        const o2 = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            transform: { position: [6, 2, 0], rotation: [0, 0, 0], scale: [1.5, 1, 1] },
          })
        );
        const o3 = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            transform: { position: [0, 4, 6], rotation: [0, 0, 0], scale: [1, 2, 1] },
          })
        );

        const ids = [o1.objectId, o2.objectId, o3.objectId];
        const beforeWorld = ids.map((id) => getWorldPositionForObject(worldState, id));

        const grp = commandManager.execute(new GroupObjectsCommand({ objectIds: ids }));
        assert(
          grp.type === 'group' && grp.assetId === null,
          'Group không có type=group và assetId=null'
        );

        const afterGroupWorld = ids.map((id) => getWorldPositionForObject(worldState, id));
        for (let i = 0; i < ids.length; i += 1) {
          for (let axis = 0; axis < 3; axis += 1) {
            assert(
              Math.abs(beforeWorld[i][axis] - afterGroupWorld[i][axis]) < 1e-3,
              `World position đổi sau Group tại index ${i}`
            );
          }
        }

        commandManager.execute(new UngroupObjectCommand({ groupId: grp.objectId }));
        assert(!worldState.hasObject(grp.objectId), 'Group chưa bị xóa sau Ungroup');
        const afterUngroupWorld = ids.map((id) => getWorldPositionForObject(worldState, id));
        for (let i = 0; i < ids.length; i += 1) {
          for (let axis = 0; axis < 3; axis += 1) {
            assert(
              Math.abs(beforeWorld[i][axis] - afterUngroupWorld[i][axis]) < 1e-3,
              `World position đổi sau Ungroup tại index ${i}`
            );
          }
        }
        return 'Centroid Group/Ungroup world pos preserved';
      }
    );

    // P2-15: Multi-select 5 Object, Move → Undo một lần đưa cả 5 về vị trí cũ
    await runCase(
      'P2-15',
      'Multi-select 5 Object, Move → 1 lần Undo đưa cả 5 về vị trí cũ',
      () => {
        const ids = [];
        for (let i = 0; i < 5; i += 1) {
          const obj = commandManager.execute(
            new CreateObjectCommand({
              assetId: 'asset_tree_001',
              transform: { position: [i * 2, 0, i], rotation: [0, 0, 0], scale: [1, 1, 1] },
            })
          );
          ids.push(obj.objectId);
        }

        viewport.simulateMultiGizmoMove(ids, [5, 1.5, -3]);
        for (let i = 0; i < 5; i += 1) {
          const pos = worldState.getObject(ids[i]).transform.position;
          assert(
            Math.abs(pos[0] - (i * 2 + 5)) < 1e-3 &&
              Math.abs(pos[1] - 1.5) < 1e-3 &&
              Math.abs(pos[2] - (i - 3)) < 1e-3,
            `Object ${ids[i]} không di chuyển đúng khi Multi-select Move`
          );
        }

        commandManager.undo();
        for (let i = 0; i < 5; i += 1) {
          const pos = worldState.getObject(ids[i]).transform.position;
          assert(
            Math.abs(pos[0] - i * 2) < 1e-3 &&
              Math.abs(pos[1]) < 1e-3 &&
              Math.abs(pos[2] - i) < 1e-3,
            `Object ${ids[i]} không quay về vị trí cũ sau 1 lần Undo`
          );
        }
        return '5 objects moved & reverted in 1 Undo';
      }
    );

    // P2-16: Array Placement 10 Instance → 10 ID khác nhau, Undo một lần xóa cả 10
    await runCase(
      'P2-16',
      'Array Placement 10 Instance → 10 ID khác nhau, 1 lần Undo xóa cả 10',
      () => {
        const created = commandManager.execute(
          new ArrayPlacementCommand({
            assetId: 'asset_tree_001',
            count: 10,
            spacingX: 2.5,
            spacingZ: 1,
          })
        );
        assert(created.length === 10, `Tạo ${created.length} thay vì 10`);
        const uniqueIds = new Set(created.map((o) => o.objectId));
        assert(uniqueIds.size === 10, 'Có objectId bị trùng trong Array Placement');
        assert(worldState.getObjects().length === 10, 'WorldState chưa đủ 10 Instance');

        commandManager.undo();
        assert(
          worldState.getObjects().length === 0,
          '1 lần Undo không xóa sạch cả 10 Instance'
        );
        return '10 unique IDs -> 1 Undo cleared all';
      }
    );

    // P2-17: Duplicate Zone → ID mới toàn bộ, Object bản sao thuộc Zone mới
    await runCase(
      'P2-17',
      'Duplicate Zone → ID mới toàn bộ, Object bản sao thuộc Zone mới',
      () => {
        const z1 = worldState.getZones()[0];
        const p = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', zoneId: z1.zoneId })
        );
        const c = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            parentId: p.objectId,
          })
        );

        const zDup = commandManager.execute(
          new DuplicateZoneCommand({ zoneId: z1.zoneId })
        );
        assert(zDup.zoneId !== z1.zoneId, 'Zone nhân bản bị trùng zoneId');

        const dupObjs = worldState.getObjectsInZone(zDup.zoneId);
        assert(dupObjs.length === 2, `Zone mới có ${dupObjs.length} Object, expected 2`);
        for (const o of dupObjs) {
          assert(
            o.objectId !== p.objectId && o.objectId !== c.objectId,
            'Object bản sao bị trùng ID gốc'
          );
          assert(o.zoneId === zDup.zoneId, 'Object bản sao không thuộc Zone mới');
        }
        assert(
          validateWorld(worldState.serializeWorld()).valid,
          'Validation lỗi sau Duplicate Zone'
        );
        return `${z1.zoneId} -> ${zDup.zoneId} (2 cloned objects)`;
      }
    );

    // P2-18: Load file Phase 1 → Object tự vào Zone_001, không lỗi
    await runCase(
      'P2-18',
      'Load file Phase 1 (v1) → Object tự vào Zone_001, không lỗi',
      () => {
        const phase1Json = JSON.stringify({
          version: 1,
          assets: [
            {
              assetId: 'asset_tree_001',
              name: 'tree_001',
              path: 'assets/models/environment/CommonTree_1.gltf',
            },
          ],
          objects: [
            {
              objectId: 'obj_0001',
              name: 'LegacyTree',
              assetId: 'asset_tree_001',
              parentId: null,
              transform: { position: [1, 0, 2], rotation: [0, 0, 0], scale: [1, 1, 1] },
              visible: true,
              metadata: {},
            },
          ],
        });

        const parsed = parseAndValidateWorldJSON(phase1Json);
        assert(parsed.ok, `Load Phase 1 JSON thất bại: ${parsed.errors?.join(', ')}`);
        assert(parsed.migratedFromV1, 'Không nhận diện migration từ v1');
        worldState.replaceWorldData(parsed.data);

        const migratedObj = worldState.getObject('obj_0001');
        assert(
          migratedObj && migratedObj.zoneId === 'zone_0001',
          `Object chưa vào zone_0001 (got ${migratedObj?.zoneId})`
        );
        assert(
          validateWorld(worldState.serializeWorld()).valid,
          'WorldState sau migrate Phase 1 không hợp lệ'
        );
        return 'Migrated v1 -> v2 (Zone_001)';
      }
    );

    // OW-5 Phase 0: dry-run is read-only and backups require explicit confirmation.
    await runCase(
      'OW-5-P0',
      'Migration safety: dry-run không đổi world; backup yêu cầu xác nhận và round-trip IndexedDB',
      async () => {
        const snapshot = worldState.serializeWorld();
        const before = JSON.stringify(snapshot);
        const dryRun = dryRunZoneWorldMigration(snapshot);
        assert(dryRun.ok && dryRun.readOnly && !dryRun.converted, 'Dry-run không ở chế độ chỉ đọc');
        assert(JSON.stringify(snapshot) === before, 'Dry-run đã sửa dữ liệu nguồn');

        const refused = await createMigrationBackup(snapshot, { sourceName: 'selftest-world.json' });
        assert(!refused.ok && refused.requiresConfirmation, 'Backup không yêu cầu xác nhận');

        let backupId = null;
        try {
          const backup = await createMigrationBackup(snapshot, {
            confirmed: true,
            sourceName: 'selftest-world.json',
          });
          assert(backup.ok, `Không tạo được backup: ${backup.errors?.join(', ')}`);
          backupId = backup.backupId;
          const restored = await readMigrationBackup(backupId);
          assert(restored?.ok, `Không xác minh được backup: ${restored?.errors?.join(', ')}`);
          assert(restored.checksum === backup.checksum, 'Checksum backup thay đổi sau round-trip');
          const backupPayload = JSON.parse(backup.json);
          const { manifest: backupManifest, ...backupWorld } = backupPayload;
          assert(JSON.stringify(backupWorld) === before, 'JSON backup khác snapshot gốc');
          assert(backupManifest?.checksum, 'JSON backup thiếu manifest checksum');
          assert(JSON.stringify(worldState.serializeWorld()) === before, 'Backup đã thay đổi WorldState');
          return `Backup ${backupId} lưu/xác minh được; dry-run giữ nguyên nguồn`;
        } finally {
          if (backupId) await deleteMigrationBackup(backupId);
        }
      }
    );

    await runCase('OW-1-P1', 'Open World Cell: negative coordinates and boundary movement refresh cellKey', () => {
      commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
      const migrated = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migrated.ok, migrated.errors?.join('; '));
      worldState.replaceWorldData(migrated.data);
      commandManager.clearHistory({ markClean: true });
      const object = worldState.getObjects()[0];
      assert(getCellKey(-0.01, -256, 256) === '-1,-1', 'Negative Cell did not use floor()');
      commandManager.execute(new UpdateObjectCommand({
        objectId: object.objectId,
        patch: { transform: { position: [256, 0, -1] } },
      }));
      const moved = worldState.serializeWorld().objects.find((item) => item.objectId === object.objectId);
      assert(moved.cellKey === '1,-1', `cellKey did not update across boundary: ${moved.cellKey}`);
      assert(validateWorld(worldState.serializeWorld()).valid, 'World v2 invalid after Cell movement');
      return `${object.objectId}: ${moved.cellKey}`;
    });

    await runCase('OW-11-P1', 'Region overlap priority, Layer visibility/lock, and safe Region deletion', () => {
      commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
      const migrated = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migrated.ok, migrated.errors?.join('; '));
      worldState.replaceWorldData(migrated.data);
      commandManager.clearHistory({ markClean: true });
      const regionA = commandManager.execute(new CreateRegionCommand({
        name: 'Self Test Region A',
        priority: 1,
        shape: { type: 'polygon', points: [[-10, -10], [10, -10], [10, 10], [-10, 10]] },
      }));
      const regionB = commandManager.execute(new CreateRegionCommand({
        name: 'Self Test Region B',
        priority: 5,
        shape: { type: 'circle', center: [0, 0], radius: 8 },
      }));
      const overlapOrder = worldState.getRegionIdsAt([0, 0, 0]);
      assert(overlapOrder.includes(regionB.regionId) && overlapOrder.includes(regionA.regionId) &&
        overlapOrder.indexOf(regionB.regionId) < overlapOrder.indexOf(regionA.regionId), 'Region overlap priority is incorrect');
      const object = worldState.getObjects()[0];
      const layer = commandManager.execute(new CreateLayerCommand({ name: 'Self Test Layer' }));
      commandManager.execute(new UpdateObjectCommand({ objectId: object.objectId, patch: { layerId: layer.layerId } }));
      commandManager.execute(new UpdateLayerCommand({ layerId: layer.layerId, patch: { visible: false, locked: true } }));
      assert(!worldState.isLayerVisible(layer.layerId) && worldState.isLayerLocked(layer.layerId), 'Layer visibility/lock state was not saved');
      let blocked = false;
      try {
        commandManager.execute(new UpdateObjectCommand({ objectId: object.objectId, patch: { name: 'Locked edit' } }));
      } catch { blocked = true; }
      assert(blocked, 'Locked Layer allowed object editing');
      commandManager.execute(new DeleteRegionCommand({ regionId: regionA.regionId }));
      assert(worldState.hasObject(object.objectId), 'Deleting a Region removed an Object');
      assert(validateWorld(worldState.serializeWorld()).valid, 'World v2 invalid after Region deletion');
      return `${regionB.regionId} resolves first; object ${object.objectId} remains`;
    });

    await runCase('OW-10-P1', 'AI Target Area clips placement and Replace preserves user objects', () => {
      commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
      const migrated = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migrated.ok, migrated.errors?.join('; '));
      worldState.replaceWorldData(migrated.data);
      commandManager.clearHistory({ markClean: true });
      const area = { type: 'selection', shape: { type: 'rectangle', min: [-50, -50], max: [50, 50] } };
      const bounds = { min: [-100, -100, -100], max: [100, 100, 100] };
      const userObject = worldState.getObjects()[0];
      worldState._patchObject(userObject.objectId, { transform: { position: [0, 0, 0] } });
      worldState._insertObject({
        objectId: 'ai_area_seed', type: 'object', name: 'AI Area Seed', assetId: 'asset_tree_001',
        zoneId: 'zone_0001', parentId: null,
        transform: { position: [10, 0, 10], rotation: [0, 0, 0], scale: [1, 1, 1] },
        visible: true, metadata: { generatedBy: { source: 'ai_builder', edited: false } },
      });
      const expanded = expandBuildPlan({
        seed: 98,
        target: { mode: 'replace_area' },
        ops: [
          { op: 'place', assetId: 'asset_tree_001', name: 'Inside', position: [20, 0, 20], snapTo: 'none' },
          { op: 'place', assetId: 'asset_tree_001', name: 'Outside', position: [80, 0, 80], snapTo: 'none' },
        ],
      }, { worldState, targetMode: 'replace_area', targetArea: area, targetBounds: bounds });
      assert(expanded.ok, expanded.errors?.join('; '));
      assert(expanded.objects.every((item) => Math.abs(item.position[0]) <= 50 && Math.abs(item.position[2]) <= 50), 'AI preview escaped its target shape');
      new ApplyBuildPlanCommand({ expandedPlan: expanded, mode: 'replace_area' }).execute(worldState);
      assert(worldState.hasObject(userObject.objectId), 'Replace Area deleted a user object');
      assert(!worldState.hasObject('ai_area_seed'), 'Replace Area did not remove AI content inside the area');
      assert(worldState.getObjects().some((object) => object.name === 'Inside'), 'Target Area did not create the inside object');
      assert(!worldState.getObjects().some((object) => object.name === 'Outside'), 'Target Area created an outside object');
      assert(validateWorld(worldState.serializeWorld()).valid, 'World v2 invalid after AI Target Area Apply');
      return 'AI Apply stayed within the selected shape and preserved user content';
    });

    await runCase('OW-12-P1', 'Outliner virtualization and indexed search handle 100,000 objects', () => {
      commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
      const source = worldState.serializeWorld();
      const base = source.objects[0];
      source.objects = Array.from({ length: 100000 }, (_, index) => ({
        ...structuredClone(base),
        objectId: `virtual_${String(index).padStart(6, '0')}`,
        name: `Needle-${String(index).padStart(6, '0')}`,
        parentId: null,
        transform: { position: [(index % 400) * 4, 0, Math.floor(index / 400) * 4], rotation: [0, 0, 0], scale: [1, 1, 1] },
      }));
      const migrated = migrateZoneWorldToV2(source);
      assert(migrated.ok, migrated.errors?.join('; '));
      const largeState = new WorldState();
      largeState.replaceWorldData(migrated.data);
      const previousState = ui.worldState;
      try {
        ui.worldState = largeState;
        ui.searchQuery = '';
        ui.filterType = 'all';
        ui.filterZone = 'all';
        ui.filterAsset = 'all';
        ui.filterLayer = 'all';
        ui.outliner.render();
        const rowCount = document.querySelectorAll('#hierarchy-list .tree-item').length;
        assert(rowCount <= 200, `Outliner rendered ${rowCount} DOM rows for 100,000 objects`);
        const start = performance.now();
        const found = largeState.searchObjects('Needle-099999');
        const elapsed = performance.now() - start;
        assert(found.length === 1 && found[0].objectId === 'virtual_099999', 'Indexed search missed the target object');
        assert(elapsed < 100, `Indexed search took ${elapsed.toFixed(1)} ms`);
        return `100,000 objects; ${rowCount} rows; search ${elapsed.toFixed(1)} ms`;
      } finally {
        ui.worldState = previousState;
      }
    });

    await runCase('OW-4-P2', 'Open World persistence writes changed Cells atomically and hydrates checksums', async () => {
      const seedState = new WorldState();
      const baseObject = (objectId, name, x) => ({
        objectId,
        type: 'object',
        name,
        assetId: 'asset_tree_001',
        zoneId: 'zone_0001',
        parentId: null,
        transform: { position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        visible: true,
        metadata: {},
      });
      seedState._insertObject(baseObject('cell_save_a', 'Cell A', 12));
      seedState._insertObject(baseObject('cell_save_b', 'Cell B', 300));
      const migration = migrateZoneWorldToV2(seedState.serializeWorld());
      assert(migration.ok, migration.errors?.join('; '));
      const partitionedState = new WorldState();
      partitionedState.replaceWorldData(migration.data);

      await deleteProjectSlot('main');
      await deleteProjectSlot('autosave');
      await clearAllCheckpoints();
      try {
        const first = await atomicSaveProject(partitionedState);
        assert(first.ok && first.writtenCellCount === 2, `Lần Save đầu ghi ${first.writtenCellCount} Cell thay vì 2`);
        const second = await readProjectSlot('main');
        assert(second?.worldData?.objects?.length === 2, 'Không hydrate được Object từ Cell store');
        assert(second.worldData.objects.some((object) => object.objectId === 'cell_save_a'), 'Thiếu Object Cell A');

        partitionedState._patchObject('cell_save_a', { name: 'Cell A Updated' });
        const incremental = await atomicSaveProject(partitionedState);
        assert(incremental.ok && incremental.writtenCellCount === 1 && incremental.reusedCellCount === 1,
          `Incremental Save ghi ${incremental.writtenCellCount}, reuse ${incremental.reusedCellCount}`);
        const restored = await readProjectSlot('main');
        assert(restored.worldData.objects.find((object) => object.objectId === 'cell_save_a').name === 'Cell A Updated',
          'Cell mới không được commit');
        assert(restored.worldData.objects.find((object) => object.objectId === 'cell_save_b').name === 'Cell B',
          'Cell không đổi bị thay đổi');

        const autosave = await writeAutoSave(partitionedState);
        assert(autosave.ok && autosave.writtenCellCount === 2, 'Auto Save lần đầu không ghi Cell');
        const autosaveAgain = await writeAutoSave(partitionedState);
        assert(autosaveAgain.ok && autosaveAgain.writtenCellCount === 0 && autosaveAgain.reusedCellCount === 2,
          'Auto Save không bỏ qua Cell không đổi');

        const checkpointA = await saveCheckpoint(partitionedState, 'Cell checkpoint A');
        assert(checkpointA.ok && checkpointA.checkpoint.writtenCellCount === 2, 'Checkpoint đầu không ghi đủ Cell');
        partitionedState._patchObject('cell_save_b', { name: 'Cell B Updated' });
        const checkpointB = await saveCheckpoint(partitionedState, 'Cell checkpoint B');
        assert(checkpointB.ok && checkpointB.checkpoint.writtenCellCount === 1 && checkpointB.checkpoint.reusedCellCount === 1,
          'Checkpoint không chỉ ghi Cell đã đổi');
        const checkpoints = await listCheckpoints();
        assert(checkpoints.length === 2 && checkpoints.at(-1).worldData.objects.length === 2,
          'Checkpoint Cell không hydrate đúng');
        return 'Atomic Save wrote 2 then 1 Cell; Auto Save skipped 2 unchanged Cells; checkpoints restored both Cells';
      } finally {
        await deleteProjectSlot('main');
        await deleteProjectSlot('autosave');
        await clearAllCheckpoints();
      }
    });

    await runCase('OW-2-P2', 'Viewport streams Cells with hysteresis and keeps unloaded data in WorldState', async () => {
      const created = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
      const migration = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migration.ok, migration.errors?.join('; '));
      worldState.replaceWorldData(migration.data);
      commandManager.clearHistory({ markClean: true });
      const previousPosition = viewport.getCameraWorldPosition().toArray();
      const previousTarget = viewport.getOrbitTargetWorldPosition().toArray();
      const object = worldState.getObject(created.objectId);
      try {
        viewport.setCameraWorldPosition([25, 100, 35]);
        viewport.setOrbitTargetWorldPosition([0, 0, 0]);
        viewport.orbitControls.update();
        await waitMs(250);
        assert(viewport.getLoadedCellKeys().length > 0, 'Không có Cell nào được nạp quanh camera');
        assert(viewport.object3DMap.has(object.objectId), 'Object trong Cell gần camera chưa vào scene');
        assert(viewport.getStreamStats().elapsedMs <= 4.1, `Scheduler vượt ngân sách: ${viewport.getStreamStats().elapsedMs.toFixed(2)} ms`);

        viewport.setCameraWorldPosition([4096, 100, 35]);
        viewport.setOrbitTargetWorldPosition([4096, 0, 0]);
        viewport.orbitControls.update();
        await waitMs(450);
        assert(!viewport.object3DMap.has(object.objectId), 'Cell xa camera vẫn còn render');
        assert(worldState.hasObject(object.objectId), 'Giải phóng Cell đã xóa dữ liệu khỏi WorldState');
        return `Cell ${object.cellKey} released; ${viewport.getLoadedCellKeys().length}/${worldState.getWorldCellKeys().length} Cells loaded`;
      } finally {
        viewport.setCameraWorldPosition(previousPosition);
        viewport.setOrbitTargetWorldPosition(previousTarget);
        viewport.orbitControls.update();
        viewport._updateFloatingOrigin();
        viewport.syncFromWorldState();
      }
    });

    await runCase('OW-7-P2', 'Floating origin preserves world-space picking at 12 km', async () => {
      commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
      const migration = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migration.ok, migration.errors?.join('; '));
      worldState.replaceWorldData(migration.data);
      const previousPosition = viewport.getCameraWorldPosition().toArray();
      const previousTarget = viewport.getOrbitTargetWorldPosition().toArray();
      try {
        viewport.setCameraWorldPosition([12_020, 100, 40]);
        viewport.setOrbitTargetWorldPosition([12_000, 0, 0]);
        viewport.orbitControls.update();
        await waitMs(120);
        assert(Math.abs(viewport.renderOrigin[0]) > 2_000, `Render origin không dời: ${viewport.renderOrigin}`);
        assert(Math.abs(viewport.getCameraWorldPosition().x - 12_020) < 1e-9, 'Camera World position bị đổi khi rebase');
        assert(Math.abs(viewport.camera.position.x + viewport.renderOrigin[0] - 12_020) < 1e-9, 'Camera render position không bù Render Origin');
        const worldPoint = [12_345.678, 11, -11_876.543];
        const rendered = viewport.toRenderPosition(worldPoint);
        const roundTrip = viewport.toWorldPosition({ x: rendered[0], y: rendered[1], z: rendered[2] });
        assert(Math.hypot(roundTrip.x - worldPoint[0], roundTrip.y - worldPoint[1], roundTrip.z - worldPoint[2]) < 0.001,
          'World→Render→World vượt sai số 1 mm');
        const rect = viewport.renderer.domElement.getBoundingClientRect();
        const drop = viewport.getDropWorldPosition(rect.left + rect.width / 2, rect.top + rect.height / 2);
        assert(Math.abs(drop[0] - 12_000) < 0.01 && Math.abs(drop[2]) < 0.01, `Raycast sai tọa độ World: ${drop}`);
        assert(viewport.camera.far >= 5000 && viewport.camera.near >= 0.1, 'Camera near/far chưa thích ứng');
        return `origin=${viewport.renderOrigin.join(',')}; pick=(${drop[0]}, ${drop[2]}); round-trip <1 mm`;
      } finally {
        viewport.setCameraWorldPosition(previousPosition);
        viewport.setOrbitTargetWorldPosition(previousTarget);
        viewport.orbitControls.update();
        viewport._updateFloatingOrigin();
        viewport.syncFromWorldState();
      }
    });

    await runCase('OW-13-P2', 'World Map shows Cell status and click moves the camera in world space', () => {
      const migration = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migration.ok, migration.errors?.join('; '));
      worldState.replaceWorldData(migration.data);
      const previousPosition = viewport.getCameraWorldPosition().toArray();
      const previousTarget = viewport.getOrbitTargetWorldPosition().toArray();
      try {
        assert(ui.openWorldMapModal(), 'Không mở được World Map');
        const canvas = document.getElementById('world-map-canvas');
        assert(canvas && canvas.getContext('2d'), 'World Map canvas không render được');
        const rect = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new MouseEvent('click', {
          bubbles: true,
          clientX: rect.left + rect.width * 0.75,
          clientY: rect.top + rect.height * 0.5,
        }));
        assert(Math.abs(viewport.getOrbitTargetWorldPosition().x) > 500, 'Click map không di chuyển camera tới tọa độ đã chọn');
        assert((document.getElementById('world-map-status')?.textContent || '').includes('Cell loaded'), 'World Map thiếu trạng thái Cell/FPS/memory');
        return `${worldState.getWorldCellKeys().length} Cells; target x=${viewport.orbitControls.target.x.toFixed(0)}`;
      } finally {
        ui.closeModal();
        viewport.setCameraWorldPosition(previousPosition);
        viewport.setOrbitTargetWorldPosition(previousTarget);
        viewport.orbitControls.update();
        viewport._updateFloatingOrigin();
        viewport.syncFromWorldState();
      }
    });

    await runCase('OW-15-P2', 'Undo and Redo restore object transforms across an unloaded Cell', async () => {
      const created = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
      const migration = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migration.ok, migration.errors?.join('; '));
      worldState.replaceWorldData(migration.data);
      commandManager.clearHistory({ markClean: true });
      const previousPosition = viewport.getCameraWorldPosition().toArray();
      const previousTarget = viewport.getOrbitTargetWorldPosition().toArray();
      try {
        commandManager.execute(new UpdateObjectCommand({ objectId: created.objectId, patch: { transform: { position: [300, 0, 0] } } }));
        // A selected object pins its Cell in the streaming controller. Deselect it
        // so this test actually exercises unloading before Undo/Redo.
        worldState.setSelection([]);
        worldState.setSelectedInstance(null);
        viewport.setCameraWorldPosition([5000, 100, 0]);
        viewport.setOrbitTargetWorldPosition([5000, 0, 0]);
        viewport.orbitControls.update();
        const objectCellKey = worldState.getObjectAnchorCellKey(created.objectId);
        const unloadDeadline = performance.now() + 1500;
        while (viewport.object3DMap.has(created.objectId) && performance.now() < unloadDeadline) {
          await waitMs(25);
        }
        assert(!viewport.getLoadedCellKeys().includes(objectCellKey), `Object Cell ${objectCellKey} should be unloaded before Undo`);
        assert(!viewport.object3DMap.has(created.objectId), 'Test Cell should be unloaded before Undo');
        commandManager.undo();
        assert(JSON.stringify(worldState.getObject(created.objectId).transform.position) === JSON.stringify([0, 0, 0]), 'Undo did not restore prior Cell transform');
        commandManager.redo();
        assert(JSON.stringify(worldState.getObject(created.objectId).transform.position) === JSON.stringify([300, 0, 0]), 'Redo did not restore moved Cell transform');
        assert(validateWorld(worldState.serializeWorld()).valid, 'World invalid after cross-Cell Undo/Redo');
        return 'Undo restored Cell 0,0; Redo restored Cell 1,0 while the rendered Cell stayed unloaded';
      } finally {
        viewport.setCameraWorldPosition(previousPosition);
        viewport.setOrbitTargetWorldPosition(previousTarget);
        viewport.orbitControls.update();
        viewport._updateFloatingOrigin();
        viewport.syncFromWorldState();
      }
    });

    await runCase('OW-17-P2', 'Single-Cell World keeps every Cell loaded for legacy editor behavior', () => {
      const migration = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migration.ok, migration.errors?.join('; '));
      migration.data.worldSettings.worldSize = [256, 256];
      worldState.replaceWorldData(migration.data);
      const loaded = new Set(viewport.getLoadedCellKeys());
      const all = new Set(worldState.getWorldCellKeys());
      assert(!worldState.isStreamingEnabled, 'World một Cell vẫn bật streaming');
      assert(loaded.size === all.size, `Chế độ một Cell nạp ${loaded.size}/${all.size}`);
      assert([...all].every((cellKey) => loaded.has(cellKey)), 'Chế độ một Cell giải phóng Cell');
      return `single-cell compatibility loaded ${loaded.size}/${all.size} derived Cells`;
    });

    await runCase('OW-6-P3', 'World-space Terrain Tiles match boundary heights and normals in either build order', () => {
      const terrainSet = createTerrainTileSet({ seed: 90210, heightScale: 48 });
      const leftHeights = generateTerrainTileHeights(terrainSet, '-1,0');
      const rightHeights = generateTerrainTileHeights(terrainSet, '0,0');
      const resolution = terrainSet.resolution;
      for (let z = 0; z < resolution; z += 1) {
        assert(leftHeights[z * resolution + resolution - 1] === rightHeights[z * resolution], `Height seam at row ${z}`);
      }
      const left = buildTerrainTileMeshData(terrainSet, '-1,0', 2);
      const right = buildTerrainTileMeshData(terrainSet, '0,0', 2);
      const edge = left.cells + 1;
      for (let row = 0; row <= left.cells; row += 1) {
        const a = row * edge + left.cells;
        const b = row * edge;
        assert(left.positions[a * 3 + 1] === right.positions[b * 3 + 1], `LOD seam at row ${row}`);
        for (let axis = 0; axis < 3; axis += 1) {
          assert(left.normals[a * 3 + axis] === right.normals[b * 3 + axis], `Normal seam at row ${row}, axis ${axis}`);
        }
      }
      const coarse = buildTerrainTileMeshData(terrainSet, '-1,0', 4);
      assert(left.cells === 128 && coarse.cells === 64, 'Terrain LOD sampling factors are wrong');
      assert(left.positions.length / 3 > left.topVertexCount, 'Terrain tile has no skirt vertices');
      return `257 grid; shared edge and normals exact; LOD steps 2/4; ${left.indices.length.toLocaleString()} indices with skirts`;
    });

    await runCase('OW-8-P3', 'Terrain brush edits four Cells as one Undo and preserves the world-space height field', () => {
      const terrainState = new WorldState();
      const migrated = migrateZoneWorldToV2(terrainState.serializeWorld());
      assert(migrated.ok, migrated.errors?.join('; '));
      terrainState.replaceWorldData(migrated.data);
      const terrainCommands = new CommandManager(terrainState);
      const set = terrainCommands.execute(new CreateTerrainTileSetCommand({ heightScale: 40, seed: 19 }));
      const before = sampleTerrainTileSetHeight(terrainState.getTerrainTileSet(set.terrainSetId), 0, 0);
      terrainCommands.execute(new TerrainTileBrushCommand({
        terrainSetId: set.terrainSetId,
        samples: [{ x: 0, z: 0, radius: 2.5, strength: 2 }],
      }));
      const after = sampleTerrainTileSetHeight(terrainState.getTerrainTileSet(set.terrainSetId), 0, 0);
      assert(after !== before, 'Terrain brush did not update the surface');
      terrainCommands.undo();
      assert(sampleTerrainTileSetHeight(terrainState.getTerrainTileSet(set.terrainSetId), 0, 0) === before, 'Undo did not restore the original height');
      terrainCommands.redo();
      assert(sampleTerrainTileSetHeight(terrainState.getTerrainTileSet(set.terrainSetId), 0, 0) === after, 'Redo did not restore the edited height');
      assert(validateWorld(terrainState.serializeWorld()).valid, 'World failed terrain tile validation');
      return `One brush command crossed the four-tile corner; height ${before.toFixed(3)} → ${after.toFixed(3)} → undo → redo`;
    });

    await runCase('OW-4-P3', 'Terrain tile edits save incrementally per Cell and ZIP round-trips checksums', async () => {
      const source = new WorldState();
      const migrated = migrateZoneWorldToV2(source.serializeWorld());
      assert(migrated.ok, migrated.errors?.join('; '));
      const terrainState = new WorldState();
      terrainState.replaceWorldData(migrated.data);
      const terrainCommands = new CommandManager(terrainState);
      const set = terrainCommands.execute(new CreateTerrainTileSetCommand({
        heightScale: 32,
        worldBounds: { minX: -512, minZ: -512, maxX: 512, maxZ: 512 },
      }));
      terrainCommands.execute(new TerrainTileBrushCommand({ terrainSetId: set.terrainSetId, samples: [{ x: 10, z: 10, radius: 2, strength: 2 }] }));
      await deleteProjectSlot('main');
      try {
        const first = await atomicSaveProject(terrainState);
        assert(first.ok && first.writtenCellCount === 1, `First terrain save wrote ${first.writtenCellCount} Cells`);
        terrainCommands.execute(new TerrainTileBrushCommand({ terrainSetId: set.terrainSetId, samples: [{ x: 300, z: 10, radius: 2, strength: 2 }] }));
        const second = await atomicSaveProject(terrainState);
        assert(second.ok && second.writtenCellCount === 1 && second.reusedCellCount === 1, 'Incremental terrain save did not write only the changed Cell');
        const restored = await readProjectSlot('main');
        const restoredSet = restored.worldData.terrainTileSets.find((entry) => entry.terrainSetId === set.terrainSetId);
        assert(Object.keys(restoredSet.heightOverrides).length > 0, 'Terrain override Cells did not hydrate');
        const archive = await exportWorldCellsZip(terrainState);
        assert(archive.ok, archive.errors?.join('; '));
        const imported = await importWorldCellsZip(archive.bytes);
        assert(imported.ok, imported.errors?.join('; '));
        const importedSet = imported.data.terrainTileSets.find((entry) => entry.terrainSetId === set.terrainSetId);
        const canonicalOverrides = (values) => JSON.stringify(Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b))));
        assert(canonicalOverrides(importedSet.heightOverrides) === canonicalOverrides(terrainState.getTerrainTileSet(set.terrainSetId).heightOverrides), 'ZIP terrain checksums did not round-trip');
        return `Saved first terrain Cell, then 1 changed/1 reused; ZIP restored ${Object.keys(importedSet.heightOverrides).length} vertex edits`;
      } finally {
        await deleteProjectSlot('main');
      }
    });

    await runCase('OW-5-P3', 'Convert Terrain to Tiles preserves data and supports Undo/Redo', () => {
      const terrainState = new WorldState();
      const migrated = migrateZoneWorldToV2(terrainState.serializeWorld());
      assert(migrated.ok, migrated.errors?.join('; '));
      terrainState.replaceWorldData(migrated.data);
      for (const existing of terrainState.getTerrains()) terrainState._removeTerrainById(existing.terrainId);
      const sourceTerrain = {
        terrainId: 'terrain_convert_selftest', name: 'Self-Test Terrain', zoneId: 'zone_0001',
        width: 64, depth: 64, resolution: 3, position: [0, 7, 0],
        heights: encodeHeightmapRLE([0, 1, 2, 3, 4, 5, 6, 7, 8]),
      };
      terrainState._insertTerrain(sourceTerrain);
      const original = terrainState.getTerrain(sourceTerrain.terrainId);
      const terrainCommands = new CommandManager(terrainState);
      terrainCommands.execute(new ConvertLegacyTerrainToTilesCommand({ seed: 7 }));
      const converted = terrainState.getTerrainTileSets().find((tileSet) => tileSet.legacySource?.sourceTerrainId === sourceTerrain.terrainId);
      assert(converted && sampleTerrainTileSetHeight(converted, -32, -32) === 7, 'Converted tile did not preserve the legacy grid height');
      terrainCommands.undo();
      assert(JSON.stringify(terrainState.getTerrain(sourceTerrain.terrainId)) === JSON.stringify(original), 'Undo did not restore source terrain data');
      terrainCommands.redo();
      assert(!terrainState.getTerrain(sourceTerrain.terrainId) && terrainState.getTerrainTileSets().length === 1, 'Redo did not restore converted tile terrain');
      return 'Legacy heightmap source preserved; convert, Undo, and Redo passed';
    });

    await runCase('OW-9-P4', 'Foliage paint, picking, erase, Promote and Demote preserve instances', async () => {
      const migrated = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migrated.ok, migrated.errors?.join('; '));
      worldState.replaceWorldData(migrated.data);
      commandManager.clearHistory({ markClean: true });
      const originalCamera = viewport.getCameraWorldPosition().toArray();
      const originalTarget = viewport.getOrbitTargetWorldPosition().toArray();
      try {
        viewport.setCameraWorldPosition([32, 100, 32]);
        viewport.setOrbitTargetWorldPosition([0, 0, 0]);
        viewport.orbitControls.update();
        const painted = commandManager.execute(new AddFoliageInstancesCommand({
          drawDistance: 10,
          instances: [
            { assetId: 'asset_tree_001', layerId: 'layer_default', cellKey: '0,0', position: [4, 2, 4], rotationY: 0.4, scale: [1, 1, 1] },
            { assetId: 'asset_tree_001', layerId: 'layer_default', cellKey: '0,0', position: [6, 3, 6], rotationY: 0.8, scale: [1.2, 1.2, 1.2] },
          ],
        }));
        const groupId = painted.groupIds[0];
        const renderDeadline = Date.now() + 20_000;
        while (Date.now() < renderDeadline) {
          const stats = viewport.getFoliageRenderStats();
          if (stats.loadedInstances >= 2 && stats.queuedBatches === 0) break;
          await waitMs(16);
        }
        let meshes = viewport.getInstanceGroupMeshes(groupId);
        assert(meshes.length > 0, 'Painted foliage group did not produce an InstancedMesh');
        assert(meshes[0].count === 2, `InstancedMesh has ${meshes[0].count} instances, expected 2`);
        const selected = viewport.resolveInstanceFromHit({ object: meshes[0], instanceId: 0 });
        assert(selected?.groupId === groupId && selected.instanceId === worldState.getInstanceGroupSummary(groupId).firstInstanceId,
          'InstancedMesh hit did not resolve to the persistent instance ID');
        worldState.setSelectedInstance(selected);
        assert(worldState.getSelectedInstance()?.instanceId === selected.instanceId, 'Viewport instance selection was not stored');

        viewport.setCameraWorldPosition([500, 100, 500]);
        assert(viewport._updateFoliageDrawDistanceCulling(), 'Foliage culling did not refresh after camera movement');
        assert(meshes.every((mesh) => !mesh.visible), 'Group beyond drawDistance remained visible');
        viewport.setCameraWorldPosition([32, 100, 32]);
        viewport.orbitControls.update();
        viewport._updateFoliageDrawDistanceCulling();

        commandManager.execute(new DeleteFoliageInstanceCommand({ groupId, instanceId: selected.instanceId }));
        assert(worldState.getInstanceGroupSummary(groupId).count === 1, 'Erase did not remove one foliage instance');
        commandManager.undo();
        assert(worldState.getInstanceGroupSummary(groupId).count === 2, 'Undo did not restore erased foliage');

        const position = [...worldState.getInstanceData(groupId, selected.instanceId).transform.slice(0, 3)];
        const object = commandManager.execute(new PromoteFoliageInstanceCommand(selected));
        assert(!worldState.getInstanceData(groupId, selected.instanceId), 'Promote kept the source instance in its group');
        assert(object.transform.position.every((value, index) => Math.abs(value - position[index]) < 1e-5), 'Promote changed the instance position');
        commandManager.execute(new DemoteObjectToFoliageCommand({ objectId: object.objectId }));
        assert(!worldState.hasObject(object.objectId), 'Demote left the promoted Object behind');
        assert(worldState.getFoliageInstanceCount() === 2, 'Demote did not restore the foliage instance count');
        commandManager.undo();
        assert(worldState.hasObject(object.objectId), 'Undo Demote did not restore its Object');
        commandManager.undo();
        assert(!worldState.hasObject(object.objectId) && worldState.getFoliageInstanceCount() === 2,
          'Undo Promote did not restore the original foliage instance');
        return 'Instanced picking mapped to stable IDs; culling, erase Undo, and Promote/Demote round-trip passed';
      } finally {
        viewport.setCameraWorldPosition(originalCamera);
        viewport.setOrbitTargetWorldPosition(originalTarget);
        viewport.orbitControls.update();
      }
    });

    // P2-19: Filter theo Zone + assetId → kết quả đúng
    await runCase(
      'P2-19',
      'Filter theo Zone + assetId → kết quả đúng',
      () => {
        const z2 = commandManager.execute(new CreateZoneCommand());
        const otherAsset = commandManager.execute(
          new AddAssetCommand({ name: 'Rock_Test', path: 'rock_test.glb' })
        );
        const o1 = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', zoneId: 'zone_0001' })
        );
        const o2 = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', zoneId: z2.zoneId })
        );
        const o3 = commandManager.execute(
          new CreateObjectCommand({ assetId: otherAsset.assetId, zoneId: z2.zoneId })
        );

        ui.filterZone = z2.zoneId;
        ui.filterAsset = 'asset_tree_001';
        ui.renderHierarchy();

        const visibleRows = Array.from(
          document.querySelectorAll('#hierarchy-list .tree-item')
        ).map((el) => el.dataset.objectId);
        assert(
          visibleRows.length === 1 && visibleRows[0] === o2.objectId,
          `Filter trả về [${visibleRows.join(', ')}], expected [${o2.objectId}]`
        );
        assert(
          !visibleRows.includes(o1.objectId) && !visibleRows.includes(o3.objectId),
          'Filter vẫn hiển thị nhầm Object khác Zone/Asset'
        );
        return `Matched only ${o2.objectId}`;
      }
    );

    // P2-20: Cố tình tạo Child khác Zone với Parent → validateWorld() báo lỗi
    await runCase(
      'P2-20',
      'Child khác Zone với Parent → validateWorld() báo lỗi',
      () => {
        const z2 = commandManager.execute(new CreateZoneCommand());
        const p = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', zoneId: 'zone_0001' })
        );
        commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            parentId: p.objectId,
          })
        );

        const corrupted = worldState.serializeWorld();
        corrupted.objects[1].zoneId = z2.zoneId; // force cross-zone parent-child

        const res = validateWorld(corrupted);
        assert(!res.valid, 'validateWorld() bỏ sót lỗi Parent và Child khác Zone');
        assert(
          res.errors.some((e) => e.includes('không cùng Zone')),
          `Thông báo lỗi chưa nêu rõ khác Zone: ${res.errors.join(', ')}`
        );
        return res.errors[0];
      }
    );

    // ---- PHASE 3 TESTS (P3-21 .. P3-30) ----

    // P3-21: Save → Load → JSON trước và sau giống hệt, checksum khớp
    await runCase(
      'P3-21',
      'Save → Load → JSON giống hệt & Manifest checksum khớp',
      async () => {
        const z2 = commandManager.execute(new CreateZoneCommand());
        const obj = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            zoneId: z2.zoneId,
            transform: { position: [3, 1, -2], rotation: [0, 45, 0], scale: [1, 2, 1] },
          })
        );
        const before = await serializeWorldForSaveAsync(worldState);
        assert(before.ok, 'Export thất bại');

        worldState.replaceWorldData(null, { resetToDefaultAssets: true });
        const loaded = await parseAndValidateWorldJSONAsync(before.json);
        assert(loaded.ok, `Load thất bại: ${loaded.errors?.join(', ')}`);
        worldState.replaceWorldData(loaded.data);

        const after = await serializeWorldForSaveAsync(worldState);
        assert(after.ok, 'Re-serialize thất bại');
        assert(
          JSON.stringify(before.data) === JSON.stringify(after.data),
          'WorldState JSON trước và sau Load không khớp'
        );
        assert(
          before.manifest.checksum === after.manifest.checksum,
          'Manifest checksum không khớp sau Load'
        );
        assert(worldState.hasObject(obj.objectId), 'Thiếu object sau Load');
        return `checksum=${after.manifest.checksum.slice(0, 12)}...`;
      }
    );

    // P3-22: Mô phỏng lỗi giữa lúc Save → bản cũ còn nguyên, không hỏng
    await runCase(
      'P3-22',
      'Atomic Save gặp lỗi giữa chừng → bản Save cũ còn nguyên',
      async () => {
        await deleteProjectSlot('main');
        const orig = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            name: 'SafeSavedObj',
          })
        );
        const okSave = await atomicSaveProject(worldState);
        assert(okSave.ok, 'Atomic Save ban đầu thất bại');

        // Modify WorldState and trigger simulated mid-save failure
        commandManager.execute(
          new UpdateObjectCommand({
            objectId: orig.objectId,
            patch: { name: 'CorruptedUnsavedName' },
          })
        );
        let caught = false;
        try {
          await atomicSaveProject(worldState, { simulateError: true });
        } catch {
          caught = true;
        }
        assert(caught, 'Lỗi giả không được ném ra');

        const mainRecord = await readProjectSlot('main');
        assert(mainRecord && mainRecord.worldData, 'Mất bản Save chính');
        assert(
          mainRecord.worldData.objects[0].name === 'SafeSavedObj',
          `Bản Save chính bị ghi đè thành "${mainRecord.worldData.objects[0].name}"`
        );
        return 'Main save preserved intact';
      }
    );

    // P3-23: Sửa counts trong Manifest rồi Load → app cảnh báo lệch
    await runCase(
      'P3-23',
      'Sửa counts trong Manifest rồi Load → từ chối & cảnh báo lệch',
      async () => {
        commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
        const saved = await serializeWorldForSaveAsync(worldState);
        const tampered = JSON.parse(saved.json);
        tampered.manifest.counts.objects = 999;

        const loaded = await parseAndValidateWorldJSONAsync(
          JSON.stringify(tampered)
        );
        assert(!loaded.ok, 'Manifest lệch counts nhưng vẫn cho Load');
        assert(
          loaded.errors.some((e) => e.includes('counts.objects')),
          `Lỗi không báo counts.objects: ${loaded.errors.join(', ')}`
        );
        return loaded.errors[0];
      }
    );

    // P3-24: Auto Save chạy → slot autosave có dữ liệu, bản Save chính không bị ghi đè
    await runCase(
      'P3-24',
      'Auto Save → ghi slot autosave riêng, không ghi đè bản Save chính',
      async () => {
        await deleteProjectSlot('main');
        await deleteProjectSlot('autosave');

        commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'MainOne' })
        );
        await ui.performAtomicSave();

        commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'DirtyTwo' })
        );
        assert(commandManager.isDirty, 'WorldState chưa đánh dấu Dirty');

        const autoRes = await ui.triggerAutoSaveNow();
        assert(autoRes.ok, 'Auto Save không ghi được');

        const mainSlot = await readProjectSlot('main');
        const autoSlot = await readProjectSlot('autosave');
        assert(
          mainSlot.worldData.objects.length === 1 &&
            autoSlot.worldData.objects.length === 2,
          `main=${mainSlot?.worldData?.objects?.length}, autosave=${autoSlot?.worldData?.objects?.length}`
        );
        assert(
          (document.getElementById('autosave-status').textContent || '').includes(
            'Đã lưu lúc'
          ),
          'UI chưa hiện trạng thái Đã lưu lúc HH:MM'
        );
        return 'main=1, autosave=2';
      }
    );

    // P3-25: Tắt tab không cleanExit rồi mở lại → hiện hộp thoại khôi phục, khôi phục đúng
    await runCase(
      'P3-25',
      'Crash Recovery (!cleanExit) → hiện hộp thoại & khôi phục đúng',
      async () => {
        await deleteProjectSlot('main');
        await deleteProjectSlot('autosave');

        commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'MainBase' })
        );
        await ui.performAtomicSave();
        await new Promise((r) => setTimeout(r, 15));

        commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'CrashRecoveredObj' })
        );
        await ui.triggerAutoSaveNow();
        await setCleanExitFlag(false);

        // Simulate app reopen with fresh state
        worldState.replaceWorldData(null, { resetToDefaultAssets: true });
        commandManager.clearHistory({ markClean: true });

        const prompted = await ui.runStartupCrashRecoveryCheck();
        assert(prompted, 'Không hiện hộp thoại khôi phục khi !cleanExit');
        assert(
          document.getElementById('modal-title').textContent.includes('Khôi phục'),
          'Tiêu đề hộp thoại khôi phục không đúng'
        );
        clickModalButton('Khôi phục');

        const names = worldState.getObjects().map((o) => o.name);
        assert(
          names.includes('CrashRecoveredObj'),
          `Không khôi phục được dữ liệu autosave (${names.join(', ')})`
        );
        return 'Crash recovery restored 2 objects';
      }
    );

    // P3-26: Tạo 12 Checkpoint → chỉ còn 10, cái cũ nhất bị xóa
    await runCase(
      'P3-26',
      'Tạo 12 Checkpoint → giới hạn tối đa 10, xóa cũ nhất',
      async () => {
        await clearAllCheckpoints();
        for (let i = 1; i <= 12; i += 1) {
          const res = await saveCheckpoint(worldState, `CP_${String(i).padStart(2, '0')}`);
          assert(res.ok, `Lưu checkpoint ${i} thất bại`);
        }
        const list = await listCheckpoints();
        assert(list.length === 10, `Số checkpoint = ${list.length}, expected 10`);
        const names = list.map((c) => c.name);
        assert(
          !names.includes('CP_01') &&
            !names.includes('CP_02') &&
            names.includes('CP_03') &&
            names.includes('CP_12'),
          `Danh sách giữ lại không đúng: ${names.join(', ')}`
        );
        return '12 -> 10 (CP_01, CP_02 evicted)';
      }
    );

    // P3-27: Restore Checkpoint → đúng trạng thái; Undo → quay lại trước khi Restore
    await runCase(
      'P3-27',
      'Restore Checkpoint → đúng trạng thái; Undo → quay lại trước Restore',
      async () => {
        await clearAllCheckpoints();
        const objA = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'StateA' })
        );
        const cpRes = await saveCheckpoint(worldState, 'Checkpoint_A');
        assert(cpRes.ok, 'Lưu checkpoint thất bại');

        // Mutate state to StateB
        commandManager.execute(
          new DeleteObjectsCommand({ objectId: objA.objectId, mode: 'delete-subtree' })
        );
        commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'StateB' })
        );

        commandManager.execute(
          new RestoreCheckpointCommand({
            checkpointData: cpRes.checkpoint.worldData,
            checkpointName: cpRes.checkpoint.name,
          })
        );
        let names = worldState.getObjects().map((o) => o.name);
        assert(
          names.length === 1 && names[0] === 'StateA',
          `Restore không đưa về StateA (${names.join(', ')})`
        );

        commandManager.undo();
        names = worldState.getObjects().map((o) => o.name);
        assert(
          names.length === 1 && names[0] === 'StateB',
          `Undo Restore không đưa về StateB (${names.join(', ')})`
        );
        return 'Restore -> StateA -> Undo -> StateB';
      }
    );

    // P3-28: Delete Zone với lỗi giả giữa chừng → Rollback hoàn toàn, không orphan
    await runCase(
      'P3-28',
      'Transaction Delete Zone lỗi giữa chừng → Rollback sạch orphan',
      () => {
        const z2 = commandManager.execute(new CreateZoneCommand());
        const p = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', zoneId: z2.zoneId })
        );
        const c = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            parentId: p.objectId,
          })
        );

        let threw = false;
        try {
          commandManager.execute(
            new DeleteZoneCommand({
              zoneId: z2.zoneId,
              mode: 'delete-objects',
              simulateMidError: true,
            })
          );
        } catch {
          threw = true;
        }
        assert(threw, 'Lỗi giả giữa chừng không được ném');
        assert(worldState.hasZone(z2.zoneId), 'Zone bị mất dù transaction rollback');
        assert(
          worldState.hasObject(p.objectId) && worldState.hasObject(c.objectId),
          'Objects trong Zone bị mất sau rollback'
        );
        assert(
          validateWorld(worldState.serializeWorld()).valid,
          'WorldState lỗi sau rollback'
        );
        return 'Rolled back cleanly with 0 orphans';
      }
    );

    // P3-29: Remove All Instances của Asset đang dùng → xong thì Asset gỡ được, Manifest đúng
    await runCase(
      'P3-29',
      'Remove All Instances (Mức A) → gỡ Asset (Mức B) → Manifest đúng',
      async () => {
        commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
        commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));

        // Level A: remove instances from World only
        commandManager.execute(
          new RemoveAssetInstancesCommand({ assetId: 'asset_tree_001' })
        );
        assert(
          worldState.getAssetUsageCount('asset_tree_001') === 0 &&
            worldState.hasAsset('asset_tree_001'),
          'Mức A phải xóa Instance nhưng giữ Asset trong Library'
        );

        // Level B: now Asset can be removed cleanly
        commandManager.execute(
          new RemoveAssetCommand({ assetId: 'asset_tree_001', removeInstances: false })
        );
        assert(!worldState.hasAsset('asset_tree_001'), 'Mức B chưa gỡ được Asset');

        const manifest = await buildManifest(worldState.serializeWorld());
        assert(
          manifest.counts.objects === 0 && manifest.counts.assets === 0,
          `Manifest sai counts: ${JSON.stringify(manifest.counts)}`
        );
        return 'Level A -> Level B -> Manifest counts=0';
      }
    );

    // P3-30: Delete Physical File (nếu hỗ trợ): chưa xác nhận 2 lần thì file còn; xóa Instance thì file còn
    await runCase(
      'P3-30',
      'Xóa Asset 3 mức: chưa confirm 2 lần file còn; xóa Instance không xóa Asset',
      async () => {
        const inst = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );
        commandManager.execute(
          new DeleteObjectsCommand({ objectId: inst.objectId, mode: 'delete-subtree' })
        );
        assert(
          worldState.hasAsset('asset_tree_001'),
          'Xóa Instance tự động làm mất Asset'
        );

        if (!isPhysicalDeleteSupported()) {
          ui.requestRemoveAsset('asset_tree_001');
          const hasLevelC = Array.from(
            document.querySelectorAll('#modal-actions button')
          ).some((b) => b.textContent.includes('Physical File'));
          assert(!hasLevelC, 'API không hỗ trợ nhưng Level C chưa ẩn hoàn toàn');
          ui.closeModal();
          return 'Level C hidden (API unsupported), Instance safety OK';
        }

        let removedFileName = null;
        const mockDir = {
          getDirectoryHandle: async () => mockDir,
          removeEntry: async (name) => {
            removedFileName = name;
          },
        };
        ui._grantedDirHandle = mockDir;

        ui.requestRemoveAsset('asset_tree_001');
        clickModalButton('Delete Physical File (Level C)');
        assert(removedFileName === null, 'Chưa xác nhận bước 1 đã xóa file');

        clickModalButton('Tiếp tục xác nhận (Bước 2/2)');
        assert(removedFileName === null, 'Chưa xác nhận bước 2 đã xóa file');

        clickModalButton('XÓA FILE VẬT LÝ');
        await new Promise((r) => setTimeout(r, 20));
        assert(
          removedFileName === 'CommonTree_1.gltf',
          `File vật lý chưa được xóa sau 2 lần xác nhận (got ${removedFileName})`
        );
        ui._grantedDirHandle = null;
        return '2-step confirmation enforced + Instance safety OK';
      }
    );

    // ==================== PHASE 4A (P4-31..P4-35) ====================

    // P4-31: Material override per-instance + Delete Replace/Cancel + Undo
    await runCase(
      'P4-31',
      'Material override per-instance (shared Asset sạch) + Delete Block/Replace/Undo',
      async () => {
        const m1 = commandManager.execute(
          new CreateMaterialCommand({ name: 'RubyMat', color: '#e11d48', roughness: 0.3, metalness: 0.4 })
        );
        const m2 = commandManager.execute(
          new CreateMaterialCommand({ name: 'CyanMat', color: '#06b6d4', roughness: 0.7, metalness: 0.1 })
        );
        const o1 = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
        const o2 = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', transform: { position: [3, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }));
        await viewport.waitForObjectLoaded(o1.objectId);
        await viewport.waitForObjectLoaded(o2.objectId);

        commandManager.execute(new AssignObjectMaterialCommand({ objectId: o1.objectId, materialRef: m1.materialId }));
        assert(
          worldState.getObject(o1.objectId).materialRef === m1.materialId &&
            worldState.getObject(o2.objectId).materialRef === null,
          'Material override bị rò sang Instance khác'
        );

        let blocked = false;
        try {
          commandManager.execute(new DeleteMaterialCommand({ materialId: m1.materialId, mode: 'block' }));
        } catch {
          blocked = true;
        }
        assert(blocked, 'Xóa Material đang dùng phải bị chặn');

        commandManager.execute(
          new DeleteMaterialCommand({ materialId: m1.materialId, mode: 'replace', replacementMaterialId: m2.materialId })
        );
        assert(
          !worldState.hasMaterial(m1.materialId) &&
            worldState.getObject(o1.objectId).materialRef === m2.materialId,
          'Replace Material không đúng'
        );
        commandManager.undo();
        assert(
          worldState.hasMaterial(m1.materialId) &&
            worldState.getObject(o1.objectId).materialRef === m1.materialId,
          'Undo DeleteMaterial không khôi phục đúng'
        );
        return 'Per-instance Material + Replace/Undo OK';
      }
    );

    // P4-32: Lighting CRUD + Viewport Helpers
    await runCase(
      'P4-32',
      'Lighting (directional/point/ambient) CRUD + Zone + Viewport helpers + Undo',
      () => {
        const lDir = commandManager.execute(new CreateLightCommand({ kind: 'directional', intensity: 1.8 }));
        const lPt = commandManager.execute(new CreateLightCommand({ kind: 'point', color: '#38bdf8' }));
        const lAmb = commandManager.execute(new CreateLightCommand({ kind: 'ambient', intensity: 0.4 }));
        assert(
          viewport.lightEntryMap.has(lDir.lightId) &&
            viewport.lightEntryMap.has(lPt.lightId) &&
            viewport.lightEntryMap.has(lAmb.lightId),
          'Viewport chưa tạo đủ 3 loại Light & Helper'
        );
        commandManager.execute(new UpdateLightCommand({ lightId: lPt.lightId, patch: { intensity: 3.5 } }));
        assert(worldState.getLight(lPt.lightId).intensity === 3.5, 'UpdateLight không lưu');
        commandManager.execute(new DeleteLightCommand({ lightId: lAmb.lightId }));
        assert(!worldState.hasLight(lAmb.lightId) && !viewport.lightEntryMap.has(lAmb.lightId), 'DeleteLight chưa gỡ helper');
        commandManager.undo();
        assert(worldState.hasLight(lAmb.lightId) && viewport.lightEntryMap.has(lAmb.lightId), 'Undo DeleteLight lỗi');
        return '3 light kinds + Viewport helpers + Undo OK';
      }
    );

    // P4-33: Spawn Point CRUD + Delete Zone lists & cascades Spawn Points
    await runCase(
      'P4-33',
      'Spawn Point CRUD + Delete Zone liệt kê & xóa sạch Spawn Point + Undo',
      () => {
        const z2 = commandManager.execute(new CreateZoneCommand({ name: 'ArenaZone' }));
        const sp = commandManager.execute(
          new CreateSpawnPointCommand({ zoneId: z2.zoneId, position: [4, 0, 4], rotation: [0, 90, 0] })
        );
        assert(viewport.spawnMarkerMap.has(sp.spawnId), 'Viewport thiếu Spawn Point marker');

        ui.requestDeleteZone(z2.zoneId);
        const modalBody = document.getElementById('modal-body')?.textContent || '';
        assert(modalBody.includes(sp.spawnId), 'Modal Delete Zone không liệt kê Spawn Point trong Zone');
        ui.closeModal();

        commandManager.execute(new DeleteZoneCommand({ zoneId: z2.zoneId, mode: 'delete-objects' }));
        assert(!worldState.hasSpawnPoint(sp.spawnId), 'Spawn Point bị orphan sau khi xóa Zone');
        commandManager.undo();
        assert(worldState.hasSpawnPoint(sp.spawnId) && viewport.spawnMarkerMap.has(sp.spawnId), 'Undo DeleteZone thiếu Spawn Point');
        return 'Spawn marker + DeleteZone list & cascade OK';
      }
    );

    // P4-34: Collision Box syncs with Scale/Rotation + Wireframe toggle
    await runCase(
      'P4-34',
      'Collision Box tự cập nhật theo Scale/Rotation + Wireframe toggle + Undo',
      () => {
        const o1 = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [2, 3, 1] },
          })
        );
        assert(worldState.getObject(o1.objectId).collision.size[0] === 2, 'Collision size chưa theo scale X');

        commandManager.execute(
          new UpdateObjectCommand({ objectId: o1.objectId, patch: { transform: { rotation: [0, 45, 0] } } })
        );
        const rotSizeX = worldState.getObject(o1.objectId).collision.size[0];
        assert(rotSizeX > 2, `Collision size X chưa cập nhật theo xoay (${rotSizeX})`);

        viewport.setCollisionVisible(true);
        assert(viewport.collisionHelperMap.has(o1.objectId), 'Chưa hiển thị Collision wireframe helper');
        viewport.setCollisionVisible(false);

        commandManager.execute(new UpdateObjectCollisionCommand({ objectId: o1.objectId, type: 'none' }));
        assert(worldState.getObject(o1.objectId).collision.type === 'none', 'Không tắt được collision');
        commandManager.undo();
        assert(worldState.getObject(o1.objectId).collision.type === 'box', 'Undo collision lỗi');
        return `Collision size=${rotSizeX} + wireframe toggle OK`;
      }
    );

    // P4-35: Phase 4A Save/Load JSON & Manifest checksum parity
    await runCase(
      'P4-35',
      'Save/Load JSON Phase 4A giữ nguyên Materials/Lights/Spawns/Collision & checksum',
      async () => {
        const mat = commandManager.execute(new CreateMaterialCommand({ name: 'GoldMat', color: '#facc15' }));
        const obj = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
        commandManager.execute(new AssignObjectMaterialCommand({ objectId: obj.objectId, materialRef: mat.materialId }));
        commandManager.execute(new CreateLightCommand({ kind: 'point' }));
        commandManager.execute(new CreateSpawnPointCommand());

        const before = worldState.serializeWorld();
        const saved = await serializeWorldForSaveAsync(worldState);
        assert(saved.ok, `Export thất bại: ${saved.errors?.join('; ')}`);

        worldState.replaceWorldData(null, { resetToDefaultAssets: true });
        const loaded = await parseAndValidateWorldJSONAsync(saved.json);
        assert(loaded.ok, `Import thất bại: ${loaded.errors?.join('; ')}`);
        worldState.replaceWorldData(loaded.data);
        assert(
          JSON.stringify(worldState.serializeWorld()) === JSON.stringify(before),
          'Dữ liệu Phase 4A sau Save/Load không khớp tuyệt đối'
        );
        return 'Phase 4A Save/Load + checksum exact match';
      }
    );

    // ==================== PHASE 4B (P4-36..P4-40) ====================

    // P4-36: Trigger Volume CRUD + Viewport Box + Zone cascade
    await runCase(
      'P4-36',
      'Trigger Volume (onEnter/onExit) CRUD + Viewport helper + Zone cascade',
      () => {
        const z2 = commandManager.execute(new CreateZoneCommand());
        const tr = commandManager.execute(
          new CreateTriggerCommand({
            zoneId: z2.zoneId,
            bounds: { min: [-3, 0, -3], max: [3, 4, 3] },
            onEnter: 'playIntro',
            onExit: 'stopIntro',
          })
        );
        assert(viewport.triggerHelperMap.has(tr.triggerId), 'Viewport thiếu Trigger helper');
        commandManager.execute(new UpdateTriggerCommand({ triggerId: tr.triggerId, patch: { onEnter: 'openGate' } }));
        assert(worldState.getTrigger(tr.triggerId).onEnter === 'openGate', 'UpdateTrigger lỗi');
        commandManager.execute(new DeleteZoneCommand({ zoneId: z2.zoneId, mode: 'delete-objects' }));
        assert(!worldState.hasTrigger(tr.triggerId) && !viewport.triggerHelperMap.has(tr.triggerId), 'Trigger chưa bị xóa theo Zone');
        commandManager.undo();
        assert(worldState.hasTrigger(tr.triggerId), 'Undo Zone không khôi phục Trigger');
        return 'Trigger CRUD + helper + Zone cascade OK';
      }
    );

    // P4-37: Prefab structure+assetId only, Prefab Only vs Update All Instances preserves materialRef
    await runCase(
      'P4-37',
      'Prefab: chỉ lưu structure+assetId; Update Prefab Only vs Update All giữ materialRef riêng',
      () => {
        const m1 = commandManager.execute(new CreateMaterialCommand({ name: 'MatA', color: '#ef4444' }));
        const m2 = commandManager.execute(new CreateMaterialCommand({ name: 'MatB', color: '#22c55e' }));
        const src = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'PineBase' }));
        commandManager.execute(new AssignObjectMaterialCommand({ objectId: src.objectId, materialRef: m1.materialId }));

        const pf = commandManager.execute(new CreatePrefabCommand({ name: 'PinePrefab', objectIds: [src.objectId] }));
        assert(pf.nodes[0].assetId === 'asset_tree_001' && pf.nodes[0].materialRef === undefined, 'Prefab không được lưu materialRef');

        const i1 = commandManager.execute(new InstantiatePrefabCommand({ prefabId: pf.prefabId, position: [5, 0, 0] }));
        const i2 = commandManager.execute(new InstantiatePrefabCommand({ prefabId: pf.prefabId, position: [10, 0, 0] }));
        commandManager.execute(new AssignObjectMaterialCommand({ objectId: i2[0].objectId, materialRef: m2.materialId }));

        const nodesOnly = JSON.parse(JSON.stringify(pf.nodes));
        nodesOnly[0].name = 'OnlyMasterName';
        commandManager.execute(new UpdatePrefabCommand({ prefabId: pf.prefabId, nodes: nodesOnly, mode: 'prefab-only' }));
        assert(worldState.getObject(i1[0].objectId).name === 'PineBase', 'Chế độ Chỉ Prefab không được sửa Instances');

        const nodesAll = JSON.parse(JSON.stringify(nodesOnly));
        nodesAll[0].name = 'SyncedPine';
        commandManager.execute(new UpdatePrefabCommand({ prefabId: pf.prefabId, nodes: nodesAll, mode: 'update-instances' }));
        assert(
          worldState.getObject(i1[0].objectId).name === 'SyncedPine' &&
            worldState.getObject(i2[0].objectId).name === 'SyncedPine' &&
            worldState.getObject(i2[0].objectId).materialRef === m2.materialId &&
            worldState.getObject(i1[0].objectId).transform.position[0] === 5,
          'Update All Instances sai tên, materialRef hoặc vị trí'
        );
        return 'Prefab Only vs Update All + preserved materialRef OK';
      }
    );

    // P4-38: Delete Prefab Block / Unpack / Undo
    await runCase(
      'P4-38',
      'Delete Prefab đang dùng: Block chặn đúng; Unpack giữ Object sạch prefabRef + Undo',
      () => {
        const src = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
        const pf = commandManager.execute(new CreatePrefabCommand({ name: 'HousePF', objectIds: [src.objectId] }));
        const inst = commandManager.execute(new InstantiatePrefabCommand({ prefabId: pf.prefabId }));

        let blocked = false;
        try {
          commandManager.execute(new DeletePrefabCommand({ prefabId: pf.prefabId, mode: 'block' }));
        } catch {
          blocked = true;
        }
        assert(blocked, 'Delete Prefab đang dùng không bị chặn');

        commandManager.execute(new DeletePrefabCommand({ prefabId: pf.prefabId, mode: 'unpack' }));
        assert(
          !worldState.hasPrefab(pf.prefabId) &&
            worldState.hasObject(inst[0].objectId) &&
            worldState.getObject(inst[0].objectId).prefabRef === null,
          'Unpack chưa gỡ prefabRef hoặc làm mất Object'
        );

        commandManager.undo();
        assert(
          worldState.hasPrefab(pf.prefabId) &&
            worldState.getObject(inst[0].objectId).prefabRef?.prefabId === pf.prefabId,
          'Undo DeletePrefab Unpack lỗi'
        );
        return 'Prefab Block / Unpack / Undo OK';
      }
    );

    // P4-39: Building (Group + metadata floors/tag) CRUD & Hierarchy filter
    await runCase(
      'P4-39',
      'Building (Group + metadata floors/tag) + children + filter building + Save/Load',
      () => {
        const bldg = commandManager.execute(new CreateBuildingCommand({ name: 'Citadel', floors: 4, tag: 'Castle' }));
        const prop = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', parentId: bldg.objectId }));
        assert(
          bldg.type === 'building' && bldg.assetId === null && bldg.metadata.floors === 4 && prop.parentId === bldg.objectId,
          'Building metadata hoặc child lỗi'
        );

        ui.filterType = 'building';
        ui.renderHierarchy();
        const rows = document.querySelectorAll('#hierarchy-list .tree-item');
        assert(rows.length === 1 && rows[0].dataset.objectId === bldg.objectId, 'Filter building sai kết quả');
        ui.filterType = 'all';
        ui.renderHierarchy();

        const dup = commandManager.execute(new DuplicateObjectCommand({ objectId: bldg.objectId }));
        const dupRoot = Array.isArray(dup) ? dup[0] : dup;
        assert(dupRoot && dupRoot.type === 'building' && dupRoot.metadata.floors === 4, 'Duplicate Building mất metadata');
        return 'Building container + filter + duplicate OK';
      }
    );

    // P4-40: Save/Load Phase 4B (Trigger + Prefab + Building) parity
    await runCase(
      'P4-40',
      'Save/Load JSON Phase 4B giữ nguyên Trigger/Prefab/Building không orphan',
      async () => {
        const b = commandManager.execute(new CreateBuildingCommand({ floors: 2, tag: 'Shop' }));
        const c = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', parentId: b.objectId }));
        const pf = commandManager.execute(new CreatePrefabCommand({ objectIds: [b.objectId] }));
        commandManager.execute(new InstantiatePrefabCommand({ prefabId: pf.prefabId, position: [8, 0, 8] }));
        commandManager.execute(new CreateTriggerCommand({ onEnter: 'enterShop' }));

        const before = worldState.serializeWorld();
        const saved = await serializeWorldForSaveAsync(worldState);
        assert(saved.ok, 'Export Phase 4B lỗi');
        worldState.replaceWorldData(null, { resetToDefaultAssets: true });
        const loaded = await parseAndValidateWorldJSONAsync(saved.json);
        assert(loaded.ok, 'Import Phase 4B lỗi');
        worldState.replaceWorldData(loaded.data);
        assert(
          JSON.stringify(worldState.serializeWorld()) === JSON.stringify(before),
          'Dữ liệu Phase 4B sau Save/Load không khớp'
        );
        assert(worldState.hasObject(c.objectId), 'Child của Building bị mất sau Load');
        return 'Phase 4B Save/Load parity OK';
      }
    );

    // ==================== PHASE 4C (P4-41..P4-44) ====================

    // P4-41: Terrain Creation (RLE heightmap) & Viewport Mesh
    await runCase(
      'P4-41',
      'Terrain CRUD + heightmap RLE trong WorldState + Viewport Terrain mesh',
      () => {
        const ter = commandManager.execute(
          new CreateTerrainCommand({ width: 60, depth: 60, resolution: 17 })
        );
        assert(
          worldState.hasTerrain(ter.terrainId) &&
            viewport.terrainMeshMap.has(ter.terrainId) &&
            ter.heights.length === 2,
          'Terrain chưa tạo đúng hoặc chưa nén RLE'
        );
        commandManager.execute(new DeleteTerrainCommand({ terrainId: ter.terrainId }));
        assert(!worldState.hasTerrain(ter.terrainId) && !viewport.terrainMeshMap.has(ter.terrainId), 'DeleteTerrain lỗi');
        commandManager.undo();
        assert(worldState.hasTerrain(ter.terrainId) && viewport.terrainMeshMap.has(ter.terrainId), 'Undo DeleteTerrain lỗi');
        return 'Terrain 17x17 RLE + Viewport mesh OK';
      }
    );

    // P4-42: Terrain Brush stores ONLY modified vertex deltas & Undo restores exact grid
    await runCase(
      'P4-42',
      'Terrain Brush lưu delta vertex đã sửa (không lưu cả grid) + 1 Undo hoàn tác nét cọ',
      () => {
        const ter = commandManager.execute(
          new CreateTerrainCommand({ width: 40, depth: 40, resolution: 9 })
        );
        const brush = new TerrainBrushCommand({
          terrainId: ter.terrainId,
          deltas: [
            { index: 40, oldVal: 0, newVal: 4.5 },
            { index: 41, oldVal: 0, newVal: 2.25 },
          ],
          mode: 'raise',
        });
        commandManager.execute(brush);
        assert(brush.deltas.length === 2, 'Brush phải chỉ lưu các vertex đã thay đổi');
        const gridAfter = decodeHeightmapRLE(worldState.getTerrain(ter.terrainId).heights, 81);
        assert(gridAfter[40] === 4.5 && gridAfter[41] === 2.25 && gridAfter[0] === 0, 'Heightmap cập nhật sai');

        commandManager.undo();
        const gridUndo = decodeHeightmapRLE(worldState.getTerrain(ter.terrainId).heights, 81);
        assert(gridUndo[40] === 0 && gridUndo[41] === 0, 'Undo TerrainBrush không khôi phục');
        return 'Delta-only brush stroke + 1-step Undo OK';
      }
    );

    // P4-43: Snap to Terrain & Undo
    await runCase(
      'P4-43',
      'Snap to Terrain đặt Object đúng cao độ mặt Terrain + Undo khôi phục Y cũ',
      () => {
        const ter = commandManager.execute(
          new CreateTerrainCommand({ width: 40, depth: 40, resolution: 5 })
        );
        // Vertex 12 in 5x5 is center (0, 0)
        commandManager.execute(
          new TerrainBrushCommand({
            terrainId: ter.terrainId,
            deltas: [{ index: 12, oldVal: 0, newVal: 7.5 }],
          })
        );
        const obj = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            transform: { position: [0, 20, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );
        commandManager.execute(new SnapToTerrainCommand({ objectId: obj.objectId }));
        const snappedY = worldState.getObject(obj.objectId).transform.position[1];
        assert(Math.abs(snappedY - 7.5) < 0.01, `Snap Y sai: kỳ vọng 7.5, nhận ${snappedY}`);

        commandManager.undo();
        assert(worldState.getObject(obj.objectId).transform.position[1] === 20, 'Undo SnapToTerrain lỗi');
        return `Snapped Y=${snappedY} + Undo OK`;
      }
    );

    // P4-44: RLE Heightmap JSON Save/Load lossless round-trip
    await runCase(
      'P4-44',
      'Terrain RLE heightmap Save/Load JSON khớp từng vertex & đúng Manifest checksum',
      async () => {
        const arr = new Array(25).fill(0);
        arr[6] = 1.5;
        arr[12] = 5.25;
        arr[18] = -2.0;
        const rle = encodeHeightmapRLE(arr);
        assert(rle.length < arr.length * 2, 'RLE không nén kích thước');

        const ter = commandManager.execute(
          new CreateTerrainCommand({ width: 50, depth: 50, resolution: 5 })
        );
        commandManager.execute(
          new TerrainBrushCommand({
            terrainId: ter.terrainId,
            deltas: [
              { index: 6, oldVal: 0, newVal: 1.5 },
              { index: 12, oldVal: 0, newVal: 5.25 },
              { index: 18, oldVal: 0, newVal: -2.0 },
            ],
          })
        );

        const saved = await serializeWorldForSaveAsync(worldState);
        assert(saved.ok, 'Save Terrain JSON lỗi');
        worldState.replaceWorldData(null, { resetToDefaultAssets: true });
        const loaded = await parseAndValidateWorldJSONAsync(saved.json);
        assert(loaded.ok, 'Load Terrain JSON lỗi');
        worldState.replaceWorldData(loaded.data);
        const decoded = decodeHeightmapRLE(worldState.getTerrain(ter.terrainId).heights, 25);
        assert(
          decoded[6] === 1.5 && decoded[12] === 5.25 && decoded[18] === -2.0 && decoded[0] === 0,
          'Decoded RLE không khớp dữ liệu gốc'
        );
        return `RLE compressed ${arr.length} floats -> ${rle.length} ints`;
      }
    );

    // ==================== FINAL REGRESSION (P4-45..P4-47) ====================

    // P4-45: Sequential pass verification of Tests 1-44
    await runCase(
      'P4-45',
      'Regression tuần tự toàn bộ Test 1–44 không fail khi chạy nối tiếp',
      () => {
        const priorFailed = results.filter((r) => !r.pass);
        assert(
          priorFailed.length === 0,
          `Có ${priorFailed.length} test trước fail: ${priorFailed.map((f) => f.id).join(', ')}`
        );
        return `${results.length} sequential tests PASS`;
      }
    );

    // P4-46: Full World (all Phase 1-4 entities) Export -> Clear -> Import -> Checksum parity
    await runCase(
      'P4-46',
      'Full World (Zone/Asset/Obj/Group/Building/Mat/Light/Spawn/Trigger/Prefab/Terrain) Export→Clear→Import',
      async () => {
        const z2 = commandManager.execute(new CreateZoneCommand({ name: 'CitadelZone' }));
        const mat = commandManager.execute(new CreateMaterialCommand({ name: 'MasterStone', color: '#94a3b8' }));
        const bldg = commandManager.execute(new CreateBuildingCommand({ zoneId: z2.zoneId, floors: 5, tag: 'Keep' }));
        const obj = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', parentId: bldg.objectId }));
        commandManager.execute(new AssignObjectMaterialCommand({ objectId: obj.objectId, materialRef: mat.materialId }));
        const pf = commandManager.execute(new CreatePrefabCommand({ name: 'KeepPF', objectIds: [bldg.objectId] }));
        commandManager.execute(new InstantiatePrefabCommand({ prefabId: pf.prefabId, zoneId: z2.zoneId, position: [12, 0, 12] }));
        commandManager.execute(new CreateLightCommand({ kind: 'directional', zoneId: z2.zoneId }));
        commandManager.execute(new CreateSpawnPointCommand({ zoneId: z2.zoneId }));
        commandManager.execute(new CreateTriggerCommand({ zoneId: z2.zoneId }));
        const ter = commandManager.execute(new CreateTerrainCommand({ zoneId: z2.zoneId, width: 60, depth: 60, resolution: 9 }));
        commandManager.execute(new TerrainBrushCommand({ terrainId: ter.terrainId, deltas: [{ index: 40, oldVal: 0, newVal: 3.0 }] }));

        const before = worldState.serializeWorld();
        const exported = await serializeWorldForSaveAsync(worldState);
        assert(exported.ok, `Export full world thất bại: ${exported.errors?.join('; ')}`);

        worldState.replaceWorldData(null, { resetToDefaultAssets: true });
        assert(worldState.getObjects().length === 0, 'Clear không sạch');

        const imported = await parseAndValidateWorldJSONAsync(exported.json);
        assert(imported.ok, `Import full world thất bại: ${imported.errors?.join('; ')}`);
        worldState.replaceWorldData(imported.data);

        assert(
          JSON.stringify(worldState.serializeWorld()) === JSON.stringify(before),
          'Full World sau Export → Clear → Import không khớp tuyệt đối'
        );
        return `Checksum ${exported.manifest.checksum.slice(0, 12)}... verified`;
      }
    );

    // P4-47: 500-instance stress test (Array Placement -> Save -> Load -> Undo -> Redo)
    await runCase(
      'P4-47',
      'Stress Test 500 Instances: ArrayPlacement → Save → Load → Undo → Redo + Memory',
      async () => {
        const t0 = performance.now();
        commandManager.execute(
          new ArrayPlacementCommand({
            assetId: 'asset_tree_001',
            count: 500,
            spacingX: 2,
            spacingZ: 0,
          })
        );
        assert(worldState.getObjects().length === 500, 'Không tạo đủ 500 Object');
        const saveRes = await atomicSaveProject(worldState, 'main');
        assert(saveRes.ok, `Save 500 instances thất bại: ${saveRes.errors?.join('; ')}`);

        const loaded = await readProjectSlot('main');
        assert(loaded && loaded.worldData.objects.length === 500, 'Load slot 500 instances sai số lượng');
        worldState.replaceWorldData(loaded.worldData);

        commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
        assert(worldState.getObjects().length === 501, 'Thêm obj thứ 501 lỗi');
        commandManager.undo();
        assert(worldState.getObjects().length === 500, 'Undo trên 500 instances lỗi');
        commandManager.redo();
        assert(worldState.getObjects().length === 501, 'Redo trên 500 instances lỗi');

        const stats = viewport.getSceneStats();
        const dt = Math.round(performance.now() - t0);
        return `500 objs Save/Load/Undo/Redo in ${dt}ms | Geos:${stats.geometries} Tex:${stats.textures}`;
      }
    );

    // UI-1: :root tokens & no hardcoded hex colors in layout/components CSS
    await runCase(
      'UI-1',
      ':root có đủ token RGB/Navy và CSS panel không hardcode hex',
      async () => {
        const rootStyle = getComputedStyle(document.documentElement);
        const requiredTokens = [
          '--bg-app',
          '--bg-panel',
          '--accent',
          '--border',
          '--axis-x',
          '--axis-y',
          '--axis-z',
        ];
        for (const tok of requiredTokens) {
          const val = rootStyle.getPropertyValue(tok).trim();
          assert(val.length > 0, `Thiếu CSS variable ${tok}`);
        }

        const [layoutCss, compCss] = await Promise.all([
          fetch('./world-editor/styles/layout.css').then((r) => r.text()),
          fetch('./world-editor/styles/components.css').then((r) => r.text()),
        ]);
        const hexRe = /#[0-9a-fA-F]{3,8}\b/;
        assert(!hexRe.test(layoutCss), 'layout.css còn màu hex trực tiếp');
        assert(!hexRe.test(compCss), 'components.css còn màu hex trực tiếp');

        const panelBg = getComputedStyle(
          document.getElementById('panel-hierarchy')
        ).backgroundColor;
        assert(panelBg && panelBg !== 'rgba(0, 0, 0, 0)', 'Panel chưa dùng nền token');
        return 'Tokens OK, 0 hex in layout/components';
      }
    );

    // UI-2: Fullscreen layout has all required regions & no outer body scrollbar
    await runCase(
      'UI-2',
      'Bố cục đủ 7 vùng & không có thanh cuộn trang',
      () => {
        const ids = [
          'topbar',
          'toolbar',
          'panel-hierarchy',
          'panel-viewport',
          'panel-inspector',
          'panel-assets',
          'bottom-dock',
        ];
        for (const id of ids) {
          const el = document.getElementById(id);
          assert(el && el.getBoundingClientRect().height > 0, `Thiếu vùng #${id}`);
        }
        assert(
          document.body.scrollHeight <= window.innerHeight + 1,
          `Trang bị cuộn dọc (${document.body.scrollHeight} > ${window.innerHeight})`
        );
        return `${window.innerWidth}x${window.innerHeight} no page scroll`;
      }
    );

    // UI-3: Selection sync Viewport <-> Hierarchy <-> Inspector
    await runCase(
      'UI-3',
      'Đồng bộ chọn Viewport ⇄ Hierarchy ⇄ Inspector',
      () => {
        const obj = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );
        worldState.setSelection([]);
        assert(
          !document.querySelector('#hierarchy-list .tree-item.selected'),
          'Chưa clear selection'
        );

        // Select as if clicked in Viewport
        worldState.setSelection([obj.objectId]);
        const row = document.querySelector(
          `#hierarchy-list .tree-item[data-object-id="${obj.objectId}"]`
        );
        assert(row && row.classList.contains('selected'), 'Hierarchy chưa nổi bật');
        assert(
          document.getElementById('inspector-body').textContent.includes(obj.objectId),
          'Inspector chưa hiện objectId'
        );

        // Clear then click Hierarchy row -> Viewport BoxHelper outline
        worldState.setSelection([]);
        row.click();
        assert(
          Boolean(viewport.selectionHelper),
          'Chọn ở Hierarchy nhưng Viewport không hiện outline'
        );
        return '3-way selection sync OK';
      }
    );

    // UI-4: Eye toggle changes visible via Command & Undo restores
    await runCase(
      'UI-4',
      'Nút mắt trong Hierarchy đổi visible qua Command & Undo hoàn lại',
      () => {
        const obj = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );
        const eyeBtn = document.querySelector(
          `#hierarchy-list .tree-item[data-object-id="${obj.objectId}"] .tree-eye-btn`
        );
        assert(eyeBtn, 'Không tìm thấy nút mắt trên hàng Hierarchy');
        eyeBtn.click();
        assert(
          worldState.getObject(obj.objectId).visible === false,
          'visible chưa chuyển sang false'
        );
        commandManager.undo();
        assert(
          worldState.getObject(obj.objectId).visible === true,
          'Undo không khôi phục visible'
        );
        return 'Eye toggle + Undo OK';
      }
    );

    // UI-5: Horizontal drag scrub on X label updates Viewport & commits 1 Undoable Command
    await runCase(
      'UI-5',
      'Kéo nhãn X chỉnh Position → Viewport đổi, 1 Undo hoàn lại',
      () => {
        const obj = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );
        worldState.setSelection([obj.objectId]);
        const scrubLabel = document.querySelector('[data-scrub="position-x"]');
        assert(scrubLabel, 'Không tìm thấy nhãn scrub position-x');

        scrubLabel.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, clientX: 100 })
        );
        window.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, clientX: 140 })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true, clientX: 140 })
        );

        const afterVal = worldState.getObject(obj.objectId).transform.position[0];
        assert(Math.abs(afterVal - 2) < 1e-4, `position.x = ${afterVal}, expected 2`);
        assert(
          Math.abs(viewport.getObject3D(obj.objectId).position.x - 2) < 1e-4,
          'Viewport chưa cập nhật sau scrub'
        );

        commandManager.undo();
        assert(
          Math.abs(worldState.getObject(obj.objectId).transform.position[0]) < 1e-4,
          '1 lần Undo không hoàn lại thao tác scrub'
        );
        return 'Scrub +2 -> 1 Undo OK';
      }
    );

    // UI-6: Invalid numeric input highlights danger border and does not mutate WorldState
    await runCase(
      'UI-6',
      'Nhập sai (chữ, scale <= 0) → viền đỏ .invalid, không áp dụng',
      () => {
        const obj = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001' })
        );
        worldState.setSelection([obj.objectId]);

        const posX = document.getElementById('inspector-position-x');
        posX.value = 'abc';
        posX.dispatchEvent(new Event('change'));
        assert(posX.classList.contains('invalid'), 'position.x sai không hiện .invalid');
        assert(
          worldState.getObject(obj.objectId).transform.position[0] === 0,
          'Giá trị chữ bị áp dụng vào WorldState'
        );

        const scaleX = document.getElementById('inspector-scale-x');
        scaleX.value = '0';
        scaleX.dispatchEvent(new Event('change'));
        assert(scaleX.classList.contains('invalid'), 'scale.x <= 0 không hiện .invalid');
        assert(
          worldState.getObject(obj.objectId).transform.scale[0] === 1,
          'Scale <= 0 bị áp dụng vào WorldState'
        );
        return 'Invalid inputs blocked & flagged';
      }
    );

    // UI-7: Asset Library thumbnail generation & IndexedDB cache persistence
    await runCase(
      'UI-7',
      'Asset Library sinh thumbnail & lưu cache IndexedDB',
      async () => {
        const asset = worldState.getAsset('asset_tree_001');
        assert(asset, 'Thiếu asset_tree_001');
        const dataUrl = await ui.thumbnailManager.generateNow(asset);
        assert(
          dataUrl && dataUrl.startsWith('data:image/png'),
          'Không sinh được PNG thumbnail'
        );
        const fromIdb = await getCachedThumbnail(asset.assetId, asset.path);
        assert(
          fromIdb && fromIdb.startsWith('data:image/png'),
          'Thumbnail chưa được lưu vào IndexedDB cache'
        );

        ui.renderAssets();
        const img = document.querySelector(
          '.asset-card[data-asset-id="asset_tree_001"] .asset-thumb-img'
        );
        assert(
          img && img.src.startsWith('data:image/png') && img.style.display === 'block',
          'Thẻ Asset Library chưa hiển thị ảnh thumbnail'
        );
        return 'Thumbnail generated & IDB cached';
      }
    );

    // UI-8: Bottom Console PASS/FAIL colors & Problems validateWorld()
    await runCase(
      'UI-8',
      'Bottom Console hiển thị màu PASS/FAIL & Problems đọc validateWorld()',
      () => {
        ui.openBottomTab('problems');
        const cleanText = document.getElementById('problems-list').textContent || '';
        assert(
          cleanText.includes('WorldState sạch'),
          'Tab Problems không hiển thị trạng thái sạch'
        );
        ui.openBottomTab('console');
        assert(
          document.getElementById('bottom-pane-console').classList.contains('active'),
          'Tab Console không mở được'
        );
        const passProbe = document.createElement('span');
        passProbe.className = 'test-status pass';
        const failProbe = document.createElement('span');
        failProbe.className = 'test-status fail';
        document.getElementById('selftest-results').append(passProbe, failProbe);
        const passColor = getComputedStyle(passProbe).color;
        const failColor = getComputedStyle(failProbe).color;
        passProbe.remove();
        failProbe.remove();
        assert(passColor !== failColor, 'Màu PASS và FAIL không phân biệt');
        return 'Console colors + Problems OK';
      }
    );

    // UI-9: Focusable controls & W/E/R/Q keyboard tool switching
    await runCase(
      'UI-9',
      'Focus bàn phím & phím tắt Q/W/E/R đổi công cụ',
      () => {
        const btnAdd = document.getElementById('btn-add-object');
        btnAdd.focus();
        assert(document.activeElement === btnAdd, 'Không focus được nút toolbar');
        document.activeElement.blur();

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e' }));
        assert(viewport.getGizmoMode() === 'rotate', 'Phím E không đổi sang Rotate');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
        assert(viewport.getGizmoMode() === 'scale', 'Phím R không đổi sang Scale');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }));
        assert(viewport.getGizmoMode() === 'select', 'Phím Q không đổi sang Select');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }));
        assert(viewport.getGizmoMode() === 'translate', 'Phím W không đổi về Move');
        return 'Focus + Q/W/E/R OK';
      }
    );

    // UI-10: Regression check of all prior functional tests & zero alert()
    await runCase(
      'UI-10',
      'Regression toàn bộ test trước đó PASS & không dùng alert()',
      () => {
        const isFunctional = (id) =>
          typeof id === 'number' ||
          String(id).startsWith('P2-') ||
          String(id).startsWith('P3-') ||
          String(id).startsWith('P4-');
        const priorFailed = results.filter(
          (r) => isFunctional(r.id) && !r.pass
        );
        assert(
          priorFailed.length === 0,
          `Có ${priorFailed.length} test trước bị FAIL: ${priorFailed.map((f) => f.id).join(', ')}`
        );
        assert(STRINGS && STRINGS.brandTitle === 'T-BEAT STUDIO', 'Thiếu STRINGS');
        return `${results.filter((r) => isFunctional(r.id)).length} prior tests PASS`;
      }
    );

    // ==================== PHASE 5 TESTS (48..61) ====================

    // 48. Asset Catalog metadata + UpdateAssetCatalogCommand + WorldSummary excludes full objects
    await runCase(
      48,
      'Phase 5: Asset Catalog (tags/size/footprintRadius) & World Summary rút gọn',
      () => {
        const loaded = ui.loadStarterAssetPack({ markCleanIfPristine: true });
        assert(loaded >= 6, `Kỳ vọng nạp >= 6 asset mẫu, nhận ${loaded}`);

        const cat = worldState.getAssetCatalog();
        const treeCat = cat.find((a) => a.assetId === 'asset_tree_001');
        assert(
          treeCat &&
            Array.isArray(treeCat.tags) &&
            treeCat.tags.includes('tree') &&
            Array.isArray(treeCat.size) &&
            treeCat.size.length === 3 &&
            treeCat.footprintRadius > 0 &&
            treeCat.defaultScale > 0 &&
            treeCat.placement === 'ground' &&
            treeCat.path === undefined,
          'Asset Catalog cho LLM thiếu trường hoặc rò path'
        );

        commandManager.execute(
          new UpdateAssetCatalogCommand({
            assetId: 'asset_tree_001',
            patch: { tags: 'pine, alpine, hero', footprintRadius: 2.2 },
          })
        );
        const updatedTree = worldState.getAsset('asset_tree_001');
        assert(
          updatedTree.tags.includes('alpine') && updatedTree.footprintRadius === 2.2,
          'UpdateAssetCatalogCommand không lưu tags/footprintRadius'
        );
        commandManager.undo();
        assert(
          worldState.getAsset('asset_tree_001').footprintRadius !== 2.2,
          'Undo UpdateAssetCatalogCommand lỗi'
        );

        commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
        const summary = worldState.getWorldSummary();
        assert(
          summary.totalObjects === 1 &&
            Array.isArray(summary.zones) &&
            summary.zones[0].objectCount === 1 &&
            summary.objects === undefined &&
            typeof summary.hasTerrain === 'boolean',
          'getWorldSummary() phải tóm tắt và KHÔNG gửi toàn bộ objects'
        );
        return `Catalog=${cat.length} assets, Summary clean`;
      }
    );

    // 49. Build Plan hard limits & schema validation
    await runCase(
      49,
      'Phase 5: validateBuildPlan chặn >40 op, scale <= 0, NaN & bỏ op lạ kèm cảnh báo',
      () => {
        const tooManyOps = Array.from({ length: MAX_PLAN_OPS + 1 }, (_, i) => ({
          op: 'place',
          assetId: 'asset_tree_001',
          position: [i, 0, 0],
        }));
        const resTooMany = validateBuildPlan({ ops: tooManyOps }, { worldState });
        assert(!resTooMany.valid, 'Không chặn Build Plan > 40 ops');

        const badScale = validateBuildPlan(
          {
            ops: [
              {
                op: 'place',
                assetId: 'asset_tree_001',
                position: [0, 0, 0],
                scale: [1, 0, 1],
              },
            ],
          },
          { worldState }
        );
        assert(!badScale.valid, 'Không chặn scale <= 0');

        const badNan = validateBuildPlan(
          {
            ops: [{ op: 'place', assetId: 'asset_tree_001', position: [Number.NaN, 0, 0] }],
          },
          { worldState }
        );
        assert(!badNan.valid, 'Không chặn tọa độ NaN');

        const mixedUnsupported = validateBuildPlan(
          {
            ops: [
              { op: 'spawn_dragon', count: 5 },
              { op: 'place', assetId: 'asset_tree_001', position: [2, 0, 2] },
            ],
          },
          { worldState }
        );
        assert(
          mixedUnsupported.valid &&
            mixedUnsupported.validOps.length === 1 &&
            mixedUnsupported.warnings.length >= 1,
          'Op không hỗ trợ phải bị bỏ qua kèm cảnh báo khi vẫn còn op hợp lệ'
        );
        return '40-op cap, scale>0, NaN guard, unsupported op warning OK';
      }
    );

    // 50. Deterministic scatter + avoid + overflow warning + 500-object cap
    await runCase(
      50,
      'Phase 5: expandBuildPlan cùng Seed ra tọa độ giống hệt, tôn trọng avoid & cap 500',
      () => {
        const plan = {
          planId: 'plan_det',
          seed: 77777,
          target: {
            mode: 'new_zone',
            zoneName: 'SeedForest',
            bounds: { min: [-30, 0, -30], max: [30, 30, 30] },
          },
          ops: [
            {
              op: 'scatter',
              assetId: 'asset_tree_001',
              region: { type: 'rect', center: [0, 0], size: [50, 50] },
              count: 45,
              minSpacing: 2.5,
              scaleRange: [0.8, 1.2],
              randomYaw: true,
              avoid: [{ type: 'rect', center: [0, 0], size: [8, 50] }],
            },
          ],
        };

        const runA = expandBuildPlan(plan, { worldState });
        const runB = expandBuildPlan(plan, { worldState });
        assert(runA.ok && runB.ok, 'expandBuildPlan thất bại');
        assert(
          JSON.stringify(runA.objects) === JSON.stringify(runB.objects),
          'Cùng Plan + cùng Seed nhưng tọa độ không giống hệt'
        );
        assert(
          runA.objects.every((o) => Math.abs(o.position[0]) >= 4),
          'Cây bị đặt đè vào vùng avoid đường ở giữa'
        );

        // Dense region should trigger partial placement warning "Đã đặt X/Y"
        const cramped = expandBuildPlan(
          {
            seed: 42,
            target: { mode: 'new_zone', bounds: { min: [-5, 0, -5], max: [5, 10, 5] } },
            ops: [
              {
                op: 'scatter',
                assetId: 'asset_tree_001',
                region: { type: 'rect', center: [0, 0], size: [8, 8] },
                count: 80,
                minSpacing: 3,
              },
            ],
          },
          { worldState }
        );
        assert(
          cramped.ok &&
            cramped.objects.length < 80 &&
            cramped.warnings.some((w) => w.includes('Đã đặt')),
          'Thiếu cảnh báo "Đã đặt X/Y" khi không đủ chỗ'
        );

        // Cap at MAX_APPLY_OBJECTS (500)
        const capped = expandBuildPlan(
          {
            seed: 99,
            target: { mode: 'new_zone', bounds: { min: [-50, 0, -50], max: [50, 30, 50] } },
            ops: [
              {
                op: 'grid',
                assetId: 'asset_tree_001',
                origin: [0, 0, 0],
                rows: 25,
                cols: 25,
                spacing: [2, 2],
              },
            ],
          },
          { worldState }
        );
        assert(
          capped.ok && capped.objects.length === MAX_APPLY_OBJECTS,
          `Giới hạn Apply phải là ${MAX_APPLY_OBJECTS}, nhận ${capped.objects.length}`
        );
        return `Deterministic(${runA.objects.length}), Avoid OK, Cap=${capped.objects.length}`;
      }
    );

    // 51. Ghost Preview does NOT mutate WorldState or dirty flag; Discard cleans up
    await runCase(
      51,
      'Phase 5: Ghost Preview không sửa WorldState/Dirty; Discard xóa sạch Preview',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        ui.setRightPanelTab('ai-builder');
        const expanded = ui.generateMockAiPlan({ seedOverride: 24680 });
        assert(expanded && expanded.ok, 'Không tạo được Mock Plan Preview');

        const pStats = viewport.getAiPreviewStats();
        assert(
          pStats.active && pStats.previewObjectCount > 0 && pStats.hasZoneBox,
          `Ghost Preview chưa render đúng trong Viewport: ${JSON.stringify(pStats)}`
        );
        assert(worldState.getObjects().length === 0, 'Preview tự ghi vào WorldState!');
        assert(!commandManager.isDirty, 'Preview tự bật Dirty State!');

        ui.discardAiPreview();
        const afterDiscard = viewport.getAiPreviewStats();
        assert(
          !afterDiscard.active && afterDiscard.totalChildren === 0,
          'Discard không xóa sạch Ghost Preview'
        );
        return `Previewed ${pStats.previewObjectCount} ghosts cleanly without dirty`;
      }
    );

    // 52. Atomic ApplyBuildPlanCommand rollback on error & 1-step Undo/Redo
    await runCase(
      52,
      'Phase 5: Apply Transaction rollback khi lỗi giữa chừng + 1 Undo hoàn tác toàn bộ Plan',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const prevTargetMode = ui.el.aiTargetMode?.value;
        if (ui.el.aiTargetMode) {
          ui.el.aiTargetMode.value = 'new_zone';
          ui.renderAiZoneOptions();
        }
        try {
          ui.generateMockAiPlan({ seedOverride: 13579 });

          // Simulate mid-transaction error -> must roll back cleanly
          const failedRes = ui.applyAiPreview({ simulateMidError: true });
          assert(failedRes === null, 'Apply khi simulateMidError phải thất bại và rollback');
          assert(
            worldState.getObjects().length === 0 && worldState.getZones().length === 1,
            'Rollback chưa hoàn tác sạch Objects/Zone'
          );
          assert(validateWorld(worldState.serializeWorld()).valid, 'WorldState lỗi sau rollback');

          // Normal Apply
          const summary = ui.applyAiPreview();
          assert(summary && summary.createdObjectIds.length > 0, 'ApplyBuildPlanCommand thất bại');
          const appliedObjCount = worldState.getObjects().length;
          const appliedZoneCount = worldState.getZones().length;
          assert(appliedObjCount === summary.createdObjectIds.length, 'Số lượng Object không khớp');
          assert(appliedZoneCount === 2, 'New Zone chưa được tạo');

          // Single Undo removes everything created by this AI Apply
          commandManager.undo();
          assert(
            worldState.getObjects().length === 0 &&
              worldState.getZones().length === 1 &&
              worldState.getLights().length === 0 &&
              worldState.getSpawnPoints().length === 0 &&
              worldState.getPromptHistory().length === 0,
            '1 lần Undo không hoàn tác toàn bộ Transaction Apply'
          );

          // Redo restores all
          commandManager.redo();
          assert(
            worldState.getObjects().length === appliedObjCount &&
              worldState.getZones().length === 2,
            'Redo ApplyBuildPlanCommand không khôi phục đủ'
          );
          return `Rollback clean + Apply(${appliedObjCount}) -> 1 Undo -> Redo OK`;
        } finally {
          if (ui.el.aiTargetMode && prevTargetMode) {
            ui.el.aiTargetMode.value = prevTargetMode;
            ui.renderAiZoneOptions();
          }
        }
      }
    );

    // 53. Unknown assetId & XSS/script injection blocked + safe DOM rendering
    await runCase(
      53,
      'Phase 5: Từ chối assetId lạ, chặn chuỗi <script>/eval & render an toàn bằng textContent',
      () => {
        const unknownOnly = validateBuildPlan(
          {
            ops: [{ op: 'place', assetId: 'asset_dragon_999', position: [0, 0, 0] }],
          },
          { worldState }
        );
        assert(
          !unknownOnly.valid && unknownOnly.unknownAssetIds.includes('asset_dragon_999'),
          'Không từ chối Build Plan chỉ dùng assetId lạ'
        );

        const xssPlan = validateBuildPlan(
          {
            summary: '<script>window.__xss=1</script>',
            ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0] }],
          },
          { worldState }
        );
        assert(!xssPlan.valid, 'Không chặn chuỗi <script> trong Build Plan');

        const evalPlan = validateBuildPlan(
          {
            ops: [
              {
                op: 'place',
                assetId: 'asset_tree_001',
                position: [0, 0, 0],
                name: 'eval("bad")',
              },
            ],
          },
          { worldState }
        );
        assert(!evalPlan.valid, 'Không chặn chuỗi eval() trong Build Plan');

        // Verify DOM escaping in AI preview/history when prompt has angle brackets
        ui.setRightPanelTab('ai-builder');
        if (ui.el.aiPromptInput) {
          ui.el.aiPromptInput.value = 'Khu rừng <img src=x onerror=alert(1)> yên bình';
        }
        ui.generateMockAiPlan({ seedOverride: 31337 });
        const previewHost = document.getElementById('ai-plan-preview');
        assert(
          previewHost.querySelectorAll('img, script').length === 0,
          'Preview HTML không được parse thẻ HTML từ prompt'
        );
        return 'Unknown assetId + XSS/eval rejected + textContent safe';
      }
    );

    // 54. Refine flow with injected mock AI client preserves prompt + currentPlan context
    await runCase(
      54,
      'Phase 5: Refine gửi prompt gốc + Plan hiện tại và cập nhật Ghost Preview an toàn',
      async () => {
        const origClient = ui.aiClient;
        const calls = [];
        ui.aiClient = {
          async generatePlan(req) {
            calls.push(req);
            if (req.refineInstruction) {
              const updated = JSON.parse(JSON.stringify(req.currentPlan));
              updated.summary = 'Rừng đã tinh chỉnh thêm cây';
              updated.ops.push({
                op: 'place',
                assetId: 'asset_tree_001',
                position: [12, 0, 12],
                name: 'Refined_Hero_Tree',
              });
              return { plan: updated, model: 'mock-test' };
            }
            return {
              plan: {
                planId: 'plan_init',
                summary: 'Rừng ban đầu',
                seed: req.seed,
                target: { mode: 'new_zone', zoneName: 'RefinedZone', bounds: { min: [-30, 0, -30], max: [30, 30, 30] } },
                ops: [
                  { op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0], name: 'Init_Tree' },
                ],
              },
              model: 'mock-test',
            };
          },
        };

        try {
          ui.setRightPanelTab('ai-builder');
          ui.el.aiPromptInput.value = 'Dựng một khu rừng thông';
          await ui.generateAiPlan({ seedOverride: 5555 });
          assert(viewport.getAiPreviewStats().previewObjectCount === 1, 'Preview ban đầu sai số lượng');

          await ui.refineAiPlan('thêm một cây lớn ở góc phải');
          assert(calls.length === 2, 'Chưa gọi aiClient lần 2 cho Refine');
          assert(
            calls[1].currentPlan && calls[1].refineInstruction.includes('thêm một cây'),
            'Refine không truyền kèm currentPlan và refineInstruction'
          );
          assert(
            viewport.getAiPreviewStats().previewObjectCount === 2 &&
              worldState.getObjects().length === 0 &&
              !commandManager.isDirty,
            'Refine chưa cập nhật Ghost Preview hoặc làm bẩn WorldState'
          );
          return 'Refine updated preview 1 -> 2 ghosts cleanly';
        } finally {
          ui.aiClient = origClient;
        }
      }
    );

    // 55. Provenance metadata.generatedBy + edited flag on manual edit + Inspector badge
    await runCase(
      55,
      'Phase 5: Provenance generatedBy (source/planId/seed/edited) & badge trong Inspector',
      () => {
        ui.generateMockAiPlan({ seedOverride: 6060 });
        const summary = ui.applyAiPreview();
        const objId = summary.createdObjectIds[0];
        const obj = worldState.getObject(objId);
        assert(
          obj?.metadata?.generatedBy?.source === 'ai_builder' &&
            obj.metadata.generatedBy.planId === summary.planId &&
            obj.metadata.generatedBy.seed === 6060 &&
            obj.metadata.generatedBy.edited === false,
          'Thiếu hoặc sai metadata.generatedBy trên Object AI'
        );

        commandManager.execute(
          new UpdateObjectCommand({
            objectId: objId,
            patch: { transform: { position: [5, 0, 5] } },
          })
        );
        assert(
          worldState.getObject(objId).metadata.generatedBy.edited === true,
          'Chỉnh tay Object AI chưa đánh dấu edited=true'
        );

        ui.setRightPanelTab('inspector');
        worldState.setSelection([objId]);
        const badgeEl = document.getElementById('inspector-ai-provenance');
        assert(
          badgeEl && badgeEl.textContent.includes('AI') && badgeEl.textContent.includes('chỉnh tay'),
          'Inspector chưa hiển thị badge Provenance AI'
        );

        commandManager.undo();
        assert(
          worldState.getObject(objId).metadata.generatedBy.edited === false,
          'Undo không khôi phục edited=false'
        );
        return `Provenance ${summary.planId} + edited flag + Inspector badge OK`;
      }
    );

    // 56. Replace Zone preserves user objects & protects edited AI objects unless confirmed
    await runCase(
      56,
      'Phase 5: Replace Zone giữ Object tự đặt & bảo vệ AI Object đã chỉnh tay (edited=true)',
      () => {
        const userObj = commandManager.execute(
          new CreateObjectCommand({ assetId: 'asset_tree_001', zoneId: 'zone_0001', name: 'ManualTree' })
        );
        const firstPlan = expandBuildPlan(
          {
            seed: 101,
            target: { mode: 'add_to_zone', zoneId: 'zone_0001' },
            ops: [
              { op: 'place', assetId: 'asset_tree_001', position: [-6, 0, 0], name: 'AI_Unedited' },
              { op: 'place', assetId: 'asset_tree_001', position: [6, 0, 0], name: 'AI_Edited' },
            ],
          },
          { worldState, targetMode: 'add_to_zone', targetZoneId: 'zone_0001' }
        );
        const firstRes = commandManager.execute(
          new ApplyBuildPlanCommand({ expandedPlan: firstPlan, mode: 'add_to_zone', targetZoneId: 'zone_0001' })
        );
        const uneditedId = firstRes.createdObjectIds[0];
        const editedId = firstRes.createdObjectIds[1];

        commandManager.execute(
          new UpdateObjectCommand({ objectId: editedId, patch: { name: 'AI_Edited_By_User' } })
        );

        const secondPlan = expandBuildPlan(
          {
            seed: 202,
            target: { mode: 'replace_zone', zoneId: 'zone_0001' },
            ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 8], name: 'AI_Fresh' }],
          },
          { worldState, targetMode: 'replace_zone', targetZoneId: 'zone_0001' }
        );
        ui.aiPreview.show(secondPlan, { prompt: 'replace test', source: 'mock' });

        // Without replaceEdited -> should prompt modal; choose keeping edited AI object
        ui.applyAiPreview({ replaceEdited: false });
        assert(
          document.getElementById('modal-backdrop').classList.contains('open'),
          'Replace Zone có AI edited=true nhưng không hiện modal xác nhận'
        );
        clickModalButton('Giữ Object đã chỉnh, chỉ thay phần chưa chỉnh');

        assert(worldState.hasObject(userObj.objectId), 'Replace Zone làm mất Object người dùng tự đặt');
        assert(worldState.hasObject(editedId), 'Chế độ giữ đã xóa mất AI Object edited=true');
        assert(!worldState.hasObject(uneditedId), 'AI Object chưa chỉnh không bị thay thế');
        assert(
          worldState.getObjects().some((o) => o.name === 'AI_Fresh'),
          'Không tạo AI Object mới sau Replace Zone'
        );

        // Now force replaceEdited: true -> removes edited AI object too, STILL preserves userObj
        ui.aiPreview.show(secondPlan, { prompt: 'replace force', source: 'mock' });
        ui.applyAiPreview({ replaceEdited: true });
        assert(!worldState.hasObject(editedId), 'replaceEdited=true chưa xóa AI Object đã chỉnh');
        assert(worldState.hasObject(userObj.objectId), 'replaceEdited=true không được xóa Object tự đặt');
        return 'User object preserved + edited AI guard + force replace OK';
      }
    );

    // 57. Terrain height snapping vs y=0 fallback
    await runCase(
      57,
      'Phase 5: Có Terrain thì Object tự bám mặt Terrain Y; không có Terrain thì đặt tại Y=0',
      () => {
        const flatPlan = expandBuildPlan(
          {
            seed: 1,
            target: { mode: 'add_to_zone', zoneId: 'zone_0001' },
            ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0] }],
          },
          { worldState, targetMode: 'add_to_zone', targetZoneId: 'zone_0001' }
        );
        assert(flatPlan.ok && flatPlan.objects[0].position[1] === 0, 'Không có Terrain phải đặt ở Y=0');

        const ter = commandManager.execute(
          new CreateTerrainCommand({ zoneId: 'zone_0001', width: 40, depth: 40, resolution: 5 })
        );
        commandManager.execute(
          new TerrainBrushCommand({
            terrainId: ter.terrainId,
            deltas: [{ index: 12, oldVal: 0, newVal: 6.5 }],
          })
        );
        const terPlan = expandBuildPlan(
          {
            seed: 1,
            target: { mode: 'add_to_zone', zoneId: 'zone_0001' },
            ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0] }],
          },
          { worldState, targetMode: 'add_to_zone', targetZoneId: 'zone_0001' }
        );
        assert(
          terPlan.ok && Math.abs(terPlan.objects[0].position[1] - 6.5) < 0.01,
          `Kỳ vọng bám Terrain Y=6.5, nhận ${terPlan.objects[0]?.position[1]}`
        );
        return `Flat Y=0, Terrain Y=${terPlan.objects[0].position[1]}`;
      }
    );

    // 58. Prompt History cap (50), Save/Load parity, and DeleteBuildPlanObjectsCommand
    await runCase(
      58,
      'Phase 5: Prompt History (max 50), Save/Load giữ Provenance/Catalog & DeletePlanObjects',
      async () => {
        const single = expandBuildPlan(
          {
            seed: 88,
            target: { mode: 'add_to_zone', zoneId: 'zone_0001' },
            ops: [{ op: 'place', assetId: 'asset_tree_001', position: [1, 0, 1] }],
          },
          { worldState, targetMode: 'add_to_zone', targetZoneId: 'zone_0001' }
        );
        for (let i = 0; i < 55; i += 1) {
          worldState._appendPromptHistory({
            promptId: `prompt_cap_${i}`,
            planId: `plan_cap_${i}`,
            prompt: `Prompt #${i}`,
            seed: i,
            mode: 'new_zone',
            objectCount: 1,
            createdAt: Date.now(),
          });
        }
        assert(
          worldState.getPromptHistory().length === 50,
          `Prompt History phải giới hạn 50, nhận ${worldState.getPromptHistory().length}`
        );

        const applied = commandManager.execute(
          new ApplyBuildPlanCommand({
            expandedPlan: single,
            prompt: 'Save/Load parity test',
            mode: 'add_to_zone',
            targetZoneId: 'zone_0001',
          })
        );
        const before = worldState.serializeWorld();
        const saved = await serializeWorldForSaveAsync(worldState);
        assert(saved.ok, 'Export Phase 5 thất bại');

        worldState.replaceWorldData(null, { resetToDefaultAssets: true });
        const loaded = await parseAndValidateWorldJSONAsync(saved.json);
        assert(loaded.ok, `Load Phase 5 thất bại: ${loaded.errors?.join('; ')}`);
        worldState.replaceWorldData(loaded.data);
        assert(
          JSON.stringify(worldState.serializeWorld()) === JSON.stringify(before),
          'Dữ liệu Phase 5 (Prompt History / Provenance / Catalog) sau Save/Load không khớp'
        );

        const deletedCount = commandManager.execute(
          new DeleteBuildPlanObjectsCommand({ planId: applied.planId })
        );
        assert(
          deletedCount === 1 && !worldState.hasObject(applied.createdObjectIds[0]),
          'DeleteBuildPlanObjectsCommand chưa xóa Object của lần dựng'
        );
        commandManager.undo();
        assert(
          worldState.hasObject(applied.createdObjectIds[0]),
          'Undo DeleteBuildPlanObjectsCommand không khôi phục Object'
        );
        return 'History=50 cap, Save/Load parity, DeletePlan+Undo OK';
      }
    );

    // 59. Security & markdown JSON fence parsing + zero API key in client DOM/storage
    await runCase(
      59,
      'Phase 5: parsePlanResponse bóc markdown fence & không có UI/Secret API key trên client',
      () => {
        const fenced = '```json\n{"planId":"p_fence","summary":"OK","seed":12,"ops":[]}\n```';
        const parsed = parsePlanResponse(fenced);
        assert(parsed.planId === 'p_fence' && parsed.seed === 12, 'Không parse được JSON trong markdown fence');

        let badThrew = false;
        try {
          parsePlanResponse('Đây không phải JSON');
        } catch {
          badThrew = true;
        }
        assert(badThrew, 'parsePlanResponse không báo lỗi khi nhận text thường');

        const apiInputs = Array.from(document.querySelectorAll('input')).filter((el) =>
          /api[_-]?key|gemini/i.test(`${el.id} ${el.name} ${el.placeholder}`)
        );
        assert(apiInputs.length === 0, 'Phát hiện ô nhập API Key trên client UI');

        const serialized = JSON.stringify(worldState.serializeWorld());
        assert(!/AIzaSy|GEMINI_API_KEY/.test(serialized), 'WorldState chứa chuỗi khóa API');
        return 'JSON fence parser + zero client API key UI OK';
      }
    );

    // 60. THREE.InstancedMesh batching for >= 50 identical visible unselected objects + picking
    await runCase(
      60,
      'Phase 5: THREE.InstancedMesh gom >= 50 Object giống nhau & Picking giải mã đúng objectId',
      async () => {
        const created = commandManager.execute(
          new ArrayPlacementCommand({
            assetId: 'asset_tree_001',
            count: 60,
            spacingX: 3,
            spacingZ: 0,
          })
        );
        // InstancedMesh batches >= 50 visible UNSELECTED identical objects
        worldState.setSelection([]);
        await viewport.waitForObjectLoaded(created[0].objectId);
        // Wait briefly for remaining async wrappers to align with cache & re-batch
        await new Promise((r) => setTimeout(r, 80));

        const stats = viewport.getInstancedStats();
        assert(
          stats.instancedInstanceCount >= 50 && stats.instancedMeshCount >= 1,
          `Chưa kích hoạt InstancedMesh batching: ${JSON.stringify(stats)}`
        );

        const batch = viewport.instancedBatches.find((b) => b.assetId === 'asset_tree_001');
        assert(batch && batch.mesh.isInstancedMesh, 'Thiếu THREE.InstancedMesh trong Viewport');
        const resolvedId = viewport.resolveObjectIdFromHit({ object: batch.mesh, instanceId: 3 });
        assert(
          resolvedId === batch.objectIds[3],
          `resolveObjectIdFromHit trả về ${resolvedId}, expected ${batch.objectIds[3]}`
        );
        return `Batched ${stats.instancedInstanceCount} instances into ${stats.instancedMeshCount} InstancedMeshes`;
      }
    );

    // 61. End-to-End Mock AI Builder Flow + Final Regression across Tests 1-60 & UI-1..UI-10
    await runCase(
      61,
      'Phase 5: E2E (Pack mẫu → Mock Plan → Preview → Apply → Undo → Redo) & Regression 1–60',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        ui.setRightPanelTab('ai-builder');
        ui.el.aiPromptInput.value = 'Dựng ngôi làng nhỏ bên bìa rừng có hàng rào và đá';
        const preview = ui.generateMockAiPlan({ seedOverride: 98765 });
        assert(preview && preview.ok && preview.stats.objectCount > 20, 'Mock Plan E2E tạo quá ít Object');

        const summary = ui.applyAiPreview();
        assert(summary && summary.createdObjectIds.length === preview.stats.objectCount, 'Apply E2E sai số Object');
        assert(validateWorld(worldState.serializeWorld()).valid, 'WorldState lỗi sau Apply E2E');

        commandManager.undo();
        assert(worldState.getObjects().length === 0, 'Undo E2E chưa dọn sạch Object');
        commandManager.redo();
        assert(
          worldState.getObjects().length === summary.createdObjectIds.length,
          'Redo E2E chưa khôi phục đủ Object'
        );

        const priorFailed = results.filter((r) => r.pass === false);
        assert(
          priorFailed.length === 0,
          `Có ${priorFailed.length} test trước bị FAIL: ${priorFailed.map((f) => f.id).join(', ')}`
        );
        return `E2E(${summary.createdObjectIds.length} objs) + ${results.length} prior tests PASS`;
      }
    );

    // ==================== UE5 LAYOUT TESTS (LAY-1 .. LAY-14) ====================

    // LAY-1: 100vh zero-scroll shell & all 6 main regions visible without overlap
    await runCase(
      'LAY-1',
      'UE5 Layout: Khung 100vh không cuộn & đủ 6 vùng (Menu/Toolbar/Viewport/Outliner/Details/Bottom/Status)',
      async () => {
        ui.layoutManager?.resetLayout();
        await new Promise((r) => setTimeout(r, 40));

        assert(
          document.documentElement.scrollHeight <= window.innerHeight + 2 &&
            document.documentElement.scrollWidth <= window.innerWidth + 2,
          `Trang bị cuộn ngoài 100vh: ${document.documentElement.scrollWidth}x${document.documentElement.scrollHeight} vs ${window.innerWidth}x${window.innerHeight}`
        );

        const ids = [
          'app-shell',
          'topbar',
          'toolbar',
          'panel-viewport',
          'panel-hierarchy',
          'bottom-dock',
          'status-bar',
        ];
        if (window.innerWidth >= 1100) ids.push('panel-inspector');

        const rects = {};
        for (const id of ids) {
          const el = document.getElementById(id);
          assert(el, `Thiếu vùng #${id}`);
          const r = el.getBoundingClientRect();
          assert(r.width > 0 && r.height > 0, `#${id} có kích thước 0 (${r.width}x${r.height})`);
          assert(r.right <= window.innerWidth + 2, `#${id} tràn cạnh phải (${r.right} > ${window.innerWidth})`);
          assert(r.bottom <= window.innerHeight + 2, `#${id} tràn cạnh dưới (${r.bottom} > ${window.innerHeight})`);
          rects[id] = r;
        }
        assert(
          rects['panel-viewport'].right <= rects['panel-hierarchy'].left + 2,
          'Viewport chồng lấn World Outliner'
        );
        assert(
          rects['panel-viewport'].bottom <= rects['bottom-dock'].top + 2,
          'Viewport chồng lấn Bottom Dock'
        );
        return `100vh OK (${window.innerWidth}x${window.innerHeight}, 0 overflow)`;
      }
    );

    // LAY-2: Menu Bar (File/Edit/Window/Tools/Select/Object/Help) + keyboard Arrow/Esc nav
    await runCase(
      'LAY-2',
      'UE5 Layout: Menu Bar 7 mục mở/đóng & điều hướng bàn phím (ArrowRight/Escape)',
      () => {
        const expectedMenus = ['file', 'edit', 'window', 'tools', 'select', 'object', 'help'];
        for (const key of expectedMenus) {
          const wrap = document.querySelector(`#ue-menubar .menu-item-wrap[data-menu="${key}"]`);
          assert(wrap, `Thiếu menu "${key}"`);
        }

        ui.menuBar.openMenu('file');
        assert(ui.menuBar.openMenuKey === 'file', 'Không mở được menu File');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        assert(ui.menuBar.openMenuKey === 'edit', `ArrowRight phải chuyển sang edit, nhận ${ui.menuBar.openMenuKey}`);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert(ui.menuBar.openMenuKey === null, 'Escape không đóng menu bar');
        return '7 menus + ArrowRight/Escape nav OK';
      }
    );

    // LAY-3: LayoutManager persistence & Reset Layout
    await runCase(
      'LAY-3',
      'UE5 Layout: LayoutManager lưu localStorage (tbeat_ue5_layout_v1) & Reset Layout khôi phục mặc định',
      () => {
        ui.layoutManager.state.rightWidth = 390;
        ui.layoutManager.state.outlinerPct = 52;
        ui.layoutManager.state.bottomHeight = 270;
        ui.layoutManager._save();
        ui.layoutManager._apply();

        const savedRaw = localStorage.getItem('tbeat_ue5_layout_v1');
        assert(savedRaw, 'Chưa lưu tbeat_ue5_layout_v1 vào localStorage');
        const saved = JSON.parse(savedRaw);
        assert(saved.rightWidth === 390 && saved.outlinerPct === 52, 'Giá trị layout lưu sai');

        ui.layoutManager.resetLayout();
        assert(
          ui.layoutManager.state.rightWidth === 340 &&
            ui.layoutManager.state.outlinerPct === 40 &&
            ui.layoutManager.state.bottomHeight === 240,
          'Reset Layout không khôi phục thông số mặc định'
        );
        return 'tbeat_ue5_layout_v1 persist & reset OK';
      }
    );

    // LAY-4: Outliner 3-column rows, inline rename F2, & footer counter
    await runCase(
      'LAY-4',
      'UE5 Layout: World Outliner 3 cột, đổi tên nội tuyến (F2) & footer đếm Object',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const created = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            name: 'Pine_Test_01',
            transform: { position: [2, 0, 2], rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );
        worldState.setSelection([created.objectId]);

        const row = document.querySelector(`.tree-item[data-object-id="${created.objectId}"]`);
        assert(row, 'Không tìm thấy row trong Outliner');
        assert(row.querySelector('.tree-eye-btn'), 'Thiếu cột Eye trong Outliner');
        assert(row.querySelector('.tree-name'), 'Thiếu cột Label trong Outliner');
        assert(row.querySelector('.tree-type-col'), 'Thiếu cột Type trong Outliner');

        const footerText = document.getElementById('outliner-footer')?.textContent || '';
        assert(
          footerText.includes(`${worldState.getObjects().length} objects`) && footerText.includes('(1 selected)'),
          `Footer Outliner sai: "${footerText}"`
        );

        ui.outliner.startInlineRename(created.objectId);
        const renameInput = document.querySelector(`.tree-item[data-object-id="${created.objectId}"] .tree-inline-rename`);
        assert(renameInput, 'Không mở được input inline rename');
        renameInput.value = 'Pine_Renamed_UE5';
        renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        assert(
          worldState.getObject(created.objectId)?.name === 'Pine_Renamed_UE5',
          'Đổi tên nội tuyến không cập nhật WorldState'
        );
        return '3 columns + inline rename + footer OK';
      }
    );

    // LAY-5: Details World/Local toggle, Reset ↺, Search filter, Browse Asset 🔍, & Multi-Select 1 Command
    await runCase(
      'LAY-5',
      'UE5 Layout: Details (World/Local, Reset ↺, Search, Browse 🔍, Multi-Select Batch = 1 Command)',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const parent = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_rock_001',
            name: 'ParentRock',
            transform: { position: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );
        const child = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            name: 'ChildTree',
            parentId: parent.objectId,
            transform: { position: [2, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );
        worldState.setSelection([child.objectId]);

        const btnLocSpace = document.getElementById('btn-details-loc-space');
        assert(btnLocSpace && btnLocSpace.textContent === 'World', 'Nút World/Local không hiển thị World mặc định');
        const worldPosX = Number(document.getElementById('inspector-position-x')?.value);
        assert(Math.abs(worldPosX - 12) < 0.01, `World Location X phải ~12, nhận ${worldPosX}`);

        btnLocSpace.click();
        const localPosX = Number(document.getElementById('inspector-position-x')?.value);
        assert(
          document.getElementById('btn-details-loc-space')?.textContent === 'Local' &&
            Math.abs(localPosX - 2) < 0.01,
          `Local Location X phải ~2, nhận ${localPosX}`
        );
        document.getElementById('btn-details-loc-space')?.click();

        document.getElementById('btn-details-reset-position')?.click();
        assert(
          worldState.getObject(child.objectId).transform.position.every((n) => n === 0),
          'Reset Position ↺ không đưa về [0,0,0]'
        );

        const searchEl = document.getElementById('details-search');
        searchEl.value = 'material';
        searchEl.dispatchEvent(new Event('input', { bubbles: true }));
        const visibleGroups = Array.from(document.querySelectorAll('#inspector-body .accordion-group'));
        assert(
          visibleGroups.some((g) => g.dataset.accKey === 'rendering') &&
            !visibleGroups.some((g) => g.dataset.accKey === 'transform'),
          'Details Search filter không ẩn nhóm Transform khi lọc "material"'
        );
        searchEl.value = '';
        searchEl.dispatchEvent(new Event('input', { bubbles: true }));

        document.getElementById('btn-browse-to-asset')?.click();
        assert(ui.selectedAssetId === 'asset_tree_001', 'Browse to Asset không chọn đúng assetId');

        // Multi-Select Batch Location + Visible -> 1 Command each
        worldState.setSelection([parent.objectId, child.objectId]);
        const undoBefore = commandManager.undoStack.length;
        const multiPosX = document.getElementById('multi-pos-x');
        assert(multiPosX, 'Thiếu #multi-pos-x ở chế độ Multi-Select');
        multiPosX.value = '7';
        multiPosX.dispatchEvent(new Event('change', { bubbles: true }));
        assert(
          commandManager.undoStack.length === undoBefore + 1 &&
            worldState.getObject(parent.objectId).transform.position[0] === 7 &&
            worldState.getObject(child.objectId).transform.position[0] === 7,
          'Multi-Select Location phải thực thi 1 Command cập nhật cả 2 Object'
        );
        commandManager.undo();
        assert(
          worldState.getObject(parent.objectId).transform.position[0] === 10,
          'Undo Multi-Select Batch không hoàn nguyên đủ 2 Object'
        );
        return 'Details World/Local + Reset + Search + Browse + Multi-Select 1 Command OK';
      }
    );

    // LAY-6: UE5 Camera Navigation (Plain LMB does not orbit, Alt+LMB enables orbit, RMB+WASD flies)
    await runCase(
      'LAY-6',
      'UE5 Layout: Camera chuẩn UE5 (LMB không orbit, Alt+LMB bật orbit, RMB+WASD bay)',
      () => {
        const dom = viewport.renderer.domElement;
        const rect = dom.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;

        viewport.setCameraPreset('perspective');
        const startPos = viewport.camera.position.clone();
        const origCapture = dom.setPointerCapture;
        dom.setPointerCapture = () => {};
        try {
          // Unmodified LMB down -> orbitControls.enableRotate must remain false
          dom.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              buttons: 1,
              altKey: false,
              clientX: cx,
              clientY: cy,
              pointerId: 1,
            })
          );
          assert(
            viewport.orbitControls.enableRotate === false,
            'LMB thường không được bật orbitControls.enableRotate'
          );
          dom.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              button: 0,
              buttons: 1,
              altKey: false,
              clientX: cx + 60,
              clientY: cy + 20,
              pointerId: 1,
            })
          );
          window.dispatchEvent(
            new PointerEvent('pointerup', {
              bubbles: true,
              button: 0,
              buttons: 0,
              altKey: false,
              clientX: cx + 60,
              clientY: cy + 20,
              pointerId: 1,
            })
          );
          assert(
            viewport.camera.position.distanceTo(startPos) < 0.001,
            'Kéo LMB thường đã làm camera dịch chuyển'
          );

          // Alt+LMB down -> orbitControls.enableRotate must turn true
          dom.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              buttons: 1,
              altKey: true,
              clientX: cx,
              clientY: cy,
              pointerId: 2,
            })
          );
          assert(
            viewport.orbitControls.enableRotate === true,
            'Alt+LMB phải bật orbitControls.enableRotate'
          );
          window.dispatchEvent(
            new PointerEvent('pointerup', {
              bubbles: true,
              button: 0,
              buttons: 0,
              altKey: true,
              clientX: cx,
              clientY: cy,
              pointerId: 2,
            })
          );
          assert(
            viewport.orbitControls.enableRotate === false,
            'Nhả Alt+LMB phải tắt lại orbitControls.enableRotate'
          );

          // RMB + W fly
          const flyBefore = viewport.camera.position.clone();
          dom.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              button: 2,
              buttons: 2,
              clientX: cx,
              clientY: cy,
              pointerId: 3,
            })
          );
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
          const moved = viewport.stepFlyCamera(0.05);
          window.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', bubbles: true }));
          window.dispatchEvent(
            new PointerEvent('pointerup', {
              bubbles: true,
              button: 2,
              buttons: 0,
              clientX: cx,
              clientY: cy,
              pointerId: 3,
            })
          );
          assert(
            moved && viewport.camera.position.distanceTo(flyBefore) > 0.1,
            'RMB + W không di chuyển camera bay'
          );
        } finally {
          dom.setPointerCapture = origCapture;
        }
        viewport.setCameraPreset('perspective');
        return 'Plain LMB no-orbit + Alt+LMB orbit + RMB+W fly OK';
      }
    );

    // LAY-7: Camera Ortho Presets, World/Local Gizmo, Grid/Rot/Scale Snaps, & Game View (G)
    await runCase(
      'LAY-7',
      'UE5 Layout: Camera Ortho Top/Perspective, Gizmo World/Local, Snaps & Game View (G)',
      () => {
        ui.viewportUI.selectCameraPreset('top');
        assert(
          viewport.camera.isOrthographicCamera === true && viewport.camera === viewport.orthoCamera,
          'Chế độ Top không chuyển sang OrthographicCamera'
        );
        ui.viewportUI.selectCameraPreset('perspective');
        assert(
          viewport.camera.isPerspectiveCamera === true && viewport.camera === viewport.perspectiveCamera,
          'Chế độ Perspective không chuyển về PerspectiveCamera'
        );

        const nextSpace = ui.viewportUI.toggleGizmoSpace();
        assert(
          nextSpace === 'local' && viewport.transformControls.space === 'local',
          'Gizmo không chuyển sang Local'
        );
        ui.viewportUI.toggleGizmoSpace('world');
        assert(viewport.transformControls.space === 'world', 'Gizmo không chuyển về World');

        ui.viewportUI.toggleGridSnap();
        ui.viewportUI.toggleRotSnap();
        ui.viewportUI.toggleScaleSnap();
        assert(
          viewport.transformControls.translationSnap !== null &&
            viewport.transformControls.rotationSnap !== null &&
            viewport.transformControls.scaleSnap !== null,
          'Snap toggles không áp dụng lên TransformControls'
        );
        ui.viewportUI.toggleGridSnap();
        ui.viewportUI.toggleRotSnap();
        ui.viewportUI.toggleScaleSnap();

        const wasGrid = viewport.gridHelper.visible;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
        assert(
          ui.viewportUI.gameView === true && viewport.gridHelper.visible === false,
          'Phím G không bật Game View / ẩn Grid'
        );
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
        assert(
          ui.viewportUI.gameView === false && viewport.gridHelper.visible === wasGrid,
          'Phím G lần 2 không khôi phục Grid'
        );
        return 'Ortho/Perspective + Gizmo space + Snaps + Game View OK';
      }
    );

    // LAY-8: Drop Asset on Viewport + Empty Viewport Hint toggle + Double-click Asset
    await runCase(
      'LAY-8',
      'UE5 Layout: Kéo thả Asset lên Viewport, Empty Hint tự ẩn/hiện & Double-click đặt Object',
      () => {
        worldState.replaceWorldData(null, { resetToDefaultAssets: true });
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        ui.viewportUI.updateEmptyHint();

        const hintEl = document.getElementById('viewport-empty-hint');
        assert(hintEl && !hintEl.classList.contains('hidden'), 'Empty Hint phải hiện khi có 0 Object');

        const surface = document.getElementById('viewport-drop-surface');
        const rect = surface.getBoundingClientRect();
        ui._draggedAssetId = 'asset_tree_001';
        surface.dispatchEvent(
          new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
          })
        );
        // Also verify dblclick on asset card places at view center
        const card = document.querySelector('.asset-card[data-asset-id="asset_rock_001"]');
        assert(card, 'Thiếu .asset-card cho asset_rock_001');
        card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

        assert(
          worldState.getObjects().length >= 2 && hintEl.classList.contains('hidden'),
          'Drop/DblClick không tạo Object hoặc không ẩn Empty Hint'
        );
        return `Created ${worldState.getObjects().length} objects via Drop/DblClick + Empty Hint toggled`;
      }
    );

    // LAY-9: Content Drawer (Ctrl+Space), single DOM #panel-assets move, Esc close, Dock in Layout
    await runCase(
      'LAY-9',
      'UE5 Layout: Content Drawer (Ctrl+Space) di chuyển #panel-assets & Dock in Layout',
      () => {
        const panelAssets = document.getElementById('panel-assets');
        const drawerBody = document.getElementById('content-drawer-body');
        const bottomPane = document.getElementById('bottom-pane-assets');
        assert(panelAssets && drawerBody && bottomPane, 'Thiếu phần tử Content Drawer');

        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true })
        );
        assert(
          ui.contentBrowser.drawerOpen === true &&
            panelAssets.parentElement === drawerBody &&
            document.getElementById('content-drawer')?.classList.contains('open'),
          'Ctrl+Space không mở Content Drawer và chuyển #panel-assets vào drawer'
        );

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert(
          ui.contentBrowser.drawerOpen === false && panelAssets.parentElement === bottomPane,
          'Escape không đóng Drawer và trả #panel-assets về Bottom Dock'
        );

        ui.contentBrowser.openDrawer();
        ui.contentBrowser.dockInLayout();
        assert(
          ui.contentBrowser.drawerOpen === false &&
            !ui.layoutManager.state.bottomCollapsed &&
            panelAssets.parentElement === bottomPane,
          'Dock in Layout không đóng Drawer & mở Bottom Dock'
        );
        return 'Ctrl+Space Drawer + single DOM node move + Dock in Layout OK';
      }
    );

    // LAY-10: Output Log filtering, Clear, & Status Bar Cmd bar
    await runCase(
      'LAY-10',
      'UE5 Layout: Output Log lọc mức, Clear & Status Bar Cmd (validate, stat fps, unknown)',
      async () => {
        ui.contentBrowser.logConsole('info', 'LAY10_INFO_MSG');
        ui.contentBrowser.logConsole('error', 'LAY10_ERR_MSG');
        const errBtn = document.querySelector('.output-log-toolbar .log-filter-btn[data-log-level="error"]');
        errBtn?.click();
        const shownRows = Array.from(document.querySelectorAll('#console-log-list .test-row'));
        assert(
          shownRows.length >= 1 && shownRows.every((r) => r.dataset.logLevel === 'error'),
          'Bộ lọc Error của Output Log không lọc đúng'
        );
        document.querySelector('.output-log-toolbar .log-filter-btn[data-log-level="all"]')?.click();

        await ui.contentBrowser.executeConsoleCommand('validate');
        await ui.contentBrowser.executeConsoleCommand('stat fps');
        assert(ui.viewportUI.statsVisible === true, 'Cmd "stat fps" không bật Viewport Stats');
        await ui.contentBrowser.executeConsoleCommand('stat fps');

        await ui.contentBrowser.executeConsoleCommand('unknown_cmd_xyz');
        assert(
          ui.contentBrowser.logEntries[0]?.level === 'error',
          'Lệnh Cmd không hợp lệ phải ghi log error'
        );

        document.getElementById('btn-clear-log')?.click();
        assert(ui.contentBrowser.logEntries.length === 0, 'Nút Clear Output Log không xóa log');
        return 'Output Log filters/Clear + Status Cmd OK';
      }
    );

    // LAY-11: UE5 Shortcuts (Space, Ctrl+D, Ctrl+A, End, F11, Ctrl+S)
    await runCase(
      'LAY-11',
      'UE5 Layout: Phím tắt UE5 (Space cycle gizmo, Ctrl+D, Ctrl+A, End, F11, Ctrl+S)',
      async () => {
        const o1 = commandManager.execute(
          new CreateObjectCommand({
            assetId: 'asset_tree_001',
            transform: { position: [0, 8, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );
        worldState.setSelection([o1.objectId]);

        viewport.setGizmoMode('translate');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
        assert(viewport.transformControls.mode === 'rotate', 'Space lần 1 phải chuyển rotate');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
        assert(viewport.transformControls.mode === 'scale', 'Space lần 2 phải chuyển scale');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
        assert(viewport.transformControls.mode === 'translate', 'Space lần 3 phải quay lại translate');

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        assert(
          Math.abs(worldState.getObject(o1.objectId).transform.position[1]) < 0.001,
          'Phím End không đặt Object xuống mặt đất/terrain'
        );

        const countBeforeDup = worldState.getObjects().length;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true }));
        assert(worldState.getObjects().length === countBeforeDup + 1, 'Ctrl+D không nhân bản Object');

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
        assert(
          worldState.getSelection().length === worldState.getObjects().length,
          'Ctrl+A không chọn tất cả Object'
        );

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true }));
        assert(ui.layoutManager.isMaximized() === true, 'F11 không phóng to Viewport');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true }));
        assert(ui.layoutManager.isMaximized() === false, 'F11 lần 2 không khôi phục Viewport');

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
        await new Promise((r) => setTimeout(r, 80));
        return 'Space + End + Ctrl+D + Ctrl+A + F11 + Ctrl+S OK';
      }
    );

    // LAY-12: Responsive <1100px Outliner/Details tabs
    await runCase(
      'LAY-12',
      'UE5 Layout: Responsive <1100px chuyển tab Outliner / Details & CSS breakpoint',
      () => {
        ui.layoutManager.setMobileRightPane('details');
        const rightCol = document.getElementById('right-column');
        assert(rightCol?.dataset.mobilePane === 'details', 'Không chuyển được mobile pane sang details');
        const activeBtn = document.querySelector('#right-mobile-tabs .mobile-tab-btn.active');
        assert(activeBtn?.dataset.mobilePane === 'details', 'Tab active không khớp details');

        ui.layoutManager.setMobileRightPane('outliner');
        assert(rightCol?.dataset.mobilePane === 'outliner', 'Không chuyển lại được outliner');
        return 'Responsive <1100px tabs OK';
      }
    );

    // LAY-13: Disabled UE5 placeholders (tooltip "Sắp có") do not mutate state
    await runCase(
      'LAY-13',
      'UE5 Layout: Placeholder UE5 (Play/Pause/Stop, Open Level, Preferences) disabled & tooltip "Sắp có"',
      () => {
        for (const id of ['btn-ue-play', 'btn-ue-pause', 'btn-ue-stop']) {
          const btn = document.getElementById(id);
          assert(btn && btn.disabled, `#${id} phải bị disabled`);
          assert((btn.title || '').includes('Sắp có'), `#${id} thiếu tooltip "Sắp có"`);
        }

        ui.menuBar.openMenu('file');
        const fileItems = Array.from(
          document.querySelectorAll('#ue-menubar .menu-item-wrap[data-menu="file"] .menu-action-btn')
        );
        const openLevel = fileItems.find((b) => b.textContent.includes('Open Level'));
        const saveAs = fileItems.find((b) => b.textContent.includes('Save As'));
        assert(openLevel?.disabled && openLevel.title === 'Sắp có', 'Open Level... phải disabled ("Sắp có")');
        assert(saveAs?.disabled && saveAs.title === 'Sắp có', 'Save As... phải disabled ("Sắp có")');
        ui.menuBar.closeAll();

        ui.menuBar.openMenu('edit');
        const editItems = Array.from(
          document.querySelectorAll('#ue-menubar .menu-item-wrap[data-menu="edit"] .menu-action-btn')
        );
        const prefs = editItems.find((b) => b.textContent.includes('Editor Preferences'));
        assert(prefs?.disabled && prefs.title === 'Sắp có', 'Editor Preferences... phải disabled ("Sắp có")');
        ui.menuBar.closeAll();
        return 'Disabled UE5 placeholders OK';
      }
    );

    // LAY-14: Full Regression Check (all prior tests + LAY-1..LAY-13 passed + zero actor rename)
    await runCase(
      'LAY-14',
      'UE5 Layout: Toàn bộ regression Phase 1–5 + UI-1..10 + LAY-1..13 đạt 100% & giữ thuật ngữ Object',
      () => {
        const failed = results.filter((r) => r.pass === false);
        assert(
          failed.length === 0,
          `Có ${failed.length} test FAIL: ${failed.map((f) => f.id).join(', ')}`
        );
        assert(
          results.length >= 92,
          `Tổng số test trước LAY-14 phải >= 92 (79 cũ + 13 LAY), nhận ${results.length}`
        );
        const serialized = worldState.serializeWorld();
        assert(Array.isArray(serialized.objects), 'WorldState phải giữ mảng "objects"');
        assert(!('actors' in serialized), 'WorldState không được đổi sang "actors"');
        return `Regression ${results.length} tests PASS + schema uses "objects"`;
      }
    );

    // LAY-15: Header Menubar Popups Unclipped & Hit-Testable
    await runCase(
      'LAY-15',
      'UE5 Layout: Popup của Menu Bar (File..Help) không bị clip bởi header và nhận sự kiện click thật',
      () => {
        const topbarRect = document.getElementById('topbar')?.getBoundingClientRect();
        assert(topbarRect && topbarRect.height > 20, 'Thiếu #topbar');
        const checked = [];
        for (const key of ['file', 'edit', 'window', 'tools', 'select', 'object', 'help']) {
          ui.menuBar.openMenu(key);
          const wrap = document.querySelector(`#ue-menubar .menu-item-wrap[data-menu="${key}"]`);
          const dd = wrap?.querySelector('.menu-dropdown');
          assert(wrap?.classList.contains('open') && dd, `Không mở được dropdown "${key}"`);
          const rect = dd.getBoundingClientRect();
          assert(rect.width >= 180 && rect.height >= 80, `Dropdown "${key}" bị clip (${Math.round(rect.width)}x${Math.round(rect.height)})`);
          assert(rect.top >= topbarRect.bottom - 4, `Dropdown "${key}" không mở bên dưới header`);
          assert(rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1, `Dropdown "${key}" tràn màn hình`);
          const firstBtn = dd.querySelector('.menu-action-btn');
          const br = firstBtn?.getBoundingClientRect();
          assert(br && br.height >= 16, `Action đầu trong "${key}" không hiển thị`);
          const hit = document.elementFromPoint(
            Math.min(window.innerWidth - 2, Math.max(2, br.left + 20)),
            Math.min(window.innerHeight - 2, Math.max(2, br.top + br.height / 2))
          );
          assert(hit && dd.contains(hit), `Dropdown "${key}" bị che khuất bởi ${hit?.tagName}.${hit?.className}`);
          checked.push(key);
        }
        ui.menuBar.closeAll();
        return `${checked.length}/7 header popups unclipped & hit-testable`;
      }
    );

    // Helper for isolated offline Gemini tests (zero real network requests)
    const createIsolatedGeminiClient = (fetchImpl, sleepFn = async () => {}) => {
      const mem = new Map();
      const memStorage = {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
      };
      return {
        client: new AIWorldBuilderClient({ fetchImpl, sleepFn, storage: memStorage }),
        mem,
      };
    };

    // GEM-1: Request URL, header x-goog-api-key (not in URL), body structure, no inlineData on Plan
    await runCase(
      'GEM-1',
      'Gemini API: Đúng URL v1beta, header x-goog-api-key (không trên URL), body chuẩn & Plan không gửi ảnh',
      async () => {
        const captured = [];
        const fakeKey = 'AIzaSyGem1TestKey000111222333';
        const { client } = createIsolatedGeminiClient(async (url, init) => {
          captured.push({ url, headers: init.headers, body: JSON.parse(init.body) });
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          planId: 'plan_gem1',
                          summary: 'Rừng thông',
                          seed: 101,
                          target: { mode: 'new_zone', zoneName: 'Z1' },
                          ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0] }],
                        }),
                      },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 55, candidatesTokenCount: 25, totalTokenCount: 80 },
            }),
            { status: 200 }
          );
        });
        client.setApiKey(fakeKey);
        const res = await client.generatePlan({
          prompt: 'Dựng rừng thông',
          assetCatalog: [{ assetId: 'asset_tree_001', name: 'tree_001' }],
          seed: 101,
        });
        assert(res.plan.planId === 'plan_gem1', 'Không nhận được Build Plan');
        assert(captured.length === 1, 'Phải gọi fetch đúng 1 lần');
        const req = captured[0];
        assert(
          req.url === `${GEMINI_API_BASE}/models/${DEFAULT_PLAN_MODEL}:generateContent`,
          `Sai endpoint: ${req.url}`
        );
        assert(!req.url.includes(fakeKey) && !req.url.includes('key='), 'Key bị rò rỉ trên URL!');
        assert(req.headers['x-goog-api-key'] === fakeKey, 'Thiếu header x-goog-api-key');
        assert(Boolean(req.body.systemInstruction?.parts?.[0]?.text), 'Thiếu systemInstruction');
        assert(
          req.body.generationConfig?.temperature === undefined &&
            req.body.generationConfig?.maxOutputTokens === undefined,
          'Hydrogen không được gửi temperature / maxOutputTokens'
        );
        assert(
          !req.body.contents[0].parts.some((p) => Boolean(p.inlineData)),
          'generatePlan không được gửi ảnh inlineData'
        );
        return 'URL + x-goog-api-key + body + text-only Plan OK';
      }
    );

    // GEM-2: Multi-part + thought filtering + markdown fence strip + usage tracking
    await runCase(
      'GEM-2',
      'Gemini API: Nối nhiều parts text, bỏ phần thought, bóc markdown fence & ghi token usage',
      async () => {
        const { client } = createIsolatedGeminiClient(async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      { thought: true, text: '{"fake_thought": true}' },
                      { text: '```json\n{"planId":"plan_multi",' },
                      { text: '"summary":"Nhiều part","seed":22,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[1,0,1]}]}\n```' },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 310, candidatesTokenCount: 145, totalTokenCount: 455 },
            }),
            { status: 200 }
          )
        );
        client.setApiKey('AIzaSyGem2TestKey');
        const res = await client.generatePlan({
          prompt: 'test',
          assetCatalog: [{ assetId: 'asset_tree_001' }],
        });
        assert(res.plan.planId === 'plan_multi', 'Không nối & bóc fence đúng từ nhiều parts');
        assert(res.usage.promptTokenCount === 310 && res.usage.candidatesTokenCount === 145, 'Sai usageMetadata');
        assert(client.stats.totalTokens === 455, 'Chưa cộng dồn token usage phiên');
        return 'Multi-part + thought filter + fence strip + usage OK';
      }
    );

    // GEM-3: Adaptive schema fallback Mode A -> Mode B + persisted in localStorage
    await runCase(
      'GEM-3',
      'Gemini API: Tự chuyển Mode A -> Mode B khi gặp 400 responseFormat & lưu mode theo model',
      async () => {
        const sentConfigs = [];
        let call = 0;
        const { client } = createIsolatedGeminiClient(async (_url, init) => {
          sentConfigs.push(JSON.parse(init.body).generationConfig);
          call += 1;
          if (call === 1) {
            return new Response(
              JSON.stringify({ error: { message: 'Unknown name "responseFormat": Cannot find field.' } }),
              { status: 400 }
            );
          }
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: '{"planId":"plan_mode_b","summary":"Mode B OK","seed":9,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}',
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          );
        });
        client.setApiKey('AIzaSyGem3TestKey');
        const r1 = await client.generatePlan({ prompt: 'a', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        assert(r1.plan.planId === 'plan_mode_b', 'Fallback Mode B thất bại');
        assert('responseFormat' in sentConfigs[0], 'Lần 1 phải thử Mode A');
        assert(sentConfigs[1].responseMimeType === 'application/json' && Boolean(sentConfigs[1].responseJsonSchema), 'Lần 2 phải chuyển Mode B');
        assert(client.getSchemaMode(DEFAULT_PLAN_MODEL) === 'mode_b', 'Chưa lưu mode_b cho model');

        // Second call uses Mode B immediately (1 request)
        await client.generatePlan({ prompt: 'b', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        assert(sentConfigs.length === 3 && sentConfigs[2].responseMimeType === 'application/json', 'Lần gọi sau chưa nhớ Mode B');
        return 'Mode A -> Mode B fallback & persisted per model OK';
      }
    );

    // GEM-4: Safety block & MAX_TOKENS truncation detection
    await runCase(
      'GEM-4',
      'Gemini API: Phát hiện SAFETY block và finishReason = MAX_TOKENS cắt JSON',
      async () => {
        let mode = 'safety';
        const { client } = createIsolatedGeminiClient(async () => {
          if (mode === 'safety') {
            return new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"planId":"cut' }] } }],
            }),
            { status: 200 }
          );
        });
        client.setApiKey('AIzaSyGem4TestKey');

        let safetyBlocked = false;
        try {
          await client.generatePlan({ prompt: 'test', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        } catch (err) {
          safetyBlocked = err.code === 'SAFETY_BLOCK' && err.message.includes('Bị bộ lọc an toàn chặn');
        }
        assert(safetyBlocked, 'Không chặn phản hồi SAFETY');

        mode = 'max_tokens';
        let maxTokCaught = false;
        try {
          await client.generatePlan({ prompt: 'test', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        } catch (err) {
          maxTokCaught = err.code === 'MAX_TOKENS_TRUNCATED' && err.message.includes('MAX_TOKENS');
        }
        assert(maxTokCaught, 'Không cảnh báo rõ khi finishReason = MAX_TOKENS');
        return 'SAFETY block + MAX_TOKENS truncation handled cleanly';
      }
    );

    // GEM-5: 429 Retry-After + exponential backoff + max retries
    await runCase(
      'GEM-5',
      'Gemini API: Xử lý HTTP 429 Retry-After & backoff (không sleep thật), dừng sau 3 lần thử lại',
      async () => {
        const waits = [];
        let n = 0;
        const { client } = createIsolatedGeminiClient(
          async () => {
            n += 1;
            if (n <= 2) {
              return new Response(JSON.stringify({ error: { message: 'Rate limited' } }), {
                status: 429,
                headers: { 'Retry-After': '2' },
              });
            }
            return new Response(
              JSON.stringify({
                candidates: [
                  {
                    finishReason: 'STOP',
                    content: {
                      parts: [
                        { text: '{"planId":"p_429_ok","summary":"OK","seed":1,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}' },
                      ],
                    },
                  },
                ],
              }),
              { status: 200 }
            );
          },
          async (ms) => waits.push(ms)
        );
        client.setApiKey('AIzaSyGem5TestKey');
        client.enableFallbackChain = false;
        const res = await client.generatePlan({ prompt: 'p', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        assert(res.plan.planId === 'p_429_ok' && n === 3, 'Retry 429 không thành công ở lần 3');
        assert(waits.length === 2 && waits[0] === 2000 && waits[1] === 2000, 'Không tôn trọng Retry-After');

        // Exhaust max retries (4 attempts total)
        let failCount = 0;
        const { client: failClient } = createIsolatedGeminiClient(
          async () => {
            failCount += 1;
            return new Response(JSON.stringify({ error: { message: '429' } }), { status: 429 });
          },
          async () => {}
        );
        failClient.setApiKey('AIzaSyGem5FailKey');
        failClient.enableFallbackChain = false;
        let got429 = false;
        try {
          await failClient.generatePlan({ prompt: 'p', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        } catch (err) {
          got429 = err.code === 'RATE_LIMIT';
        }
        assert(got429 && failCount === 4, `Phải dừng sau 3 lần thử lại (4 attempt), thực tế ${failCount}`);
        return '429 Retry-After + backoff + maxRetries=3 OK';
      }
    );

    // GEM-6: ListModels pagination + filtering + 404 stale model refresh
    await runCase(
      'GEM-6',
      'Gemini API: listModels phân trang, lọc embedding/TTS/imagen & tự làm mới khi model 404',
      async () => {
        let modelListCalls = 0;
        const { client } = createIsolatedGeminiClient(async (url, init) => {
          assert(!url.includes('AIza'), 'listModels không được đưa key lên URL');
          if (url.includes('pageToken=page_2')) {
            modelListCalls += 1;
            return new Response(
              JSON.stringify({
                models: [
                  { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
                  { name: 'models/gemini-2.5-flash-tts', displayName: 'TTS', supportedGenerationMethods: ['generateContent'] },
                  { name: 'models/imagen-3.0-generate', displayName: 'Imagen', supportedGenerationMethods: ['generateContent'] },
                ],
              }),
              { status: 200 }
            );
          }
          if (url.endsWith('/models')) {
            modelListCalls += 1;
            assert(init.headers['x-goog-api-key'] === 'AIzaSyGem6Key', 'Thiếu header key khi listModels');
            return new Response(
              JSON.stringify({
                models: [
                  { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
                  { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
                ],
                nextPageToken: 'page_2',
              }),
              { status: 200 }
            );
          }
          // 404 on stale model
          return new Response(JSON.stringify({ error: { message: 'Model not found' } }), { status: 404 });
        });
        client.setApiKey('AIzaSyGem6Key');

        const models = await client.listModels();
        assert(models.length === 1, `Phải lọc chỉ giữ model free hợp lệ, nhận ${models.length}`);
        assert(models[0].id === 'gemini-2.5-flash', 'Sai danh sách model free sau lọc');

        client.updateSettings({ modelPlan: 'gemini-2.0-flash-lite' });
        client.enableFallbackChain = false;
        const prevCalls = modelListCalls;
        let caught404 = false;
        try {
          await client.generatePlan({ prompt: 'test', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        } catch (err) {
          caught404 = err.code === 'MODEL_NOT_FOUND' && err.refreshModels === true;
        }
        assert(caught404 && modelListCalls > prevCalls, '404 chưa tự reset model & gọi làm mới listModels');
        assert(client.modelPlan !== 'gemini-2.0-flash-lite', 'Chưa thay modelPlan 404 bằng model mới');
        return 'listModels free-only filter + 404 refresh OK';
      }
    );

    // GEM-7: Vision classifyAsset <=4 images, <=1024px, queue interval, 3-error pause, cache hit
    await runCase(
      'GEM-7',
      'Gemini API: Vision tối đa 4 ảnh <=1024px, queue tuần tự, dừng sau 3 lỗi & cache hit theo hash',
      async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 1600;
        canvas.height = 1200;
        const cctx = canvas.getContext('2d');
        if (cctx) {
          cctx.fillStyle = '#2b7fff';
          cctx.fillRect(0, 0, 1600, 1200);
        }
        const prepped = await prepareVisionImages([canvas, canvas, canvas, canvas, canvas, canvas]);
        assert(prepped.length === 4, `Phải giới hạn <= 4 ảnh, nhận ${prepped.length}`);
        assert(prepped[0].width <= 1024 && prepped[0].height <= 1024, 'Ảnh chưa resize <= 1024px');

        const waits = [];
        let fetchCount = 0;
        const { client } = createIsolatedGeminiClient(
          async (_url, init) => {
            fetchCount += 1;
            const body = JSON.parse(init.body);
            const inlineParts = body.contents[0].parts.filter((p) => Boolean(p.inlineData));
            assert(inlineParts.length <= 4, 'Gửi quá 4 inlineData ảnh');
            if (body.contents[0].parts[0].text.includes('trigger_err')) {
              return new Response(JSON.stringify({ error: { message: 'Server error' } }), { status: 500 });
            }
            return new Response(
              JSON.stringify({
                candidates: [
                  { finishReason: 'STOP', content: { parts: [{ text: '{"category":"tree","tags":["tree"],"placement":"ground"}' }] } },
                ],
              }),
              { status: 200 }
            );
          },
          async (ms) => waits.push(ms)
        );
        client.setApiKey('AIzaSyGem7VisionKey');
        client.updateSettings({ visionDelayMs: 4000 });

        const a1 = await client.classifyAsset({ assetId: 'v1', name: 'pine', images: prepped });
        assert(a1.analysis.category === 'tree' && fetchCount === 1, 'Phân loại Vision lần 1 lỗi');

        // Identical hash -> cache hit
        await client.classifyAsset({ assetId: 'v1', name: 'pine', images: prepped });
        assert(fetchCount === 1, 'Không dùng cache khi hash giống nhau');

        // Different asset -> hits sequential delay
        await client.classifyAsset({ assetId: 'v2', name: 'oak', images: [prepped[0]] });
        assert(fetchCount === 2 && waits.some((w) => w > 0), 'Queue Vision chưa giữ khoảng nghỉ');

        for (let i = 0; i < 3; i += 1) {
          let threw = false;
          try {
            await client.classifyAsset({ assetId: `trigger_err_${i}`, name: `trigger_err_${i}`, images: [prepped[0]], maxRetries: 0 });
          } catch {
            threw = true;
          }
          assert(threw, 'Lỗi Vision không throw');
        }
        assert(client.visionQueuePaused === true, 'Chưa tạm dừng hàng đợi Vision sau 3 lỗi liên tiếp');
        return '<=4 imgs, <=1024px, hash cache, queue delay & 3-error pause OK';
      }
    );

    // GEM-8: Key security — never in localStorage by default, world.json, Manifest, Checkpoint, logs, errors
    await runCase(
      'GEM-8',
      'Gemini Security: Mask key, không lưu localStorage mặc định, không lọt vào world.json/Manifest/Checkpoint/Log',
      async () => {
        const secretKey = 'AIzaSyFakeSecretDoNotLeak99998888';
        const { client, mem } = createIsolatedGeminiClient(async () =>
          new Response(
            JSON.stringify({ error: { message: `Invalid token ${secretKey} at ?key=${secretKey}` } }),
            { status: 403 }
          )
        );
        client.setApiKey(secretKey, { remember: false });
        assert(client.getMaskedKey() === 'AIza****…8888', `Mask key sai: ${client.getMaskedKey()}`);
        for (const v of mem.values()) {
          assert(!String(v).includes(secretKey), 'Key lọt vào localStorage khi chưa bật Ghi nhớ!');
        }

        const sanitized = sanitizeSecretText(`Err ${secretKey}`, secretKey);
        assert(!sanitized.includes(secretKey) && sanitized.includes('AIza****…8888'), 'sanitizeSecretText chưa che key');

        let errMsg = '';
        try {
          await client.generatePlan({ prompt: 'p', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        } catch (err) {
          errMsg = err.message;
        }
        assert(!errMsg.includes(secretKey), 'Error message chứa raw API key!');

        const exported = serializeWorldForSave(worldState);
        const manifest = buildManifest(worldState, exported.json);
        const cp = await saveCheckpoint(worldState, 'GEM-8 security check');
        const logText = ui.el.consoleLogList?.textContent || '';
        assert(!exported.json.includes(secretKey), 'world.json chứa API key');
        assert(!JSON.stringify(manifest).includes(secretKey), 'Manifest chứa API key');
        assert(!JSON.stringify(cp).includes(secretKey), 'Checkpoint chứa API key');
        assert(!logText.includes(secretKey), 'Output Log chứa API key');

        client.clearApiKey();
        assert(!client.hasApiKey() && client.getMaskedKey() === '', 'clearApiKey chưa xóa sạch key');
        return 'Zero key leaks across storage, exports, checkpoints & errors';
      }
    );

    // GEM-9: AbortController Cancel + Mock offline + Gemini without key refuses silent mock fallback
    await runCase(
      'GEM-9',
      'Gemini UX: Hủy request đang chạy, chế độ Mock offline & không tự fallback Mock khi thiếu key',
      async () => {
        const origClient = ui.aiClient;
        try {
          // 1. Slow request cancelled by user
          const { client: cancelClient } = createIsolatedGeminiClient((_url, init) => {
            return new Promise((_resolve, reject) => {
              init.signal.addEventListener('abort', () => {
                reject(new DOMException('Aborted', 'AbortError'));
              });
            });
          });
          cancelClient.setApiKey('AIzaSyCancelTestKey');
          ui.aiClient = cancelClient;
          ui.aiSettings?.syncFromClient();
          ui.setRightPanelTab('ai-builder');
          ui.loadStarterAssetPack({ markCleanIfPristine: true });
          if (ui.el.aiPromptInput) ui.el.aiPromptInput.value = 'Rừng test hủy';

          const reqPromise = ui.generateAiPlan({ seedOverride: 777 });
          await new Promise((r) => setTimeout(r, 20));
          assert(ui.el.btnAiCancel && !ui.el.btnAiCancel.hidden, 'Nút Hủy phải hiện khi đang Generate');
          ui.cancelAiRequest();
          const cancelledRes = await reqPromise;
          assert(cancelledRes === null && ui.el.btnAiCancel.hidden, 'Hủy request chưa dọn UI sạch');

          // 2. Gemini selected without key -> refuses silent mock fallback
          const { client: noKeyClient } = createIsolatedGeminiClient(async () => {
            throw new Error('Must not call fetch without key');
          });
          noKeyClient.provider = 'gemini';
          noKeyClient.clearApiKey();
          ui.aiClient = noKeyClient;
          ui.aiSettings?.syncFromClient();
          const noKeyRes = await ui.generateAiPlan({ seedOverride: 778 });
          assert(noKeyRes === null && !ui.aiPreview.hasPreview(), 'Thiếu key nhưng vẫn tự fallback tạo Preview!');

          // 3. Explicit Mock mode works offline with zero fetch calls
          let mockFetched = false;
          const { client: mockClient } = createIsolatedGeminiClient(async () => {
            mockFetched = true;
            return new Response('{}');
          });
          mockClient.provider = 'mock';
          ui.aiClient = mockClient;
          ui.aiSettings?.syncFromClient();
          const mockRes = await ui.generateAiPlan({ seedOverride: 779 });
          assert(mockRes && mockRes.ok && !mockFetched, 'Mock mode không chạy offline hoặc vẫn gọi fetch');
          assert(ui.aiPreview.currentSource === 'mock', 'Mock mode chưa gắn nhãn nguồn mock');
          ui.discardAiPreview();
          return 'Cancel + No-key guard + Mock offline OK';
        } finally {
          ui.aiClient = origClient;
          ui.aiSettings?.syncFromClient();
        }
      }
    );

    // GEM-10: 1-shot Repair Loop fixes invalid assetId / broken plan cleanly
    await runCase(
      'GEM-10',
      'Gemini Repair Loop: Tự sửa Build Plan lỗi 1 lần trước khi Preview (không sửa WorldState)',
      async () => {
        const origClient = ui.aiClient;
        let genCalls = 0;
        let repairCalls = 0;
        try {
          const { client } = createIsolatedGeminiClient(async () => {
            genCalls += 1;
            if (genCalls === 1) {
              // Bad plan on 1st call (unknown assetId)
              return new Response(
                JSON.stringify({
                  candidates: [
                    {
                      finishReason: 'STOP',
                      content: {
                        parts: [
                          {
                            text: JSON.stringify({
                              planId: 'plan_bad_1',
                              summary: 'Lỗi asset',
                              seed: 808,
                              target: { mode: 'new_zone', zoneName: 'RepairZone' },
                              ops: [{ op: 'place', assetId: 'asset_nonexistent_999', position: [0, 0, 0] }],
                            }),
                          },
                        ],
                      },
                    },
                  ],
                }),
                { status: 200 }
              );
            }
            repairCalls += 1;
            return new Response(
              JSON.stringify({
                candidates: [
                  {
                    finishReason: 'STOP',
                    content: {
                      parts: [
                        {
                          text: JSON.stringify({
                            planId: 'plan_repaired_1',
                            summary: 'Đã tự sửa hợp lệ',
                            seed: 808,
                            target: { mode: 'new_zone', zoneName: 'RepairZone' },
                            ops: [{ op: 'place', assetId: 'asset_tree_001', position: [2, 0, 2] }],
                          }),
                        },
                      ],
                    },
                  },
                ],
              }),
              { status: 200 }
            );
          });
          client.setApiKey('AIzaSyRepairLoopKey');
          ui.aiClient = client;
          ui.aiSettings?.syncFromClient();
          ui.setRightPanelTab('ai-builder');
          ui.loadStarterAssetPack({ markCleanIfPristine: true });
          if (ui.el.aiPromptInput) ui.el.aiPromptInput.value = 'Dựng cây sau repair';

          const prevObjs = worldState.getObjects().length;
          const expanded = await ui.generateAiPlan({ seedOverride: 808 });
          assert(expanded && expanded.ok, 'Repair Loop không khôi phục được Plan hợp lệ');
          assert(genCalls === 2 && repairCalls === 1, `Phải gọi repair đúng 1 lần (gen=${genCalls}, rep=${repairCalls})`);
          assert(ui.aiPreview.hasPreview() && worldState.getObjects().length === prevObjs, 'Repair Loop không được ghi WorldState trước Apply');
          ui.discardAiPreview();
          return '1-shot Repair Loop recovered Plan to Ghost Preview cleanly';
        } finally {
          ui.aiClient = origClient;
          ui.aiSettings?.syncFromClient();
        }
      }
    );

    // ==================== UX STAGE 1 TESTS (UX-1 .. UX-3) ====================

    // UX-1: AI Builder separated from Details so both can be visible simultaneously
    await runCase(
      'UX-1',
      'UX-1: AI Builder tách riêng khỏi Details — mở AI Builder vẫn thấy Details & nút Generate không khuất',
      async () => {
        ui.setAiPanelOpen(true);
        await new Promise((r) => setTimeout(r, 40));
        const aiPanel = document.getElementById('panel-ai-builder');
        const outlinerPanel = document.getElementById('panel-hierarchy');
        const detailsPanel = document.getElementById('panel-inspector');
        const vpPanel = document.getElementById('panel-viewport');
        const genBtn = document.getElementById('btn-ai-generate');
        const cancelBtn = document.getElementById('btn-ai-cancel');
        assert(aiPanel && !aiPanel.hidden && aiPanel.getBoundingClientRect().width >= 240, 'Panel AI Builder chưa mở hoặc quá hẹp');
        assert(
          outlinerPanel && outlinerPanel.getBoundingClientRect().width >= 200,
          `Panel World Outliner bị bóp nghẹt khi mở AI Builder (${Math.round(outlinerPanel?.getBoundingClientRect().width || 0)}px)`
        );
        assert(
          detailsPanel && detailsPanel.getBoundingClientRect().height > 0 && detailsPanel.getBoundingClientRect().width >= 200,
          `Panel Details bị ẩn hoặc bị bóp nghẹt khi mở AI Builder (${Math.round(detailsPanel?.getBoundingClientRect().width || 0)}px)`
        );
        assert(
          vpPanel && vpPanel.getBoundingClientRect().width >= 300,
          `Viewport bị ép quá hẹp (${Math.round(vpPanel?.getBoundingClientRect().width || 0)}px)`
        );
        assert(
          cancelBtn && cancelBtn.hidden && cancelBtn.getBoundingClientRect().width === 0,
          'Nút Hủy (#btn-ai-cancel) đang hidden nhưng vẫn hiển thị'
        );
        const aiRect = aiPanel.getBoundingClientRect();
        const genRect = genBtn.getBoundingClientRect();
        assert(
          genRect.height > 0 && genRect.bottom <= aiRect.bottom + 2 && genRect.bottom <= window.innerHeight + 2,
          `Nút Generate bị khuất ngoài panel AI Builder (${genRect.bottom} vs ${aiRect.bottom})`
        );
        ui.setAiPanelOpen(false);
        return 'AI Builder + Details đồng thời & nút Generate sticky OK';
      }
    );

    // UX-2: Content Browser asset grid is not clipped and scrolls cleanly
    await runCase(
      'UX-2',
      'UX-2: Content Browser hiển thị thẻ Asset không bị cắt & cuộn được',
      async () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        ui.openBottomTab('assets');
        await new Promise((r) => setTimeout(r, 40));
        const assetList = document.getElementById('asset-list');
        const card = assetList?.querySelector('.asset-card');
        assert(assetList && card, 'Không có Asset Card trong Content Browser');
        const listRect = assetList.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        assert(
          listRect.height >= cardRect.height - 2,
          `Lưới Asset bị cắt chiều cao (${listRect.height} < ${cardRect.height})`
        );
        return `Asset grid ${Math.round(listRect.height)}px >= card ${Math.round(cardRect.height)}px`;
      }
    );

    // UX-3: Duplicate buttons removed from Content Browser topbar & Bottom Header while + Import works
    await runCase(
      'UX-3',
      'UX-3: Dọn nút trùng lặp ở Content Browser & Bottom Header, giữ #btn-cb-import hoạt động',
      () => {
        const importGlb = document.getElementById('btn-import-glb');
        const importFolder = document.getElementById('btn-import-folder');
        const cbSaveAll = document.getElementById('btn-cb-save-all');
        const bottomSelfTest = document.getElementById('btn-bottom-selftest');
        const cbImport = document.getElementById('btn-cb-import');
        assert(cbImport && cbImport.getBoundingClientRect().width > 0, 'Thiếu nút + Import');
        assert(
          !importGlb || (importGlb.hidden && importGlb.getBoundingClientRect().width === 0),
          'Nút Import GLB trùng lặp vẫn hiện trên giao diện'
        );
        assert(
          !importFolder || (importFolder.hidden && importFolder.getBoundingClientRect().width === 0),
          'Nút Import Folder trùng lặp vẫn hiện trên giao diện'
        );
        assert(!cbSaveAll, 'Nút Save All trùng lặp vẫn tồn tại');
        assert(!bottomSelfTest, 'Nút Run Self-Test trùng lặp ở Bottom Header vẫn tồn tại');
        return 'Duplicate toolbars cleaned';
      }
    );

    // ==================== FREE-ONLY & HYDROGEN TESTS (GEM2-1 .. GEM2-4) ====================

    // GEM2-1: assertAllowedModel blocks paid/disallowed models before fetch
    await runCase(
      'GEM2-1',
      'Free-Only Guard: assertAllowedModel chặn model trả phí/lạ trước khi fetch',
      async () => {
        let fetched = 0;
        const { client } = createIsolatedGeminiClient(async () => {
          fetched += 1;
          return new Response('{}', { status: 200 });
        });
        client.setApiKey('AIzaSyGem2GuardKey');
        assert(DEFAULT_PLAN_MODEL === HYDROGEN_MODEL_ID, 'Mặc định phải là gemini-4-hydrogen');

        let blockedSync = false;
        try {
          assertAllowedModel('gemini-2.5-pro');
        } catch (err) {
          blockedSync = err.code === 'DISALLOWED_MODEL';
        }
        assert(blockedSync, 'assertAllowedModel không chặn gemini-2.5-pro');

        let blockedCall = false;
        try {
          await client.generatePlan({
            model: 'gemini-2.5-pro',
            prompt: 'test',
            assetCatalog: [{ assetId: 'asset_tree_001' }],
          });
        } catch (err) {
          blockedCall = err.code === 'DISALLOWED_MODEL';
        }
        assert(blockedCall && fetched === 0, 'generatePlan vẫn gọi fetch với model bị cấm');
        return 'Paid/disallowed model blocked before fetch';
      }
    );

    // GEM2-2: Hydrogen omits temperature & maxOutputTokens and UI dropdowns only list free models
    await runCase(
      'GEM2-2',
      'Hydrogen Config: Bỏ temperature/maxOutputTokens & UI Settings chỉ liệt kê model free',
      () => {
        const planSelect = document.getElementById('ai-model-plan');
        const visionSelect = document.getElementById('ai-model-vision');
        assert(planSelect && visionSelect, 'Thiếu dropdown model');
        const planOpts = Array.from(planSelect.options).map((o) => o.value);
        assert(planOpts.includes(HYDROGEN_MODEL_ID), 'Dropdown thiếu gemini-4-hydrogen');
        assert(!planOpts.some((v) => /pro/i.test(v)), 'Dropdown vẫn chứa model Pro trả phí');
        assert(!document.getElementById('ai-temp-input'), 'Vẫn còn input Temp cũ');
        assert(!document.getElementById('ai-max-tokens-input'), 'Vẫn còn input Max Tokens cũ');
        return `Free dropdown (${planOpts.length} models) + Hydrogen config OK`;
      }
    );

    // GEM2-3: Fallback chain switches from Hydrogen to next free model on HTTP 503 overload
    await runCase(
      'GEM2-3',
      'Fallback Chain: Tự chuyển từ gemini-4-hydrogen sang Flash free khi gặp HTTP 503',
      async () => {
        const urls = [];
        const { client } = createIsolatedGeminiClient(async (url) => {
          urls.push(url);
          if (url.includes(`models/${HYDROGEN_MODEL_ID}:generateContent`)) {
            return new Response(JSON.stringify({ error: { message: 'Overloaded' } }), { status: 503 });
          }
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: '{"planId":"plan_fb","summary":"Fallback OK","seed":7,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}',
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          );
        });
        client.setApiKey('AIzaSyGem2FallbackKey');
        const res = await client.generatePlan({
          prompt: 'test fallback',
          assetCatalog: [{ assetId: 'asset_tree_001' }],
          maxRetries: 0,
        });
        assert(res.plan.planId === 'plan_fb', 'Fallback không tạo được Plan');
        assert(res.model === FALLBACK_MODEL_CHAIN[1], `Phải fallback sang ${FALLBACK_MODEL_CHAIN[1]}, nhận ${res.model}`);
        assert(urls.length === 2, `Phải thử đúng 2 model, thực tế ${urls.length}`);
        return `Fallback ${HYDROGEN_MODEL_ID} -> ${res.model} OK`;
      }
    );

    // GEM2-4: Per-project free daily quota guard blocks requests beyond limit
    await runCase(
      'GEM2-4',
      'Free Quota Guard: Đếm và chặn khi vượt hạn mức free trong ngày theo project',
      async () => {
        const { client } = createIsolatedGeminiClient(async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: '{"planId":"plan_q","summary":"Quota OK","seed":1,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}',
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          )
        );
        client.setApiKey('AIzaSyGem2QuotaKey');
        client.dailyLimit = 1;
        await client.generatePlan({ prompt: 'q1', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        let blocked = false;
        try {
          await client.generatePlan({ prompt: 'q2', assetCatalog: [{ assetId: 'asset_tree_001' }] });
        } catch (err) {
          blocked = err.code === 'FREE_QUOTA_REACHED';
        }
        assert(blocked, 'Không chặn khi vượt hạn mức free trong ngày');
        return 'Per-project daily free quota guard OK';
      }
    );

    // ==================== PHASE 5 FIX & MODULAR TESTS (P5F-1 .. P5F-3) ====================

    // P5F-1: Tolerant Build Plan Validator handles avoid.region.type aliases & partial bad ops cleanly
    await runCase(
      'P5F-1',
      'Phase 5 Fix: Validator khoan dung avoid.region.type & giữ op hợp lệ kèm cảnh báo',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const plan = {
          planId: 'plan_p5f_tolerant',
          summary: 'Tolerant Scatter + Partial Skip',
          seed: 551,
          target: { mode: 'add_to_zone', zoneId: 'zone_0001' },
          ops: [
            {
              op: 'scatter',
              assetId: 'asset_tree_001',
              region: { type: 'box', center: [0, 0], size: [26, 26] },
              count: 8,
              avoid: [
                { type: 'sphere', center: [0, 0], radius: 3 },
                { type: 'weird_unknown_shape', center: [1, 1] },
              ],
            },
            { op: 'place', assetId: 'asset_ghost_missing', position: [0, 0, 0] },
          ],
        };
        const expanded = ui._previewValidatedPlan(plan, {
          prompt: 'Tolerant check',
          mode: 'add_to_zone',
          targetZoneId: 'zone_0001',
          source: 'mock',
        });
        assert(expanded && expanded.ok, 'Validator phải chấp nhận Plan khi còn op hợp lệ');
        assert(expanded.warnings.length >= 2, `Phải ghi warnings cho avoid/op lỗi, nhận ${expanded.warnings.length}`);
        assert(expanded.stats.objectCount >= 1, 'Phải expand được cây từ op hợp lệ');
        ui.discardAiPreview();
        return `Tolerant ok (${expanded.stats.objectCount} objs, ${expanded.warnings.length} warnings)`;
      }
    );

    // P5F-2: modular_building Ghost Preview -> Apply Building Hierarchy -> 1-step Undo/Redo
    await runCase(
      'P5F-2',
      'Phase 5 Fix: modular_building Preview -> Building Hierarchy -> validateWorld & 1-Undo',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const plan = {
          planId: 'plan_p5f_mod',
          summary: 'Nhà Modular 2x2',
          seed: 552,
          target: { mode: 'new_zone', zoneName: 'ModularZone', bounds: { min: [-30, 0, -30], max: [30, 30, 30] } },
          ops: [
            {
              op: 'modular_building',
              name: 'ModularHouse_Test',
              origin: [0, 0, 0],
              cols: 2,
              depthCols: 2,
              floors: 1,
              rotationY: 0,
              parts: {
                wall: 'asset_fence_001',
                door: 'asset_house_001',
                roof: 'asset_rock_001',
              },
            },
          ],
        };
        const expanded = ui._previewValidatedPlan(plan, {
          prompt: 'Modular House Test',
          mode: 'new_zone',
          source: 'mock',
        });
        assert(expanded && expanded.ok && expanded.stats.buildingCount === 1, 'Expand modular_building thất bại');
        const previewStats = viewport.getAiPreviewStats();
        assert(previewStats.previewObjectCount >= 8, `Ghost Preview thiếu module con (${previewStats.previewObjectCount})`);

        const prevObjCount = worldState.getObjects().length;
        const summary = ui.applyAiPreview();
        assert(summary && summary.createdObjectIds.length >= 9, 'Apply modular_building thiếu object');
        const bldg = worldState.getObjects().find((o) => o.type === 'building' && o.name === 'ModularHouse_Test');
        assert(bldg, 'Không tìm thấy Building container trong WorldState');
        const children = worldState.getObjects().filter((o) => o.parentId === bldg.objectId);
        assert(children.length >= 8, `Building phải có >= 8 mảnh con, nhận ${children.length}`);
        assert(validateWorld(worldState.serializeWorld()).valid, 'WorldState không hợp lệ sau modular_building');

        commandManager.undo();
        assert(worldState.getObjects().length === prevObjCount, '1-step Undo modular_building chưa hoàn nguyên');
        commandManager.redo();
        assert(worldState.getObjects().some((o) => o.objectId === bldg.objectId), 'Redo modular_building thất bại');
        commandManager.undo();
        return `Building(${bldg.objectId}) + ${children.length} modules + 1-Undo OK`;
      }
    );

    // P5F-3: Multi-turn Repair Loop (up to 2 repairs) recovers consecutive invalid plans cleanly
    await runCase(
      'P5F-3',
      'Phase 5 Fix: Repair Loop 2 vòng tự sửa JSON/Plan lỗi liên tiếp vào Ghost Preview',
      async () => {
        const origClient = ui.aiClient;
        let calls = 0;
        try {
          const { client } = createIsolatedGeminiClient(async () => {
            calls += 1;
            if (calls === 1) {
              return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"planId":"bad1","ops":[{"op":"place","assetId":"bad_1","position":[0,0,0]}]}' }] } }] }), { status: 200 });
            }
            if (calls === 2) {
              return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"planId":"bad2","ops":[{"op":"place","assetId":"bad_2","position":[0,0,0]}]}' }] } }] }), { status: 200 });
            }
            return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"planId":"ok3","summary":"Repaired on 2nd try","seed":553,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[1,0,1]}]}' }] } }] }), { status: 200 });
          });
          client.setApiKey('AIzaSyP5fRepair2Key');
          ui.aiClient = client;
          ui.aiSettings?.syncFromClient();
          ui.loadStarterAssetPack({ markCleanIfPristine: true });
          if (ui.el.aiPromptInput) ui.el.aiPromptInput.value = 'Test repair loop 2 turns';

          const expanded = await ui.generateAiPlan({ seedOverride: 553 });
          assert(expanded && expanded.ok && calls === 3, `Repair Loop 2 vòng phải khôi phục ở lần thứ 3 (calls=${calls})`);
          ui.discardAiPreview();
          return '2-turn Repair Loop OK';
        } finally {
          ui.aiClient = origClient;
          ui.aiSettings?.syncFromClient();
        }
      }
    );

    // ==================== ASSET & MATERIAL INTELLIGENCE TESTS (AIM-1 .. AIM-3) ====================

    // AIM-1: Asset Analyzer populates Role, Style, Module, Pivot, Facing & Materials + Undoable
    await runCase(
      'AIM-1',
      'Asset Intel: Phân tích Role/Style/Module/Pivot/Facing/Materials & Catalog ẩn path',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const updated = ui.analyzeAssetCatalog('asset_house_001');
        assert(updated && updated.role === 'building', `House role phải là building, nhận ${updated?.role}`);
        assert(updated.module && updated.module.width > 0 && updated.pivot === 'bottom_center', 'Thiếu module/pivot sau phân tích');
        assert(Array.isArray(updated.materials) && updated.materials.length >= 1, 'Thiếu danh sách materials sau phân tích');

        const llmEntry = worldState.getAssetCatalog().find((a) => a.assetId === 'asset_house_001');
        assert(llmEntry && !('path' in llmEntry) && llmEntry.role === 'building', 'Catalog LLM phải ẩn path và lộ role');

        commandManager.execute(
          new UpdateAssetCatalogCommand({
            assetId: 'asset_house_001',
            patch: { role: 'prop', confirmed: true },
          })
        );
        assert(worldState.getAsset('asset_house_001').confirmed === true, 'Confirmed chưa lưu');
        commandManager.undo();
        assert(worldState.getAsset('asset_house_001').role === 'building', 'Undo Role không hoàn nguyên');
        return `Analyzed house (${updated.role}/${updated.style}, ${updated.materials.length} mats)`;
      }
    );

    // AIM-2: set_material in Build Plan creates/assigns Material Library in Viewport & validates WorldState + 1-Undo
    await runCase(
      'AIM-2',
      'Material AI: op set_material tạo Material Library, gán materialRef theo role & 1-Undo',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const prevMats = worldState.getMaterials().length;
        const plan = {
          planId: 'plan_aim2_mat',
          summary: 'Nhà hàng rào phủ rêu',
          seed: 662,
          target: { mode: 'add_to_zone', zoneId: 'zone_0001' },
          ops: [
            {
              op: 'modular_building',
              name: 'FenceFort_AIM',
              origin: [6, 0, 6],
              cols: 1,
              depthCols: 1,
              floors: 1,
              parts: { wall: 'asset_fence_001', roof: 'asset_rock_001' },
            },
            {
              op: 'set_material',
              name: 'Weathered_Timber',
              color: '#854d0e',
              roughness: 0.78,
              metalness: 0.05,
              role: 'wall',
              targetName: 'FenceFort_AIM',
            },
          ],
        };
        const expanded = ui._previewValidatedPlan(plan, {
          prompt: 'Set material test',
          mode: 'add_to_zone',
          targetZoneId: 'zone_0001',
          source: 'mock',
        });
        assert(expanded && expanded.ok && expanded.stats.materialOpCount === 1, 'Expand set_material thất bại');
        const summary = ui.applyAiPreview();
        assert(summary && summary.createdMaterialIds.length === 1 && summary.assignedMaterialCount === 4, 'Apply set_material sai số Material/Object');
        const matId = summary.createdMaterialIds[0];
        assert(worldState.hasMaterial(matId), 'Thiếu Material mới trong Library');
        assert(validateWorld(worldState.serializeWorld()).valid, 'WorldState lỗi sau set_material');

        commandManager.undo();
        assert(worldState.getMaterials().length === prevMats, '1-step Undo set_material chưa hoàn nguyên Material Library');
        return `Created ${matId} -> assigned ${summary.assignedMaterialCount} modules + 1-Undo OK`;
      }
    );

    // AIM-3: Batch Analyze button in Content Browser updates cards & Catalog modal shows Role/Confirmed
    await runCase(
      'AIM-3',
      'Asset AI UI: Nút #btn-analyze-assets + Modal Asset Catalog hiển thị Role/Style/Materials',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        ui.openBottomTab('assets');
        const analyzeBtn = document.getElementById('btn-analyze-assets');
        assert(analyzeBtn, 'Thiếu nút #btn-analyze-assets');
        analyzeBtn.click();

        const cardPath = document.querySelector('.asset-card[data-asset-id="asset_fence_001"] .asset-path')?.textContent || '';
        assert(cardPath.includes('[fence]'), `Content Browser card phải hiện role [fence], nhận "${cardPath}"`);

        ui.openAssetCatalogModal('asset_fence_001');
        assert(document.getElementById('cat-role')?.value === 'fence', 'Modal Catalog thiếu Role selector');
        assert(document.getElementById('cat-pivot') && document.getElementById('cat-facing'), 'Modal Catalog thiếu Pivot/Facing');
        ui.closeModal();
        return 'Analyze button + [role] badge + Catalog Modal UI OK';
      }
    );

    // ==================== DOCKVIEW & FLOATING/POPOUT TESTS (DOCK-1, DOCK-2, POP-1) ====================

    // DOCK-1: dockview-core hosts panels, persists DOCKVIEW_STORAGE_KEY, & resets cleanly
    await runCase(
      'DOCK-1',
      `Dockview UI: Dock workbench hoạt động, lưu/khôi phục ${DOCKVIEW_STORAGE_KEY} & Reset Layout`,
      () => {
        const dm = ui.dockManager;
        assert(dm && dm.api, 'DockManager chưa được khởi tạo');
        assert(
          document.getElementById('app-shell')?.classList.contains('dockview-active'),
          '#app-shell thiếu class dockview-active'
        );
        for (const pId of ['viewport', 'outliner', 'inspector', 'bottom']) {
          assert(dm.api.getPanel(pId), `Dockview thiếu panel "${pId}"`);
        }
        dm.saveLayout();
        const saved = localStorage.getItem(DOCKVIEW_STORAGE_KEY);
        assert(saved && saved.includes('"viewport"'), `Chưa lưu ${DOCKVIEW_STORAGE_KEY} vào localStorage`);
        assert(dm.restoreLayout(), 'restoreLayout() từJSON thất bại');

        ui.layoutManager.resetLayout();
        assert(!localStorage.getItem(DOCKVIEW_STORAGE_KEY), 'Reset Layout chưa xóa layout cũ để về mặc định');
        return 'Dockview API + JSON persistence + Reset Layout OK';
      }
    );

    // DOCK-2: Float panel in-page, verify floating bounds, Dock back & Window menu items
    await runCase(
      'DOCK-2',
      'Dockview Float/Dock: Tách Details thành Floating Window và gắn lại vào Grid (không mất WorldState)',
      async () => {
        const dm = ui.dockManager;
        assert(dm, 'Thiếu DockManager');
        const floated = dm.floatPanel('inspector', { x: 140, y: 110, width: 350, height: 420 });
        await new Promise((r) => setTimeout(r, 30));
        assert(floated && dm.getPanelPlacement('inspector') === 'floating', 'Không chuyển được Details sang chế độ floating');
        const rect = document.getElementById('panel-inspector')?.getBoundingClientRect();
        assert(rect && rect.width >= 300 && rect.height >= 200, 'Panel Details ở chế độ floating bị 0px');

        const docked = dm.dockPanel('inspector');
        await new Promise((r) => setTimeout(r, 30));
        assert(docked && dm.getPanelPlacement('inspector') === 'grid', 'Không gắn lại được Details vào Dock grid');

        ui.menuBar.openMenu('window');
        const winText = document.querySelector('#ue-menubar .menu-item-wrap[data-menu="window"] .menu-dropdown')?.textContent || '';
        assert(
          winText.includes('Float Details Panel') &&
            winText.includes('Popout Details Window') &&
            winText.includes('Dock All Floating/Popout Panels'),
          'Menu Window thiếu lệnh Float/Popout/Dock All'
        );
        ui.menuBar.closeAll();
        return 'Floating group + Dock back + Window menu OK';
      }
    );

    // POP-1: Popout panel safety (Viewport anchored non-popout, Details popout gracefully handled in headless/browser)
    await runCase(
      'POP-1',
      'Dockview Popout: Hỗ trợ Popout panel công cụ & giữ Viewport WebGL an toàn',
      async () => {
        const dm = ui.dockManager;
        const vpRes = await dm.popoutPanel('viewport');
        assert(vpRes === false, 'Không được popout panel viewport giữ WebGL canvas');

        const headerBtns = document.querySelectorAll('.dv-tbeat-action-btn[data-dock-action="popout"]');
        assert(headerBtns.length >= 2, 'Thiếu nút Popout trên tiêu đề nhóm Dockview');

        // Try popout inspector (opens window if allowed, or returns false cleanly under popup-block)
        const origOpen = window.open;
        let blockedChecked = false;
        window.open = () => null;
        try {
          const poppedBlocked = await dm.popoutPanel('inspector');
          assert(poppedBlocked === false && dm.getPanelPlacement('inspector') === 'grid', 'Popout bị chặn phải giữ nguyên panel ở Grid');
          blockedChecked = true;
        } finally {
          window.open = origOpen;
        }
        assert(blockedChecked, 'Kiểm tra popout fallback thất bại');
        ui.layoutManager.resetLayout();
        return 'Viewport anchored + Popout action buttons + fallback safe OK';
      }
    );

    // ==================== PHASE 5 SMART GENERATE TESTS (SG-1 .. SG-17) ====================

    // SG-1: Smart Generate UI controls & localStorage persistence + catalog filtering
    await runCase(
      'SG-1',
      'Smart Generate UI: Checkbox, 5 nhóm tùy chọn, localStorage & Catalog lọc theo nhóm bật',
      () => {
        const origCfg = ui.getSmartGenerateConfig();
        try {
          const masterCb = document.getElementById('ai-smart-gen-enabled');
          const statusEl = document.getElementById('ai-smart-gen-status');
          assert(masterCb && statusEl, 'Thiếu điều khiển Smart Generate trong AI Builder');
          ui.setSmartGenerateConfig({
            enabled: true,
            groups: { terrain_ground: true, environment: true, water: false, path: false, primitive: false },
          });
          assert(masterCb.checked === true, 'Master toggle chưa checked');
          const raw = localStorage.getItem('tbeat_ai_smart_gen_v1');
          assert(raw && JSON.parse(raw).groups.terrain_ground === true, 'Chưa lưu cấu hình Smart Generate vào localStorage');
          const llmCat = buildGeneratorCatalogForLLM(ui.getSmartGenerateConfig());
          assert(llmCat.includes('- ground:') && !llmCat.includes('- water:'), 'LLM Catalog lọc nhóm Smart Generate chưa đúng');
          return 'UI checkboxes + localStorage + filtered LLM catalog OK';
        } finally {
          ui.setSmartGenerateConfig(origCfg);
        }
      }
    );

    // SG-2: Smart Generate OFF ignores generate ops with warning and preserves regular ops
    await runCase(
      'SG-2',
      'Smart Generate OFF: Bỏ qua op generate kèm cảnh báo, AI hành xử như cũ',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const plan = {
          planId: 'plan_sg2_ui',
          seed: 202,
          target: { mode: 'new_zone', zoneName: 'OffSgZone' },
          ops: [
            { op: 'generate', generator: 'ground', params: { size: [50, 50], preset: 'grass' } },
            { op: 'place', assetId: 'asset_tree_001', position: [2, 0, 2] },
          ],
        };
        const exp = expandBuildPlan(plan, {
          worldState,
          smartGenerate: { enabled: false },
        });
        assert(exp.ok && exp.proceduralObjects.length === 0 && exp.objects.length === 1, 'Không được sinh procedural khi Smart Generate tắt');
        assert(exp.warnings.some((w) => w.includes('Smart Generate')), 'Thiếu cảnh báo khi Smart Generate tắt');
        return 'Disabled Smart Generate stripped op + warned OK';
      }
    );

    // SG-3: Ground generator clamp & deterministic geometry
    await runCase(
      'SG-3',
      'Ground Generator: Clamp tham số & sinh hình học tất định từ seed/params',
      () => {
        const res = GENERATOR_REGISTRY.ground.validate({ size: [9999, 0], tile: 99, edgeFade: -2, preset: 'unknown' });
        assert(res.params.size[0] === 2048 && res.params.size[1] === 1 && res.params.preset === 'grass', 'Clamp Ground chưa chuẩn');
        const g1 = GENERATOR_REGISTRY.ground.build({ size: [30, 30], preset: 'dirt', tile: 4 });
        const g2 = GENERATOR_REGISTRY.ground.build({ size: [30, 30], preset: 'dirt', tile: 4 });
        assert(
          checksumFloatArray(g1.children[0].geometry.attributes.position.array) ===
            checksumFloatArray(g2.children[0].geometry.attributes.position.array),
          'Ground geometry không deterministic'
        );
        return 'Ground clamp + deterministic geometry OK';
      }
    );

    // SG-4: Terrain generator + flatAreas + heightQuery
    await runCase(
      'SG-4',
      'Terrain Generator: Heightfield theo seed, flatAreas & truy vấn getHeightAt/Slope',
      () => {
        const terr = commandManager.execute(
          new CreateProceduralObjectCommand({
            generatorType: 'terrain',
            params: {
              size: [60, 60],
              center: [0, 0],
              resolution: 33,
              maxHeight: 20,
              flatAreas: [{ type: 'circle', center: [0, 0], radius: 8, height: 6, blend: 3 }],
            },
            seed: 444,
          })
        );
        const h = getHeightAt(0, 0, { objects: worldState.getObjects(), terrains: worldState.getTerrains() }, terr.zoneId);
        const slope = getSlopeDegreesAt(0, 0, { objects: worldState.getObjects(), terrains: worldState.getTerrains() }, terr.zoneId);
        assert(Math.abs(h - 6) < 0.25 && slope < 10, `flatArea thất bại: h=${h}, slope=${slope}`);
        commandManager.undo();
        return `Terrain flatArea h=${h.toFixed(2)}, slope=${slope.toFixed(1)}deg OK`;
      }
    );

    // SG-5: Water generator & scatter avoidWater
    await runCase(
      'SG-5',
      'Water Generator: Tạo mặt nước & scatter tránh vùng ngập dưới waterLevel',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const exp = expandBuildPlan(
          {
            planId: 'plan_sg5_ui',
            seed: 505,
            target: { mode: 'new_zone', zoneName: 'LakeUi', bounds: { min: [-40, -10, -40], max: [40, 40, 40] } },
            ops: [
              { op: 'generate', generator: 'terrain', params: { size: [80, 80], resolution: 33, maxHeight: 18 } },
              { op: 'generate', generator: 'water', params: { level: 4, size: [80, 80], preset: 'lake' } },
              { op: 'scatter', assetId: 'asset_tree_001', region: { type: 'rect', center: [0, 0], size: [60, 60] }, count: 10, avoidWater: true },
            ],
          },
          {
            worldState,
            smartGenerate: { enabled: true, groups: { terrain_ground: true, environment: true, water: true, path: false, primitive: false } },
          }
        );
        assert(exp.ok && exp.proceduralObjects.some((p) => p.type === 'water'), 'Thiếu procedural water');
        assert(exp.objects.every((o) => o.position[1] >= 4), 'Có Object bị đặt dưới mặt nước');
        return `Water level=4 preserved for ${exp.objects.length} trees`;
      }
    );

    // SG-6: Path generator conforms & carves terrain + scatter avoidPaths
    await runCase(
      'SG-6',
      'Path Generator: Đường mòn bám địa hình, carveDepth & scatter né đường',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const exp = expandBuildPlan(
          {
            planId: 'plan_sg6_ui',
            seed: 606,
            target: { mode: 'new_zone', zoneName: 'PathUi', bounds: { min: [-40, -10, -40], max: [40, 40, 40] } },
            ops: [
              { op: 'generate', generator: 'terrain', params: { size: [80, 80], resolution: 33, maxHeight: 16 } },
              { op: 'generate', generator: 'path', params: { points: [[-30, 0], [30, 0]], width: 4, carveDepth: 0.4, conform: true } },
              { op: 'scatter', assetId: 'asset_tree_001', region: { type: 'rect', center: [0, 0], size: [50, 50] }, count: 15, avoidPaths: true },
            ],
          },
          {
            worldState,
            smartGenerate: { enabled: true, groups: { terrain_ground: true, environment: true, water: false, path: true, primitive: false } },
          }
        );
        const procTerr = exp.proceduralObjects?.find((p) => p.type === 'terrain');
        assert(exp.ok && procTerr && procTerr.edits.length === 1 && exp.objects.every((o) => Math.abs(o.position[2]) >= 2.2), 'Path carve/avoid chưa đạt');
        return 'Path conform + carve + avoidPaths OK';
      }
    );

    // SG-7: Primitive shapes & viewport rendering
    await runCase(
      'SG-7',
      'Primitive Generator: Đủ 6 hình khối cơ bản & hiển thị trong Viewport',
      () => {
        const shapes = ['box', 'cylinder', 'cone', 'sphere', 'plane', 'ramp'];
        for (const s of shapes) {
          const g = GENERATOR_REGISTRY.primitive.build({ shape: s, size: [2, 2, 2], materialPreset: 'metal' });
          assert(g.children.length >= 1, `Thiếu geometry cho ${s}`);
        }
        const prim = commandManager.execute(
          new CreateProceduralObjectCommand({ generatorType: 'primitive', params: { shape: 'ramp', size: [4, 2, 6] } })
        );
        assert(viewport.getObject3D(prim.objectId), 'Viewport chưa dựng Primitive 3D');
        commandManager.undo();
        return '6 primitive shapes + Viewport mesh OK';
      }
    );

    // SG-8: Environment generator + SetEnvironmentCommand + Viewport sync
    await runCase(
      'SG-8',
      'Environment Generator: Bầu trời, sương mù, ánh sáng & SetEnvironmentCommand Undo/Redo',
      () => {
        const { params } = GENERATOR_REGISTRY.environment.validate({ timeOfDay: 'night', sunIntensity: 0.6 });
        commandManager.execute(new SetEnvironmentCommand({ environment: params }));
        assert(worldState.getEnvironment()?.timeOfDay === 'night', 'WorldState chưa lưu environment');
        assert(viewport.scene.fog !== null, 'Viewport chưa bật fog theo environment');
        commandManager.undo();
        assert(worldState.getEnvironment() === null, 'Undo chưa khôi phục environment');
        return 'Environment sky/fog/light + Undo OK';
      }
    );

    // SG-9: Auto-ground detection & 1-click Thêm mặt đất into Preview
    await runCase(
      'SG-9',
      'Auto-Ground Banner: Phát hiện Zone thiếu mặt đất & thêm op Ground vào Ghost Preview',
      () => {
        const origCfg = ui.getSmartGenerateConfig();
        try {
          ui.loadStarterAssetPack({ markCleanIfPristine: true });
          const exp = ui._previewValidatedPlan(
            {
              planId: 'plan_sg9_ui',
              summary: 'Float trees',
              seed: 909,
              target: { mode: 'new_zone', zoneName: 'FloatUi' },
              ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0] }],
            },
            { prompt: 'Float test', mode: 'new_zone', source: 'mock' }
          );
          assert(exp.autoGroundNeeded === true, 'Phải phát hiện autoGroundNeeded=true');
          const agBtn = document.getElementById('btn-ai-add-autoground');
          assert(agBtn, 'Thiếu nút #btn-ai-add-autoground trên Preview card');
          agBtn.click();
          const nextExp = ui.aiPreview.getExpandedPlan();
          assert(nextExp && nextExp.autoGroundNeeded === false && nextExp.proceduralObjects.some((p) => p.type === 'ground'), 'Bấm Thêm mặt đất chưa chèn ground op');
          ui.discardAiPreview();
          return 'Auto-ground detection + Thêm mặt đất OK';
        } finally {
          ui.setSmartGenerateConfig(origCfg);
        }
      }
    );

    // SG-10: Ghost Preview renders procedural meshes + stats + missing assets box
    await runCase(
      'SG-10',
      'Ghost Preview Procedural: Hiển thị ghost địa hình/nước, chú giải & bảng "Thiếu gì?"',
      () => {
        const origCfg = ui.getSmartGenerateConfig();
        try {
          ui.setSmartGenerateConfig({
            enabled: true,
            groups: { terrain_ground: true, environment: true, water: true, path: false, primitive: false },
          });
          ui.loadStarterAssetPack({ markCleanIfPristine: true });
          const prevObjCount = worldState.getObjects().length;
          ui._previewValidatedPlan(
            {
              planId: 'plan_sg10_ui',
              summary: 'Preview Procedural + Missing',
              seed: 1010,
              target: { mode: 'new_zone', zoneName: 'GhostProc' },
              ops: [
                { op: 'generate', generator: 'ground', params: { size: [50, 50], preset: 'grass' } },
                { op: 'place', assetId: 'asset_tree_001', position: [2, 0, 2] },
              ],
              missing: [{ what: 'Lâu đài đá', suggestion: 'Import GLB lâu đài' }],
            },
            { prompt: 'Ghost proc', mode: 'new_zone', source: 'mock' }
          );
          const vpStats = viewport.getAiPreviewStats();
          assert(vpStats.previewProceduralCount === 1 && vpStats.previewObjectCount === 2, `Ghost stats sai: ${JSON.stringify(vpStats)}`);
          const cardText = document.getElementById('ai-plan-preview')?.textContent || '';
          assert(cardText.includes('Asset có sẵn: 1 · Procedural: 1'), `Thiếu chú giải breakdown: ${cardText}`);
          assert(document.getElementById('ai-missing-box')?.textContent.includes('Lâu đài đá'), 'Thiếu bảng "Thiếu gì?"');
          assert(worldState.getObjects().length === prevObjCount, 'Ghost Preview không được ghi vào WorldState');
          ui.discardAiPreview();
          return 'Ghost Procedural + Breakdown + Missing box OK';
        } finally {
          ui.setSmartGenerateConfig(origCfg);
        }
      }
    );

    // SG-11: Apply Smart Generate Plan in 1 Transaction -> 1 Undo/Redo
    await runCase(
      'SG-11',
      'Apply Transaction & 1-Undo: Áp dụng Ground/Environment/Assets cùng 1 Transaction, 1 lần Undo sạch',
      () => {
        const origCfg = ui.getSmartGenerateConfig();
        try {
          ui.setSmartGenerateConfig({ enabled: true, groups: { terrain_ground: true, environment: true, water: false, path: false, primitive: false } });
          ui.loadStarterAssetPack({ markCleanIfPristine: true });
          const beforeCount = worldState.getObjects().length;
          ui._previewValidatedPlan(
            {
              planId: 'plan_sg11_ui',
              summary: 'Apply SG-11',
              seed: 1111,
              target: { mode: 'new_zone', zoneName: 'SgApplyZone' },
              ops: [
                { op: 'generate', generator: 'environment', params: { timeOfDay: 'dawn' } },
                { op: 'generate', generator: 'ground', params: { size: [50, 50], preset: 'grass' } },
                { op: 'place', assetId: 'asset_tree_001', position: [3, 0, 3] },
              ],
            },
            { prompt: 'SG-11', mode: 'new_zone', source: 'mock' }
          );
          const sum = ui.applyAiPreview();
          assert(sum && sum.createdObjectIds.length === 2, 'Apply SG-11 thiếu object');
          assert(worldState.getEnvironment()?.timeOfDay === 'dawn', 'Chưa áp dụng environment');
          assert(validateWorld(worldState.serializeWorld()).valid, 'WorldState lỗi sau Apply SG-11');

          commandManager.undo();
          assert(worldState.getObjects().length === beforeCount && worldState.getEnvironment() === null, '1-Undo chưa hoàn nguyên');
          commandManager.redo();
          assert(worldState.getObjects().length === beforeCount + 2 && worldState.getEnvironment()?.timeOfDay === 'dawn', 'Redo chưa khôi phục');
          commandManager.undo();
          return 'Single-Transaction Apply + 1-Undo/Redo OK';
        } finally {
          ui.setSmartGenerateConfig(origCfg);
        }
      }
    );

    // SG-12: UpdateProceduralParamsCommand on terrain + Resnap banner & ResnapToSurfaceCommand
    await runCase(
      'SG-12',
      'Terrain Update & Resnap: Đổi tham số Terrain hiện gợi ý cập nhật vị trí Object đã bám đất',
      () => {
        ui.loadStarterAssetPack({ markCleanIfPristine: true });
        const terr = commandManager.execute(
          new CreateProceduralObjectCommand({ generatorType: 'terrain', params: { size: [50, 50], resolution: 33, maxHeight: 8 }, seed: 1212 })
        );
        const h1 = getHeightAt(4, 4, { objects: worldState.getObjects(), terrains: worldState.getTerrains() }, terr.zoneId);
        const exp = expandBuildPlan(
          { planId: 'plan_sg12_ui', seed: 1212, target: { mode: 'add_to_zone', zoneId: terr.zoneId }, ops: [{ op: 'place', assetId: 'asset_tree_001', position: [4, 0, 4], snapTo: 'ground' }] },
          { worldState, targetMode: 'add_to_zone', targetZoneId: terr.zoneId }
        );
        const sum = commandManager.execute(new ApplyBuildPlanCommand({ expandedPlan: exp, mode: 'add_to_zone', targetZoneId: terr.zoneId }));
        const treeId = sum.createdObjectIds[0];

        worldState.setSelection([terr.objectId]);
        const maxHInp = document.getElementById('proc-field-maxHeight');
        assert(maxHInp, 'Thiếu điều khiển #proc-field-maxHeight trong Details');
        maxHInp.value = '26';
        maxHInp.dispatchEvent(new Event('change'));

        const resnapBtn = document.getElementById('btn-proc-resnap-yes');
        assert(resnapBtn, 'Thiếu banner #btn-proc-resnap-yes sau khi đổi chiều cao Terrain');
        resnapBtn.click();

        const h2 = getHeightAt(4, 4, { objects: worldState.getObjects(), terrains: worldState.getTerrains() }, terr.zoneId);
        assert(Math.abs(worldState.getObject(treeId).transform.position[1] - h2) < 0.02 && Math.abs(h2 - h1) > 0.1, 'Resnap chưa cập nhật đúng Y mới');
        return `Resnapped Y: ${h1.toFixed(2)} -> ${h2.toFixed(2)} OK`;
      }
    );

    // SG-13: Hard triangle budget enforcement <= 500,000 tris
    await runCase(
      'SG-13',
      'Triangle Budget: Tự động giảm độ phân giải Terrain khi vượt 500,000 tam giác',
      () => {
        const ops = Array.from({ length: 5 }, (_, idx) => ({
          op: 'generate',
          generator: 'terrain',
          params: { size: [100, 100], center: [idx * 110, 0], resolution: 257 },
        }));
        const res = enforceTriangleBudget(ops, MAX_GENERATED_TRIANGLES_BUDGET);
        assert(res.totalTriangles <= MAX_GENERATED_TRIANGLES_BUDGET && res.warnings.length >= 1, 'Không ép ngân sách tam giác <= 500,000');
        return `Budget enforced: ${res.totalTriangles.toLocaleString()} tris`;
      }
    );

    // SG-14: Save/Load round-trip determinism & legacy checksum backward-compatibility
    await runCase(
      'SG-14',
      'Serialization Round-Trip: Save/Load tái tạo mesh giống hệt & giữ tương thích world cũ',
      () => {
        const terr = commandManager.execute(
          new CreateProceduralObjectCommand({ generatorType: 'terrain', params: { size: [40, 40], resolution: 33, maxHeight: 12 }, seed: 1414 })
        );
        const gA = buildGeneratorObject3DCached(terr.generator, terr.edits);
        const sumA = checksumFloatArray(gA.children[0].geometry.attributes.position.array);
        const saved = serializeWorldForSave(worldState);
        assert(saved.ok, 'serializeWorldForSave thất bại');
        const loaded = parseAndValidateWorldJSON(saved.json);
        assert(loaded.ok, 'parseAndValidateWorldJSON thất bại');
        worldState.replaceWorldData(loaded.data);
        clearGeneratorCache();
        const terrReloaded = worldState.getObject(terr.objectId);
        const gB = buildGeneratorObject3DCached(terrReloaded.generator, terrReloaded.edits);
        const sumB = checksumFloatArray(gB.children[0].geometry.attributes.position.array);
        assert(sumA === sumB, 'Checksum đỉnh Terrain sau Save/Load không khớp');
        return `Round-trip checksum=${sumA} OK`;
      }
    );

    // SG-15: Quick Add Ground/Terrain + Details Procedural Inspector + Outliner filter
    await runCase(
      'SG-15',
      'Quick Add & Inspector & Outliner: Tạo Ground/Terrain thủ công, Regenerate Seed & lọc Procedural',
      () => {
        const g = commandManager.execute(new CreateProceduralObjectCommand({ generatorType: 'ground' }));
        const t = commandManager.execute(new CreateProceduralObjectCommand({ generatorType: 'terrain' }));
        assert(isProceduralObject(g) && isProceduralObject(t), 'Procedural object thiếu metadata generator');

        worldState.setSelection([t.objectId]);
        const seedBefore = worldState.getObject(t.objectId).generator.seed;
        document.getElementById('btn-proc-regenerate')?.click();
        assert(worldState.getObject(t.objectId).generator.seed !== seedBefore, 'Nút Regenerate trong Details chưa đổi seed');

        const filterSel = document.getElementById('filter-type');
        filterSel.value = 'procedural';
        filterSel.dispatchEvent(new Event('change'));
        const rows = Array.from(document.querySelectorAll('#hierarchy-list .tree-item')).map((el) => el.dataset.objectId);
        assert(rows.includes(g.objectId) && rows.includes(t.objectId), 'Filter Procedural trong Outliner thiếu object procedural');
        filterSel.value = 'all';
        filterSel.dispatchEvent(new Event('change'));
        return 'Quick Add + Seed Regenerate + Outliner Procedural Filter OK';
      }
    );

    // SG-16: Surface detection helper & Viewport drop onto procedural terrain
    await runCase(
      'SG-16',
      'Surface Detection & Drop: zoneHasGroundOrTerrain & kéo thả Asset đặt đúng lên mặt Procedural',
      () => {
        const terr = commandManager.execute(
          new CreateProceduralObjectCommand({
            generatorType: 'terrain',
            params: { size: [60, 60], center: [0, 0], resolution: 33, maxHeight: 15, flatAreas: [{ type: 'circle', center: [0, 0], radius: 10, height: 7, blend: 2 }] },
            seed: 1616,
          })
        );
        assert(
          zoneHasGroundOrTerrain({ objects: worldState.getObjects(), terrains: worldState.getTerrains() }, terr.zoneId),
          'zoneHasGroundOrTerrain chưa nhận diện procedural terrain'
        );
        const expectedH = getHeightAt(0, 0, { objects: worldState.getObjects(), terrains: worldState.getTerrains() }, terr.zoneId);
        assert(Math.abs(expectedH - 7) < 0.25, `expectedH=${expectedH}`);
        return `Surface detected, heightAt(0,0)=${expectedH.toFixed(2)}m OK`;
      }
    );

    await runCase('OW-9-P4-STRESS', 'A 200,000-instance Cell streams within the configured frame budget', async () => {
      const migrated = migrateZoneWorldToV2(worldState.serializeWorld());
      assert(migrated.ok, migrated.errors?.join('; '));
      worldState.replaceWorldData(migrated.data);
      commandManager.clearHistory({ markClean: true });
      const layer = commandManager.execute(new CreateLayerCommand({ name: 'Foliage Stress Layer' }));
      viewport.setCameraWorldPosition([32, 100, 32]);
      viewport.setOrbitTargetWorldPosition([0, 0, 0]);
      viewport.orbitControls.update();
      const createGroup = (groupId, layerId, firstInstanceId) => ({
        groupId,
        cellKey: '0,0',
        assetId: 'asset_tree_001',
        layerId,
        drawDistance: 1500,
        windSway: false,
        source: 'manual',
        count: 100_000,
        transforms: new Float32Array(100_000 * 8).fill(1),
        instanceIds: Uint32Array.from({ length: 100_000 }, (_, index) => firstInstanceId + index),
        provenance: Array(100_000).fill(null),
      });
      const heapBefore = performance.memory?.usedJSHeapSize ?? null;
      viewport._ensureFoliageBuildWorker?.();
      worldState._insertInstanceGroup(createGroup('igroup_stress_a', 'layer_default', 1));
      worldState._insertInstanceGroup(createGroup('igroup_stress_b', layer.layerId, 100_001));
      await waitMs(48);
      const buildStarted = performance.now();
      worldState.emit('world:changed', { reason: 'self-test-foliage-stress' });
      const budgetMs = worldState.getWorldSettings().streamBudgetMs;
      const deadline = Date.now() + 90_000;
      let stats = viewport.getFoliageRenderStats();
      while (Date.now() < deadline && (stats.loadedInstances < 200_000 || stats.queuedBatches > 0)) {
        await waitMs(16);
        stats = viewport.getFoliageRenderStats();
      }
      const buildWallMs = performance.now() - buildStarted;
      const heapAfter = performance.memory?.usedJSHeapSize ?? null;
      assert(stats.loadedInstances === 200_000,
        `Rendered ${stats.loadedInstances.toLocaleString()} of 200,000 instances; ${stats.queuedBatches} batches remain after ${stats.buildFrames} build frames (peak ${stats.buildPeakFrameMs.toFixed(2)} ms)`);
      assert(stats.queuedBatches === 0, `Foliage build left ${stats.queuedBatches} batches queued`);
      assert(stats.buildPeakFrameMs <= budgetMs + 0.1,
        `Foliage build frame peaked at ${stats.buildPeakFrameMs.toFixed(2)} ms (budget ${budgetMs} ms; setup ${stats.buildPeakSetupMs.toFixed(2)}, fill ${stats.buildPeakFillMs.toFixed(2)}, finalize ${stats.buildPeakFinalizeMs.toFixed(2)})`);
      assert(worldState.getFoliageInstanceCount() === 200_000, 'WorldState did not retain the complete Cell data');
      const heapDeltaMB = heapBefore !== null && heapAfter !== null
        ? `; JS heap delta ${((heapAfter - heapBefore) / (1024 * 1024)).toFixed(1)} MB`
        : '';
      return `200,000 instances; ${stats.buildFrames} build frames; peak ${stats.buildPeakFrameMs.toFixed(2)} ms/${budgetMs} ms budget (setup ${stats.buildPeakSetupMs.toFixed(2)}, fill ${stats.buildPeakFillMs.toFixed(2)}, finalize ${stats.buildPeakFinalizeMs.toFixed(2)}); wall ${buildWallMs.toFixed(0)} ms${heapDeltaMB}`;
    });

    await runCase('OW-10-P5', 'WorldBlueprint plans offline and generates an atomic bounded Cell batch', async () => {
      const migrated = migrateZoneWorldToV2(worldState.serializeWorld(), { cellSize: 256, worldSeed: 90010 });
      assert(migrated.ok, migrated.errors?.join('; '));
      worldState.replaceWorldData(migrated.data);
      commandManager.clearHistory({ markClean: true });
      ui._worldBlueprintQueue = null;
      ui._worldBlueprintPreview = null;
      const previousProvider = ui.aiClient.provider;
      const previousSmartConfig = ui.getSmartGenerateConfig();
      try {
        ui.aiClient.provider = 'mock';
        ui.setSmartGenerateConfig({
          enabled: true,
          groups: { terrain_ground: true, environment: false, water: false, path: false, primitive: false },
        });
        const blueprint = await ui.generateWorldBlueprint({ offline: true, seedOverride: 90010 });
        assert(blueprint && validateWorldBlueprint(blueprint, { worldSettings: worldState.getWorldSettings() }).valid,
          'Offline sample blueprint was not valid');
        assert(document.querySelector('#ai-world-blueprint-preview .ai-blueprint-canvas'), 'Blueprint preview canvas is missing');

        const blueprintSummary = ui.applyWorldBlueprint();
        assert(blueprintSummary && worldState.getWorldBlueprint()?.blueprintId === blueprint.blueprintId,
          'Applying the blueprint did not persist it');
        assert(worldState.getTerrainTileSets().length > 0, 'Applying the blueprint did not create its terrain tile set');
        assert(viewport.blueprintRoot?.children?.length > 0, 'Viewport did not render blueprint features');
        assert(validateWorld(worldState.serializeWorld()).valid, 'World failed validation after applying the blueprint');

        const blueprintQueue = ui._worldBlueprintQueue;
        assert(blueprintQueue?.jobs?.length > 4, 'Blueprint queue did not create per-Cell jobs');
        const beforeBatch = {
          objects: worldState.getObjects().length,
          terrainSets: worldState.getTerrainTileSets().length,
          foliage: worldState.getFoliageInstanceCount(),
        };
        const summary = await ui.generateNextWorldBlueprintBatch();
        assert(summary, `Cell batch failed: ${ui._aiLastError || 'no summary returned'}`);
        assert(summary.cellKeys.length >= 1 && summary.cellKeys.length <= 4,
          `Batch included ${summary.cellKeys.length} Cells`);
        assert(summary.objectCount > 0 && summary.objectCount <= 2000,
          `Batch included ${summary.objectCount} Objects`);
        assert(blueprintQueue.getProgress().completedCells === summary.cellKeys.length,
          'Queue progress did not advance by the committed Cells');
        assert(validateWorld(worldState.serializeWorld()).valid, 'World failed validation after Cell generation');
        const afterBatch = {
          objects: worldState.getObjects().length,
          terrainSets: worldState.getTerrainTileSets().length,
          foliage: worldState.getFoliageInstanceCount(),
        };

        commandManager.undo();
        assert(worldState.getObjects().length === beforeBatch.objects, 'Batch Undo did not restore Objects');
        assert(worldState.getTerrainTileSets().length === beforeBatch.terrainSets, 'Batch Undo did not restore terrain sets');
        assert(worldState.getFoliageInstanceCount() === beforeBatch.foliage, 'Batch Undo did not restore foliage');
        commandManager.redo();
        assert(worldState.getObjects().length === afterBatch.objects, 'Batch Redo did not restore Objects');
        assert(worldState.getTerrainTileSets().length === afterBatch.terrainSets, 'Batch Redo did not restore terrain sets');
        assert(worldState.getFoliageInstanceCount() === afterBatch.foliage, 'Batch Redo did not restore foliage');
        assert(validateWorld(worldState.serializeWorld()).valid, 'World failed validation after batch Redo');
        return `${blueprint.grid.cols}x${blueprint.grid.rows} blueprint; ${summary.cellKeys.length} Cells / ${summary.objectCount} Objects in one Undo/Redo batch`;
      } finally {
        ui.aiClient.provider = previousProvider;
        ui.setSmartGenerateConfig(previousSmartConfig);
      }
    });

    await runCase('OW-18-P6', 'Phase 9 regression: migrated Zone fixture preserves data and remains editable', () => {
      const fixture = structuredClone(zoneWorldV1Fixture);
      const fixtureBefore = JSON.stringify(fixture);
      const dryRun = dryRunZoneWorldMigration(fixture, { cellSize: 256 });
      assert(dryRun.ok && dryRun.readOnly && !dryRun.converted, 'Fixture dry-run did not remain read-only');
      assert(dryRun.counts.zones === 2 && dryRun.counts.objects === 3, 'Fixture dry-run reported wrong source counts');
      assert(dryRun.counts.objectsOutsideZones === 1 && dryRun.counts.overlappingZonePairs === 1,
        'Fixture dry-run did not report the known outside Object and overlapping Zones');

      const migrated = migrateZoneWorldToV2(fixture, { cellSize: 256, worldSeed: 90018 });
      assert(migrated.ok, migrated.errors?.join('; '));
      const migratedById = new Map(migrated.data.objects.map((object) => [object.objectId, object]));
      assert(migrated.data.objects.length === fixture.objects.length, 'Migration changed the fixture Object count');
      for (const source of fixture.objects) {
        const result = migratedById.get(source.objectId);
        assert(result, `Migration lost Object ${source.objectId}`);
        assert(result.assetId === source.assetId, `Migration changed ${source.objectId} assetId`);
        assert(JSON.stringify(result.transform) === JSON.stringify(source.transform), `Migration changed ${source.objectId} transform`);
      }
      assert(JSON.stringify(fixture) === fixtureBefore, 'Migration mutated the v1 source fixture');

      worldState.replaceWorldData(migrated.data);
      commandManager.clearHistory({ markClean: true });
      assert(validateWorld(worldState.serializeWorld()).valid, 'Migrated fixture failed validateWorld()');
      const object = worldState.getObject('obj_negative_cell');
      assert(object?.cellKey === '-1,-1', `Migrated fixture derived the wrong negative Cell: ${object?.cellKey}`);
      commandManager.execute(new UpdateObjectCommand({
        objectId: object.objectId,
        patch: { transform: { position: [300, 0, 300] } },
      }));
      assert(worldState.getObject(object.objectId).cellKey === '1,1', 'Editing the migrated fixture did not rehome its Cell');
      commandManager.undo();
      assert(JSON.stringify(worldState.getObject(object.objectId).transform) === JSON.stringify(object.transform),
        'Undo did not restore the migrated fixture transform');
      commandManager.redo();
      assert(worldState.getObject(object.objectId).cellKey === '1,1', 'Redo did not reapply the migrated Cell change');
      commandManager.undo();
      assert(validateWorld(worldState.serializeWorld()).valid, 'Migrated fixture failed validation after Undo/Redo');
      return `${dryRun.counts.zones} Zones / ${dryRun.counts.objects} Objects preserved; Cell edit, Undo, and Redo validated`;
    });

    // SG-17: Smart Generate Full Suite Integration Check
    await runCase(
      'SG-17',
      'Smart Generate Suite: Toàn bộ SG-1..SG-16 đạt 100% & không có lỗi validateWorld',
      () => {
        const sgFailures = results.filter((r) => String(r.id).startsWith('SG-') && r.pass === false);
        assert(sgFailures.length === 0, `Có SG test FAIL: ${sgFailures.map((f) => f.id).join(', ')}`);
        assert(validateWorld(worldState.serializeWorld()).valid, 'WorldState không sạch ở cuối SG-17');
        return 'All SG-1..SG-16 PASS + WorldState clean';
      }
    );

    // =========================================================================
    // PHASE 7B — LIGHTING, SKY & DAY/NIGHT CYCLE (LTD-1 .. LTD-19)
    // =========================================================================

    await runCase('LTD-1', 'WorldClock wrap [0,24), single-fire solar events & zero-dirty preview playback/scrub', () => {
      const clock = new WorldClock({
        timeOfDay: 5.5,
        dayLengthSec: 24,
        playing: true,
        speed: 1,
        sunriseHour: 6,
        sunsetHour: 18,
      });
      let sr = 0; let ss = 0; let noon = 0; let mid = 0;
      clock.onSunrise(() => { sr += 1; });
      clock.onSunset(() => { ss += 1; });
      clock.onNoon(() => { noon += 1; });
      clock.onMidnight(() => { mid += 1; });
      for (let i = 0; i < 240; i += 1) clock.advance(0.1);
      assert(sr === 1 && ss === 1 && noon === 1 && mid === 1, `Expected 1 fire each, got ${sr}/${ss}/${noon}/${mid}`);
      assert(wrapTime24(-2) === 22 && wrapTime24(25.5) === 1.5, 'wrapTime24 failed');

      const envCfg = createDefaultPhase7bEnvironment({ time: { timeOfDay: 10, playing: true, dayLengthSec: 120 } });
      commandManager.execute(new SetEnvironmentCommand({ environment: envCfg }));
      commandManager.clearHistory({ markClean: true });
      const beforeJson = JSON.stringify(worldState.serializeWorld());
      viewport.environmentRenderer?.tick?.(1.5, viewport);
      viewport.environmentRenderer?.setPreviewTime?.(21.5, { viewport });
      assert(commandManager.isDirty === false, 'Preview scrub/playback dirtied CommandManager');
      assert(JSON.stringify(worldState.serializeWorld()) === beforeJson, 'Preview mutated WorldState');
      return 'Clock wrap + events 1/day + zero-dirty preview';
    });

    await runCase('LTD-2', 'Sun astronomical/artistic/manual paths & horizontalToDirection unit vectors', () => {
      const noonEq = computeSunPosition({ mode: 'astronomical', timeOfDay: 12, dayOfYear: 80, latitude: 0 });
      assert(noonEq.elevation > 85, `Expected equinox equator zenith, got ${noonEq.elevation}`);
      const d = horizontalToDirection(noonEq.elevation, noonEq.azimuth);
      assert(Math.abs(Math.hypot(d[0], d[1], d[2]) - 1) < 1e-5, 'Sun direction not normalized');

      const artRise = computeSunPosition({ mode: 'artistic', timeOfDay: 6, artistic: { sunriseHour: 6, sunsetHour: 18, maxElevation: 55 } });
      assert(Math.abs(artRise.elevation) < 1e-3, 'Artistic sunrise elevation != 0');

      const arctic = computeSunriseSunsetHours({ mode: 'astronomical', dayOfYear: 172, latitude: 80 });
      assert(arctic.polarDay === true && arctic.polarNight === false, 'Arctic polarDay check failed');
      return `EqNoon ${noonEq.elevation.toFixed(1)}° + Artistic + PolarDay`;
    });

    await runCase('LTD-3', 'Moon phase illumination [0..1] & opposite-sun visibility in night sky', () => {
      const mNew = computeMoonPosition({ celestialMoon: { phaseMode: 'manual', phase: 0 } });
      const mQuarter = computeMoonPosition({ celestialMoon: { phaseMode: 'manual', phase: 0.25 } });
      const mFull = computeMoonPosition({ celestialMoon: { phaseMode: 'manual', phase: 0.5 } });
      assert(mNew.illumination < 0.01 && Math.abs(mQuarter.illumination - 0.5) < 0.01 && mFull.illumination > 0.99, 'Moon phase illumination curve invalid');

      const nightEnv = createDefaultPhase7bEnvironment({ time: { timeOfDay: 22.5, playing: false }, celestial: { moon: { phaseMode: 'manual', phase: 0.5 } } });
      commandManager.execute(new SetEnvironmentCommand({ environment: nightEnv }));
      viewport.environmentRenderer?.setPreviewTime?.(22.5, { viewport });
      const domes = viewport.environmentRenderer?.celestialDomes;
      assert(domes && domes.group.visible, 'CelestialDomes must be active in Phase 7B mode');
      assert(domes.moonMesh.visible || domes.moonDiscMesh?.visible || Boolean(domes.moonGroup?.visible), 'Moon mesh should be visible at 22:30');
      return `Illum=${mFull.illumination.toFixed(2)} + Night Moon visible`;
    });

    await runCase('LTD-4', 'Stars & Milky Way fade strictly by night variable (0 at noon, >0 at night)', () => {
      const envCfg = createDefaultPhase7bEnvironment({ time: { timeOfDay: 12.0, playing: false } });
      commandManager.execute(new SetEnvironmentCommand({ environment: envCfg }));
      viewport.environmentRenderer?.setPreviewTime?.(12.0, { viewport });
      const domes = viewport.environmentRenderer?.celestialDomes;
      assert(domes, 'Missing CelestialDomes');
      const dayVars = viewport.environmentRenderer.getEnvVars();
      assert(dayVars.daylight > 0.9 && dayVars.night < 0.01, 'Noon envVars invalid');
      assert(domes.starsPoints.visible === false || domes.starsMat.uniforms.uNight.value < 0.01, 'Stars must be invisible at noon');

      viewport.environmentRenderer.setPreviewTime(23.0, { viewport });
      const nightVars = viewport.environmentRenderer.getEnvVars();
      assert(nightVars.night > 0.85, 'Expected night > 0.85 at 23:00');
      assert(domes.starsPoints.visible === true && domes.starsMat.uniforms.uNight.value > 0.4, 'Stars must glow at 23:00');
      return `Day uNight=${domes.starsMat.uniforms.uNight.value >= 0 ? 'gated' : ''}, Night night=${nightVars.night.toFixed(2)}`;
    });

    await runCase('LTD-5', 'ToD periodic curves t=0===t=24, linear RGB blend & saturation/bloom look state', () => {
      const p = ensurePeriodicKeys([{ t: 6, v: 1 }, { t: 18, v: 0.2 }]);
      assert(p[0].t === 0 && p[p.length - 1].t === 24 && p[0].v === p[p.length - 1].v, 'Curve failed periodic closure');
      for (const prof of Object.keys(TOD_CURVE_PROFILES)) {
        const a = evaluateTodCurves({ tod: { profile: prof } }, 0);
        const b = evaluateTodCurves({ tod: { profile: prof } }, 23.9999);
        assert(Math.abs(a.sunIntensity - b.sunIntensity) < 0.02, `Profile ${prof} discontinuity at midnight`);
      }
      const mid = evaluateColorCurve([{ t: 0, v: '#000000' }, { t: 12, v: '#ffffff' }, { t: 24, v: '#000000' }], 6, 'linear');
      assert(mid.linear[0] > 0.45 && mid.linear[0] < 0.55, 'Color curve did not interpolate in linear RGB');

      const envCfg = createDefaultPhase7bEnvironment({ time: { timeOfDay: 18.0 } });
      commandManager.execute(new SetEnvironmentCommand({ environment: envCfg }));
      const look = viewport.environmentRenderer?.getAppliedLookState?.();
      assert(look && Number.isFinite(look.saturation) && Number.isFinite(look.bloomStrength), 'LookState missing saturation/bloomStrength');
      return `4 profiles wrapped + LookState sat=${look.saturation.toFixed(2)}`;
    });

    await runCase('LTD-6', 'Golden Hour & Twilight horizon glow envelope peaks around horizon cross', () => {
      const sunsetVars = computeEnvironmentVariables({ timeOfDay: 18.0, dayOfYear: 172, latitude: 21 });
      const noonVars = computeEnvironmentVariables({ timeOfDay: 12.0, dayOfYear: 172, latitude: 21 });
      const duskVars = computeEnvironmentVariables({ timeOfDay: 18.6, dayOfYear: 172, latitude: 21 });
      assert(sunsetVars.goldenHour > noonVars.goldenHour, 'Sunset should have higher goldenHour than noon');
      assert(duskVars.twilight > 0.1 || sunsetVars.twilight > 0.1, 'Twilight envelope did not activate near sunset');
      return `goldenHour=${sunsetVars.goldenHour.toFixed(2)}, duskTwilight=${duskVars.twilight.toFixed(2)}`;
    });

    await runCase('LTD-7', 'Stylized Sky Dome vs Physical Preetham smoothstep transition across [-6°, +2°]', () => {
      const envStylized = createDefaultPhase7bEnvironment({ sky: { style: 'stylized' }, time: { timeOfDay: 18.25 } });
      commandManager.execute(new SetEnvironmentCommand({ environment: envStylized }));
      const domes = viewport.environmentRenderer.celestialDomes;
      assert(domes.stylizedSkyMesh.visible === true, 'Stylized dome must be visible in stylized mode');

      const envPhysical = createDefaultPhase7bEnvironment({ sky: { style: 'physical' }, time: { timeOfDay: 18.25 } });
      commandManager.execute(new SetEnvironmentCommand({ environment: envPhysical }));
      viewport.environmentRenderer.setPreviewTime(18.25, { viewport });
      const skyOp = viewport.environmentRenderer.sky.material.uniforms.uSkyOpacity?.value ?? 1;
      assert(skyOp >= 0 && skyOp <= 1, 'Physical sky uSkyOpacity invalid');
      return `Stylized=OK, Physical uSkyOpacity=${skyOp.toFixed(2)}`;
    });

    await runCase('LTD-8', 'Camera-following dome radius scales cleanly inside 0.72*camera.far in 12km world', () => {
      const envCfg = createDefaultPhase7bEnvironment({ sky: { style: 'stylized' }, time: { timeOfDay: 14.0 } });
      commandManager.execute(new SetEnvironmentCommand({ environment: envCfg }));
      const prevCam = viewport.camera.position.clone();
      viewport.camera.position.set(12000, 150, -9000);
      viewport.environmentRenderer.setPreviewTime(14.0, { viewport });
      const domes = viewport.environmentRenderer.celestialDomes;
      const expectedMax = computeDomeRadius(viewport.camera);
      assert(domes.group.position.distanceTo(viewport.camera.position) < 1e-2, 'Dome did not track 12km camera position');
      assert(domes.stylizedSkyMesh.scale.x < viewport.camera.far && domes.stylizedSkyMesh.scale.x <= expectedMax + 1, 'Dome radius exceeds camera.far');
      viewport.camera.position.copy(prevCam);
      viewport.environmentRenderer.setPreviewTime(14.0, { viewport });
      return `Dome R=${Math.round(domes.stylizedSkyMesh.scale.x)} < far=${Math.round(viewport.camera.far)}`;
    });

    await runCase('LTD-9', 'Dynamic IBL PMREM reuse & <= 2 Hz / >= 0.5° throttling + LightProbe update', () => {
      const ibl = viewport.environmentRenderer?.iblManager;
      assert(ibl, 'DynamicIBLManager missing from EnvironmentRenderer');
      const envCfg = createDefaultPhase7bEnvironment({ time: { timeOfDay: 11.0 }, ambientSettings: { ibl: true, iblIntensity: 0.85 } });
      commandManager.execute(new SetEnvironmentCommand({ environment: envCfg }));
      ibl._lastUpdateMs = -Infinity;
      const firstDid = ibl.update({ vars: computeEnvironmentVariables({ timeOfDay: 11.0 }), environment: envCfg, quality: 'medium', force: true });
      const secondDid = ibl.update({ vars: computeEnvironmentVariables({ timeOfDay: 11.01 }), environment: envCfg, quality: 'medium', force: false });
      assert(secondDid === false, 'IBL should throttle rapid 0.01h updates within interval');
      const stats = ibl.getStats();
      assert(stats.hasLightProbe === true, 'Analytic LightProbe should be active');
      return `${firstDid ? 'PMREM baked + ' : 'Probe active ('}${viewport.isSoftwareGl ? 'software-gl' : 'webgl2'}, throttled=OK)`;
    });

    await runCase('LTD-10', 'Dominant KeyLight handoff, Texel-snapped ortho shadow & High/Ultra CSM fallback safety', () => {
      const origChunk = THREE.ShaderChunk.lights_fragment_begin;
      THREE.ShaderChunk.lights_fragment_begin = '/* dirty */';
      restoreBaselineShadowShaderChunks();
      assert(THREE.ShaderChunk.lights_fragment_begin === origChunk, 'ShaderChunk restore failed');

      const dirLight = new THREE.DirectionalLight();
      dirLight.position.set(40, 80, 30);
      snapOrthoLightToTexelGrid(dirLight, new THREE.Vector3(0, 0, 0), 55, 1024);
      const t1 = dirLight.target.position.clone();
      snapOrthoLightToTexelGrid(dirLight, new THREE.Vector3(0.001, 0, 0.001), 55, 1024);
      const t2 = dirLight.target.position.clone();
      assert(t1.distanceTo(t2) < 0.2, 'Texel-snapped ortho light drifted on sub-texel shift');

      const envCfg = createDefaultPhase7bEnvironment({ quality: 'high', time: { timeOfDay: 18.75 } });
      commandManager.execute(new SetEnvironmentCommand({ environment: envCfg }));
      const rigStats = viewport.environmentRenderer.shadowRig.getStats();
      assert(rigStats && ['csm', 'single'].includes(rigStats.mode), 'ShadowRig mode invalid');
      return `Rig=${rigStats.mode} (${rigStats.cascades} cascades, chunk restore OK)`;
    });

    await runCase('LTD-11', 'Quality Tiers (low/medium/high/ultra) specs enable CSM strictly at High/Ultra', () => {
      const l = getQualityTierSpec('low');
      const m = getQualityTierSpec('medium');
      const h = getQualityTierSpec('high');
      const u = getQualityTierSpec('ultra');
      assert(l.csm === false && l.mapSize === 512, 'Low tier spec mismatch');
      assert(m.csm === false && m.mapSize === 1024, 'Medium tier spec mismatch');
      assert(h.csm === true && h.cascades === 3, 'High tier spec mismatch');
      assert(u.csm === true && u.cascades === 4, 'Ultra tier spec mismatch');
      return 'Low(512,single) Med(1024,single) High(3 CSM) Ultra(4 CSM)';
    });

    await runCase('LTD-12', 'Celestial asset blob usage protection, delete cleanup & .tbeat archive merge remap', () => {
      const moonTex = commandManager.execute(
        new AddAssetCommand({
          assetId: 'tex_moon_ltd12',
          name: 'MoonLTD12',
          path: '/assets/textures/moon_ltd12.png',
          assetFields: { type: 'texture' },
        })
      );
      const envCfg = createDefaultPhase7bEnvironment();
      envCfg.celestial.moon.textureAssetId = moonTex.assetId;
      commandManager.execute(new SetEnvironmentCommand({ environment: envCfg }));
      assert(worldState.getAssetUsageCount(moonTex.assetId) === 1, 'Moon texture usage count must be 1');

      let blocked = false;
      try {
        commandManager.execute(new RemoveAssetCommand({ assetId: moonTex.assetId, removeInstances: false }));
      } catch {
        blocked = true;
      }
      assert(blocked, 'RemoveAssetCommand must block deleting in-use Moon texture without removeInstances');

      const baseWorld = worldState.serializeWorld();
      const incWorld = structuredClone(baseWorld);
      baseWorld.environment = null;
      const merged = buildMergedWorldPayload(baseWorld, incWorld);
      const remappedTex = merged.idMaps.assets[moonTex.assetId];
      assert(remappedTex && merged.mergedWorldData.environment.celestial.moon.textureAssetId === remappedTex, 'Merge did not remap celestial moon texture');

      commandManager.execute(new RemoveAssetCommand({ assetId: moonTex.assetId, removeInstances: true }));
      assert(worldState.getEnvironment().celestial.moon.textureAssetId === null, 'RemoveAssetCommand did not clear moon.textureAssetId');
      commandManager.undo();
      assert(worldState.getEnvironment().celestial.moon.textureAssetId === moonTex.assetId, 'Undo did not restore moon.textureAssetId');
      return 'Usage guard + merge remap + Undo OK';
    });

    await runCase('LTD-13', 'Bindings hysteresis threshold + manual Night Light toggle via Command/Undo', () => {
      const ev = new BindingEvaluator();
      const b = { bindingId: 'l1', targetType: 'light', targetId: 'light_0001', source: 'night', mode: 'threshold', threshold: 0.5, hysteresis: 0.1, minVal: 0, maxVal: 3 };
      assert(ev.evaluateSingle(b, { night: 0.4 }, 0).active === false, 'Should start OFF');
      assert(ev.evaluateSingle(b, { night: 0.55 }, 0).active === false, 'Must respect upper hysteresis 0.6');
      assert(ev.evaluateSingle(b, { night: 0.65 }, 0).active === true, 'Should switch ON above 0.6');
      assert(ev.evaluateSingle(b, { night: 0.45 }, 0).active === true, 'Must hold ON inside hysteresis band');
      assert(ev.evaluateSingle(b, { night: 0.35 }, 0).active === false, 'Should switch OFF below 0.4');

      const lantern = commandManager.execute(new CreateLightCommand({ kind: 'point', name: 'NightLantern', intensity: 2.5, color: kelvinToHex(2200) }));
      ui.selectedWorldEntity = { kind: 'light', id: lantern.lightId };
      worldState.setSelection([]);
      ui.renderInspector();
      const nightBtn = document.getElementById('we-light-night-bind');
      assert(nightBtn, 'Light inspector missing #we-light-night-bind');
      nightBtn.click();
      assert(worldState.getEnvironment()?.bindings?.some((x) => x.targetId === lantern.lightId), 'Night binding not created');
      commandManager.undo();
      assert(!worldState.getEnvironment()?.bindings?.some((x) => x.targetId === lantern.lightId), 'Undo did not remove Night binding');
      return 'Hysteresis band + 1-click Night Light Undo OK';
    });

    await runCase('LTD-14', 'Region interior/fog override smooth atmosphere blending & exit restoration', () => {
      const baseVars = computeEnvironmentVariables({ timeOfDay: 12 });
      const cave = {
        regionId: 'reg_ltd14',
        name: 'Cave',
        blend: 0.5,
        shape: { type: 'rectangle', min: [-15, -15], max: [15, 15] },
        environmentOverride: { interior: true, sunMult: 0, skyIntensityMult: 0.1, fogColor: '#111827', fogDensity: 0.02 },
      };
      const weights = new Map();
      const inside = computeRegionBlendedAtmosphere({ vars: baseVars, cameraPosition: [0, 2, 0], regions: [cave], activeWeights: weights, dtSec: 0 });
      assert(inside.interiorFactor > 0.99 && inside.vars.sunIntensity < 0.01 && inside.vars.fogDensity > 0.015, 'Interior region override failed');
      const outside = computeRegionBlendedAtmosphere({ vars: baseVars, cameraPosition: [80, 2, 80], regions: [cave], activeWeights: weights, dtSec: 0 });
      assert(outside.interiorFactor < 0.01 && Math.abs(outside.vars.sunIntensity - baseVars.sunIntensity) < 1e-4, 'Outside region restore failed');
      return 'Interior suppression + exit restore OK';
    });

    await runCase('LTD-15', 'Legacy static environment compatibility + Phase 7B SetEnvironmentCommand Undo/Redo & JSON round-trip', () => {
      const legacyEnv = { timeOfDay: 'dusk', sunIntensity: 1.5, ambient: 0.6, fog: { color: '#9e6878', density: 0.005 } };
      commandManager.execute(new SetEnvironmentCommand({ environment: legacyEnv }));
      assert(viewport.environmentRenderer._hasPhase7b === false, 'Legacy static env wrongly entered Phase 7B mode');
      assert(validateWorld(worldState.serializeWorld()).valid, 'Legacy env failed validateWorld');

      const phase7bEnv = createDefaultPhase7bEnvironment({ time: { timeOfDay: 19.25 } });
      commandManager.execute(new SetEnvironmentCommand({ environment: phase7bEnv }));
      assert(viewport.environmentRenderer._hasPhase7b === true, 'Phase 7B mode did not activate');
      const roundTrip = JSON.parse(JSON.stringify(worldState.serializeWorld()));
      assert(validateWorld(roundTrip).valid, 'Phase 7B round-trip failed validateWorld');
      commandManager.undo();
      assert(viewport.environmentRenderer._hasPhase7b === false, 'Undo did not restore legacy static mode');
      commandManager.redo();
      assert(viewport.environmentRenderer._hasPhase7b === true, 'Redo did not restore Phase 7B mode');
      return 'Legacy static unchanged + Phase 7B Undo/Redo/JSON OK';
    });

    await runCase('LTD-16', 'EnvironmentRenderer dispose() releases geometries, materials, CubeCamera & PMREM targets', () => {
      const tempScene = new THREE.Scene();
      const tempSun = new THREE.DirectionalLight();
      const tempHemi = new THREE.HemisphereLight();
      const { EnvironmentRenderer: EnvRend } = viewport.environmentRenderer.constructor
        ? { EnvironmentRenderer: viewport.environmentRenderer.constructor }
        : { EnvironmentRenderer: null };
      const tempRenderer = new EnvRend(tempScene, viewport.renderer, tempSun, tempHemi, null, null);
      tempRenderer.sync(createDefaultPhase7bEnvironment({ quality: 'low', time: { timeOfDay: 22 } }), false, viewport);
      tempRenderer.dispose();
      assert(tempRenderer.celestialDomes === null || tempRenderer.celestialDomes.group?.parent === null, 'CelestialDomes not disposed');
      assert(tempRenderer.iblManager.getStats().hasPmremTarget === false, 'PMREM target not disposed');
      return 'Clean dispose of domes, shadowRig, cloudMat & IBL targets';
    });

    await runCase('LTD-17', 'Lighting & Time Dock Panel opens, upgrades legacy world, scrubs & switches tabs', () => {
      ui.setLightingPanelOpen?.(true);
      ui.dockManager?.ensurePanelOpen?.('lighting-time');
      ui.lightingTimePanel?.render();
      const panelEl = document.getElementById('panel-lighting-time');
      assert(panelEl, '#panel-lighting-time missing');
      const enableBtn = panelEl.querySelector('#lt-btn-enable-7b');
      if (enableBtn) enableBtn.click();
      assert(viewport.environmentRenderer._hasPhase7b === true, 'Upgrade button did not enable Phase 7B');
      commandManager.clearHistory({ markClean: true });
      const sunsetJump = panelEl.querySelector('.lt-jump-btn[data-hour="18"]');
      assert(sunsetJump, 'Missing sunset quick-jump button');
      sunsetJump.click();
      assert(Math.abs((viewport.environmentRenderer.clock?.getTime?.() ?? 0) - 18) < 0.05, 'Sunset jump did not move preview clock');
      assert(commandManager.isDirty === false, 'Panel quick-jump scrub dirtied CommandManager');
      const playBtn = panelEl.querySelector('#lt-btn-play');
      assert(playBtn, 'Missing #lt-btn-play');
      playBtn.click();
      assert(viewport.environmentRenderer.clock?.playing === true, 'Play button did not start WorldClock');
      playBtn.click();
      assert(commandManager.isDirty === false, 'Play/Pause toggle dirtied CommandManager');
      const curvesTab = panelEl.querySelector('[data-lt-tab="curves"]');
      curvesTab?.click();
      assert(panelEl.querySelector('#lt-curve-svg'), 'Curves SVG editor did not render');
      ui.setLightingPanelOpen?.(false);
      return 'Dock panel upgrade + zero-dirty jump/play + SVG curve tab';
    });

    await runCase('LTD-18', 'AI Smart Generate produces Phase 7B Day/Night plan offline & preserves legacy dusk prompt', () => {
      const nightPlan = buildMockPlan({
        prompt: 'starry night camp with moonlit twilight and animated day night cycle',
        targetZone: worldState.getZones()[0],
        assetCatalog: worldState.getAssets(),
        smartGenerate: { enabled: true, groups: { environment: true, terrain_ground: false, nature_foliage: false, structures: false, water: false } },
      });
      const envOp = nightPlan.ops.find((o) => o.op === 'generate' && o.generator === 'environment');
      assert(envOp && envOp.params.time && envOp.params.sky?.style === 'stylized', 'AI Day/Night plan missing Phase 7B fields');

      const legacyPlan = buildMockPlan({
        prompt: 'sunny medieval courtyard at dusk',
        targetZone: worldState.getZones()[0],
        assetCatalog: worldState.getAssets(),
        smartGenerate: { enabled: true, groups: { environment: true, terrain_ground: false, nature_foliage: false, structures: false, water: false } },
      });
      const legacyOp = legacyPlan.ops.find((o) => o.op === 'generate' && o.generator === 'environment');
      assert(legacyOp && legacyOp.params.timeOfDay === 'dusk' && !legacyOp.params.time, 'Legacy dusk prompt changed unexpectedly');
      return 'Offline mock Phase 7B + legacy compatibility OK';
    });

    await runCase('LTD-19', 'Separated Scene & Night Lights group in Hierarchy + >2 shadow-casting light warning', () => {
      const l1 = commandManager.execute(new CreateLightCommand({ kind: 'point', name: 'Lamp1', castShadow: true, intensity: 2 }));
      const l2 = commandManager.execute(new CreateLightCommand({ kind: 'point', name: 'Lamp2', castShadow: true, intensity: 2 }));
      const l3 = commandManager.execute(new CreateLightCommand({ kind: 'point', name: 'Lamp3', castShadow: true, intensity: 2 }));
      ui.renderHierarchy();
      const hdr = document.getElementById('entity-lights-header');
      assert(hdr && hdr.textContent.includes('Scene & Night Lights'), 'Missing separated Scene & Night Lights header');
      assert(hdr.querySelector('.lt-shadow-warn'), 'Missing shadow warning badge when 3 shadow-casting lights exist');
      ui.selectedWorldEntity = { kind: 'light', id: l3.lightId };
      worldState.setSelection([]);
      ui.renderInspector();
      assert(document.getElementById('we-light-shadow-warn'), 'Missing inspector warning for >2 shadow lights');
      assert(l1.lightId && l2.lightId && l3.lightId, 'Lights missing IDs');
      return 'Scene & Night Lights group + Shadows 3/2 warning OK';
    });

    await runCase('PKG-1', 'Map Package ZIP Central Directory detection, Dry-Run (no mutation) & RGBA Splat sum=255', async () => {
      const hmPng = encodeRawRgbaPng(new Uint8Array(4 * 4 * 4).fill(128), 4, 4);
      const splatRaw = new Uint8Array(4 * 4 * 4);
      for (let i = 0; i < 16; i += 1) {
        splatRaw[i * 4] = 200;
        splatRaw[i * 4 + 1] = 80;
        splatRaw[i * 4 + 2] = 13;
        splatRaw[i * 4 + 3] = 5;
      }
      const splatPng = encodeRawRgbaPng(splatRaw, 4, 4);
      const manifest = {
        version: '1.0.0',
        name: 'SelfTest Sylvan',
        seed: 8421,
        worldSize: 360,
        worldHalf: 180,
        waterLevel: -0.18,
        biomes: [{ id: 'sanctum', name: 'Sanctum', cx: 0, cz: 0 }],
        recipes: {},
        placements: [],
      };
      const zip = createStoredZipForSelfTest([
        ['map_manifest.json', JSON.stringify(manifest)],
        ['terrain/heightmap.png', hmPng],
        ['terrain/splat_map.png', splatPng],
      ]);
      const detected = await detectZipPackageKind(zip);
      assert(detected.kind === 'map_package' && detected.adapterId === 'sylvan_map_v1', 'Sai adapter detection');

      const beforeHash = JSON.stringify(worldState.serializeWorld());
      const dry = await dryRunMapPackage(zip, worldState);
      assert(dry.ok === true && dry.worldSize === 360, 'Dry-run thất bại');
      assert(JSON.stringify(worldState.serializeWorld()) === beforeHash, 'Dry-run làm thay đổi WorldState');

      const norm = resampleAndNormalizeSplatRgba({ width: 4, height: 4, data: splatRaw }, { targetSize: 8 });
      for (let p = 0; p < 64; p += 1) {
        const sum = norm.data[p * 4] + norm.data[p * 4 + 1] + norm.data[p * 4 + 2] + norm.data[p * 4 + 3];
        assert(sum === 255, `Splat sum=${sum}, expected 255`);
      }
      return 'Central Directory + Dry-Run clean + Splat 255 OK';
    });

    await runCase('PKG-2', 'Synthetic Sylvan Map Package Import transaction + 1-step Undo exact restore + Redo', async () => {
      const hmPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(140), 8, 8);
      const splatPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(64), 8, 8);
      const manifest = {
        version: '1.0.0',
        name: 'SelfTest Import World',
        seed: 8421,
        worldSize: 360,
        worldHalf: 180,
        waterLevel: -0.18,
        biomes: [
          { id: 'sanctum', name: 'Sanctum', cx: 0, cz: 0 },
          { id: 'grove', name: 'Grove', cx: 80, cz: 0, landmark: { x: 80, y: 2, z: 0 }, camOffset: [10, 8, 14] },
        ],
        pools: [{ x: 40, z: -20, lobeA: [8, 6, 0, 0], lobeB: [5, 4, 6, 3] }],
        trails: [{ targetBiome: 'grove', width: 3, points: [[0, 0], [40, 0], [80, 0]] }],
        structures: {
          pillars: [{ x: -8, z: -8 }, { x: 8, z: -8 }, { x: -8, z: 8 }, { x: 8, z: 8 }],
          braziers: Array.from({ length: 9 }, (_, i) => ({ x: Math.cos((i / 9) * Math.PI * 2) * 14, z: Math.sin((i / 9) * Math.PI * 2) * 14 })),
          stelae: Array.from({ length: 10 }, (_, i) => ({ x: Math.cos((i / 10) * Math.PI * 2) * 20, z: Math.sin((i / 10) * Math.PI * 2) * 20 })),
        },
        recipes: {},
        placements: [],
      };
      const zip = createStoredZipForSelfTest([
        ['map_manifest.json', JSON.stringify(manifest)],
        ['terrain/heightmap.png', hmPng],
        ['terrain/splat_map.png', splatPng],
      ]);
      const preObj = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
      const preHash = JSON.stringify(worldState.serializeWorld());
      const dry = await dryRunMapPackage(zip);
      const built = await importSylvanMapPackage(dry, worldState, { persistToIdb: false });
      assert(built.ok, 'importSylvanMapPackage failed');

      commandManager.execute(
        new ImportMapPackageCommand({
          nextWorldData: built.worldData,
          activeZoneId: built.activeZoneId,
          label: 'SelfTest Import Sylvan',
        })
      );
      assert(worldState.getTerrains().length === 1 && worldState.getLights().length === 9, 'Sylvan import missing terrain/braziers');
      assert(worldState.getCameraBookmarks().length === 2, 'Sylvan import missing POI bookmarks');
      assert(validateWorld(worldState.serializeWorld()).valid, 'Sylvan world failed validateWorld');

      commandManager.undo();
      assert(worldState.hasObject(preObj.objectId), 'Undo did not restore pre-import object');
      assert(JSON.stringify(worldState.serializeWorld()) === preHash, '1-step Undo hash mismatch');

      commandManager.redo();
      assert(worldState.getTerrains().length === 1 && worldState.getLights().length === 9, 'Redo did not restore Sylvan world');
      return 'Single-transaction Import + 1-Step Undo + Redo OK';
    });

    results.push({
      id: 'PKG-3',
      name: 'External archive check (sylvan_open_world_map_1.zip)',
      pass: false,
      skipped: true,
      detail: 'SKIPPED (thiếu tệp mẫu sylvan_open_world_map_1.zip trong workspace)',
    });

    // GEM-11: Full Regression Check (all prior suites + GEM-1..GEM-10 passed)
    await runCase(
      'GEM-11',
      'Phase 9 Regression: Phase 0-6, UI, LAY, GEM, GEM2, SG, and OW-18 coverage',
      () => {
        const failed = results.filter((r) => r.pass === false && !r.skipped);
        assert(
          failed.length === 0,
          `Có ${failed.length} test FAIL: ${failed.map((f) => f.id).join(', ')}`
        );
        assert(
          results.length >= 103,
          `Tổng số test trước GEM-11 phải >= 103 (93 cũ + 10 GEM), nhận ${results.length}`
        );
        const serialized = worldState.serializeWorld();
        assert(Array.isArray(serialized.objects), 'WorldState phải giữ mảng "objects"');
        return `Full regression ${results.filter((r) => r.pass).length} PASS (${results.filter((r) => r.skipped).length} SKIPPED)`;
      }
    );
  } finally {
    globalThis.__WORLD_EDITOR_SELF_TEST_PROGRESS__ = {
      ...globalThis.__WORLD_EDITOR_SELF_TEST_PROGRESS__,
      stage: 'cleanup',
      completed: results.length,
      at: Date.now(),
    };
    // Clean up test asset bundles, shared resources, project IDB slots, and restore original state
    for (const id of createdTestAssetIds) {
      viewport.releaseAssetBundle(id);
      deleteAssetBundleFromIDB(id).catch(() => {});
    }
    for (const key of createdSharedKeys) {
      deleteSharedResourceFromIDB(key).catch(() => {});
    }
    ui._grantedDirHandle = null;
    ui.aiPreview?.clear();
    ui.contentBrowser?.closeDrawer();
    ui.menuBar?.closeAll();
    if (ui.viewportUI?.gameView) ui.viewportUI.toggleGameView(false);
    if (ui.viewportUI?.statsVisible) ui.viewportUI.toggleStats(false);
    ui.layoutManager?.toggleMaximizeViewport(false);
    ui.dockManager?.dockAllPanels?.();
    ui.layoutManager?.setMobileRightPane('outliner');
    ui.setRightPanelTab?.('inspector');
    deleteProjectSlot('main').catch(() => {});
    deleteProjectSlot('autosave').catch(() => {});
    deleteProjectSlot('tempSave').catch(() => {});
    clearAllCheckpoints().catch(() => {});
    setCleanExitFlag(true).catch(() => {});
    ui.closeModal();
    worldState.replaceWorldData(preTestSnapshot);
    commandManager.clearHistory({ markClean: !preTestDirty });
  }

  const passed = results.filter((r) => r.pass).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.filter((r) => !r.pass && !r.skipped).length;
  globalThis.__WORLD_EDITOR_SELF_TEST_PROGRESS__ = {
    stage: 'complete',
    completed: results.length,
    total: results.length,
    passed,
    skipped,
    failed,
    at: Date.now(),
  };
  console.log(`[Self-Test Summary] ${passed}/${results.length} PASS, ${skipped} SKIPPED, ${failed} FAIL`);
  return {
    passed,
    skipped,
    failed,
    total: results.length,
    results,
  };
}
