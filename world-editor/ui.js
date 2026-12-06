/**
 * UI Module — T-BEAT STUDIO (Phase 1–5)
 * Strictly reads from WorldState and dispatches Commands through CommandManager.
 * Includes Phase 5 AI World Builder panel, Asset Catalog modal, Ghost Preview controls,
 * Provenance badges, and Prompt History (all rendered safely via textContent).
 */

import * as THREE from 'three';
import {
  AddAssetCommand,
  ApplyBuildPlanCommand,
  ApplyWorldBlueprintCellBatchCommand,
  ApplyWorldBlueprintCommand,
  ArrayPlacementCommand,
  AssignObjectMaterialCommand,
  ChangeObjectZoneCommand,
  CreateBuildingCommand,
  CreateLightCommand,
  CreateLayerCommand,
  CreateMaterialCommand,
  CreateObjectCommand,
  CreateRegionCommand,
  CreatePrefabCommand,
  CreateSpawnPointCommand,
  CreateTerrainCommand,
  CreateTerrainTileSetCommand,
  ConvertLegacyTerrainToTilesCommand,
  CreateTriggerCommand,
  CreateZoneCommand,
  DeleteBuildPlanObjectsCommand,
  DeleteLightCommand,
  DeleteMaterialCommand,
  DeleteObjectsCommand,
  DeleteRegionCommand,
  DeletePrefabCommand,
  DeleteSpawnPointCommand,
  DeleteTerrainCommand,
  DeleteTriggerCommand,
  DeleteZoneCommand,
  DuplicateObjectCommand,
  DuplicateZoneCommand,
  GroupObjectsCommand,
  InstantiatePrefabCommand,
  PasteObjectsCommand,
  RemoveAssetCommand,
  RemoveAssetInstancesCommand,
  ReparentObjectCommand,
  RestoreCheckpointCommand,
  SnapToTerrainCommand,
  SmartAssignAssetsCommand,
  UngroupObjectCommand,
  UpdateAssetCatalogCommand,
  UpdateLightCommand,
  UpdateObjectCollisionCommand,
  UpdateObjectCommand,
  UpdatePrefabCommand,
  UpdateSpawnPointCommand,
  UpdateTriggerCommand,
  UpdateZoneCommand,
  runWorldTransaction,
} from './commands.js';
import {
  ASSET_ROLES,
  FACING_DIRECTIONS,
  PIVOT_TYPES,
  PLACEMENT_TYPES,
  STARTER_PACK_ASSETS,
  computeAssetCatalogFromBox,
  normalizeAssetCatalog,
} from './ai/catalog.js';
import {
  analyzeAssetMetadata,
  extractMaterialsAndInfoFromThreeObject,
} from './ai/assetAnalyzer.js';
import {
  AIWorldBuilderClient,
  buildMockPlan,
  sanitizeSecretText,
} from './ai/llmClient.js';
import { AIBuilderPreview } from './ai/preview.js';
import { AISettingsController } from './ui/aiSettings.js';
import {
  collectAreaReplaceTargets,
  collectZoneReplaceTargets,
  isAiObject,
  isEditedAiObject,
} from './ai/provenance.js';
import { expandBuildPlan } from './ai/scatter.js';
import {
  generateUniqueAssetName,
  scanFolderForAssets,
  stripExtension,
} from './folderImport.js';
import {
  atomicSaveProject,
  checkCrashRecovery,
  createMigrationBackup,
  deletePhysicalFileFromDirectoryHandle,
  downloadMigrationBackup,
  downloadWorldJSON,
  clearLocalAssetsFolderHandle,
  getLocalAssetsFolderHandle,
  isPhysicalDeleteSupported,
  listCheckpoints,
  parseAndValidateWorldJSONAsync,
  saveAssetBundleToIDB,
  saveCheckpoint,
  saveLocalAssetsFolderHandle,
  saveFolderAssetsToIDB,
  setCleanExitFlag,
  writeAutoSave,
} from './storage.js';
import { downloadWorldCellsZip, downloadWorldProjectZip, exportWorldProjectZip, importWorldCellsZip } from './zipArchive.js';
import { dryRunZoneWorldMigration, migrateZoneWorldToV2 } from './migration.js';
import { getTerrainTileKeys } from './terrainTiles.js';
import { ICONS, STRINGS, resolveCssVarHex } from './strings.js';
import { ThumbnailManager } from './thumbnails.js';
import { validateWorld } from './validation.js';
import {
  buildWorldBlueprintCellJobs,
  createMockWorldBlueprint,
  hashWorldSeed,
  resolveWorldBlueprintRoads,
  validateWorldBlueprint,
} from './ai/worldBlueprint.js';
import { mergeExpandedCellPlans, WorldBlueprintCellQueue } from './ai/worldBlueprintQueue.js';
import { ContentBrowserController } from './ui/contentBrowser.js';
import { DetailsController } from './ui/details.js';
import { importNonModelFiles } from './importers/pipeline.js';
import { detectImporter, getImporter, IMPORT_PRESETS } from './importers/registry.js';
import { LayoutManager } from './ui/layout.js';
import { MenuBarController } from './ui/menus.js';
import { OutlinerController } from './ui/outliner.js';
import { TooltipController } from './ui/tooltip.js';
import { ViewportUIController } from './ui/viewportUI.js';
import { isProceduralObject } from './state.js';
import {
  DEFAULT_SMART_GENERATE_CONFIG,
  getAllowedGeneratorTypes,
  normalizeSmartGenerateConfig,
} from './ai/generators/registry.js';

const SMART_GEN_STORAGE_KEY = 'tbeat_ai_smart_gen_v1';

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
    this.filterLayer = 'all';
    this.filterAsset = 'all';
    this.assetSearchQuery = '';
    this.assetTypeFilter = 'all';
    this.assetSort = 'recent';
    this.assetViewMode = 'grid'; // 'grid' | 'list'
    this.inspectorTab = 'all'; // 'all' | 'transform' | 'material'
    this.rightPanelTab = 'inspector'; // 'inspector' | 'ai-builder'
    this.aiPanelOpen = false;
    this.transformLocked = false;
    this.clipboard = null;
    this._lastClickedHierarchyId = null;
    this._grantedDirHandle = null;
    this._autoSaveTimer = null;
    this._autoSaveDebounce = null;

    this.collapsedTreeNodes = new Set();

    this._draggedObjectId = null;
    this._draggedAssetId = null;
    this._toastTimer = null;
    this._ctxTargetObjectId = null;
    this._lastCamQuatKey = '';
    this._fpsFrames = 0;
    this._fpsLastTime = performance.now();
    this._currentFps = 60;

    // Phase 5 AI Builder state
    this.aiSeed = Math.floor(10000 + Math.random() * 89999);
    this.aiClient = new AIWorldBuilderClient({
      onUsage: (u) => {
        this.logConsole(
          'info',
          `Gemini (${u.model}, ${u.schemaMode}): ${u.promptTokens} in / ${u.candidateTokens} out tokens${
            u.truncated ? ' [MAX_TOKENS]' : ''
          }.`
        );
        this.aiSettings?.syncFromClient();
      },
      onStateChange: () => {
        this.aiSettings?.syncFromClient();
      },
    });
    this.aiPreview = new AIBuilderPreview({ viewport, worldState });
    this._aiGenerating = false;
    this._worldBlueprintPreview = null;
    this._worldBlueprintQueue = null;
    this._blueprintBatchRunning = false;
    this._aiLastError = '';
    this._aiLastErrorMeta = null;
    this._measuredAssets = new Set();
    this.smartGenerateConfig = this._loadSmartGenerateConfig();

    this.thumbnailManager = new ThumbnailManager({ viewport, worldState });

    this.layoutManager = new LayoutManager({ ui: this });
    this.menuBar = new MenuBarController({ ui: this });
    this.outliner = new OutlinerController({ ui: this });
    this.details = new DetailsController({ ui: this });
    this.contentBrowser = new ContentBrowserController({ ui: this });
    this.viewportUI = new ViewportUIController({ ui: this });
    this.aiSettings = new AISettingsController({ ui: this });
    this.accordionState = this.details.accordionState;

    this._cacheElements();
    this._decorateIcons();
    this.tooltip = new TooltipController();
    this.tooltip.init();
    this.layoutManager.init();
    this.dockManager = this.layoutManager.dockManager;
    this.menuBar.init();
    this.outliner.init();
    this.details.init();
    this.contentBrowser.init();
    this.viewportUI.init();
    this._bindSplittersAndCollapse();
    this._bindToolbar();
    this._bindViewportControls();
    this._bindKeyboard();
    this._bindHierarchySearchAndDrop();
    this._bindContextMenu();
    this._bindBottomTabs();
    this._bindAiBuilder();
    this._setupAssetObserver();
    this._subscribeState();
    this._startPerfMonitor();

    this.viewport.onAssetLoadStateChanged = () => {
      this.renderAssets();
    };

    this.viewport.onAssetGeometryLoaded = (assetId, boxSize) => {
      if (this._measuredAssets.has(assetId)) return;
      this._measuredAssets.add(assetId);
      const asset = this.worldState.getAsset(assetId);
      if (!asset) return;
      const isDefaultSize =
        Array.isArray(asset.size) &&
        asset.size[0] === 2 &&
        asset.size[1] === 2 &&
        asset.size[2] === 2;
      if (isDefaultSize) {
        const computed = computeAssetCatalogFromBox(boxSize);
        this.worldState._patchAsset(assetId, computed);
      }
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
      appShell: document.getElementById('app-shell'),
      workspace: document.getElementById('workspace'),
      rightColumn: document.getElementById('right-column'),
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
      btnQuickAdd: document.getElementById('btn-quick-add'),
      btnModesMenu: document.getElementById('btn-modes-menu'),
      btnSettingsMenu: document.getElementById('btn-settings-menu'),
      btnUePlay: document.getElementById('btn-ue-play'),
      btnUePause: document.getElementById('btn-ue-pause'),
      btnUeStop: document.getElementById('btn-ue-stop'),
      btnArrayPlacement: document.getElementById('btn-array-placement'),
      btnGroup: document.getElementById('btn-group'),
      btnUngroup: document.getElementById('btn-ungroup'),
      btnOpenAiBuilder: document.getElementById('btn-open-ai-builder'),
      createEntitySelect: document.getElementById('create-entity-select'),
      btnMaterialsMgr: document.getElementById('btn-materials-mgr'),
      btnPrefabsMgr: document.getElementById('btn-prefabs-mgr'),
      btnTerrainBrush: document.getElementById('btn-terrain-brush'),
      btnFoliageBrush: document.getElementById('btn-foliage-brush'),
      btnSnapTerrain: document.getElementById('btn-snap-terrain'),
      btnToggleCollision: document.getElementById('btn-toggle-collision'),
      terrainBrushBar: document.getElementById('terrain-brush-bar'),
      foliageBrushBar: document.getElementById('foliage-brush-bar'),
      foliageBrushMode: document.getElementById('foliage-brush-mode'),
      foliageAssetSelect: document.getElementById('foliage-asset-select'),
      foliageRadius: document.getElementById('foliage-radius-input'),
      foliageDensity: document.getElementById('foliage-density-input'),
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
      inputLoadZip: document.getElementById('input-load-zip'),
      btnVpOptions: document.getElementById('btn-vp-options'),
      btnVpCamera: document.getElementById('btn-vp-camera'),
      btnVpLit: document.getElementById('btn-vp-lit'),
      btnVpShow: document.getElementById('btn-vp-show'),
      btnGizmoSpace: document.getElementById('btn-gizmo-space'),
      btnSnapGrid: document.getElementById('btn-snap-grid'),
      btnSnapRot: document.getElementById('btn-snap-rot'),
      btnSnapScale: document.getElementById('btn-snap-scale'),
      btnFocusObject: document.getElementById('btn-focus-object'),
      btnToggleGrid: document.getElementById('btn-toggle-grid'),
      btnToggleAxis: document.getElementById('btn-toggle-axis'),
      btnFullscreenViewport: document.getElementById('btn-fullscreen-viewport'),
      btnRunSelfTest: document.getElementById('btn-run-selftest'),
      btnBottomSelfTest: document.getElementById('btn-bottom-selftest'),
      btnRunGame: document.getElementById('btn-run-game'),
      btnWorldMap: document.getElementById('btn-world-map'),
      btnAxisX: document.getElementById('btn-axis-x'),
      btnAxisY: document.getElementById('btn-axis-y'),
      btnAxisZ: document.getElementById('btn-axis-z'),
      statusZoneName: document.getElementById('status-zone-name'),
      statusObjectsCount: document.getElementById('status-objects-count'),
      statusInstancedCount: document.getElementById('status-instanced-count'),
      statusFpsVal: document.getElementById('status-fps-val'),
      btnContentDrawer: document.getElementById('btn-content-drawer'),
      statusProblemsBtn: document.getElementById('status-problems-btn'),
      btnDrawerDock: document.getElementById('btn-drawer-dock'),
      btnDrawerClose: document.getElementById('btn-drawer-close'),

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
      btnAddLayer: document.getElementById('btn-add-layer'),
      activeLayerSelect: document.getElementById('active-layer-select'),
      btnAddRegion: document.getElementById('btn-add-region'),
      btnDeleteRegion: document.getElementById('btn-delete-region'),
      hierarchySearch: document.getElementById('hierarchy-search'),
      filterType: document.getElementById('filter-type'),
      filterZone: document.getElementById('filter-zone'),
      filterLayer: document.getElementById('filter-layer'),
      outlinerGroupBy: document.getElementById('outliner-group-by'),
      filterAsset: document.getElementById('filter-asset'),
      rootDropzone: document.getElementById('root-dropzone'),
      hierarchyList: document.getElementById('hierarchy-list'),
      contextMenu: document.getElementById('hierarchy-context-menu'),
      ctxDuplicate: document.getElementById('ctx-duplicate'),
      ctxRename: document.getElementById('ctx-rename'),
      ctxDelete: document.getElementById('ctx-delete'),

      btnCbImport: document.getElementById('btn-cb-import'),
      btnCbBack: document.getElementById('btn-cb-back'),
      btnCbForward: document.getElementById('btn-cb-forward'),
      btnCbViewOptions: document.getElementById('btn-cb-view-options'),
      btnImportGlb: document.getElementById('btn-import-glb'),
      inputImportGlb: document.getElementById('input-import-glb'),
      btnImportTexture: document.getElementById('btn-import-texture'),
      inputImportTexture: document.getElementById('input-import-texture'),
      btnImportFolder: document.getElementById('btn-import-folder'),
      inputImportFolder: document.getElementById('input-import-folder'),
      btnAnalyzeAssets: document.getElementById('btn-analyze-assets'),
      btnSmartAssign: document.getElementById('btn-smart-assign'),
      assetSearch: document.getElementById('asset-search'),
      assetTypeFilter: document.getElementById('asset-type-filter'),
      assetSortSelect: document.getElementById('asset-sort-select'),
      btnAssetViewGrid: document.getElementById('btn-asset-view-grid'),
      btnAssetViewList: document.getElementById('btn-asset-view-list'),
      assetCount: document.getElementById('asset-count'),
      catCountAll: document.getElementById('cat-count-all'),
      catCountModels: document.getElementById('cat-count-models'),
      assetList: document.getElementById('asset-list'),

      panelAiBuilder: document.getElementById('panel-ai-builder'),
      splitterAi: document.getElementById('splitter-ai'),
      btnCloseAiBuilder: document.getElementById('btn-close-ai-builder'),
      rightPanelTitle: document.getElementById('right-panel-title'),
      btnTabInspector: document.getElementById('btn-tab-inspector'),
      btnTabAiBuilder: document.getElementById('btn-tab-ai-builder'),
      rightPaneInspector: document.getElementById('right-pane-inspector'),
      rightPaneAi: document.getElementById('right-pane-ai'),

      inspectorHeaderEdit: document.getElementById('inspector-header-edit'),
      inspectorNameHeader: document.getElementById('inspector-name-header'),
      btnInspectorLock: document.getElementById('btn-inspector-lock'),
      inspectorTabs: document.getElementById('inspector-tabs'),
      inspectorBody: document.getElementById('inspector-body'),

      aiPromptInput: document.getElementById('ai-prompt-input'),
      aiSampleChips: document.getElementById('ai-sample-chips'),
      aiSmartGenEnabled: document.getElementById('ai-smart-gen-enabled'),
      aiSmartGenGroups: document.getElementById('ai-smart-gen-groups'),
      aiSmartGenStatus: document.getElementById('ai-smart-gen-status'),
      aiTargetMode: document.getElementById('ai-target-mode'),
      aiTargetZoneRow: document.getElementById('ai-target-zone-row'),
      aiTargetZone: document.getElementById('ai-target-zone'),
      aiTargetAreaRow: document.getElementById('ai-target-area-row'),
      aiTargetArea: document.getElementById('ai-target-area'),
      aiTargetRadius: document.getElementById('ai-target-radius'),
      aiSeedInput: document.getElementById('ai-seed-input'),
      btnAiRandomSeed: document.getElementById('btn-ai-random-seed'),
      btnAiToggleKey: document.getElementById('btn-ai-toggle-key'),
      btnAiClearKey: document.getElementById('btn-ai-clear-key'),
      btnAiTestConn: document.getElementById('btn-ai-test-conn'),
      btnAiRefreshModels: document.getElementById('btn-ai-refresh-models'),
      btnAiGenerate: document.getElementById('btn-ai-generate'),
      btnAiWorldBlueprint: document.getElementById('btn-ai-world-blueprint'),
      btnAiWorldBlueprintSample: document.getElementById('btn-ai-world-blueprint-sample'),
      btnAiCancel: document.getElementById('btn-ai-cancel'),
      btnAiMockPlan: document.getElementById('btn-ai-mock-plan'),
      btnAiLoadPack: document.getElementById('btn-ai-load-pack'),
      aiPlanPreviewHost: document.getElementById('ai-plan-preview'),
      aiWorldBlueprintPreviewHost: document.getElementById('ai-world-blueprint-preview'),
      aiHistoryCount: document.getElementById('ai-history-count'),
      aiHistoryList: document.getElementById('ai-history-list'),

      bottomDock: document.getElementById('bottom-dock'),
      btnToggleBottom: document.getElementById('btn-toggle-bottom'),
      problemsBadge: document.getElementById('problems-badge'),
      problemsList: document.getElementById('problems-list'),
      perfStats: document.getElementById('perf-stats'),
      consoleLogList: document.getElementById('console-log-list'),
      btnClearLog: document.getElementById('btn-clear-log'),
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
    // Main Toolbar (32x32px icon-only)
    this._setBtnContent(this.el.btnSave, ICONS.save);
    this._setBtnContent(this.el.btnUndo, ICONS.undo);
    this._setBtnContent(this.el.btnRedo, ICONS.redo);
    this._setBtnContent(this.el.btnAddObject, ICONS.plus);
    this._setBtnContent(this.el.btnQuickAdd, ICONS.plusBox);
    this._setBtnContent(this.el.btnModesMenu, ICONS.sliders);
    this._setBtnContent(this.el.btnUePlay, ICONS.play);
    this._setBtnContent(this.el.btnUePause, ICONS.pause);
    this._setBtnContent(this.el.btnUeStop, ICONS.stop);
    this._setBtnContent(this.el.btnRunGame, ICONS.check);
    this._setBtnContent(this.el.btnOpenAiBuilder, ICONS.sparkle);
    this._setBtnContent(this.el.btnDuplicate, ICONS.duplicate);
    this._setBtnContent(this.el.btnDelete, ICONS.trash);
    this._setBtnContent(this.el.btnSettingsMenu, ICONS.settings);

    // Viewport Toolbar (28x28px icon-only)
    this._setBtnContent(this.el.btnVpOptions, ICONS.menu);
    this._setBtnContent(this.el.btnVpCamera, ICONS.camera);
    this._setBtnContent(this.el.btnVpLit, ICONS.sun);
    this._setBtnContent(this.el.btnVpShow, ICONS.eyeOpen);
    this._setBtnContent(this.el.btnToggleCollision, ICONS.shield);
    this._setBtnContent(this.el.btnModeSelect, ICONS.select);
    this._setBtnContent(this.el.btnModeTranslate, ICONS.move);
    this._setBtnContent(this.el.btnModeRotate, ICONS.rotate);
    this._setBtnContent(this.el.btnModeScale, ICONS.scale);
    this._setBtnContent(this.el.btnGizmoSpace, ICONS.globe);
    this._setBtnContent(this.el.btnSnapGrid, ICONS.grid);
    this._setBtnContent(this.el.btnSnapRot, ICONS.rotate);
    this._setBtnContent(this.el.btnSnapScale, ICONS.scale);
    this._setBtnContent(this.el.btnFocusObject, ICONS.focus);
    this._setBtnContent(this.el.btnToggleGrid, ICONS.grid);
    this._setBtnContent(this.el.btnToggleAxis, ICONS.axis);
    this._setBtnContent(this.el.btnFullscreenViewport, ICONS.maximize);
    const speedIcon = document.querySelector('.vp-speed-icon');
    if (speedIcon) speedIcon.innerHTML = ICONS.camera;

    // Builder Panel
    this._setBtnContent(this.el.btnAiLoadPack, ICONS.package);
    this._setBtnContent(this.el.btnCloseAiBuilder, ICONS.close);
    this._setBtnContent(this.el.btnAiToggleKey, ICONS.eyeOpen);
    this._setBtnContent(this.el.btnAiClearKey, ICONS.trash);
    this._setBtnContent(this.el.btnAiTestConn, ICONS.zap);
    this._setBtnContent(this.el.btnAiRefreshModels, ICONS.refresh);
    this._setBtnContent(this.el.btnAiRandomSeed, ICONS.dice);
    this._setBtnContent(this.el.btnAiCancel, ICONS.close);

    // Hierarchy & Zone Bar
    this._setBtnContent(this.el.btnAddZone, ICONS.plus);
    this._setBtnContent(this.el.btnEditZone, ICONS.edit);
    this._setBtnContent(this.el.btnDupZone, ICONS.duplicate);
    this._setBtnContent(this.el.btnDelZone, ICONS.trash);
    if (this.el.btnCollapseHierarchy) this.el.btnCollapseHierarchy.textContent = '▾';

    // Details Panel
    this._setBtnContent(this.el.btnInspectorLock, ICONS.lock);
    if (this.el.btnCollapseInspector) this.el.btnCollapseInspector.textContent = '»';

    // Bottom Dock & Content Browser
    document.querySelectorAll('.bottom-tab-btn .tab-icon[data-icon]').forEach((el) => {
      const key = el.dataset.icon;
      if (key && ICONS[key]) el.innerHTML = ICONS[key];
    });
    this._setBtnContent(this.el.btnToggleBottom, ICONS.chevronDown);
    this._setBtnContent(this.el.btnCbImport, ICONS.upload);
    this._setBtnContent(this.el.btnCbBack, ICONS.arrowLeft);
    this._setBtnContent(this.el.btnCbForward, ICONS.arrowRight);
    this._setBtnContent(this.el.btnAnalyzeAssets, ICONS.tag);
    this._setBtnContent(this.el.btnImportGlb, ICONS.plus, 'Import GLB');
    this._setBtnContent(this.el.btnImportFolder, ICONS.open, 'Import Folder');
    this._setBtnContent(this.el.btnAssetViewGrid, ICONS.grid);
    this._setBtnContent(this.el.btnAssetViewList, ICONS.list);
    this._setBtnContent(this.el.btnCbViewOptions, ICONS.sliders);
    this._setBtnContent(this.el.btnClearLog, ICONS.trash);
    this._setBtnContent(this.el.btnRunSelfTest, ICONS.check);
    this._setBtnContent(this.el.btnBottomSelfTest, ICONS.check);
    this._setBtnContent(this.el.btnCloseSelfTest, ICONS.close);

    // Status Bar & Drawer
    const drawerIcon = this.el.btnContentDrawer?.querySelector('.drawer-btn-icon');
    if (drawerIcon) drawerIcon.innerHTML = ICONS.open;
    const alertIcon = this.el.statusProblemsBtn?.querySelector('.status-alert-icon');
    if (alertIcon) alertIcon.innerHTML = ICONS.alert;
    this._setBtnContent(this.el.btnDrawerDock, ICONS.layers);
    this._setBtnContent(this.el.btnDrawerClose, ICONS.close);
  }

  _bindSplittersAndCollapse() {
    this.el.btnCollapseHierarchy?.addEventListener('click', () => {
      const collapsed = this.el.panelHierarchy?.classList.toggle('collapsed');
      if (this.el.btnCollapseHierarchy) {
        this.el.btnCollapseHierarchy.textContent = collapsed ? '▸' : '▾';
      }
      if (this.el.rightColumn) {
        if (collapsed) {
          this.el.rightColumn.style.setProperty('--outliner-ratio', '30px');
          this.el.rightColumn.style.setProperty('--details-ratio', '1fr');
        } else {
          this.layoutManager?._apply();
        }
      }
      setTimeout(() => this.viewport.resize(), 20);
    });

    this.el.btnCollapseInspector?.addEventListener('click', () => {
      if (window.innerWidth <= 1099) {
        const nextPane =
          this.el.rightColumn?.dataset.mobilePane === 'details' ? 'outliner' : 'details';
        this.layoutManager?.setMobileRightPane(nextPane);
      } else {
        const collapsed = this.el.workspace?.classList.toggle('right-collapsed');
        this.el.panelInspector?.classList.toggle('collapsed', Boolean(collapsed));
        if (this.el.btnCollapseInspector) {
          this.el.btnCollapseInspector.textContent = collapsed ? '«' : '»';
        }
      }
      setTimeout(() => this.viewport.resize(), 20);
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
        this.renderAiZoneOptions();
        this.renderAiHistory();
        this._updateHud();
        this._scheduleAutoSaveDebounce();
      } else if (eventType === 'selection:changed') {
        this.renderHierarchy();
        this.renderInspector();
        this.renderToolbar();
      } else if (eventType === 'instance-selection:changed') {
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
      } else if (eventType === 'layers:changed' || eventType === 'regions:changed') {
        this.renderHierarchy();
        this.renderInspector();
        this._scheduleAutoSaveDebounce();
      } else if (eventType === 'layers:active-changed') {
        this.renderHierarchy();
        this._scheduleAutoSaveDebounce();
      } else if (eventType === 'history:changed') {
        this.renderToolbar();
      } else if (eventType === 'zone:active-changed') {
        this.renderHierarchy();
        this.renderAiZoneOptions();
      }
    });
  }

  _initPhase3Persistence() {
    this._autoSaveTimer = setInterval(() => {
      if (this.commandManager.isDirty) {
        this.triggerAutoSaveNow().catch(() => {});
      }
    }, 30000);

    const markClean = () => {
      setCleanExitFlag(true).catch(() => {});
    };
    window.addEventListener('pagehide', markClean);
    window.addEventListener('beforeunload', markClean);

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
      this.worldState.markAllCellsClean();
      this._updateSavedTimeLabel(result.savedAt);
      this.logConsole(
        'info',
        `Atomic Save thành công (checksum: ${result.manifest.checksum.slice(0, 12)}...).`
      );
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

  duplicateSelection() {
    const selection = this.worldState.getSelection();
    if (selection.length === 0) return;
    try {
      this.commandManager.execute(
        new DuplicateObjectCommand({ objectIds: selection })
      );
    } catch (err) {
      this.showToast(err.message, true);
    }
  }

  deleteSelection() {
    const selection = this.worldState.getSelection();
    if (selection.length === 0) return;
    if (selection.length > 1) {
      this.requestDeleteMultiple(selection);
    } else {
      this.requestDeleteObject(selection[0]);
    }
  }

  snapSelectionToTerrain() {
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
  }

  createWorldTerrainTiles() {
    if (!this.worldState.isOpenWorld) {
      this.showToast('Open World is required to create terrain tiles.', true);
      return;
    }
    if (this.worldState.getTerrainTileSets().length > 0) {
      this.showToast('World already has tiled terrain.', true);
      return;
    }
    try {
      const set = this.commandManager.execute(new CreateTerrainTileSetCommand());
      this.showToast(`Created world terrain tiles (${set.terrainSetId}).`);
    } catch (error) {
      this.showToast(error.message, true);
    }
  }

  openTerrainTileConversionModal() {
    if (!this.worldState.isOpenWorld) {
      this.showToast('Open World is required to convert terrain to tiles.', true);
      return;
    }
    const terrains = this.worldState.getTerrains();
    if (terrains.length === 0) {
      this.showToast('There are no legacy terrains to convert.', true);
      return;
    }
    const cellSize = this.worldState.getCellSize();
    const previews = terrains.map((terrain) => {
      const x = terrain.position?.[0] || 0;
      const z = terrain.position?.[2] || 0;
      const bounds = {
        minX: x - terrain.width / 2,
        maxX: x + terrain.width / 2,
        minZ: z - terrain.depth / 2,
        maxZ: z + terrain.depth / 2,
      };
      return { terrain, tileCount: getTerrainTileKeys(bounds, cellSize).length };
    });
    const previewRows = previews.map(({ terrain, tileCount }) =>
      `<div class="scan-item"><strong>${this._escape(terrain.name)}</strong><span>${terrain.width} × ${terrain.depth} m · ${terrain.resolution}² height samples · ${tileCount} tiles</span></div>`
    ).join('');
    const totalTiles = previews.reduce((sum, item) => sum + item.tileCount, 0);
    this.openModal({
      title: 'Convert Terrain to Tiles',
      bodyHtml: `<p>Preview only. The current terrain stays in place until a verified IndexedDB backup has been created.</p><div class="scan-list">${previewRows}</div><p>${terrains.length} legacy terrain heightmap(s) will become ${totalTiles} world-space tiles at ${cellSize} m per tile. The original data can be restored with Undo; a JSON backup will also be saved and downloaded.</p><div id="terrain-convert-status" role="status"></div>`,
      actions: [
        { label: 'Cancel', onClick: () => this.closeModal() },
        {
          label: 'Back Up and Convert',
          className: 'primary',
          onClick: async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            const status = document.getElementById('terrain-convert-status');
            if (status) status.textContent = 'Creating and verifying backup…';
            const backup = await createMigrationBackup(this.worldState.serializeWorld(), {
              confirmed: true,
              sourceName: 'terrain-before-conversion.json',
            });
            if (!backup.ok) {
              if (status) status.textContent = backup.errors?.join(' ') || 'Backup failed.';
              button.disabled = false;
              return;
            }
            const downloaded = downloadMigrationBackup(backup, 'terrain-before-conversion.json');
            this.closeModal();
            try {
              const result = this.commandManager.execute(new ConvertLegacyTerrainToTilesCommand({
                seed: this.worldState.getWorldSettings().worldSeed,
                tileSize: cellSize,
              }));
              this.showToast(`Converted ${terrains.length} terrain(s) into ${totalTiles} tiles; backup ${backup.checksum.slice(0, 10)} saved${downloaded.ok ? ' and downloaded' : ' in IndexedDB'}.`);
              this.logConsole('info', `Terrain conversion produced ${result.length} tiled terrain set(s); source backup ${backup.backupId} verified.`);
            } catch (error) {
              this.showToast(`Conversion failed; verified backup ${backup.backupId} is preserved. ${error.message}`, true, 8000);
            }
          },
        },
      ],
    });
  }

  async exportWorldJson() {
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
  }

  async exportWorldZip() {
    const result = await downloadWorldCellsZip(this.worldState, 'world-open-world.zip');
    if (!result.ok) {
      this.showValidationErrorsModal('Không thể Export Open World .zip', result.errors || []);
      return;
    }
    this.logConsole('info', `Export ZIP: ${result.cellCount} Cell đã checksum.`);
    this.showToast(`Đã xuất ${result.cellCount} Cell cùng Manifest.`);
  }

  async exportWorldProjectPackage() {
    const result = await downloadWorldProjectZip(this.worldState, 'world-project.zip');
    if (!result.ok) {
      this.showValidationErrorsModal('Không thể Export Project ZIP', result.errors || []);
      return;
    }
    this.logConsole('info', `Export Project ZIP: ${result.assetCount} Asset, ${result.fileCount} file trong archive.`);
    this.showToast(`Đã xuất world-project.zip gồm bản đồ và ${result.assetCount} Asset.`);
  }

  async connectLocalAssetsFolder() {
    if (!isPhysicalDeleteSupported()) {
      this.showToast('Trình duyệt này không hỗ trợ cấp quyền thư mục. Hãy mở app bằng Edge hoặc Chrome.', true);
      return null;
    }
    try {
      const handle = await window.showDirectoryPicker({ id: 'world-editor-assets-folder', mode: 'readwrite' });
      const permission = await handle.requestPermission({ mode: 'readwrite' });
      if (permission !== 'granted') {
        this.showToast('Chưa được cấp quyền đọc/ghi thư mục.', true);
        return null;
      }
      await saveLocalAssetsFolderHandle(handle);
      this._grantedDirHandle = handle;
      this.contentBrowser?.setLocalAssetsFolder(handle, permission);
      this.showToast(`Đã kết nối thư mục tài nguyên “${handle.name}”.`);
      return handle;
    } catch (error) {
      if (error?.name !== 'AbortError') this.showToast(`Không thể kết nối thư mục: ${error.message}`, true);
      return null;
    }
  }

  async _getLocalAssetsFolderFor(mode = 'read') {
    let handle = this._grantedDirHandle || await getLocalAssetsFolderHandle();
    if (!handle) {
      this.showToast('Hãy kết nối thư mục Assets trước.', true);
      return null;
    }
    const permissionMode = mode === 'readwrite' ? 'readwrite' : 'read';
    let permission = await handle.queryPermission({ mode: permissionMode });
    if (permission !== 'granted') permission = await handle.requestPermission({ mode: permissionMode });
    if (permission !== 'granted') {
      this.contentBrowser?.setLocalAssetsFolder(handle, permission);
      this.showToast('Trình duyệt chưa cấp quyền cho thư mục này.', true);
      return null;
    }
    this._grantedDirHandle = handle;
    this.contentBrowser?.setLocalAssetsFolder(handle, permission);
    return handle;
  }

  async importFromLocalAssetsFolder() {
    const directory = await this._getLocalAssetsFolderFor('read');
    if (!directory) return;
    const files = [];
    const walk = async (dir, relative = '') => {
      for await (const [name, entry] of dir.entries()) {
        const next = relative ? `${relative}/${name}` : name;
        if (entry.kind === 'directory') await walk(entry, next);
        else if (entry.kind === 'file') {
          const source = await entry.getFile();
          const file = new File([source], source.name, { type: source.type, lastModified: source.lastModified });
          try { Object.defineProperty(file, 'webkitRelativePath', { value: `${directory.name}/${next}` }); } catch { /* best effort for browser folder scanner */ }
          files.push(file);
        }
      }
    };
    try {
      await walk(directory);
      if (!files.length) {
        this.showToast('Thư mục được cấp quyền chưa có file.', true);
        return;
      }
      const detections = await Promise.all(files.map(async (file) => ({ file, detection: await detectImporter(file) })));
      const mediaFiles = detections.filter(({ detection }) => detection.importer && detection.type !== 'model').map(({ file }) => file);
      if (mediaFiles.length) await this.importAssetFromFiles(mediaFiles);
      if (detections.some(({ detection }) => detection.type === 'model')) await this.scanAndShowFolderImport(files);
      else if (!mediaFiles.length) this.showToast('Không tìm thấy định dạng Asset được hỗ trợ.', true);
    } catch (error) {
      this.showToast(`Không thể đọc thư mục tài nguyên: ${error.message}`, true);
    }
  }

  async exportProjectPackageToLocalAssetsFolder() {
    const directory = await this._getLocalAssetsFolderFor('readwrite');
    if (!directory) return;
    const result = await exportWorldProjectZip(this.worldState);
    if (!result.ok) {
      this.showValidationErrorsModal('Không thể Export Project ZIP', result.errors || []);
      return;
    }
    try {
      const fileHandle = await directory.getFileHandle('world-project.zip', { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(result.bytes);
      await writable.close();
      this.logConsole('info', `Export Project ZIP vào thư mục ${directory.name}: ${result.assetCount} Asset.`);
      this.showToast(`Đã lưu world-project.zip vào “${directory.name}”.`);
    } catch (error) {
      this.showToast(`Không ghi được ZIP vào thư mục: ${error.message}`, true);
    }
  }

  async disconnectLocalAssetsFolder() {
    await clearLocalAssetsFolderHandle();
    this._grantedDirHandle = null;
    this.contentBrowser?.setLocalAssetsFolder(null, 'denied');
    this.showToast('Đã ngắt kết nối thư mục tài nguyên. File trong máy không bị xóa.');
  }

  openWorldMapModal() {
    if (!this.worldState.isOpenWorld) return false;
    this.openModal({
      title: 'World Map',
      bodyHtml: `<div><canvas id="world-map-canvas" class="world-map-canvas" width="960" height="560" aria-label="World Map"></canvas><div id="world-map-status" class="world-map-status"></div><div style="margin-top:8px;color:var(--text-faint);font-size:11px;">Cell xanh: đang nạp · Cell cam: đã chỉnh sửa · Click bản đồ để bay camera tới vị trí.</div></div>`,
      actions: [{ label: 'Đóng', onClick: () => this.closeModal() }],
    });
    const canvas = document.getElementById('world-map-canvas');
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return false;

    const palette = {
      temperate_forest: '#2f855a', forest: '#2f855a', ocean: '#2563eb', water: '#2563eb',
      desert: '#b7791f', mountains: '#64748b', hills: '#8b9a58', plains: '#5d8a58',
      urban: '#8b5cf6', snow: '#bae6fd',
    };
    const bounds = () => {
      const settings = this.worldState.getWorldSettings();
      const origin = settings.worldOrigin || [0, 0];
      const size = settings.worldSize || [4096, 4096];
      return { minX: origin[0] - size[0] / 2, maxX: origin[0] + size[0] / 2, minZ: origin[1] - size[1] / 2, maxZ: origin[1] + size[1] / 2 };
    };
    const draw = () => {
      if (!canvas.isConnected) return;
      const mapBounds = bounds();
      const width = canvas.width;
      const height = canvas.height;
      const mapX = (x) => ((x - mapBounds.minX) / Math.max(1, mapBounds.maxX - mapBounds.minX)) * width;
      const mapY = (z) => ((mapBounds.maxZ - z) / Math.max(1, mapBounds.maxZ - mapBounds.minZ)) * height;
      const cellSize = this.worldState.getCellSize();
      const loaded = new Set(this.viewport.getLoadedCellKeys());
      const dirty = new Set(this.worldState.getDirtyCellKeys());
      context.clearRect(0, 0, width, height);
      context.fillStyle = '#07111f';
      context.fillRect(0, 0, width, height);
      const minCellX = Math.floor(mapBounds.minX / cellSize);
      const maxCellX = Math.floor((mapBounds.maxX - 1e-9) / cellSize);
      const minCellZ = Math.floor(mapBounds.minZ / cellSize);
      const maxCellZ = Math.floor((mapBounds.maxZ - 1e-9) / cellSize);
      for (let x = minCellX; x <= maxCellX; x += 1) {
        for (let z = minCellZ; z <= maxCellZ; z += 1) {
          const key = `${x},${z}`;
          const left = mapX(x * cellSize);
          const right = mapX((x + 1) * cellSize);
          const top = mapY((z + 1) * cellSize);
          const bottom = mapY(z * cellSize);
          context.fillStyle = dirty.has(key) ? '#c56b24' : loaded.has(key) ? '#176a91' : '#172638';
          context.fillRect(left, top, right - left, bottom - top);
          context.strokeStyle = '#46566a';
          context.lineWidth = 1;
          context.strokeRect(left, top, right - left, bottom - top);
        }
      }
      const regions = this.worldState.getRegions().sort((a, b) => (a.priority || 0) - (b.priority || 0));
      for (const region of regions) {
        const shape = region.shape;
        if (!shape) continue;
        context.beginPath();
        if (shape.type === 'polygon' && shape.points?.length) {
          shape.points.forEach(([x, z], index) => index ? context.lineTo(mapX(x), mapY(z)) : context.moveTo(mapX(x), mapY(z)));
          context.closePath();
        } else if (shape.type === 'rectangle') {
          context.rect(mapX(shape.min[0]), mapY(shape.max[1]), mapX(shape.max[0]) - mapX(shape.min[0]), mapY(shape.min[1]) - mapY(shape.max[1]));
        } else if (shape.type === 'circle') {
          const rx = Math.abs(mapX(shape.center[0] + shape.radius) - mapX(shape.center[0]));
          const ry = Math.abs(mapY(shape.center[1] + shape.radius) - mapY(shape.center[1]));
          context.ellipse(mapX(shape.center[0]), mapY(shape.center[1]), rx, ry, 0, 0, Math.PI * 2);
        } else continue;
        context.fillStyle = `${palette[region.biome] || '#64748b'}30`;
        context.fill();
        context.strokeStyle = palette[region.biome] || '#94a3b8';
        context.lineWidth = 2;
        context.stroke();
      }
      const blueprint = this.worldState.getWorldBlueprint?.();
      if (blueprint) {
        for (const road of resolveWorldBlueprintRoads(blueprint)) {
          context.beginPath();
          road.points.forEach(([x, z], index) => index ? context.lineTo(mapX(x), mapY(z)) : context.moveTo(mapX(x), mapY(z)));
          context.strokeStyle = road.type === 'paved' ? '#e2e8f0' : '#a78b65';
          context.lineWidth = road.type === 'paved' ? 2.5 : 1.5;
          context.stroke();
        }
        for (const river of blueprint.rivers || []) {
          context.beginPath();
          river.points.forEach(([x, z], index) => index ? context.lineTo(mapX(x), mapY(z)) : context.moveTo(mapX(x), mapY(z)));
          context.strokeStyle = '#38bdf8';
          context.lineWidth = Math.max(2, river.width / 8);
          context.stroke();
        }
        for (const settlement of blueprint.settlements || []) {
          context.fillStyle = '#fbbf24';
          context.beginPath();
          context.arc(mapX(settlement.pos[0]), mapY(settlement.pos[1]), 4, 0, Math.PI * 2);
          context.fill();
        }
      }
      context.fillStyle = '#f8fafc';
      for (const object of this.worldState.getObjects()) {
        const [x, , z] = object.transform.position;
        if (x < mapBounds.minX || x > mapBounds.maxX || z < mapBounds.minZ || z > mapBounds.maxZ) continue;
        context.beginPath();
        context.arc(mapX(x), mapY(z), 2.5, 0, Math.PI * 2);
        context.fill();
      }
      const camera = this.viewport.getCameraWorldPosition();
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.viewport.camera.quaternion);
      const cx = mapX(camera.x);
      const cy = mapY(camera.z);
      const headingX = forward.x;
      const headingY = -forward.z;
      context.fillStyle = '#facc15';
      context.beginPath();
      context.moveTo(cx + headingX * 12, cy + headingY * 12);
      context.lineTo(cx - headingY * 6 - headingX * 5, cy + headingX * 6 - headingY * 5);
      context.lineTo(cx + headingY * 6 - headingX * 5, cy - headingX * 6 - headingY * 5);
      context.closePath();
      context.fill();
      const stats = this.viewport.getSceneStats();
      const estimatedMemoryMB = ((stats.geometries || 0) * 0.25 + (stats.textures || 0) * 1.5).toFixed(1);
      const status = document.getElementById('world-map-status');
      if (status) status.innerHTML = `<span>${stats.loadedCellCount}/${stats.totalCellCount} Cell loaded</span><span>${dirty.size} Cell dirty</span><span>${this._currentFps.toFixed(0)} FPS</span><span>GPU estimate ${estimatedMemoryMB} / ${stats.memoryBudgetMB} MB</span>`;
      setTimeout(draw, 500);
    };
    canvas.addEventListener('click', (event) => {
      const rect = canvas.getBoundingClientRect();
      const clickedBounds = bounds();
      const x = clickedBounds.minX + ((event.clientX - rect.left) / rect.width) * (clickedBounds.maxX - clickedBounds.minX);
      const z = clickedBounds.maxZ - ((event.clientY - rect.top) / rect.height) * (clickedBounds.maxZ - clickedBounds.minZ);
      this.viewport.focusWorldPosition([x, 0, z]);
    });
    draw();
    return true;
  }

  runWorldValidationCheck() {
    const check = validateWorld(this.worldState.serializeWorld());
    if (!check.valid) {
      this.openBottomTab('problems');
      this.showValidationErrorsModal('World chưa sẵn sàng chạy thử', check.errors);
      return false;
    }
    const spawns = this.worldState.getSpawnPoints();
    const objCount = this.worldState.getObjects().length;
    if (spawns.length > 0) {
      this.selectWorldEntity('spawn', spawns[0].spawnId);
    }
    this.logConsole(
      'info',
      `Validate World OK: ${objCount} objects, ${spawns.length} spawn point(s), ${this.worldState.getZones().length} zone(s).`
    );
    this.showToast(
      `World hợp lệ (${objCount} Object, ${spawns.length} Spawn Point) — sẵn sàng triển khai!`
    );
    return true;
  }

  _bindToolbar() {
    this.el.btnAddObject?.addEventListener('click', () => {
      const assetId =
        this.selectedAssetId || this.worldState.getAssets()[0]?.assetId;
      if (!assetId) {
        this.showToast('Chưa có Asset nào trong Library.', true);
        return;
      }
      try {
        this.commandManager.execute(new CreateObjectCommand({ assetId }));
        this.menuBar?.recordRecentAsset(assetId);
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    this.el.btnArrayPlacement?.addEventListener('click', () => {
      this.openArrayPlacementModal();
    });

    this.el.btnGroup?.addEventListener('click', () => {
      this.groupSelection();
    });

    this.el.btnUngroup?.addEventListener('click', () => {
      this.ungroupSelection();
    });

    this.el.btnOpenAiBuilder?.addEventListener('click', () => {
      this.setAiPanelOpen(!this.aiPanelOpen);
    });

    this.el.btnCloseAiBuilder?.addEventListener('click', () => {
      this.setAiPanelOpen(false);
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
      this.viewportUI?.toggleCollisionVisible();
    });

    this.el.btnTerrainBrush?.addEventListener('click', () => {
      this.toggleTerrainBrushMode();
    });

    this.el.btnFoliageBrush?.addEventListener('click', () => this.toggleFoliageBrushMode());
    const syncFoliageBrush = () => this.viewport.setFoliageBrushConfig({
      enabled: this.el.btnFoliageBrush?.classList.contains('active-toggle'),
      mode: this.el.foliageBrushMode?.value || 'paint',
      assetId: this.el.foliageAssetSelect?.value || null,
      radius: Number(this.el.foliageRadius?.value) || 12,
      density: Number(this.el.foliageDensity?.value) || 0.1,
    });
    this.el.foliageBrushMode?.addEventListener('change', syncFoliageBrush);
    this.el.foliageAssetSelect?.addEventListener('change', syncFoliageBrush);
    this.el.foliageRadius?.addEventListener('change', syncFoliageBrush);
    this.el.foliageDensity?.addEventListener('change', syncFoliageBrush);

    const syncBrushInputs = () => {
      const enabled = this.viewport._brushConfig?.enabled || false;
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
      this.snapSelectionToTerrain();
    });

    this.el.btnDuplicate?.addEventListener('click', () => {
      this.duplicateSelection();
    });

    this.el.btnDelete?.addEventListener('click', () => {
      this.deleteSelection();
    });

    this.el.btnUndo?.addEventListener('click', () => {
      this.commandManager.undo();
    });

    this.el.btnRedo?.addEventListener('click', () => {
      this.commandManager.redo();
    });

    const setGizmo = (mode) => {
      this.viewport.setGizmoMode(mode);
      this.el.btnModeSelect?.classList.toggle('active', mode === 'select');
      this.el.btnModeTranslate?.classList.toggle('active', mode === 'translate');
      this.el.btnModeRotate?.classList.toggle('active', mode === 'rotate');
      this.el.btnModeScale?.classList.toggle('active', mode === 'scale');
    };

    this.el.btnModeSelect?.addEventListener('click', () => setGizmo('select'));
    this.el.btnModeTranslate?.addEventListener('click', () => setGizmo('translate'));
    this.el.btnModeRotate?.addEventListener('click', () => setGizmo('rotate'));
    this.el.btnModeScale?.addEventListener('click', () => setGizmo('scale'));
    this._setGizmoUi = setGizmo;

    // Validate World button -> validate WorldState & summarize playtest readiness
    this.el.btnRunGame?.addEventListener('click', () => {
      this.runWorldValidationCheck();
    });

    this.el.btnWorldMap?.addEventListener('click', () => this.openWorldMapModal());

    this.el.btnSave?.addEventListener('click', async () => {
      await this.performAtomicSave();
    });

    this.el.btnCheckpoints?.addEventListener('click', async () => {
      await this.openCheckpointsModal();
    });

    this.el.btnExportJson?.addEventListener('click', async () => {
      await this.exportWorldJson();
    });

    this.el.btnLoad?.addEventListener('click', () => {
      if (!this.el.inputLoadJson) return;
      this.el.inputLoadJson.value = '';
      this.el.inputLoadJson.click();
    });

    this.el.inputLoadJson?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const result = await parseAndValidateWorldJSONAsync(text);
      if (!result.ok) {
        this.showValidationErrorsModal('Không thể Load world.json (Lỗi/Sai Manifest)', result.errors);
        return;
      }
      if (result.data.schemaVersion !== 2) {
        const dryRun = dryRunZoneWorldMigration(result.data);
        const risksHtml = dryRun.risks?.length
          ? `<ul class="error-list">${dryRun.risks.map((risk) => `<li>${this._escape(risk)}</li>`).join('')}</ul>`
          : '<p>Không phát hiện rủi ro di trú từ Zone.</p>';
        this.openModal({
          title: `File Zone cũ: ${file.name}`,
          bodyHtml: `Tệp này dùng schema Zone v${dryRun.schemaVersion ?? 1}. Dry-run không thay đổi dữ liệu.<ul class="error-list"><li>${dryRun.counts?.zones ?? 0} Zone</li><li>${dryRun.counts?.objects ?? 0} Object</li><li>${dryRun.counts?.projectedCells ?? 0} Cell dự kiến</li><li>${dryRun.counts?.objectsOutsideZones ?? 0} Object ngoài Zone</li><li>${dryRun.counts?.overlappingZonePairs ?? 0} cặp Zone chồng lấn</li><li>${dryRun.counts?.oversizedTerrains ?? 0} Terrain lớn hơn Cell</li><li>${dryRun.counts?.invalidReferences ?? 0} tham chiếu bất thường</li></ul>${risksHtml}<p>Chọn di trú sẽ tải bản sao lưu JSON và ghi thêm bản sao vào IndexedDB trước khi tạo bản World v2 mới.</p>`,
          actions: [
            ...(dryRun.ok ? [{
              label: 'Sao lưu và di trú sang v2',
              className: 'primary',
              onClick: async () => {
                this.closeModal();
                const backup = await createMigrationBackup(result.data, {
                  confirmed: true,
                  sourceName: file.name,
                });
                if (!backup.ok) {
                  this.showValidationErrorsModal('Không thể sao lưu trước di trú', backup.errors || []);
                  return;
                }
                const download = downloadMigrationBackup(backup);
                if (!download.ok) {
                  this.showValidationErrorsModal('Không thể tải file backup; di trú đã dừng', download.errors || []);
                  return;
                }
                const migration = migrateZoneWorldToV2(result.data);
                if (!migration.ok) {
                  this.showValidationErrorsModal('Không thể tạo bản World v2; bản gốc vẫn được giữ', migration.errors || []);
                  return;
                }
                const validation = validateWorld(migration.data);
                if (!validation.valid) {
                  this.showValidationErrorsModal('Bản World v2 không qua validation; bản gốc vẫn được giữ', validation.errors);
                  return;
                }
                await this._loadImportedWorld(file.name, migration.data);
                this.showToast(`Đã tạo bản v2. Backup: ${backup.filename}`);
              },
            }] : []),
            {
              label: 'Mở file ở chế độ Zone cũ',
              onClick: async () => {
                this.closeModal();
                await this._loadImportedWorld(file.name, result.data);
              },
            },
            { label: 'Hủy', onClick: () => this.closeModal() },
          ],
        });
        return;
      }

      await this._loadImportedWorld(file.name, result.data);
    });

    this.el.inputLoadZip?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const result = await importWorldCellsZip(await file.arrayBuffer());
        if (!result.ok) {
          this.showValidationErrorsModal('Không thể Load Open World .zip', result.errors || []);
          return;
        }
        await this._loadImportedWorld(file.name, result.data);
        this.showToast(`Đã Load ${result.cellCount} Cell (${result.objectCount} Object) từ ZIP.`);
      } catch (error) {
        this.showValidationErrorsModal('Không thể Load Open World .zip', [error.message]);
      }
    });

    this.el.btnImportGlb?.addEventListener('click', () => {
      this._reimportTargetAssetId = null;
      if (!this.el.inputImportGlb) return;
      this.el.inputImportGlb.value = '';
      this.el.inputImportGlb.click();
    });

    this.el.btnImportTexture?.addEventListener('click', () => {
      if (!this.el.inputImportTexture) return;
      this.el.inputImportTexture.value = '';
      this.el.inputImportTexture.click();
    });

    this.el.inputImportTexture?.addEventListener('change', async (e) => {
      const files = e.target.files;
      if (!files?.length) return;
      await this.importAssetFromFiles(files);
      e.target.value = '';
    });

    this.el.inputImportGlb?.addEventListener('change', async (e) => {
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
          this.aiPreview.clear();
          this.worldState.replaceWorldData(pending.data);
          this.commandManager.clearHistory({ markClean: true });
          this.showToast(`Đã tải ${pending.fileName} thành công.`);
        }
      }
    });

    this.el.btnImportFolder?.addEventListener('click', () => {
      if (!this.el.inputImportFolder) return;
      this.el.inputImportFolder.value = '';
      this.el.inputImportFolder.click();
    });

    this.el.inputImportFolder?.addEventListener('change', async (e) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;
      await this.scanAndShowFolderImport(files);
    });

    this.el.assetSearch?.addEventListener('input', (e) => {
      this.assetSearchQuery = e.target.value.trim().toLowerCase();
      this.renderAssets();
    });

    this.el.assetTypeFilter?.addEventListener('change', (e) => {
      this.assetTypeFilter = e.target.value;
      this.renderAssets();
    });

    this.el.assetSortSelect?.addEventListener('change', (e) => {
      this.assetSort = e.target.value;
      this.renderAssets();
    });

    this.el.btnAssetViewGrid?.addEventListener('click', () => {
      this.assetViewMode = 'grid';
      this.el.btnAssetViewGrid.classList.add('active-toggle');
      this.el.btnAssetViewList?.classList.remove('active-toggle');
      this.renderAssets();
    });

    this.el.btnAssetViewList?.addEventListener('click', () => {
      this.assetViewMode = 'list';
      this.el.btnAssetViewList.classList.add('active-toggle');
      this.el.btnAssetViewGrid?.classList.remove('active-toggle');
      this.renderAssets();
    });

    this.triggerSelfTests = async () => {
      this.openBottomTab('assets');
      this.showToast('Đang chạy Self-Test (vui lòng đợi)...');
      if (this.el.selfTestSummary) {
        this.el.selfTestSummary.textContent = 'SELF-TEST: Đang chạy...';
        this.el.selfTestSummary.style.color = 'var(--cyan)';
      }
      if (this.el.selfTestResults) {
        this.el.selfTestResults.innerHTML = '';
      }
      const report = await this.runSelfTests();
      this.openBottomTab('console');
      this.renderSelfTestReport(report);
      return report;
    };

    this.el.btnRunSelfTest?.addEventListener('click', () => this.triggerSelfTests());
    this.el.btnBottomSelfTest?.addEventListener('click', () => this.triggerSelfTests());

    this.el.btnCloseSelfTest?.addEventListener('click', () => {
      this.layoutManager?.setBottomCollapsed(true);
    });
  }

  _bindViewportControls() {
    let gridOn = true;
    let axisOn = true;

    this.el.btnFocusObject?.addEventListener('click', () => {
      this.viewport.focusSelection();
    });

    this.el.btnToggleGrid?.addEventListener('click', () => {
      gridOn = !gridOn;
      this.viewport.setGridVisible(gridOn);
      this.el.btnToggleGrid.classList.toggle('active-toggle', gridOn);
    });

    this.el.btnToggleAxis?.addEventListener('click', () => {
      axisOn = !axisOn;
      this.viewport.setAxesVisible(axisOn);
      this.el.btnToggleAxis.classList.toggle('active-toggle', axisOn);
    });

    this.el.btnFullscreenViewport?.addEventListener('click', () => {
      this.layoutManager?.toggleMaximizeViewport();
    });

    this.el.cameraSelect?.addEventListener('change', (e) => {
      this.viewportUI?.selectCameraPreset(e.target.value);
    });

    this.el.shadingSelect?.addEventListener('change', (e) => {
      this.viewportUI?.selectShadingMode(e.target.value);
    });

    this.el.btnInspectorLock?.addEventListener('click', () => {
      this.transformLocked = !this.transformLocked;
      this.el.btnInspectorLock.classList.toggle('active-toggle', this.transformLocked);
      this.renderInspector();
    });

    this.el.inspectorNameHeader?.addEventListener('change', () => {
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

  // ==================== PHASE 5: AI WORLD BUILDER PANEL ====================

  _bindAiBuilder() {
    this.el.btnTabInspector?.addEventListener('click', () => {
      this.setRightPanelTab('inspector');
    });
    this.el.btnTabAiBuilder?.addEventListener('click', () => {
      this.setRightPanelTab('ai-builder');
    });

    if (this.el.aiSeedInput) {
      this.el.aiSeedInput.value = String(this.aiSeed);
      this.el.aiSeedInput.addEventListener('change', () => {
        const val = Number.parseInt(this.el.aiSeedInput.value, 10);
        this.aiSeed = Number.isFinite(val) && val > 0 ? val : 12345;
        this.el.aiSeedInput.value = String(this.aiSeed);
      });
    }

    this.el.btnAiRandomSeed?.addEventListener('click', () => {
      this.aiSeed = Math.floor(10000 + Math.random() * 89999);
      if (this.el.aiSeedInput) this.el.aiSeedInput.value = String(this.aiSeed);
    });

    this.el.aiTargetMode?.addEventListener('change', () => {
      this.renderAiZoneOptions();
    });
    this.el.aiTargetArea?.addEventListener('change', () => this.renderAiZoneOptions());

    if (this.el.aiSampleChips) {
      this.el.aiSampleChips.innerHTML = '';
      for (const sample of STRINGS.aiBuilder.samplePrompts) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ai-sample-chip';
        btn.textContent = sample;
        btn.addEventListener('click', () => {
          if (this.el.aiPromptInput) {
            this.el.aiPromptInput.value = sample;
            this.el.aiPromptInput.focus();
          }
        });
        this.el.aiSampleChips.appendChild(btn);
      }
    }

    this.el.btnAiGenerate?.addEventListener('click', () => {
      this.generateAiPlan();
    });

    this.el.btnAiWorldBlueprint?.addEventListener('click', () => {
      this.generateWorldBlueprint();
    });

    this.el.btnAiWorldBlueprintSample?.addEventListener('click', () => {
      this.generateWorldBlueprint({ offline: true });
    });

    this.el.btnAiCancel?.addEventListener('click', () => {
      this.cancelAiRequest();
    });

    this.el.btnAiMockPlan?.addEventListener('click', () => {
      this.generateMockAiPlan();
    });

    this.el.btnAiLoadPack?.addEventListener('click', () => {
      const added = this.loadStarterAssetPack();
      if (added > 0) {
        this.showToast(`Đã nạp ${added} Asset GLB mẫu vào Library.`);
      } else {
        this.showToast('Tất cả Asset GLB mẫu đã có sẵn trong Library.');
      }
    });

    this.el.btnAnalyzeAssets?.addEventListener('click', () => {
      const res = this.analyzeAllAssets();
      this.showToast(`Đã phân tích Role/Style/Materials cho ${res.analyzedCount} Asset.`);
    });
    this.el.btnSmartAssign?.addEventListener('click', () => this.openSmartAssignPreview());

    this.el.aiSmartGenEnabled?.addEventListener('change', () => {
      this.smartGenerateConfig.enabled = Boolean(this.el.aiSmartGenEnabled.checked);
      this._saveSmartGenerateConfig();
      this._renderSmartGenerateControls();
    });

    document.querySelectorAll('#ai-smart-gen-groups input[data-sg-group]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const gKey = cb.dataset.sgGroup;
        if (gKey && gKey in DEFAULT_SMART_GENERATE_CONFIG.groups) {
          this.smartGenerateConfig.groups[gKey] = Boolean(cb.checked);
          this._saveSmartGenerateConfig();
          this._renderSmartGenerateControls();
        }
      });
    });

    this.aiSettings?.init();
    this._renderSmartGenerateControls();
    this.renderAiZoneOptions();
    this.renderAiPreviewCard();
    this.renderWorldBlueprintPreview();
    this.renderAiHistory();
  }

  _loadSmartGenerateConfig() {
    try {
      const raw = localStorage.getItem(SMART_GEN_STORAGE_KEY);
      if (raw) {
        return normalizeSmartGenerateConfig(JSON.parse(raw));
      }
    } catch {
      // Ignore storage read errors
    }
    return normalizeSmartGenerateConfig(DEFAULT_SMART_GENERATE_CONFIG);
  }

  _saveSmartGenerateConfig() {
    try {
      localStorage.setItem(SMART_GEN_STORAGE_KEY, JSON.stringify(this.smartGenerateConfig));
    } catch {
      // Ignore storage quota errors
    }
  }

  getSmartGenerateConfig() {
    return normalizeSmartGenerateConfig(this.smartGenerateConfig);
  }

  setSmartGenerateConfig(nextCfg) {
    this.smartGenerateConfig = normalizeSmartGenerateConfig(nextCfg);
    this._saveSmartGenerateConfig();
    this._renderSmartGenerateControls();
    return this.getSmartGenerateConfig();
  }

  _renderSmartGenerateControls() {
    const cfg = this.getSmartGenerateConfig();
    if (this.el.aiSmartGenEnabled) {
      this.el.aiSmartGenEnabled.checked = Boolean(cfg.enabled);
    }
    if (this.el.aiSmartGenGroups) {
      this.el.aiSmartGenGroups.classList.toggle('disabled', !cfg.enabled);
      this.el.aiSmartGenGroups.querySelectorAll('input[data-sg-group]').forEach((cb) => {
        const gKey = cb.dataset.sgGroup;
        cb.checked = Boolean(cfg.groups[gKey]);
        cb.disabled = !cfg.enabled;
      });
    }
    if (this.el.aiSmartGenStatus) {
      if (!cfg.enabled) {
        this.el.aiSmartGenStatus.textContent = 'Smart Generate: Off';
      } else {
        const allowed = getAllowedGeneratorTypes(cfg);
        this.el.aiSmartGenStatus.textContent =
          allowed.length > 0
            ? `Generators: ${allowed.join(', ')}`
            : 'Smart Generate: 0 groups';
      }
    }
  }

  setAiPanelOpen(open) {
    const next = Boolean(open);
    this.aiPanelOpen = next;
    this.rightPanelTab = next ? 'ai-builder' : 'inspector';

    this.dockManager?.setAiPanelOpen(next);
    if (this.el.panelAiBuilder) {
      this.el.panelAiBuilder.hidden = !next;
    }
    if (this.el.splitterAi) {
      this.el.splitterAi.hidden = !next;
    }
    this.el.workspace?.classList.toggle('ai-open', next);
    this.el.btnOpenAiBuilder?.classList.toggle('active-toggle', next);
    this.el.rightPaneInspector?.classList.add('active');
    this.el.rightPaneAi?.classList.toggle('active', next);

    if (this.el.rightPanelTitle) {
      this.el.rightPanelTitle.textContent = 'Details';
    }

    if (next) {
      this.renderAiZoneOptions();
      this.renderAiPreviewCard();
      this.renderAiHistory();
    }
    setTimeout(() => this.viewport.resize(), 20);
    return next;
  }

  setRightPanelTab(tabName) {
    if (tabName === 'ai-builder') {
      this.setAiPanelOpen(true);
      return;
    }

    if (window.innerWidth <= 1099) {
      this.layoutManager?.setMobileRightPane('details');
    } else {
      this.dockManager?.ensurePanelOpen('inspector');
      if (
        this.el.workspace?.classList.contains('right-collapsed') ||
        this.el.panelInspector?.classList.contains('collapsed')
      ) {
        this.el.panelInspector?.classList.remove('collapsed');
        this.el.workspace?.classList.remove('right-collapsed');
        if (this.el.btnCollapseInspector) this.el.btnCollapseInspector.textContent = '»';
        setTimeout(() => this.viewport.resize(), 20);
      }
    }

    this.setAiPanelOpen(false);
    this.renderInspector();
  }

  selectWorldEntity(kind, id) {
    this.selectedWorldEntity = kind && id ? { kind, id } : null;
    if (this.worldState.getSelection().length > 0) {
      this.worldState.setSelection([]);
    } else {
      this.renderHierarchy();
      this.renderInspector();
    }
  }

  loadStarterAssetPack({ markCleanIfPristine = false } = {}) {
    const existingIds = new Set(this.worldState.getAssets().map((a) => a.assetId));
    const toAdd = STARTER_PACK_ASSETS.filter((a) => !existingIds.has(a.assetId));
    if (toAdd.length === 0) return 0;

    const isPristine =
      markCleanIfPristine &&
      !this.commandManager.isDirty &&
      this.commandManager.undoStack.length === 0 &&
      this.worldState.getObjects().length === 0;

    if (isPristine) {
      for (const item of toAdd) {
        this.worldState._insertAsset(normalizeAssetCatalog(item));
      }
      this.worldState.emit('assets:changed', { reason: 'starter-pack-boot' });
    } else {
      runWorldTransaction(this.worldState, () => {
        for (const item of toAdd) {
          this.commandManager.execute(new AddAssetCommand(item));
        }
      });
    }
    return toAdd.length;
  }

  renderAiZoneOptions() {
    const isOpenWorld = this.worldState.isOpenWorld;
    if (this.el.btnAiWorldBlueprint) this.el.btnAiWorldBlueprint.disabled = !isOpenWorld || this._aiGenerating;
    if (this.el.btnAiWorldBlueprintSample) this.el.btnAiWorldBlueprintSample.disabled = !isOpenWorld || this._aiGenerating;
    const currentMode = this.el.aiTargetMode?.value;
    if (this.el.aiTargetMode) {
      const desiredOptions = isOpenWorld
        ? [['add_to_area', 'Add to Area'], ['replace_area', 'Replace Area']]
        : [['new_zone', 'New Zone'], ['add_to_zone', 'Add to Zone'], ['replace_zone', 'Replace Zone']];
      if ([...this.el.aiTargetMode.options].map((option) => option.value).join('|') !== desiredOptions.map(([value]) => value).join('|')) {
        this.el.aiTargetMode.innerHTML = desiredOptions.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
      }
      if (!desiredOptions.some(([value]) => value === currentMode)) this.el.aiTargetMode.value = desiredOptions[0][0];
    }
    if (isOpenWorld) {
      if (this.el.aiTargetZoneRow) this.el.aiTargetZoneRow.style.display = this.el.aiTargetArea?.value === 'region' ? 'flex' : 'none';
      if (this.el.aiTargetAreaRow) this.el.aiTargetAreaRow.style.display = 'flex';
      const regions = this.worldState.getRegions();
      const prev = this.el.aiTargetZone?.value;
      if (this.el.aiTargetZone) {
        this.el.aiTargetZone.innerHTML = regions.map((region) =>
          `<option value="${this._escape(region.regionId)}">${this._escape(region.name)} (${this._escape(region.regionId)})</option>`
        ).join('');
        if (regions.some((region) => region.regionId === prev)) this.el.aiTargetZone.value = prev;
      }
      if (this.el.aiTargetRadius) {
        this.el.aiTargetRadius.hidden = this.el.aiTargetArea?.value !== 'camera';
        if (!this.el.aiTargetRadius.value) this.el.aiTargetRadius.value = String(this.worldState.getCellSize() * 2);
      }
      return;
    }
    if (this.el.aiTargetAreaRow) this.el.aiTargetAreaRow.style.display = 'none';
    const mode = this.el.aiTargetMode?.value || 'new_zone';
    const needsExistingZone = mode === 'add_to_zone' || mode === 'replace_zone';
    if (this.el.aiTargetZoneRow) {
      this.el.aiTargetZoneRow.style.display = needsExistingZone ? 'block' : 'none';
    }
    if (!this.el.aiTargetZone) return;

    const zones = this.worldState.getZones();
    const prev = this.el.aiTargetZone.value;
    this.el.aiTargetZone.innerHTML = '';
    for (const z of zones) {
      const opt = document.createElement('option');
      opt.value = z.zoneId;
      opt.textContent = `${z.name} (${z.zoneId})`;
      this.el.aiTargetZone.appendChild(opt);
    }
    if (prev && zones.some((z) => z.zoneId === prev)) {
      this.el.aiTargetZone.value = prev;
    } else {
      this.el.aiTargetZone.value = this.worldState.getActiveZoneId();
    }
  }

  _getAiTargetAreaParams() {
    if (!this.worldState.isOpenWorld) return { targetArea: null, targetBounds: null };
    const type = this.el.aiTargetArea?.value || 'camera';
    const settings = this.worldState.serializeWorld().worldSettings || {};
    let shape;
    let minY = -1000;
    let maxY = 1000;
    if (type === 'region') {
      const region = this.worldState.getRegion(this.el.aiTargetZone?.value);
      if (!region) throw new Error('Select an existing Region as the AI target area.');
      shape = structuredClone(region.shape);
    } else if (type === 'camera') {
      const target = this.viewport.getOrbitTargetWorldPosition();
      const radius = Math.max(1, Number(this.el.aiTargetRadius?.value) || this.worldState.getCellSize() * 2);
      shape = { type: 'circle', center: [target.x, target.z], radius };
    } else if (type === 'world') {
      const size = Math.max(this.worldState.getCellSize(), Number(settings.worldSizeMeters) || 4096);
      const half = size * 0.5;
      shape = { type: 'rectangle', min: [-half, -half], max: [half, half] };
    } else {
      const selected = this.worldState.getSelection().map((id) => this.worldState.getObject(id)).filter(Boolean);
      if (!selected.length) throw new Error('Select at least one object to define the AI target area.');
      const positions = selected.map((object) => object.transform.position);
      const minX = Math.min(...positions.map((position) => position[0]));
      const maxX = Math.max(...positions.map((position) => position[0]));
      const minZ = Math.min(...positions.map((position) => position[2]));
      const maxZ = Math.max(...positions.map((position) => position[2]));
      const pad = Math.max(1, this.worldState.getCellSize() * 0.05);
      shape = { type: 'rectangle', min: [minX - pad, minZ - pad], max: [maxX + pad, maxZ + pad] };
      minY = Math.min(...positions.map((position) => position[1])) - pad;
      maxY = Math.max(...positions.map((position) => position[1])) + pad;
    }
    let minX; let maxX; let minZ; let maxZ;
    if (shape.type === 'circle') {
      minX = shape.center[0] - shape.radius; maxX = shape.center[0] + shape.radius;
      minZ = shape.center[1] - shape.radius; maxZ = shape.center[1] + shape.radius;
    } else if (shape.type === 'rectangle' || shape.type === 'rect') {
      const min = shape.min || shape.bounds?.min; const max = shape.max || shape.bounds?.max;
      [minX, minZ] = min; [maxX, maxZ] = max;
    } else {
      minX = Math.min(...shape.points.map((point) => point[0]));
      maxX = Math.max(...shape.points.map((point) => point[0]));
      minZ = Math.min(...shape.points.map((point) => point[1]));
      maxZ = Math.max(...shape.points.map((point) => point[1]));
    }
    return {
      targetArea: { type, regionId: type === 'region' ? this.el.aiTargetZone?.value : null, shape },
      targetBounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    };
  }

  _getAiParamsFromUi() {
    const prompt = (this.el.aiPromptInput?.value || '').trim();
    const mode = this.el.aiTargetMode?.value || 'new_zone';
    const area = this._getAiTargetAreaParams();
    const targetZoneId =
      this.worldState.isOpenWorld || mode === 'new_zone'
        ? null
        : this.el.aiTargetZone?.value || this.worldState.getActiveZoneId();
    const rawSeed = Number.parseInt(this.el.aiSeedInput?.value || '', 10);
    const seed = Number.isFinite(rawSeed) && rawSeed > 0 ? rawSeed : this.aiSeed;
    this.aiSeed = seed;
    return { prompt, mode, targetZoneId, ...area, seed };
  }

  _previewValidatedPlan(
    plan,
    { prompt, mode, targetZoneId, targetArea = null, targetBounds = null, source = 'ai', showErrorModal = true } = {}
  ) {
    const expanded = expandBuildPlan(plan, {
      worldState: this.worldState,
      targetMode: mode,
      targetZoneId,
      targetArea,
      targetBounds,
      smartGenerate: this.getSmartGenerateConfig(),
    });

    if (!expanded.ok) {
      this._aiLastError = expanded.errors.join('; ');
      this._aiLastErrorMeta = null;
      this.renderAiPreviewCard();
      if (showErrorModal) {
        this.showValidationErrorsModal('Build Plan bị từ chối', expanded.errors);
      }
      return expanded;
    }

    this._aiLastError = '';
    this._aiLastErrorMeta = null;
    this.aiPreview.show(expanded, { prompt, source });
    this.renderAiPreviewCard();
    this.showToast(
      `Đã tạo Preview (${expanded.stats.objectCount} Object, ${expanded.warnings.length} cảnh báo) — chưa ghi vào WorldState.`
    );
    return expanded;
  }

  addAutoGroundToPreview() {
    if (!this.aiPreview.hasPreview()) return null;
    const currentPlan = structuredClone(this.aiPreview.getPlan());
    const expanded = this.aiPreview.getExpandedPlan();
    const bounds = expanded?.target?.bounds || { min: [-40, 0, -40], max: [40, 40, 40] };
    const w = Math.max(10, Math.round(bounds.max[0] - bounds.min[0]));
    const d = Math.max(10, Math.round(bounds.max[2] - bounds.min[2]));
    const cx = Math.round((bounds.min[0] + bounds.max[0]) * 0.5);
    const cz = Math.round((bounds.min[2] + bounds.max[2]) * 0.5);

    const cfg = this.getSmartGenerateConfig();
    if (!cfg.enabled || !cfg.groups.terrain_ground) {
      cfg.enabled = true;
      cfg.groups.terrain_ground = true;
      this.setSmartGenerateConfig(cfg);
    }

    currentPlan.ops = Array.isArray(currentPlan.ops) ? currentPlan.ops : [];
    currentPlan.ops.unshift({
      op: 'generate',
      generator: 'ground',
      name: 'Auto_Ground',
      params: {
        size: [w, d],
        center: [cx, cz],
        preset: 'grass',
        tile: 4,
      },
    });

    const mode = currentPlan?.target?.mode || this.el.aiTargetMode?.value || 'new_zone';
    const targetZoneId =
      mode === 'new_zone' || mode === 'add_to_area' || mode === 'replace_area'
        ? null
        : currentPlan?.target?.zoneId ||
          this.el.aiTargetZone?.value ||
          this.worldState.getActiveZoneId();

    return this._previewValidatedPlan(currentPlan, {
      prompt: this.aiPreview.getPrompt(),
      mode,
      targetZoneId,
      targetArea: currentPlan.target.area,
      targetBounds: currentPlan.target.bounds,
      source: this.aiPreview.currentSource || 'mock',
    });
  }

  _setAiBusyState(busy) {
    this._aiGenerating = busy;
    if (this.el.btnAiGenerate) {
      this.el.btnAiGenerate.disabled = busy;
      this.el.btnAiGenerate.textContent = busy ? 'Generating...' : 'Generate';
    }
    if (this.el.btnAiCancel) {
      this.el.btnAiCancel.hidden = !busy;
    }
    if (this.el.btnAiWorldBlueprint) this.el.btnAiWorldBlueprint.disabled = busy || !this.worldState.isOpenWorld;
    if (this.el.btnAiWorldBlueprintSample) this.el.btnAiWorldBlueprintSample.disabled = busy || !this.worldState.isOpenWorld;
  }

  cancelAiRequest() {
    if (!this._aiGenerating) return;
    if (this._blueprintBatchRunning) {
      this._worldBlueprintQueue?.cancel();
      this.aiClient?.abortActive?.();
      this.showToast('Cell generation cancelled. Completed batches remain available to Undo.');
      return;
    }
    this.aiClient?.abortActive?.();
    this._aiLastError = 'Đã hủy yêu cầu AI.';
    this._aiLastErrorMeta = null;
    this._setAiBusyState(false);
    this.renderAiPreviewCard();
    this.showToast('Đã hủy yêu cầu AI.');
  }

  async _runPlanWithOneShotRepair(reqCtx, { mode, targetZoneId, targetArea, targetBounds, prompt, source }) {
    const maxRepairs = 2;
    let repairAttempts = 0;
    let planResult;

    try {
      planResult = await this.aiClient.generatePlan(reqCtx);
    } catch (err) {
      const canRepairRaw =
        (err?.code === 'INVALID_JSON' || err?.code === 'MAX_TOKENS_TRUNCATED') &&
        typeof this.aiClient?.repairPlan === 'function';
      if (!canRepairRaw) throw err;

      repairAttempts += 1;
      this.logConsole('warning', `AI Builder: JSON lỗi hoặc bị cắt — chạy Repair Loop (${repairAttempts}/${maxRepairs})...`);
      planResult = await this.aiClient.repairPlan(
        {
          ...reqCtx,
          rawText: err.rawText || '',
          truncated: Boolean(err.truncated),
        },
        [err.message]
      );
    }

    let planSource = planResult?.isMock ? 'mock' : source;
    let expanded = this._previewValidatedPlan(planResult.plan, {
      prompt,
      mode,
      targetZoneId,
      targetArea,
      targetBounds,
      source: planSource,
      showErrorModal: repairAttempts >= maxRepairs || typeof this.aiClient?.repairPlan !== 'function',
    });

    while (!expanded.ok && repairAttempts < maxRepairs && typeof this.aiClient?.repairPlan === 'function') {
      repairAttempts += 1;
      this.logConsole(
        'warning',
        `AI Builder: Build Plan chưa đạt kiểm tra (${expanded.errors.join('; ')}) — chạy Repair Loop (${repairAttempts}/${maxRepairs})...`
      );
      const repaired = await this.aiClient.repairPlan(
        {
          ...reqCtx,
          invalidPlan: planResult.plan,
          warnings: expanded.warnings || [],
        },
        expanded.errors
      );
      planResult = repaired;
      planSource = repaired?.isMock ? 'mock' : planSource;
      expanded = this._previewValidatedPlan(repaired.plan, {
        prompt,
        mode,
        targetZoneId,
        targetArea,
        targetBounds,
        source: planSource,
        showErrorModal: repairAttempts >= maxRepairs,
      });
    }

    if (expanded.ok && Array.isArray(expanded.warnings) && expanded.warnings.length > 0) {
      this.logConsole(
        'warning',
        `AI Builder (${expanded.warnings.length} cảnh báo): ${expanded.warnings.join(' | ')}`
      );
    }

    return expanded;
  }

  async generateAiPlan({ seedOverride = null } = {}) {
    if (this._aiGenerating) return null;
    let params;
    try {
      params = this._getAiParamsFromUi();
    } catch (err) {
      this.showToast(err.message, true);
      return null;
    }
    if (seedOverride !== null) {
      params.seed = Number(seedOverride) || params.seed;
      this.aiSeed = params.seed;
      if (this.el.aiSeedInput) this.el.aiSeedInput.value = String(this.aiSeed);
    }

    if (!params.prompt) {
      this.showToast('Hãy nhập mô tả cảnh 3D muốn dựng trước khi Generate.', true);
      this.el.aiPromptInput?.focus();
      return null;
    }

    const smartGenerate = this.getSmartGenerateConfig();
    if (!smartGenerate.enabled && this.worldState.getAssets().length === 0) {
      this.showToast('Asset Library đang trống. Hãy nạp Pack GLB mẫu, Import GLB hoặc bật Smart Generate.', true);
      return null;
    }

    this._aiLastError = '';
    this._aiLastErrorMeta = null;
    this._setAiBusyState(true);
    this.renderAiPreviewCard();

    try {
      const targetZone = params.targetZoneId
        ? this.worldState.getZone(params.targetZoneId)
        : params.targetBounds ? { zoneId: null, name: 'Target Area', bounds: params.targetBounds } : null;
      const reqCtx = {
        prompt: params.prompt,
        mode: params.mode,
        targetZone,
        targetArea: params.targetArea,
        targetBounds: params.targetBounds,
        worldSummary: this.worldState.getWorldSummary(),
        assetCatalog: this.worldState.getAssetCatalog(),
        seed: params.seed,
        smartGenerate,
      };
      return await this._runPlanWithOneShotRepair(reqCtx, {
        prompt: params.prompt,
        mode: params.mode,
        targetZoneId: params.targetZoneId,
        targetArea: params.targetArea,
        targetBounds: params.targetBounds,
        source: this.aiClient?.provider === 'mock' ? 'mock' : 'ai',
      });
    } catch (err) {
      const cleanMsg = sanitizeSecretText(
        err?.message || 'Không gọi được AI World Builder.',
        this.aiClient?.getApiKey?.() || ''
      );
      this._aiLastError = cleanMsg;
      this._aiLastErrorMeta = {
        code: err?.code || '',
        openSettings: Boolean(err?.openSettings),
        refreshModels: Boolean(err?.refreshModels),
      };
      this.logConsole('error', `AI Builder: ${cleanMsg}`);
      if (err?.code !== 'USER_ABORT') {
        this.showToast(cleanMsg, true);
      }
      this.aiSettings?.syncFromClient();
      this.renderAiPreviewCard();
      return null;
    } finally {
      this._setAiBusyState(false);
    }
  }

  generateMockAiPlan({ seedOverride = null } = {}) {
    let params;
    try {
      params = this._getAiParamsFromUi();
    } catch (err) {
      this.showToast(err.message, true);
      return null;
    }
    if (seedOverride !== null) {
      params.seed = Number(seedOverride) || params.seed;
      this.aiSeed = params.seed;
      if (this.el.aiSeedInput) this.el.aiSeedInput.value = String(this.aiSeed);
    }

    try {
      const targetZone = params.targetZoneId
        ? this.worldState.getZone(params.targetZoneId)
        : params.targetBounds ? { zoneId: null, name: 'Target Area', bounds: params.targetBounds } : null;
      const promptText = params.prompt || STRINGS.aiBuilder.samplePrompts[0];
      if (this.el.aiPromptInput && !params.prompt) {
        this.el.aiPromptInput.value = promptText;
      }

      const plan = buildMockPlan({
        prompt: promptText,
        mode: params.mode,
        targetZone,
        assetCatalog: this.worldState.getAssetCatalog(),
        seed: params.seed,
        smartGenerate: this.getSmartGenerateConfig(),
      });

      return this._previewValidatedPlan(plan, {
        prompt: promptText,
        mode: params.mode,
        targetZoneId: params.targetZoneId,
        targetArea: params.targetArea,
        targetBounds: params.targetBounds,
        source: 'mock',
      });
    } catch (err) {
      this.showToast(err.message, true);
      return null;
    }
  }

  async generateWorldBlueprint({ offline = false, seedOverride = null } = {}) {
    if (!this.worldState.isOpenWorld) {
      this.showToast('Migrate or open a schema v2 Open World before planning a WorldBlueprint.', true);
      return null;
    }
    if (this._aiGenerating) return null;
    const prompt = (this.el.aiPromptInput?.value || '').trim() || 'A varied open world with settlements, forest, hills, and a connecting river.';
    const rawSeed = Number.parseInt(this.el.aiSeedInput?.value || '', 10);
    const seed = seedOverride ?? (Number.isInteger(rawSeed) && rawSeed >= 0 ? rawSeed : this.aiSeed);
    this.aiSeed = seed >>> 0;
    if (this.el.aiSeedInput) this.el.aiSeedInput.value = String(this.aiSeed);
    this._setAiBusyState(true);
    try {
      const worldSettings = this.worldState.getWorldSettings();
      const response = offline
        ? { blueprint: createMockWorldBlueprint({ prompt, worldSettings, seed: this.aiSeed }), isMock: true }
        : await this.aiClient.generateWorldBlueprint({
            prompt,
            seed: this.aiSeed,
            worldSettings,
            worldSummary: {
              regionCount: this.worldState.getRegions().length,
              objectCount: this.worldState.getObjects().length,
              existingBlueprint: this.worldState.getWorldBlueprint()?.name || null,
            },
          });
      const checked = validateWorldBlueprint(response.blueprint, { worldSettings });
      if (!checked.valid) throw new Error(checked.errors.join('; '));
      this._aiLastError = '';
      this._worldBlueprintPreview = checked.blueprint;
      this.renderWorldBlueprintPreview();
      this.showToast(`World Blueprint preview ready: ${checked.blueprint.grid.cols}×${checked.blueprint.grid.rows} macro cells, ${checked.blueprint.roads.length} roads, ${checked.blueprint.rivers.length} rivers.`);
      return checked.blueprint;
    } catch (error) {
      const message = sanitizeSecretText(error?.message || 'WorldBlueprint generation failed.', this.aiClient?.getApiKey?.() || '');
      this.logConsole('error', `World Blueprint: ${message}`);
      this.showToast(message, true);
      return null;
    } finally {
      this._setAiBusyState(false);
    }
  }

  renderWorldBlueprintPreview() {
    const host = this.el.aiWorldBlueprintPreviewHost;
    if (!host) return;
    host.innerHTML = '';
    const blueprint = this._worldBlueprintPreview;
    if (blueprint) {
      const card = document.createElement('div');
      card.className = 'ai-blueprint-card';
      const title = document.createElement('strong');
      title.textContent = blueprint.name;
      const summary = document.createElement('div');
      summary.className = 'ai-blueprint-summary';
      summary.textContent = blueprint.summary || `${blueprint.grid.cols}×${blueprint.grid.rows} biome grid`;
      const metrics = document.createElement('div');
      metrics.className = 'ai-blueprint-summary';
      metrics.textContent = `${blueprint.grid.cols * blueprint.grid.rows} macro cells · ${blueprint.settlements.length} settlements · ${blueprint.roads.length} roads · ${blueprint.rivers.length} rivers · ${blueprint.regions.length} Regions`;
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 240;
      canvas.className = 'ai-blueprint-canvas';
      canvas.setAttribute('aria-label', 'World Blueprint macro map preview');
      card.append(title, summary, metrics, canvas);
      const actions = document.createElement('div');
      actions.className = 'ai-btn-row';
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'primary';
      apply.textContent = 'Apply World Blueprint';
      apply.addEventListener('click', () => this.applyWorldBlueprint());
      const discard = document.createElement('button');
      discard.type = 'button';
      discard.textContent = 'Discard Blueprint';
      discard.addEventListener('click', () => {
        this._worldBlueprintPreview = null;
        this.renderWorldBlueprintPreview();
      });
      actions.append(apply, discard);
      card.appendChild(actions);
      host.appendChild(card);
      this._drawWorldBlueprintCanvas(canvas, blueprint);
    }

    const queue = this._worldBlueprintQueue;
    if (!queue) return;
    const progress = queue.getProgress();
    const card = document.createElement('div');
    card.className = 'ai-blueprint-card';
    const title = document.createElement('strong');
    title.textContent = 'Per-Cell Generation Queue';
    const status = document.createElement('div');
    status.id = 'ai-blueprint-queue-progress';
    status.className = 'ai-blueprint-summary';
    status.textContent = progress.complete
      ? `Complete · ${progress.completedCells}/${progress.totalCells} Cells`
      : `Ready · ${progress.completedCells}/${progress.totalCells} Cells complete · next ${progress.nextCellKey}`;
    const actions = document.createElement('div');
    actions.className = 'ai-btn-row';
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'primary';
    next.textContent = 'Generate Next Batch (up to 4 Cells)';
    next.disabled = progress.complete || this._blueprintBatchRunning;
    next.addEventListener('click', () => this.generateNextWorldBlueprintBatch());
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel Batch';
    cancel.hidden = !this._blueprintBatchRunning;
    cancel.addEventListener('click', () => this.cancelAiRequest());
    actions.append(next, cancel);
    card.append(title, status, actions);
    host.appendChild(card);
  }

  _drawWorldBlueprintCanvas(canvas, blueprint) {
    const context = canvas.getContext('2d');
    if (!context) return;
    const colors = {
      ocean: '#2563eb', plains: '#84a75b', forest: '#276749', hills: '#9c8a4b',
      mountains: '#64748b', desert: '#c68b3c', wetlands: '#2c7a7b', snow: '#bae6fd', urban: '#8b5cf6',
    };
    const { cols, rows, cells } = blueprint.grid;
    const cellWidth = canvas.width / cols;
    const cellHeight = canvas.height / rows;
    context.fillStyle = '#07111f';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        context.fillStyle = colors[cells[row][col]] || '#64748b';
        context.fillRect(col * cellWidth, row * cellHeight, cellWidth + 0.5, cellHeight + 0.5);
      }
    }
    const bounds = this.worldState.getWorldSettings();
    const origin = bounds.worldOrigin || [0, 0];
    const size = bounds.worldSize || [4096, 4096];
    const minX = origin[0] - size[0] / 2;
    const minZ = origin[1] - size[1] / 2;
    const mapPoint = ([x, z]) => [((x - minX) / size[0]) * canvas.width, ((z - minZ) / size[1]) * canvas.height];
    const roads = resolveWorldBlueprintRoads(blueprint);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const road of roads) {
      context.beginPath();
      road.points.forEach((point, index) => {
        const [x, y] = mapPoint(point);
        if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
      });
      context.strokeStyle = road.type === 'paved' ? '#f8fafc' : '#d6c5a2';
      context.lineWidth = road.type === 'paved' ? 2.5 : 1.5;
      context.stroke();
    }
    for (const river of blueprint.rivers) {
      context.beginPath();
      river.points.forEach((point, index) => {
        const [x, y] = mapPoint(point);
        if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
      });
      context.strokeStyle = '#38bdf8';
      context.lineWidth = Math.max(2, river.width / 8);
      context.stroke();
    }
    for (const settlement of blueprint.settlements) {
      const [x, y] = mapPoint(settlement.pos);
      context.fillStyle = '#fbbf24';
      context.beginPath();
      context.arc(x, y, settlement.size === 'large' ? 5 : settlement.size === 'medium' ? 4 : 3, 0, Math.PI * 2);
      context.fill();
    }
  }

  applyWorldBlueprint() {
    if (!this._worldBlueprintPreview) return null;
    try {
      const commandResult = this.commandManager.execute(new ApplyWorldBlueprintCommand({ blueprint: this._worldBlueprintPreview }));
      const blueprint = this.worldState.getWorldBlueprint();
      this._worldBlueprintQueue = new WorldBlueprintCellQueue(buildWorldBlueprintCellJobs(blueprint, this.worldState.getWorldSettings()));
      this._worldBlueprintPreview = null;
      this.renderWorldBlueprintPreview();
      this.renderAiZoneOptions();
      this.showToast(`Applied ${blueprint.name}: ${commandResult.cellCount} macro cells; Cell generation is ready. Blueprint and terrain are undoable.`);
      return commandResult;
    } catch (error) {
      this.showToast(`WorldBlueprint apply failed: ${error.message}`, true);
      return null;
    }
  }

  async generateNextWorldBlueprintBatch() {
    const queue = this._worldBlueprintQueue;
    const blueprint = this.worldState.getWorldBlueprint();
    if (!queue || !blueprint || this._blueprintBatchRunning || this._aiGenerating) return null;
    this._blueprintBatchRunning = true;
    queue.resume();
    this._setAiBusyState(true);
    this.renderWorldBlueprintPreview();
    const prompt = (this.el.aiPromptInput?.value || '').trim() || blueprint.summary || blueprint.name;
    const settings = this.worldState.getWorldSettings();
    const smartGenerate = this.getSmartGenerateConfig();
    const localSmartGenerate = {
      ...smartGenerate,
      groups: { ...smartGenerate.groups, environment: false },
    };
    let planningIndex = 0;
    try {
      const batch = await queue.prepareNextBatch({
        generatePlan: async (job) => {
          planningIndex += 1;
          const progressEl = document.getElementById('ai-blueprint-queue-progress');
          if (progressEl) progressEl.textContent = `Planning Cell ${job.cellKey} (${job.biome}) with seed ${job.seed} · batch ${planningIndex} · ${queue.getProgress().completedCells + planningIndex}/${queue.getProgress().totalCells}`;
          const shape = { type: 'rectangle', min: [job.bounds.min[0], job.bounds.min[2]], max: [job.bounds.max[0], job.bounds.max[2]] };
          const targetArea = { type: 'blueprint_cell', regionId: null, shape };
          const targetZone = { zoneId: null, name: `Cell ${job.cellKey} (${job.biome})`, bounds: job.bounds };
          const cellPrompt = `${prompt}\nGenerate local content for Cell ${job.cellKey}, biome ${job.biome}. Honor the neighboring biomes and the supplied continuous roads/rivers. Keep all output inside this Cell.`;
          const generated = await this.aiClient.generatePlan({
            prompt: cellPrompt,
            mode: 'add_to_area',
            targetZone,
            targetArea,
            targetBounds: job.bounds,
            worldSummary: {
              blueprintId: blueprint.blueprintId,
              worldSeed: blueprint.worldSeed,
              cellKey: job.cellKey,
              biome: job.biome,
              neighbors: job.neighbors,
            },
            blueprintCell: {
              cellKey: job.cellKey,
              seed: job.seed,
              biome: job.biome,
              neighbors: job.neighbors,
              macroCell: job.macroCell,
              settlements: job.settlements,
              roads: job.roads,
              rivers: job.rivers,
            },
            assetCatalog: this.worldState.getAssetCatalog(),
            seed: job.seed,
            smartGenerate: localSmartGenerate,
          });
          const plan = structuredClone(generated.plan);
          plan.seed = job.seed;
          plan.target = { ...(plan.target || {}), mode: 'add_to_area', bounds: job.bounds, area: targetArea };
          plan.ops = (plan.ops || []).map((op, index) => ({
            ...op,
            seed: hashWorldSeed(job.seed, job.cellKey, index),
          }));
          return plan;
        },
        expandPlan: (plan, job) => {
          const shape = { type: 'rectangle', min: [job.bounds.min[0], job.bounds.min[2]], max: [job.bounds.max[0], job.bounds.max[2]] };
          return expandBuildPlan(plan, {
            worldState: this.worldState,
            targetMode: 'add_to_area',
            targetArea: { type: 'blueprint_cell', regionId: null, shape },
            targetBounds: job.bounds,
            smartGenerate: localSmartGenerate,
          });
        },
      });
      if (!batch.ok || batch.cancelled) {
        this._worldBlueprintQueue?.discardPendingBatch();
        return null;
      }
      if (!batch.entries.length) return null;
      const expandedPlan = mergeExpandedCellPlans(batch.entries);
      if (expandedPlan.stats.objectCount !== batch.objectCount) {
        throw new Error('Merged Cell plan count did not match the queue budget.');
      }
      const summary = this.commandManager.execute(new ApplyWorldBlueprintCellBatchCommand({
        entries: batch.entries,
        prompt,
      }));
      queue.commitPendingBatch();
      this.logConsole('info', `World Blueprint batch ${summary.cellKeys.join(', ')}: ${summary.objectCount} Objects; one Undo transaction.`);
      this.showToast(`Generated ${summary.cellKeys.length} Cell(s), ${summary.objectCount} Objects. One Undo restores the whole batch.`);
      return { ...summary, expandedPlan };
    } catch (error) {
      queue.discardPendingBatch();
      if (queue.cancelRequested || error?.code === 'USER_ABORT') {
        this.showToast('Cell generation cancelled. No partial batch was applied.');
      } else {
        const message = sanitizeSecretText(error?.message || 'Cell generation failed.', this.aiClient?.getApiKey?.() || '');
        this.logConsole('error', `World Blueprint Cell queue: ${message}`);
        this.showToast(message, true);
      }
      return null;
    } finally {
      this._blueprintBatchRunning = false;
      this._setAiBusyState(false);
      this.renderWorldBlueprintPreview();
    }
  }

  async refineAiPlan(refineTextOverride = null) {
    if (!this.aiPreview.hasPreview()) {
      this.showToast('Cần có Preview hiện tại để Refine.', true);
      return null;
    }
    const inputEl = document.getElementById('ai-refine-input');
    const refineText = String(refineTextOverride ?? inputEl?.value ?? '').trim();
    if (!refineText) {
      this.showToast('Nhập yêu cầu tinh chỉnh trước khi bấm Refine.', true);
      inputEl?.focus();
      return null;
    }

    const currentPlan = this.aiPreview.getPlan();
    const originalPrompt = this.aiPreview.getPrompt() || this.el.aiPromptInput?.value || '';
    let params;
    try {
      params = this._getAiParamsFromUi();
    } catch (err) {
      this.showToast(err.message, true);
      return null;
    }
    const targetZone = params.targetZoneId
      ? this.worldState.getZone(params.targetZoneId)
      : params.targetBounds ? { zoneId: null, name: 'Target Area', bounds: params.targetBounds } : null;

    this._setAiBusyState(true);
    const refineBtn = document.getElementById('btn-ai-refine');
    if (refineBtn) {
      refineBtn.disabled = true;
      refineBtn.textContent = 'Đang sửa...';
    }

    try {
      const reqCtx = {
        prompt: originalPrompt,
        mode: params.mode,
        targetZone,
        targetArea: params.targetArea,
        targetBounds: params.targetBounds,
        worldSummary: this.worldState.getWorldSummary(),
        assetCatalog: this.worldState.getAssetCatalog(),
        seed: params.seed,
        currentPlan,
        refineInstruction: refineText,
        smartGenerate: this.getSmartGenerateConfig(),
      };
      if (
        this.aiPreview.currentSource === 'mock' &&
        this.aiClient?.provider !== 'mock' &&
        typeof this.aiClient?.hasApiKey === 'function' &&
        !this.aiClient.hasApiKey()
      ) {
        const nextPlan = buildMockPlan(reqCtx);
        return this._previewValidatedPlan(nextPlan, {
          prompt: `${originalPrompt} | ${refineText}`,
          mode: params.mode,
          targetZoneId: params.targetZoneId,
          targetArea: params.targetArea,
          targetBounds: params.targetBounds,
          source: 'mock',
        });
      }
      return await this._runPlanWithOneShotRepair(reqCtx, {
        prompt: `${originalPrompt} | ${refineText}`,
        mode: params.mode,
        targetZoneId: params.targetZoneId,
        targetArea: params.targetArea,
        targetBounds: params.targetBounds,
        source: this.aiPreview.currentSource,
      });
    } catch (err) {
      const cleanMsg = sanitizeSecretText(
        err?.message || 'Refine thất bại.',
        this.aiClient?.getApiKey?.() || ''
      );
      this._aiLastError = cleanMsg;
      this._aiLastErrorMeta = {
        code: err?.code || '',
        openSettings: Boolean(err?.openSettings),
      };
      this.showToast(cleanMsg, true);
      this.renderAiPreviewCard();
      return null;
    } finally {
      this._setAiBusyState(false);
      if (refineBtn) {
        refineBtn.disabled = false;
        refineBtn.textContent = 'Refine';
      }
    }
  }

  discardAiPreview() {
    this.aiPreview.clear();
    this._aiLastError = '';
    this.renderAiPreviewCard();
    this.showToast('Đã hủy Preview AI (WorldState không đổi).');
  }

  async regenerateAiPreview() {
    const nextSeed = Math.floor(10000 + Math.random() * 89999);
    if (this.aiPreview.currentSource === 'mock') {
      return this.generateMockAiPlan({ seedOverride: nextSeed });
    }
    return this.generateAiPlan({ seedOverride: nextSeed });
  }

  applyAiPreview({ replaceEdited = false, simulateMidError = false } = {}) {
    if (!this.aiPreview.hasPreview()) {
      this.showToast('Chưa có Build Plan nào để Apply.', true);
      return null;
    }

    const currentPlan = this.aiPreview.getPlan();
    const prompt = this.aiPreview.getPrompt();
    const mode = currentPlan?.target?.mode || this.el.aiTargetMode?.value || 'new_zone';
    const targetZoneId =
      mode === 'new_zone' || mode === 'add_to_area' || mode === 'replace_area'
        ? null
        : currentPlan?.target?.zoneId ||
          this.el.aiTargetZone?.value ||
          this.worldState.getActiveZoneId();

    const finalCheck = expandBuildPlan(currentPlan, {
      worldState: this.worldState,
      targetMode: mode,
      targetZoneId,
      targetArea: currentPlan.target?.area,
      targetBounds: currentPlan.target?.bounds,
      smartGenerate: this.getSmartGenerateConfig(),
    });
    if (!finalCheck.ok) {
      this.showValidationErrorsModal('Build Plan không vượt qua kiểm tra cuối', finalCheck.errors);
      return null;
    }

    if ((mode === 'replace_zone' || mode === 'replace_area') && !replaceEdited) {
      const targets = mode === 'replace_area'
        ? collectAreaReplaceTargets(this.worldState, {
            bounds: currentPlan.target.bounds,
            area: currentPlan.target.area,
          }, { includeEdited: false })
        : collectZoneReplaceTargets(this.worldState, targetZoneId, { includeEdited: false });
      if (targets.editedCount > 0) {
        this.openModal({
          title: `Confirm Replace Area (${targets.editedCount} edited AI objects)`,
          bodyHtml: `The target contains <strong>${targets.editedCount}</strong> AI generated objects edited by you, and <strong>${targets.preservedUserCount}</strong> user placed objects. User placed objects are preserved. Choose how to handle edited AI objects.`,
          actions: [
            {
              label: 'Giữ Object đã chỉnh, chỉ thay phần chưa chỉnh',
              className: 'primary',
              onClick: () => {
                this.closeModal();
                this._executeApplyBuildPlan({
                  expandedPlan: finalCheck,
                  prompt,
                  mode,
                  targetZoneId,
                  replaceEdited: false,
                  preserveEdited: true,
                  simulateMidError,
                });
              },
            },
            {
              label: 'Thay thế cả AI Object đã chỉnh tay',
              className: 'danger',
              onClick: () => {
                this.closeModal();
                this._executeApplyBuildPlan({
                  expandedPlan: finalCheck,
                  prompt,
                  mode,
                  targetZoneId,
                  replaceEdited: true,
                  preserveEdited: false,
                  simulateMidError,
                });
              },
            },
            { label: 'Hủy', onClick: () => this.closeModal() },
          ],
        });
        return null;
      }
    }

    return this._executeApplyBuildPlan({
      expandedPlan: finalCheck,
      prompt,
      mode,
      targetZoneId,
      replaceEdited,
      preserveEdited: false,
      simulateMidError,
    });
  }

  _executeApplyBuildPlan({
    expandedPlan,
    prompt,
    mode,
    targetZoneId,
    replaceEdited,
    preserveEdited = false,
    simulateMidError,
  }) {
    try {
      const summary = this.commandManager.execute(
        new ApplyBuildPlanCommand({
          expandedPlan,
          prompt,
          mode,
          targetZoneId,
          replaceEdited,
          preserveEdited,
          simulateMidError,
        })
      );
      this.aiPreview.clear();
      this.renderAiPreviewCard();
      this.renderAiZoneOptions();
      this.renderAiHistory();
      this.showToast(
        `Đã Apply AI Plan "${summary.planId}" (${summary.createdObjectIds.length} Object — 1 lần Undo để hoàn lại).`
      );
      this.logConsole(
        'info',
        `Apply AI Plan ${summary.planId} (seed ${summary.seed}): +${summary.createdObjectIds.length} objects.`
      );
      return summary;
    } catch (err) {
      this.showToast(`Apply thất bại (đã rollback an toàn): ${err.message}`, true);
      return null;
    }
  }

  renderAiPreviewCard() {
    const host = this.el.aiPlanPreviewHost;
    if (!host) return;
    host.innerHTML = '';

    if (this._aiLastError) {
      const errBox = document.createElement('div');
      errBox.className = 'ai-warning-box';
      const errTitle = document.createElement('div');
      errTitle.style.fontWeight = '700';
      errTitle.textContent = 'Không thể tạo Plan từ AI:';
      const errMsg = document.createElement('div');
      errMsg.textContent = this._aiLastError;
      const fallbackRow = document.createElement('div');
      fallbackRow.className = 'ai-btn-row';
      fallbackRow.style.marginTop = '6px';
      if (this._aiLastErrorMeta?.openSettings) {
        const settingsBtn = document.createElement('button');
        settingsBtn.type = 'button';
        settingsBtn.className = 'primary';
        settingsBtn.textContent = 'Mở AI Settings';
        settingsBtn.addEventListener('click', () => {
          this.aiSettings?.openPanel();
          document.getElementById('ai-settings-secret-input')?.focus();
        });
        fallbackRow.appendChild(settingsBtn);
      }
      const fallbackBtn = document.createElement('button');
      fallbackBtn.type = 'button';
      fallbackBtn.textContent = 'Dùng Plan mẫu ngay';
      fallbackBtn.addEventListener('click', () => this.generateMockAiPlan());
      fallbackRow.appendChild(fallbackBtn);
      errBox.append(errTitle, errMsg, fallbackRow);
      host.appendChild(errBox);
    }

    if (!this.aiPreview.hasPreview()) {
      const empty = document.createElement('div');
      empty.className = 'ai-section-card';
      empty.style.color = 'var(--text-muted)';
      empty.style.fontSize = '11px';
      empty.textContent = STRINGS.aiBuilder.noPlanYet;
      host.appendChild(empty);
      return;
    }

    const expanded = this.aiPreview.getExpandedPlan();
    const card = document.createElement('div');
    card.className = 'ai-plan-card';

    const title = document.createElement('div');
    title.className = 'ai-section-title';
    const sourceLabel =
      this.aiPreview.currentSource === 'mock' ? 'Mock offline' : 'Gemini AI';
    title.textContent = `Ghost Preview (${expanded.target.mode} • ${sourceLabel})`;

    const summaryEl = document.createElement('div');
    summaryEl.className = 'ai-plan-summary';
    summaryEl.textContent = expanded.summary;

    const statsEl = document.createElement('div');
    statsEl.className = 'ai-plan-stats';
    const assetCount = expanded.stats.assetObjectCount ?? expanded.stats.objectCount;
    const procCount = expanded.stats.proceduralCount ?? 0;
    const procTypesList =
      Array.isArray(expanded.stats.proceduralTypes) && expanded.stats.proceduralTypes.length > 0
        ? ` (${expanded.stats.proceduralTypes.join(', ')})`
        : '';
    const triSuffix =
      expanded.stats.totalTriangles > 0
        ? ` • ~${expanded.stats.totalTriangles.toLocaleString()} tris`
        : '';
    const bldgSuffix = expanded.stats.buildingCount > 0 ? ` • Buildings: ${expanded.stats.buildingCount}` : '';
    const matSuffix = expanded.stats.materialOpCount > 0 ? ` • Materials: ${expanded.stats.materialOpCount}` : '';
    statsEl.textContent =
      `Asset có sẵn: ${assetCount} · Procedural: ${procCount}${procTypesList}${triSuffix}` +
      ` | Ops: ${expanded.stats.opCount}${bldgSuffix}${matSuffix}` +
      ` • Lights: ${expanded.stats.lightCount} • Spawns: ${expanded.stats.spawnCount}` +
      ` • Seed: ${expanded.seed}`;

    card.append(title, summaryEl, statsEl);

    if (expanded.autoGroundNeeded) {
      const agBanner = document.createElement('div');
      agBanner.className = 'ai-autoground-banner';
      agBanner.id = 'ai-autoground-banner';
      const agText = document.createElement('span');
      agText.textContent = 'Zone chưa có mặt đất — thêm mặt đất?';
      const agBtn = document.createElement('button');
      agBtn.type = 'button';
      agBtn.id = 'btn-ai-add-autoground';
      agBtn.className = 'primary';
      agBtn.textContent = 'Thêm mặt đất';
      agBtn.addEventListener('click', () => this.addAutoGroundToPreview());
      agBanner.append(agText, agBtn);
      card.appendChild(agBanner);
    }

    if (Array.isArray(expanded.missing) && expanded.missing.length > 0) {
      const missBox = document.createElement('div');
      missBox.className = 'ai-missing-box';
      missBox.id = 'ai-missing-box';
      const missTitle = document.createElement('strong');
      missTitle.textContent = `Thiếu gì? (${expanded.missing.length})`;
      const missUl = document.createElement('ul');
      for (const m of expanded.missing) {
        const li = document.createElement('li');
        const what = typeof m === 'string' ? m : m?.what || 'Asset';
        const sug = typeof m === 'object' && m?.suggestion ? ` — ${m.suggestion}` : '';
        li.textContent = `${what}${sug}`;
        missUl.appendChild(li);
      }
      missBox.append(missTitle, missUl);
      card.appendChild(missBox);
    }

    if (expanded.warnings && expanded.warnings.length > 0) {
      const warnBox = document.createElement('div');
      warnBox.className = 'ai-warning-box';
      const warnHead = document.createElement('strong');
      warnHead.textContent = `Cảnh báo (${expanded.warnings.length}):`;
      const ul = document.createElement('ul');
      for (const w of expanded.warnings) {
        const li = document.createElement('li');
        li.textContent = w;
        ul.appendChild(li);
      }
      warnBox.append(warnHead, ul);
      card.appendChild(warnBox);
    }

    const btnRow = document.createElement('div');
    btnRow.className = 'ai-btn-row';

    const applyBtn = document.createElement('button');
    applyBtn.id = 'btn-ai-apply';
    applyBtn.type = 'button';
    applyBtn.className = 'primary';
    applyBtn.textContent = 'Apply';
    applyBtn.addEventListener('click', () => this.applyAiPreview());

    const discardBtn = document.createElement('button');
    discardBtn.id = 'btn-ai-discard';
    discardBtn.type = 'button';
    discardBtn.className = 'danger';
    discardBtn.textContent = 'Discard';
    discardBtn.addEventListener('click', () => this.discardAiPreview());

    const regenBtn = document.createElement('button');
    regenBtn.id = 'btn-ai-regenerate';
    regenBtn.type = 'button';
    regenBtn.textContent = 'Regenerate';
    regenBtn.addEventListener('click', () => this.regenerateAiPreview());

    btnRow.append(applyBtn, discardBtn, regenBtn);
    card.appendChild(btnRow);

    const refineWrap = document.createElement('div');
    refineWrap.style.marginTop = '8px';
    refineWrap.style.display = 'flex';
    refineWrap.style.gap = '6px';

    const refineInput = document.createElement('input');
    refineInput.id = 'ai-refine-input';
    refineInput.type = 'text';
    refineInput.placeholder = STRINGS.aiBuilder.refinePlaceholder;
    refineInput.style.flex = '1';

    const refineBtn = document.createElement('button');
    refineBtn.id = 'btn-ai-refine';
    refineBtn.type = 'button';
    refineBtn.textContent = 'Refine';
    refineBtn.addEventListener('click', () => this.refineAiPlan());

    refineWrap.append(refineInput, refineBtn);
    card.appendChild(refineWrap);

    host.appendChild(card);
    if (this.el.aiBuilderPanel && !this.el.aiBuilderPanel.classList.contains('hidden')) {
      card.scrollIntoView?.({ block: 'nearest' });
    }
  }

  renderAiHistory() {
    const listEl = this.el.aiHistoryList;
    if (!listEl) return;
    const history = this.worldState.getPromptHistory();
    if (this.el.aiHistoryCount) {
      this.el.aiHistoryCount.textContent = String(history.length);
    }

    listEl.innerHTML = '';
    if (history.length === 0) {
      const empty = document.createElement('div');
      empty.style.color = 'var(--text-faint)';
      empty.style.fontSize = '11px';
      empty.textContent = STRINGS.aiBuilder.historyEmpty;
      listEl.appendChild(empty);
      return;
    }

    for (const entry of history) {
      const item = document.createElement('div');
      item.className = 'ai-history-item';
      item.dataset.planId = entry.planId;

      const remainingCount = this.worldState
        .getObjects()
        .filter((o) => o.metadata?.generatedBy?.planId === entry.planId).length;

      const head = document.createElement('div');
      head.className = 'ai-history-item-head';

      const promptEl = document.createElement('div');
      promptEl.className = 'ai-history-prompt';
      promptEl.textContent = entry.prompt || entry.summary || entry.planId;

      const actRow = document.createElement('div');
      actRow.className = 'ai-history-actions';

      const reuseBtn = document.createElement('button');
      reuseBtn.type = 'button';
      reuseBtn.innerHTML = ICONS.refresh;
      reuseBtn.dataset.tooltip = 'Reuse Prompt & Seed';
      reuseBtn.setAttribute('aria-label', 'Reuse Prompt & Seed');
      reuseBtn.addEventListener('click', () => {
        if (this.el.aiPromptInput) this.el.aiPromptInput.value = entry.prompt || '';
        this.aiSeed = Number(entry.seed) || this.aiSeed;
        if (this.el.aiSeedInput) this.el.aiSeedInput.value = String(this.aiSeed);
        if (this.el.aiTargetMode && entry.mode) {
          this.el.aiTargetMode.value = entry.mode;
          this.renderAiZoneOptions();
        }
      });

      const delPlanBtn = document.createElement('button');
      delPlanBtn.type = 'button';
      delPlanBtn.className = 'danger';
      delPlanBtn.innerHTML = ICONS.trash;
      delPlanBtn.dataset.tooltip = 'Delete Plan Objects';
      delPlanBtn.setAttribute('aria-label', 'Delete Plan Objects');
      delPlanBtn.disabled = remainingCount === 0;
      delPlanBtn.addEventListener('click', () => {
        const count = this.commandManager.execute(
          new DeleteBuildPlanObjectsCommand({ planId: entry.planId })
        );
        this.showToast(`Đã xóa ${count} Object thuộc ${entry.planId} (có thể Undo).`);
      });

      actRow.append(reuseBtn, delPlanBtn);
      head.append(promptEl, actRow);

      const metaEl = document.createElement('div');
      metaEl.className = 'ai-history-meta';
      metaEl.textContent = `${entry.planId} · ${entry.seed} · ${remainingCount}/${entry.objectCount}`;

      item.append(head, metaEl);
      listEl.appendChild(item);
    }
  }

  analyzeAssetCatalog(assetId, { visionAnalysis = null } = {}) {
    const raw = this.worldState.getAsset(assetId);
    if (!raw) return null;
    const asset = normalizeAssetCatalog(raw);
    const cached = this.viewport?.assetTemplateCache?.get(assetId);
    const extra = cached?.template
      ? extractMaterialsAndInfoFromThreeObject(cached.template)
      : { meshNames: [], materialInfos: [], minY: 0 };
    const patch = analyzeAssetMetadata(asset, { ...extra, visionAnalysis });
    this.commandManager.execute(
      new UpdateAssetCatalogCommand({
        assetId,
        patch,
      })
    );
    return this.worldState.getAsset(assetId);
  }

  analyzeAllAssets() {
    const assets = this.worldState.getAssets();
    let analyzedCount = 0;
    runWorldTransaction(this.worldState, () => {
      for (const a of assets) {
        this.analyzeAssetCatalog(a.assetId);
        analyzedCount += 1;
      }
    });
    this.renderAssets();
    return { analyzedCount };
  }

  openAssetCatalogModal(assetId) {
    const asset = normalizeAssetCatalog(this.worldState.getAsset(assetId));
    if (!asset || !asset.assetId) return;

    const placementOpts = PLACEMENT_TYPES.map(
      (p) => `<option value="${p}"${asset.placement === p ? ' selected' : ''}>${p}</option>`
    ).join('');
    const roleOpts = ASSET_ROLES.map(
      (r) => `<option value="${r}"${asset.role === r ? ' selected' : ''}>${r}</option>`
    ).join('');
    const pivotOpts = PIVOT_TYPES.map(
      (p) => `<option value="${p}"${asset.pivot === p ? ' selected' : ''}>${p}</option>`
    ).join('');
    const facingOpts = FACING_DIRECTIONS.map(
      (f) => `<option value="${f}"${asset.facing === f ? ' selected' : ''}>${f}</option>`
    ).join('');
    const matsHtml =
      Array.isArray(asset.materials) && asset.materials.length > 0
        ? asset.materials
            .map(
              (m) =>
                `<span class="badge" style="margin-right:4px;margin-bottom:4px;">${this._escape(m.name)} (${this._escape(m.color)}, R:${m.roughness}, M:${m.metalness})</span>`
            )
            .join('')
        : '<span style="color:var(--text-faint);font-size:11px;">Chưa quét vật liệu (bấm Phân tích tự động).</span>';

    this.openModal({
      title: `Asset Catalog: ${asset.name}`,
      bodyHtml: `
        <div class="field-row">
          <div class="readonly-value">Bounds: [${asset.size.join(', ')}]</div>
        </div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap" data-tooltip="AI Role">
            <span class="input-prefix">Role</span>
            <select id="cat-role" aria-label="Role">${roleOpts}</select>
          </div>
          <div class="input-prefix-wrap" data-tooltip="Style">
            <span class="input-prefix">Style</span>
            <input id="cat-style" type="text" value="${this._escape(asset.style || 'standard')}" placeholder="Style" aria-label="Style" />
          </div>
        </div>
        <div class="form-grid-3 field-row">
          <div class="input-prefix-wrap" data-tooltip="Pivot">
            <span class="input-prefix">Pvt</span>
            <select id="cat-pivot" aria-label="Pivot">${pivotOpts}</select>
          </div>
          <div class="input-prefix-wrap" data-tooltip="Facing">
            <span class="input-prefix">Face</span>
            <select id="cat-facing" aria-label="Facing">${facingOpts}</select>
          </div>
          <div class="input-prefix-wrap" data-tooltip="Placement">
            <span class="input-prefix">Plc</span>
            <select id="cat-placement" aria-label="Placement">${placementOpts}</select>
          </div>
        </div>
        <div class="field-row">
          <div class="input-prefix-wrap" data-tooltip="Comma-separated Tags">
            <span class="input-prefix">Tags</span>
            <input id="cat-tags" type="text" value="${this._escape((asset.tags || []).join(', '))}" placeholder="tree, foliage..." aria-label="Tags" />
          </div>
        </div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap" data-tooltip="Footprint Radius">
            <span class="input-prefix">Rad</span>
            <input id="cat-radius" type="number" min="0.1" step="0.1" value="${asset.footprintRadius}" placeholder="1.0" aria-label="Radius" />
          </div>
          <div class="input-prefix-wrap" data-tooltip="Default Scale">
            <span class="input-prefix">Scl</span>
            <input id="cat-scale" type="number" min="0.05" step="0.05" value="${asset.defaultScale}" placeholder="1.0" aria-label="Default Scale" />
          </div>
        </div>
        <div class="field-row">
          <div id="cat-materials-list">${matsHtml}</div>
        </div>
        <div class="field-row">
          <label class="checkbox-row">
            <input id="cat-confirmed" type="checkbox"${asset.confirmed ? ' checked' : ''} />
            <span>Confirmed</span>
          </label>
        </div>
      `,
      actions: [
        {
          label: 'Phân tích tự động',
          onClick: () => {
            const updated = this.analyzeAssetCatalog(assetId);
            if (updated) {
              const roleEl = document.getElementById('cat-role');
              const styleEl = document.getElementById('cat-style');
              const pivotEl = document.getElementById('cat-pivot');
              const facingEl = document.getElementById('cat-facing');
              const tagsEl = document.getElementById('cat-tags');
              const matsEl = document.getElementById('cat-materials-list');
              if (roleEl) roleEl.value = updated.role || 'prop';
              if (styleEl) styleEl.value = updated.style || 'standard';
              if (pivotEl) pivotEl.value = updated.pivot || 'bottom_center';
              if (facingEl) facingEl.value = updated.facing || '+Z';
              if (tagsEl) tagsEl.value = (updated.tags || []).join(', ');
              if (matsEl && Array.isArray(updated.materials)) {
                matsEl.innerHTML = updated.materials
                  .map(
                    (m) =>
                      `<span class="badge" style="margin-right:4px;margin-bottom:4px;">${this._escape(m.name)} (${this._escape(m.color)}, R:${m.roughness}, M:${m.metalness})</span>`
                  )
                  .join('');
              }
              this.showToast(`Đã phân tích "${updated.name}": role=${updated.role}, style=${updated.style}.`);
            }
          },
        },
        {
          label: 'Lưu Catalog',
          className: 'primary',
          onClick: () => {
            try {
              const role = document.getElementById('cat-role')?.value || 'prop';
              const style = document.getElementById('cat-style')?.value || 'standard';
              const pivot = document.getElementById('cat-pivot')?.value || 'bottom_center';
              const facing = document.getElementById('cat-facing')?.value || '+Z';
              const tags = document.getElementById('cat-tags')?.value || '';
              const footprintRadius = Number(document.getElementById('cat-radius')?.value);
              const defaultScale = Number(document.getElementById('cat-scale')?.value);
              const placement = document.getElementById('cat-placement')?.value || 'ground';
              const confirmed = Boolean(document.getElementById('cat-confirmed')?.checked);
              this.commandManager.execute(
                new UpdateAssetCatalogCommand({
                  assetId,
                  patch: {
                    role,
                    style,
                    pivot,
                    facing,
                    tags,
                    footprintRadius,
                    defaultScale,
                    placement,
                    confirmed,
                  },
                })
              );
              this.closeModal();
              this.showToast(`Đã cập nhật Asset Catalog cho "${asset.name}".`);
            } catch (err) {
              this.showToast(err.message, true);
            }
          },
        },
        { label: 'Hủy', onClick: () => this.closeModal() },
      ],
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
      const ctrl = e.ctrlKey || e.metaKey;
      const key = (e.key || '').toLowerCase();

      if (ctrl && (e.code === 'Space' || e.key === ' ')) {
        e.preventDefault();
        this.contentBrowser?.toggleDrawer();
        return;
      }

      if (e.key === 'Escape') {
        if (this.el.modalBackdrop?.classList.contains('open')) {
          this.closeModal();
          return;
        }
        if (this.contentBrowser?.drawerOpen) {
          this.contentBrowser.closeDrawer();
          return;
        }
        if (this.menuBar?.openMenuKey || this.menuBar?.openPopoverId) {
          this.menuBar.closeAll();
          return;
        }
        const tag = e.target?.tagName?.toLowerCase();
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          this.worldState.setSelection([]);
        }
        return;
      }

      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) {
        return;
      }

      if (e.key === 'F11') {
        e.preventDefault();
        this.layoutManager?.toggleMaximizeViewport();
      } else if (e.key === 'F2') {
        e.preventDefault();
        const sel = this.worldState.getSelection();
        if (sel.length === 1) this.outliner?.startInlineRename(sel[0]);
      } else if (e.key === 'End') {
        e.preventDefault();
        this.menuBar?.snapSelectionToFloor();
      } else if (ctrl && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        this.commandManager.undo();
      } else if ((ctrl && key === 'y') || (ctrl && e.shiftKey && key === 'z')) {
        e.preventDefault();
        this.commandManager.redo();
      } else if (ctrl && key === 'c') {
        e.preventDefault();
        this.copySelection();
      } else if (ctrl && key === 'v') {
        e.preventDefault();
        this.pasteSelection();
      } else if (ctrl && key === 'd') {
        e.preventDefault();
        this.duplicateSelection();
      } else if (ctrl && key === 's') {
        e.preventDefault();
        this.performAtomicSave();
      } else if (ctrl && key === 'a') {
        e.preventDefault();
        this.worldState.setSelection(this.worldState.getObjects().map((o) => o.objectId));
      } else if (!ctrl && !e.altKey && (e.code === 'Space' || e.key === ' ') && tag !== 'button') {
        e.preventDefault();
        const cur = this.viewport.getGizmoMode();
        const order = ['translate', 'rotate', 'scale'];
        const idx = order.indexOf(cur);
        const next = order[(idx + 1) % order.length];
        this._setGizmoUi(next);
      } else if (!ctrl && !e.altKey && !this.viewport?._rmbDown && key === 'q') {
        this._setGizmoUi('select');
      } else if (!ctrl && !e.altKey && !this.viewport?._rmbDown && key === 'w') {
        this._setGizmoUi('translate');
      } else if (!ctrl && !e.altKey && !this.viewport?._rmbDown && key === 'e') {
        this._setGizmoUi('rotate');
      } else if (!ctrl && !e.altKey && !this.viewport?._rmbDown && key === 'r') {
        this._setGizmoUi('scale');
      } else if (!ctrl && !e.altKey && key === 'f') {
        this.viewport.focusSelection();
      } else if (!ctrl && !e.altKey && key === 'g') {
        this.viewportUI?.toggleGameView();
      } else if (e.key === 'Delete') {
        this.deleteSelection();
      }
    });
  }

  _bindHierarchySearchAndDrop() {
    this.el.hierarchySearch?.addEventListener('input', (e) => {
      this.searchQuery = e.target.value.trim().toLowerCase();
      this.renderHierarchy();
    });

    this.el.filterType?.addEventListener('change', (e) => {
      this.filterType = e.target.value;
      this.renderHierarchy();
    });

    this.el.filterZone?.addEventListener('change', (e) => {
      this.filterZone = e.target.value;
      this.renderHierarchy();
    });

    this.el.filterAsset?.addEventListener('change', (e) => {
      this.filterAsset = e.target.value;
      this.renderHierarchy();
    });

    this.el.filterLayer?.addEventListener('change', (e) => {
      this.filterLayer = e.target.value;
      this.renderHierarchy();
    });

    this.el.btnAddLayer?.addEventListener('click', () => {
      const name = window.prompt('Layer name', 'New Layer');
      if (name === null) return;
      try {
        const layer = this.commandManager.execute(new CreateLayerCommand({ name }));
        this.worldState.setActiveLayerId(layer.layerId);
        this.showToast(`Created Layer "${layer.name}".`);
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    this.el.activeLayerSelect?.addEventListener('change', (event) => {
      this.worldState.setActiveLayerId(event.target.value);
    });

    this.el.btnAddRegion?.addEventListener('click', () => {
      this.showToast('Click at least three world points, then double-click to close the Region. Press Escape to cancel.');
      this.viewport.beginRegionDrawing((points) => {
        const name = window.prompt('Region name', 'New Region');
        if (name === null) return;
        try {
          const region = this.commandManager.execute(new CreateRegionCommand({
            name,
            shape: { type: 'polygon', points },
          }));
          this.filterZone = region.regionId;
          if (this.el.filterZone) this.el.filterZone.value = region.regionId;
          this.showToast(`Created Region "${region.name}".`);
        } catch (err) {
          this.showToast(err.message, true);
        }
      });
    });

    this.el.btnDeleteRegion?.addEventListener('click', () => {
      const regionId = this.filterZone;
      const region = this.worldState.getRegion(regionId);
      if (!region || !window.confirm(`Delete Region "${region.name}"? Objects will remain in the world.`)) return;
      this.commandManager.execute(new DeleteRegionCommand({ regionId }));
      this.filterZone = 'all';
      this.showToast(`Deleted Region "${region.name}". Objects remain in the world.`);
    });

    this.el.zoneActiveSelect?.addEventListener('change', (e) => {
      this.worldState.setActiveZoneId(e.target.value);
    });

    this.el.btnAddZone?.addEventListener('click', () => {
      const created = this.commandManager.execute(new CreateZoneCommand());
      this.showToast(`Đã tạo ${created.name} (${created.zoneId}).`);
    });

    this.el.btnEditZone?.addEventListener('click', () => {
      this.openEditZoneModal(this.worldState.getActiveZoneId());
    });

    this.el.btnDupZone?.addEventListener('click', () => {
      try {
        const dup = this.commandManager.execute(
          new DuplicateZoneCommand({ zoneId: this.worldState.getActiveZoneId() })
        );
        this.showToast(`Đã nhân bản thành ${dup.name} (${dup.zoneId}).`);
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    this.el.btnDelZone?.addEventListener('click', () => {
      this.requestDeleteZone(this.worldState.getActiveZoneId());
    });

    const dz = this.el.rootDropzone;
    if (!dz) return;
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
      this.el.contextMenu?.classList.remove('open');
      this._ctxTargetObjectId = null;
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('blur', closeMenu);

    this.el.ctxDuplicate?.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      this.commandManager.execute(new DuplicateObjectCommand({ objectId: id }));
    });

    this.el.ctxRename?.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      this.worldState.setSelection([id]);
      this.outliner?.startInlineRename(id);
    });

    this.el.ctxDelete?.addEventListener('click', () => {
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

    this.el.btnToggleBottom?.addEventListener('click', () => {
      const next = !this.layoutManager?.state.bottomCollapsed;
      this.layoutManager?.setBottomCollapsed(next);
    });
  }

  openBottomTab(tabName) {
    this.dockManager?.ensurePanelOpen('bottom');
    this.layoutManager?.setBottomCollapsed(false);
    document.querySelectorAll('.bottom-tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.bottomTab === tabName);
    });
    document.querySelectorAll('.bottom-pane').forEach((p) => {
      p.classList.toggle('active', p.id === `bottom-pane-${tabName}`);
    });
    if (tabName === 'problems') this.renderProblems();
    if (tabName === 'performance') this.renderPerformance();
    if (tabName === 'assets') this.renderAssets();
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
      if (this.el.statusFpsVal) {
        this.el.statusFpsVal.textContent = `${this._currentFps} fps`;
      }
      if (
        !this.el.bottomDock?.classList.contains('collapsed') &&
        document.getElementById('bottom-pane-performance')?.classList.contains('active')
      ) {
        this.renderPerformance();
      }
    }, 1000);
  }

  logConsole(level, text) {
    this.contentBrowser?.logConsole(level, text);
  }

  openSmartAssignPreview() {
    const asset = this.worldState.getAsset(this.selectedAssetId);
    if (!asset) { this.showToast('Chọn một Asset trước khi chạy Smart Assign.', true); return; }
    const assignments = [];
    if (asset.type === 'texture' && asset.usage === 'Panorama (bầu trời)') {
      const currentSky = this.worldState.getEnvironment()?.sky;
      assignments.push({ kind: 'sky', assetId: asset.assetId, rotation: 0, hasExisting: Boolean(currentSky?.textureAssetId), title: `Environment Sky · ${currentSky?.textureAssetId || currentSky?.mode || 'default'} → ${asset.name}`, confidence: 'High', reason: currentSky?.textureAssetId ? 'Sky đã có texture; cần bật Overwrite.' : 'Texture được nhận dạng là Panorama (bầu trời).' });
    } else if (asset.type === 'audio') {
      const audioClass = asset.importSettings?.class || 'SFX';
      if (audioClass === 'Music') {
        this.showToast('Music phù hợp với World/Region, chưa có target 3D trong Smart Assign.', true);
        return;
      }
      const tags = Array.isArray(asset.tags) ? asset.tags.join(' ') : '';
      const semanticText = `${asset.name} ${tags} ${asset.usage || ''}`.toLowerCase();
      const rockLikeAudio = /rock|stone|boulder|scrape/.test(semanticText);
      const targets = this.worldState.getObjects().filter((object) => object.type === 'object' && /rock|stone|boulder/i.test(object.name));
      for (const object of targets) {
        assignments.push({ kind: 'audio', assetId: asset.assetId, objectId: object.objectId, hasExisting: Boolean(object.audio), title: `${object.name} · ${object.audio?.assetId || '∅'} → ${asset.name}`, confidence: rockLikeAudio ? 'High' : 'Low', reason: object.audio ? 'Đã có Audio Source; cần bật Overwrite.' : rockLikeAudio ? 'Tên Asset và Object cùng thuộc nhóm đá.' : 'Object có tên nhóm đá; tên audio không khớp mạnh.' });
      }
    }
    if (!assignments.length) {
      this.showToast('Không tìm thấy mục tiêu Sky panorama hoặc Object đá tương thích.', true);
      return;
    }
    const rows = assignments.map((item, index) => `<label class="field-row" style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-smart-assign-row="${index}" checked /><span><strong>${this._escape(item.title)}</strong><br/><small>${this._escape(item.confidence)} confidence · ${this._escape(item.reason)}</small></span></label>`).join('');
    this.openModal({
      title: 'Smart Assign Preview',
      bodyHtml: `<p>Heuristic preview; no network request is made. Review the targets, then apply all checked rows as one undoable command.</p>${rows}<label class="checkbox-field"><input id="smart-assign-overwrite" type="checkbox" /> Overwrite existing assignments</label>`,
      actions: [
        { label: 'Apply', className: 'primary', onClick: () => {
          const overwrite = Boolean(document.getElementById('smart-assign-overwrite')?.checked);
          const selected = assignments.filter((item, index) => document.querySelector(`[data-smart-assign-row="${index}"]`)?.checked && (overwrite || !item.hasExisting));
          if (!selected.length) { this.showToast('Chọn ít nhất một dòng để áp dụng.', true); return; }
          try {
            this.commandManager.execute(new SmartAssignAssetsCommand({ assignments: selected, overwrite }));
            this.closeModal();
            this.showToast(`Smart Assign đã áp dụng ${selected.length} gán.`);
          } catch (error) { this.showToast(error.message, true); }
        } },
        { label: 'Cancel', onClick: () => this.closeModal() },
      ],
    });
  }

  async importAssetFromFiles(files, { targetAssetId = null, silentModal = false } = {}) {
    let fileList = Array.from(files || []);
    if (fileList.length === 0) {
      return { ok: false, error: 'Không có file nào được chọn.' };
    }

    if (!targetAssetId) {
      const detected = await Promise.all(fileList.map(async (file) => ({ file, detection: await detectImporter(file) })));
      const modelFiles = detected.filter(({ detection }) => detection.type === 'model').map(({ file }) => file);
      const otherFiles = detected.filter(({ detection }) => detection.type !== 'model').map(({ file }) => file);
      if (otherFiles.length) {
        const settingsByType = await this._showImportSettingsDialog(detected.filter(({ detection }) => detection.type !== 'model'));
        if (settingsByType === null) return { ok: false, canceled: true };
        const report = await importNonModelFiles(otherFiles, {
          worldState: this.worldState,
          commandManager: this.commandManager,
          settingsByType,
        });
        this.renderAssets();
        if (report.imported.length) {
          this.selectedAssetId = report.imported[0].assetId;
          this.showToast(`Đã import ${report.imported.length} asset media/data.`);
        }
        for (const item of report.warnings) this.logConsole('warn', item);
        for (const item of [...report.skipped, ...report.errors]) this.logConsole('error', `${item.file}: ${item.reason}`);
        if (modelFiles.length === 0) {
          const ok = report.imported.length > 0 || report.deduplicated.length > 0;
          if (!ok && report.errors.length) this.showToast(report.errors[0].reason, true);
          return { ok, report };
        }
      }
      fileList = modelFiles;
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
        const catalogInfo = computeAssetCatalogFromBox(loadedInfo.boxSize);
        const cached = this.viewport?.assetTemplateCache?.get(assetId);
        const meshInfo = cached?.template
          ? extractMaterialsAndInfoFromThreeObject(cached.template)
          : { meshNames: [], materialInfos: [], minY: 0 };
        const analyzed = analyzeAssetMetadata(
          {
            assetId,
            name: uniqueName,
            path: loadedInfo.mainFileName,
            size: catalogInfo.size,
          },
          meshInfo
        );
        this.commandManager.execute(
          new AddAssetCommand({
            assetId,
            name: uniqueName,
            path: loadedInfo.mainFileName,
            size: catalogInfo.size,
            footprintRadius: catalogInfo.footprintRadius,
            tags: analyzed.tags,
            role: analyzed.role,
            style: analyzed.style,
            module: analyzed.module,
            pivot: analyzed.pivot,
            facing: analyzed.facing,
            materials: analyzed.materials,
            analysis: analyzed.analysis,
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

  _showImportSettingsDialog(detectedFiles) {
    const grouped = new Map();
    for (const { file, detection } of detectedFiles) {
      if (!detection.importer) continue;
      if (!grouped.has(detection.type)) grouped.set(detection.type, { importer: detection.importer, files: [] });
      grouped.get(detection.type).files.push(file);
    }
    const settingsByType = {};
    const controls = [];
    for (const [type, group] of grouped) {
      const importer = group.importer || getImporter(type);
      const key = `world-editor.import-settings.${type}`;
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch { /* ignore malformed preference */ }
      settingsByType[type] = { ...importer.defaultSettings({ name: group.files[0]?.name }), ...saved };
      const fields = Object.entries(importer.settingsSchema || {}).map(([name, schema]) => {
        const id = `import-setting-${type}-${name}`;
        const value = settingsByType[type][name] ?? schema.default ?? '';
        controls.push({ type, name, id });
        if (schema.type === 'select') return `<label class="field-row">${this._escape(name)}<select id="${id}">${(schema.options || []).map((option) => `<option value="${this._escape(option)}"${String(option) === String(value) ? ' selected' : ''}>${this._escape(option)}</option>`).join('')}</select></label>`;
        if (schema.type === 'boolean') return `<label class="checkbox-field"><input id="${id}" type="checkbox"${value ? ' checked' : ''}/>${this._escape(name)}</label>`;
        return `<label class="field-row">${this._escape(name)}<input id="${id}" type="${schema.type === 'number' ? 'number' : 'text'}"${schema.min !== undefined ? ` min="${schema.min}"` : ''}${schema.max !== undefined ? ` max="${schema.max}"` : ''} value="${this._escape(value)}" /></label>`;
      }).join('');
      settingsByType[type]._storageKey = key;
      settingsByType[type]._fieldIds = Object.fromEntries((importer.settingsSchema ? Object.keys(importer.settingsSchema) : []).map((name) => [name, `import-setting-${type}-${name}`]));
      settingsByType[type]._presetSelectId = `import-preset-${type}`;
      const presets = Object.entries(IMPORT_PRESETS).filter(([, preset]) => type === 'texture' ? ['usage', 'maxSize'].some((field) => field in preset) : type === 'audio' ? ['class', 'forceMono', 'loop', 'loadType'].some((field) => field in preset) : false);
      const presetControl = presets.length ? `<label class="field-row">Preset<select id="import-preset-${type}"><option value="">Custom / Default</option>${presets.map(([name]) => `<option value="${this._escape(name)}">${this._escape(name)}</option>`).join('')}</select></label>` : '';
      controls.push({ type, presetOptions: Object.fromEntries(presets) });
      settingsByType[type]._presetOptions = Object.fromEntries(presets);
      settingsByType[type]._presetOptionsHtml = presetControl;
      settingsByType[type]._fieldsHtml = fields;
      settingsByType[type]._fileCount = group.files.length;
    }
    if (grouped.size === 0) return Promise.resolve({});
    const sections = [...grouped.keys()].map((type) => {
      const config = settingsByType[type];
      return `<section style="margin-bottom:12px"><strong>${this._escape(type)} (${config._fileCount} file)</strong>${config._presetOptionsHtml}${config._fieldsHtml}</section>`;
    }).join('');
    return new Promise((resolve) => {
      this.openModal({
        title: 'Import Settings',
        bodyHtml: `${sections}<label class="checkbox-field"><input id="import-use-as-default" type="checkbox" checked /> Remember these settings for the next import</label>`,
        actions: [
          { label: 'Import', className: 'primary', onClick: () => {
            const remember = document.getElementById('import-use-as-default')?.checked;
            for (const type of grouped.keys()) {
              const config = settingsByType[type];
              const presetName = document.getElementById(config._presetSelectId)?.value;
              const preset = config._presetOptions[presetName] || {};
              for (const field of Object.keys(config._fieldIds)) {
                const control = document.getElementById(config._fieldIds[field]);
                if (!control) continue;
                config[field] = control.type === 'checkbox' ? control.checked : control.type === 'number' ? Number(control.value) : control.value;
              }
              settingsByType[type] = { ...config, ...preset };
              delete settingsByType[type]._storageKey;
              delete settingsByType[type]._fieldIds;
              delete settingsByType[type]._presetSelectId;
              delete settingsByType[type]._presetOptions;
              delete settingsByType[type]._presetOptionsHtml;
              delete settingsByType[type]._fieldsHtml;
              delete settingsByType[type]._fileCount;
              if (remember) localStorage.setItem(`world-editor.import-settings.${type}`, JSON.stringify(settingsByType[type]));
            }
            this.closeModal();
            resolve(settingsByType);
          } },
          { label: 'Cancel', onClick: () => { this.closeModal(); resolve(null); } },
        ],
      });
      for (const type of grouped.keys()) {
        const config = settingsByType[type];
        document.getElementById(config._presetSelectId)?.addEventListener('change', (event) => {
          const preset = config._presetOptions[event.target.value] || {};
          for (const [key, value] of Object.entries(preset)) {
            const controlId = config._fieldIds[key];
            const control = controlId && document.getElementById(controlId);
            if (control) control.type === 'checkbox' ? control.checked = Boolean(value) : control.value = String(value);
          }
        });
      }
    });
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
      title: `Zone: ${zone.name}`,
      bodyHtml: `
        <div class="field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Name</span>
            <input id="modal-zone-name" type="text" value="${this._escape(zone.name)}" placeholder="Zone Name" />
          </div>
        </div>
        <div class="field-row">
          <div class="tf-row-head"><span class="tf-row-title">Bounds Min</span></div>
          <div class="vec3-grid">
            <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="modal-zmin-x" type="number" value="${zone.bounds.min[0]}" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="modal-zmin-y" type="number" value="${zone.bounds.min[1]}" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="modal-zmin-z" type="number" value="${zone.bounds.min[2]}" placeholder="0" /></div>
          </div>
        </div>
        <div class="field-row">
          <div class="tf-row-head"><span class="tf-row-title">Bounds Max</span></div>
          <div class="vec3-grid">
            <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="modal-zmax-x" type="number" value="${zone.bounds.max[0]}" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="modal-zmax-y" type="number" value="${zone.bounds.max[1]}" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="modal-zmax-z" type="number" value="${zone.bounds.max[2]}" placeholder="0" /></div>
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
    const defaultAsset = this.selectedAssetId || assets[0].assetId;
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
          <div class="input-prefix-wrap">
            <span class="input-prefix">Asset</span>
            <select id="modal-arr-asset" aria-label="Asset">${assetOpts}</select>
          </div>
        </div>
        <div class="form-grid-3 field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">N</span>
            <input id="modal-arr-count" type="number" min="1" max="1000" value="5" placeholder="5" />
          </div>
          <div class="input-prefix-wrap">
            <span class="input-prefix">dX</span>
            <input id="modal-arr-sx" type="number" step="0.5" value="3" placeholder="3" />
          </div>
          <div class="input-prefix-wrap">
            <span class="input-prefix">dZ</span>
            <input id="modal-arr-sz" type="number" step="0.5" value="0" placeholder="0" />
          </div>
        </div>
        <div class="field-row">
          <div class="tf-row-head"><span class="tf-row-title">Origin</span></div>
          <div class="vec3-grid">
            <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="modal-arr-bx" type="number" step="0.5" value="0" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="modal-arr-by" type="number" step="0.5" value="0" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="modal-arr-bz" type="number" step="0.5" value="0" placeholder="0" /></div>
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
    const audioRefs = this.worldState.getObjects().filter((object) => object.audio?.assetId === assetId);
    const environment = this.worldState.getEnvironment();
    const skyRef = environment?.sky?.textureAssetId === assetId || environment?.sky?.hdriAssetId === assetId;
    const usageCount = instances.length + audioRefs.length + Number(skyRef);
    const supportsPhysical = isPhysicalDeleteSupported();

    const refListHtml =
      usageCount === 0
        ? '<div style="color:var(--success);font-size:12px;">Hiện không có Instance nào đang sử dụng Asset này.</div>'
        : `<div class="scan-list">${instances
            .map(
              (o) =>
                `<div class="scan-item"><span>${this._escape(o.name)}</span> <span class="tree-meta">(${this._escape(o.objectId)})</span></div>`
            )
            .join('')}${audioRefs.map((object) => `<div class="scan-item"><span>${this._escape(object.name)} · Audio</span> <span class="tree-meta">(${this._escape(object.objectId)})</span></div>`).join('')}${skyRef ? '<div class="scan-item"><span>Environment · Sky</span></div>' : ''}</div>`;

    const actions = [];

    if (instances.length > 0) {
      actions.push({
        label: `Remove from World (${instances.length})`,
        onClick: () => {
          this.closeModal();
          this.commandManager.execute(
            new RemoveAssetInstancesCommand({ assetId })
          );
          this.showToast(
            `Đã gỡ ${instances.length} model Instance khỏi World (Asset vẫn giữ trong Library).`
          );
        },
      });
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
    }
    if (usageCount > 0 && instances.length === 0) {
      actions.push({
        label: `Remove all usages and asset (${usageCount})`,
        className: 'danger',
        onClick: () => {
          this.closeModal();
          this.commandManager.execute(new RemoveAssetCommand({ assetId, removeInstances: true }));
          this.thumbnailManager.removeFromCache(assetId);
          this.showToast(`Đã xóa mọi tham chiếu và Asset "${asset.name}".`);
        },
      });
    } else {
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
          this.openModal({
            title: `CẢNH BÁO MỨC C (Bước 1/2): Xóa file vật lý "${asset.path}"`,
            bodyHtml: `File <code>${this._escape(asset.path)}</code> sẽ bị <strong>XÓA VĨNH VIỄN khỏi ổ đĩa</strong>.<br/>Số Instance đang tham chiếu: <strong>${usageCount}</strong>${refListHtml}`,
            actions: [
              {
                label: 'Tiếp tục xác nhận (Bước 2/2)',
                className: 'danger',
                onClick: () => {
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
      bodyHtml: `Phát hiện lỗi toàn vẹn dữ liệu:<ul class="error-list">${items}</ul>`,
      actions: [
        {
          label: 'Đóng',
          className: 'primary',
          onClick: () => this.closeModal(),
        },
      ],
    });
  }

  async _loadImportedWorld(fileName, worldData) {
    const missingAssets = await this.viewport.resolveAssetsForLoad(worldData.assets || []);
    if (missingAssets.length === 0) {
      this.aiPreview.clear();
      this.worldState.replaceWorldData(worldData);
      this.commandManager.clearHistory({ markClean: true });
      this.showToast(`Đã tải ${fileName} thành công.`);
      return;
    }

    const missingListHtml = missingAssets
      .map((asset) => `<li><strong>${this._escape(asset.name)}</strong> (${this._escape(asset.assetId)}): <code>${this._escape(asset.path)}</code></li>`)
      .join('');
    this.openModal({
      title: `Thiếu ${missingAssets.length} file Asset khi Load "${fileName}"`,
      bodyHtml: `Các Asset sau chưa có file trong trình duyệt hoặc đường dẫn không truy cập được:<ul class="error-list">${missingListHtml}</ul><br/>Hãy chọn <strong>Import lại file</strong> cho từng Asset hoặc chỉ định dùng hộp đỏ <strong>MODEL LOAD FAILED</strong> (không dùng cây mẫu thay thế).`,
      actions: [
        {
          label: `Import lại (${missingAssets[0].name})`,
          className: 'primary',
          onClick: () => {
            this.closeModal();
            this._reimportTargetAssetId = missingAssets[0].assetId;
            this._pendingWorldLoad = { fileName, data: worldData };
            this.el.inputImportGlb.value = '';
            this.el.inputImportGlb.click();
          },
        },
        {
          label: 'Dùng Placeholder đỏ (MODEL LOAD FAILED)',
          className: 'danger',
          onClick: () => {
            this.closeModal();
            for (const missing of missingAssets) this.viewport.markAssetUsePlaceholder(missing.assetId, true);
            this.aiPreview.clear();
            this.worldState.replaceWorldData(worldData);
            this.commandManager.clearHistory({ markClean: true });
            this.showToast(`Đã tải ${fileName} với ${missingAssets.length} Asset dùng Placeholder đỏ.`, true);
          },
        },
        { label: 'Hủy', onClick: () => this.closeModal() },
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
    this.renderAiZoneOptions();
    this.renderAiPreviewCard();
    this.renderAiHistory();
    this.renderProblems();
    this.renderPerformance();
    this._updateHud();
  }

  renderToolbar() {
    const status = this.commandManager.getStatus();
    const selection = this.worldState.getSelection();
    const hasSelection = selection.length > 0;
    const hasAssets = this.worldState.getAssets().length > 0;
    if (this.el.btnFoliageBrush) this.el.btnFoliageBrush.hidden = !this.worldState.isOpenWorld;
    if (this.el.foliageAssetSelect) {
      const previousAsset = this.el.foliageAssetSelect.value;
      const assets = this.worldState.getAssets();
      this.el.foliageAssetSelect.innerHTML = assets
        .map((asset) => `<option value="${this._escape(asset.assetId)}">${this._escape(asset.name)}</option>`)
        .join('');
      this.el.foliageAssetSelect.value = assets.some((asset) => asset.assetId === previousAsset)
        ? previousAsset
        : (assets[0]?.assetId || '');
    }
    const singleObj =
      selection.length === 1 ? this.worldState.getObject(selection[0]) : null;
    const selectedObjects = selection
      .map((id) => this.worldState.getObject(id))
      .filter(Boolean);
    const sameZoneSelected =
      selectedObjects.length > 0 &&
      selectedObjects.every((o) => o.zoneId === selectedObjects[0].zoneId);

    this.el.dirtyDot?.classList.toggle('visible', status.isDirty);
    if (this.el.dirtyIndicator) {
      this.el.dirtyIndicator.textContent = status.isDirty ? STRINGS.dirtyLabel : '';
    }
    this.menuBar?.updateDirtyIndicators(status.isDirty);
    document.title = status.isDirty
      ? `${STRINGS.brandTitle} — ${STRINGS.projectName} *`
      : `${STRINGS.brandTitle} — ${STRINGS.tabs.worldEditor}`;

    if (this.el.btnAddObject) this.el.btnAddObject.disabled = !hasAssets;
    if (this.el.btnWorldMap) this.el.btnWorldMap.hidden = !this.worldState.isOpenWorld;
    if (this.el.btnArrayPlacement) this.el.btnArrayPlacement.disabled = !hasAssets;
    if (this.el.btnGroup) this.el.btnGroup.disabled = !this.worldState.isOpenWorld && !sameZoneSelected;
    if (this.el.btnUngroup) this.el.btnUngroup.disabled = !(singleObj && singleObj.type === 'group');
    if (this.el.btnDuplicate) this.el.btnDuplicate.disabled = !hasSelection;
    if (this.el.btnDelete) this.el.btnDelete.disabled = !hasSelection;
    if (this.el.btnUndo) this.el.btnUndo.disabled = !status.canUndo;
    if (this.el.btnRedo) this.el.btnRedo.disabled = !status.canRedo;
  }

  getFilteredHierarchyObjects() {
    const query = this.searchQuery;
    const objects = query ? this.worldState.searchObjects(query) : this.worldState.getObjects();
    const typeFilter = this.filterType;
    const zoneFilter = this.filterZone;
    const assetFilter = this.filterAsset;
    const layerFilter = this.filterLayer || 'all';

    const hasActiveFilter =
      Boolean(query) ||
      typeFilter !== 'all' ||
      zoneFilter !== 'all' ||
      assetFilter !== 'all' ||
      layerFilter !== 'all';

    if (!hasActiveFilter) {
      return { objects, hasActiveFilter: false, matchedIds: null, visibleIds: null };
    }

    const matchedIds = new Set();
    const visibleIds = new Set();
    const visibleObjects = new Map();

    for (const obj of objects) {
      const matchType =
        typeFilter === 'all'
          ? true
          : typeFilter === 'procedural'
          ? isProceduralObject(obj)
          : (obj.type || 'object') === typeFilter;
      const matchZone = zoneFilter === 'all' || (this.worldState.isOpenWorld
        ? (obj.regionIds || []).includes(zoneFilter)
        : obj.zoneId === zoneFilter);
      const matchLayer = layerFilter === 'all' || obj.layerId === layerFilter;
      const matchAsset =
        assetFilter === 'all' || obj.assetId === assetFilter;

      if (matchType && matchZone && matchLayer && matchAsset) {
        matchedIds.add(obj.objectId);
        let cur = obj;
        const seen = new Set();
        while (cur && !seen.has(cur.objectId)) {
          seen.add(cur.objectId);
          visibleIds.add(cur.objectId);
          visibleObjects.set(cur.objectId, cur);
          cur = cur.parentId ? this.worldState.getObject(cur.parentId) : null;
        }
      }
    }

    return {
      objects: query ? [...visibleObjects.values()] : objects,
      hasActiveFilter: true,
      matchedIds,
      visibleIds,
    };
  }

  renderHierarchy() {
    this.outliner?.render();
    this.viewportUI?.updateEmptyHint();
  }

  _renderWorldEntitiesSection(listEl) {
    const lights = this.worldState.getLights();
    const spawns = this.worldState.getSpawnPoints();
    const triggers = this.worldState.getTriggers();
    const terrains = this.worldState.getTerrains();
    const filterZone = this.filterZone;
    const items = [];
    for (const l of lights) {
      if (this.worldState.isOpenWorld || filterZone === 'all' || l.zoneId === filterZone) {
        items.push({ kind: 'light', id: l.lightId, name: l.name, badge: `LIGHT:${l.kind}`, zoneId: l.zoneId });
      }
    }
    for (const s of spawns) {
      if (this.worldState.isOpenWorld || filterZone === 'all' || s.zoneId === filterZone) {
        items.push({ kind: 'spawn', id: s.spawnId, name: s.name, badge: 'SPAWN', zoneId: s.zoneId });
      }
    }
    for (const t of triggers) {
      if (this.worldState.isOpenWorld || filterZone === 'all' || t.zoneId === filterZone) {
        items.push({ kind: 'trigger', id: t.triggerId, name: t.name, badge: 'TRIGGER', zoneId: t.zoneId });
      }
    }
    for (const tr of terrains) {
      if (this.worldState.isOpenWorld || filterZone === 'all' || tr.zoneId === filterZone) {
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
    this.contentBrowser?.renderAssets();
  }

  renderInspector() {
    this.details?.render();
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
    this.contentBrowser?.updateProblemsBadge(validation.errors.length, count);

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
      { label: 'Instanced', val: `${stats.instancedInstanceCount || 0}` },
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
    const instCount = stats.instancedInstanceCount || 0;
    const instSuffix = instCount > 0 ? ` · ${instCount} inst` : '';
    if (this.el.viewportHud) {
      this.el.viewportHud.textContent = `${objCount} obj${instSuffix} · ${stats.geometries} geo · ${stats.textures} tex`;
    }
    const activeZone = this.worldState.getZone(this.worldState.getActiveZoneId());
    if (this.el.statusZoneName) {
      this.el.statusZoneName.textContent = activeZone?.name || 'Zone_001';
    }
    if (this.el.statusObjectsCount) {
      this.el.statusObjectsCount.textContent = `${objCount} obj`;
    }
    if (this.el.statusInstancedCount) {
      this.el.statusInstancedCount.textContent = `${instCount} inst`;
    }
  }

  _buildPhase4ObjectSection(obj) {
    const isContainer = obj.type === 'group' || obj.type === 'building';
    if (obj.type === 'group' && !obj.prefabRef) return null;

    return this._buildAccordion('phase4-props', 'Properties', (accBody) => {
      if (obj.type === 'building') {
        const bRow = document.createElement('div');
        bRow.className = 'field-row';
        bRow.innerHTML = `
          <div style="display:flex;gap:4px;">
            <div class="input-prefix-wrap" style="width:76px;">
              <span class="input-prefix">Flr</span>
              <input id="insp-bldg-floors" type="number" min="1" step="1" value="${Number(obj.metadata?.floors ?? 1)}" placeholder="1" />
            </div>
            <div class="input-prefix-wrap" style="flex:1;">
              <span class="input-prefix">Tag</span>
              <input id="insp-bldg-tag" type="text" value="${this._escape(obj.metadata?.tag ?? 'Building')}" placeholder="Tag" />
            </div>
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
          `<option value="">Material: Default</option>`,
          ...mats.map(
            (m) =>
              `<option value="${this._escape(m.materialId)}"${obj.materialRef === m.materialId ? ' selected' : ''}>${this._escape(m.name)}</option>`
          ),
        ].join('');
        matRow.innerHTML = `
          <div style="display:flex;gap:4px;">
            <div class="input-prefix-wrap" style="flex:1;">
              <span class="input-prefix">Mat</span>
              <select id="insp-mat-select">${matSelOpts}</select>
            </div>
            <button id="insp-mat-mgr-btn" class="icon-btn" type="button" data-tooltip="Material Manager">${ICONS.settings}</button>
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
          <div style="display:flex;gap:4px;align-items:center;">
            <div class="input-prefix-wrap" style="width:116px;">
              <span class="input-prefix">Col</span>
              <select id="insp-col-type">
                <option value="box"${col.type === 'box' ? ' selected' : ''}>Box</option>
                <option value="none"${col.type === 'none' ? ' selected' : ''}>None</option>
              </select>
            </div>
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
          <div class="readonly-row">
            <span class="readonly-value">${this._escape(pf?.name || obj.prefabRef.prefabId)}</span>
            <button id="insp-edit-prefab" class="icon-btn" type="button" data-tooltip="Edit Prefab">${ICONS.edit}</button>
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

    if (this.el.inspectorHeaderEdit) this.el.inspectorHeaderEdit.style.display = 'none';
    if (this.el.btnInspectorLock) this.el.btnInspectorLock.style.display = 'none';
    if (this.el.inspectorTabs) this.el.inspectorTabs.style.display = 'none';

    const zones = this.worldState.getZones();
    const zoneOpts = zones
      .map(
        (z) =>
          `<option value="${this._escape(z.zoneId)}"${z.zoneId === entity.zoneId ? ' selected' : ''}>${this._escape(z.name)} (${z.zoneId})</option>`
      )
      .join('');

    let fieldsHtml = '';
    if (ref.kind === 'light') {
      const defaultLightHex = resolveCssVarHex('--warning');
      const lightColor = /^#[0-9a-fA-F]{6}$/.test(String(entity.color || ''))
        ? entity.color
        : defaultLightHex;
      fieldsHtml = `
        <div class="field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Kind</span>
            <select id="we-light-kind">
              <option value="directional"${entity.kind === 'directional' ? ' selected' : ''}>directional</option>
              <option value="point"${entity.kind === 'point' ? ' selected' : ''}>point</option>
              <option value="ambient"${entity.kind === 'ambient' ? ' selected' : ''}>ambient</option>
            </select>
          </div>
        </div>
        <div class="field-row">
          <div style="display:flex;gap:4px;align-items:center;">
            <input id="we-light-color" type="color" value="${this._escape(lightColor)}" style="width:44px;padding:2px;" data-tooltip="Light Color" />
            <div class="input-prefix-wrap" style="flex:1;">
              <span class="input-prefix">Int</span>
              <input id="we-light-intensity" type="number" min="0" step="0.1" value="${entity.intensity}" placeholder="1.0" />
            </div>
          </div>
        </div>
        <div class="field-row">
          <div class="tf-row-head"><span class="tf-row-title">Loc</span></div>
          <div class="vec3-grid">
            <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="we-px" type="number" step="0.5" value="${entity.position[0]}" placeholder="0.0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="we-py" type="number" step="0.5" value="${entity.position[1]}" placeholder="0.0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="we-pz" type="number" step="0.5" value="${entity.position[2]}" placeholder="0.0" /></div>
          </div>
        </div>
      `;
    } else if (ref.kind === 'spawn') {
      fieldsHtml = `
        <div class="field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Tag</span>
            <input id="we-spawn-tag" type="text" value="${this._escape(entity.tag || 'PlayerStart')}" placeholder="Tag" />
          </div>
        </div>
        <div class="field-row">
          <div class="tf-row-head"><span class="tf-row-title">Loc</span></div>
          <div class="vec3-grid">
            <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="we-px" type="number" step="0.5" value="${entity.position[0]}" placeholder="0.0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="we-py" type="number" step="0.5" value="${entity.position[1]}" placeholder="0.0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="we-pz" type="number" step="0.5" value="${entity.position[2]}" placeholder="0.0" /></div>
          </div>
        </div>
        <div class="field-row">
          <div class="tf-row-head"><span class="tf-row-title">Rot</span></div>
          <div class="vec3-grid">
            <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="we-rx" type="number" step="5" value="${entity.rotation[0]}" placeholder="0.0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="we-ry" type="number" step="5" value="${entity.rotation[1]}" placeholder="0.0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="we-rz" type="number" step="5" value="${entity.rotation[2]}" placeholder="0.0" /></div>
          </div>
        </div>
      `;
    } else if (ref.kind === 'trigger') {
      fieldsHtml = `
        <div class="field-row">
          <div class="tf-row-head"><span class="tf-row-title">Min</span></div>
          <div class="vec3-grid">
            <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="we-minx" type="number" step="1" value="${entity.bounds.min[0]}" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="we-miny" type="number" step="1" value="${entity.bounds.min[1]}" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="we-minz" type="number" step="1" value="${entity.bounds.min[2]}" placeholder="0" /></div>
          </div>
        </div>
        <div class="field-row">
          <div class="tf-row-head"><span class="tf-row-title">Max</span></div>
          <div class="vec3-grid">
            <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="we-maxx" type="number" step="1" value="${entity.bounds.max[0]}" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="we-maxy" type="number" step="1" value="${entity.bounds.max[1]}" placeholder="0" /></div>
            <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="we-maxz" type="number" step="1" value="${entity.bounds.max[2]}" placeholder="0" /></div>
          </div>
        </div>
        <div class="field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Enter</span>
            <input id="we-onenter" type="text" value="${this._escape(entity.onEnter || '')}" placeholder="onEnter" />
          </div>
        </div>
        <div class="field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Exit</span>
            <input id="we-onexit" type="text" value="${this._escape(entity.onExit || '')}" placeholder="onExit" />
          </div>
        </div>
      `;
    } else if (ref.kind === 'terrain') {
      fieldsHtml = `
        <div class="field-row">
          <div class="readonly-value">${entity.width} × ${entity.depth} (${entity.resolution}×${entity.resolution})</div>
        </div>
        <div class="field-row">
          <div class="readonly-value">RLE: ${entity.heights.length / 2} runs</div>
        </div>
      `;
    }

    body.innerHTML = `
      <div class="accordion-group">
        <div class="accordion-header"><span>${ref.kind.toUpperCase()}</span></div>
        <div class="accordion-body">
          <div class="field-row">
            <div class="input-prefix-wrap">
              <span class="input-prefix">Name</span>
              <input id="we-name" type="text" value="${this._escape(entity.name)}" placeholder="Name" />
            </div>
          </div>
          <div class="field-row">
            <div class="input-prefix-wrap">
              <span class="input-prefix">Zone</span>
              <select id="we-zone">${zoneOpts}</select>
            </div>
          </div>
          ${fieldsHtml}
          <div style="display:flex;gap:4px;margin-top:8px;">
            <button id="we-apply-btn" class="primary" type="button" style="flex:1;">Apply</button>
            <button id="we-del-btn" class="icon-btn danger" type="button" data-tooltip="Delete" aria-label="Delete">${ICONS.trash}</button>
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
    if (next) {
      this.el.btnFoliageBrush?.classList.remove('active-toggle');
      if (this.el.foliageBrushBar) this.el.foliageBrushBar.style.display = 'none';
      this.viewport.setFoliageBrushConfig({ enabled: false });
    }
    if (next && this.worldState.getTerrains().length === 0 && this.worldState.getTerrainTileSets().length === 0) {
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

  toggleFoliageBrushMode() {
    if (!this.worldState.isOpenWorld) {
      this.showToast('Foliage Instance Groups require an Open World project.', true);
      return;
    }
    const next = !this.el.btnFoliageBrush?.classList.contains('active-toggle');
    if (next) {
      this.el.btnTerrainBrush?.classList.remove('active');
      if (this.el.terrainBrushBar) this.el.terrainBrushBar.style.display = 'none';
      this.viewport.setTerrainBrushConfig({ enabled: false });
    }
    this.el.btnFoliageBrush?.classList.toggle('active-toggle', next);
    if (this.el.foliageBrushBar) this.el.foliageBrushBar.style.display = next ? 'inline-flex' : 'none';
    const assets = this.worldState.getAssets();
    if (this.el.foliageAssetSelect && !this.el.foliageAssetSelect.value) {
      this.el.foliageAssetSelect.value = assets[0]?.assetId || '';
    }
    this.viewport.setFoliageBrushConfig({
      enabled: next,
      mode: this.el.foliageBrushMode?.value || 'paint',
      assetId: this.el.foliageAssetSelect?.value || assets[0]?.assetId || null,
      radius: Number(this.el.foliageRadius?.value) || 12,
      density: Number(this.el.foliageDensity?.value) || 0.1,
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

      const defaultMatHex = resolveCssVarHex('--cyan');
      this.openModal({
        title: `Materials (${mats.length})`,
        bodyHtml: `
          <div style="display:grid;grid-template-columns:1fr auto 74px 74px auto;gap:5px;align-items:center;margin-bottom:10px;">
            <input id="mm-name" type="text" placeholder="Material name..." aria-label="Material Name" />
            <input id="mm-color" type="color" value="${this._escape(defaultMatHex)}" style="width:40px;padding:2px;" data-tooltip="Base Color" aria-label="Color" />
            <div class="input-prefix-wrap" data-tooltip="Roughness">
              <span class="input-prefix">R</span>
              <input id="mm-rough" type="number" min="0" max="1" step="0.05" value="0.5" placeholder="0.5" aria-label="Roughness" />
            </div>
            <div class="input-prefix-wrap" data-tooltip="Metalness">
              <span class="input-prefix">M</span>
              <input id="mm-metal" type="number" min="0" max="1" step="0.05" value="0.2" placeholder="0.2" aria-label="Metalness" />
            </div>
            <button id="mm-create-btn" class="primary" type="button" data-tooltip="Create Material">+ Tạo</button>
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
      title: `Prefab: "${pf.name}"`,
      bodyHtml: `
        <div class="field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Name</span>
            <input id="pf-edit-name" type="text" value="${this._escape(pf.name)}" placeholder="Prefab Name" />
          </div>
        </div>
        <div class="field-row">
          <div style="display:flex;gap:4px;">
            <div class="input-prefix-wrap" style="flex:1;">
              <span class="input-prefix">Child</span>
              <select id="pf-add-asset" aria-label="Child Asset">${assetOpts}</select>
            </div>
            <div class="input-prefix-wrap" style="width:76px;">
              <span class="input-prefix">dX</span>
              <input id="pf-add-x" type="number" step="1" value="2" placeholder="2" data-tooltip="Offset X" />
            </div>
          </div>
          <label class="checkbox-row" style="margin-top:6px;">
            <input id="pf-do-add-node" type="checkbox" /> <span>Add child node on save</span>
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
