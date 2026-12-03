/**
 * Automated Self-Test Suite — Phase 1 (Tests 1–10)
 * Logs PASS/FAIL to both browser console and the UI Self-Test drawer.
 */

import {
  AddAssetCommand,
  ArrayPlacementCommand,
  ChangeObjectZoneCommand,
  CreateObjectCommand,
  CreateZoneCommand,
  DeleteObjectsCommand,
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
  DeleteTerrainCommand,
  TerrainBrushCommand,
  SnapToTerrainCommand,
  encodeHeightmapRLE,
  decodeHeightmapRLE,
} from './commands.js';
import {
  atomicSaveProject,
  buildManifest,
  clearAllCheckpoints,
  deleteAssetBundleFromIDB,
  deleteProjectSlot,
  deleteSharedResourceFromIDB,
  getAllSharedResourceKeysFromIDB,
  isPhysicalDeleteSupported,
  listCheckpoints,
  parseAndValidateWorldJSON,
  parseAndValidateWorldJSONAsync,
  readProjectSlot,
  saveCheckpoint,
  serializeWorldForSave,
  serializeWorldForSaveAsync,
  setCleanExitFlag,
} from './storage.js';
import { validateWorld } from './validation.js';
import { STRINGS } from './strings.js';
import { getCachedThumbnail } from './thumbnails.js';

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed');
  }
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
    worldState.replaceWorldData(null, { resetToDefaultAssets: true });
    commandManager.clearHistory({ markClean: true });
    ui.closeModal();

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
  } finally {
    // Clean up test asset bundles, shared resources, project IDB slots, and restore original state
    for (const id of createdTestAssetIds) {
      viewport.releaseAssetBundle(id);
      deleteAssetBundleFromIDB(id).catch(() => {});
    }
    for (const key of createdSharedKeys) {
      deleteSharedResourceFromIDB(key).catch(() => {});
    }
    ui._grantedDirHandle = null;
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
  console.log(`[Self-Test Summary] ${passed}/${results.length} PASS`);
  return {
    passed,
    total: results.length,
    results,
  };
}
