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
  ApplyZoneTileFillCommand,
  ApplyWorldBlueprintCellBatchCommand,
  ApplyWorldBlueprintCommand,
  ArrayPlacementCommand,
  AssignObjectMaterialCommand,
  AssignObjectMaterialSlotsCommand,
  ChangeObjectZoneCommand,
  CreateBuildingCommand,
  CreateLightCommand,
  CreateLayerCommand,
  CreateMaterialCommand,
  CreateMaterialFromTextureCommand,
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
  ExtractGlbMaterialsCommand,
  GroupObjectsCommand,
  ImportMapPackageCommand,
  InstantiatePrefabCommand,
  PasteObjectsCommand,
  RemoveAssetCommand,
  RemoveAssetInstancesCommand,
  ReparentObjectCommand,
  ReparentObjectsBatchCommand,
  RestoreCheckpointCommand,
  SetEnvironmentCommand,
  SnapToTerrainCommand,
  SmartAssignAssetsCommand,
  UngroupObjectCommand,
  UpdateAssetCatalogCommand,
  UpdateAssetImportSettingsCommand,
  UpdateAssetMaterialSlotsCommand,
  UpdateLightCommand,
  UpdateMaterialCommand,
  UpdateObjectCollisionCommand,
  UpdateObjectCommand,
  UpdatePrefabCommand,
  UpdateProceduralParamsCommand,
  UpdateSpawnPointCommand,
  UpdateTerrainLayersCommand,
  UpdateTriggerCommand,
  UpdateZoneCommand,
  runWorldTransaction,
} from './commands.js';
import {
  MAX_TERRAIN_BLEND_LAYERS,
  normalizeTerrainBlendLayers,
} from './render/terrainBlend.js';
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
  buildPlanContextPreview,
  computeZoneContextMetrics,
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
import { validateBuildPlan } from './ai/buildPlan.js';
import { expandBuildPlan } from './ai/scatter.js';
import {
  DEFAULT_TILE_SIZE,
  ZoneFillQueue,
  buildAutoCompleteGapPlan,
  computeZoneCoverageReport,
  detectZoneExpansionGap,
  normalizeTileSize,
} from './ai/zoneTiling.js';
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
import {
  applyTbeatPackageImport,
  downloadTbeatPackage,
  dryRunImportTbeatPackage,
  exportTbeatPackage,
  relinkMissingAssets,
} from './packageArchive.js';
import {
  detectZipPackageKind,
  dryRunMapPackage,
  getMapPackageAdapter,
} from './mapPackage/registry.js';
import './mapPackage/sylvanAdapter.js';
import { dryRunZoneWorldMigration, migrateZoneWorldToV2 } from './migration.js';
import {
  extractGlbResourcesForModel,
  extractResourcesFromExistingModelAsset,
} from './importers/glbExtract.js';
import {
  PBR_ALPHA_MODES,
  PBR_MAP_SLOTS,
  normalizePbrMaterialParams,
} from './render/pbrMaterial.js';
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
import {
  computeSmartAssignPlan,
  loadAutoSmartAssignOnImport,
  loadSmartAssignSynonyms,
  parseSynonymsFromText,
  resetSmartAssignSynonyms,
  saveAutoSmartAssignOnImport,
  saveSmartAssignSynonyms,
  serializeSynonymsToText,
} from './ai/smartAssignRules.js';
import {
  buildSmartAssignLlmContextPreview,
  loadSmartAssignLlmDisabled,
  requestSmartAssignLlmPlan,
  saveSmartAssignLlmDisabled,
} from './ai/smartAssignLlm.js';
import { ContentBrowserController } from './ui/contentBrowser.js';
import { DetailsController } from './ui/details.js';
import { renderMaterialSectionBody } from './ui/detailsMaterial.js';
import { LightingTimePanel } from './ui/lightingTimePanel.js';
import { kelvinToHex } from './environment/celestial.js';
import { createDefaultPhase7bEnvironment } from './environment/envVariables.js';
import { normalizeBinding } from './environment/bindings.js';
import { importNonModelFiles } from './importers/pipeline.js';
import { detectImporter, getImporter, IMPORT_PRESETS } from './importers/registry.js';
import {
  TEXTURE_USAGE,
  estimateTextureGpuBytes,
  normalizeTextureSettings,
  textureColorSpace,
} from './importers/texture.js';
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
    this.lightingPanelOpen = false;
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
    this.lightingTimePanel = new LightingTimePanel({ ui: this });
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
    this.lightingTimePanel.init();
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
      btnOpenLightingTime: document.getElementById('btn-open-lighting-time'),
      btnOpenAiBuilder: document.getElementById('btn-open-ai-builder'),
      panelLightingTime: document.getElementById('panel-lighting-time'),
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
      inputImportTbeat: document.getElementById('input-import-tbeat'),
      inputImportMapPkg: document.getElementById('input-import-map-pkg'),
      inputRelinkAssets: document.getElementById('input-relink-assets'),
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
      bookmarkSelect: document.getElementById('viewport-bookmark-select'),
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
      ctxGroup: document.getElementById('ctx-group'),
      ctxUngroup: document.getElementById('ctx-ungroup'),
      ctxSelectChildren: document.getElementById('ctx-select-children'),
      ctxSelectPlan: document.getElementById('ctx-select-plan'),
      ctxSelectAsset: document.getElementById('ctx-select-asset'),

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
      aiZoneDimensions: document.getElementById('ai-zone-dimensions'),
      aiTileSize: document.getElementById('ai-tile-size'),
      btnAiInspectContext: document.getElementById('btn-ai-inspect-context'),
      aiZoneExpansionBanner: document.getElementById('ai-zone-expansion-banner'),
      aiZoneExpansionText: document.getElementById('ai-zone-expansion-text'),
      btnAiFillNewArea: document.getElementById('btn-ai-fill-new-area'),
      btnAiDismissExpansion: document.getElementById('btn-ai-dismiss-expansion'),
      aiTileProgressWrap: document.getElementById('ai-tile-progress-wrap'),
      aiTileProgressLabel: document.getElementById('ai-tile-progress-label'),
      aiTileProgressFill: document.getElementById('ai-tile-progress-fill'),
      btnAiTilePause: document.getElementById('btn-ai-tile-pause'),
      btnAiTileCancel: document.getElementById('btn-ai-tile-cancel'),
      aiSeedInput: document.getElementById('ai-seed-input'),
      btnAiRandomSeed: document.getElementById('btn-ai-random-seed'),
      btnAiToggleKey: document.getElementById('btn-ai-toggle-key'),
      btnAiClearKey: document.getElementById('btn-ai-clear-key'),
      btnAiTestConn: document.getElementById('btn-ai-test-conn'),
      btnAiRefreshModels: document.getElementById('btn-ai-refresh-models'),
      btnAiGenerate: document.getElementById('btn-ai-generate'),
      btnAiFillZone: document.getElementById('btn-ai-fill-zone'),
      btnAiRegenZone: document.getElementById('btn-ai-regen-zone'),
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
    this._setBtnContent(this.el.btnOpenLightingTime, ICONS.sun);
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
    this.worldState.subscribe((eventType, payload) => {
      if (eventType === 'world:changed') {
        if (payload?.reason === 'apply-zone-tile-progress') {
          this._updateHud();
          return;
        }
        this.renderHierarchy();
        this.renderAssets();
        this.renderInspector();
        this.renderToolbar();
        this.renderBookmarkSelector();
        this.renderProblems();
        this.renderAiZoneOptions();
        this.renderAiHistory();
        this._updateHud();
        this._scheduleAutoSaveDebounce();
      } else if (eventType === 'selection:changed') {
        this.outliner?.syncSelectionDom();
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

  async exportWorldTbeatPackage({ allowMissingBlobs = false } = {}) {
    const controller = new AbortController();
    this.openModal({
      title: 'Export Project Package (.tbeat)',
      bodyHtml: `<div class="field-row"><div id="tbeat-progress-label" class="readonly-value">Đang kiểm tra và thu thập tài nguyên…</div><progress id="tbeat-progress-bar" max="100" value="5" style="width:100%;height:10px;margin-top:8px;"></progress></div>`,
      actions: [
        {
          label: 'Hủy',
          className: 'danger',
          onClick: () => controller.abort(),
        },
      ],
    });
    const updateProgress = (ev) => {
      const labelEl = document.getElementById('tbeat-progress-label');
      const barEl = document.getElementById('tbeat-progress-bar');
      if (labelEl && ev?.label) labelEl.textContent = ev.label;
      if (barEl && ev?.total) barEl.value = Math.min(100, Math.round((ev.current / ev.total) * 100));
    };

    const result = await downloadTbeatPackage(this.worldState, 'world-project.tbeat', {
      signal: controller.signal,
      onProgress: updateProgress,
      allowMissingBlobs,
    });
    this.closeModal();

    if (result.canceled) {
      this.showToast('Đã hủy xuất gói .tbeat.');
      return result;
    }
    if (!result.ok && Array.isArray(result.missingAssets) && result.missingAssets.length > 0 && !allowMissingBlobs) {
      const listHtml = result.missingAssets
        .map((m) => `<li><strong>${this._escape(m.name)}</strong> (${this._escape(m.assetId)}): ${this._escape(m.reason)}</li>`)
        .join('');
      this.openModal({
        title: `Thiếu ${result.missingAssets.length} blob tài nguyên`,
        bodyHtml: `<p>Các asset sau hiện chưa có blob nhị phân cục bộ:</p><ul class="error-list">${listHtml}</ul><p>Bạn có thể hủy để kiểm tra hoặc xuất kèm đánh dấu <code>missing</code> để người nhận Relink sau.</p>`,
        actions: [
          {
            label: 'Xuất thiếu blob (đánh dấu Missing)',
            className: 'primary',
            onClick: () => {
              this.closeModal();
              this.exportWorldTbeatPackage({ allowMissingBlobs: true });
            },
          },
          { label: 'Hủy', onClick: () => this.closeModal() },
        ],
      });
      return result;
    }
    if (!result.ok) {
      this.showValidationErrorsModal('Không thể Export .tbeat', result.errors || []);
      return result;
    }
    this.logConsole('info', `Export .tbeat: ${result.assetCount} Asset, ${result.uniqueBlobCount} blob duy nhất (${Math.round((result.totalBytes || 0) / 1024)} KB).`);
    this.showToast(`Đã xuất world-project.tbeat (${result.assetCount} Asset, ${result.uniqueBlobCount} blob).`);
    return result;
  }

  async openImportTbeatModal(file) {
    if (!file) return null;
    const controller = new AbortController();
    this.openModal({
      title: `Kiểm tra gói "${this._escape(file.name)}" (Dry-run)`,
      bodyHtml: `<div class="field-row"><div id="tbeat-import-label" class="readonly-value">Đang đọc manifest và kiểm tra checksum…</div><progress id="tbeat-import-bar" max="100" value="10" style="width:100%;height:10px;margin-top:8px;"></progress></div>`,
      actions: [{ label: 'Hủy', className: 'danger', onClick: () => controller.abort() }],
    });

    const dryRun = await dryRunImportTbeatPackage(file, this.worldState, {
      signal: controller.signal,
      onProgress: (ev) => {
        const labelEl = document.getElementById('tbeat-import-label');
        const barEl = document.getElementById('tbeat-import-bar');
        if (labelEl && ev?.label) labelEl.textContent = ev.label;
        if (barEl && ev?.total) barEl.value = Math.min(100, Math.round((ev.current / ev.total) * 100));
      },
    });
    this.closeModal();

    if (dryRun.canceled) {
      this.showToast('Đã hủy kiểm tra gói dự án.');
      return dryRun;
    }
    if (!dryRun.ok) {
      this.showValidationErrorsModal('Gói dự án không hợp lệ', dryRun.errors || []);
      return dryRun;
    }

    const warningsHtml = dryRun.warnings?.length
      ? `<ul class="error-list">${dryRun.warnings.map((w) => `<li>${this._escape(w)}</li>`).join('')}</ul>`
      : '';
    const conflictEntries = Object.entries(dryRun.idConflicts || {})
      .map(([k, ids]) => `${this._escape(k)}: ${ids.length}`)
      .join(' · ');

    const runApply = async (mode) => {
      const applyController = new AbortController();
      this.openModal({
        title: mode === 'merge' ? 'Đang Merge gói dự án…' : 'Đang mở gói dự án mới…',
        bodyHtml: `<div class="field-row"><div id="tbeat-apply-label" class="readonly-value">Đang khôi phục asset vào IndexedDB…</div><progress id="tbeat-apply-bar" max="100" value="10" style="width:100%;height:10px;margin-top:8px;"></progress></div>`,
        actions: [{ label: 'Hủy & Rollback', className: 'danger', onClick: () => applyController.abort() }],
      });
      const res = await applyTbeatPackageImport(dryRun, {
        mode,
        worldState: this.worldState,
        commandManager: this.commandManager,
        allowPartialMissing: true,
        signal: applyController.signal,
        onProgress: (ev) => {
          const labelEl = document.getElementById('tbeat-apply-label');
          const barEl = document.getElementById('tbeat-apply-bar');
          if (labelEl && ev?.label) labelEl.textContent = ev.label;
          if (barEl && ev?.total) barEl.value = Math.min(100, Math.round((ev.current / ev.total) * 100));
        },
      });
      this.closeModal();
      if (!res.ok) {
        this.showValidationErrorsModal('Import thất bại (đã Rollback an toàn)', res.errors || []);
        return;
      }
      this.renderAll();
      if (res.missingAssets?.length) {
        this.showToast(`Đã import với ${res.missingAssets.length} asset thiếu blob (dùng Relink Missing Assets để khôi phục).`, true);
      } else {
        this.showToast(mode === 'merge'
          ? `Đã Merge ${res.restoredCount} asset (1 bước Undo).`
          : `Đã mở gói "${file.name}" (${res.restoredCount} asset).`);
      }
    };

    this.openModal({
      title: `Dry-run: ${this._escape(file.name)}`,
      bodyHtml: `
        <ul class="error-list">
          <li>Định dạng: <strong>${this._escape(dryRun.format)}</strong> · Schema v${dryRun.schemaVersion}</li>
          <li>Asset: <strong>${dryRun.counts.assets}</strong> · Object: <strong>${dryRun.counts.objects}</strong> · Material: <strong>${dryRun.counts.materials}</strong></li>
          <li>Dung lượng ước tính: <strong>${this._formatBytesShort(dryRun.estimatedBytes)}</strong></li>
          <li>Trùng ID khi Merge: <strong>${dryRun.conflictCount}</strong> ${conflictEntries ? `(${conflictEntries})` : ''}</li>
          <li>Thiếu/Hỏng blob: <strong>${(dryRun.missingBlobs?.length || 0) + (dryRun.corruptBlobs?.length || 0)}</strong></li>
        </ul>
        ${warningsHtml}
      `,
      actions: [
        { label: 'Mở thành Dự án mới', className: 'primary', onClick: () => { this.closeModal(); runApply('replace'); } },
        { label: 'Merge vào World hiện tại (1 Undo)', onClick: () => { this.closeModal(); runApply('merge'); } },
        { label: 'Hủy', onClick: () => this.closeModal() },
      ],
    });
    return dryRun;
  }

  async openZipOrMapPackage(file) {
    if (!file) return null;
    try {
      const detected = await detectZipPackageKind(file);
      if (detected.kind === 'map_package') {
        return await this.openImportMapPackageModal(file, { detected });
      }
      if (detected.kind === 'tbeat_project') {
        return await this.openImportTbeatModal(file);
      }
      if (detected.kind === 'open_world_cells') {
        this.openModal({
          title: `Phát hiện Open World .zip: ${this._escape(file.name)}`,
          bodyHtml: `<p>Gói này là bản lưu Open World Cell (${detected.entryCount} mục trong Central Directory). Chưa có thay đổi nào được áp dụng vào cảnh.</p><p>Bạn muốn tải thế giới này ngay không?</p>`,
          actions: [
            { label: 'Hủy', onClick: () => this.closeModal() },
            {
              label: 'Load Open World .zip',
              className: 'primary',
              onClick: async () => {
                this.closeModal();
                try {
                  const result = await importWorldCellsZip(await file.arrayBuffer());
                  if (!result.ok) {
                    this.showValidationErrorsModal('Không thể Load Open World .zip', result.errors || []);
                    return;
                  }
                  await this._loadImportedWorld(file.name, result.data);
                  this.showToast(`Đã Load ${result.cellCount} Cell (${result.objectCount} Object) từ ZIP.`);
                } catch (err) {
                  this.showValidationErrorsModal('Không thể Load Open World .zip', [err.message]);
                }
              },
            },
          ],
        });
        return detected;
      }
      this.showValidationErrorsModal('Gói ZIP không khớp định dạng hỗ trợ', [
        `Không phát hiện được map_manifest.json, gói dự án .tbeat, hoặc Open World Cell .zip trong "${file.name}" (${detected.entryCount} mục đọc từ Central Directory).`,
      ]);
      return detected;
    } catch (error) {
      this.showValidationErrorsModal('Không đọc được tệp ZIP', [error?.message || 'Lỗi đọc Central Directory của ZIP.']);
      return null;
    }
  }

  async openImportMapPackageModal(file, { detected = null } = {}) {
    if (!file) return null;
    const controller = new AbortController();
    this.openModal({
      title: `Kiểm tra Map Package "${this._escape(file.name)}" (Dry-run)`,
      bodyHtml: `<div class="field-row"><div id="map-pkg-dry-label" class="readonly-value">Đang đọc Central Directory và map_manifest.json…</div><progress id="map-pkg-dry-bar" max="100" value="15" style="width:100%;height:10px;margin-top:8px;"></progress></div>`,
      actions: [{ label: 'Hủy', className: 'danger', onClick: () => controller.abort() }],
    });

    const dryRun = await dryRunMapPackage(file, this.worldState, {
      _detected: detected,
      signal: controller.signal,
      onProgress: (ev) => {
        const labelEl = document.getElementById('map-pkg-dry-label');
        const barEl = document.getElementById('map-pkg-dry-bar');
        if (labelEl && ev?.label) labelEl.textContent = ev.label;
        if (barEl && ev?.total) barEl.value = Math.min(100, Math.round((ev.current / ev.total) * 100));
      },
    });
    this.closeModal();

    if (dryRun.canceled) {
      this.showToast('Đã hủy kiểm tra Map Package.');
      return dryRun;
    }
    if (dryRun.redirectKind === 'tbeat_project') {
      return await this.openImportTbeatModal(file);
    }
    if (!dryRun.ok) {
      this.showValidationErrorsModal('Map Package không hợp lệ', dryRun.errors || []);
      return dryRun;
    }

    const counts = dryRun.counts || {};
    const caps = dryRun.capabilities || {};
    const warningsHtml = dryRun.warnings?.length
      ? `<ul class="error-list">${dryRun.warnings.map((w) => `<li>${this._escape(w)}</li>`).join('')}</ul>`
      : '';
    const dirtyNoticeHtml = this.commandManager.isDirty
      ? `<div class="field-row" style="padding:8px 10px;border:1px solid #d97706;background:rgba(217,119,6,0.12);border-radius:6px;margin-bottom:10px;">
           <strong>Cảnh báo chưa lưu:</strong> World hiện tại đang có thay đổi chưa lưu. Khi xác nhận, hệ thống sẽ tự tạo Checkpoint trước khi nhập và hỗ trợ <strong>Undo 1 bước</strong>.
         </div>`
      : '';

    const defaultTerrainMode = caps.hasHeightmap ? 'heightmap' : 'terrain_glb';
    const glbOptionDisabled = caps.hasTerrainGlb ? '' : 'disabled';
    const hmOptionDisabled = caps.hasHeightmap ? '' : 'disabled';

    const executeImport = async (opts) => {
      const adapter = getMapPackageAdapter(dryRun.adapterId);
      if (!adapter || typeof adapter.importPackage !== 'function') {
        this.showValidationErrorsModal('Chưa sẵn sàng nhập Map Package', [
          `Adapter "${dryRun.adapterId}" mới hỗ trợ Dry-Run; bộ dựng cảnh đang được cài đặt.`,
        ]);
        return;
      }

      const applyController = new AbortController();
      this.openModal({
        title: `Đang nhập "${this._escape(dryRun.packageName)}"…`,
        bodyHtml: `<div class="field-row"><div id="map-pkg-apply-label" class="readonly-value">Đang tạo Checkpoint an toàn trước khi nhập…</div><progress id="map-pkg-apply-bar" max="100" value="5" style="width:100%;height:10px;margin-top:8px;"></progress></div>`,
        actions: [{ label: 'Hủy & Rollback', className: 'danger', onClick: () => applyController.abort() }],
      });

      const updateProgress = (ev) => {
        const labelEl = document.getElementById('map-pkg-apply-label');
        const barEl = document.getElementById('map-pkg-apply-bar');
        if (labelEl && ev?.label) labelEl.textContent = ev.label;
        if (barEl && ev?.total) barEl.value = Math.min(100, Math.round((ev.current / ev.total) * 100));
      };

      try {
        const checkpointRes = await saveCheckpoint(this.worldState, `Trước Import Map: ${dryRun.packageName}`);
        if (!checkpointRes?.ok) {
          throw new Error(checkpointRes?.errors?.join('; ') || 'Không thể tạo Checkpoint trước khi Import.');
        }

        const buildRes = await adapter.importPackage(dryRun, this.worldState, {
          ...opts,
          signal: applyController.signal,
          onProgress: updateProgress,
        });
        if (!buildRes?.ok) {
          throw new Error(buildRes?.errors?.join('; ') || 'Không thể chuyển đổi dữ liệu Map Package.');
        }

        updateProgress({ current: 95, total: 100, label: 'Đang ghi Transaction vào WorldState (Undo 1 bước)…' });
        this.aiPreview?.clear?.();
        this.commandManager.execute(
          new ImportMapPackageCommand({
            nextWorldData: buildRes.worldData,
            activeZoneId: buildRes.activeZoneId || null,
            selection: [],
            label: `Import Map Package (${dryRun.packageName})`,
          })
        );
        if (typeof this.viewport?.resolveAssetsForLoad === 'function') {
          await this.viewport.resolveAssetsForLoad(this.worldState.getAssets());
        }
        this.closeModal();
        this.renderAll();
        if (typeof this.renderBookmarkSelector === 'function') this.renderBookmarkSelector();
        this.showToast(`Đã nhập "${dryRun.packageName}" (${counts.placements || 0} instances, 1 bước Undo).`);
        if (buildRes.reportNotes?.length) {
          for (const note of buildRes.reportNotes) this.logConsole('info', note);
        }
      } catch (err) {
        this.closeModal();
        if (err?.name === 'AbortError' || applyController.signal.aborted) {
          this.showToast('Đã hủy Import Map Package (thế giới gốc giữ nguyên).');
        } else {
          this.showValidationErrorsModal('Import Map Package thất bại (đã Rollback an toàn)', [err?.message || 'Lỗi không xác định.']);
        }
      }
    };

    this.openModal({
      title: `Import Map Package: ${this._escape(dryRun.packageName)}`,
      bodyHtml: `
        ${dirtyNoticeHtml}
        <ul id="map-pkg-dryrun-summary" style="margin:0 0 10px;padding-left:18px;font-size:12px;line-height:1.55;color:var(--text-primary,#e2e8f0);">
          <li>Adapter: <strong>${this._escape(dryRun.adapterLabel)}</strong> (v${this._escape(dryRun.version)}) · Seed: <strong>${this._escape(String(dryRun.seed))}</strong></li>
          <li>Thế giới: <strong>${dryRun.worldSize}×${dryRun.worldSize}m</strong> · Độ cao: <strong>${dryRun.heightRange.minY.toFixed(2)}m → ${dryRun.heightRange.maxY.toFixed(2)}m</strong> · Mặt nước: <strong>${dryRun.waterLevel.toFixed(2)}m</strong></li>
          <li>Thành phần: <strong>${counts.biomes ?? 0} Biomes</strong> · <strong>${counts.placements ?? 0} Placements</strong> (${counts.uniqueModels ?? 0} glTF) · <strong>${counts.trails ?? 0} Trails</strong> · <strong>${counts.pools ?? 0} Pools</strong></li>
          <li>Sanctum: <strong>${counts.pillars ?? 0} Pillars</strong> · <strong>${counts.braziers ?? 0} Braziers</strong> · <strong>${counts.stelae ?? 0} Stelae</strong> · Textures: <strong>${(counts.terrainTextures ?? 0) + (counts.customTextures ?? 0)}</strong></li>
          <li>Dung lượng giải nén ước tính: <strong>${this._formatBytesShort(dryRun.estimatedBytes)}</strong></li>
        </ul>
        ${warningsHtml}
        <div class="field-row" style="margin-top:10px;">
          <label style="display:block;font-weight:600;margin-bottom:4px;">Chế độ nhập</label>
          <label style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
            <input type="radio" name="map-pkg-mode" value="replace" checked />
            <span>Tạo World mới (Replace — mặc định, tự tạo Checkpoint & Undo 1 bước)</span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;opacity:0.6;cursor:not-allowed;" title="Cần remap ID + điểm neo/offset">
            <input type="radio" name="map-pkg-mode" value="merge" disabled />
            <span>Merge vào World hiện tại — <em>Sắp có (cần remap ID + điểm neo/offset)</em></span>
          </label>
        </div>
        <div class="field-row" style="margin-top:8px;">
          <label style="display:block;font-weight:600;margin-bottom:4px;">Preset nhập</label>
          <label style="display:inline-flex;align-items:center;gap:6px;margin-right:14px;">
            <input type="radio" name="map-pkg-preset" value="full" checked />
            <span>Nhập đầy đủ để chỉnh sửa</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px;">
            <input type="radio" name="map-pkg-preset" value="quick" />
            <span>Nhập nhanh / nhẹ RAM</span>
          </label>
        </div>
        <div class="field-row" style="margin-top:8px;">
          <label for="map-pkg-terrain-mode" style="display:block;font-weight:600;margin-bottom:4px;">Chế độ địa hình</label>
          <select id="map-pkg-terrain-mode" style="width:100%;">
            <option value="heightmap" ${defaultTerrainMode === 'heightmap' ? 'selected' : ''} ${hmOptionDisabled}>Terrain đơn 360×360 (lưới 513×513, chia 8×8 chunk) + Splat 4 kênh (điêu khắc được)</option>
            <option value="terrain_glb" ${defaultTerrainMode === 'terrain_glb' ? 'selected' : ''} ${glbOptionDisabled}>Dùng terrain/terrain.glb tĩnh (nhẹ RAM, không điêu khắc)</option>
          </select>
        </div>
        <div class="field-row" style="margin-top:8px;">
          <label style="display:block;font-weight:600;margin-bottom:4px;">Nhóm dữ liệu nhập</label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;font-size:12px;">
            <label><input type="checkbox" id="map-pkg-opt-terrain" checked /> Địa hình (Terrain + Splat)</label>
            <label><input type="checkbox" id="map-pkg-opt-models" checked /> Mô hình glTF &amp; ${counts.placements ?? 0} Instances</label>
            <label><input type="checkbox" id="map-pkg-opt-biomes" checked /> ${counts.biomes ?? 0} Biomes (Voronoi Regions)</label>
            <label><input type="checkbox" id="map-pkg-opt-sanctum" checked /> Sanctum (tách nhóm + Braziers)</label>
            <label><input type="checkbox" id="map-pkg-opt-water" checked /> ${counts.pools ?? 0} Hồ &amp; ${counts.trails ?? 0} Đường mòn</label>
            <label><input type="checkbox" id="map-pkg-opt-bookmarks" checked /> Camera Bookmarks (POI)</label>
          </div>
        </div>
      `,
      actions: [
        { label: 'Hủy', onClick: () => this.closeModal() },
        {
          label: 'Nhập Map Package (Replace)',
          className: 'primary',
          onClick: () => {
            const preset = document.querySelector('input[name="map-pkg-preset"]:checked')?.value || 'full';
            const terrainMode = document.getElementById('map-pkg-terrain-mode')?.value || defaultTerrainMode;
            const opts = {
              mode: 'replace',
              preset,
              terrainMode,
              includeTerrain: document.getElementById('map-pkg-opt-terrain')?.checked ?? true,
              includeModels: document.getElementById('map-pkg-opt-models')?.checked ?? true,
              includeBiomes: document.getElementById('map-pkg-opt-biomes')?.checked ?? true,
              includeSanctum: document.getElementById('map-pkg-opt-sanctum')?.checked ?? true,
              includeWaterAndTrails: document.getElementById('map-pkg-opt-water')?.checked ?? true,
              includeBookmarks: document.getElementById('map-pkg-opt-bookmarks')?.checked ?? true,
            };
            this.closeModal();
            if (this.commandManager.isDirty) {
              this.openModal({
                title: 'Xác nhận thay thế World chưa lưu',
                bodyHtml: `<p>World hiện tại đang có thay đổi chưa lưu. Hệ thống sẽ tạo <strong>Checkpoint</strong> trước khi thay thế bằng <strong>${this._escape(dryRun.packageName)}</strong>, và bạn có thể <strong>Undo 1 bước</strong> nếu muốn quay lại.</p>`,
                actions: [
                  { label: 'Quay lại', onClick: () => this.closeModal() },
                  {
                    label: 'Tạo Checkpoint & Nhập ngay',
                    className: 'primary',
                    onClick: () => {
                      this.closeModal();
                      executeImport(opts);
                    },
                  },
                ],
              });
              return;
            }
            executeImport(opts);
          },
        },
      ],
    });

    // Wire preset toggle to auto-switch terrainMode recommendation cleanly
    const terrainSelect = document.getElementById('map-pkg-terrain-mode');
    document.querySelectorAll('input[name="map-pkg-preset"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!terrainSelect) return;
        if (radio.value === 'quick' && caps.hasTerrainGlb) {
          terrainSelect.value = 'terrain_glb';
        } else if (radio.value === 'full' && caps.hasHeightmap) {
          terrainSelect.value = 'heightmap';
        }
      });
    });

    return dryRun;
  }

  openRelinkMissingAssetsModal() {
    const missing = this.worldState.getAssets().filter((a) => a.status === 'missing');
    const summaryHtml = missing.length
      ? `<p>Có <strong>${missing.length}</strong> asset đang thiếu blob (<code>status: missing</code>):</p><ul class="error-list">${missing.map((a) => `<li><strong>${this._escape(a.name)}</strong> (${this._escape(a.type || 'model')}) · SHA-256: <code>${this._escape((a.hash || a.bundleManifest?.mainSha256 || '').slice(0, 12))}…</code></li>`).join('')}</ul>`
      : `<p>Hiện không có asset nào gắn nhãn <code>status: missing</code>. Bạn vẫn có thể chọn file để đối chiếu và khôi phục theo SHA-256.</p>`;
    this.openModal({
      title: 'Relink Missing Assets (khớp SHA-256)',
      bodyHtml: `${summaryHtml}<p>Chọn các file gốc trên máy; hệ thống đối chiếu đúng mã SHA-256 và khôi phục lại asset.</p>`,
      actions: [
        {
          label: 'Chọn file để Relink…',
          className: 'primary',
          onClick: () => {
            this.closeModal();
            if (this.el.inputRelinkAssets) {
              this.el.inputRelinkAssets.value = '';
              this.el.inputRelinkAssets.click();
            }
          },
        },
        { label: 'Đóng', onClick: () => this.closeModal() },
      ],
    });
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

    this.el.btnOpenLightingTime?.addEventListener('click', () => {
      this.setLightingPanelOpen(!this.lightingPanelOpen);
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

    this.el.inputImportTbeat?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      await this.openImportTbeatModal(file);
      e.target.value = '';
    });

    this.el.inputImportMapPkg?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      await this.openZipOrMapPackage(file);
      e.target.value = '';
    });

    this.el.inputRelinkAssets?.addEventListener('change', async (e) => {
      const files = e.target.files;
      if (!files?.length) return;
      const result = await relinkMissingAssets(this.worldState, files, { commandManager: this.commandManager });
      e.target.value = '';
      if (result.relinked.length > 0) {
        this.renderAssets();
        this.renderInspector();
        this.showToast(`Đã relink ${result.relinked.length} asset theo SHA-256.`);
      } else {
        this.showToast('Không tìm thấy file nào khớp SHA-256 của asset đang thiếu.', true);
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

    this.el.bookmarkSelect?.addEventListener('change', (e) => {
      const bookmarkId = e.target.value;
      if (!bookmarkId) return;
      const bookmarks = this.worldState.getCameraBookmarks?.() || [];
      const bm = bookmarks.find((item) => item.bookmarkId === bookmarkId);
      if (!bm) return;
      this.viewport?.focusCameraPose?.(bm.position, bm.target);
      this.showToast(`Camera: ${bm.name}`);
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
    this.el.aiTargetZone?.addEventListener('change', () => this.renderAiZoneOptions());
    this.el.aiTargetArea?.addEventListener('change', () => this.renderAiZoneOptions());
    this.el.aiTileSize?.addEventListener('change', () => this.renderAiZoneOptions());
    this.el.btnAiInspectContext?.addEventListener('click', () => this.openAiContextModal());
    this.el.btnAiFillNewArea?.addEventListener('click', () => this.fillZoneExpansionGap());
    this.el.btnAiDismissExpansion?.addEventListener('click', () => this.dismissZoneExpansionGap());
    this.el.btnAiTilePause?.addEventListener('click', () => this.toggleZoneTileQueuePause());
    this.el.btnAiTileCancel?.addEventListener('click', () => this.cancelZoneTileQueue());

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

    this.el.btnAiFillZone?.addEventListener('click', () => {
      this.fillActiveZoneTiled({ replaceExisting: false });
    });

    this.el.btnAiRegenZone?.addEventListener('click', () => {
      this.regenerateAiInZone();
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

  setLightingPanelOpen(open) {
    const next = Boolean(open);
    this.lightingPanelOpen = next;
    this.dockManager?.setLightingPanelOpen(next);
    if (this.el.panelLightingTime) {
      this.el.panelLightingTime.hidden = !next;
    }
    this.el.btnOpenLightingTime?.classList.toggle('active-toggle', next);
    if (next) {
      this.lightingTimePanel?.render();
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
        : [
            ['whole_zone', 'Cả Zone'],
            ['add_to_zone', 'Add to Zone'],
            ['replace_zone', 'Replace Zone'],
            ['selection_bounds', 'Vùng chọn'],
            ['around_camera', 'Quanh camera'],
            ['new_zone', 'New Zone'],
          ];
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
      if (this.el.aiZoneDimensions) {
        try {
          const areaParams = this._getAiTargetAreaParams();
          const metrics = computeZoneContextMetrics({ name: this.el.aiTargetArea?.value || 'Area' }, areaParams.targetBounds);
          this.el.aiZoneDimensions.textContent = `${metrics.widthM}×${metrics.depthM} m (${metrics.areaHa} ha)`;
        } catch {
          this.el.aiZoneDimensions.textContent = 'Open World Area';
        }
      }
      return;
    }
    if (this.el.aiTargetAreaRow) this.el.aiTargetAreaRow.style.display = 'none';
    const mode = this.el.aiTargetMode?.value || 'whole_zone';
    const needsExistingZone = mode !== 'new_zone';
    if (this.el.aiTargetZoneRow) {
      this.el.aiTargetZoneRow.style.display = needsExistingZone ? 'block' : 'none';
    }
    if (this.el.aiTargetZone) {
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
    if (this.el.aiZoneDimensions) {
      const tileSize = normalizeTileSize(this.el.aiTileSize?.value || DEFAULT_TILE_SIZE);
      const targetZone =
        mode === 'new_zone'
          ? { zoneId: null, name: 'New Zone', bounds: { min: [-50, 0, -50], max: [50, 50, 50] } }
          : this.worldState.getZone(this.el.aiTargetZone?.value || this.worldState.getActiveZoneId());
      const metrics = computeZoneContextMetrics(targetZone, targetZone?.bounds, tileSize);
      this.el.aiZoneDimensions.textContent =
        `${metrics.name}: ${metrics.widthM}×${metrics.depthM} m (${metrics.areaHa} ha) · ${metrics.totalTiles} ô (${tileSize}m) · ~${metrics.estimatedObjectsRange[0]}-${metrics.estimatedObjectsRange[1]} obj`;
      this.el.aiZoneDimensions.title = `Bounds [${metrics.bounds.min.join(', ')}] .. [${metrics.bounds.max.join(', ')}]`;
    }
    if (this.el.aiZoneExpansionBanner) {
      const targetZone =
        mode === 'new_zone'
          ? null
          : this.worldState.getZone(this.el.aiTargetZone?.value || this.worldState.getActiveZoneId());
      const gap = targetZone ? detectZoneExpansionGap(targetZone) : { expanded: false };
      if (gap.expanded) {
        this.el.aiZoneExpansionBanner.hidden = false;
        if (this.el.aiZoneExpansionText) {
          this.el.aiZoneExpansionText.textContent =
            `Zone đã mở rộng (+${gap.uncoveredAreaHa} ha) — Sinh phần mới?`;
        }
      } else {
        this.el.aiZoneExpansionBanner.hidden = true;
      }
    }
  }

  _getAiTargetAreaParams() {
    if (!this.worldState.isOpenWorld) {
      const mode = this.el.aiTargetMode?.value || 'whole_zone';
      const targetZoneId = mode === 'new_zone' ? null : (this.el.aiTargetZone?.value || this.worldState.getActiveZoneId());
      const zone = targetZoneId ? this.worldState.getZone(targetZoneId) : null;
      const zb = zone?.bounds || { min: [-50, 0, -50], max: [50, 50, 50] };
      if (mode === 'selection_bounds') {
        const selected = this.worldState.getSelection().map((id) => this.worldState.getObject(id)).filter(Boolean);
        if (!selected.length) throw new Error('Chọn ít nhất 1 Object để dùng chế độ "Vùng chọn".');
        const pos = selected.map((o) => o.transform.position);
        const pad = 4;
        const minX = Math.max(zb.min[0], Math.min(...pos.map((p) => p[0])) - pad);
        const maxX = Math.min(zb.max[0], Math.max(...pos.map((p) => p[0])) + pad);
        const minZ = Math.max(zb.min[2], Math.min(...pos.map((p) => p[2])) - pad);
        const maxZ = Math.min(zb.max[2], Math.max(...pos.map((p) => p[2])) + pad);
        return {
          targetArea: null,
          targetBounds: {
            min: [minX, zb.min[1], minZ],
            max: [Math.max(minX + 4, maxX), zb.max[1], Math.max(minZ + 4, maxZ)],
          },
        };
      }
      if (mode === 'around_camera') {
        const camTarget = this.viewport.getOrbitTargetWorldPosition();
        const radius = Math.max(8, Number(this.el.aiTargetRadius?.value) || 40);
        const minX = Math.max(zb.min[0], camTarget.x - radius);
        const maxX = Math.min(zb.max[0], camTarget.x + radius);
        const minZ = Math.max(zb.min[2], camTarget.z - radius);
        const maxZ = Math.min(zb.max[2], camTarget.z + radius);
        return {
          targetArea: null,
          targetBounds: {
            min: [minX, zb.min[1], minZ],
            max: [Math.max(minX + 4, maxX), zb.max[1], Math.max(minZ + 4, maxZ)],
          },
        };
      }
      return { targetArea: null, targetBounds: null };
    }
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
    const mode = this.el.aiTargetMode?.value || 'whole_zone';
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

  openAiContextModal() {
    let params;
    try {
      params = this._getAiParamsFromUi();
    } catch (err) {
      this.showToast(err.message, true);
      return null;
    }
    const targetZone = params.targetZoneId
      ? this.worldState.getZone(params.targetZoneId)
      : params.targetBounds
      ? { zoneId: null, name: 'Target Area', bounds: params.targetBounds }
      : { zoneId: null, name: 'New Zone', bounds: { min: [-50, 0, -50], max: [50, 50, 50] } };
    const preview = buildPlanContextPreview({
      prompt: params.prompt || '(chưa nhập prompt)',
      mode: params.mode,
      targetZone,
      targetArea: params.targetArea,
      targetBounds: params.targetBounds || targetZone?.bounds || null,
      worldSummary: this.worldState.getWorldSummary(),
      assetCatalog: this.worldState.getAssetCatalog(),
      seed: params.seed,
      smartGenerate: this.getSmartGenerateConfig(),
    });
    const bodyHtml =
      `<div><strong>ZONE:</strong> ${this._escape(preview.zoneMetrics.name)} — ` +
      `<code>${preview.zoneMetrics.widthM} × ${preview.zoneMetrics.depthM} m</code> (${preview.zoneMetrics.areaHa} ha, ` +
      `${preview.zoneMetrics.totalTiles} ô 256m)</div>` +
      `<div style="margin-top:8px;"><strong>User Context gửi AI (JSON):</strong></div>` +
      `<pre class="ai-context-pre" id="ai-context-preview-user">${this._escape(preview.userText)}</pre>` +
      `<div style="margin-top:8px;"><strong>System Rules:</strong></div>` +
      `<pre class="ai-context-pre" id="ai-context-preview-system">${this._escape(preview.systemPrompt)}</pre>`;
    this.openModal({
      title: 'Ngữ cảnh gửi AI World Builder',
      bodyHtml,
      actions: [{ label: 'Đóng', className: 'primary', onClick: () => this.closeModal() }],
    });
    return preview;
  }

  logAiDebugBundle(action, { mode = null, targetZoneId = null, expanded = null, extra = null } = {}) {
    const resolvedZoneId =
      targetZoneId ||
      expanded?.target?.zoneId ||
      (mode && mode !== 'new_zone' && !this.worldState.isOpenWorld ? this.worldState.getActiveZoneId() : null);
    const liveZone = resolvedZoneId ? this.worldState.getZone(resolvedZoneId) : null;
    const bundle = {
      timestamp: Date.now(),
      action: String(action || 'generate'),
      mode: mode || expanded?.target?.mode || this.el?.aiTargetMode?.value || 'new_zone',
      zoneId: resolvedZoneId || null,
      zoneBoundsAtGenerate: liveZone?.bounds
        ? structuredClone(liveZone.bounds)
        : expanded?.zoneBoundsAtGenerate
        ? structuredClone(expanded.zoneBoundsAtGenerate)
        : null,
      targetBounds: expanded?.target?.bounds ? structuredClone(expanded.target.bounds) : null,
      generatedExtent: expanded?.generatedExtent ? structuredClone(expanded.generatedExtent) : null,
      clampsAndSkips: Array.isArray(expanded?.clampsAndSkips) ? structuredClone(expanded.clampsAndSkips) : [],
      warnings: Array.isArray(expanded?.warnings) ? [...expanded.warnings] : [],
      stats: expanded?.stats ? structuredClone(expanded.stats) : null,
      ...(extra && typeof extra === 'object' ? extra : {}),
    };
    this._lastAiDebugBundle = bundle;
    const fmtB = (b) => (b ? `[${b.min.join(',')}]..[${b.max.join(',')}]` : 'none');
    this.logConsole(
      bundle.clampsAndSkips.length > 0 ? 'warning' : 'info',
      `[AI Debug Bundle:${bundle.action}] mode=${bundle.mode} zone=${bundle.zoneId || 'new'} ` +
        `zoneBounds=${fmtB(bundle.zoneBoundsAtGenerate)} targetBounds=${fmtB(bundle.targetBounds)} ` +
        `generatedExtent=${fmtB(bundle.generatedExtent)} clampsAndSkips=${bundle.clampsAndSkips.length}` +
        (bundle.clampsAndSkips.length > 0
          ? ` (${bundle.clampsAndSkips.slice(0, 3).map((c) => c.reason || c.op).join('; ')})`
          : '')
    );
    return bundle;
  }

  _previewValidatedPlan(
    plan,
    { prompt, mode, targetZoneId, targetArea = null, targetBounds = null, source = 'ai', showErrorModal = true } = {}
  ) {
    const freshZone = targetZoneId ? this.worldState.getZone(targetZoneId) : null;
    const resolvedTargetBounds =
      targetBounds ||
      (mode && mode !== 'new_zone' && mode !== 'add_to_area' && mode !== 'replace_area'
        ? freshZone?.bounds || null
        : null);
    const expanded = expandBuildPlan(plan, {
      worldState: this.worldState,
      targetMode: mode,
      targetZoneId,
      targetArea,
      targetBounds: resolvedTargetBounds,
      smartGenerate: this.getSmartGenerateConfig(),
    });

    this.logAiDebugBundle(source === 'mock' ? 'mock_preview' : 'generate_preview', {
      mode,
      targetZoneId,
      expanded,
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
    const mode = currentPlan?.target?.mode || this.el.aiTargetMode?.value || 'new_zone';
    const targetZoneId =
      mode === 'new_zone' || mode === 'add_to_area' || mode === 'replace_area'
        ? null
        : currentPlan?.target?.zoneId ||
          this.el.aiTargetZone?.value ||
          this.worldState.getActiveZoneId();
    const freshZoneBounds = targetZoneId ? this.worldState.getZone(targetZoneId)?.bounds : null;
    const bounds =
      freshZoneBounds ||
      expanded?.target?.bounds ||
      this.worldState.getActiveZone()?.bounds ||
      { min: [-50, 0, -50], max: [50, 50, 50] };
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

    return this._previewValidatedPlan(currentPlan, {
      prompt: this.aiPreview.getPrompt(),
      mode,
      targetZoneId,
      targetArea: currentPlan.target.area,
      targetBounds: freshZoneBounds || currentPlan.target.bounds,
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
      const freshTargetBounds = params.targetBounds || targetZone?.bounds || null;
      const reqCtx = {
        prompt: params.prompt,
        mode: params.mode,
        targetZone,
        targetArea: params.targetArea,
        targetBounds: freshTargetBounds,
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
        targetBounds: freshTargetBounds,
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
      const freshTargetBounds = params.targetBounds || targetZone?.bounds || null;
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
        targetBounds: freshTargetBounds,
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
    this.viewport?.clearCoverageOverlay?.();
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

  _updateZoneTileProgressUi(progress) {
    const wrap = this.el.aiTileProgressWrap;
    if (!wrap) return;
    if (!progress || progress.status === 'idle') {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    if (this.el.aiTileProgressLabel) {
      this.el.aiTileProgressLabel.textContent =
        progress.status === 'paused'
          ? `${progress.label} (Paused)`
          : progress.status === 'completed'
          ? `${progress.label} · Hoàn tất`
          : progress.status === 'cancelled'
          ? `${progress.label} · Đã dừng`
          : `${progress.label}${progress.activeTileKey ? ` [${progress.activeTileKey}]` : ''}`;
    }
    if (this.el.aiTileProgressFill) {
      this.el.aiTileProgressFill.style.width = `${Math.max(0, Math.min(100, progress.pct || 0))}%`;
    }
    if (this.el.btnAiTilePause) {
      this.el.btnAiTilePause.textContent = progress.status === 'paused' ? 'Resume' : 'Pause';
    }
  }

  toggleZoneTileQueuePause() {
    const q = this._activeZoneTileQueue;
    if (!q) return;
    if (q.paused) {
      q.resume();
    } else {
      q.pause();
      this.viewport?.syncFromWorldState?.();
      this.renderHierarchy();
      this.renderAssets();
      this._updateHud();
    }
    this._updateZoneTileProgressUi(q.getProgress());
  }

  cancelZoneTileQueue() {
    const q = this._activeZoneTileQueue;
    if (!q) return;
    q.cancel();
    this._updateZoneTileProgressUi(q.getProgress());
  }

  async _runZoneTileQueueExecution({
    masterPlan,
    targetZoneId,
    zoneBounds,
    prompt,
    mode = 'whole_zone',
    replaceExisting = true,
    replaceEdited = false,
    preserveEdited = false,
  }) {
    if (this._zoneTileQueueRunning) {
      this.showToast('Đang chạy sinh Zone theo ô, hãy chờ hoặc bấm Cancel.', true);
      return null;
    }
    const tileSize = normalizeTileSize(this.el.aiTileSize?.value || DEFAULT_TILE_SIZE);
    const seed = Number(masterPlan?.seed || this.aiSeed) || 12345;
    const cmd = new ApplyZoneTileFillCommand({
      prompt,
      mode,
      targetZoneId,
      seed,
      replaceExisting,
      replaceEdited,
      preserveEdited,
    });

    const queue = new ZoneFillQueue({
      masterPlan,
      zoneBounds,
      worldState: this.worldState,
      assets: this.worldState.getAssets(),
      tileSize,
      zoneSeed: seed,
      smartGenerate: this.getSmartGenerateConfig(),
    });
    this._activeZoneTileQueue = queue;
    this._zoneTileQueueRunning = true;
    this._setAiBusyState(true);
    this._updateZoneTileProgressUi(queue.getProgress());

    try {
      cmd.begin(this.worldState);
      const runRes = await queue.run({
        onTileReady: (tileResult) => {
          cmd.commitTile(this.worldState, tileResult.expanded);
        },
        onProgress: (progress) => {
          this._updateZoneTileProgressUi(progress);
        },
        yieldMs: 4,
      });

      if (cmd._committedTiles === 0 && runRes.cancelled) {
        cmd.rollback(this.worldState);
        this.showToast('Đã hủy Fill Zone (chưa áp dụng ô nào).');
        return null;
      }

      const summary = cmd.finalize(this.worldState, { cancelled: Boolean(runRes.cancelled) });
      this.commandManager.recordExecuted(cmd);
      this.aiPreview.clear();
      this.viewport?.clearCoverageOverlay?.();
      this.renderAiPreviewCard();
      this.renderAiZoneOptions();
      this.renderAiHistory();
      this.showToast(
        runRes.cancelled
          ? `Đã dừng ở ${summary.committedTiles}/${runRes.totalTiles} ô (${summary.objectCount} Object, giữ phần đã xong — 1 Undo).`
          : `Đã phủ ${summary.committedTiles} ô (${summary.objectCount} Object) — 1 lần Undo để hoàn lại.`
      );
      return summary;
    } catch (err) {
      cmd.rollback(this.worldState);
      this.showToast(`Fill Zone thất bại (đã rollback an toàn): ${err.message}`, true);
      return null;
    } finally {
      this._zoneTileQueueRunning = false;
      this._activeZoneTileQueue = null;
      this._setAiBusyState(false);
    }
  }

  async fillActiveZoneTiled({ replaceExisting = false, replaceEdited = false, preserveEdited = false } = {}) {
    if (this.worldState.isOpenWorld) {
      this.showToast('Fill Zone theo ô áp dụng cho Zone World. Open World dùng Plan World.', true);
      return null;
    }
    let params;
    try {
      params = this._getAiParamsFromUi();
    } catch (err) {
      this.showToast(err.message, true);
      return null;
    }
    const targetZoneId = params.targetZoneId || this.worldState.getActiveZoneId();
    const zone = targetZoneId ? this.worldState.getZone(targetZoneId) : null;
    if (!zone) {
      this.showToast('Không tìm thấy Zone đích.', true);
      return null;
    }

    if (replaceExisting && !replaceEdited && !preserveEdited) {
      const targets = collectZoneReplaceTargets(this.worldState, targetZoneId, { includeEdited: false });
      if (targets.editedCount > 0) {
        this.openModal({
          title: `Xác nhận sinh lại Zone (${targets.editedCount} AI Object đã chỉnh)`,
          bodyHtml: `Zone đang có <strong>${targets.editedCount}</strong> AI Object đã chỉnh tay và <strong>${targets.preservedUserCount}</strong> Object người dùng đặt.`,
          actions: [
            {
              label: 'Giữ Object đã chỉnh, thay phần chưa chỉnh',
              className: 'primary',
              onClick: () => {
                this.closeModal();
                this.fillActiveZoneTiled({ replaceExisting: true, replaceEdited: false, preserveEdited: true });
              },
            },
            {
              label: 'Thay thế tất cả AI Object',
              className: 'danger',
              onClick: () => {
                this.closeModal();
                this.fillActiveZoneTiled({ replaceExisting: true, replaceEdited: true, preserveEdited: false });
              },
            },
            { label: 'Hủy', onClick: () => this.closeModal() },
          ],
        });
        return null;
      }
    }

    const promptText = params.prompt || this.aiPreview.getPrompt() || STRINGS.aiBuilder.samplePrompts[0];
    let rawPlan = this.aiPreview.hasPreview() ? structuredClone(this.aiPreview.getPlan()) : null;
    if (!rawPlan) {
      if (
        this.aiClient?.provider !== 'mock' &&
        typeof this.aiClient?.hasApiKey === 'function' &&
        this.aiClient.hasApiKey() &&
        params.prompt
      ) {
        try {
          const generated = await this.aiClient.generatePlan({
            prompt: promptText,
            mode: 'whole_zone',
            targetZone: zone,
            targetBounds: zone.bounds,
            worldSummary: this.worldState.getWorldSummary(),
            assetCatalog: this.worldState.getAssetCatalog(),
            seed: params.seed,
            smartGenerate: this.getSmartGenerateConfig(),
          });
          rawPlan = generated.plan;
        } catch (err) {
          this.showToast(sanitizeSecretText(err?.message || 'Generate thất bại, dùng Plan mẫu.', this.aiClient?.getApiKey?.() || ''), true);
          rawPlan = null;
        }
      }
      if (!rawPlan) {
        rawPlan = buildMockPlan({
          prompt: promptText,
          mode: 'whole_zone',
          targetZone: zone,
          assetCatalog: this.worldState.getAssetCatalog(),
          seed: params.seed,
          smartGenerate: this.getSmartGenerateConfig(),
        });
      }
    }

    const validated = validateBuildPlan(rawPlan, {
      worldState: this.worldState,
      targetMode: 'whole_zone',
      targetZoneId,
      targetBounds: zone.bounds,
      smartGenerate: this.getSmartGenerateConfig(),
    });
    if (!validated.valid) {
      this.showValidationErrorsModal('Build Plan không hợp lệ', validated.errors);
      return null;
    }

    return this._runZoneTileQueueExecution({
      masterPlan: validated.normalizedPlan,
      targetZoneId,
      zoneBounds: zone.bounds,
      prompt: promptText,
      mode: replaceExisting ? 'whole_zone' : 'add_to_zone',
      replaceExisting,
      replaceEdited,
      preserveEdited,
    });
  }

  regenerateAiInZone() {
    return this.fillActiveZoneTiled({ replaceExisting: true });
  }

  dismissZoneExpansionGap() {
    const targetZoneId = this.el.aiTargetZone?.value || this.worldState.getActiveZoneId();
    const zone = targetZoneId ? this.worldState.getZone(targetZoneId) : null;
    if (!zone) return;
    this.commandManager.execute(
      new UpdateZoneCommand({
        zoneId: zone.zoneId,
        patch: {
          metadata: {
            ...(zone.metadata || {}),
            expansionPromptDismissedBounds: structuredClone(zone.bounds),
          },
        },
      })
    );
    this.renderAiZoneOptions();
  }

  async fillZoneExpansionGap() {
    const targetZoneId = this.el.aiTargetZone?.value || this.worldState.getActiveZoneId();
    const zone = targetZoneId ? this.worldState.getZone(targetZoneId) : null;
    if (!zone) return null;
    const gap = detectZoneExpansionGap(zone);
    if (!gap.expanded || gap.uncoveredRects.length === 0) {
      this.showToast('Zone không còn phần diện tích trống mới.');
      this.renderAiZoneOptions();
      return null;
    }
    const promptText = (this.el.aiPromptInput?.value || '').trim() || STRINGS.aiBuilder.samplePrompts[0];
    const seed = Number(this.el.aiSeedInput?.value || this.aiSeed) || 12345;
    const tileSize = normalizeTileSize(this.el.aiTileSize?.value || DEFAULT_TILE_SIZE);
    const smartGenerate = this.getSmartGenerateConfig();

    const cmd = new ApplyZoneTileFillCommand({
      prompt: `${promptText} (Fill new area)`,
      mode: 'add_to_zone',
      targetZoneId: zone.zoneId,
      seed,
      replaceExisting: false,
    });

    this._zoneTileQueueRunning = true;
    this._setAiBusyState(true);
    try {
      cmd.begin(this.worldState);
      for (let rIdx = 0; rIdx < gap.uncoveredRects.length; rIdx += 1) {
        const rectBounds = gap.uncoveredRects[rIdx];
        const rectZone = { zoneId: zone.zoneId, name: `${zone.name}_gap_${rIdx + 1}`, bounds: rectBounds };
        const rectPlan = buildMockPlan({
          prompt: promptText,
          mode: 'whole_zone',
          targetZone: rectZone,
          assetCatalog: this.worldState.getAssetCatalog(),
          seed: seed + rIdx + 1,
          smartGenerate,
        });
        const validated = validateBuildPlan(rectPlan, {
          worldState: this.worldState,
          targetMode: 'add_to_zone',
          targetZoneId: zone.zoneId,
          targetBounds: rectBounds,
          smartGenerate,
        });
        if (!validated.valid) continue;
        const q = new ZoneFillQueue({
          masterPlan: validated.normalizedPlan,
          zoneBounds: rectBounds,
          worldState: this.worldState,
          assets: this.worldState.getAssets(),
          tileSize,
          zoneSeed: seed + rIdx + 1,
          smartGenerate,
        });
        this._activeZoneTileQueue = q;
        await q.run({
          onTileReady: (tileResult) => cmd.commitTile(this.worldState, tileResult.expanded),
          onProgress: (prog) => this._updateZoneTileProgressUi(prog),
          yieldMs: 4,
        });
      }
      const summary = cmd.finalize(this.worldState);
      this.commandManager.recordExecuted(cmd);
      this.renderAiZoneOptions();
      this.renderAiHistory();
      this.showToast(`Đã sinh thêm ${summary.objectCount} Object vào phần mở rộng Zone (giữ nguyên nội dung cũ — 1 Undo).`);
      return summary;
    } catch (err) {
      cmd.rollback(this.worldState);
      this.showToast(`Fill phần mới thất bại: ${err.message}`, true);
      return null;
    } finally {
      this._zoneTileQueueRunning = false;
      this._activeZoneTileQueue = null;
      this._setAiBusyState(false);
    }
  }

  autoCompletePreviewCoverage(report = null) {
    if (!this.aiPreview.hasPreview()) return null;
    const expanded = this.aiPreview.getExpandedPlan();
    const currentPlan = this.aiPreview.getPlan();
    const zoneBounds = expanded?.target?.bounds || this.worldState.getActiveZone()?.bounds;
    const rep =
      report ||
      computeZoneCoverageReport(zoneBounds, {
        proceduralObjects: expanded.proceduralObjects,
        objects: expanded.objects,
      });
    const completedPlan = buildAutoCompleteGapPlan(rep, zoneBounds, {
      basePlan: currentPlan,
      assetCatalog: this.worldState.getAssetCatalog(),
      seed: expanded.seed || this.aiSeed,
    });
    const mode = currentPlan?.target?.mode || this.el.aiTargetMode?.value || 'whole_zone';
    const targetZoneId =
      mode === 'new_zone'
        ? null
        : currentPlan?.target?.zoneId || this.el.aiTargetZone?.value || this.worldState.getActiveZoneId();
    return this._previewValidatedPlan(completedPlan, {
      prompt: this.aiPreview.getPrompt(),
      mode,
      targetZoneId,
      targetArea: currentPlan?.target?.area,
      targetBounds: zoneBounds,
      source: this.aiPreview.currentSource || 'mock',
    });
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

    if ((mode === 'replace_zone' || mode === 'whole_zone' || mode === 'replace_area') && !replaceEdited) {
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
      this.viewport?.clearCoverageOverlay?.();
      this.renderAiPreviewCard();
      this.renderAiZoneOptions();
      this.renderAiHistory();
      this.logAiDebugBundle('apply', {
        mode,
        targetZoneId: summary.zoneId,
        expanded: expandedPlan,
        extra: { planId: summary.planId, createdObjectCount: summary.createdObjectIds.length },
      });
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

    const covBounds = expanded.target?.bounds || this.worldState.getActiveZone()?.bounds;
    const coverage = computeZoneCoverageReport(covBounds, {
      proceduralObjects: expanded.proceduralObjects || [],
      objects: expanded.objects || [],
    });
    const covBox = document.createElement('div');
    covBox.className = 'ai-coverage-box';
    covBox.id = 'ai-coverage-box';

    const covHead = document.createElement('div');
    covHead.style.display = 'flex';
    covHead.style.justifyContent = 'space-between';
    covHead.style.alignItems = 'center';
    covHead.style.gap = '6px';
    const covTitle = document.createElement('span');
    covTitle.textContent = `Coverage: Ground ${coverage.groundCoveragePct}% · ${coverage.totalObjects} obj`;
    if (coverage.underCovered) {
      covTitle.style.color = '#fbbf24';
      covTitle.style.fontWeight = '600';
    }
    const covBtns = document.createElement('div');
    covBtns.style.display = 'flex';
    covBtns.style.gap = '4px';

    const overlayBtn = document.createElement('button');
    overlayBtn.type = 'button';
    overlayBtn.id = 'btn-ai-coverage-overlay';
    overlayBtn.textContent = this.viewport?._coverageOverlayEnabled ? 'Hide Overlay' : 'Coverage Overlay';
    overlayBtn.addEventListener('click', () => {
      const next = !this.viewport?._coverageOverlayEnabled;
      this.viewport?.setCoverageOverlay?.(next, { zoneBounds: covBounds, report: coverage });
      overlayBtn.textContent = next ? 'Hide Overlay' : 'Coverage Overlay';
    });
    covBtns.appendChild(overlayBtn);

    if (coverage.underCovered) {
      const acBtn = document.createElement('button');
      acBtn.type = 'button';
      acBtn.id = 'btn-ai-auto-complete';
      acBtn.className = 'primary';
      acBtn.textContent = 'Auto-Complete';
      acBtn.addEventListener('click', () => this.autoCompletePreviewCoverage(coverage));
      covBtns.appendChild(acBtn);
    }
    covHead.append(covTitle, covBtns);
    covBox.appendChild(covHead);

    const covGrid = document.createElement('div');
    covGrid.className = 'ai-coverage-grid';
    for (const rowCells of coverage.sectors) {
      for (const cell of rowCells) {
        const cellEl = document.createElement('div');
        cellEl.className = `ai-coverage-cell ${
          !cell.groundCovered ? 'cov-empty' : cell.isSparse ? 'cov-warn' : 'cov-ok'
        }`;
        cellEl.textContent = String(cell.count);
        cellEl.title = `Ô (${cell.row + 1},${cell.col + 1}): ${cell.count} obj · Ground ${cell.groundCoveragePct}%`;
        covGrid.appendChild(cellEl);
      }
    }
    covBox.appendChild(covGrid);
    if (coverage.warnings.length > 0) {
      const covWarn = document.createElement('div');
      covWarn.style.marginTop = '4px';
      covWarn.style.color = '#fbbf24';
      covWarn.style.fontSize = '11px';
      covWarn.textContent = coverage.warnings.join(' ');
      covBox.appendChild(covWarn);
    }
    card.appendChild(covBox);
    if (this.viewport?._coverageOverlayEnabled) {
      this.viewport.setCoverageOverlay(true, { zoneBounds: covBounds, report: coverage });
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

      const selectPlanBtn = document.createElement('button');
      selectPlanBtn.type = 'button';
      selectPlanBtn.innerHTML = ICONS.select;
      selectPlanBtn.dataset.tooltip = 'Select Plan Objects';
      selectPlanBtn.setAttribute('aria-label', 'Select Plan Objects');
      selectPlanBtn.disabled = remainingCount === 0;
      selectPlanBtn.addEventListener('click', () => {
        const matchingIds = this.worldState
          .getObjects()
          .filter((o) => o.metadata?.generatedBy?.planId === entry.planId)
          .map((o) => o.objectId);
        if (matchingIds.length === 0) {
          this.showToast(`Không còn Object nào thuộc ${entry.planId}.`, true);
          return;
        }
        this.worldState.setSelection(matchingIds, { primaryId: matchingIds[0] });
        this.showToast(`Đã chọn ${matchingIds.length} Object thuộc ${entry.planId}.`);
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

      actRow.append(selectPlanBtn, reuseBtn, delPlanBtn);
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

  _formatBytesShort(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  }

  _buildTextureSettingsFormHtml(asset, prefix = 'tex') {
    const s = normalizeTextureSettings({ ...(asset.importSettings || {}), usage: asset.importSettings?.usage || asset.usage || 'Auto' }, asset.usage || 'Auto');
    const srcW = asset.importMetadata?.sourceWidth || asset.importMetadata?.dimensions?.[0] || 0;
    const srcH = asset.importMetadata?.sourceHeight || asset.importMetadata?.dimensions?.[1] || 0;
    const scale = srcW && srcH ? Math.min(1, s.maxSize / Math.max(srcW, srcH)) : 1;
    const rtW = srcW ? Math.max(1, Math.round(srcW * scale)) : 0;
    const rtH = srcH ? Math.max(1, Math.round(srcH * scale)) : 0;
    const gpuBytes = estimateTextureGpuBytes({ width: rtW, height: rtH, generateMipmaps: s.generateMipmaps });
    const usageOpts = TEXTURE_USAGE.map((u) => `<option value="${this._escape(u)}"${s.usage === u ? ' selected' : ''}>${this._escape(u)}</option>`).join('');
    const maxSizeOpts = [256, 512, 1024, 2048, 4096].map((v) => `<option value="${v}"${s.maxSize === v ? ' selected' : ''}>${v}px</option>`).join('');
    const wrapOpts = ['repeat', 'clamp', 'mirror'].map((w) => `<option value="${w}"${s.wrap === w ? ' selected' : ''}>${w}</option>`).join('');
    const filterOpts = ['linear', 'nearest'].map((f) => `<option value="${f}"${s.filter === f ? ' selected' : ''}>${f}</option>`).join('');
    const gpuStats = this.viewport?.textureManager?.getAssetStats?.(asset.assetId);
    const liveBadge = gpuStats?.loadedCount ? ` · Live refs: ${gpuStats.refCount}` : ' · Lazy (chưa nạp GPU)';
    return `
      <div class="field-row">
        <div class="readonly-value" id="${prefix}-tex-dims">Gốc: ${srcW || '?'}×${srcH || '?'} → GPU: ${rtW || '?'}×${rtH || '?'} (${textureColorSpace(s.usage)})</div>
      </div>
      <div class="field-row">
        <div class="readonly-value" id="${prefix}-tex-vram">Ước lượng VRAM: ${this._formatBytesShort(gpuBytes)}${liveBadge}</div>
      </div>
      <div class="form-grid-2 field-row">
        <div class="input-prefix-wrap"><span class="input-prefix">Usage</span><select id="${prefix}-tex-usage" aria-label="Texture Usage">${usageOpts}</select></div>
        <div class="input-prefix-wrap"><span class="input-prefix">Max</span><select id="${prefix}-tex-maxSize" aria-label="Max Texture Size">${maxSizeOpts}</select></div>
      </div>
      <div class="form-grid-3 field-row">
        <div class="input-prefix-wrap"><span class="input-prefix">Wrap</span><select id="${prefix}-tex-wrap" aria-label="Texture Wrap">${wrapOpts}</select></div>
        <div class="input-prefix-wrap"><span class="input-prefix">Filter</span><select id="${prefix}-tex-filter" aria-label="Texture Filter">${filterOpts}</select></div>
        <div class="input-prefix-wrap"><span class="input-prefix">Aniso</span><input id="${prefix}-tex-aniso" type="number" min="1" max="16" step="1" value="${s.anisotropy}" aria-label="Anisotropy" /></div>
      </div>
      <div class="form-grid-2 field-row">
        <label class="checkbox-row"><input id="${prefix}-tex-mips" type="checkbox"${s.generateMipmaps ? ' checked' : ''} /><span>Mipmaps</span></label>
        <label class="checkbox-row"><input id="${prefix}-tex-flipy" type="checkbox"${s.flipY ? ' checked' : ''} /><span>Flip Y</span></label>
        <label class="checkbox-row"><input id="${prefix}-tex-premult" type="checkbox"${s.premultiplyAlpha ? ' checked' : ''} /><span>Premult Alpha</span></label>
        <label class="checkbox-row"><input id="${prefix}-tex-alpha" type="checkbox"${s.alphaIsTransparency ? ' checked' : ''} /><span>Alpha Transparency</span></label>
        <label class="checkbox-row"><input id="${prefix}-tex-flipg" type="checkbox"${s.flipGreen ? ' checked' : ''} /><span>Flip Green (Normal)</span></label>
      </div>
    `;
  }

  _bindTextureSettingsFormEvents(rootEl, asset, prefix = 'tex') {
    const srcW = asset.importMetadata?.sourceWidth || asset.importMetadata?.dimensions?.[0] || 0;
    const srcH = asset.importMetadata?.sourceHeight || asset.importMetadata?.dimensions?.[1] || 0;
    const refreshReadout = () => {
      const usage = rootEl.querySelector(`#${prefix}-tex-usage`)?.value || 'Auto';
      const maxSize = Number(rootEl.querySelector(`#${prefix}-tex-maxSize`)?.value) || 4096;
      const mips = Boolean(rootEl.querySelector(`#${prefix}-tex-mips`)?.checked);
      const scale = srcW && srcH ? Math.min(1, maxSize / Math.max(srcW, srcH)) : 1;
      const rtW = srcW ? Math.max(1, Math.round(srcW * scale)) : 0;
      const rtH = srcH ? Math.max(1, Math.round(srcH * scale)) : 0;
      const gpuBytes = estimateTextureGpuBytes({ width: rtW, height: rtH, generateMipmaps: mips });
      const dimsEl = rootEl.querySelector(`#${prefix}-tex-dims`);
      const vramEl = rootEl.querySelector(`#${prefix}-tex-vram`);
      if (dimsEl) dimsEl.textContent = `Gốc: ${srcW || '?'}×${srcH || '?'} → GPU: ${rtW || '?'}×${rtH || '?'} (${textureColorSpace(usage)})`;
      if (vramEl) vramEl.textContent = `Ước lượng VRAM: ${this._formatBytesShort(gpuBytes)}`;
      const flipGInput = rootEl.querySelector(`#${prefix}-tex-flipg`);
      if (flipGInput) flipGInput.disabled = usage !== 'Normal';
    };
    for (const suffix of ['usage', 'maxSize', 'mips']) {
      rootEl.querySelector(`#${prefix}-tex-${suffix}`)?.addEventListener('change', refreshReadout);
    }
    refreshReadout();
    return () => ({
      usage: rootEl.querySelector(`#${prefix}-tex-usage`)?.value || 'Auto',
      maxSize: Number(rootEl.querySelector(`#${prefix}-tex-maxSize`)?.value) || 4096,
      wrap: rootEl.querySelector(`#${prefix}-tex-wrap`)?.value || 'repeat',
      filter: rootEl.querySelector(`#${prefix}-tex-filter`)?.value || 'linear',
      anisotropy: Number(rootEl.querySelector(`#${prefix}-tex-aniso`)?.value) || 4,
      generateMipmaps: Boolean(rootEl.querySelector(`#${prefix}-tex-mips`)?.checked),
      flipY: Boolean(rootEl.querySelector(`#${prefix}-tex-flipy`)?.checked),
      premultiplyAlpha: Boolean(rootEl.querySelector(`#${prefix}-tex-premult`)?.checked),
      alphaIsTransparency: Boolean(rootEl.querySelector(`#${prefix}-tex-alpha`)?.checked),
      flipGreen: Boolean(rootEl.querySelector(`#${prefix}-tex-flipg`)?.checked),
    });
  }

  openAssetCatalogModal(assetId) {
    const rawAsset = this.worldState.getAsset(assetId);
    if (rawAsset?.type === 'texture') {
      const thumbSrc = this.thumbnailManager?.getMemoryCached?.(rawAsset);
      this.openModal({
        title: `Texture Settings: ${rawAsset.name}`,
        bodyHtml: `
          ${thumbSrc ? `<div class="field-row" style="text-align:center;"><img src="${this._escape(thumbSrc)}" alt="${this._escape(rawAsset.name)}" style="max-width:160px;max-height:110px;border-radius:4px;border:1px solid var(--border-subtle);" /></div>` : ''}
          ${this._buildTextureSettingsFormHtml(rawAsset, 'modal')}
        `,
        actions: [
          {
            label: 'Áp dụng GPU Settings',
            className: 'primary',
            onClick: () => {
              try {
                const nextSettings = this._readTextureSettingsModal?.();
                if (!nextSettings) return;
                this.commandManager.execute(new UpdateAssetImportSettingsCommand({
                  assetId,
                  usage: nextSettings.usage,
                  settings: nextSettings,
                }));
                this.closeModal();
                this.renderInspector();
                this.renderAssets();
                this.showToast(`Đã áp dụng Texture GPU Settings cho "${rawAsset.name}".`);
              } catch (err) {
                this.showToast(err.message, true);
              }
            },
          },
          { label: 'Hủy', onClick: () => this.closeModal() },
        ],
      });
      const modalBody = document.getElementById('modal-body');
      this._readTextureSettingsModal = modalBody ? this._bindTextureSettingsFormEvents(modalBody, rawAsset, 'modal') : null;
      return;
    }

    const asset = normalizeAssetCatalog(rawAsset);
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
        const targetId = this.worldState.getPrimarySelectionId?.() || this.worldState.getSelectedObjectId();
        if (targetId) this.outliner?.startInlineRename(targetId);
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
      } else if (ctrl && e.shiftKey && key === 'g') {
        e.preventDefault();
        this.ungroupSelection();
      } else if (ctrl && !e.shiftKey && key === 'g') {
        e.preventDefault();
        this.groupSelection();
      } else if (ctrl && key === 's') {
        e.preventDefault();
        this.performAtomicSave();
      } else if (ctrl && key === 'a') {
        e.preventDefault();
        const visibleIds = this.outliner?.getVisibleOrderIds?.();
        const ids = visibleIds && visibleIds.length > 0
          ? visibleIds
          : this.getFilteredHierarchyObjects().objects.map((o) => o.objectId);
        this.worldState.setSelection(ids, { primaryId: ids[ids.length - 1] || null });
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
      const draggedIds = this.outliner?._getDraggedIds?.() || (this._draggedObjectId ? [this._draggedObjectId] : []);
      if (draggedIds.length === 0) return;
      e.preventDefault();
      dz.classList.add('drag-over');
    });
    dz.addEventListener('dragleave', () => {
      dz.classList.remove('drag-over');
    });
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      const draggedIds = this.outliner?._getDraggedIds?.() || (this._draggedObjectId ? [this._draggedObjectId] : []);
      if (this.outliner?._clearDragState) this.outliner._clearDragState();
      else {
        this._draggedObjectIds = null;
        this._draggedObjectId = null;
      }
      if (draggedIds.length === 0) return;
      try {
        this.commandManager.execute(
          new ReparentObjectsBatchCommand({
            objectIds: draggedIds,
            newParentId: null,
            keepWorldTransform: true,
          })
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
      const sel = this.worldState.getSelection();
      const ids = sel.length > 1 && sel.includes(id) ? sel : [id];
      try {
        this.commandManager.execute(new DuplicateObjectCommand({ objectIds: ids }));
      } catch (err) {
        this.showToast(err.message, true);
      }
    });

    this.el.ctxRename?.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      this.worldState.setSelection([id], { primaryId: id });
      this.outliner?.startInlineRename(id);
    });

    this.el.ctxGroup?.addEventListener('click', () => {
      closeMenu();
      this.groupSelection();
    });

    this.el.ctxUngroup?.addEventListener('click', () => {
      closeMenu();
      this.ungroupSelection();
    });

    this.el.ctxSelectChildren?.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      const subtree = [id, ...this.worldState.getDescendants(id).map((d) => d.objectId)];
      this.worldState.setSelection(subtree, { primaryId: id });
    });

    this.el.ctxSelectPlan?.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      const obj = this.worldState.getObject(id);
      const planId = obj?.metadata?.generatedBy?.planId;
      if (!planId) {
        this.showToast('Object này không thuộc AI Build Plan nào.', true);
        return;
      }
      const ids = this.worldState
        .getObjects()
        .filter((o) => o.metadata?.generatedBy?.planId === planId)
        .map((o) => o.objectId);
      this.worldState.setSelection(ids, { primaryId: id });
      this.showToast(`Đã chọn ${ids.length} Object thuộc ${planId}.`);
    });

    this.el.ctxSelectAsset?.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      const obj = this.worldState.getObject(id);
      if (!obj?.assetId) {
        this.showToast('Object này không gắn Asset cụ thể.', true);
        return;
      }
      const ids = this.worldState
        .getObjects()
        .filter((o) => o.assetId === obj.assetId)
        .map((o) => o.objectId);
      this.worldState.setSelection(ids, { primaryId: id });
      this.showToast(`Đã chọn ${ids.length} Object cùng Asset.`);
    });

    this.el.ctxDelete?.addEventListener('click', () => {
      const id = this._ctxTargetObjectId;
      closeMenu();
      if (!id) return;
      const sel = this.worldState.getSelection();
      if (sel.length > 1 && sel.includes(id)) {
        this.requestDeleteMultiple(sel);
      } else {
        this.requestDeleteObject(id);
      }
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

  _runAutoSmartAssignRulesOnly(assetIds) {
    if (!loadAutoSmartAssignOnImport() || !Array.isArray(assetIds) || assetIds.length === 0) {
      return 0;
    }
    const plan = computeSmartAssignPlan(this.worldState, { assetIds });
    const autoList = plan.autoItems.filter((item) => !item.hasExisting);
    if (autoList.length === 0) return 0;
    try {
      this.commandManager.execute(new SmartAssignAssetsCommand({ assignments: autoList, overwrite: false }));
      this.showToast(`Auto Smart Assign (Rules): đã gán ${autoList.length} mục.`);
      return autoList.length;
    } catch (err) {
      this.logConsole('warning', `Auto Smart Assign skipped: ${err.message}`);
      return 0;
    }
  }

  openSmartAssignPreview({ scanAll = false, planOverride = null, llmStatusText = '' } = {}) {
    const asset = !scanAll && this.selectedAssetId ? this.worldState.getAsset(this.selectedAssetId) : null;
    const targetAssetIds = asset ? [asset.assetId] : null;
    const plan = planOverride || computeSmartAssignPlan(this.worldState, { assetIds: targetAssetIds });
    const llmDisabled = loadSmartAssignLlmDisabled();
    const ctxPreview = buildSmartAssignLlmContextPreview({ plan, worldState: this.worldState });
    const unresolvedCount = ctxPreview.stats.ambiguousCount;
    const llmCount = plan.items.filter((i) => i.source === 'LLM').length;

    const rowsHtml = plan.items.length > 0
      ? plan.items.map((item, index) => {
          const isLlm = item.source === 'LLM';
          const badgeBg = item.tier === 'auto'
            ? 'rgba(60,180,100,0.2)'
            : isLlm
              ? 'rgba(90,155,245,0.22)'
              : 'rgba(235,170,50,0.22)';
          const tierLabel = item.tier === 'auto' ? 'Tự gán' : isLlm ? 'AI Đề xuất' : 'Cần chọn';
          const srcBg = isLlm ? 'rgba(90,155,245,0.26)' : 'rgba(140,150,165,0.22)';
          const altSelect = item.alternatives?.length > 1
            ? `<div style="margin-top:4px;">
                 <select class="smart-assign-alt-sel" data-row-idx="${index}" style="width:100%;font-size:11px;">
                   ${item.alternatives.map((alt, ai) => `<option value="${ai}">${this._escape(alt.label)} (${alt.score.toFixed(2)})</option>`).join('')}
                 </select>
               </div>`
            : '';
          return `
            <label class="field-row" data-smart-row-source="${this._escape(item.source || 'rule')}" style="display:flex;gap:8px;align-items:flex-start;padding:6px;border:1px solid var(--border-subtle);border-radius:4px;margin-bottom:6px;">
              <input type="checkbox" data-smart-assign-row="${index}" ${item.checked ? 'checked' : ''} />
              <div style="flex:1;min-width:0;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong>${this._escape(item.title)}</strong>
                  <span class="badge" style="font-size:10px;background:${badgeBg};">${this._escape(tierLabel)} (${Number(item.score || 0).toFixed(2)})</span>
                  <span class="badge smart-assign-src-badge" data-source="${this._escape(item.source || 'rule')}" style="font-size:10px;background:${srcBg};">${this._escape(item.source || 'rule')}</span>
                  ${item.hasExisting ? '<span class="badge" style="font-size:10px;background:rgba(220,90,90,0.22);">Manual exists</span>' : ''}
                </div>
                <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">
                  Before: <code>${this._escape(item.beforeLabel || '∅')}</code> → After: <code>${this._escape(item.afterLabel || '')}</code>
                </div>
                <small style="color:var(--text-muted);">${this._escape(item.reason)}</small>
                ${altSelect}
              </div>
            </label>`;
        }).join('')
      : `<p style="font-size:12px;color:var(--text-muted);margin:6px 0;">${this._escape(
          asset
            ? `Rule chưa tìm thấy mục tiêu rõ ràng cho "${asset.name}". Bạn có thể sửa từ điển hoặc bấm "Hỏi AI các mục mơ hồ".`
            : 'Rule chưa tìm thấy gợi ý khớp ngưỡng (≥ 0.5). Bạn có thể hỏi AI cho các mục chưa khớp hoặc mở rộng từ điển.'
        )}</p>`;

    const actions = plan.items.length > 0
      ? [
          {
            label: 'Apply',
            className: 'primary',
            onClick: () => {
              const overwrite = Boolean(document.getElementById('smart-assign-overwrite')?.checked);
              const selected = [];
              plan.items.forEach((item, index) => {
                const checked = document.querySelector(`[data-smart-assign-row="${index}"]`)?.checked;
                if (!checked) return;
                const altSel = document.querySelector(`.smart-assign-alt-sel[data-row-idx="${index}"]`);
                let resolved = item;
                if (item.source !== 'LLM' && altSel && item.alternatives?.[Number(altSel.value)]) {
                  const chosenAlt = item.alternatives[Number(altSel.value)];
                  resolved = { ...item, ...chosenAlt, score: chosenAlt.score };
                }
                if (overwrite || !resolved.hasExisting) {
                  selected.push(resolved);
                }
              });
              if (!selected.length) {
                this.showToast('Chọn ít nhất một dòng hợp lệ (hoặc bật Overwrite).', true);
                return;
              }
              try {
                this.commandManager.execute(new SmartAssignAssetsCommand({ assignments: selected, overwrite }));
                this.closeModal();
                this.renderAssets();
                this.renderInspector();
                this.showToast(`Smart Assign đã áp dụng ${selected.length} mục.`);
              } catch (error) {
                this.showToast(error.message, true);
              }
            },
          },
          { label: 'Cancel', onClick: () => this.closeModal() },
        ]
      : [{ label: 'Đóng', onClick: () => this.closeModal() }];

    this.openModal({
      title: asset ? `Smart Assign Preview · ${asset.name}` : 'Smart Assign Preview (Toàn bộ Project)',
      bodyHtml: `
        <p style="font-size:12px;margin-bottom:6px;">
          Rule: <strong>${plan.stats.autoCount}</strong> tự gán (≥0.8),
          <strong>${plan.stats.ambiguousCount}</strong> cần chọn (0.5–0.8 / hòa),
          <strong>${plan.unmatchedAssets?.length || 0}</strong> chưa khớp${llmCount ? `, <strong>${llmCount}</strong> <span class="badge" style="font-size:10px;background:rgba(90,155,245,0.26);">LLM</span>` : ''}.
        </p>
        ${llmStatusText ? `<div id="smart-assign-llm-status" style="font-size:11px;padding:6px 8px;margin-bottom:8px;border:1px solid var(--border-subtle);border-radius:4px;background:rgba(90,155,245,0.1);">${this._escape(llmStatusText)}</div>` : ''}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
          ${asset ? '<button id="smart-assign-scan-all" type="button">Quét toàn bộ Project</button>' : ''}
          <button id="smart-assign-toggle-syn" type="button">Từ điển đồng nghĩa (EN/VI)</button>
          <button id="smart-assign-toggle-llm-ctx" type="button">Xem ngữ cảnh gửi AI</button>
          <button id="smart-assign-ask-llm" type="button" class="primary" ${llmDisabled || unresolvedCount === 0 ? 'disabled' : ''}>Hỏi AI các mục mơ hồ (${unresolvedCount})</button>
        </div>
        <div id="smart-assign-syn-wrap" style="display:none;margin-bottom:8px;padding:6px;border:1px solid var(--border-subtle);border-radius:4px;">
          <div style="font-size:11px;margin-bottom:4px;">Định dạng: <code>group: word1, word2, ...</code></div>
          <textarea id="smart-assign-syn-text" rows="5" style="width:100%;font-family:monospace;font-size:11px;">${this._escape(serializeSynonymsToText(loadSmartAssignSynonyms()))}</textarea>
          <div style="display:flex;gap:6px;margin-top:4px;">
            <button id="smart-assign-syn-save" type="button" class="primary">Lưu &amp; Quét lại</button>
            <button id="smart-assign-syn-reset" type="button">Khôi phục mặc định</button>
          </div>
        </div>
        <div id="smart-assign-llm-ctx-wrap" style="display:none;margin-bottom:8px;padding:6px;border:1px solid var(--border-subtle);border-radius:4px;">
          <div style="font-size:11px;margin-bottom:4px;">
            Chỉ gửi metadata gọn (<strong>${ctxPreview.stats.ambiguousCount}</strong> mục mơ hồ/chưa khớp · <strong>${ctxPreview.stats.candidateCount}</strong> target; bỏ qua <strong>${ctxPreview.stats.lockedAutoCount}</strong> mục Rule ≥ 0.8; không nhị phân/path).
          </div>
          <textarea id="smart-assign-llm-ctx-text" rows="7" readonly style="width:100%;font-family:monospace;font-size:11px;">${this._escape(ctxPreview.sanitizedJson)}</textarea>
        </div>
        <div id="smart-assign-rows" style="max-height:280px;overflow-y:auto;">${rowsHtml}</div>
        ${plan.items.length > 0 ? '<label class="checkbox-field" style="margin-top:6px;"><input id="smart-assign-overwrite" type="checkbox" /> Overwrite existing assignments</label>' : ''}
        <label class="checkbox-field" style="margin-top:4px;"><input id="smart-assign-auto-import" type="checkbox" ${loadAutoSmartAssignOnImport() ? 'checked' : ''} /> Tự gán khi Import (chỉ dùng Rule, không gọi AI)</label>
        <label class="checkbox-field" style="margin-top:4px;"><input id="smart-assign-disable-llm" type="checkbox" ${llmDisabled ? 'checked' : ''} /> Không dùng LLM (chỉ Rule)</label>
      `,
      actions,
    });
    this._bindSmartAssignToolbarEvents({ scanAll, plan, unresolvedCount });
  }

  _bindSmartAssignToolbarEvents({ scanAll, plan, unresolvedCount }) {
    document.getElementById('smart-assign-scan-all')?.addEventListener('click', () => {
      this.closeModal();
      this.openSmartAssignPreview({ scanAll: true });
    });
    document.getElementById('smart-assign-toggle-syn')?.addEventListener('click', () => {
      const wrap = document.getElementById('smart-assign-syn-wrap');
      if (wrap) wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
    });
    document.getElementById('smart-assign-toggle-llm-ctx')?.addEventListener('click', () => {
      const wrap = document.getElementById('smart-assign-llm-ctx-wrap');
      if (wrap) wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
    });
    document.getElementById('smart-assign-auto-import')?.addEventListener('change', (e) => {
      saveAutoSmartAssignOnImport(Boolean(e.target.checked));
    });
    document.getElementById('smart-assign-disable-llm')?.addEventListener('change', (e) => {
      const disabled = saveSmartAssignLlmDisabled(Boolean(e.target.checked));
      const askBtn = document.getElementById('smart-assign-ask-llm');
      if (askBtn) askBtn.disabled = disabled || unresolvedCount === 0;
    });
    document.getElementById('smart-assign-ask-llm')?.addEventListener('click', async () => {
      if (loadSmartAssignLlmDisabled()) {
        this.showToast('Đã bật "Không dùng LLM (chỉ Rule)".', true);
        return;
      }
      const askBtn = document.getElementById('smart-assign-ask-llm');
      if (askBtn) {
        askBtn.disabled = true;
        askBtn.textContent = 'Đang hỏi AI...';
      }
      try {
        const res = await requestSmartAssignLlmPlan({
          plan,
          worldState: this.worldState,
          aiClient: this.aiClient,
        });
        const statusMsg = res.ok
          ? `AI (${res.model}) đã xử lý ${res.decisions.length} mục mơ hồ${res.repairs ? ` (tự sửa JSON ${res.repairs} lần)` : ''}.`
          : (res.error || 'AI không khả dụng — giữ nguyên gợi ý Rule.');
        if (!res.ok) this.showToast(statusMsg, true);
        this.openSmartAssignPreview({
          scanAll,
          planOverride: res.mergedPlan,
          llmStatusText: statusMsg,
        });
      } catch (err) {
        this.showToast(sanitizeSecretText(err?.message || 'Lỗi khi hỏi AI.', this.aiClient?.getApiKey?.()), true);
        if (askBtn) {
          askBtn.disabled = loadSmartAssignLlmDisabled() || unresolvedCount === 0;
          askBtn.textContent = `Hỏi AI các mục mơ hồ (${unresolvedCount})`;
        }
      }
    });
    document.getElementById('smart-assign-syn-save')?.addEventListener('click', () => {
      const txt = document.getElementById('smart-assign-syn-text')?.value || '';
      const parsed = parseSynonymsFromText(txt);
      if (parsed.length === 0) {
        this.showToast('Bảng từ đồng nghĩa rỗng hoặc sai định dạng.', true);
        return;
      }
      saveSmartAssignSynonyms(parsed);
      this.closeModal();
      this.openSmartAssignPreview({ scanAll });
      this.showToast('Đã lưu bảng từ đồng nghĩa EN/VI.');
    });
    document.getElementById('smart-assign-syn-reset')?.addEventListener('click', () => {
      resetSmartAssignSynonyms();
      this.closeModal();
      this.openSmartAssignPreview({ scanAll });
      this.showToast('Đã khôi phục từ điển mặc định.');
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
          this._runAutoSmartAssignRulesOnly(report.imported.map((a) => a.assetId));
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
        let extractedBundle = null;
        if (mainFile && /\.glb$/i.test(mainFile.name)) {
          try {
            const mainBuf = await mainFile.arrayBuffer();
            const extracted = await extractGlbResourcesForModel({
              assetId,
              modelName: uniqueName,
              glbBuffer: mainBuf,
              worldState: this.worldState,
            });
            for (const warn of extracted.warnings || []) {
              this.logConsole('warning', `GLB Extract (${uniqueName}): ${warn}`);
            }
            if (extracted.textureAssets.length > 0 || extracted.materialAssets.length > 0) {
              extractedBundle = {
                textureAssets: extracted.textureAssets,
                materialAssets: extracted.materialAssets,
                materialRecords: extracted.materialRecords,
                materialSlots: extracted.materialSlots,
              };
            }
          } catch (extractErr) {
            this.logConsole('warning', `Không tách được embedded GLB resources (${uniqueName}): ${extractErr.message}`);
          }
        }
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
            materials: extractedBundle ? extractedBundle.materialSlots.map((s) => ({ name: s.name })) : analyzed.materials,
            analysis: analyzed.analysis,
            extractedBundle,
          })
        );
        this.selectedAssetId = assetId;
        this.renderAssets();
        const extraNote = extractedBundle
          ? `, tách ${extractedBundle.textureAssets.length} texture, ${extractedBundle.materialAssets.length} material`
          : '';
        this.showToast(
          `Đã import "${uniqueName}" (${loadedInfo.meshCount} mesh, ${loadedInfo.vertexCount} vertices${extraNote}).`
        );
        const importedIds = [
          assetId,
          ...(extractedBundle?.textureAssets || []).map((a) => a.assetId),
          ...(extractedBundle?.materialAssets || []).map((a) => a.assetId),
        ];
        this._runAutoSmartAssignRulesOnly(importedIds);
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

  async extractMaterialsFromModelAsset(assetId) {
    try {
      const prepared = await extractResourcesFromExistingModelAsset({
        assetId,
        worldState: this.worldState,
      });
      for (const warn of prepared.warnings || []) {
        this.logConsole('warning', `GLB Extract: ${warn}`);
      }
      if (
        prepared.textureAssets.length === 0 &&
        prepared.materialAssets.length === 0 &&
        prepared.materialSlots.length === 0
      ) {
        this.showToast('Model không có texture/material nhúng nào để tách.');
        return { ok: true, empty: true, ...prepared };
      }
      this.commandManager.execute(
        new ExtractGlbMaterialsCommand({
          modelAssetId: assetId,
          textureAssets: prepared.textureAssets,
          materialAssets: prepared.materialAssets,
          materialRecords: prepared.materialRecords,
          materialSlots: prepared.materialSlots,
          legacyMaterialSummaries: prepared.legacyMaterialSummaries,
        })
      );
      this.renderAssets();
      this.renderInspector();
      this.showToast(
        `Đã tách ${prepared.textureAssets.length} texture (+${prepared.reusedTextures.length} trùng SHA-256) và ${prepared.materialAssets.length} material.`
      );
      return { ok: true, ...prepared };
    } catch (err) {
      this.showToast(err.message || 'Lỗi tách material/texture từ model.', true);
      return { ok: false, error: err.message };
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
    const selSet = new Set(objectIds);
    const externalChildrenCount = objectIds.reduce((acc, id) => {
      const kids = this.worldState.getChildren(id).filter((c) => !selSet.has(c.objectId));
      return acc + kids.length;
    }, 0);

    const actions = [
      {
        label: externalChildrenCount > 0 ? 'Xóa tất cả (kèm Children)' : 'Xóa tất cả',
        className: 'danger',
        onClick: () => {
          this.closeModal();
          try {
            this.commandManager.execute(
              new DeleteObjectsCommand({ objectIds, mode: 'delete-subtree' })
            );
          } catch (err) {
            this.showToast(err.message, true);
          }
        },
      },
    ];
    if (externalChildrenCount > 0) {
      actions.push({
        label: 'Giữ Children (chuyển Root)',
        className: 'primary',
        onClick: () => {
          this.closeModal();
          try {
            this.commandManager.execute(
              new DeleteObjectsCommand({ objectIds, mode: 'keep-children' })
            );
          } catch (err) {
            this.showToast(err.message, true);
          }
        },
      });
    }
    actions.push({
      label: 'Hủy',
      onClick: () => this.closeModal(),
    });

    this.openModal({
      title: `Xóa ${objectIds.length} Object đang chọn`,
      bodyHtml: externalChildrenCount > 0
        ? `Bạn có chắc muốn xóa <strong>${objectIds.length}</strong> Object/Group đang chọn (có <strong>${externalChildrenCount}</strong> Children bên ngoài vùng chọn)?`
        : `Bạn có chắc muốn xóa <strong>${objectIds.length}</strong> Object/Group đã chọn?`,
      actions,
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
    if (asset.type === 'material') {
      this.requestDeleteMaterial(asset.materialId || asset.assetId);
      return;
    }
    const instances = this.worldState.getInstancesByAsset(assetId);
    const audioRefs = this.worldState.getObjects().filter((object) => object.audio?.assetId === assetId);
    const environment = this.worldState.getEnvironment();
    const skyRef = environment?.sky?.textureAssetId === assetId || environment?.sky?.hdriAssetId === assetId;
    const moonRef = environment?.celestial?.moon?.textureAssetId === assetId;
    const milkyRef = environment?.celestial?.stars?.milkyWayAssetId === assetId;
    const usageCount = instances.length + audioRefs.length + Number(skyRef) + Number(moonRef) + Number(milkyRef);
    const supportsPhysical = isPhysicalDeleteSupported();

    const refListHtml =
      usageCount === 0
        ? '<div style="color:var(--success);font-size:12px;">Hiện không có Instance nào đang sử dụng Asset này.</div>'
        : `<div class="scan-list">${instances
            .map(
              (o) =>
                `<div class="scan-item"><span>${this._escape(o.name)}</span> <span class="tree-meta">(${this._escape(o.objectId)})</span></div>`
            )
            .join('')}${audioRefs.map((object) => `<div class="scan-item"><span>${this._escape(object.name)} · Audio</span> <span class="tree-meta">(${this._escape(object.objectId)})</span></div>`).join('')}${skyRef ? '<div class="scan-item"><span>Environment · Sky</span></div>' : ''}${moonRef ? '<div class="scan-item"><span>Environment · Moon Texture</span></div>' : ''}${milkyRef ? '<div class="scan-item"><span>Environment · Milky Way</span></div>' : ''}</div>`;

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
    this.renderBookmarkSelector();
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

  renderBookmarkSelector() {
    const sel = this.el.bookmarkSelect;
    if (!sel) return;
    const bookmarks = this.worldState.getCameraBookmarks?.() || [];
    if (bookmarks.length === 0) {
      sel.hidden = true;
      sel.innerHTML = '';
      return;
    }
    const prev = sel.value;
    sel.hidden = false;
    sel.innerHTML = [
      '<option value="">POI Views…</option>',
      ...bookmarks.map(
        (bm) => `<option value="${this._escape(bm.bookmarkId)}">${this._escape(bm.name)}</option>`
      ),
    ].join('');
    if (bookmarks.some((bm) => bm.bookmarkId === prev)) {
      sel.value = prev;
    }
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
    const env = this.worldState.getEnvironment();
    const bindings = Array.isArray(env?.bindings) ? env.bindings : [];

    const filteredLights = [];
    for (const l of lights) {
      if (this.worldState.isOpenWorld || filterZone === 'all' || l.zoneId === filterZone) {
        filteredLights.push(l);
      }
    }

    const otherItems = [];
    for (const s of spawns) {
      if (this.worldState.isOpenWorld || filterZone === 'all' || s.zoneId === filterZone) {
        otherItems.push({ kind: 'spawn', id: s.spawnId, name: s.name, badge: 'SPAWN', zoneId: s.zoneId });
      }
    }
    for (const t of triggers) {
      if (this.worldState.isOpenWorld || filterZone === 'all' || t.zoneId === filterZone) {
        otherItems.push({ kind: 'trigger', id: t.triggerId, name: t.name, badge: 'TRIGGER', zoneId: t.zoneId });
      }
    }
    for (const tr of terrains) {
      if (this.worldState.isOpenWorld || filterZone === 'all' || tr.zoneId === filterZone) {
        otherItems.push({ kind: 'terrain', id: tr.terrainId, name: tr.name, badge: 'TERRAIN', zoneId: tr.zoneId });
      }
    }
    const tileSets = this.worldState.getTerrainTileSets?.() || [];
    for (const ts of tileSets) {
      otherItems.push({ kind: 'terrainSet', id: ts.terrainSetId, name: ts.name || ts.terrainSetId, badge: 'TILESET', zoneId: null });
    }

    if (filteredLights.length > 0) {
      const shadowCount = filteredLights.filter((l) => Boolean(l.castShadow)).length;
      const lightsHdr = document.createElement('div');
      lightsHdr.id = 'entity-lights-header';
      lightsHdr.className = 'entity-section-header entity-lights-header';
      lightsHdr.innerHTML = `
        <span>Scene &amp; Night Lights (${filteredLights.length})</span>
        <span class="entity-lights-meta">
          <span class="entity-shadow-counter${shadowCount > 2 ? ' lt-shadow-warn' : ''}" title="${shadowCount > 2 ? 'More than 2 shadow-casting manual lights may reduce GPU frame rate' : 'Shadow-casting manual lights'}">Shadows ${shadowCount}/2</span>
          <button type="button" id="btn-outliner-add-light" class="entity-mini-add" title="Add Point Light">+</button>
        </span>
      `;
      lightsHdr.querySelector('#btn-outliner-add-light')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.createPhase4Entity('light-point');
      });
      listEl.appendChild(lightsHdr);

      for (const l of filteredLights) {
        const isNightBound = bindings.some(
          (b) => b && b.enabled !== false && b.targetType === 'light' && b.targetId === l.lightId && (b.source === 'night' || b.source === 'twilight')
        );
        const row = document.createElement('div');
        row.className = 'world-entity-row';
        if (
          this.selectedWorldEntity &&
          this.selectedWorldEntity.kind === 'light' &&
          this.selectedWorldEntity.id === l.lightId
        ) {
          row.classList.add('selected');
        }
        row.dataset.entityKind = 'light';
        row.dataset.entityId = l.lightId;
        const swatchColor = /^#[0-9a-fA-F]{6}$/.test(String(l.color || ''))
          ? l.color
          : resolveCssVarHex('--warning');
        row.innerHTML = `<span class="entity-color-dot" style="background:${this._escape(swatchColor)};"></span><span class="entity-kind-pill">LIGHT:${this._escape(l.kind)}</span><span class="tree-name">${this._escape(l.name)}</span>${isNightBound ? '<span class="entity-night-badge" title="Auto Night Binding">Night</span>' : ''}${l.castShadow ? '<span class="entity-shadow-badge" title="Casts Shadow">S</span>' : ''}<span class="tree-meta">${this._escape(l.lightId)}</span>`;
        row.addEventListener('click', () => {
          this.selectedWorldEntity = { kind: 'light', id: l.lightId };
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

    if (otherItems.length === 0) return;

    const hdr = document.createElement('div');
    hdr.className = 'entity-section-header';
    hdr.textContent = `World Entities (${otherItems.length})`;
    listEl.appendChild(hdr);

    for (const item of otherItems) {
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
    const skippedCount = report.skipped ?? report.results.filter((r) => r.skipped).length;
    const failedCount = report.failed ?? report.results.filter((r) => !r.pass && !r.skipped).length;
    this.el.selfTestSummary.textContent = skippedCount > 0
      ? `SELF-TEST: ${report.passed}/${report.total} PASS · ${skippedCount} SKIPPED · ${failedCount} FAIL`
      : `SELF-TEST: ${report.passed}/${report.total} PASS`;
    this.el.selfTestSummary.style.color =
      failedCount === 0 ? 'var(--success)' : 'var(--danger)';

    this.el.selfTestResults.innerHTML = '';
    for (const item of report.results) {
      const row = document.createElement('div');
      row.className = 'test-row';

      const badge = document.createElement('span');
      badge.className = `test-status ${item.skipped ? 'warning' : item.pass ? 'pass' : 'fail'}`;
      badge.textContent = item.skipped ? 'SKIPPED' : item.pass ? 'PASS' : 'FAIL';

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
    if (ref.kind === 'asset') {
      const asset = this.worldState.getAsset(ref.id);
      if (!asset) {
        this.selectedWorldEntity = null;
        return false;
      }
      if (this.el.inspectorHeaderEdit) this.el.inspectorHeaderEdit.style.display = 'none';
      if (this.el.btnInspectorLock) this.el.btnInspectorLock.style.display = 'none';
      if (this.el.inspectorTabs) this.el.inspectorTabs.style.display = 'none';
      if (asset.type === 'texture') {
        const thumbSrc = this.thumbnailManager?.getMemoryCached?.(asset);
        const groundObj = this._findDefaultGroundObject();
        body.innerHTML = `
          <div class="accordion-group">
            <div class="accordion-header"><span>TEXTURE ASSET · ${this._escape(asset.name)}</span></div>
            <div class="accordion-body">
              ${thumbSrc ? `<div class="field-row" style="text-align:center;"><img src="${this._escape(thumbSrc)}" alt="${this._escape(asset.name)}" style="max-width:140px;max-height:96px;border-radius:4px;border:1px solid var(--border-subtle);" /></div>` : ''}
              ${this._buildTextureSettingsFormHtml(asset, 'insp')}
              <div style="display:flex;gap:4px;margin-top:8px;">
                <button id="insp-tex-apply" class="primary" type="button" style="flex:1;">Apply Texture Settings</button>
              </div>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:8px;padding-top:8px;border-top:1px solid var(--border-subtle);">
                <button id="insp-tex-create-mat" type="button">Tạo Material PBR từ Texture</button>
                <button id="insp-tex-apply-ground" type="button" ${groundObj ? '' : 'disabled'}>${groundObj ? `Áp Texture vào ${this._escape(groundObj.name)}` : 'Chưa có Ground trong Scene'}</button>
              </div>
            </div>
          </div>
        `;
        const readSettings = this._bindTextureSettingsFormEvents(body, asset, 'insp');
        body.querySelector('#insp-tex-apply')?.addEventListener('click', () => {
          try {
            const nextSettings = readSettings();
            this.commandManager.execute(new UpdateAssetImportSettingsCommand({
              assetId: asset.assetId,
              usage: nextSettings.usage,
              settings: nextSettings,
            }));
            this.showToast(`Đã cập nhật GPU settings cho "${asset.name}".`);
            this.renderInspector();
            this.renderAssets();
          } catch (err) {
            this.showToast(err.message, true);
          }
        });
        body.querySelector('#insp-tex-create-mat')?.addEventListener('click', () => {
          try {
            const created = this.commandManager.execute(new CreateMaterialFromTextureCommand({
              textureAssetId: asset.assetId,
            }));
            this.showToast(`Đã tạo Material "${created.name}".`);
            if (created.assetId) {
              this.selectedAssetId = created.assetId;
              this.selectedWorldEntity = { kind: 'asset', id: created.assetId };
            }
            this.renderAssets();
            this.renderInspector();
          } catch (err) {
            this.showToast(err.message, true);
          }
        });
        body.querySelector('#insp-tex-apply-ground')?.addEventListener('click', () => {
          const targetGround = this._findDefaultGroundObject();
          if (!targetGround) {
            this.showToast('Không tìm thấy Ground nào trong Scene.', true);
            return;
          }
          try {
            const created = this.commandManager.execute(new CreateMaterialFromTextureCommand({
              textureAssetId: asset.assetId,
              groundObjectId: targetGround.objectId,
            }));
            this.showToast(`Đã tạo Material "${created.name}" và áp lên ${targetGround.name}.`);
            this.renderAssets();
            this.renderInspector();
          } catch (err) {
            this.showToast(err.message, true);
          }
        });
        return true;
      }
      if (asset.type === 'material') {
        const mat = this.worldState.getMaterial(asset.materialId || asset.assetId);
        if (!mat) {
          body.innerHTML = `<div class="inspector-empty">Material record không tồn tại.</div>`;
          return true;
        }
        const usedCount = this.worldState.getMaterialUsageCount(mat.materialId);
        const groundObj = this._findDefaultGroundObject();
        body.innerHTML = `
          <div class="accordion-group">
            <div class="accordion-header"><span>MATERIAL ASSET · ${this._escape(mat.name)} (${usedCount} uses)</span></div>
            <div class="accordion-body">
              ${this._buildPbrEditorHtml(mat, 'insp-mat')}
              <div style="display:flex;gap:4px;margin-top:8px;">
                <button id="insp-mat-save-btn" class="primary" type="button" style="flex:1;">Lưu Material</button>
                <button id="insp-mat-del-btn" class="danger" type="button">Xóa</button>
              </div>
              <div style="display:flex;gap:4px;margin-top:4px;">
                <button id="insp-mat-ground-btn" type="button" style="flex:1;" ${groundObj ? '' : 'disabled'}>${groundObj ? `Áp lên ${this._escape(groundObj.name)}` : 'No Ground'}</button>
              </div>
            </div>
          </div>
        `;
        const readPbrPatch = this._bindPbrEditorEvents(body, mat, 'insp-mat');
        body.querySelector('#insp-mat-save-btn')?.addEventListener('click', () => {
          try {
            const patch = readPbrPatch();
            this.commandManager.execute(new UpdateMaterialCommand({ materialId: mat.materialId, patch }));
            this.showToast(`Đã cập nhật Material "${patch.name}".`);
            this.renderAssets();
            this.renderInspector();
          } catch (err) {
            this.showToast(err.message, true);
          }
        });
        body.querySelector('#insp-mat-ground-btn')?.addEventListener('click', () => {
          const g = this._findDefaultGroundObject();
          if (!g) return;
          try {
            this.commandManager.execute(new UpdateProceduralParamsCommand({
              objectId: g.objectId,
              paramsPatch: { materialId: mat.materialId },
            }));
            this.showToast(`Đã gán "${mat.name}" lên ${g.name}.`);
            this.renderInspector();
          } catch (err) {
            this.showToast(err.message, true);
          }
        });
        body.querySelector('#insp-mat-del-btn')?.addEventListener('click', () => {
          this.requestDeleteMaterial(mat.materialId);
        });
        return true;
      }
      if (!asset.type || asset.type === 'model') {
        const discoveredSlots = this.viewport?.getModelMaterialSlotDescriptors?.(asset.assetId) || [];
        const storedSlots = Array.isArray(asset.materialSlots) ? asset.materialSlots : [];
        const slots = storedSlots.length > 0 ? storedSlots : discoveredSlots;
        const mats = this.worldState.getMaterials();
        const slotsHtml = slots.length === 0
          ? '<div style="font-size:11px;color:var(--text-muted);">Chưa tách Material Slots riêng (bấm Extract hoặc đặt ra Scene để quét slot).</div>'
          : slots.map((slot, idx) => {
              const slotIdx = Number.isInteger(slot.slotIndex) ? slot.slotIndex : idx;
              const currentId = slot.materialId || slot.materialAssetId || '';
              return `
                <div class="field-row">
                  <div class="input-prefix-wrap">
                    <span class="input-prefix">[${slotIdx}]</span>
                    <select class="insp-asset-slot-sel" data-slot-index="${slotIdx}" aria-label="Asset Slot ${slotIdx} ${this._escape(slot.name || `Slot_${slotIdx}`)}">
                      <option value="">${this._escape(slot.name || `Slot_${slotIdx}`)} (Default)</option>
                      ${mats.map((m) => `<option value="${this._escape(m.materialId)}"${currentId === m.materialId ? ' selected' : ''}>${this._escape(m.name)}</option>`).join('')}
                    </select>
                  </div>
                </div>`;
            }).join('');
        body.innerHTML = `
          <div class="accordion-group">
            <div class="accordion-header"><span>MODEL ASSET · ${this._escape(asset.name)}</span></div>
            <div class="accordion-body">
              <div class="field-row"><div class="readonly-value">${this._escape(asset.name)} (${this._escape(asset.assetId)})</div></div>
              <div class="field-row"><div class="readonly-value">${this._escape(asset.path || '')}</div></div>
              ${slotsHtml}
              <div style="display:flex;gap:4px;margin-top:8px;">
                <button id="insp-extract-glb-btn" class="primary" type="button" style="flex:1;">Extract Materials &amp; Textures</button>
              </div>
            </div>
          </div>
        `;
        body.querySelectorAll('.insp-asset-slot-sel').forEach((sel) => {
          sel.addEventListener('change', () => {
            try {
              this.commandManager.execute(new UpdateAssetMaterialSlotsCommand({
                assetId: asset.assetId,
                slotIndex: Number(sel.dataset.slotIndex),
                materialId: sel.value || null,
              }));
              this.showToast('Đã cập nhật Material Slot (Asset scope).');
            } catch (err) {
              this.showToast(err.message, true);
              this.renderInspector();
            }
          });
        });
        body.querySelector('#insp-extract-glb-btn')?.addEventListener('click', () => {
          this.extractMaterialsFromModelAsset(asset.assetId);
        });
        return true;
      }
      body.innerHTML = `
        <div class="accordion-group">
          <div class="accordion-header"><span>ASSET · ${this._escape(asset.type || 'model')}</span></div>
          <div class="accordion-body">
            <div class="field-row"><div class="readonly-value">${this._escape(asset.name)} (${this._escape(asset.assetId)})</div></div>
            <div class="field-row"><div class="readonly-value">${this._escape(asset.mimeType || asset.path || '')}</div></div>
          </div>
        </div>
      `;
      return true;
    }

    let entity = null;
    if (ref.kind === 'light') entity = this.worldState.getLight(ref.id);
    else if (ref.kind === 'spawn') entity = this.worldState.getSpawnPoint(ref.id);
    else if (ref.kind === 'trigger') entity = this.worldState.getTrigger(ref.id);
    else if (ref.kind === 'terrain') entity = this.worldState.getTerrain(ref.id);
    else if (ref.kind === 'terrainSet') entity = this.worldState.getTerrainTileSet?.(ref.id);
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
      const kelvinVal = Number(entity.metadata?.kelvin ?? 3200);
      const flickerVal = Number(entity.metadata?.flicker ?? 0);
      const totalShadowLights = this.worldState.getLights().filter((l) => Boolean(l.castShadow)).length;
      const env = this.worldState.getEnvironment();
      const nightBinding = Array.isArray(env?.bindings)
        ? env.bindings.find(
            (b) => b && b.targetType === 'light' && b.targetId === entity.lightId && (b.source === 'night' || b.source === 'twilight')
          )
        : null;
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
          <div class="input-prefix-wrap">
            <span class="input-prefix">Kelvin</span>
            <input id="we-light-kelvin" type="number" min="1500" max="12000" step="100" value="${kelvinVal}" />
          </div>
          <div class="lt-kelvin-presets">
            <button type="button" class="lt-kelvin-btn" data-kelvin="2200">2200K</button>
            <button type="button" class="lt-kelvin-btn" data-kelvin="3000">3000K</button>
            <button type="button" class="lt-kelvin-btn" data-kelvin="4500">4500K</button>
            <button type="button" class="lt-kelvin-btn" data-kelvin="6500">6500K</button>
          </div>
        </div>
        <div class="form-grid-2 field-row">
          <label class="checkbox-field"><input id="we-light-shadow" type="checkbox"${entity.castShadow ? ' checked' : ''} /> Cast Shadow</label>
          <div class="input-prefix-wrap">
            <span class="input-prefix">Flicker</span>
            <input id="we-light-flicker" type="number" min="0" max="1" step="0.05" value="${flickerVal}" />
          </div>
        </div>
        ${totalShadowLights > 2 ? `<div class="lt-shadow-warning" id="we-light-shadow-warn">Warning: ${totalShadowLights} shadow-casting lights active (recommended max 2).</div>` : ''}
        <div class="field-row">
          <button id="we-light-night-bind" type="button" class="${nightBinding ? 'primary' : ''}" style="width:100%;">${nightBinding ? 'Remove Night Binding' : 'Night Light (Auto Sunset→Dawn)'}</button>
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
    } else if (ref.kind === 'terrain' || ref.kind === 'terrainSet') {
      const layers = normalizeTerrainBlendLayers(entity.layers || []);
      const mats = this.worldState.getMaterials();
      const maxTex = this.viewport?.renderer?.capabilities?.maxTextures ?? 16;
      const metaText = ref.kind === 'terrainSet'
        ? `Tile ${entity.tileSize}m · ${entity.resolution}×${entity.resolution} · Palette: ${this._escape(entity.palette || 'meadow')}`
        : `${entity.width} × ${entity.depth} (${entity.resolution}×${entity.resolution}) · RLE ${Math.round((entity.heights?.length || 0) / 2)} runs`;
      const layerCards = layers.map((layer, idx) => `
        <div class="tb-layer-card" data-layer-idx="${idx}" style="border:1px solid var(--border-subtle);border-radius:4px;padding:6px;margin-bottom:6px;background:rgba(0,0,0,0.12);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;margin-bottom:4px;">
            <strong style="font-size:11px;">Layer ${idx + 1}</strong>
            <button type="button" class="tb-del-layer icon-btn danger" data-layer-idx="${idx}" style="padding:2px 6px;" title="Xóa layer">×</button>
          </div>
          <div class="field-row">
            <div class="input-prefix-wrap">
              <span class="input-prefix">Mat</span>
              <select class="tb-layer-mat" data-layer-idx="${idx}" aria-label="Terrain Layer ${idx + 1} Material">
                <option value="">-- Chọn Material --</option>
                ${mats.map((m) => `<option value="${this._escape(m.materialId)}"${layer.materialId === m.materialId ? ' selected' : ''}>${this._escape(m.name)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;">
            <div class="input-prefix-wrap"><span class="input-prefix">Tile</span><input type="number" step="0.5" min="0.25" max="256" class="tb-layer-tile" value="${layer.tile}" /></div>
            <label style="display:flex;align-items:center;gap:4px;font-size:11px;padding-left:4px;"><input type="checkbox" class="tb-layer-tri" ${layer.triplanar ? 'checked' : ''} />Triplanar</label>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;">
            <div class="input-prefix-wrap"><span class="input-prefix">HMin</span><input type="number" step="1" class="tb-layer-hmin" value="${layer.heightMin}" /></div>
            <div class="input-prefix-wrap"><span class="input-prefix">HMax</span><input type="number" step="1" class="tb-layer-hmax" value="${layer.heightMax}" /></div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;">
            <div class="input-prefix-wrap"><span class="input-prefix">SMin°</span><input type="number" step="1" min="0" max="90" class="tb-layer-smin" value="${layer.slopeMin}" /></div>
            <div class="input-prefix-wrap"><span class="input-prefix">SMax°</span><input type="number" step="1" min="0" max="90" class="tb-layer-smax" value="${layer.slopeMax}" /></div>
          </div>
        </div>
      `).join('');

      fieldsHtml = `
        <div class="field-row"><div class="readonly-value">${metaText}</div></div>
        <div class="field-row"><div class="readonly-value">Blend Layers: ${layers.length}/${MAX_TERRAIN_BLEND_LAYERS} (GPU maxTextures=${maxTex})</div></div>
        <div id="tb-layers-list">${layerCards || '<div style="font-size:11px;color:var(--text-muted);margin-bottom:6px;">Chưa có Terrain Layer PBR nào (dùng màu mặc định).</div>'}</div>
        <div style="display:flex;gap:4px;margin-top:6px;">
          <button id="tb-add-layer-btn" type="button" style="flex:1;" ${layers.length >= MAX_TERRAIN_BLEND_LAYERS ? 'disabled' : ''}>+ Thêm Layer (${layers.length}/4)</button>
          <button id="tb-apply-layers-btn" class="primary" type="button" style="flex:1;">Áp dụng Layers</button>
        </div>
      `;
    }

    const hideStandardActions = ref.kind === 'terrainSet';
    body.innerHTML = `
      <div class="accordion-group">
        <div class="accordion-header"><span>${ref.kind.toUpperCase()}</span></div>
        <div class="accordion-body">
          ${hideStandardActions ? `
            <div class="field-row"><div class="readonly-value">${this._escape(entity.name || entity.terrainSetId)} (${this._escape(entity.terrainSetId)})</div></div>
          ` : `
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
          `}
          ${fieldsHtml}
          ${hideStandardActions ? '' : `
          <div style="display:flex;gap:4px;margin-top:8px;">
            <button id="we-apply-btn" class="primary" type="button" style="flex:1;">Apply</button>
            <button id="we-del-btn" class="icon-btn danger" type="button" data-tooltip="Delete" aria-label="Delete">${ICONS.trash}</button>
          </div>
          `}
        </div>
      </div>
    `;

    if (ref.kind === 'terrain' || ref.kind === 'terrainSet') {
      const terMatAcc = document.createElement('div');
      terMatAcc.className = 'accordion-group';
      terMatAcc.dataset.accKey = 'material';
      const terMatHead = document.createElement('button');
      terMatHead.type = 'button';
      terMatHead.className = 'accordion-header';
      terMatHead.innerHTML = '<span>Material</span><span>▾</span>';
      const terMatBody = document.createElement('div');
      terMatBody.className = 'accordion-body';
      terMatHead.addEventListener('click', () => {
        const collapsed = terMatAcc.classList.toggle('collapsed');
        const toggleSpan = terMatHead.lastElementChild;
        if (toggleSpan) toggleSpan.textContent = collapsed ? '▸' : '▾';
      });
      renderMaterialSectionBody({
        container: terMatBody,
        ui: this,
        ws: this.worldState,
        terrainId: ref.kind === 'terrain' ? ref.id : null,
        terrainSetId: ref.kind === 'terrainSet' ? ref.id : null,
      });
      terMatAcc.append(terMatHead, terMatBody);
      body.appendChild(terMatAcc);

      const readLayersFromDom = () => {
        const cards = [...body.querySelectorAll('.tb-layer-card')];
        return cards.map((card, i) => ({
          name: `Layer ${i + 1}`,
          materialId: card.querySelector('.tb-layer-mat')?.value || null,
          tile: Number(card.querySelector('.tb-layer-tile')?.value) || 8,
          triplanar: Boolean(card.querySelector('.tb-layer-tri')?.checked),
          heightMin: Number(card.querySelector('.tb-layer-hmin')?.value),
          heightMax: Number(card.querySelector('.tb-layer-hmax')?.value),
          slopeMin: Number(card.querySelector('.tb-layer-smin')?.value),
          slopeMax: Number(card.querySelector('.tb-layer-smax')?.value),
        }));
      };
      const commitLayers = (nextLayers, msg) => {
        try {
          this.commandManager.execute(new UpdateTerrainLayersCommand({
            terrainId: ref.kind === 'terrain' ? ref.id : null,
            terrainSetId: ref.kind === 'terrainSet' ? ref.id : null,
            layers: nextLayers,
          }));
          if (msg) this.showToast(msg);
          this.renderInspector();
        } catch (err) {
          this.showToast(err.message, true);
        }
      };
      body.querySelector('#tb-add-layer-btn')?.addEventListener('click', () => {
        const current = readLayersFromDom();
        if (current.length >= MAX_TERRAIN_BLEND_LAYERS) return;
        const firstMatId = this.worldState.getMaterials()[0]?.materialId || null;
        current.push({
          name: `Layer ${current.length + 1}`,
          materialId: firstMatId,
          tile: 8,
          triplanar: true,
          heightMin: -10000,
          heightMax: 10000,
          slopeMin: 0,
          slopeMax: 90,
        });
        commitLayers(current, 'Đã thêm Terrain Layer.');
      });
      body.querySelectorAll('.tb-del-layer').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.layerIdx);
          const next = readLayersFromDom().filter((_, i) => i !== idx);
          commitLayers(next, 'Đã xóa Terrain Layer.');
        });
      });
      body.querySelector('#tb-apply-layers-btn')?.addEventListener('click', () => {
        commitLayers(readLayersFromDom(), 'Đã áp dụng Terrain Blend Layers.');
      });
    }

    if (ref.kind === 'light') {
      const kelvinInput = body.querySelector('#we-light-kelvin');
      const colorInput = body.querySelector('#we-light-color');
      kelvinInput?.addEventListener('change', () => {
        const k = Number(kelvinInput.value);
        if (Number.isFinite(k) && colorInput) {
          colorInput.value = kelvinToHex(k);
        }
      });
      body.querySelectorAll('.lt-kelvin-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const k = Number(btn.dataset.kelvin);
          if (kelvinInput) kelvinInput.value = String(k);
          if (colorInput) colorInput.value = kelvinToHex(k);
        });
      });
      body.querySelector('#we-light-night-bind')?.addEventListener('click', () => {
        const curEnv = this.worldState.getEnvironment()
          ? structuredClone(this.worldState.getEnvironment())
          : createDefaultPhase7bEnvironment();
        if (!curEnv.time && !curEnv.tod && !curEnv.celestial) {
          const defaults = createDefaultPhase7bEnvironment();
          curEnv.time = defaults.time;
          curEnv.tod = defaults.tod;
          curEnv.celestial = defaults.celestial;
          curEnv.weather = defaults.weather;
        }
        const bindings = Array.isArray(curEnv.bindings) ? [...curEnv.bindings] : [];
        const existingIdx = bindings.findIndex(
          (b) => b && b.targetType === 'light' && b.targetId === ref.id && (b.source === 'night' || b.source === 'twilight')
        );
        if (existingIdx >= 0) {
          bindings.splice(existingIdx, 1);
          curEnv.bindings = bindings;
          this.commandManager.execute(
            new SetEnvironmentCommand({ environment: curEnv, label: 'Remove Night Light Binding' })
          );
          this.showToast(`Removed Night Light binding from ${ref.id}.`);
        } else {
          const targetInt = Math.max(0.5, Number(body.querySelector('#we-light-intensity')?.value ?? entity.intensity) || 2.0);
          bindings.push(
            normalizeBinding(
              {
                bindingId: `night_${ref.id}`,
                targetType: 'light',
                targetId: ref.id,
                property: 'intensity',
                source: 'night',
                mode: 'threshold',
                threshold: 0.35,
                hysteresis: 0.05,
                minVal: 0,
                maxVal: targetInt,
                fadeSpeed: 3.5,
              },
              bindings.length
            )
          );
          curEnv.bindings = bindings;
          this.commandManager.execute(
            new SetEnvironmentCommand({ environment: curEnv, label: 'Bind Night Light' })
          );
          this.showToast(`Bound ${ref.id} to Night cycle (Sunset→Dawn).`);
        }
        this.renderHierarchy();
        this.renderInspector();
      });
    }

    body.querySelector('#we-apply-btn')?.addEventListener('click', () => {
      try {
        const name = body.querySelector('#we-name').value.trim();
        const zoneId = body.querySelector('#we-zone').value;
        if (ref.kind === 'light') {
          const nextKelvin = Number(body.querySelector('#we-light-kelvin')?.value ?? 3200);
          const nextFlicker = Math.max(0, Math.min(1, Number(body.querySelector('#we-light-flicker')?.value ?? 0) || 0));
          const castShadow = Boolean(body.querySelector('#we-light-shadow')?.checked);
          this.commandManager.execute(
            new UpdateLightCommand({
              lightId: ref.id,
              patch: {
                name,
                zoneId,
                kind: body.querySelector('#we-light-kind').value,
                color: body.querySelector('#we-light-color').value,
                intensity: Number(body.querySelector('#we-light-intensity').value),
                castShadow,
                metadata: {
                  ...(entity.metadata || {}),
                  kelvin: Number.isFinite(nextKelvin) ? nextKelvin : 3200,
                  flicker: nextFlicker,
                },
                position: [
                  Number(body.querySelector('#we-px').value),
                  Number(body.querySelector('#we-py').value),
                  Number(body.querySelector('#we-pz').value),
                ],
              },
            })
          );
          this.renderHierarchy();
          this.renderInspector();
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
    const next = !this.viewport._brushConfig?.enabled;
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
    const next = !this.viewport._foliageBrushConfig?.enabled;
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

  _findDefaultGroundObject() {
    const activeZone = this.worldState.getActiveZoneId();
    const objs = this.worldState.getObjects();
    return objs.find((o) => o.type === 'ground' && o.zoneId === activeZone)
      || objs.find((o) => o.type === 'ground')
      || null;
  }

  _buildPbrEditorHtml(mat, prefix = 'pbr') {
    const p = normalizePbrMaterialParams(mat);
    const textures = this.worldState.getAssets().filter((a) => a.type === 'texture');
    const channelLabels = {
      albedo: 'Albedo',
      normal: 'Normal',
      roughness: 'Roughness',
      metalness: 'Metalness',
      ao: 'AO',
      emissive: 'Emissive',
      opacity: 'Opacity',
    };
    const buildMapSelect = (slot) => {
      const currentTexId = p.maps[slot]?.textureAssetId || '';
      const opts = [
        '<option value="">(None)</option>',
        ...textures.map((t) => `<option value="${this._escape(t.assetId)}"${currentTexId === t.assetId ? ' selected' : ''}>${this._escape(t.name)}</option>`),
      ].join('');
      return `
        <div class="input-prefix-wrap" style="margin-bottom:4px;">
          <span class="input-prefix" style="min-width:68px;">${channelLabels[slot]}</span>
          <select id="${prefix}-map-${slot}" aria-label="${channelLabels[slot]} Texture">${opts}</select>
        </div>`;
    };
    return `
      <div class="field-row">
        <div class="input-prefix-wrap">
          <span class="input-prefix">Name</span>
          <input id="${prefix}-name" type="text" value="${this._escape(p.name)}" aria-label="Material Name" />
        </div>
      </div>
      <div class="field-row" style="display:grid;grid-template-columns:46px 1fr 1fr;gap:4px;align-items:center;">
        <input id="${prefix}-color" type="color" value="${this._escape(p.color)}" style="width:44px;padding:2px;" aria-label="Albedo Color" />
        <div class="input-prefix-wrap"><span class="input-prefix">R</span><input id="${prefix}-rough" type="number" min="0" max="1" step="0.05" value="${p.roughness}" aria-label="Roughness" /></div>
        <div class="input-prefix-wrap"><span class="input-prefix">M</span><input id="${prefix}-metal" type="number" min="0" max="1" step="0.05" value="${p.metalness}" aria-label="Metalness" /></div>
      </div>
      <div class="field-row" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;">
        <div class="input-prefix-wrap"><span class="input-prefix">Opac</span><input id="${prefix}-opacity" type="number" min="0" max="1" step="0.05" value="${p.opacity}" aria-label="Opacity" /></div>
        <div class="input-prefix-wrap"><span class="input-prefix">Alpha</span><select id="${prefix}-alpha-mode" aria-label="Alpha Mode">${PBR_ALPHA_MODES.map((m) => `<option value="${m}"${p.alphaMode === m ? ' selected' : ''}>${m}</option>`).join('')}</select></div>
        <div class="input-prefix-wrap"><span class="input-prefix">Cut</span><input id="${prefix}-alpha-cut" type="number" min="0" max="1" step="0.05" value="${p.alphaCutoff}" aria-label="Alpha Cutoff" /></div>
      </div>
      <div class="field-row" style="display:grid;grid-template-columns:46px 1fr 1fr;gap:4px;align-items:center;">
        <input id="${prefix}-emissive-color" type="color" value="${this._escape(p.emissiveColor)}" style="width:44px;padding:2px;" aria-label="Emissive Color" />
        <div class="input-prefix-wrap"><span class="input-prefix">EmInt</span><input id="${prefix}-emissive-int" type="number" min="0" max="20" step="0.1" value="${p.emissiveIntensity}" aria-label="Emissive Intensity" /></div>
        <label class="checkbox-row"><input id="${prefix}-double-sided" type="checkbox" ${p.doubleSided ? 'checked' : ''} /><span>2-Side</span></label>
      </div>
      <div class="field-row" style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
        <div class="input-prefix-wrap"><span class="input-prefix">NrmS</span><input id="${prefix}-normal-scale" type="number" min="-5" max="5" step="0.1" value="${p.normalScale}" aria-label="Normal Scale" /></div>
        <div class="input-prefix-wrap"><span class="input-prefix">AO</span><input id="${prefix}-ao-int" type="number" min="0" max="2" step="0.05" value="${p.aoIntensity}" aria-label="AO Intensity" /></div>
      </div>
      <div class="field-row" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;">
        <div class="input-prefix-wrap"><span class="input-prefix">TileX</span><input id="${prefix}-tile-x" type="number" min="0.01" max="256" step="0.5" value="${p.uvTile[0]}" aria-label="UV Tile X" /></div>
        <div class="input-prefix-wrap"><span class="input-prefix">TileY</span><input id="${prefix}-tile-y" type="number" min="0.01" max="256" step="0.5" value="${p.uvTile[1]}" aria-label="UV Tile Y" /></div>
        <div class="input-prefix-wrap"><span class="input-prefix">Rot°</span><input id="${prefix}-uv-rot" type="number" min="-360" max="360" step="5" value="${p.uvRotation}" aria-label="UV Rotation" /></div>
      </div>
      <div class="field-row" style="margin-top:6px;">
        <div class="tf-row-head"><span class="tf-row-title">PBR Texture Channels</span></div>
        ${PBR_MAP_SLOTS.map(buildMapSelect).join('')}
      </div>
    `;
  }

  _bindPbrEditorEvents(container, mat, prefix = 'pbr') {
    const existingMaps = mat?.maps && typeof mat.maps === 'object' ? mat.maps : {};
    return () => {
      const maps = {};
      for (const slot of PBR_MAP_SLOTS) {
        const texId = container.querySelector(`#${prefix}-map-${slot}`)?.value || '';
        if (texId) {
          const prev = existingMaps[slot];
          maps[slot] = {
            ...(prev && prev.textureAssetId === texId ? prev : {}),
            textureAssetId: texId,
            texCoord: prev?.texCoord ?? 0,
          };
        } else {
          maps[slot] = null;
        }
      }
      return {
        name: container.querySelector(`#${prefix}-name`)?.value?.trim() || mat.name,
        color: container.querySelector(`#${prefix}-color`)?.value || '#ffffff',
        roughness: Number(container.querySelector(`#${prefix}-rough`)?.value ?? 0.6),
        metalness: Number(container.querySelector(`#${prefix}-metal`)?.value ?? 0.1),
        opacity: Number(container.querySelector(`#${prefix}-opacity`)?.value ?? 1),
        alphaMode: container.querySelector(`#${prefix}-alpha-mode`)?.value || 'OPAQUE',
        alphaCutoff: Number(container.querySelector(`#${prefix}-alpha-cut`)?.value ?? 0.5),
        emissiveColor: container.querySelector(`#${prefix}-emissive-color`)?.value || '#000000',
        emissiveIntensity: Number(container.querySelector(`#${prefix}-emissive-int`)?.value ?? 0),
        doubleSided: Boolean(container.querySelector(`#${prefix}-double-sided`)?.checked),
        normalScale: Number(container.querySelector(`#${prefix}-normal-scale`)?.value ?? 1),
        aoIntensity: Number(container.querySelector(`#${prefix}-ao-int`)?.value ?? 1),
        uvTile: [
          Number(container.querySelector(`#${prefix}-tile-x`)?.value ?? 1) || 1,
          Number(container.querySelector(`#${prefix}-tile-y`)?.value ?? 1) || 1,
        ],
        uvRotation: Number(container.querySelector(`#${prefix}-uv-rot`)?.value ?? 0) || 0,
        maps,
      };
    };
  }

  openMaterialManagerModal(editingMatId = null) {
    let activeEditId = editingMatId;
    const renderModal = () => {
      const mats = this.worldState.getMaterials();
      const sel = this.worldState.getSelection();
      const groundObj = this._findDefaultGroundObject();
      if (activeEditId && !mats.some((m) => m.materialId === activeEditId)) activeEditId = null;
      const editingMat = activeEditId ? this.worldState.getMaterial(activeEditId) : null;

      const listHtml = mats.length === 0
        ? '<div style="color:var(--text-faint);font-size:12px;">Chưa có Material nào.</div>'
        : mats.map((m) => {
            const count = this.worldState.getMaterialUsageCount(m.materialId);
            const activeMaps = PBR_MAP_SLOTS.filter((s) => m.maps?.[s]?.textureAssetId).join(',');
            return `
              <div class="scan-item" style="align-items:center;justify-content:space-between;gap:8px;">
                <div style="display:flex;align-items:center;gap:6px;flex:1;min-width:0;">
                  <span class="color-swatch-box" style="background:${this._escape(m.color)};"></span>
                  <strong>${this._escape(m.name)}</strong>
                  <span class="tree-meta" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">R:${m.roughness} M:${m.metalness}${activeMaps ? ` [${activeMaps}]` : ''} • Used:${count}</span>
                </div>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="mat-edit-btn" data-mat-id="${this._escape(m.materialId)}">PBR</button>
                  <button type="button" class="mat-apply-btn" data-mat-id="${this._escape(m.materialId)}">Gán</button>
                  <button type="button" class="mat-del-btn danger" data-mat-id="${this._escape(m.materialId)}">Xóa</button>
                </div>
              </div>
            `;
          }).join('');

      const editorHtml = editingMat
        ? `
          <div id="mm-pbr-editor" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border-subtle);">
            <div style="font-size:12px;font-weight:600;margin-bottom:6px;">PBR Editor · ${this._escape(editingMat.name)}</div>
            ${this._buildPbrEditorHtml(editingMat, 'mm-pbr')}
            <div style="display:flex;gap:6px;margin-top:8px;">
              <button id="mm-pbr-save-btn" class="primary" type="button" style="flex:1;">Lưu PBR</button>
              <button id="mm-pbr-ground-btn" type="button" ${groundObj ? '' : 'disabled'}>${groundObj ? `Áp lên ${this._escape(groundObj.name)}` : 'No Ground'}</button>
              <button id="mm-pbr-close-btn" type="button">Đóng Editor</button>
            </div>
          </div>
        `
        : '';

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
          ${editorHtml}
        `,
        actions: [{ label: 'Đóng', onClick: () => this.closeModal() }],
      });

      document.getElementById('mm-create-btn')?.addEventListener('click', () => {
        try {
          const created = this.commandManager.execute(
            new CreateMaterialCommand({
              name: document.getElementById('mm-name').value || null,
              color: document.getElementById('mm-color').value,
              roughness: Number(document.getElementById('mm-rough').value),
              metalness: Number(document.getElementById('mm-metal').value),
            })
          );
          activeEditId = created.materialId;
          renderModal();
        } catch (err) {
          this.showToast(err.message, true);
        }
      });

      document.querySelectorAll('.mat-edit-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeEditId = activeEditId === btn.dataset.matId ? null : btn.dataset.matId;
          renderModal();
        });
      });

      if (editingMat) {
        const editorEl = document.getElementById('mm-pbr-editor');
        const readPbr = this._bindPbrEditorEvents(editorEl, editingMat, 'mm-pbr');
        document.getElementById('mm-pbr-save-btn')?.addEventListener('click', () => {
          try {
            const patch = readPbr();
            this.commandManager.execute(new UpdateMaterialCommand({ materialId: editingMat.materialId, patch }));
            this.showToast(`Đã cập nhật PBR "${patch.name}".`);
            renderModal();
          } catch (err) {
            this.showToast(err.message, true);
          }
        });
        document.getElementById('mm-pbr-ground-btn')?.addEventListener('click', () => {
          const g = this._findDefaultGroundObject();
          if (!g) return;
          try {
            this.commandManager.execute(new UpdateProceduralParamsCommand({
              objectId: g.objectId,
              paramsPatch: { materialId: editingMat.materialId },
            }));
            this.showToast(`Đã gán "${editingMat.name}" lên ${g.name}.`);
            renderModal();
          } catch (err) {
            this.showToast(err.message, true);
          }
        });
        document.getElementById('mm-pbr-close-btn')?.addEventListener('click', () => {
          activeEditId = null;
          renderModal();
        });
      }

      document.querySelectorAll('.mat-apply-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (sel.length === 0) {
            this.showToast('Hãy chọn ít nhất 1 Object để gán Material.', true);
            return;
          }
          const nonGroundIds = sel.filter((id) => this.worldState.getObject(id)?.type !== 'ground');
          const groundIds = sel.filter((id) => this.worldState.getObject(id)?.type === 'ground');
          for (const gId of groundIds) {
            this.commandManager.execute(new UpdateProceduralParamsCommand({
              objectId: gId,
              paramsPatch: { materialId: btn.dataset.matId },
            }));
          }
          if (nonGroundIds.length > 0) {
            this.commandManager.execute(
              new AssignObjectMaterialCommand({
                objectIds: nonGroundIds,
                materialRef: btn.dataset.matId,
              })
            );
          }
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
    const totalUsage = this.worldState.getMaterialUsageCount(mat.materialId);
    if (totalUsage === 0) {
      this.commandManager.execute(new DeleteMaterialCommand({ materialId: mat.materialId, mode: 'block' }));
      this.openMaterialManagerModal();
      return;
    }

    const others = this.worldState.getMaterials().filter((m) => m.materialId !== mat.materialId);
    const opts = [
      '<option value="">Mặc định Asset / Preset (Gỡ gán)</option>',
      ...others.map((m) => `<option value="${this._escape(m.materialId)}">${this._escape(m.name)}</option>`),
    ].join('');

    this.openModal({
      title: `Material "${mat.name}" đang được ${totalUsage} nơi dùng`,
      bodyHtml: `
        <div>Chọn Material thay thế cho ${totalUsage} tham chiếu (Object, Slot, Ground, Terrain) trước khi xóa:</div>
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
                materialId: mat.materialId,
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
