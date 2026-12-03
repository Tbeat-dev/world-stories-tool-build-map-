/**
 * UI Module — T-BEAT STUDIO Reskin (UI.md)
 * Strictly reads from WorldState and dispatches Commands through CommandManager.
 * Preserves all existing IDs, Command flows, Folder Import, and Self-Test hooks.
 */

import * as THREE from 'three';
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
  PasteObjectsCommand,
  RemoveAssetCommand,
  RemoveAssetInstancesCommand,
  ReparentObjectCommand,
  RestoreCheckpointCommand,
  UngroupObjectCommand,
  UpdateObjectCommand,
  UpdateZoneCommand,
  runWorldTransaction,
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
  SnapToTerrainCommand,
} from './commands.js';
import {
  generateUniqueAssetName,
  scanFolderForAssets,
  stripExtension,
} from './folderImport.js';
import {
  atomicSaveProject,
  checkCrashRecovery,
  deletePhysicalFileFromDirectoryHandle,
  downloadWorldJSON,
  isPhysicalDeleteSupported,
  listCheckpoints,
  parseAndValidateWorldJSONAsync,
  saveAssetBundleToIDB,
  saveCheckpoint,
  saveFolderAssetsToIDB,
  setCleanExitFlag,
  writeAutoSave,
} from './storage.js';
import { ICONS, STRINGS } from './strings.js';
import { ThumbnailManager } from './thumbnails.js';
import { validateWorld } from './validation.js';

function formatNum(value) {
  return Number.isFinite(value) ? Number(value.toFixed(4)) : 0;
}

export class EditorUI {
  constructor({ worldState, commandManager, viewport, runSelfTests }) {
    this.worldState = worldState;
    this.commandManager = commandManager;
    this.viewport = viewport;
    this.runSelfTests = runSelfTests;

    this.selectedAssetId = worldState.getAssets()[0]?.assetId || null;
    this.selectedWorldEntity = null; // { kind: 'light'|'spawn'|'trigger'|'terrain', id }
    this.searchQuery = '';
    this.filterType = 'all';
    this.filterZone = 'all';
    this.filterAsset = 'all';
    this.assetSearchQuery = '';
    this.assetTypeFilter = 'all';
    this.assetSort = 'recent';
    this.assetViewMode = 'grid'; // 'grid' | 'list'
    this.inspectorTab = 'all'; // 'all' | 'transform'
    this.transformLocked = false;
    this.clipboard = null;
    this._lastClickedHierarchyId = null;
    this._grantedDirHandle = null;
    this._autoSaveTimer = null;
    this._autoSaveDebounce = null;

    this.collapsedTreeNodes = new Set();
    this.accordionState = {
      general: true,
      transform: true,
      advanced: false,
    };

    this._draggedObjectId = null;
    this._toastTimer = null;
    this._ctxTargetObjectId = null;
    this._lastCamQuatKey = '';
    this._fpsFrames = 0;
    this._fpsLastTime = performance.now();
    this._currentFps = 60;

    this.thumbnailManager = new ThumbnailManager({ viewport, worldState });

    this._cacheElements();
    this._decorateIcons();
    this._restoreLayoutSizes();
    this._bindSplittersAndCollapse();
    this._bindToolbar();
    this._bindViewportControls();
    this._bindKeyboard();
    this._bindHierarchySearchAndDrop();
    this._bindContextMenu();
    this._bindBottomTabs();
    this._setupAssetObserver();
    this._subscribeState();
    this._startPerfMonitor();

    this.viewport.onAssetLoadStateChanged = () => {
      this.renderAssets();
    };

    this.viewport.onCameraTick = (quat) => {
      this._fpsFrames += 1;
      this._updateAxisGizmo(quat);
    };

    this.viewport.onAssetLoadError = ({ asset, error }) => {
      this.showToast(error.message, true);
      this.logConsole('error', error.message);
      this.openModal({
        title: `Không thể tải Asset "${asset.name}"`,
        bodyHtml: `Asset <strong>${this._escape(asset.name)}</strong> (<code>${this._escape(asset.assetId)}</code>, path: <code>${this._escape(asset.path)}</code>) tải thất bại:<br/><br/><span style="color:var(--danger);">${this._escape(error.message)}</span><br/><br/>Không tạo cây mẫu thay thế. Bạn có muốn dùng hộp đỏ <strong>MODEL LOAD FAILED</strong> làm placeholder tạm thời không?`,
        actions: [
          {
            label: 'Dùng Placeholder đỏ',
            className: 'danger',
            onClick: () => {
              this.closeModal();
              this.viewport.markAssetUsePlaceholder(asset.assetId, true);
            },
          },
          {
            label: 'Đóng',
            onClick: () => this.closeModal(),
          },
        ],
      });
    };

    this.renderAll();
    this._initPhase3Persistence();
  }

  _cacheElements() {
    this.el = {
      workspace: document.getElementById('workspace'),
      centerStack: document.getElementById('center-stack'),
      panelHierarchy: document.getElementById('panel-hierarchy'),
      panelInspector: document.getElementById('panel-inspector'),
      panelAssets: document.getElementById('panel-assets'),
      splitterLeft: document.getElementById('splitter-left'),
      splitterRight: document.getElementById('splitter-right'),
      splitterAssets: document.getElementById('splitter-assets'),
      btnCollapseHierarchy: document.getElementById('btn-collapse-hierarchy'),
      btnCollapseInspector: document.getElementById('btn-collapse-inspector'),
      btnCollapseAssets: document.getElementById('btn-collapse-assets'),

      dirtyDot: document.getElementById('dirty-dot'),
      dirtyIndicator: document.getElementById('dirty-indicator'),
      autoSaveStatus: document.getElementById('autosave-status'),
      btnModeSelect: document.getElementById('btn-mode-select'),
      btnModeTranslate: document.getElementById('btn-mode-translate'),
      btnModeRotate: document.getElementById('btn-mode-rotate'),
      btnModeScale: document.getElementById('btn-mode-scale'),
      btnAddObject: document.getElementById('btn-add-object'),
      btnArrayPlacement: document.getElementById('btn-array-placement'),
      btnGroup: document.getElementById('btn-group'),
      btnUngroup: document.getElementById('btn-ungroup'),
      createEntitySelect: document.getElementById('create-entity-select'),
      btnMaterialsMgr: document.getElementById('btn-materials-mgr'),
      btnPrefabsMgr: document.getElementById('btn-prefabs-mgr'),
      btnTerrainBrush: document.getElementById('btn-terrain-brush'),
      btnSnapTerrain: document.getElementById('btn-snap-terrain'),
      btnToggleCollision: document.getElementById('btn-toggle-collision'),
      terrainBrushBar: document.getElementById('terrain-brush-bar'),
      brushModeSelect: document.getElementById('brush-mode-select'),
      brushRadiusInput: document.getElementById('brush-radius-input'),
      brushStrengthInput: document.getElementById('brush-strength-input'),
      btnDuplicate: document.getElementById('btn-duplicate'),
      btnDelete: document.getElementById('btn-delete'),
      btnUndo: document.getElementById('btn-undo'),
      btnRedo: document.getElementById('btn-redo'),
      btnSave: document.getElementById('btn-save'),
      btnCheckpoints: document.getElementById('btn-checkpoints'),
      btnExportJson: document.getElementById('btn-export-json'),
      btnLoad: document.getElementById('btn-load'),
      inputLoadJson: document.getElementById('input-load-json'),
      btnFocusObject: document.getElementById('btn-focus-object'),
      btnToggleGrid: document.getElementById('btn-toggle-grid'),
      btnToggleAxis: document.getElementById('btn-toggle-axis'),
      btnFullscreenViewport: document.getElementById('btn-fullscreen-viewport'),
      btnRunSelfTest: document.getElementById('btn-run-selftest'),
      btnBottomSelfTest: document.getElementById('btn-bottom-selftest'),

      cameraSelect: document.getElementById('viewport-camera-select'),
      shadingSelect: document.getElementById('viewport-shading-select'),
      axisSvg: document.getElementById('viewport-axis-svg'),
      viewportHud: document.getElementById('viewport-hud'),

      hierarchyCount: document.getElementById('hierarchy-count'),
      zoneActiveSelect: document.getElementById('zone-active-select'),
      btnAddZone: document.getElementById('btn-add-zone'),
      btnEditZone: document.getElementById('btn-edit-zone'),
      btnDupZone: document.getElementById('btn-dup-zone'),
      btnDelZone: document.getElementById('btn-del-zone'),
      hierarchySearch: document.getElementById('hierarchy-search'),
      filterType: document.getElementById('filter-type'),
      filterZone: document.getElementById('filter-zone'),
      filterAsset: document.getElementById('filter-asset'),
      rootDropzone: document.getElementById('root-dropzone'),
      hierarchyList: document.getElementById('hierarchy-list'),
      contextMenu: document.getElementById('hierarchy-context-menu'),
      ctxDuplicate: document.getElementById('ctx-duplicate'),
      ctxRename: document.getElementById('ctx-rename'),
      ctxDelete: document.getElementById('ctx-delete'),

      btnImportGlb: document.getElementById('btn-import-glb'),
      inputImportGlb: document.getElementById('input-import-glb'),
      btnImportFolder: document.getElementById('btn-import-folder'),
      inputImportFolder: document.getElementById('input-import-folder'),
      assetSearch: document.getElementById('asset-search'),
      assetTypeFilter: document.getElementById('asset-type-filter'),
      assetSortSelect: document.getElementById('asset-sort-select'),
      btnAssetViewGrid: document.getElementById('btn-asset-view-grid'),
      btnAssetViewList: document.getElementById('btn-asset-view-list'),
      assetCount: document.getElementById('asset-count'),
      catCountAll: document.getElementById('cat-count-all'),
      catCountModels: document.getElementById('cat-count-models'),
      assetList: document.getElementById('asset-list'),

      inspectorHeaderEdit: document.getElementById('inspector-header-edit'),
      inspectorNameHeader: document.getElementById('inspector-name-header'),
      btnInspectorLock: document.getElementById('btn-inspector-lock'),
      inspectorTabs: document.getElementById('inspector-tabs'),
      inspectorBody: document.getElementById('inspector-body'),

      bottomDock: document.getElementById('bottom-dock'),
      btnToggleBottom: document.getElementById('btn-toggle-bottom'),
      problemsBadge: document.getElementById('problems-badge'),
      problemsList: document.getElementById('problems-list'),
      perfStats: document.getElementById('perf-stats'),
      consoleLogList: document.getElementById('console-log-list'),
      selfTestDrawer: document.getElementById('selftest-drawer'),
      selfTestSummary: document.getElementById('selftest-summary'),
      selfTestResults: document.getElementById('selftest-results'),
      btnCloseSelfTest: document.getElementById('btn-close-selftest'),

      statusToast: document.getElementById('status-toast'),
      modalBackdrop: document.getElementById('modal-backdrop'),
      modalTitle: document.getElementById('modal-title'),
      modalBody: document.getElementById('modal-body'),
      modalActions: document.getElementById('modal-actions'),
    };
  }

  _setBtnContent(btn, iconSvg, text = '') {
    if (!btn) return;
    btn.innerHTML = text ? `${iconSvg}<span>${text}</span>` : iconSvg;
  }

  _decorateIcons() {
    this._setBtnContent(this.el.btnModeSelect, ICONS.select, STRINGS.tools.select);
    this._setBtnContent(this.el.btnModeTranslate, ICONS.move, STRINGS.tools.move);
    this._setBtnContent(this.el.btnModeRotate, ICONS.rotate, STRINGS.tools.rotate);
    this._setBtnContent(this.el.btnModeScale, ICONS.scale, STRINGS.tools.scale);

    this._setBtnContent(this.el.btnAddObject, ICONS.plus, STRINGS.tools.addObject);
    this._setBtnContent(this.el.btnArrayPlacement, ICONS.grid, STRINGS.tools.arrayPlacement);
    this._setBtnContent(this.el.btnGroup, ICONS.cube, STRINGS.tools.group);
    this._setBtnContent(this.el.btnUngroup, ICONS.scale, STRINGS.tools.ungroup);
    this._setBtnContent(this.el.btnUndo, ICONS.undo, STRINGS.tools.undo);
    this._setBtnContent(this.el.btnRedo, ICONS.redo, STRINGS.tools.redo);
    this._setBtnContent(this.el.btnDuplicate, ICONS.duplicate, STRINGS.tools.duplicate);
    this._setBtnContent(this.el.btnDelete, ICONS.trash, STRINGS.tools.delete);
    this._setBtnContent(this.el.btnSave, ICONS.save, STRINGS.tools.save);
    this._setBtnContent(this.el.btnCheckpoints, ICONS.copy, STRINGS.tools.checkpoints);
    this._setBtnContent(this.el.btnExportJson, ICONS.save, STRINGS.tools.exportJson);
    this._setBtnContent(this.el.btnLoad, ICONS.open, STRINGS.tools.load);

    this._setBtnContent(this.el.btnFocusObject, ICONS.focus);
    this._setBtnContent(this.el.btnToggleGrid, ICONS.grid);
    this._setBtnContent(this.el.btnToggleAxis, ICONS.axis);
    this._setBtnContent(this.el.btnFullscreenViewport, ICONS.maximize);
    this._setBtnContent(this.el.btnRunSelfTest, ICONS.check, STRINGS.tools.selfTest);
    this._setBtnContent(this.el.btnBottomSelfTest, ICONS.check, STRINGS.tools.selfTest);

    this._setBtnContent(this.el.btnImportGlb, ICONS.plus, 'Import GLB');
    this._setBtnContent(this.el.btnImportFolder, ICONS.open, 'Import Folder');
    this._setBtnContent(this.el.btnAssetViewGrid, ICONS.grid);
    this._setBtnContent(this.el.btnAssetViewList, ICONS.list);
    this._setBtnContent(this.el.btnInspectorLock, ICONS.lock);
  }

  _restoreLayoutSizes() {
    try {
      const raw = localStorage.getItem('tbeat_layout_sizes');
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.leftWidth) {
        this.el.workspace.style.setProperty('--left-width', `${saved.leftWidth}px`);
      }
      if (saved.rightWidth) {
        this.el.workspace.style.setProperty('--right-width', `${saved.rightWidth}px`);
      }
      if (saved.assetsHeight) {
        this.el.centerStack.style.setProperty('--assets-height', `${saved.assetsHeight}px`);
      }
    } catch {
      // Ignore storage errors
    }
  }

  _saveLayoutSize(key, value) {
    try {
      const raw = localStorage.getItem('tbeat_layout_sizes');
      const data = raw ? JSON.parse(raw) : {};
      data[key] = value;
      localStorage.setItem('tbeat_layout_sizes', JSON.stringify(data));
    } catch {
      // Ignore storage errors
    }
  }

  _bindSplittersAndCollapse() {
    this.el.btnCollapseHierarchy.addEventListener('click', () => {
      const collapsed = this.el.panelHierarchy.classList.toggle('collapsed');
      this.el.workspace.classList.toggle('left-collapsed', collapsed);
      this.el.btnCollapseHierarchy.textContent = collapsed ? '»' : '«';
      setTimeout(() => this.viewport.resize(), 20);
    });

    this.el.btnCollapseInspector.addEventListener('click', () => {
      if (window.innerWidth <= 1100) {
        const expanded = this.el.workspace.classList.toggle('inspector-expanded');
        this.el.panelInspector.classList.toggle('force-open', expanded);
      } else {
        const collapsed = this.el.panelInspector.classList.toggle('collapsed');
        this.el.workspace.classList.toggle('right-collapsed', collapsed);
        this.el.btnCollapseInspector.textContent = collapsed ? '«' : '»';
      }
      setTimeout(() => this.viewport.resize(), 20);
    });

    this.el.btnCollapseAssets.addEventListener('click', () => {
      const collapsed = this.el.panelAssets.classList.toggle('collapsed');
      this.el.centerStack.classList.toggle('assets-collapsed', collapsed);
      this.el.btnCollapseAssets.textContent = collapsed ? '▴' : '▾';
      setTimeout(() => this.viewport.resize(), 20);
    });

    const attachSplitter = (splitter, onMove) => {
      splitter.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        splitter.classList.add('dragging');
        const move = (ev) => onMove(ev);
        const up = () => {
          splitter.classList.remove('dragging');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          this.viewport.resize();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      });
    };

    attachSplitter(this.el.splitterLeft, (e) => {
      const rect = this.el.workspace.getBoundingClientRect();
      const width = Math.min(420, Math.max(200, Math.round(e.clientX - rect.left)));
      this.el.workspace.style.setProperty('--left-width', `${width}px`);
      this._saveLayoutSize('leftWidth', width);
    });

    attachSplitter(this.el.splitterRight, (e) => {
      const rect = this.el.workspace.getBoundingClientRect();
      const width = Math.min(440, Math.max(240, Math.round(rect.right - e.clientX)));
      this.el.workspace.style.setProperty('--right-width', `${width}px`);
      this._saveLayoutSize('rightWidth', width);
    });

    attachSplitter(this.el.splitterAssets, (e) => {
      const rect = this.el.centerStack.getBoundingClientRect();
      const height = Math.min(400, Math.max(140, Math.round(rect.bottom - e.clientY)));
      this.el.centerStack.style.setProperty('--assets-height', `${height}px`);
      this._saveLayoutSize('assetsHeight', height);
    });
  }

  _subscribeState() {
    this.worldState.subscribe((eventType) => {
      if (eventType === 'world:changed') {
        this.renderHierarchy();
        this.renderAssets();
        this.renderInspector();
        this.renderToolbar();
        this.renderProblems();
        this._updateHud();
        this._scheduleAutoSaveDebounce();
      } else if (eventType === 'selection:changed') {
        this.renderHierarchy();
        this.renderInspector();
        this.renderToolbar();
      } else if (eventType === 'assets:changed') {
        this._ensureValidSelectedAsset();
        this.thumbnailManager.pruneRemovedAssets(
          this.worldState.getAssets().map((a) => a.assetId)
        );
        this.renderAssets();
        this.renderToolbar();
        this.renderProblems();
        this._scheduleAutoSaveDebounce();
      } else if (eventType === 'history:changed') {
        this.renderToolbar();
      } else if (eventType === 'zone:active-changed') {
        this.renderHierarchy();
      }
    });
  }

  _initPhase3Persistence() {
    // 30-second periodic Auto Save (only when Dirty)
    this._autoSaveTimer = setInterval(() => {
      if (this.commandManager.isDirty) {
        this.triggerAutoSaveNow().catch(() => {});
      }
    }, 30000);

    // Mark cleanExit = true on graceful tab close
    const markClean = () => {
      setCleanExitFlag(true).catch(() => {});
    };
    window.addEventListener('pagehide', markClean);
    window.addEventListener('beforeunload', markClean);

    // Check crash recovery on startup, then mark active session dirty exit until clean close
    this.runStartupCrashRecoveryCheck().catch((err) => {
      console.warn('[CrashRecovery]', err);
    });
  }

  _scheduleAutoSaveDebounce() {
    clearTimeout(this._autoSaveDebounce);
    if (!this.commandManager.isDirty) return;
    this._autoSaveDebounce = setTimeout(() => {
      if (this.commandManager.isDirty) {
        this.triggerAutoSaveNow().catch(() => {});
      }
    }, 2500);
  }

  _updateSavedTimeLabel(timestampMs) {
    if (!this.el.autoSaveStatus || !timestampMs) return;
    const d = new Date(timestampMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    this.el.autoSaveStatus.textContent = `Đã lưu lúc ${hh}:${mm}`;
  }

  async triggerAutoSaveNow() {
    if (!this.commandManager.isDirty) return { ok: false, skipped: true };
    const res = await writeAutoSave(this.worldState);
    if (res.ok) {
      this._updateSavedTimeLabel(res.updatedAt);
    }
    return res;
  }

  async performAtomicSave({ simulateError = false } = {}) {
    try {
      const result = await atomicSaveProject(this.worldState, { simulateError });
      if (!result.ok) {
        this.showValidationErrorsModal('Không thể Save (Atomic Save)', result.errors);
        return result;
      }
      this.commandManager.markSaved();
      this._updateSavedTimeLabel(result.savedAt);
      this.logConsole('info', `Atomic Save thành công (checksum: ${result.manifest.checksum.slice(0, 12)}...).`);
      this.showToast('Đã lưu Project an toàn vào IndexedDB.');
      return result;
    } catch (err) {
      this.showToast(`Save thất bại: ${err.message}`, true);
      this.openModal({
        title: 'Atomic Save thất bại — Bản cũ vẫn an toàn',
        bodyHtml: `Quá trình lưu gặp sự cố: <span style="color:var(--danger);">${this._escape(err.message)}</span>.<br/><br/>Bản Save chính trước đó trong IndexedDB vẫn được giữ nguyên vẹn.`,
        actions: [
          {
            label: 'Thử lại',
            className: 'primary',
            onClick: () => {
              this.closeModal();
              this.performAtomicSave();
            },
          },
          { label: 'Đóng', onClick: () => this.closeModal() },
        ],
      });
      return { ok: false, errors: [err.message] };
    }
  }

  async runStartupCrashRecoveryCheck() {
    const check = await checkCrashRecovery();
    await setCleanExitFlag(false);
    if (!check.needsRecovery || !check.autosave) {
      return false;
    }

    const savedTime = new Date(check.autosave.updatedAt).toLocaleString('vi-VN');
    const objCount = check.autosave.worldData?.objects?.length ?? 0;

    this.openModal({
      title: 'Khôi phục phiên gần nhất?',
      bodyHtml: `Phiên làm việc trước không đóng bình thường. Tìm thấy bản Auto Save mới hơn lưu lúc <strong>${this._escape(savedTime)}</strong> (${objCount} Object).<br/><br/>Bạn có muốn khôi phục không?`,
      actions: [
        {
          label: 'Khôi phục',
          className: 'primary',
          onClick: () => {
            this.closeModal();
            this.worldState.replaceWorldData(check.autosave.worldData, {
              reason: 'crash-recovery',
            });
            this.commandManager.clearHistory({ markClean: false });
            this._updateSavedTimeLabel(check.autosave.updatedAt);
            this.showToast('Đã khôi phục phiên Auto Save gần nhất.');
          },
        },
        {
          label: 'Bỏ qua',
          onClick: () => this.closeModal(),
        },
      ],
    });
    return true;
  }

  async openCheckpointsModal() {
    const renderBodyAndOpen = async () => {
      const list = await listCheckpoints();
      const rowsHtml =
        list.length === 0
          ? '<div style="color:var(--text-faint);font-size:12px;">Chưa có Checkpoint nào.</div>'
          : `<div class="scan-list">${[...list]
              .reverse()
              .map(
                (cp) =>
                  `<div class="scan-item" style="justify-content:space-between;align-items:center;">
                    <div>
                      <strong>${this._escape(cp.name)}</strong>
                      <div style="color:var(--text-faint);font-size:11px;">${new Date(cp.createdAt).toLocaleString('vi-VN')} • ${cp.objectCount} Object</div>
                    </div>
                    <button type="button" class="primary cp-restore-btn" data-cp-id="${this._escape(cp.checkpointId)}">Khôi phục</button>
                  </div>`
              )
              .join('')}</div>`;

      this.openModal({
        title: `Checkpoints (${list.length}/10)`,
        bodyHtml: `
          <div class="field-row" style="display:flex;gap:6px;">
            <input id="modal-cp-name" type="text" placeholder="Tên Checkpoint (vd: Trước khi xóa Zone)..." />
            <button id="modal-cp-create" class="primary" type="button">Lưu Checkpoint</button>
          </div>
          <div class="field-label" style="margin-top:8px;">Danh sách Checkpoint (tối đa 10, tự xóa cũ nhất):</div>
          ${rowsHtml}
        `,
        actions: [{ label: 'Đóng', onClick: () => this.closeModal() }],
      });

      document
        .getElementById('modal-cp-create')
        ?.addEventListener('click', async () => {
          const name = document.getElementById('modal-cp-name')?.value || '';
          const res = await saveCheckpoint(this.worldState, name);
          if (!res.ok) {
            this.showValidationErrorsModal('Không thể lưu Checkpoint', res.errors);
            return;
          }
          this.showToast(`Đã lưu Checkpoint "${res.checkpoint.name}".`);
          await renderBodyAndOpen();
        });

      document.querySelectorAll('.cp-restore-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cp = list.find((c) => c.checkpointId === btn.dataset.cpId);
          if (!cp) return;
          this.closeModal();
          this.commandManager.execute(
            new RestoreCheckpointCommand({
              checkpointData: cp.worldData,
              checkpointName: cp.name,
            })
          );
          this.showToast(`Đã khôi phục Checkpoint "${cp.name}" (có thể Undo).`);
        });
      });
    };

    await renderBodyAndOpen();
  }

  _ensureValidSelectedAsset() {
    const assets = this.worldState.getAssets();
    if (!assets.some((a) => a.assetId === this.selectedAssetId)) {
      this.selectedAssetId = assets[0]?.assetId || null;
    }
  }

  _bindToolbar() {
    this.el.btnAddObject.addEventListener('click', () => {
      const assetId =
        this.selectedAssetId || this.worldState.getAssets()[0]?.assetId;
      if (!assetId) {
        this.showToast('Chưa có Asset nào trong Library.', true);
        return;
      }
      try {
        this.commandManager.execute(new CreateObjectCommand({ assetId }));
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    this.el.btnArrayPlacement.addEventListener('click', () => {
      this.openArrayPlacementModal();
    });

    this.el.btnGroup.addEventListener('click', () => {
      this.groupSelection();
    });

    this.el.btnUngroup.addEventListener('click', () => {
      this.ungroupSelection();
    });

    this.el.createEntitySelect?.addEventListener('change', () => {
      const kind = this.el.createEntitySelect.value;
      this.el.createEntitySelect.value = '';
      if (!kind) return;
      this.createPhase4Entity(kind);
    });

    this.el.btnMaterialsMgr?.addEventListener('click', () => {
      this.openMaterialManagerModal();
    });

    this.el.btnPrefabsMgr?.addEventListener('click', () => {
      this.openPrefabManagerModal();
    });

    this.el.btnToggleCollision?.addEventListener('click', () => {
      const next = !this.viewport.getCollisionVisible();
      this.viewport.setCollisionVisible(next);
      this.el.btnToggleCollision.classList.toggle('active-toggle', next);
      this.showToast(`Collision Wireframe: ${next ? 'BẬT' : 'TẮT'}`);
    });

    this.el.btnTerrainBrush?.addEventListener('click', () => {
      this.toggleTerrainBrushMode();
    });

    const syncBrushInputs = () => {
      const enabled = this.el.btnTerrainBrush?.classList.contains('active') || false;
      this.viewport.setTerrainBrushConfig({
        enabled,
        mode: this.el.brushModeSelect?.value || 'raise',
        radius: Number(this.el.brushRadiusInput?.value) || 6,
        strength: Number(this.el.brushStrengthInput?.value) || 0.6,
      });
    };
    this.el.brushModeSelect?.addEventListener('change', syncBrushInputs);
    this.el.brushRadiusInput?.addEventListener('change', syncBrushInputs);
    this.el.brushStrengthInput?.addEventListener('change', syncBrushInputs);

    this.el.btnSnapTerrain?.addEventListener('click', () => {
      const sel = this.worldState.getSelection();
      if (sel.length === 0) {
        this.showToast('Hãy chọn ít nhất 1 Object để Snap lên Terrain.', true);
        return;
      }
      try {
        this.commandManager.execute(new SnapToTerrainCommand({ objectIds: sel }));
        this.showToast(`Đã Snap ${sel.length} Object lên Terrain.`);
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    this.el.btnDuplicate.addEventListener('click', () => {
      const selection = this.worldState.getSelection();
      if (selection.length === 0) return;
      try {
        this.commandManager.execute(
          new DuplicateObjectCommand({ objectIds: selection })
        );
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    this.el.btnDelete.addEventListener('click', () => {
      const selection = this.worldState.getSelection();
      if (selection.length === 0) return;
      if (selection.length > 1) {
        this.requestDeleteMultiple(selection);
      } else {
        this.requestDeleteObject(selection[0]);
      }
    });

    this.el.btnUndo.addEventListener('click', () => {
      this.commandManager.undo();
    });

    this.el.btnRedo.addEventListener('click', () => {
      this.commandManager.redo();
    });

    const setGizmo = (mode) => {
      this.viewport.setGizmoMode(mode);
      this.el.btnModeSelect.classList.toggle('active', mode === 'select');
      this.el.btnModeTranslate.classList.toggle('active', mode === 'translate');
      this.el.btnModeRotate.classList.toggle('active', mode === 'rotate');
      this.el.btnModeScale.classList.toggle('active', mode === 'scale');
    };

    this.el.btnModeSelect.addEventListener('click', () => setGizmo('select'));
    this.el.btnModeTranslate.addEventListener('click', () => setGizmo('translate'));
    this.el.btnModeRotate.addEventListener('click', () => setGizmo('rotate'));
    this.el.btnModeScale.addEventListener('click', () => setGizmo('scale'));
    this._setGizmoUi = setGizmo;

    this.el.btnSave.addEventListener('click', async () => {
      await this.performAtomicSave();
    });

    this.el.btnCheckpoints?.addEventListener('click', async () => {
      await this.openCheckpointsModal();
    });

    this.el.btnExportJson?.addEventListener('click', async () => {
      const result = await downloadWorldJSON(this.worldState, 'world.json');
      if (!result.ok) {
        this.showValidationErrorsModal('Không thể Export world.json', result.errors);
        return;
      }
      this.logConsole(
        'info',
        `Export world.json hợp lệ (checksum: ${result.manifest.checksum.slice(0, 12)}...).`
      );
      this.showToast('Đã xuất world.json kèm Manifest.');
    });

    this.el.btnLoad.addEventListener('click', () => {
      this.el.inputLoadJson.value = '';
      this.el.inputLoadJson.click();
    });

    this.el.inputLoadJson.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const result = await parseAndValidateWorldJSONAsync(text);
      if (!result.ok) {
        this.showValidationErrorsModal('Không thể Load world.json (Lỗi/Sai Manifest)', result.errors);
        return;
      }

      const missingAssets = await this.viewport.resolveAssetsForLoad(
        result.data.assets
      );

      if (missingAssets.length === 0) {
        this.worldState.replaceWorldData(result.data);
        this.commandManager.clearHistory({ markClean: true });
        this.showToast(`Đã tải ${file.name} thành công.`);
        return;
      }

      const missingListHtml = missingAssets
        .map(
          (a) =>
            `<li><strong>${this._escape(a.name)}</strong> (${this._escape(a.assetId)}): <code>${this._escape(a.path)}</code></li>`
        )
        .join('');

      this.openModal({
        title: `Thiếu ${missingAssets.length} file Asset khi Load "${file.name}"`,
        bodyHtml: `Các Asset sau chưa có file trong trình duyệt hoặc đường dẫn không truy cập được:<ul class="error-list">${missingListHtml}</ul><br/>Hãy chọn <strong>Import lại file</strong> cho từng Asset hoặc chỉ định dùng hộp đỏ <strong>MODEL LOAD FAILED</strong> (không dùng cây mẫu thay thế).`,
        actions: [
          {
            label: `Import lại (${missingAssets[0].name})`,
            className: 'primary',
            onClick: () => {
              this.closeModal();
              this._reimportTargetAssetId = missingAssets[0].assetId;
              this._pendingWorldLoad = { fileName: file.name, data: result.data };
              this.el.inputImportGlb.value = '';
              this.el.inputImportGlb.click();
            },
          },
          {
            label: 'Dùng Placeholder đỏ (MODEL LOAD FAILED)',
            className: 'danger',
            onClick: () => {
              this.closeModal();
              for (const missing of missingAssets) {
                this.viewport.markAssetUsePlaceholder(missing.assetId, true);
              }
              this.worldState.replaceWorldData(result.data);
              this.commandManager.clearHistory({ markClean: true });
              this.showToast(
                `Đã tải ${file.name} với ${missingAssets.length} Asset dùng Placeholder đỏ.`,
                true
              );
            },
          },
          {
            label: 'Hủy',
            onClick: () => this.closeModal(),
          },
        ],
      });
    });

    this.el.btnImportGlb.addEventListener('click', () => {
      this._reimportTargetAssetId = null;
      this.el.inputImportGlb.value = '';
      this.el.inputImportGlb.click();
    });

    this.el.inputImportGlb.addEventListener('change', async (e) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;

      const targetAssetId = this._reimportTargetAssetId || null;
      this._reimportTargetAssetId = null;

      const importResult = await this.importAssetFromFiles(files, {
        targetAssetId,
      });

      if (importResult.ok && this._pendingWorldLoad) {
        const pending = this._pendingWorldLoad;
        this._pendingWorldLoad = null;
        const stillMissing = await this.viewport.resolveAssetsForLoad(
          pending.data.assets
        );
        if (stillMissing.length === 0) {
          this.worldState.replaceWorldData(pending.data);
          this.commandManager.clearHistory({ markClean: true });
          this.showToast(`Đã tải ${pending.fileName} thành công.`);
        }
      }
    });

    this.el.btnImportFolder.addEventListener('click', () => {
      this.el.inputImportFolder.value = '';
      this.el.inputImportFolder.click();
    });

    this.el.inputImportFolder.addEventListener('change', async (e) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;
      await this.scanAndShowFolderImport(files);
    });

    this.el.assetSearch.addEventListener('input', (e) => {
      this.assetSearchQuery = e.target.value.trim().toLowerCase();
      this.renderAssets();
    });

    this.el.assetTypeFilter.addEventListener('change', (e) => {
      this.assetTypeFilter = e.target.value;
      this.renderAssets();
    });

    this.el.assetSortSelect.addEventListener('change', (e) => {
      this.assetSort = e.target.value;
      this.renderAssets();
    });

    this.el.btnAssetViewGrid.addEventListener('click', () => {
      this.assetViewMode = 'grid';
      this.el.btnAssetViewGrid.classList.add('active-toggle');
      this.el.btnAssetViewList.classList.remove('active-toggle');
      this.renderAssets();
    });

    this.el.btnAssetViewList.addEventListener('click', () => {
      this.assetViewMode = 'list';
      this.el.btnAssetViewList.classList.add('active-toggle');
      this.el.btnAssetViewGrid.classList.remove('active-toggle');
      this.renderAssets();
    });

    document.querySelectorAll('#asset-categories .cat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document
          .querySelectorAll('#asset-categories .cat-btn')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.renderAssets();
      });
    });

    const triggerSelfTests = async () => {
      this.openBottomTab('console');
      this.el.selfTestSummary.textContent = 'SELF-TEST: Đang chạy...';
      this.el.selfTestSummary.style.color = 'var(--cyan)';
      this.el.selfTestResults.innerHTML = '';
      const report = await this.runSelfTests();
      this.renderSelfTestReport(report);
    };

    this.el.btnRunSelfTest.addEventListener('click', triggerSelfTests);
    this.el.btnBottomSelfTest.addEventListener('click', triggerSelfTests);

    this.el.btnCloseSelfTest.addEventListener('click', () => {
      this.el.bottomDock.classList.add('collapsed');
      this.el.btnToggleBottom.textContent = '▴';
      setTimeout(() => this.viewport.resize(), 20);
    });
  }

  _bindViewportControls() {
    let gridOn = true;
    let axisOn = true;
    let fullOn = false;

    this.el.btnFocusObject.addEventListener('click', () => {
      this.viewport.focusSelection();
    });

    this.el.btnToggleGrid.addEventListener('click', () => {
      gridOn = !gridOn;
      this.viewport.setGridVisible(gridOn);
      this.el.btnToggleGrid.classList.toggle('active-toggle', gridOn);
    });

    this.el.btnToggleAxis.addEventListener('click', () => {
      axisOn = !axisOn;
      this.viewport.setAxesVisible(axisOn);
      this.el.btnToggleAxis.classList.toggle('active-toggle', axisOn);
    });

    this.el.btnFullscreenViewport.addEventListener('click', () => {
      fullOn = !fullOn;
      this.el.centerStack.classList.toggle('viewport-fullscreen', fullOn);
      this.el.btnFullscreenViewport.classList.toggle('active-toggle', fullOn);
      setTimeout(() => this.viewport.resize(), 20);
    });

    this.el.cameraSelect.addEventListener('change', (e) => {
      this.viewport.setCameraPreset(e.target.value);
    });

    this.el.shadingSelect.addEventListener('change', (e) => {
      this.viewport.setShadingMode(e.target.value);
    });

    this.el.btnInspectorLock.addEventListener('click', () => {
      this.transformLocked = !this.transformLocked;
      this.el.btnInspectorLock.classList.toggle('active-toggle', this.transformLocked);
      this.renderInspector();
    });

    this.el.inspectorNameHeader.addEventListener('change', () => {
      const id = this.worldState.getSelectedObjectId();
      if (!id) return;
      try {
        this.commandManager.execute(
          new UpdateObjectCommand({
            objectId: id,
            patch: { name: this.el.inspectorNameHeader.value },
          })
        );
      } catch (err) {
        this.showToast(err.message, true);
        this.renderInspector();
      }
    });

    document.querySelectorAll('#inspector-tabs .inspector-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        if (tab.disabled) return;
        document
          .querySelectorAll('#inspector-tabs .inspector-tab')
          .forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        this.inspectorTab = tab.dataset.tab || 'all';
        this.renderInspector();
      });
    });
  }

  _updateAxisGizmo(cameraQuat) {
    if (!this.el.axisSvg) return;
    const key = `${cameraQuat.x.toFixed(3)},${cameraQuat.y.toFixed(3)},${cameraQuat.z.toFixed(3)},${cameraQuat.w.toFixed(3)}`;
    if (key === this._lastCamQuatKey) return;
    this._lastCamQuatKey = key;

    const inv = cameraQuat.clone().invert();
    const axes = [
      { label: 'X', vec: new THREE.Vector3(1, 0, 0), color: 'var(--axis-x)' },
      { label: 'Y', vec: new THREE.Vector3(0, 1, 0), color: 'var(--axis-y)' },
      { label: 'Z', vec: new THREE.Vector3(0, 0, 1), color: 'var(--axis-z)' },
    ];
    for (const a of axes) {
      a.vec.applyQuaternion(inv);
    }
    axes.sort((a, b) => a.vec.z - b.vec.z);

    const len = 22;
    this.el.axisSvg.innerHTML = axes
      .map((a) => {
        const x2 = (a.vec.x * len).toFixed(1);
        const y2 = (-a.vec.y * len).toFixed(1);
        const lx = (a.vec.x * (len + 7)).toFixed(1);
        const ly = (-a.vec.y * (len + 7) + 3).toFixed(1);
        return `<line x1="0" y1="0" x2="${x2}" y2="${y2}" stroke="${a.color}" stroke-width="2" stroke-linecap="round"/><text x="${lx}" y="${ly}" fill="${a.color}" font-size="9" font-weight="700" text-anchor="middle">${a.label}</text>`;
      })
      .join('');
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        this.commandManager.undo();
      } else if (
        (ctrl && e.key.toLowerCase() === 'y') ||
        (ctrl && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        this.commandManager.redo();
      } else if (ctrl && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        this.copySelection();
      } else if (ctrl && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        this.pasteSelection();
      } else if (!ctrl && e.key.toLowerCase() === 'q') {
        this._setGizmoUi('select');
      } else if (!ctrl && e.key.toLowerCase() === 'w') {
        this._setGizmoUi('translate');
      } else if (!ctrl && e.key.toLowerCase() === 'e') {
        this._setGizmoUi('rotate');
      } else if (!ctrl && e.key.toLowerCase() === 'r') {
        this._setGizmoUi('scale');
      } else if (!ctrl && e.key.toLowerCase() === 'f') {
        this.viewport.focusSelection();
      } else if (e.key === 'Delete') {
        const selection = this.worldState.getSelection();
        if (selection.length > 1) {
          this.requestDeleteMultiple(selection);
        } else if (selection.length === 1) {
          this.requestDeleteObject(selection[0]);
        }
      }
    });
  }

  _bindHierarchySearchAndDrop() {
    this.el.hierarchySearch.addEventListener('input', (e) => {
      this.searchQuery = e.target.value.trim().toLowerCase();
      this.renderHierarchy();
    });

    this.el.filterType.addEventListener('change', (e) => {
      this.filterType = e.target.value;
      this.renderHierarchy();
    });

    this.el.filterZone.addEventListener('change', (e) => {
      this.filterZone = e.target.value;
      this.renderHierarchy();
    });

    this.el.filterAsset.addEventListener('change', (e) => {
      this.filterAsset = e.target.value;
      this.renderHierarchy();
    });

    this.el.zoneActiveSelect.addEventListener('change', (e) => {
      this.worldState.setActiveZoneId(e.target.value);
    });

    this.el.btnAddZone.addEventListener('click', () => {
      const created = this.commandManager.execute(new CreateZoneCommand());
      this.showToast(`Đã tạo ${created.name} (${created.zoneId}).`);
    });

    this.el.btnEditZone.addEventListener('click', () => {
      this.openEditZoneModal(this.worldState.getActiveZoneId());
    });

    this.el.btnDupZone.addEventListener('click', () => {
      try {
        const dup = this.commandManager.execute(
          new DuplicateZoneCommand({ zoneId: this.worldState.getActiveZoneId() })
        );
        this.showToast(`Đã nhân bản thành ${dup.name} (${dup.zoneId}).`);
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    this.el.btnDelZone.addEventListener('click', () => {
      this.requestDeleteZone(this.worldState.getActiveZoneId());
    });

    const dz = this.el.rootDropzone;
    dz.addEventListener('dragover', (e) => {
      if (!this._draggedObjectId) return;
      e.preventDefault();
      dz.classList.add('drag-over');
    });
    dz.addEventListener('dragleave', () => {
      dz.classList.remove('drag-over');
    });
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      const draggedId = this._draggedObjectId;
      this._draggedObjectId = null;
      if (!draggedId) return;
      try {
        this.commandManager.execute(
          new ReparentObjectCommand({ objectId: draggedId, newParentId: null })
        );
      } catch (err) {
        this.showToast(err.message, true);
      }
    });
  }

  _bindContextMenu() {
    const closeMenu = () => {
      this.el.contextMenu.classList.remove('open');
      this._ctxTargetObjectId = null;
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('blur', closeMenu);

    this.el.ctxDuplicate.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      this.commandManager.execute(new DuplicateObjectCommand({ objectId: id }));
    });

    this.el.ctxRename.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      this.worldState.setSelection([id]);
      const input = document.getElementById('inspector-name') || this.el.inspectorNameHeader;
      if (input) {
        input.focus();
        input.select();
      }
    });

    this.el.ctxDelete.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      this.requestDeleteObject(id);
    });
  }

  _bindBottomTabs() {
    document.querySelectorAll('.bottom-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.openBottomTab(btn.dataset.bottomTab);
      });
    });

    this.el.btnToggleBottom.addEventListener('click', () => {
      const collapsed = this.el.bottomDock.classList.toggle('collapsed');
      this.el.btnToggleBottom.textContent = collapsed ? '▴' : '▾';
      setTimeout(() => this.viewport.resize(), 20);
    });
  }

  openBottomTab(tabName) {
    this.el.bottomDock.classList.remove('collapsed');
    this.el.btnToggleBottom.textContent = '▾';
    document.querySelectorAll('.bottom-tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.bottomTab === tabName);
    });
    document.querySelectorAll('.bottom-pane').forEach((p) => {
      p.classList.toggle('active', p.id === `bottom-pane-${tabName}`);
    });
    if (tabName === 'problems') this.renderProblems();
    if (tabName === 'performance') this.renderPerformance();
    setTimeout(() => this.viewport.resize(), 20);
  }

  _setupAssetObserver() {
    if (typeof IntersectionObserver === 'undefined') {
      this._assetObserver = null;
      return;
    }
    this._assetObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const card = entry.target;
          const assetId = card.dataset.assetId;
          const asset = this.worldState.getAsset(assetId);
          if (!asset) continue;
          this._assetObserver.unobserve(card);

          this.thumbnailManager.enqueue(asset, (dataUrl) => {
            const img = card.querySelector('.asset-thumb-img');
            const fallback = card.querySelector('.asset-thumb-placeholder');
            if (img && fallback) {
              img.src = dataUrl;
              img.style.display = 'block';
              fallback.style.display = 'none';
            }
          });
        }
      },
      { root: this.el.assetList, threshold: 0.1 }
    );
  }

  _startPerfMonitor() {
    setInterval(() => {
      const now = performance.now();
      const dt = (now - this._fpsLastTime) / 1000;
      if (dt > 0) {
        this._currentFps = Math.round(this._fpsFrames / dt);
      }
      this._fpsFrames = 0;
      this._fpsLastTime = now;
      if (
        !this.el.bottomDock.classList.contains('collapsed') &&
        document.getElementById('bottom-pane-performance')?.classList.contains('active')
      ) {
        this.renderPerformance();
      }
    }, 1000);
  }

  logConsole(level, text) {
    if (!this.el.consoleLogList) return;
    const line = document.createElement('div');
    line.className = 'test-row';
    const tag = document.createElement('span');
    tag.className = `test-status ${level === 'error' ? 'fail' : 'pass'}`;
    tag.textContent = level.toUpperCase();
    const msg = document.createElement('span');
    msg.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
    line.append(tag, msg);
    this.el.consoleLogList.prepend(line);
  }

  async importAssetFromFiles(files, { targetAssetId = null, silentModal = false } = {}) {
    const fileList = Array.from(files || []);
    if (fileList.length === 0) {
      return { ok: false, error: 'Không có file nào được chọn.' };
    }

    const mainFile =
      fileList.find((f) => /\.glb$/i.test(f.name)) ||
      fileList.find((f) => /\.gltf$/i.test(f.name));
    const displayName = mainFile ? mainFile.name : fileList[0].name;
    const assetId = targetAssetId || this.worldState.generateAssetId();

    try {
      const loadedInfo = await this.viewport.importFilesAsAsset(assetId, fileList);
      try {
        await saveAssetBundleToIDB({
          assetId,
          mainFileName: loadedInfo.mainFileName,
          files: fileList,
        });
      } catch (idbErr) {
        console.warn('[UI] Không thể lưu asset vào IndexedDB:', idbErr);
      }

      if (!targetAssetId) {
        const existingNames = new Set(
          this.worldState.getAssets().map((a) => a.name)
        );
        const baseName = stripExtension(loadedInfo.mainFileName) || 'asset';
        const uniqueName = generateUniqueAssetName(baseName, existingNames);
        this.commandManager.execute(
          new AddAssetCommand({
            assetId,
            name: uniqueName,
            path: loadedInfo.mainFileName,
          })
        );
        this.selectedAssetId = assetId;
        this.renderAssets();
        this.showToast(
          `Đã import "${uniqueName}" (${loadedInfo.meshCount} mesh, ${loadedInfo.vertexCount} vertices).`
        );
      } else {
        this.viewport.markAssetUsePlaceholder(assetId, false);
        this.showToast(`Đã khôi phục file cho Asset "${assetId}".`);
      }

      return { ok: true, assetId, ...loadedInfo };
    } catch (err) {
      const message = err?.message || `Lỗi tải "${displayName}".`;
      this.showToast(message, true);
      if (!silentModal) {
        this.openModal({
          title: `Import thất bại: "${displayName}"`,
          bodyHtml: `Không thể load model <strong>${this._escape(displayName)}</strong>.<br/><br/><span style="color:var(--danger);">${this._escape(message)}</span><br/><br/>Asset <strong>không</strong> được thêm vào Library. Nếu import file <code>.gltf</code>, hãy chọn cùng lúc <code>.gltf</code> + <code>.bin</code> + texture.`,
          actions: [
            {
              label: 'Đóng',
              className: 'primary',
              onClick: () => this.closeModal(),
            },
          ],
        });
      }
      return { ok: false, error: message };
    }
  }

  async scanFolderForImport(files, { onProgress = null } = {}) {
    const existingNames = this.worldState.getAssets().map((a) => a.name);
    return scanFolderForAssets(files, {
      existingAssetNames: existingNames,
      onProgress: (done, total, fileName) => {
        this.showToast(`Đang quét ${done}/${total}: ${fileName}`);
        if (onProgress) onProgress(done, total, fileName);
      },
    });
  }

  async commitFolderAssets(selectedOkAssets) {
    if (!selectedOkAssets || selectedOkAssets.length === 0) {
      return { importedAssetIds: [], savedSharedResourceKeys: [] };
    }

    const descriptors = [];
    const existingNames = new Set(this.worldState.getAssets().map((a) => a.name));

    for (const item of selectedOkAssets) {
      const uniqueName = generateUniqueAssetName(item.name, existingNames);
      descriptors.push({
        assetId: '',
        name: uniqueName,
        path: item.path,
        mainFileName: item.mainEntry.baseName,
        mainPath: item.path,
        mainFile: item.mainEntry.file,
        mainEntry: item.mainEntry,
        dependencies: item.dependencies || [],
      });
    }

    const allocatedIds = new Set(this.worldState.getAssets().map((a) => a.assetId));
    let seq = allocatedIds.size + 1;
    for (const desc of descriptors) {
      while (allocatedIds.has(`asset_${String(seq).padStart(4, '0')}`)) {
        seq += 1;
      }
      desc.assetId = `asset_${String(seq).padStart(4, '0')}`;
      allocatedIds.add(desc.assetId);
    }

    let idbResult = { savedAssetCount: 0, savedSharedResourceKeys: [] };
    try {
      idbResult = await saveFolderAssetsToIDB(descriptors);
    } catch (err) {
      console.warn('[UI] Không thể lưu folder assets vào IndexedDB:', err);
    }

    const importedAssetIds = [];
    runWorldTransaction(this.worldState, () => {
      for (const desc of descriptors) {
        this.viewport.registerLazyFolderAssetBundle(desc.assetId, desc);
        this.commandManager.execute(
          new AddAssetCommand({
            assetId: desc.assetId,
            name: desc.name,
            path: desc.path,
          })
        );
        importedAssetIds.push(desc.assetId);
      }
    });

    if (importedAssetIds.length > 0) {
      this.selectedAssetId = importedAssetIds[0];
    }
    this.renderAssets();
    this.showToast(
      `Đã thêm ${importedAssetIds.length} Asset (Chưa nạp) vào Library (${idbResult.savedSharedResourceKeys.length} tài nguyên chia sẻ).`
    );
    return {
      importedAssetIds,
      savedSharedResourceKeys: idbResult.savedSharedResourceKeys,
    };
  }

  async scanAndShowFolderImport(files) {
    const report = await this.scanFolderForImport(files);

    if (report.totalModels === 0) {
      this.openModal({
        title: 'Kết quả quét thư mục',
        bodyHtml: `Không tìm thấy file <code>.gltf</code> hoặc <code>.glb</code> nào hợp lệ.<br/>Số file bị bỏ qua (FBX/OBJ): <strong>${report.ignoredCount}</strong>.`,
        actions: [
          {
            label: 'Đóng',
            className: 'primary',
            onClick: () => this.closeModal(),
          },
        ],
      });
      return report;
    }

    const missingHtml =
      report.missingAssets.length === 0
        ? '<div style="color:var(--success);font-size:12px;">Không có Asset thiếu file.</div>'
        : `<div class="scan-list">${report.missingAssets
            .map(
              (m) =>
                `<div class="scan-item"><div><strong>${this._escape(m.name)}</strong> <span style="color:var(--text-muted)">(${this._escape(m.path)})</span><div style="color:var(--danger);">${m.missingItems.map((x) => this._escape(x)).join('; ')}</div></div></div>`
            )
            .join('')}</div>`;

    const okHtml =
      report.okAssets.length === 0
        ? '<div style="color:var(--warning);font-size:12px;">Không có Asset OK nào để import.</div>'
        : `<div class="scan-list" id="scan-ok-list">${report.okAssets
            .map(
              (ok, idx) =>
                `<label class="scan-item" style="cursor:pointer;"><input type="checkbox" class="scan-ok-check" data-idx="${idx}" checked style="width:auto;" /><div><strong>${this._escape(ok.name)}</strong> <span style="color:var(--text-muted)">(${this._escape(ok.path)})</span>${
                  ok.warnings.length > 0
                    ? `<div style="color:var(--warning);">${ok.warnings.map((w) => this._escape(w)).join('; ')}</div>`
                    : ''
                }</div></label>`
            )
            .join('')}</div>`;

    const actions = [];
    if (report.okAssets.length > 0) {
      actions.push({
        label: `Import tất cả Asset OK (${report.okAssets.length})`,
        className: 'primary',
        onClick: async () => {
          this.closeModal();
          await this.commitFolderAssets(report.okAssets);
        },
      });
      actions.push({
        label: 'Import các Asset đã chọn',
        onClick: async () => {
          const checks = Array.from(
            document.querySelectorAll('#scan-ok-list .scan-ok-check:checked')
          );
          const chosen = checks.map((c) => report.okAssets[Number(c.dataset.idx)]);
          this.closeModal();
          await this.commitFolderAssets(chosen);
        },
      });
    }
    actions.push({
      label: 'Hủy',
      onClick: () => this.closeModal(),
    });

    this.openModal({
      title: 'Kết quả quét thư mục Asset',
      bodyHtml: `
        <div class="scan-summary-grid">
          <div class="scan-stat">Tổng .gltf/.glb tìm thấy: <strong>${report.totalModels}</strong></div>
          <div class="scan-stat">Asset OK: <strong style="color:var(--success)">${report.okAssets.length}</strong></div>
          <div class="scan-stat">Asset thiếu file / lỗi: <strong style="color:var(--danger)">${report.missingAssets.length}</strong></div>
          <div class="scan-stat">File bị bỏ qua (FBX/OBJ): <strong>${report.ignoredCount}</strong></div>
        </div>
        <div style="font-weight:600;margin-top:6px;">Asset OK (chọn để import — trạng thái Chưa nạp):</div>
        ${okHtml}
        <div style="font-weight:600;margin-top:10px;">Asset thiếu file / lỗi:</div>
        ${missingHtml}
      `,
      actions,
    });

    return report;
  }

  groupSelection() {
    const selection = this.worldState.getSelection();
    if (selection.length === 0) return;
    try {
      const grp = this.commandManager.execute(
        new GroupObjectsCommand({ objectIds: selection })
      );
      this.showToast(`Đã gom vào ${grp.name}.`);
    } catch (err) {
      this.showToast(err.message, true);
    }
  }

  ungroupSelection() {
    const selection = this.worldState.getSelection();
    if (selection.length !== 1) return;
    try {
      this.commandManager.execute(
        new UngroupObjectCommand({ groupId: selection[0] })
      );
      this.showToast('Đã Ungroup.');
    } catch (err) {
      this.showToast(err.message, true);
    }
  }

  copySelection() {
    const selection = this.worldState.getSelection();
    if (selection.length === 0) return;
    const picked = new Map();
    for (const id of selection) {
      const root = this.worldState.getObject(id);
      if (!root) continue;
      picked.set(root.objectId, root);
      for (const desc of this.worldState.getDescendants(id)) {
        picked.set(desc.objectId, desc);
      }
    }
    this.clipboard = [...picked.values()];
    this.showToast(`Đã copy ${this.clipboard.length} mục vào clipboard.`);
  }

  pasteSelection(targetZoneId = null) {
    if (!this.clipboard || this.clipboard.length === 0) return;
    try {
      const pasted = this.commandManager.execute(
        new PasteObjectsCommand({
          snapshots: this.clipboard,
          targetZoneId: targetZoneId || this.worldState.getActiveZoneId(),
        })
      );
      this.showToast(`Đã dán ${pasted.length} mục vào Zone.`);
    } catch (err) {
      this.showToast(err.message, true);
    }
  }

  requestDeleteMultiple(objectIds) {
    this.openModal({
      title: `Xóa ${objectIds.length} Object đang chọn`,
      bodyHtml: `Bạn có chắc muốn xóa <strong>${objectIds.length}</strong> Object/Group đã chọn (bao gồm Children của chúng)?`,
      actions: [
        {
          label: 'Xóa tất cả',
          className: 'danger',
          onClick: () => {
            this.closeModal();
            this.commandManager.execute(
              new DeleteObjectsCommand({ objectIds, mode: 'delete-subtree' })
            );
          },
        },
        {
          label: 'Hủy',
          onClick: () => this.closeModal(),
        },
      ],
    });
  }

  requestDeleteZone(zoneId) {
    const zones = this.worldState.getZones();
    if (zones.length <= 1) {
      this.showToast('Không thể xóa Zone cuối cùng của World.', true);
      return;
    }
    const zone = this.worldState.getZone(zoneId);
    if (!zone) return;

    const objs = this.worldState.getObjectsInZone(zoneId);
    const lights = this.worldState.getLightsInZone(zoneId);
    const spawns = this.worldState.getSpawnPointsInZone(zoneId);
    const triggers = this.worldState.getTriggersInZone(zoneId);
    const terrains = this.worldState.getTerrainsInZone(zoneId);
    const totalEntities =
      objs.length + lights.length + spawns.length + triggers.length + terrains.length;

    if (totalEntities === 0) {
      this.openModal({
        title: `Xóa "${zone.name}"`,
        bodyHtml: `Zone <strong>${this._escape(zone.name)}</strong> đang trống. Bạn có muốn xóa Zone này không?`,
        actions: [
          {
            label: 'Xóa Zone',
            className: 'danger',
            onClick: () => {
              this.closeModal();
              this.commandManager.execute(
                new DeleteZoneCommand({ zoneId, mode: 'delete-objects' })
              );
            },
          },
          { label: 'Hủy', onClick: () => this.closeModal() },
        ],
      });
      return;
    }

    const otherZones = zones.filter((z) => z.zoneId !== zoneId);
    const zoneOpts = otherZones
      .map(
        (z) =>
          `<option value="${this._escape(z.zoneId)}">${this._escape(z.name)} (${this._escape(z.zoneId)})</option>`
      )
      .join('');
    const listItems = [
      ...objs.map(
        (o) =>
          `<div class="scan-item"><span>${this._escape(o.name)}</span> <span style="color:var(--text-faint)">(${this._escape(o.objectId)} • ${o.type})</span></div>`
      ),
      ...spawns.map(
        (s) =>
          `<div class="scan-item"><span>${this._escape(s.name)}</span> <span style="color:var(--text-faint)">(${this._escape(s.spawnId)} • Spawn Point)</span></div>`
      ),
      ...lights.map(
        (l) =>
          `<div class="scan-item"><span>${this._escape(l.name)}</span> <span style="color:var(--text-faint)">(${this._escape(l.lightId)} • Light:${l.kind})</span></div>`
      ),
      ...triggers.map(
        (t) =>
          `<div class="scan-item"><span>${this._escape(t.name)}</span> <span style="color:var(--text-faint)">(${this._escape(t.triggerId)} • Trigger)</span></div>`
      ),
      ...terrains.map(
        (tr) =>
          `<div class="scan-item"><span>${this._escape(tr.name)}</span> <span style="color:var(--text-faint)">(${this._escape(tr.terrainId)} • Terrain)</span></div>`
      ),
    ];
    const listHtml = listItems.join('');

    this.openModal({
      title: `Xóa "${zone.name}" (${objs.length} Object, ${spawns.length} Spawn, ${lights.length} Light, ${triggers.length} Trigger, ${terrains.length} Terrain)`,
      bodyHtml: `
        <div>Danh sách thành phần bên trong Zone <strong>${this._escape(zone.name)}</strong>:</div>
        <div class="scan-list">${listHtml}</div>
        <div style="margin-top:10px;">
          <label class="field-label">Zone đích nếu chọn chuyển sang Zone khác:</label>
          <select id="modal-target-zone">${zoneOpts}</select>
        </div>
      `,
      actions: [
        {
          label: 'Chuyển Object sang Zone khác',
          className: 'primary',
          onClick: () => {
            const targetZoneId =
              document.getElementById('modal-target-zone')?.value ||
              otherZones[0].zoneId;
            this.closeModal();
            this.commandManager.execute(
              new DeleteZoneCommand({ zoneId, mode: 'move-objects', targetZoneId })
            );
          },
        },
        {
          label: 'Xóa Object cùng Zone',
          className: 'danger',
          onClick: () => {
            this.closeModal();
            this.commandManager.execute(
              new DeleteZoneCommand({ zoneId, mode: 'delete-objects' })
            );
          },
        },
        { label: 'Hủy', onClick: () => this.closeModal() },
      ],
    });
  }

  openEditZoneModal(zoneId) {
    const zone = this.worldState.getZone(zoneId);
    if (!zone) return;

    this.openModal({
      title: `Chỉnh sửa Zone: ${zone.name} (${zone.zoneId})`,
      bodyHtml: `
        <div class="field-row">
          <label class="field-label">Tên Zone</label>
          <input id="modal-zone-name" type="text" value="${this._escape(zone.name)}" />
        </div>
        <div class="field-row">
          <label class="field-label">Bounds Min (X, Y, Z)</label>
          <div class="form-grid-3">
            <input id="modal-zmin-x" type="number" value="${zone.bounds.min[0]}" />
            <input id="modal-zmin-y" type="number" value="${zone.bounds.min[1]}" />
            <input id="modal-zmin-z" type="number" value="${zone.bounds.min[2]}" />
          </div>
        </div>
        <div class="field-row">
          <label class="field-label">Bounds Max (X, Y, Z)</label>
          <div class="form-grid-3">
            <input id="modal-zmax-x" type="number" value="${zone.bounds.max[0]}" />
            <input id="modal-zmax-y" type="number" value="${zone.bounds.max[1]}" />
            <input id="modal-zmax-z" type="number" value="${zone.bounds.max[2]}" />
          </div>
        </div>
      `,
      actions: [
        {
          label: 'Lưu Zone',
          className: 'primary',
          onClick: () => {
            const name = document.getElementById('modal-zone-name').value;
            const bounds = {
              min: [
                Number(document.getElementById('modal-zmin-x').value),
                Number(document.getElementById('modal-zmin-y').value),
                Number(document.getElementById('modal-zmin-z').value),
              ],
              max: [
                Number(document.getElementById('modal-zmax-x').value),
                Number(document.getElementById('modal-zmax-y').value),
                Number(document.getElementById('modal-zmax-z').value),
              ],
            };
            try {
              this.commandManager.execute(
                new UpdateZoneCommand({ zoneId, patch: { name, bounds } })
              );
              this.closeModal();
              this.showToast(`Đã cập nhật ${name}.`);
            } catch (err) {
              this.showToast(err.message, true);
            }
          },
        },
        { label: 'Hủy', onClick: () => this.closeModal() },
      ],
    });
  }

  openArrayPlacementModal() {
    const assets = this.worldState.getAssets();
    if (assets.length === 0) {
      this.showToast('Chưa có Asset nào trong Library.', true);
      return;
    }
    const defaultAsset =
      this.selectedAssetId || assets[0].assetId;
    const assetOpts = assets
      .map(
        (a) =>
          `<option value="${this._escape(a.assetId)}" ${
            a.assetId === defaultAsset ? 'selected' : ''
          }>${this._escape(a.name)} (${this._escape(a.assetId)})</option>`
      )
      .join('');

    this.openModal({
      title: 'Array Placement',
      bodyHtml: `
        <div class="field-row">
          <label class="field-label">Asset</label>
          <select id="modal-arr-asset">${assetOpts}</select>
        </div>
        <div class="form-grid-3 field-row">
          <div>
            <label class="field-label">Số lượng (N)</label>
            <input id="modal-arr-count" type="number" min="1" max="1000" value="5" />
          </div>
          <div>
            <label class="field-label">Khoảng cách X</label>
            <input id="modal-arr-sx" type="number" step="0.5" value="3" />
          </div>
          <div>
            <label class="field-label">Khoảng cách Z</label>
            <input id="modal-arr-sz" type="number" step="0.5" value="0" />
          </div>
        </div>
        <div class="field-row">
          <label class="field-label">Vị trí gốc (X, Y, Z)</label>
          <div class="form-grid-3">
            <input id="modal-arr-bx" type="number" step="0.5" value="0" />
            <input id="modal-arr-by" type="number" step="0.5" value="0" />
            <input id="modal-arr-bz" type="number" step="0.5" value="0" />
          </div>
        </div>
      `,
      actions: [
        {
          label: 'Tạo Array',
          className: 'primary',
          onClick: () => {
            const assetId = document.getElementById('modal-arr-asset').value;
            const count = Number(document.getElementById('modal-arr-count').value);
            const spacingX = Number(document.getElementById('modal-arr-sx').value);
            const spacingZ = Number(document.getElementById('modal-arr-sz').value);
            const basePosition = [
              Number(document.getElementById('modal-arr-bx').value),
              Number(document.getElementById('modal-arr-by').value),
              Number(document.getElementById('modal-arr-bz').value),
            ];
            try {
              this.commandManager.execute(
                new ArrayPlacementCommand({
                  assetId,
                  zoneId: this.worldState.getActiveZoneId(),
                  count,
                  spacingX,
                  spacingZ,
                  basePosition,
                })
              );
              this.closeModal();
              this.showToast(`Đã tạo ${count} Instance bằng Array Placement.`);
            } catch (err) {
              this.showToast(err.message, true);
            }
          },
        },
        { label: 'Hủy', onClick: () => this.closeModal() },
      ],
    });
  }

  requestDeleteObject(objectId) {
    const obj = this.worldState.getObject(objectId);
    if (!obj) return;
    const children = this.worldState.getChildren(objectId);

    if (children.length === 0) {
      this.commandManager.execute(
        new DeleteObjectsCommand({ objectId, mode: 'delete-subtree' })
      );
      return;
    }

    this.openModal({
      title: `Xóa "${obj.name}" có ${children.length} Children`,
      bodyHtml: `Object <strong>${this._escape(obj.name)}</strong> đang có <strong>${children.length}</strong> Object con trực tiếp. Bạn muốn xử lý Children như thế nào?`,
      actions: [
        {
          label: 'Xóa cả Children',
          className: 'danger',
          onClick: () => {
            this.closeModal();
            this.commandManager.execute(
              new DeleteObjectsCommand({ objectId, mode: 'delete-subtree' })
            );
          },
        },
        {
          label: 'Giữ Children chuyển lên Root',
          className: 'primary',
          onClick: () => {
            this.closeModal();
            this.commandManager.execute(
              new DeleteObjectsCommand({ objectId, mode: 'keep-children' })
            );
          },
        },
        {
          label: 'Hủy',
          onClick: () => this.closeModal(),
        },
      ],
    });
  }

  requestRemoveAsset(assetId) {
    const asset = this.worldState.getAsset(assetId);
    if (!asset) return;
    const instances = this.worldState.getInstancesByAsset(assetId);
    const usageCount = instances.length;
    const supportsPhysical = isPhysicalDeleteSupported();

    const refListHtml =
      usageCount === 0
        ? '<div style="color:var(--success);font-size:12px;">Hiện không có Instance nào đang sử dụng Asset này.</div>'
        : `<div class="scan-list">${instances
            .map(
              (o) =>
                `<div class="scan-item"><span>${this._escape(o.name)}</span> <span class="tree-meta">(${this._escape(o.objectId)})</span></div>`
            )
            .join('')}</div>`;

    const actions = [];

    if (usageCount > 0) {
      // Level A: Remove from World only (keep Asset in Library)
      actions.push({
        label: `Remove from World (${usageCount})`,
        onClick: () => {
          this.closeModal();
          this.commandManager.execute(
            new RemoveAssetInstancesCommand({ assetId })
          );
          this.showToast(
            `Mức A: Đã gỡ ${usageCount} Instance khỏi World (Asset vẫn giữ trong Library).`
          );
        },
      });
      // Level B + A combined (also preserves Test 7 exact button label)
      actions.push({
        label: 'Remove All Instances',
        className: 'danger',
        onClick: () => {
          this.closeModal();
          this.commandManager.execute(
            new RemoveAssetCommand({ assetId, removeInstances: true })
          );
          this.thumbnailManager.removeFromCache(assetId);
          this.showToast(
            `Mức A+B: Đã xóa ${usageCount} Instance và gỡ Asset "${asset.name}" khỏi Library.`
          );
        },
      });
    } else {
      // Level B: Remove from Asset Library (0 instances)
      actions.push({
        label: 'Remove from Library',
        className: 'danger',
        onClick: () => {
          this.closeModal();
          this.commandManager.execute(
            new RemoveAssetCommand({ assetId, removeInstances: false })
          );
          this.thumbnailManager.removeFromCache(assetId);
          this.showToast(`Mức B: Đã gỡ Asset "${asset.name}" khỏi Library.`);
        },
      });
    }

    // Level C: Optional Delete Physical File (ONLY shown when File System Access API is supported)
    if (supportsPhysical) {
      actions.push({
        label: this._grantedDirHandle
          ? 'Delete Physical File (Level C)'
          : 'Cấp quyền thư mục (Level C)',
        className: 'danger',
        onClick: async () => {
          if (!this._grantedDirHandle) {
            try {
              this._grantedDirHandle = await window.showDirectoryPicker({
                mode: 'readwrite',
              });
              this.showToast('Đã cấp quyền thư mục. Bấm lại để xóa file vật lý.');
              this.requestRemoveAsset(assetId);
            } catch {
              this.showToast('Chưa cấp quyền thư mục.', true);
            }
            return;
          }
          // Step 1 of 2-step confirmation
          this.openModal({
            title: `CẢNH BÁO MỨC C (Bước 1/2): Xóa file vật lý "${asset.path}"`,
            bodyHtml: `File <code>${this._escape(asset.path)}</code> sẽ bị <strong>XÓA VĨNH VIỄN khỏi ổ đĩa</strong>.<br/>Số Instance đang tham chiếu: <strong>${usageCount}</strong>${refListHtml}`,
            actions: [
              {
                label: 'Tiếp tục xác nhận (Bước 2/2)',
                className: 'danger',
                onClick: () => {
                  // Step 2 of 2-step confirmation
                  this.openModal({
                    title: `XÁC NHẬN LẦN CUỐI (Bước 2/2): Xóa "${asset.path}"?`,
                    bodyHtml: `Hành động này không thể hoàn tác bằng Ctrl+Z. Xác nhận xóa file vật lý <code>${this._escape(asset.path)}</code>?`,
                    actions: [
                      {
                        label: 'XÓA FILE VẬT LÝ',
                        className: 'danger',
                        onClick: async () => {
                          this.closeModal();
                          try {
                            await deletePhysicalFileFromDirectoryHandle(
                              this._grantedDirHandle,
                              asset.path
                            );
                            if (usageCount > 0) {
                              this.commandManager.execute(
                                new RemoveAssetCommand({
                                  assetId,
                                  removeInstances: true,
                                })
                              );
                            } else {
                              this.commandManager.execute(
                                new RemoveAssetCommand({
                                  assetId,
                                  removeInstances: false,
                                })
                              );
                            }
                            this.thumbnailManager.removeFromCache(assetId);
                            this.showToast(`Đã xóa file vật lý "${asset.path}".`);
                          } catch (err) {
                            this.showToast(
                              `Không thể xóa file vật lý: ${err.message}`,
                              true
                            );
                          }
                        },
                      },
                      { label: 'Hủy', onClick: () => this.closeModal() },
                    ],
                  });
                },
              },
              { label: 'Hủy', onClick: () => this.closeModal() },
            ],
          });
        },
      });
    }

    actions.push({
      label: 'Cancel',
      onClick: () => this.closeModal(),
    });

    this.openModal({
      title:
        usageCount > 0
          ? `Xóa Asset "${asset.name}" (đang dùng bởi ${usageCount} Instance)`
          : `Gỡ Asset "${asset.name}"`,
      bodyHtml: `
        <div>Chọn mức độ xóa (độc lập nhau — xóa Instance không tự động xóa Asset hay file):</div>
        <div style="margin-top:8px;"><strong>Danh sách tham chiếu (${usageCount}):</strong></div>
        ${refListHtml}
      `,
      actions,
    });
  }

  showValidationErrorsModal(title, errors) {
    const items = errors
      .map((err) => `<li>${this._escape(err)}</li>`)
      .join('');
    this.openModal({
      title,
      bodyHtml: `Phát hiện lỗi toàn vẹn dữ liệu trong WorldState:<ul class="error-list">${items}</ul>`,
      actions: [
        {
          label: 'Đóng',
          className: 'primary',
          onClick: () => this.closeModal(),
        },
      ],
    });
  }

  openModal({ title, bodyHtml, actions }) {
    this.el.modalTitle.textContent = title;
    this.el.modalBody.innerHTML = bodyHtml;
    this.el.modalActions.innerHTML = '';
    for (const act of actions) {
      const btn = document.createElement('button');
      btn.textContent = act.label;
      if (act.className) btn.className = act.className;
      btn.addEventListener('click', act.onClick);
      this.el.modalActions.appendChild(btn);
    }
    this.el.modalBackdrop.classList.add('open');
  }

  closeModal() {
    this.el.modalBackdrop.classList.remove('open');
  }

  showToast(message, isError = false, durationMs = 4000) {
    const toast = this.el.statusToast;
    toast.textContent = message;
    toast.classList.toggle('error', Boolean(isError));
    toast.classList.add('visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      toast.classList.remove('visible');
    }, durationMs);
  }

  renderAll() {
    this.renderToolbar();
    this.renderHierarchy();
    this.renderAssets();
    this.renderInspector();
    this.renderProblems();
    this.renderPerformance();
    this._updateHud();
  }

  renderToolbar() {
    const status = this.commandManager.getStatus();
    const selection = this.worldState.getSelection();
    const hasSelection = selection.length > 0;
    const hasAssets = this.worldState.getAssets().length > 0;
    const singleObj =
      selection.length === 1 ? this.worldState.getObject(selection[0]) : null;
    const selectedObjects = selection
      .map((id) => this.worldState.getObject(id))
      .filter(Boolean);
    const sameZoneSelected =
      selectedObjects.length > 0 &&
      selectedObjects.every((o) => o.zoneId === selectedObjects[0].zoneId);

    this.el.dirtyDot.classList.toggle('visible', status.isDirty);
    this.el.dirtyIndicator.textContent = status.isDirty ? STRINGS.dirtyLabel : '';
    document.title = status.isDirty
      ? `${STRINGS.brandTitle} — ${STRINGS.projectName} *`
      : `${STRINGS.brandTitle} — ${STRINGS.tabs.worldEditor}`;

    this.el.btnAddObject.disabled = !hasAssets;
    this.el.btnArrayPlacement.disabled = !hasAssets;
    this.el.btnGroup.disabled = !sameZoneSelected;
    this.el.btnUngroup.disabled = !(singleObj && singleObj.type === 'group');
    this.el.btnDuplicate.disabled = !hasSelection;
    this.el.btnDelete.disabled = !hasSelection;
    this.el.btnUndo.disabled = !status.canUndo;
    this.el.btnRedo.disabled = !status.canRedo;
  }

  getFilteredHierarchyObjects() {
    const objects = this.worldState.getObjects();
    const query = this.searchQuery;
    const typeFilter = this.filterType;
    const zoneFilter = this.filterZone;
    const assetFilter = this.filterAsset;

    const hasActiveFilter =
      Boolean(query) ||
      typeFilter !== 'all' ||
      zoneFilter !== 'all' ||
      assetFilter !== 'all';

    if (!hasActiveFilter) {
      return { objects, hasActiveFilter: false, matchedIds: null, visibleIds: null };
    }

    const matchedIds = new Set();
    const visibleIds = new Set();
    const byId = new Map(objects.map((o) => [o.objectId, o]));

    for (const obj of objects) {
      const matchQuery =
        !query ||
        obj.name.toLowerCase().includes(query) ||
        obj.objectId.toLowerCase().includes(query);
      const matchType =
        typeFilter === 'all' || (obj.type || 'object') === typeFilter;
      const matchZone = zoneFilter === 'all' || obj.zoneId === zoneFilter;
      const matchAsset =
        assetFilter === 'all' || obj.assetId === assetFilter;

      if (matchQuery && matchType && matchZone && matchAsset) {
        matchedIds.add(obj.objectId);
        let cur = obj;
        const seen = new Set();
        while (cur && !seen.has(cur.objectId)) {
          seen.add(cur.objectId);
          visibleIds.add(cur.objectId);
          cur = cur.parentId ? byId.get(cur.parentId) : null;
        }
      }
    }

    return { objects, hasActiveFilter: true, matchedIds, visibleIds };
  }

  renderHierarchy() {
    const zones = this.worldState.getZones();
    const activeZoneId = this.worldState.getActiveZoneId();
    const assets = this.worldState.getAssets();

    // Sync Zone Active dropdown
    if (this.el.zoneActiveSelect) {
      this.el.zoneActiveSelect.innerHTML = zones
        .map(
          (z) =>
            `<option value="${this._escape(z.zoneId)}">${this._escape(z.name)} (${this._escape(z.zoneId)})</option>`
        )
        .join('');
      this.el.zoneActiveSelect.value = activeZoneId;
      this.el.btnDelZone.disabled = zones.length <= 1;
    }

    // Sync Filter dropdowns
    if (this.el.filterZone) {
      const prevZ = this.filterZone;
      this.el.filterZone.innerHTML =
        `<option value="all">All Zones</option>` +
        zones
          .map(
            (z) =>
              `<option value="${this._escape(z.zoneId)}">${this._escape(z.name)}</option>`
          )
          .join('');
      this.el.filterZone.value =
        prevZ === 'all' || zones.some((z) => z.zoneId === prevZ) ? prevZ : 'all';
      this.filterZone = this.el.filterZone.value;
    }

    if (this.el.filterAsset) {
      const prevA = this.filterAsset;
      this.el.filterAsset.innerHTML =
        `<option value="all">All Assets</option>` +
        assets
          .map(
            (a) =>
              `<option value="${this._escape(a.assetId)}">${this._escape(a.name)}</option>`
          )
          .join('');
      this.el.filterAsset.value =
        prevA === 'all' || assets.some((a) => a.assetId === prevA) ? prevA : 'all';
      this.filterAsset = this.el.filterAsset.value;
    }

    const { objects, hasActiveFilter, matchedIds, visibleIds } =
      this.getFilteredHierarchyObjects();
    const selection = this.worldState.getSelection();
    const selectionSet = new Set(selection);
    this.el.hierarchyCount.textContent = String(objects.length);

    const listEl = this.el.hierarchyList;
    listEl.innerHTML = '';

    if (objects.length === 0 && zones.length <= 1) {
      const empty = document.createElement('div');
      empty.className = 'inspector-empty';
      empty.innerHTML = `${ICONS.cube}<span>${STRINGS.empty.hierarchy}</span>`;
      listEl.appendChild(empty);
      return;
    }

    const renderedOrderIds = [];

    for (const zone of zones) {
      if (this.filterZone !== 'all' && zone.zoneId !== this.filterZone) continue;

      const zoneObjects = objects.filter((o) => o.zoneId === zone.zoneId);
      const childrenByParent = new Map();
      for (const obj of zoneObjects) {
        const key = obj.parentId ?? null;
        if (!childrenByParent.has(key)) childrenByParent.set(key, []);
        childrenByParent.get(key).push(obj);
      }

      const zoneHeader = document.createElement('div');
      zoneHeader.className = `zone-group-header${
        zone.zoneId === activeZoneId ? ' active-zone' : ''
      }`;
      zoneHeader.dataset.zoneId = zone.zoneId;
      zoneHeader.innerHTML = `<span style="flex:1;">${this._escape(zone.name)} <span class="tree-meta">(${this._escape(zone.zoneId)})</span></span><span class="badge">${zoneObjects.length}</span>`;
      zoneHeader.addEventListener('click', () => {
        this.worldState.setActiveZoneId(zone.zoneId);
      });
      zoneHeader.addEventListener('dragover', (e) => {
        if (!this._draggedObjectId) return;
        e.preventDefault();
        zoneHeader.classList.add('drag-over');
      });
      zoneHeader.addEventListener('dragleave', () => {
        zoneHeader.classList.remove('drag-over');
      });
      zoneHeader.addEventListener('drop', (e) => {
        e.preventDefault();
        zoneHeader.classList.remove('drag-over');
        const draggedId = this._draggedObjectId;
        this._draggedObjectId = null;
        if (!draggedId) return;
        try {
          this.commandManager.execute(
            new ChangeObjectZoneCommand({
              objectId: draggedId,
              targetZoneId: zone.zoneId,
            })
          );
        } catch (err) {
          this.showToast(err.message, true);
        }
      });

      listEl.appendChild(zoneHeader);

      const renderNode = (obj, depth) => {
        if (hasActiveFilter && !visibleIds.has(obj.objectId)) return;

        renderedOrderIds.push(obj.objectId);
        const kids = childrenByParent.get(obj.objectId) || [];
        const isCollapsed =
          !hasActiveFilter && this.collapsedTreeNodes.has(obj.objectId);
        const isContainer = obj.type === 'group' || obj.type === 'building';
        const isGroup = isContainer;

        const row = document.createElement('div');
        row.className = `tree-item${isGroup ? ' is-group' : ''}`;
        row.dataset.objectId = obj.objectId;
        if (selectionSet.has(obj.objectId)) row.classList.add('selected');
        if (hasActiveFilter && !matchedIds.has(obj.objectId)) {
          row.classList.add('dimmed');
        }
        row.style.paddingLeft = `${12 + depth * 16}px`;
        row.draggable = true;

        const toggleEl = document.createElement('span');
        toggleEl.className = 'tree-toggle';
        toggleEl.textContent = kids.length > 0 ? (isCollapsed ? '▸' : '▾') : '';
        toggleEl.addEventListener('click', (e) => {
          if (kids.length === 0) return;
          e.stopPropagation();
          if (this.collapsedTreeNodes.has(obj.objectId)) {
            this.collapsedTreeNodes.delete(obj.objectId);
          } else {
            this.collapsedTreeNodes.add(obj.objectId);
          }
          this.renderHierarchy();
        });

        const icon = document.createElement('span');
        icon.className = 'tree-icon';
        icon.innerHTML = isGroup ? ICONS.grid : ICONS.cube;

        const nameEl = document.createElement('span');
        nameEl.className = 'tree-name';
        nameEl.textContent =
          obj.type === 'building'
            ? `[B:${obj.metadata?.floors ?? 1}F] ${obj.name}`
            : obj.name;

        const idEl = document.createElement('span');
        idEl.className = 'tree-meta';
        idEl.textContent = obj.objectId;

        const eyeBtn = document.createElement('button');
        eyeBtn.type = 'button';
        eyeBtn.className = `tree-eye-btn${obj.visible ? '' : ' is-hidden'}`;
        eyeBtn.title = STRINGS.tooltips.toggleEye;
        eyeBtn.innerHTML = obj.visible ? ICONS.eyeOpen : ICONS.eyeOff;
        eyeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.commandManager.execute(
            new UpdateObjectCommand({
              objectId: obj.objectId,
              patch: { visible: !obj.visible },
            })
          );
        });

        row.append(toggleEl, icon, nameEl, idEl, eyeBtn);

        row.addEventListener('click', (e) => {
          if (e.shiftKey && this._lastClickedHierarchyId) {
            const idxA = renderedOrderIds.indexOf(this._lastClickedHierarchyId);
            const idxB = renderedOrderIds.indexOf(obj.objectId);
            if (idxA !== -1 && idxB !== -1) {
              const start = Math.min(idxA, idxB);
              const end = Math.max(idxA, idxB);
              const range = renderedOrderIds.slice(start, end + 1);
              this.worldState.setSelection(range);
              return;
            }
          }
          if (e.ctrlKey || e.metaKey) {
            const cur = this.worldState.getSelection();
            const next = cur.includes(obj.objectId)
              ? cur.filter((id) => id !== obj.objectId)
              : [...cur, obj.objectId];
            this.worldState.setSelection(next);
            this._lastClickedHierarchyId = obj.objectId;
            return;
          }
          this._lastClickedHierarchyId = obj.objectId;
          this.worldState.setSelection([obj.objectId]);
        });

        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          if (!this.worldState.getSelection().includes(obj.objectId)) {
            this.worldState.setSelection([obj.objectId]);
          }
          this._ctxTargetObjectId = obj.objectId;
          this.el.contextMenu.style.left = `${Math.min(e.clientX, window.innerWidth - 165)}px`;
          this.el.contextMenu.style.top = `${Math.min(e.clientY, window.innerHeight - 120)}px`;
          this.el.contextMenu.classList.add('open');
        });

        row.addEventListener('dragstart', (e) => {
          this._draggedObjectId = obj.objectId;
          e.dataTransfer?.setData('text/plain', obj.objectId);
        });
        row.addEventListener('dragend', () => {
          this._draggedObjectId = null;
        });
        row.addEventListener('dragover', (e) => {
          if (!this._draggedObjectId || this._draggedObjectId === obj.objectId) return;
          e.preventDefault();
          row.classList.add('drag-over');
        });
        row.addEventListener('dragleave', () => {
          row.classList.remove('drag-over');
        });
        row.addEventListener('drop', (e) => {
          e.preventDefault();
          row.classList.remove('drag-over');
          const draggedId = this._draggedObjectId;
          this._draggedObjectId = null;
          if (!draggedId || draggedId === obj.objectId) return;
          try {
            this.commandManager.execute(
              new ReparentObjectCommand({
                objectId: draggedId,
                newParentId: obj.objectId,
              })
            );
          } catch (err) {
            this.showToast(err.message, true);
          }
        });

        listEl.appendChild(row);

        if (!isCollapsed) {
          for (const child of kids) {
            renderNode(child, depth + 1);
          }
        }
      };

      const roots = childrenByParent.get(null) || [];
      for (const rootObj of roots) {
        renderNode(rootObj, 0);
      }
    }

    this._renderWorldEntitiesSection(listEl);
  }

  _renderWorldEntitiesSection(listEl) {
    const lights = this.worldState.getLights();
    const spawns = this.worldState.getSpawnPoints();
    const triggers = this.worldState.getTriggers();
    const terrains = this.worldState.getTerrains();
    const filterZone = this.filterZone;
    const items = [];
    for (const l of lights) {
      if (filterZone === 'all' || l.zoneId === filterZone) {
        items.push({ kind: 'light', id: l.lightId, name: l.name, badge: `LIGHT:${l.kind}`, zoneId: l.zoneId });
      }
    }
    for (const s of spawns) {
      if (filterZone === 'all' || s.zoneId === filterZone) {
        items.push({ kind: 'spawn', id: s.spawnId, name: s.name, badge: 'SPAWN', zoneId: s.zoneId });
      }
    }
    for (const t of triggers) {
      if (filterZone === 'all' || t.zoneId === filterZone) {
        items.push({ kind: 'trigger', id: t.triggerId, name: t.name, badge: 'TRIGGER', zoneId: t.zoneId });
      }
    }
    for (const tr of terrains) {
      if (filterZone === 'all' || tr.zoneId === filterZone) {
        items.push({ kind: 'terrain', id: tr.terrainId, name: tr.name, badge: 'TERRAIN', zoneId: tr.zoneId });
      }
    }
    if (items.length === 0) return;

    const hdr = document.createElement('div');
    hdr.className = 'entity-section-header';
    hdr.textContent = `World Entities (${items.length})`;
    listEl.appendChild(hdr);

    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'world-entity-row';
      if (
        this.selectedWorldEntity &&
        this.selectedWorldEntity.kind === item.kind &&
        this.selectedWorldEntity.id === item.id
      ) {
        row.classList.add('selected');
      }
      row.dataset.entityKind = item.kind;
      row.dataset.entityId = item.id;
      row.innerHTML = `<span class="entity-kind-pill">${item.badge}</span><span class="tree-name">${this._escape(item.name)}</span><span class="tree-meta">${this._escape(item.id)}</span>`;
      row.addEventListener('click', () => {
        this.selectedWorldEntity = { kind: item.kind, id: item.id };
        if (this.worldState.getSelection().length > 0) {
          this.worldState.setSelection([]);
        } else {
          this.renderHierarchy();
          this.renderInspector();
        }
      });
      listEl.appendChild(row);
    }
  }

  renderAssets() {
    const assets = this.worldState.getAssets();
    const listEl = this.el.assetList;
    if (this.el.assetCount) this.el.assetCount.textContent = String(assets.length);
    if (this.el.catCountAll) this.el.catCountAll.textContent = String(assets.length);
    if (this.el.catCountModels) this.el.catCountModels.textContent = String(assets.length);

    listEl.className = this.assetViewMode === 'list' ? 'asset-grid list-mode' : 'asset-grid';
    listEl.innerHTML = '';

    const query = this.assetSearchQuery;
    let filtered = assets.filter((a) => {
      if (query) {
        const match =
          a.name.toLowerCase().includes(query) ||
          a.assetId.toLowerCase().includes(query) ||
          a.path.toLowerCase().includes(query);
        if (!match) return false;
      }
      if (this.assetTypeFilter === 'gltf') return /\.gltf$/i.test(a.path);
      if (this.assetTypeFilter === 'glb') return /\.glb$/i.test(a.path);
      return true;
    });

    if (this.assetSort === 'az') {
      filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name));
    }

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'inspector-empty';
      empty.style.gridColumn = '1 / -1';
      empty.innerHTML = `${ICONS.cube}<span>${
        assets.length === 0 ? STRINGS.empty.assets : STRINGS.empty.assetsNoMatch
      }</span>`;
      listEl.appendChild(empty);
      return;
    }

    const loadStateLabels = {
      unloaded: 'Chưa nạp',
      loading: 'Đang nạp',
      loaded: 'Đã nạp',
      error: 'Lỗi',
    };

    for (const asset of filtered) {
      const usageCount = this.worldState.getAssetUsageCount(asset.assetId);
      const loadState = this.viewport.getAssetLoadState(asset.assetId);

      const card = document.createElement('div');
      card.className = 'asset-card';
      card.dataset.assetId = asset.assetId;
      card.title = `${asset.name} (${asset.path})`;
      if (asset.assetId === this.selectedAssetId) {
        card.classList.add('selected');
      }

      const thumbBox = document.createElement('div');
      thumbBox.className = 'asset-thumb-box';

      const cachedThumb = this.thumbnailManager.getMemoryCached(asset);
      const img = document.createElement('img');
      img.className = 'asset-thumb-img';
      img.alt = asset.name;
      img.style.display = cachedThumb ? 'block' : 'none';
      if (cachedThumb) img.src = cachedThumb;

      const placeholder = document.createElement('div');
      placeholder.className = 'asset-thumb-placeholder';
      placeholder.innerHTML = ICONS.cube;
      placeholder.style.display = cachedThumb ? 'none' : 'flex';

      const countBadge = document.createElement('span');
      countBadge.className = 'badge asset-count-chip';
      countBadge.title = 'Số Instance đang dùng';
      countBadge.textContent = `${usageCount}`;

      const stateBadge = document.createElement('span');
      stateBadge.className = `badge ${loadState} asset-state-chip`;
      stateBadge.textContent = loadStateLabels[loadState] || 'Chưa nạp';

      const overlayActions = document.createElement('div');
      overlayActions.className = 'asset-card-overlay-actions';

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.textContent = '+';
      addBtn.title = 'Tạo Instance mới';
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectedAssetId = asset.assetId;
        this.commandManager.execute(
          new CreateObjectCommand({ assetId: asset.assetId })
        );
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'danger';
      delBtn.textContent = '×';
      delBtn.title = 'Gỡ Asset khỏi Library';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.requestRemoveAsset(asset.assetId);
      });

      overlayActions.append(addBtn, delBtn);

      if (this.assetViewMode === 'grid') {
        thumbBox.append(img, placeholder, countBadge, stateBadge, overlayActions);
      } else {
        thumbBox.append(img, placeholder);
      }

      const info = document.createElement('div');
      info.className = 'asset-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'asset-name';
      nameEl.textContent = asset.name;
      const pathEl = document.createElement('div');
      pathEl.className = 'asset-path';
      pathEl.textContent = `${asset.assetId} • ${asset.path}`;
      info.append(nameEl, pathEl);

      card.addEventListener('click', () => {
        this.selectedAssetId = asset.assetId;
        this.renderAssets();
      });

      if (this.assetViewMode === 'grid') {
        card.append(thumbBox, info);
      } else {
        card.append(thumbBox, info, stateBadge, countBadge, overlayActions);
      }

      listEl.appendChild(card);

      if (!cachedThumb && this._assetObserver) {
        this._assetObserver.observe(card);
      }
    }
  }

  _buildAccordion(key, title, bodyBuilder) {
    const group = document.createElement('div');
    group.className = `accordion-group${this.accordionState[key] ? '' : ' collapsed'}`;

    const header = document.createElement('button');
    header.type = 'button';
    header.className = 'accordion-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = title;
    const toggleSpan = document.createElement('span');
    toggleSpan.textContent = this.accordionState[key] ? '−' : '+';
    header.append(titleSpan, toggleSpan);

    header.addEventListener('click', () => {
      this.accordionState[key] = !this.accordionState[key];
      group.classList.toggle('collapsed', !this.accordionState[key]);
      toggleSpan.textContent = this.accordionState[key] ? '−' : '+';
    });

    const body = document.createElement('div');
    body.className = 'accordion-body';
    bodyBuilder(body);

    group.append(header, body);
    return group;
  }

  renderInspector() {
    const body = this.el.inspectorBody;
    const selection = this.worldState.getSelection();
    if (selection.length > 0) {
      this.selectedWorldEntity = null;
    }

    if (selection.length > 1) {
      this.el.inspectorHeaderEdit.style.display = 'none';
      this.el.btnInspectorLock.style.display = 'none';
      this.el.inspectorTabs.style.display = 'none';
      const selectedObjs = selection
        .map((id) => this.worldState.getObject(id))
        .filter(Boolean);
      const chips = selectedObjs
        .map(
          (o) =>
            `<button type="button" class="chip-btn" data-pick-id="${this._escape(o.objectId)}">${this._escape(o.name)} (${this._escape(o.objectId)})</button>`
        )
        .join('');
      body.innerHTML = `
        <div class="accordion-group">
          <div class="accordion-header"><span>Multi-Select (${selectedObjs.length})</span></div>
          <div class="accordion-body">
            <div class="children-chips">${chips}</div>
            <div style="display:flex;gap:6px;margin-top:12px;flex-wrap:wrap;">
              <button id="insp-multi-group" class="primary" type="button">Group (${selectedObjs.length})</button>
              <button id="insp-multi-dup" type="button">Duplicate</button>
              <button id="insp-multi-del" class="danger" type="button">Delete</button>
            </div>
          </div>
        </div>
      `;
      body.querySelectorAll('[data-pick-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.worldState.setSelection([btn.dataset.pickId]);
        });
      });
      body.querySelector('#insp-multi-group')?.addEventListener('click', () => this.groupSelection());
      body.querySelector('#insp-multi-dup')?.addEventListener('click', () => {
        this.commandManager.execute(new DuplicateObjectCommand({ objectIds: selection }));
      });
      body.querySelector('#insp-multi-del')?.addEventListener('click', () => {
        this.requestDeleteMultiple(selection);
      });
      return;
    }

    const selectedId = selection[0] || null;
    const obj = selectedId ? this.worldState.getObject(selectedId) : null;

    if (!obj) {
      if (this.selectedWorldEntity && this.renderWorldEntityInspector(body)) {
        return;
      }
      this.el.inspectorHeaderEdit.style.display = 'none';
      this.el.btnInspectorLock.style.display = 'none';
      this.el.inspectorTabs.style.display = 'none';
      body.innerHTML = `<div class="inspector-empty">${ICONS.cube}<span>${STRINGS.empty.inspector}</span></div>`;
      return;
    }

    this.el.inspectorHeaderEdit.style.display = 'flex';
    this.el.btnInspectorLock.style.display = 'inline-flex';
    this.el.inspectorTabs.style.display = 'flex';
    this.el.inspectorNameHeader.value = obj.name;

    const children = this.worldState.getChildren(obj.objectId);
    const allObjects = this.worldState.getObjects();
    const zones = this.worldState.getZones();
    const asset = obj.assetId ? this.worldState.getAsset(obj.assetId) : null;
    const assetUsedBy = obj.assetId
      ? this.worldState.getAssetUsageCount(obj.assetId)
      : 0;

    body.innerHTML = '';

    if (this.inspectorTab === 'all') {
      const isContainer = obj.type === 'group' || obj.type === 'building';
      const generalAcc = this._buildAccordion('general', 'General', (accBody) => {
        // objectId + copy + type
        const idRow = document.createElement('div');
        idRow.className = 'field-row';
        const idLbl = document.createElement('label');
        idLbl.className = 'field-label';
        idLbl.textContent = `objectId (${
          obj.type === 'building' ? 'Building' : obj.type === 'group' ? 'Group' : 'Object'
        })`;
        const roWrap = document.createElement('div');
        roWrap.className = 'readonly-row';
        const idVal = document.createElement('div');
        idVal.className = 'readonly-value';
        idVal.textContent = obj.objectId;
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'icon-btn';
        copyBtn.title = STRINGS.tooltips.copyId;
        copyBtn.innerHTML = ICONS.copy;
        copyBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(obj.objectId);
          this.showToast(`Đã sao chép ${obj.objectId}`);
        });
        roWrap.append(idVal, copyBtn);
        idRow.append(idLbl, roWrap);

        // assetId + Used by dependency readout
        const assetRow = document.createElement('div');
        assetRow.className = 'field-row';
        assetRow.innerHTML =
          obj.type === 'group' || obj.type === 'building'
            ? `<label class="field-label">assetId</label><div class="readonly-value">null (${obj.type === 'building' ? 'Building' : 'Group'} container)</div>`
            : `<label class="field-label">assetId • Used by: <strong>${assetUsedBy}</strong> Instance(s)</label><div class="readonly-value">${this._escape(obj.assetId)}${asset ? ` (${this._escape(asset.name)})` : ''}</div>`;

        // Zone dropdown (ChangeObjectZoneCommand)
        const zoneRow = document.createElement('div');
        zoneRow.className = 'field-row';
        const zoneLbl = document.createElement('label');
        zoneLbl.className = 'field-label';
        zoneLbl.textContent = 'Zone';
        const zoneSelect = document.createElement('select');
        zoneSelect.id = 'inspector-zone';
        for (const z of zones) {
          const opt = document.createElement('option');
          opt.value = z.zoneId;
          opt.textContent = `${z.name} (${z.zoneId})`;
          zoneSelect.appendChild(opt);
        }
        zoneSelect.value = obj.zoneId;
        zoneSelect.addEventListener('change', () => {
          try {
            this.commandManager.execute(
              new ChangeObjectZoneCommand({
                objectId: obj.objectId,
                targetZoneId: zoneSelect.value,
              })
            );
          } catch (err) {
            this.showToast(err.message, true);
            zoneSelect.value = obj.zoneId;
          }
        });
        zoneRow.append(zoneLbl, zoneSelect);

        // Name
        const nameRow = document.createElement('div');
        nameRow.className = 'field-row';
        const nameLabel = document.createElement('label');
        nameLabel.className = 'field-label';
        nameLabel.textContent = 'Name';
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.id = 'inspector-name';
        nameInput.value = obj.name;
        nameInput.addEventListener('change', () => {
          try {
            this.commandManager.execute(
              new UpdateObjectCommand({
                objectId: obj.objectId,
                patch: { name: nameInput.value },
              })
            );
          } catch (err) {
            this.showToast(err.message, true);
            nameInput.classList.add('invalid');
            nameInput.value = obj.name;
          }
        });
        nameRow.append(nameLabel, nameInput);

        // Visible
        const visRow = document.createElement('div');
        visRow.className = 'field-row';
        const visLabel = document.createElement('label');
        visLabel.className = 'checkbox-row';
        const visCheck = document.createElement('input');
        visCheck.type = 'checkbox';
        visCheck.id = 'inspector-visible';
        visCheck.checked = Boolean(obj.visible);
        visCheck.addEventListener('change', () => {
          this.commandManager.execute(
            new UpdateObjectCommand({
              objectId: obj.objectId,
              patch: { visible: visCheck.checked },
            })
          );
        });
        const visText = document.createElement('span');
        visText.textContent = 'Visible';
        visLabel.append(visCheck, visText);
        visRow.appendChild(visLabel);

        // Parent (filtered to same Zone)
        const parentRow = document.createElement('div');
        parentRow.className = 'field-row';
        const parentLabel = document.createElement('label');
        parentLabel.className = 'field-label';
        parentLabel.textContent = 'Parent (cùng Zone)';
        const parentSelect = document.createElement('select');
        parentSelect.id = 'inspector-parent';
        const rootOpt = document.createElement('option');
        rootOpt.value = '';
        rootOpt.textContent = 'Root (null)';
        parentSelect.appendChild(rootOpt);
        for (const candidate of allObjects) {
          if (candidate.objectId === obj.objectId) continue;
          if (candidate.zoneId !== obj.zoneId) continue;
          if (this.worldState.isDescendant(candidate.objectId, obj.objectId)) continue;
          const opt = document.createElement('option');
          opt.value = candidate.objectId;
          opt.textContent = `${candidate.name} (${candidate.objectId})`;
          parentSelect.appendChild(opt);
        }
        parentSelect.value = obj.parentId || '';
        parentSelect.addEventListener('change', () => {
          const nextParent = parentSelect.value || null;
          try {
            this.commandManager.execute(
              new ReparentObjectCommand({
                objectId: obj.objectId,
                newParentId: nextParent,
              })
            );
          } catch (err) {
            this.showToast(err.message, true);
            parentSelect.value = obj.parentId || '';
          }
        });
        parentRow.append(parentLabel, parentSelect);

        // Children count & chips
        const childRow = document.createElement('div');
        childRow.className = 'field-row';
        const childrenLabel = document.createElement('label');
        childrenLabel.className = 'field-label';
        childrenLabel.textContent = `Children count: ${children.length}`;
        const childrenWrap = document.createElement('div');
        childrenWrap.className = 'children-chips';
        if (children.length === 0) {
          const none = document.createElement('span');
          none.style.color = 'var(--text-faint)';
          none.style.fontSize = '11px';
          none.textContent = 'Không có Children';
          childrenWrap.appendChild(none);
        } else {
          for (const child of children) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'chip-btn';
            chip.textContent = child.name;
            chip.addEventListener('click', () => {
              this.worldState.setSelection([child.objectId]);
            });
            childrenWrap.appendChild(chip);
          }
        }
        childRow.append(childrenLabel, childrenWrap);

        accBody.append(
          idRow,
          assetRow,
          zoneRow,
          nameRow,
          visRow,
          parentRow,
          childRow
        );
      });
      body.appendChild(generalAcc);
    }

    if (this.inspectorTab === 'all' || this.inspectorTab === 'material') {
      const matColAcc = this._buildPhase4ObjectSection(obj);
      if (matColAcc) body.appendChild(matColAcc);
    }

    if (this.inspectorTab === 'all' || this.inspectorTab === 'transform') {
    // Transform Accordion
    const tfAcc = this._buildAccordion('transform', 'Transform', (accBody) => {
      const tfError = document.createElement('div');
      tfError.className = 'inspector-error';

      const buildVec3Row = (labelText, key, values) => {
        const row = document.createElement('div');
        row.className = 'field-row';

        const lbl = document.createElement('label');
        lbl.className = 'field-label';
        lbl.textContent = labelText;

        const grid = document.createElement('div');
        grid.className = 'vec3-grid';
        const axes = ['X', 'Y', 'Z'];
        const axisClasses = ['axis-x', 'axis-y', 'axis-z'];

        axes.forEach((axis, idx) => {
          const cell = document.createElement('div');
          cell.className = 'vec3-cell';

          const tag = document.createElement('span');
          tag.className = `axis-tag ${axisClasses[idx]}`;
          tag.dataset.scrub = `${key}-${axis.toLowerCase()}`;
          tag.title = STRINGS.tooltips.scrubAxis;
          tag.textContent = axis;

          const input = document.createElement('input');
          input.type = 'text';
          input.inputMode = 'decimal';
          input.id = `inspector-${key}-${axis.toLowerCase()}`;
          input.value = String(formatNum(values[idx]));
          input.disabled = this.transformLocked;

          input.addEventListener('change', () => {
            const trimmed = input.value.trim();
            const parsed = trimmed === '' ? NaN : Number(trimmed);
            if (!Number.isFinite(parsed)) {
              input.classList.add('invalid');
              tfError.textContent = `${labelText}.${axis} phải là số hữu hạn.`;
              return;
            }
            if (key === 'scale' && parsed <= 0) {
              input.classList.add('invalid');
              tfError.textContent = 'Scale phải lớn hơn 0.';
              return;
            }
            input.classList.remove('invalid');
            tfError.textContent = '';

            const latest = this.worldState.getObject(obj.objectId);
            if (!latest) return;
            const nextVec = [...latest.transform[key]];
            nextVec[idx] = parsed;

            try {
              this.commandManager.execute(
                new UpdateObjectCommand({
                  objectId: obj.objectId,
                  patch: {
                    transform: {
                      ...latest.transform,
                      [key]: nextVec,
                    },
                  },
                })
              );
            } catch (err) {
              input.classList.add('invalid');
              tfError.textContent = err.message;
            }
          });

          // Horizontal drag scrubbing on axis label -> 1 Command on pointerup
          tag.addEventListener('pointerdown', (e) => {
            if (this.transformLocked) return;
            e.preventDefault();
            const startX = e.clientX;
            const latestStart = this.worldState.getObject(obj.objectId);
            if (!latestStart) return;
            const baseVal = latestStart.transform[key][idx];
            const baseStep = key === 'rotation' ? 0.5 : 0.05;
            let lastVal = baseVal;

            const onMove = (ev) => {
              const dx = ev.clientX - startX;
              const mult = ev.shiftKey ? 0.1 : 1;
              let nextVal = formatNum(baseVal + dx * baseStep * mult);
              if (key === 'scale') nextVal = Math.max(0.01, nextVal);
              lastVal = nextVal;
              input.value = String(nextVal);
              input.classList.remove('invalid');

              const previewTf = {
                position: [...latestStart.transform.position],
                rotation: [...latestStart.transform.rotation],
                scale: [...latestStart.transform.scale],
              };
              previewTf[key][idx] = nextVal;
              this.viewport.previewObjectTransform(obj.objectId, previewTf);
            };

            const onUp = () => {
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              if (lastVal !== baseVal) {
                const commitTf = {
                  position: [...latestStart.transform.position],
                  rotation: [...latestStart.transform.rotation],
                  scale: [...latestStart.transform.scale],
                };
                commitTf[key][idx] = lastVal;
                this.commandManager.execute(
                  new UpdateObjectCommand({
                    objectId: obj.objectId,
                    patch: { transform: commitTf },
                  })
                );
              }
            };

            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
          });

          cell.append(tag, input);
          grid.appendChild(cell);
        });

        row.append(lbl, grid);
        accBody.appendChild(row);
      };

      buildVec3Row('Position', 'position', obj.transform.position);
      buildVec3Row('Rotation (°)', 'rotation', obj.transform.rotation);
      buildVec3Row('Scale', 'scale', obj.transform.scale);
      accBody.appendChild(tfError);
    });
    body.appendChild(tfAcc);
    }

    if (this.inspectorTab === 'all') {
      const advAcc = this._buildAccordion('advanced', 'Advanced', (accBody) => {
        const metaEntries = Object.entries(obj.metadata || {});
        if (metaEntries.length === 0) {
          const emptyMeta = document.createElement('div');
          emptyMeta.style.color = 'var(--text-faint)';
          emptyMeta.style.fontSize = '11px';
          emptyMeta.textContent = 'Metadata trống ({})';
          accBody.appendChild(emptyMeta);
        } else {
          const tbl = document.createElement('div');
          tbl.className = 'kv-table';
          for (const [k, v] of metaEntries) {
            const line = document.createElement('div');
            line.textContent = `${k}: ${JSON.stringify(v)}`;
            tbl.appendChild(line);
          }
          accBody.appendChild(tbl);
        }
      });
      body.appendChild(advAcc);
    }
  }

  renderProblems() {
    if (!this.el.problemsList) return;
    const validation = validateWorld(this.worldState.serializeWorld());
    const count = validation.errors.length + validation.warnings.length;
    if (this.el.problemsBadge) {
      this.el.problemsBadge.textContent = String(count);
      this.el.problemsBadge.className =
        validation.errors.length > 0 ? 'badge error' : 'badge';
    }

    const list = this.el.problemsList;
    list.innerHTML = '';
    if (count === 0) {
      const clean = document.createElement('div');
      clean.style.color = 'var(--success)';
      clean.textContent = STRINGS.empty.problemsClean;
      list.appendChild(clean);
      return;
    }

    const addItem = (severity, text) => {
      const row = document.createElement('div');
      row.className = `problem-row ${severity}`;
      row.textContent = `[${severity.toUpperCase()}] ${text}`;
      const match = text.match(/obj_\d+/);
      if (match) {
        row.title = `Bấm để chọn ${match[0]}`;
        row.addEventListener('click', () => {
          if (this.worldState.hasObject(match[0])) {
            this.worldState.setSelection([match[0]]);
          }
        });
      }
      list.appendChild(row);
    };

    for (const err of validation.errors) addItem('error', err);
    for (const warn of validation.warnings) addItem('warning', warn);
  }

  renderPerformance() {
    if (!this.el.perfStats) return;
    const stats = this.viewport.getSceneStats();
    const objCount = this.worldState.getObjects().length;
    const heapMb =
      performance && performance.memory
        ? `${(performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1)} MB`
        : 'N/A';

    const items = [
      { label: 'FPS', val: `${this._currentFps}` },
      { label: 'Objects', val: `${objCount}` },
      { label: 'Geometries', val: `${stats.geometries}` },
      { label: 'Textures', val: `${stats.textures}` },
      { label: 'JS Heap', val: heapMb },
    ];

    this.el.perfStats.innerHTML = items
      .map(
        (i) =>
          `<div class="perf-card"><div class="perf-label">${i.label}</div><div class="perf-val">${i.val}</div></div>`
      )
      .join('');
  }

  renderSelfTestReport(report) {
    this.openBottomTab('console');
    this.el.selfTestSummary.textContent = `SELF-TEST: ${report.passed}/${report.total} PASS`;
    this.el.selfTestSummary.style.color =
      report.passed === report.total ? 'var(--success)' : 'var(--danger)';

    this.el.selfTestResults.innerHTML = '';
    for (const item of report.results) {
      const row = document.createElement('div');
      row.className = 'test-row';

      const badge = document.createElement('span');
      badge.className = `test-status ${item.pass ? 'pass' : 'fail'}`;
      badge.textContent = item.pass ? 'PASS' : 'FAIL';

      const text = document.createElement('span');
      text.textContent = `${item.id}. ${item.name}${item.detail ? ` — ${item.detail}` : ''}`;

      row.append(badge, text);
      this.el.selfTestResults.appendChild(row);
    }
  }

  _updateHud() {
    const stats = this.viewport.getSceneStats();
    const objCount = this.worldState.getObjects().length;
    this.el.viewportHud.textContent = `Objects: ${objCount} | Geos: ${stats.geometries} | Textures: ${stats.textures} | W/E/R: Gizmo`;
  }

  _buildPhase4ObjectSection(obj) {
    const isContainer = obj.type === 'group' || obj.type === 'building';
    if (obj.type === 'group' && !obj.prefabRef) return null;

    return this._buildAccordion('phase4-props', 'Material, Collision & Prefab', (accBody) => {
      if (obj.type === 'building') {
        const bRow = document.createElement('div');
        bRow.className = 'field-row';
        bRow.innerHTML = `
          <label class="field-label">Building Metadata</label>
          <div style="display:flex;gap:6px;">
            <input id="insp-bldg-floors" type="number" min="1" step="1" value="${Number(obj.metadata?.floors ?? 1)}" style="width:68px;" title="Số tầng" />
            <input id="insp-bldg-tag" type="text" value="${this._escape(obj.metadata?.tag ?? 'Building')}" placeholder="Tag" style="flex:1;" />
          </div>
        `;
        accBody.appendChild(bRow);
        const fInput = bRow.querySelector('#insp-bldg-floors');
        const tInput = bRow.querySelector('#insp-bldg-tag');
        const commitMeta = () => {
          this.commandManager.execute(
            new UpdateObjectCommand({
              objectId: obj.objectId,
              patch: {
                metadata: {
                  floors: Math.max(1, Number.parseInt(fInput.value, 10) || 1),
                  tag: tInput.value.trim() || 'Building',
                },
              },
            })
          );
        };
        fInput.addEventListener('change', commitMeta);
        tInput.addEventListener('change', commitMeta);
      }

      if (!isContainer) {
        const mats = this.worldState.getMaterials();
        const matRow = document.createElement('div');
        matRow.className = 'field-row';
        const matSelOpts = [
          `<option value="">Mặc định Asset (null)</option>`,
          ...mats.map(
            (m) =>
              `<option value="${this._escape(m.materialId)}"${obj.materialRef === m.materialId ? ' selected' : ''}>${this._escape(m.name)} (${this._escape(m.color)})</option>`
          ),
        ].join('');
        matRow.innerHTML = `
          <label class="field-label">Material Override</label>
          <div style="display:flex;gap:4px;">
            <select id="insp-mat-select" style="flex:1;">${matSelOpts}</select>
            <button id="insp-mat-mgr-btn" type="button">Quản lý</button>
          </div>
        `;
        accBody.appendChild(matRow);
        const matSelect = matRow.querySelector('#insp-mat-select');
        matSelect.addEventListener('change', () => {
          this.commandManager.execute(
            new AssignObjectMaterialCommand({
              objectId: obj.objectId,
              materialRef: matSelect.value || null,
            })
          );
        });
        matRow.querySelector('#insp-mat-mgr-btn').addEventListener('click', () => {
          this.openMaterialManagerModal();
        });

        const col = obj.collision || { type: 'box', size: [1, 1, 1] };
        const colRow = document.createElement('div');
        colRow.className = 'field-row';
        colRow.innerHTML = `
          <label class="field-label">Collision</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <select id="insp-col-type" style="width:92px;">
              <option value="box"${col.type === 'box' ? ' selected' : ''}>Box</option>
              <option value="none"${col.type === 'none' ? ' selected' : ''}>None</option>
            </select>
            <span class="readonly-value" style="flex:1;">[${(col.size || [0, 0, 0]).join(', ')}]</span>
          </div>
        `;
        accBody.appendChild(colRow);
        colRow.querySelector('#insp-col-type').addEventListener('change', (e) => {
          this.commandManager.execute(
            new UpdateObjectCollisionCommand({
              objectId: obj.objectId,
              type: e.target.value,
            })
          );
        });
      }

      if (obj.prefabRef?.prefabId) {
        const pf = this.worldState.getPrefab(obj.prefabRef.prefabId);
        const pfRow = document.createElement('div');
        pfRow.className = 'field-row';
        pfRow.innerHTML = `
          <label class="field-label">Prefab Link</label>
          <div style="display:flex;gap:4px;align-items:center;">
            <span class="readonly-value" style="flex:1;">${this._escape(pf?.name || obj.prefabRef.prefabId)}</span>
            <button id="insp-edit-prefab" type="button">Edit</button>
          </div>
        `;
        accBody.appendChild(pfRow);
        pfRow.querySelector('#insp-edit-prefab').addEventListener('click', () => {
          this.openEditPrefabModal(obj.prefabRef.prefabId);
        });
      }
    });
  }

  renderWorldEntityInspector(body) {
    const ref = this.selectedWorldEntity;
    if (!ref) return false;
    let entity = null;
    if (ref.kind === 'light') entity = this.worldState.getLight(ref.id);
    else if (ref.kind === 'spawn') entity = this.worldState.getSpawnPoint(ref.id);
    else if (ref.kind === 'trigger') entity = this.worldState.getTrigger(ref.id);
    else if (ref.kind === 'terrain') entity = this.worldState.getTerrain(ref.id);
    if (!entity) {
      this.selectedWorldEntity = null;
      return false;
    }

    this.el.inspectorHeaderEdit.style.display = 'none';
    this.el.btnInspectorLock.style.display = 'none';
    this.el.inspectorTabs.style.display = 'none';

    const zones = this.worldState.getZones();
    const zoneOpts = zones
      .map(
        (z) =>
          `<option value="${this._escape(z.zoneId)}"${z.zoneId === entity.zoneId ? ' selected' : ''}>${this._escape(z.name)} (${z.zoneId})</option>`
      )
      .join('');

    let fieldsHtml = '';
    if (ref.kind === 'light') {
      fieldsHtml = `
        <div class="field-row"><label class="field-label">Kind</label>
          <select id="we-light-kind">
            <option value="directional"${entity.kind === 'directional' ? ' selected' : ''}>directional</option>
            <option value="point"${entity.kind === 'point' ? ' selected' : ''}>point</option>
            <option value="ambient"${entity.kind === 'ambient' ? ' selected' : ''}>ambient</option>
          </select>
        </div>
        <div class="field-row"><label class="field-label">Color & Intensity</label>
          <div style="display:flex;gap:6px;">
            <input id="we-light-color" type="color" value="${this._escape(entity.color || '#fff4d6')}" style="width:48px;padding:2px;" />
            <input id="we-light-intensity" type="number" min="0" step="0.1" value="${entity.intensity}" style="flex:1;" />
          </div>
        </div>
        <div class="field-row"><label class="field-label">Position (X, Y, Z)</label>
          <div class="vec3-grid">
            <input id="we-px" type="number" step="0.5" value="${entity.position[0]}" />
            <input id="we-py" type="number" step="0.5" value="${entity.position[1]}" />
            <input id="we-pz" type="number" step="0.5" value="${entity.position[2]}" />
          </div>
        </div>
      `;
    } else if (ref.kind === 'spawn') {
      fieldsHtml = `
        <div class="field-row"><label class="field-label">Tag</label>
          <input id="we-spawn-tag" type="text" value="${this._escape(entity.tag || 'PlayerStart')}" />
        </div>
        <div class="field-row"><label class="field-label">Position (X, Y, Z)</label>
          <div class="vec3-grid">
            <input id="we-px" type="number" step="0.5" value="${entity.position[0]}" />
            <input id="we-py" type="number" step="0.5" value="${entity.position[1]}" />
            <input id="we-pz" type="number" step="0.5" value="${entity.position[2]}" />
          </div>
        </div>
        <div class="field-row"><label class="field-label">Rotation (X, Y, Z)</label>
          <div class="vec3-grid">
            <input id="we-rx" type="number" step="5" value="${entity.rotation[0]}" />
            <input id="we-ry" type="number" step="5" value="${entity.rotation[1]}" />
            <input id="we-rz" type="number" step="5" value="${entity.rotation[2]}" />
          </div>
        </div>
      `;
    } else if (ref.kind === 'trigger') {
      fieldsHtml = `
        <div class="field-row"><label class="field-label">Bounds Min (X, Y, Z)</label>
          <div class="vec3-grid">
            <input id="we-minx" type="number" step="1" value="${entity.bounds.min[0]}" />
            <input id="we-miny" type="number" step="1" value="${entity.bounds.min[1]}" />
            <input id="we-minz" type="number" step="1" value="${entity.bounds.min[2]}" />
          </div>
        </div>
        <div class="field-row"><label class="field-label">Bounds Max (X, Y, Z)</label>
          <div class="vec3-grid">
            <input id="we-maxx" type="number" step="1" value="${entity.bounds.max[0]}" />
            <input id="we-maxy" type="number" step="1" value="${entity.bounds.max[1]}" />
            <input id="we-maxz" type="number" step="1" value="${entity.bounds.max[2]}" />
          </div>
        </div>
        <div class="field-row"><label class="field-label">onEnter Event</label>
          <input id="we-onenter" type="text" value="${this._escape(entity.onEnter || '')}" />
        </div>
        <div class="field-row"><label class="field-label">onExit Event</label>
          <input id="we-onexit" type="text" value="${this._escape(entity.onExit || '')}" />
        </div>
      `;
    } else if (ref.kind === 'terrain') {
      fieldsHtml = `
        <div class="field-row"><label class="field-label">Dimensions</label>
          <div class="readonly-value">${entity.width} × ${entity.depth} (${entity.resolution}×${entity.resolution} grid)</div>
        </div>
        <div class="field-row"><label class="field-label">RLE Segments</label>
          <div class="readonly-value">${entity.heights.length / 2} compressed runs</div>
        </div>
      `;
    }

    body.innerHTML = `
      <div class="accordion-group">
        <div class="accordion-header"><span>${ref.kind.toUpperCase()} — ${this._escape(ref.id)}</span></div>
        <div class="accordion-body">
          <div class="field-row"><label class="field-label">Name</label>
            <input id="we-name" type="text" value="${this._escape(entity.name)}" />
          </div>
          <div class="field-row"><label class="field-label">Zone</label>
            <select id="we-zone">${zoneOpts}</select>
          </div>
          ${fieldsHtml}
          <div style="display:flex;gap:6px;margin-top:10px;">
            <button id="we-apply-btn" class="primary" type="button" style="flex:1;">Áp dụng</button>
            <button id="we-del-btn" class="danger" type="button">Xóa</button>
          </div>
        </div>
      </div>
    `;

    body.querySelector('#we-apply-btn')?.addEventListener('click', () => {
      try {
        const name = body.querySelector('#we-name').value.trim();
        const zoneId = body.querySelector('#we-zone').value;
        if (ref.kind === 'light') {
          this.commandManager.execute(
            new UpdateLightCommand({
              lightId: ref.id,
              patch: {
                name,
                zoneId,
                kind: body.querySelector('#we-light-kind').value,
                color: body.querySelector('#we-light-color').value,
                intensity: Number(body.querySelector('#we-light-intensity').value),
                position: [
                  Number(body.querySelector('#we-px').value),
                  Number(body.querySelector('#we-py').value),
                  Number(body.querySelector('#we-pz').value),
                ],
              },
            })
          );
        } else if (ref.kind === 'spawn') {
          this.commandManager.execute(
            new UpdateSpawnPointCommand({
              spawnId: ref.id,
              patch: {
                name,
                zoneId,
                tag: body.querySelector('#we-spawn-tag').value,
                position: [
                  Number(body.querySelector('#we-px').value),
                  Number(body.querySelector('#we-py').value),
                  Number(body.querySelector('#we-pz').value),
                ],
                rotation: [
                  Number(body.querySelector('#we-rx').value),
                  Number(body.querySelector('#we-ry').value),
                  Number(body.querySelector('#we-rz').value),
                ],
              },
            })
          );
        } else if (ref.kind === 'trigger') {
          this.commandManager.execute(
            new UpdateTriggerCommand({
              triggerId: ref.id,
              patch: {
                name,
                zoneId,
                bounds: {
                  min: [
                    Number(body.querySelector('#we-minx').value),
                    Number(body.querySelector('#we-miny').value),
                    Number(body.querySelector('#we-minz').value),
                  ],
                  max: [
                    Number(body.querySelector('#we-maxx').value),
                    Number(body.querySelector('#we-maxy').value),
                    Number(body.querySelector('#we-maxz').value),
                  ],
                },
                onEnter: body.querySelector('#we-onenter').value,
                onExit: body.querySelector('#we-onexit').value,
              },
            })
          );
        }
        this.showToast(`Đã cập nhật ${ref.id}.`);
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    body.querySelector('#we-del-btn')?.addEventListener('click', () => {
      if (ref.kind === 'light') this.commandManager.execute(new DeleteLightCommand({ lightId: ref.id }));
      else if (ref.kind === 'spawn') this.commandManager.execute(new DeleteSpawnPointCommand({ spawnId: ref.id }));
      else if (ref.kind === 'trigger') this.commandManager.execute(new DeleteTriggerCommand({ triggerId: ref.id }));
      else if (ref.kind === 'terrain') this.commandManager.execute(new DeleteTerrainCommand({ terrainId: ref.id }));
      this.selectedWorldEntity = null;
      this.renderHierarchy();
      this.renderInspector();
    });

    return true;
  }

  createPhase4Entity(kind) {
    try {
      if (kind === 'building') {
        const b = this.commandManager.execute(new CreateBuildingCommand({ floors: 2, tag: 'Building' }));
        this.showToast(`Đã tạo Building "${b.name}".`);
        return;
      }
      if (kind.startsWith('light-')) {
        const lightKind = kind.replace('light-', '');
        const created = this.commandManager.execute(new CreateLightCommand({ kind: lightKind }));
        this.selectedWorldEntity = { kind: 'light', id: created.lightId };
      } else if (kind === 'spawn') {
        const created = this.commandManager.execute(new CreateSpawnPointCommand());
        this.selectedWorldEntity = { kind: 'spawn', id: created.spawnId };
      } else if (kind === 'trigger') {
        const created = this.commandManager.execute(new CreateTriggerCommand());
        this.selectedWorldEntity = { kind: 'trigger', id: created.triggerId };
      } else if (kind === 'terrain') {
        const created = this.commandManager.execute(new CreateTerrainCommand({ width: 80, depth: 80, resolution: 33 }));
        this.selectedWorldEntity = { kind: 'terrain', id: created.terrainId };
      }
      this.worldState.setSelection([]);
      this.renderHierarchy();
      this.renderInspector();
    } catch (err) {
      this.showToast(err.message, true);
    }
  }

  toggleTerrainBrushMode() {
    const next = !this.el.btnTerrainBrush?.classList.contains('active');
    if (next && this.worldState.getTerrains().length === 0) {
      this.commandManager.execute(new CreateTerrainCommand({ width: 80, depth: 80, resolution: 33 }));
      this.showToast('Đã tự tạo Terrain 80×80 trong Zone hiện tại.');
    }
    this.el.btnTerrainBrush?.classList.toggle('active', next);
    if (this.el.terrainBrushBar) {
      this.el.terrainBrushBar.style.display = next ? 'inline-flex' : 'none';
    }
    this.viewport.setTerrainBrushConfig({
      enabled: next,
      mode: this.el.brushModeSelect?.value || 'raise',
      radius: Number(this.el.brushRadiusInput?.value) || 6,
      strength: Number(this.el.brushStrengthInput?.value) || 0.6,
    });
  }

  openMaterialManagerModal() {
    const renderModal = () => {
      const mats = this.worldState.getMaterials();
      const sel = this.worldState.getSelection();
      const listHtml = mats.length === 0
        ? '<div style="color:var(--text-faint);font-size:12px;">Chưa có Material nào.</div>'
        : mats.map((m) => {
            const count = this.worldState.getObjectsByMaterial(m.materialId).length;
            return `
              <div class="scan-item" style="align-items:center;justify-content:space-between;gap:8px;">
                <div style="display:flex;align-items:center;gap:6px;flex:1;">
                  <span class="color-swatch-box" style="background:${this._escape(m.color)};"></span>
                  <strong>${this._escape(m.name)}</strong>
                  <span class="tree-meta">R:${m.roughness} M:${m.metalness} • Used:${count}</span>
                </div>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="mat-apply-btn" data-mat-id="${this._escape(m.materialId)}">Gán</button>
                  <button type="button" class="mat-del-btn danger" data-mat-id="${this._escape(m.materialId)}">Xóa</button>
                </div>
              </div>
            `;
          }).join('');

      this.openModal({
        title: `Material Manager (${mats.length})`,
        bodyHtml: `
          <div style="display:grid;grid-template-columns:1fr auto 70px 70px auto;gap:6px;align-items:end;margin-bottom:10px;">
            <div><label class="field-label">Tên</label><input id="mm-name" type="text" placeholder="StoneMat" /></div>
            <div><label class="field-label">Color</label><input id="mm-color" type="color" value="#3dd6ff" style="width:42px;padding:2px;" /></div>
            <div><label class="field-label">Rough</label><input id="mm-rough" type="number" min="0" max="1" step="0.05" value="0.5" /></div>
            <div><label class="field-label">Metal</label><input id="mm-metal" type="number" min="0" max="1" step="0.05" value="0.2" /></div>
            <button id="mm-create-btn" class="primary" type="button">+ Tạo</button>
          </div>
          <div class="scan-list">${listHtml}</div>
        `,
        actions: [{ label: 'Đóng', onClick: () => this.closeModal() }],
      });

      document.getElementById('mm-create-btn')?.addEventListener('click', () => {
        try {
          this.commandManager.execute(
            new CreateMaterialCommand({
              name: document.getElementById('mm-name').value || null,
              color: document.getElementById('mm-color').value,
              roughness: Number(document.getElementById('mm-rough').value),
              metalness: Number(document.getElementById('mm-metal').value),
            })
          );
          renderModal();
        } catch (err) {
          this.showToast(err.message, true);
        }
      });

      document.querySelectorAll('.mat-apply-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (sel.length === 0) {
            this.showToast('Hãy chọn ít nhất 1 Object để gán Material.', true);
            return;
          }
          this.commandManager.execute(
            new AssignObjectMaterialCommand({
              objectIds: sel,
              materialRef: btn.dataset.matId,
            })
          );
          this.showToast(`Đã gán Material cho ${sel.length} Object.`);
          renderModal();
        });
      });

      document.querySelectorAll('.mat-del-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.requestDeleteMaterial(btn.dataset.matId);
        });
      });
    };
    renderModal();
  }

  requestDeleteMaterial(materialId) {
    const mat = this.worldState.getMaterial(materialId);
    if (!mat) return;
    const users = this.worldState.getObjectsByMaterial(materialId);
    if (users.length === 0) {
      this.commandManager.execute(new DeleteMaterialCommand({ materialId, mode: 'block' }));
      this.openMaterialManagerModal();
      return;
    }

    const others = this.worldState.getMaterials().filter((m) => m.materialId !== materialId);
    const opts = [
      '<option value="">Mặc định Asset (Gỡ override)</option>',
      ...others.map((m) => `<option value="${this._escape(m.materialId)}">${this._escape(m.name)}</option>`),
    ].join('');

    this.openModal({
      title: `Material "${mat.name}" đang được ${users.length} Object dùng`,
      bodyHtml: `
        <div>Chọn Material thay thế cho ${users.length} Object trước khi xóa:</div>
        <select id="mm-replace-sel" style="margin-top:8px;">${opts}</select>
      `,
      actions: [
        {
          label: 'Replace & Delete',
          className: 'danger',
          onClick: () => {
            const rep = document.getElementById('mm-replace-sel').value || null;
            this.commandManager.execute(
              new DeleteMaterialCommand({
                materialId,
                mode: 'replace',
                replacementMaterialId: rep,
              })
            );
            this.openMaterialManagerModal();
          },
        },
        { label: 'Cancel', onClick: () => this.openMaterialManagerModal() },
      ],
    });
  }

  openPrefabManagerModal() {
    const renderModal = () => {
      const prefabs = this.worldState.getPrefabs();
      const sel = this.worldState.getSelection();
      const listHtml = prefabs.length === 0
        ? '<div style="color:var(--text-faint);font-size:12px;">Chưa có Prefab nào.</div>'
        : prefabs.map((pf) => {
            const count = this.worldState.getObjectsByPrefab(pf.prefabId).length;
            return `
              <div class="scan-item" style="align-items:center;justify-content:space-between;gap:8px;">
                <div><strong>${this._escape(pf.name)}</strong> <span class="tree-meta">(${pf.nodes.length} nodes • Linked: ${count})</span></div>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="pf-inst-btn primary" data-pf-id="${this._escape(pf.prefabId)}">Đặt</button>
                  <button type="button" class="pf-edit-btn" data-pf-id="${this._escape(pf.prefabId)}">Sửa</button>
                  <button type="button" class="pf-del-btn danger" data-pf-id="${this._escape(pf.prefabId)}">Xóa</button>
                </div>
              </div>
            `;
          }).join('');

      this.openModal({
        title: `Prefab Manager (${prefabs.length})`,
        bodyHtml: `
          <div style="display:flex;gap:6px;margin-bottom:10px;">
            <input id="pf-new-name" type="text" placeholder="Tên Prefab mới..." style="flex:1;" />
            <button id="pf-create-btn" class="primary" type="button">+ Tạo từ Selection (${sel.length})</button>
          </div>
          <div class="scan-list">${listHtml}</div>
        `,
        actions: [{ label: 'Đóng', onClick: () => this.closeModal() }],
      });

      document.getElementById('pf-create-btn')?.addEventListener('click', () => {
        try {
          this.commandManager.execute(
            new CreatePrefabCommand({
              name: document.getElementById('pf-new-name').value || null,
              objectIds: sel,
            })
          );
          renderModal();
        } catch (err) {
          this.showToast(err.message, true);
        }
      });

      document.querySelectorAll('.pf-inst-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.commandManager.execute(
            new InstantiatePrefabCommand({ prefabId: btn.dataset.pfId })
          );
          this.closeModal();
        });
      });

      document.querySelectorAll('.pf-edit-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.openEditPrefabModal(btn.dataset.pfId);
        });
      });

      document.querySelectorAll('.pf-del-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.requestDeletePrefab(btn.dataset.pfId);
        });
      });
    };
    renderModal();
  }

  openEditPrefabModal(prefabId) {
    const pf = this.worldState.getPrefab(prefabId);
    if (!pf) return;
    const assets = this.worldState.getAssets();
    const assetOpts = assets
      .map((a) => `<option value="${this._escape(a.assetId)}">${this._escape(a.name)}</option>`)
      .join('');

    this.openModal({
      title: `Chỉnh sửa Prefab "${pf.name}"`,
      bodyHtml: `
        <div class="field-row"><label class="field-label">Tên Prefab</label>
          <input id="pf-edit-name" type="text" value="${this._escape(pf.name)}" />
        </div>
        <div class="field-row"><label class="field-label">Thêm node con vào Prefab (Asset):</label>
          <div style="display:flex;gap:6px;">
            <select id="pf-add-asset" style="flex:1;">${assetOpts}</select>
            <input id="pf-add-x" type="number" step="1" value="2" style="width:60px;" title="Offset X" />
          </div>
          <label class="checkbox-row" style="margin-top:6px;">
            <input id="pf-do-add-node" type="checkbox" /> <span>Thêm node con này khi lưu</span>
          </label>
        </div>
      `,
      actions: [
        {
          label: 'Cập nhật tất cả Instance',
          className: 'primary',
          onClick: () => this._commitEditPrefab(prefabId, 'update-instances'),
        },
        {
          label: 'Chỉ Prefab',
          onClick: () => this._commitEditPrefab(prefabId, 'prefab-only'),
        },
        { label: 'Hủy', onClick: () => this.openPrefabManagerModal() },
      ],
    });
  }

  _commitEditPrefab(prefabId, mode) {
    const pf = this.worldState.getPrefab(prefabId);
    if (!pf) return;
    const nextNodes = JSON.parse(JSON.stringify(pf.nodes));
    const doAdd = document.getElementById('pf-do-add-node')?.checked;
    if (doAdd) {
      const assetId = document.getElementById('pf-add-asset')?.value;
      const offsetX = Number(document.getElementById('pf-add-x')?.value) || 2;
      const rootNode = nextNodes.find((n) => !n.parentLocalId) || nextNodes[0];
      nextNodes.push({
        localId: `n_${Date.now()}_${nextNodes.length + 1}`,
        parentLocalId: rootNode.localId,
        type: 'object',
        name: 'PrefabChild',
        assetId,
        transform: { position: [offsetX, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        collision: { type: 'box', size: [1, 1, 1] },
        metadata: {},
      });
    }
    this.commandManager.execute(
      new UpdatePrefabCommand({
        prefabId,
        name: document.getElementById('pf-edit-name')?.value || pf.name,
        nodes: nextNodes,
        mode,
      })
    );
    this.closeModal();
    this.showToast(`Đã cập nhật Prefab (${mode}).`);
  }

  requestDeletePrefab(prefabId) {
    const pf = this.worldState.getPrefab(prefabId);
    if (!pf) return;
    const linked = this.worldState.getObjectsByPrefab(prefabId);
    if (linked.length === 0) {
      this.commandManager.execute(new DeletePrefabCommand({ prefabId, mode: 'block' }));
      this.openPrefabManagerModal();
      return;
    }

    this.openModal({
      title: `Prefab "${pf.name}" đang được dùng (${linked.length} node)`,
      bodyHtml: 'Bạn muốn gỡ liên kết (Unpack) giữ lại các Object trong World hay hủy?',
      actions: [
        {
          label: 'Unpack & Delete Prefab',
          className: 'danger',
          onClick: () => {
            this.commandManager.execute(new DeletePrefabCommand({ prefabId, mode: 'unpack' }));
            this.openPrefabManagerModal();
          },
        },
        { label: 'Cancel', onClick: () => this.openPrefabManagerModal() },
      ],
    });
  }

  _escape(str) {
    return String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }
}
