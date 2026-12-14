/**
 * UE5 Content Browser, Content Drawer (Ctrl+Space), Output Log & Status Bar Cmd Controller
 * Preserves #panel-assets as a single DOM node moved cleanly between Bottom Dock and
 * the slide-up #content-drawer overlay so thumbnail cache & listeners stay 100% intact.
 */

import { CreateObjectCommand, SetEnvironmentCommand, UpdateObjectCommand } from '../commands.js';
import { validateWorld } from '../validation.js';
import { ICONS, STRINGS } from '../strings.js';
import { getLocalAssetsFolderHandle } from '../storage.js';

const CB_THUMB_SIZE_KEY = 'tbeat_ue5_cb_thumb_v1';

function dirnameOfPath(pathStr) {
  if (!pathStr || typeof pathStr !== 'string') return '';
  // Content-addressed blobs use an asset:// URI, not a user-visible folder.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(pathStr)) return '';
  const clean = pathStr.replace(/\\/g, '/').replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  return idx > 0 ? clean.slice(0, idx) : '';
}

function assetFolder(asset) {
  return dirnameOfPath(asset?.metadata?.sourcePath || asset?.source?.path || asset?.path);
}

function isAssetDraggable(asset) {
  return !asset?.type || asset.type === 'model' || asset.type === 'audio' || asset.type === 'texture';
}

export class ContentBrowserController {
  constructor({ ui }) {
    this.ui = ui;
    this.currentFolder = ''; // '' = All Assets, 'models' = Models, else folder path prefix
    this.historyStack = [''];
    this.historyCursor = 0;
    this.thumbSize = 88;
    this.drawerOpen = false;
    this.logLevelFilter = 'all';
    this.logSearchQuery = '';
    this.logEntries = [];
    this.localAssetsFolderHandle = null;
    this.localAssetsFolderPermission = 'prompt';

    try {
      const savedSize = Number(localStorage.getItem(CB_THUMB_SIZE_KEY));
      if (Number.isFinite(savedSize) && savedSize >= 64 && savedSize <= 160) {
        this.thumbSize = savedSize;
      }
    } catch {
      // Ignore storage errors
    }
  }

  init() {
    this.el = {
      bottomPaneAssets: document.getElementById('bottom-pane-assets'),
      panelAssets: document.getElementById('panel-assets'),
      btnCbImport: document.getElementById('btn-cb-import'),
      menuCbImport: document.getElementById('menu-cb-import'),
      btnCbLocalFolder: document.getElementById('btn-cb-local-folder'),
      menuCbLocalFolder: document.getElementById('menu-cb-local-folder'),
      localFolderStatus: document.getElementById('cb-local-folder-status'),
      btnCbSaveAll: document.getElementById('btn-cb-save-all'),
      btnCbBack: document.getElementById('btn-cb-back'),
      btnCbForward: document.getElementById('btn-cb-forward'),
      cbBreadcrumb: document.getElementById('cb-breadcrumb'),
      cbFolderTree: document.getElementById('cb-folder-tree'),
      btnCbViewOptions: document.getElementById('btn-cb-view-options'),
      popoverCbViewOptions: document.getElementById('popover-cb-view-options'),
      thumbSlider: document.getElementById('cb-thumb-size-slider'),
      thumbLabel: document.getElementById('cb-thumb-size-label'),
      cbFooter: document.getElementById('cb-footer'),

      contentDrawer: document.getElementById('content-drawer'),
      contentDrawerBody: document.getElementById('content-drawer-body'),
      btnContentDrawer: document.getElementById('btn-content-drawer'),
      btnDrawerDock: document.getElementById('btn-drawer-dock'),
      btnDrawerClose: document.getElementById('btn-drawer-close'),

      outputLogSearch: document.getElementById('output-log-search'),
      btnClearLog: document.getElementById('btn-clear-log'),
      cmdForm: document.getElementById('cmd-form'),
      cmdInput: document.getElementById('cmd-input'),
      statusProblemsBtn: document.getElementById('status-problems-btn'),
      statusProblemsCount: document.getElementById('status-problems-count'),
    };

    this._applyThumbSize();
    this._bindContentBrowser();
    this._bindDrawer();
    this._bindOutputLog();
    this._bindStatusBarCmd();
    this._restoreLocalAssetsFolder();
  }

  async _restoreLocalAssetsFolder() {
    try {
      const handle = await getLocalAssetsFolderHandle();
      if (!handle) return;
      const permission = await handle.queryPermission({ mode: 'readwrite' });
      this.ui._grantedDirHandle = permission === 'granted' ? handle : null;
      this.setLocalAssetsFolder(handle, permission);
    } catch (error) {
      this.ui.logConsole('warn', `Không khôi phục được thư mục Assets cục bộ: ${error.message}`);
    }
  }

  setLocalAssetsFolder(handle, permission = 'prompt') {
    this.localAssetsFolderHandle = handle || null;
    this.localAssetsFolderPermission = permission;
    if (this.el?.localFolderStatus) {
      this.el.localFolderStatus.textContent = handle
        ? `${handle.name}${permission === 'granted' ? '' : ' · cần cấp quyền'}`
        : 'Chưa kết nối thư mục';
      this.el.localFolderStatus.title = handle
        ? `Thư mục local: ${handle.name}; quyền: ${permission}`
        : 'Chọn thư mục Assets trên máy để import hoặc xuất gói project.';
    }
    this.el?.btnCbLocalFolder?.classList.toggle('active', Boolean(handle));
  }

  _applyThumbSize() {
    if (this.ui.el.assetList) {
      this.ui.el.assetList.style.setProperty('--cb-thumb-size', `${this.thumbSize}px`);
    }
    if (this.el.thumbSlider) {
      this.el.thumbSlider.value = String(this.thumbSize);
    }
    if (this.el.thumbLabel) {
      this.el.thumbLabel.textContent = `${this.thumbSize}px`;
    }
  }

  _bindContentBrowser() {
    this.el.btnCbImport?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.ui.menuBar?.togglePopover(this.el.btnCbImport, this.el.menuCbImport, () => [
        {
          label: 'Import GLB / GLTF...',
          action: () => this.ui.el.btnImportGlb?.click(),
        },
        {
          label: 'Import Texture / Image...',
          action: () => this.ui.el.btnImportTexture?.click(),
        },
        {
          label: 'Import Folder...',
          action: () => this.ui.el.btnImportFolder?.click(),
        },
        { sep: true },
        {
          label: 'Nạp Pack GLB mẫu (6 Asset)',
          action: () => {
            const added = this.ui.loadStarterAssetPack();
            this.ui.showToast(
              added > 0
                ? `Đã nạp ${added} Asset GLB mẫu vào Content Browser.`
                : 'Tất cả Asset GLB mẫu đã có sẵn.'
            );
          },
        },
      ]);
    });

    this.el.btnCbLocalFolder?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.ui.menuBar?.togglePopover(this.el.btnCbLocalFolder, this.el.menuCbLocalFolder, () => [
        {
          label: this.localAssetsFolderHandle ? 'Change Local Assets Folder…' : 'Connect Local Assets Folder…',
          action: () => this.ui.connectLocalAssetsFolder(),
        },
        {
          label: 'Import from Connected Folder…',
          disabled: !this.localAssetsFolderHandle,
          action: () => this.ui.importFromLocalAssetsFolder(),
        },
        {
          label: 'Export Project ZIP to Connected Folder',
          disabled: !this.localAssetsFolderHandle,
          action: () => this.ui.exportProjectPackageToLocalAssetsFolder(),
        },
        { sep: true },
        {
          label: 'Disconnect Local Folder',
          disabled: !this.localAssetsFolderHandle,
          action: () => this.ui.disconnectLocalAssetsFolder(),
        },
      ]);
    });

    this.el.btnCbSaveAll?.addEventListener('click', () => {
      this.ui.performAtomicSave();
    });

    this.el.btnCbBack?.addEventListener('click', () => {
      if (this.historyCursor > 0) {
        this.historyCursor -= 1;
        this.currentFolder = this.historyStack[this.historyCursor];
        this.renderAssets();
      }
    });

    this.el.btnCbForward?.addEventListener('click', () => {
      if (this.historyCursor < this.historyStack.length - 1) {
        this.historyCursor += 1;
        this.currentFolder = this.historyStack[this.historyCursor];
        this.renderAssets();
      }
    });

    this.el.btnCbViewOptions?.addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = this.el.popoverCbViewOptions;
      if (!pop) return;
      const wasOpen = pop.classList.contains('open');
      this.ui.menuBar?.closeAll();
      if (!wasOpen) pop.classList.add('open');
    });

    this.el.popoverCbViewOptions?.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    this.el.thumbSlider?.addEventListener('input', (e) => {
      this.thumbSize = Number(e.target.value) || 88;
      this._applyThumbSize();
      try {
        localStorage.setItem(CB_THUMB_SIZE_KEY, String(this.thumbSize));
      } catch {
        // Ignore storage errors
      }
    });

    const panelAssets = this.el.panelAssets;
    if (panelAssets) {
      panelAssets.addEventListener('dragover', (e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        panelAssets.classList.add('drop-active');
      });
      panelAssets.addEventListener('dragleave', (e) => {
        if (!panelAssets.contains(e.relatedTarget)) {
          panelAssets.classList.remove('drop-active');
        }
      });
      panelAssets.addEventListener('drop', (e) => {
        panelAssets.classList.remove('drop-active');
        const files = Array.from(e.dataTransfer?.files || []);
        const zipFile = files.find((f) => /\.(zip|tbeat)$/i.test(f.name || ''));
        if (!zipFile) return;
        e.preventDefault();
        e.stopPropagation();
        this.ui.openZipOrMapPackage?.(zipFile);
      });
    }
  }

  _bindDrawer() {
    this.el.btnContentDrawer?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleDrawer();
    });

    this.el.btnDrawerClose?.addEventListener('click', () => {
      this.closeDrawer();
    });

    this.el.btnDrawerDock?.addEventListener('click', () => {
      this.dockInLayout();
    });

    window.addEventListener('pointerdown', (e) => {
      if (!this.drawerOpen) return;
      if (
        e.target?.closest('#content-drawer') ||
        e.target?.closest('#btn-content-drawer') ||
        e.target?.closest('#modal-backdrop')
      ) {
        return;
      }
      this.closeDrawer();
    });
  }

  openDrawer() {
    if (this.drawerOpen) return;
    if (!this.el.contentDrawer || !this.el.contentDrawerBody || !this.el.panelAssets) return;
    this.el.contentDrawerBody.appendChild(this.el.panelAssets);
    this.el.contentDrawer.classList.add('open');
    this.el.contentDrawer.setAttribute('aria-hidden', 'false');
    this.el.btnContentDrawer?.classList.add('active-toggle');
    this.drawerOpen = true;
    this.renderAssets();
  }

  closeDrawer() {
    if (!this.drawerOpen) return;
    if (this.el.bottomPaneAssets && this.el.panelAssets) {
      this.el.bottomPaneAssets.appendChild(this.el.panelAssets);
    }
    this.el.contentDrawer?.classList.remove('open');
    this.el.contentDrawer?.setAttribute('aria-hidden', 'true');
    this.el.btnContentDrawer?.classList.remove('active-toggle');
    this.drawerOpen = false;
    this.renderAssets();
  }

  toggleDrawer() {
    if (this.drawerOpen) this.closeDrawer();
    else this.openDrawer();
    return this.drawerOpen;
  }

  dockInLayout() {
    this.closeDrawer();
    if (this.ui.layoutManager?.isMaximized()) {
      this.ui.layoutManager.toggleMaximizeViewport(false);
    }
    this.ui.layoutManager?.setBottomCollapsed(false);
    this.ui.openBottomTab('assets');
    this.ui.showToast('Đã neo Content Browser vào Bottom Dock.');
  }

  navigateToFolder(folderPath, { pushHistory = true } = {}) {
    const next = folderPath || '';
    if (pushHistory && next !== this.currentFolder) {
      this.historyStack = this.historyStack.slice(0, this.historyCursor + 1);
      this.historyStack.push(next);
      this.historyCursor = this.historyStack.length - 1;
    }
    this.currentFolder = next;
    this.renderAssets();
  }

  browseToAsset(assetId) {
    if (!assetId) return;
    this.ui.selectedAssetId = assetId;
    this.ui.assetSearchQuery = '';
    this.ui.assetTypeFilter = 'all';
    if (this.ui.el.assetSearch) this.ui.el.assetSearch.value = '';
    if (this.ui.el.assetTypeFilter) this.ui.el.assetTypeFilter.value = 'all';
    this.navigateToFolder('');

    if (this.ui.layoutManager?.isMaximized()) {
      this.openDrawer();
    } else {
      this.ui.layoutManager?.setBottomCollapsed(false);
      this.ui.openBottomTab('assets');
    }

    requestAnimationFrame(() => {
      const card = document.querySelector(`.asset-card[data-asset-id="${assetId}"]`);
      card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  _collectFolders(assets) {
    const folderCounts = new Map();
    for (const a of assets) {
      const dir = assetFolder(a);
      if (!dir) continue;
      const parts = dir.split('/');
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        folderCounts.set(acc, (folderCounts.get(acc) || 0) + 1);
      }
    }
    return [...folderCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }

  _renderBreadcrumb() {
    if (!this.el.cbBreadcrumb) return;
    this.el.cbBreadcrumb.innerHTML = '';

    const addCrumb = (label, folderPath, isLast) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cb-crumb-btn${isLast ? ' active' : ''}`;
      btn.textContent = label;
      btn.addEventListener('click', () => this.navigateToFolder(folderPath));
      this.el.cbBreadcrumb.appendChild(btn);
    };

    const parts = this.currentFolder ? this.currentFolder.split('/') : [];
    addCrumb('Content', '', parts.length === 0);
    let acc = '';
    parts.forEach((p, idx) => {
      const sep = document.createElement('span');
      sep.textContent = '›';
      this.el.cbBreadcrumb.appendChild(sep);
      acc = acc ? `${acc}/${p}` : p;
      addCrumb(p, acc, idx === parts.length - 1);
    });

    if (this.el.btnCbBack) this.el.btnCbBack.disabled = this.historyCursor <= 0;
    if (this.el.btnCbForward) {
      this.el.btnCbForward.disabled = this.historyCursor >= this.historyStack.length - 1;
    }
  }

  _renderFolderTree(assets) {
    document.querySelectorAll('#asset-categories > .cat-btn').forEach((btn) => {
      const target = btn.dataset.folderPath || '';
      btn.classList.toggle('active', this.currentFolder === target);
      if (!btn.dataset.cbBound) {
        btn.dataset.cbBound = '1';
        btn.addEventListener('click', () => {
          this.navigateToFolder(btn.dataset.folderPath || '');
        });
      }
    });

    if (!this.el.cbFolderTree) return;
    this.el.cbFolderTree.innerHTML = '';
    const folders = this._collectFolders(assets);
    for (const [folderPath, count] of folders) {
      const depth = folderPath.split('/').length - 1;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cat-btn${this.currentFolder === folderPath ? ' active' : ''}`;
      btn.style.paddingLeft = `${7 + depth * 10}px`;
      const name = folderPath.split('/').pop();
      btn.innerHTML = `<span style="display:inline-flex;align-items:center;gap:5px;min-width:0;">${ICONS.open}<span style="overflow:hidden;text-overflow:ellipsis;">${this.ui._escape(name)}</span></span><span class="badge">${count}</span>`;
      btn.dataset.tooltip = folderPath;
      btn.addEventListener('click', () => this.navigateToFolder(folderPath));
      this.el.cbFolderTree.appendChild(btn);
    }
  }

  renderAssets() {
    const ui = this.ui;
    const assets = ui.worldState.getAssets();
    const listEl = ui.el.assetList;
    if (!listEl) return;

    if (ui.el.assetCount) ui.el.assetCount.textContent = String(assets.length);
    if (ui.el.catCountAll) ui.el.catCountAll.textContent = String(assets.length);
    if (ui.el.catCountModels) ui.el.catCountModels.textContent = String(assets.filter((asset) => !asset.type || asset.type === 'model').length);

    this._renderBreadcrumb();
    this._renderFolderTree(assets);

    listEl.className = ui.assetViewMode === 'list' ? 'asset-grid list-mode' : 'asset-grid';
    listEl.innerHTML = '';

    const query = ui.assetSearchQuery;
    let filtered = assets.filter((a) => {
      if (this.currentFolder && this.currentFolder !== 'models') {
        const dir = assetFolder(a);
        if (!(dir === this.currentFolder || dir.startsWith(`${this.currentFolder}/`))) {
          return false;
        }
      }
      if (query) {
        const tagMatch =
          Array.isArray(a.tags) && a.tags.some((t) => t.toLowerCase().includes(query));
        const match =
          a.name.toLowerCase().includes(query) ||
          a.assetId.toLowerCase().includes(query) ||
          a.path.toLowerCase().includes(query) ||
          String(a.role || '').toLowerCase().includes(query) ||
          String(a.style || '').toLowerCase().includes(query) ||
          tagMatch;
        if (!match) return false;
      }
      if (ui.assetTypeFilter === 'gltf') return (!a.type || a.type === 'model') && /\.gltf$/i.test(a.path);
      if (ui.assetTypeFilter === 'glb') return (!a.type || a.type === 'model') && /\.glb$/i.test(a.path);
      if (ui.assetTypeFilter === 'model') return !a.type || a.type === 'model';
      if (['texture', 'audio', 'hdr', 'material', 'heightmap', 'data'].includes(ui.assetTypeFilter)) return a.type === ui.assetTypeFilter;
      return true;
    });

    if (ui.assetSort === 'az') {
      filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name));
    }

    const selInList = filtered.some((a) => a.assetId === ui.selectedAssetId) ? 1 : 0;
    if (this.el.cbFooter) {
      this.el.cbFooter.textContent = `${filtered.length} items (${selInList} selected)`;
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
      const usageCount = ui.worldState.getAssetUsageCount(asset.assetId);
      const isModel = !asset.type || asset.type === 'model';
      const loadState = isModel ? ui.viewport.getAssetLoadState(asset.assetId) : 'media';

      const card = document.createElement('div');
      card.className = 'asset-card';
      card.dataset.assetId = asset.assetId;
      card.draggable = isAssetDraggable(asset);
      const roleLabel = asset.role || 'prop';
      card.dataset.tooltip = `${asset.name} (${roleLabel} · ${asset.style || 'standard'})`;
      if (asset.assetId === ui.selectedAssetId) {
        card.classList.add('selected');
      }

      const thumbBox = document.createElement('div');
      thumbBox.className = 'asset-thumb-box';

      const cachedThumb = ui.thumbnailManager.getMemoryCached(asset);
      const img = document.createElement('img');
      img.className = 'asset-thumb-img';
      img.alt = asset.name;
      img.style.display = cachedThumb ? 'block' : 'none';
      if (cachedThumb) img.src = cachedThumb;

      const placeholder = document.createElement('div');
      placeholder.className = 'asset-thumb-placeholder';
      if (asset.type === 'material') {
        const matColor = asset.materialParams?.color || '#cccccc';
        placeholder.innerHTML = `<span style="display:inline-block;width:36px;height:36px;border-radius:50%;border:2px solid rgba(255,255,255,0.28);background:radial-gradient(circle at 32% 30%, #ffffff55 0%, ${ui._escape(matColor)} 58%, #00000066 100%);"></span>`;
      } else {
        placeholder.innerHTML = ICONS.cube;
      }
      placeholder.style.display = cachedThumb ? 'none' : 'flex';

      const countBadge = document.createElement('span');
      countBadge.className = 'badge asset-count-chip';
      countBadge.dataset.tooltip = 'Instances';
      countBadge.textContent = `${usageCount}`;

      const stateBadge = document.createElement('span');
      if (asset.status === 'missing') {
        stateBadge.className = 'badge error asset-state-chip';
        stateBadge.textContent = 'Missing';
        stateBadge.dataset.tooltip = asset.missingReason || 'Thiếu dữ liệu blob nhị phân — dùng Relink Missing Assets để khôi phục';
      } else {
        stateBadge.className = `badge ${isModel ? loadState : 'media-kind'} asset-state-chip`;
        if (isModel) {
          stateBadge.textContent = loadStateLabels[loadState] || 'Unloaded';
        } else if (asset.type === 'texture') {
          const [width, height] = asset.importMetadata?.dimensions || [];
          stateBadge.textContent = width && height ? `${width} × ${height}` : 'Texture';
        } else {
          stateBadge.textContent = asset.type === 'audio' ? 'Audio' : asset.type;
        }
      }

      const overlayActions = document.createElement('div');
      overlayActions.className = 'asset-card-overlay-actions';

      const catBtn = document.createElement('button');
      catBtn.type = 'button';
      catBtn.className = 'asset-catalog-btn';
      catBtn.innerHTML = ICONS.edit;
      catBtn.dataset.tooltip = `Edit ${asset.name}`;
      catBtn.setAttribute('aria-label', `Edit ${asset.name}`);
      catBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        ui.openAssetCatalogModal(asset.assetId);
      });

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.innerHTML = ICONS.plus;

      const isPanorama = asset.type === 'texture' && asset.usage === 'Panorama (bầu trời)';
      addBtn.dataset.tooltip = isModel ? `Place ${asset.name}` : isPanorama ? `Use ${asset.name} as sky` : asset.type === 'audio' ? `Assign ${asset.name} to selected object` : `${asset.type} asset`;
      addBtn.setAttribute('aria-label', addBtn.dataset.tooltip);
      if (!isModel && !isPanorama && asset.type !== 'audio') addBtn.disabled = true;
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        ui.selectedAssetId = asset.assetId;
        if (isModel) {
          ui.commandManager.execute(new CreateObjectCommand({ assetId: asset.assetId }));
          ui.menuBar?.recordRecentAsset(asset.assetId);
        } else if (isPanorama) {
          const current = ui.worldState.getEnvironment() || {};
          ui.commandManager.execute(new SetEnvironmentCommand({ environment: { ...current, sky: { ...(current.sky || {}), mode: 'panorama', textureAssetId: asset.assetId, textureHash: asset.hash, rotation: 0, exposure: 1 }, ambientSettings: { ...(current.ambientSettings || {}), ibl: true } }, label: 'Assign Panorama Sky' }));
          ui.showToast(`Đã gán ${asset.name} làm bầu trời.`);
        } else if (asset.type === 'audio') {
          const objectId = ui.worldState.getSelection()[0];
          const object = objectId && ui.worldState.getObject(objectId);
          if (!object || object.type !== 'object') { ui.showToast('Hãy chọn một Object để gán âm thanh.', true); return; }
          const audioClass = asset.importSettings?.class || 'SFX';
          if (audioClass === 'Music') { ui.showToast('Music được gán ở cấp World/Region, không phát như nguồn 3D.', true); return; }
          ui.commandManager.execute(new UpdateObjectCommand({ objectId, patch: { audio: { assetId: asset.assetId, bus: ['SFX', 'Ambient', 'UI'].includes(audioClass) ? audioClass : 'SFX', class: audioClass, volume: 1, pitch: 1, loop: false, autoplay: false, spatial: true, distanceModel: 'inverse', refDistance: 5, maxDistance: 80, rolloff: 1, cullBeyondMax: true, cone: { inner: 360, outer: 360, outerGain: 0 }, trigger: { mode: 'manual', radius: 0, event: '', cooldown: 0.5, oneShot: true }, randomPitch: 0, randomVolume: 0, priority: 50 } } }));
          ui.showToast(`Đã gán ${asset.name} cho ${object.name}.`);
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'danger';
      delBtn.innerHTML = ICONS.close;
      delBtn.dataset.tooltip = `Remove ${asset.name}`;
      delBtn.setAttribute('aria-label', `Remove ${asset.name}`);
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        ui.requestRemoveAsset(asset.assetId);
      });

      overlayActions.append(catBtn, addBtn, delBtn);

      if (ui.assetViewMode === 'grid') {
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
      const tagSummary =
        Array.isArray(asset.tags) && asset.tags.length > 0
          ? asset.tags.slice(0, 2).join(', ')
          : asset.path;
      const confirmMark = asset.confirmed ? ' ✓' : '';
      pathEl.textContent = `[${asset.role || 'prop'}${confirmMark}] ${tagSummary}`;
      info.append(nameEl, pathEl);

      card.addEventListener('click', () => {
        ui.selectedAssetId = asset.assetId;
        if (ui.worldState.getSelection().length === 0) {
          ui.selectedWorldEntity = { kind: 'asset', id: asset.assetId };
          ui.renderInspector();
        }
        this.renderAssets();
      });

      card.addEventListener('dblclick', (e) => {
        if (e.target?.closest('.asset-card-overlay-actions')) return;
        if (!isModel) { ui.showToast('Asset media không thể được đặt như model.', true); return; }
        ui.selectedAssetId = asset.assetId;
        const pos = ui.viewport.getViewCenterGroundPos?.() || [0, 0, 0];
        ui.commandManager.execute(
          new CreateObjectCommand({
            assetId: asset.assetId,
            transform: { position: pos, rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );
        ui.menuBar?.recordRecentAsset(asset.assetId);
        ui.showToast(`Đã đặt "${asset.name}" tại tâm Viewport.`);
      });

      card.addEventListener('dragstart', (e) => {
        ui._draggedAssetId = asset.assetId;
        ui.selectedAssetId = asset.assetId;
        e.dataTransfer?.setData('application/x-tbeat-asset', asset.assetId);
        e.dataTransfer?.setData('text/plain', asset.assetId);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
      });

      card.addEventListener('dragend', () => {
        ui._draggedAssetId = null;
        ui.viewport.clearDropGhost?.();
        document.getElementById('viewport-drop-surface')?.classList.remove('drop-active');
      });

      if (ui.assetViewMode === 'grid') {
        card.append(thumbBox, info);
      } else {
        card.append(thumbBox, info, stateBadge, countBadge, overlayActions);
      }

      listEl.appendChild(card);

      if (!cachedThumb && ui._assetObserver) {
        ui._assetObserver.observe(card);
      }
    }
  }

  _bindOutputLog() {
    document.querySelectorAll('.output-log-toolbar .log-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.logLevelFilter = btn.dataset.logLevel || 'all';
        document
          .querySelectorAll('.output-log-toolbar .log-filter-btn')
          .forEach((b) => b.classList.toggle('active', b === btn));
        this.renderOutputLog();
      });
    });

    this.el.outputLogSearch?.addEventListener('input', (e) => {
      this.logSearchQuery = e.target.value.trim().toLowerCase();
      this.renderOutputLog();
    });

    this.el.btnClearLog?.addEventListener('click', () => {
      this.logEntries = [];
      this.renderOutputLog();
    });
  }

  logConsole(level, text) {
    const normalized = ['info', 'warning', 'error'].includes(level) ? level : 'info';
    this.logEntries.unshift({
      level: normalized,
      text: String(text || ''),
      time: new Date().toLocaleTimeString(),
    });
    if (this.logEntries.length > 200) {
      this.logEntries.length = 200;
    }
    this.renderOutputLog();
  }

  renderOutputLog() {
    const list = this.ui.el.consoleLogList;
    if (!list) return;
    list.innerHTML = '';

    const q = this.logSearchQuery;
    for (const entry of this.logEntries) {
      if (this.logLevelFilter !== 'all' && entry.level !== this.logLevelFilter) continue;
      if (q && !entry.text.toLowerCase().includes(q)) continue;

      const line = document.createElement('div');
      line.className = 'test-row';
      line.dataset.logLevel = entry.level;

      const tag = document.createElement('span');
      tag.className = `test-status ${
        entry.level === 'error'
          ? 'fail'
          : entry.level === 'warning'
            ? 'warning'
            : 'pass'
      }`;
      tag.textContent = entry.level.toUpperCase();

      const msg = document.createElement('span');
      msg.textContent = `[${entry.time}] ${entry.text}`;

      line.append(tag, msg);
      list.appendChild(line);
    }
  }

  _bindStatusBarCmd() {
    this.el.statusProblemsBtn?.addEventListener('click', () => {
      this.ui.openBottomTab('problems');
    });

    this.el.cmdForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const raw = (this.el.cmdInput?.value || '').trim();
      if (!raw) return;
      this.el.cmdInput.value = '';
      await this.executeConsoleCommand(raw);
    });
  }

  async executeConsoleCommand(rawCmd) {
    const cmd = String(rawCmd || '').trim().toLowerCase();
    if (!cmd) return;

    if (cmd === 'selftest') {
      this.logConsole('info', 'Cmd: Running Self-Test suite...');
      await this.ui.triggerSelfTests();
      return;
    }

    if (cmd === 'validate') {
      const check = validateWorld(this.ui.worldState.serializeWorld());
      if (check.valid && check.warnings.length === 0) {
        this.logConsole('info', 'Cmd validate: WorldState sạch (0 lỗi, 0 cảnh báo).');
        this.ui.showToast('WorldState sạch.');
      } else {
        this.logConsole(
          check.valid ? 'warning' : 'error',
          `Cmd validate: ${check.errors.length} lỗi, ${check.warnings.length} cảnh báo.`
        );
        this.ui.openBottomTab('problems');
      }
      return;
    }

    if (cmd === 'stat fps') {
      const on = this.ui.viewportUI?.toggleStats();
      this.logConsole('info', `Cmd stat fps: Viewport Stats ${on ? 'ON' : 'OFF'}.`);
      return;
    }

    if (cmd === 'help') {
      this.logConsole(
        'info',
        'Available Cmd commands: selftest, validate, stat fps, help'
      );
      this.ui.openBottomTab('console');
      return;
    }

    this.logConsole('error', `Unknown console command: "${rawCmd}". Type "help".`);
    this.ui.openBottomTab('console');
  }

  updateProblemsBadge(errorCount, totalCount) {
    if (this.el.statusProblemsCount) {
      this.el.statusProblemsCount.textContent = String(totalCount);
    }
    if (this.el.statusProblemsBtn) {
      this.el.statusProblemsBtn.classList.toggle('has-errors', errorCount > 0);
    }
  }
}
