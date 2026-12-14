/**
 * UE5 Menu Bar & Main Toolbar Popover Controller
 * Handles File / Edit / Window / Tools / Select / Object / Help menus,
 * Main Toolbar Quick Add / Modes / Settings dropdowns, Save dirty glow,
 * keyboard menu navigation, and Shortcuts / About modals.
 */

import {
  CreateObjectCommand,
  CreateProceduralObjectCommand,
  DuplicateObjectCommand,
  SnapToTerrainCommand,
  UpdateObjectCommand,
  UpdateObjectsBatchCommand,
} from '../commands.js';
import { zoneHasGroundOrTerrain } from '../ai/generators/heightQuery.js';
import { validateWorld } from '../validation.js';

export class MenuBarController {
  constructor({ ui }) {
    this.ui = ui;
    this.recentAssetIds = [];
    this.openMenuKey = null;
    this.openPopoverId = null;
    this.focusedItemIdx = -1;
  }

  init() {
    this.el = {
      menubar: document.getElementById('ue-menubar'),
      btnQuickAdd: document.getElementById('btn-quick-add'),
      menuQuickAdd: document.getElementById('menu-quick-add'),
      btnModesMenu: document.getElementById('btn-modes-menu'),
      menuModes: document.getElementById('menu-modes'),
      btnSettingsMenu: document.getElementById('btn-settings-menu'),
      menuSettings: document.getElementById('menu-settings'),
      toolbarSaveBadge: document.getElementById('toolbar-save-badge'),
      statusSaveState: document.getElementById('status-save-state'),
    };

    this._bindMenuBar();
    this._bindToolbarPopovers();
    this._bindGlobalClose();
  }

  recordRecentAsset(assetId) {
    if (!assetId) return;
    this.recentAssetIds = [
      assetId,
      ...this.recentAssetIds.filter((id) => id !== assetId),
    ].slice(0, 5);
  }

  updateDirtyIndicators(isDirty) {
    if (this.ui.el.btnSave) {
      this.ui.el.btnSave.classList.toggle('is-dirty', Boolean(isDirty));
    }
    if (this.el.toolbarSaveBadge) {
      this.el.toolbarSaveBadge.textContent = isDirty ? 'Unsaved ●' : 'Saved';
      this.el.toolbarSaveBadge.className = isDirty ? 'badge warning' : 'badge loaded';
    }
    if (this.el.statusSaveState) {
      this.el.statusSaveState.textContent = isDirty ? 'Unsaved ●' : 'Saved';
      this.el.statusSaveState.className = isDirty
        ? 'status-save-dirty'
        : 'status-save-clean';
    }
  }

  closeAll() {
    if (this.el.menubar) {
      this.el.menubar.querySelectorAll('.menu-item-wrap').forEach((wrap) => {
        wrap.classList.remove('open');
        const btn = wrap.querySelector('.menu-trigger');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      });
    }
    document.querySelectorAll('.ue-popover-menu.open').forEach((el) => {
      el.classList.remove('open');
    });
    document.querySelectorAll('[aria-expanded="true"]').forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
    });
    this.openMenuKey = null;
    this.openPopoverId = null;
    this.focusedItemIdx = -1;
  }

  openMenu(menuKey, { source = 'api' } = {}) {
    if (!this.el.menubar) return;
    const wraps = Array.from(this.el.menubar.querySelectorAll('.menu-item-wrap'));
    const target = wraps.find((w) => w.dataset.menu === menuKey);
    if (!target) return;

    const wasOpen = target.classList.contains('open');
    if (
      wasOpen &&
      source === 'click' &&
      this._hoverOpenedKey === menuKey &&
      Date.now() - (this._hoverOpenedAt || 0) < 500
    ) {
      this._hoverOpenedKey = null;
      return;
    }

    this.closeAll();
    if (wasOpen) return;

    const trigger = target.querySelector('.menu-trigger');
    const dropdown = target.querySelector('.menu-dropdown');
    this._populateMenuDropdown(menuKey, dropdown);
    target.classList.add('open');
    trigger?.setAttribute('aria-expanded', 'true');
    this.openMenuKey = menuKey;
    this.focusedItemIdx = -1;
    this._hoverOpenedKey = source === 'hover' ? menuKey : null;
    this._hoverOpenedAt = source === 'hover' ? Date.now() : 0;
    this._positionFloatingMenu(trigger || target, dropdown);
  }

  togglePopover(triggerBtn, popoverEl, buildItemsFn) {
    if (!triggerBtn || !popoverEl) return;
    const wasOpen = popoverEl.classList.contains('open');
    this.closeAll();
    if (wasOpen) return;

    this._renderMenuItems(popoverEl, buildItemsFn());
    popoverEl.classList.add('open');
    triggerBtn.setAttribute('aria-expanded', 'true');
    this.openPopoverId = popoverEl.id;
    this._positionFloatingMenu(triggerBtn, popoverEl, {
      alignRight: popoverEl.classList.contains('right-aligned'),
    });
  }

  _positionFloatingMenu(anchorEl, menuEl, { alignRight = false } = {}) {
    if (!anchorEl || !menuEl || typeof window === 'undefined') return;
    const anchorRect = anchorEl.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 720;
    const pad = 8;

    menuEl.style.right = 'auto';
    menuEl.style.bottom = 'auto';
    menuEl.style.left = '0px';
    menuEl.style.top = '0px';

    const menuWidth = Math.max(menuEl.offsetWidth || 220, 220);
    const desiredTop = Math.round(anchorRect.bottom + 2);
    const maxTop = Math.max(pad, vh - 140);
    const top = Math.min(Math.max(pad, desiredTop), maxTop);
    const maxHeight = Math.max(120, vh - top - pad);

    const rawLeft = alignRight ? anchorRect.right - menuWidth : anchorRect.left;
    const maxLeft = Math.max(pad, vw - menuWidth - pad);
    const left = Math.round(Math.min(Math.max(pad, rawLeft), maxLeft));

    menuEl.style.left = `${left}px`;
    menuEl.style.top = `${top}px`;
    menuEl.style.maxHeight = `${maxHeight}px`;
  }

  _repositionOpenMenu() {
    if (this.openMenuKey && this.el.menubar) {
      const wrap = this.el.menubar.querySelector(
        `.menu-item-wrap[data-menu="${this.openMenuKey}"]`
      );
      if (wrap?.classList.contains('open')) {
        const trigger = wrap.querySelector('.menu-trigger');
        const dropdown = wrap.querySelector('.menu-dropdown');
        this._positionFloatingMenu(trigger || wrap, dropdown);
      }
      return;
    }
    if (this.openPopoverId) {
      const popover = document.getElementById(this.openPopoverId);
      if (popover?.classList.contains('open')) {
        const anchor = popover.closest('.ue-dropdown-anchor');
        const trigger = anchor?.querySelector('button') || anchor;
        this._positionFloatingMenu(trigger, popover, {
          alignRight: popover.classList.contains('right-aligned'),
        });
      }
    }
  }

  _bindMenuBar() {
    if (!this.el.menubar) return;
    const wraps = Array.from(this.el.menubar.querySelectorAll('.menu-item-wrap'));

    for (const wrap of wraps) {
      const trigger = wrap.querySelector('.menu-trigger');
      const key = wrap.dataset.menu;
      trigger?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openMenu(key, { source: 'click' });
      });
      wrap.addEventListener('mouseenter', () => {
        if (this.openMenuKey && this.openMenuKey !== key) {
          this.openMenu(key, { source: 'hover' });
        }
      });
    }

    // Keyboard navigation while a top-level menu is open, plus Alt+F/E/W/T/S/O/H
    const altMap = {
      f: 'file',
      e: 'edit',
      w: 'window',
      t: 'tools',
      s: 'select',
      o: 'object',
      h: 'help',
    };

    window.addEventListener('keydown', (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const mapped = altMap[e.key.toLowerCase()];
        if (mapped) {
          e.preventDefault();
          this.openMenu(mapped);
          return;
        }
      }

      if (!this.openMenuKey) return;
      const wrap = this.el.menubar.querySelector(
        `.menu-item-wrap[data-menu="${this.openMenuKey}"]`
      );
      const items = wrap
        ? Array.from(wrap.querySelectorAll('.menu-action-btn:not(:disabled)'))
        : [];
      const keys = wraps.map((w) => w.dataset.menu);
      const curIdx = keys.indexOf(this.openMenuKey);

      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeAll();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const nextKey = keys[(curIdx + 1) % keys.length];
        this.openMenu(nextKey);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prevKey = keys[(curIdx - 1 + keys.length) % keys.length];
        this.openMenu(prevKey);
      } else if (e.key === 'ArrowDown' && items.length > 0) {
        e.preventDefault();
        this.focusedItemIdx = (this.focusedItemIdx + 1) % items.length;
        items.forEach((el, i) => el.classList.toggle('focused', i === this.focusedItemIdx));
        items[this.focusedItemIdx]?.focus();
      } else if (e.key === 'ArrowUp' && items.length > 0) {
        e.preventDefault();
        this.focusedItemIdx = (this.focusedItemIdx - 1 + items.length) % items.length;
        items.forEach((el, i) => el.classList.toggle('focused', i === this.focusedItemIdx));
        items[this.focusedItemIdx]?.focus();
      } else if (e.key === 'Enter' && this.focusedItemIdx >= 0 && items[this.focusedItemIdx]) {
        e.preventDefault();
        items[this.focusedItemIdx].click();
      }
    });
  }

  _bindToolbarPopovers() {
    this.el.btnQuickAdd?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePopover(this.el.btnQuickAdd, this.el.menuQuickAdd, () =>
        this._buildQuickAddItems()
      );
    });

    this.el.btnModesMenu?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePopover(this.el.btnModesMenu, this.el.menuModes, () =>
        this._buildModesItems()
      );
    });

    this.el.btnSettingsMenu?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePopover(this.el.btnSettingsMenu, this.el.menuSettings, () =>
        this._buildSettingsItems()
      );
    });
  }

  _bindGlobalClose() {
    window.addEventListener('click', (e) => {
      if (
        e.target?.closest('.menu-item-wrap') ||
        e.target?.closest('.ue-dropdown-anchor')
      ) {
        return;
      }
      this.closeAll();
    });
    window.addEventListener('blur', () => this.closeAll());
    window.addEventListener('resize', () => this._repositionOpenMenu());
    this.el.menubar?.addEventListener('scroll', () => this._repositionOpenMenu(), { passive: true });
    document.getElementById('toolbar')?.addEventListener('scroll', () => this._repositionOpenMenu(), { passive: true });
  }

  _populateMenuDropdown(menuKey, container) {
    if (!container) return;
    const items = this._getMenuSpec(menuKey);
    this._renderMenuItems(container, items);
  }

  _renderMenuItems(container, items) {
    container.innerHTML = '';
    for (const item of items) {
      if (item.sep) {
        const sep = document.createElement('div');
        sep.className = 'menu-sep';
        container.appendChild(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-action-btn';
      if (item.disabled) {
        btn.disabled = true;
        btn.classList.add('disabled-soon');
        btn.title = item.tooltip || 'Sắp có';
      } else if (item.tooltip) {
        btn.title = item.tooltip;
      }

      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.checked ? `✓ ${item.label}` : item.label;
      btn.appendChild(labelSpan);

      if (item.shortcut) {
        const sc = document.createElement('span');
        sc.className = 'menu-action-shortcut';
        sc.textContent = item.shortcut;
        btn.appendChild(sc);
      }

      if (!item.disabled && typeof item.action === 'function') {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.closeAll();
          item.action();
        });
      }
      container.appendChild(btn);
    }
  }

  _getMenuSpec(menuKey) {
    const ws = this.ui.worldState;
    const cm = this.ui.commandManager;
    const sel = ws.getSelection();
    const hasSel = sel.length > 0;
    const singleObj = sel.length === 1 ? ws.getObject(sel[0]) : null;
    const sameZone =
      hasSel &&
      sel.map((id) => ws.getObject(id)).filter(Boolean).every((o, _, arr) => o.zoneId === arr[0].zoneId);

    switch (menuKey) {
      case 'file':
        return [
          {
            label: 'New World',
            action: () => this.confirmNewWorld(),
          },
          {
            label: 'Open Level...',
            disabled: true,
            tooltip: 'Sắp có',
          },
          { sep: true },
          {
            label: 'Save',
            shortcut: 'Ctrl+S',
            action: () => this.ui.performAtomicSave(),
          },
          {
            label: 'Save As...',
            disabled: true,
            tooltip: 'Sắp có',
          },
          {
            label: 'Save All',
            action: () => this.ui.performAtomicSave(),
          },
          {
            label: 'Checkpoints...',
            action: () => this.ui.openCheckpointsModal(),
          },
          { sep: true },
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
          {
            label: 'Import Map Package…',
            action: () => {
              if (this.ui.el.inputImportMapPkg) {
                this.ui.el.inputImportMapPkg.value = '';
                this.ui.el.inputImportMapPkg.click();
              }
            },
          },
          { sep: true },
          {
            label: 'Export world.json',
            action: () => this.ui.exportWorldJson(),
          },
          {
            label: 'Export Open World .zip',
            disabled: !this.ui.worldState.isOpenWorld,
            action: () => this.ui.exportWorldZip(),
          },
          {
            label: 'Export Project Package (.tbeat)...',
            action: () => this.ui.exportWorldTbeatPackage(),
          },
          {
            label: 'Export Project Package (.zip)',
            action: () => this.ui.exportWorldProjectPackage(),
          },
          {
            label: 'Import Project Package (.tbeat / .zip)...',
            action: () => {
              if (this.ui.el.inputImportTbeat) {
                this.ui.el.inputImportTbeat.value = '';
                this.ui.el.inputImportTbeat.click();
              }
            },
          },
          {
            label: 'Relink Missing Assets...',
            action: () => this.ui.openRelinkMissingAssetsModal(),
          },
          { sep: true },
          {
            label: 'Load world.json...',
            action: () => {
              if (this.ui.el.inputLoadJson) {
                this.ui.el.inputLoadJson.value = '';
                this.ui.el.inputLoadJson.click();
              }
            },
          },
          {
            label: 'Load Open World .zip...',
            action: () => {
              if (this.ui.el.inputLoadZip) {
                this.ui.el.inputLoadZip.value = '';
                this.ui.el.inputLoadZip.click();
              }
            },
          },
        ];

      case 'edit':
        return [
          {
            label: 'Undo',
            shortcut: 'Ctrl+Z',
            disabled: !cm.canUndo,
            tooltip: cm.canUndo ? 'Hoàn tác' : 'Không có thao tác để hoàn tác',
            action: () => cm.undo(),
          },
          {
            label: 'Redo',
            shortcut: 'Ctrl+Y',
            disabled: !cm.canRedo,
            tooltip: cm.canRedo ? 'Làm lại' : 'Không có thao tác để làm lại',
            action: () => cm.redo(),
          },
          { sep: true },
          {
            label: 'Duplicate',
            shortcut: 'Ctrl+D',
            disabled: !hasSel,
            tooltip: 'Nhân bản Object đang chọn',
            action: () => this.ui.duplicateSelection(),
          },
          {
            label: 'Copy',
            shortcut: 'Ctrl+C',
            disabled: !hasSel,
            action: () => this.ui.copySelection(),
          },
          {
            label: 'Paste',
            shortcut: 'Ctrl+V',
            disabled: !this.ui.clipboard || this.ui.clipboard.length === 0,
            action: () => this.ui.pasteSelection(),
          },
          {
            label: 'Delete',
            shortcut: 'Del',
            disabled: !hasSel,
            action: () => this.ui.deleteSelection(),
          },
          { sep: true },
          { label: 'Editor Preferences...', disabled: true, tooltip: 'Sắp có' },
          { label: 'Project Settings...', disabled: true, tooltip: 'Sắp có' },
        ];

      case 'window':
        return [
          {
            label: 'World Outliner',
            action: () => {
              this.ui.dockManager?.ensurePanelOpen('outliner');
              this.ui.el.workspace?.classList.remove('right-collapsed');
              this.ui.el.panelHierarchy?.classList.remove('collapsed');
              this.ui.layoutManager?.setMobileRightPane('outliner');
              this.ui.el.hierarchySearch?.focus();
            },
          },
          {
            label: 'Details',
            action: () => {
              this.ui.dockManager?.ensurePanelOpen('inspector');
              this.ui.setRightPanelTab('inspector');
              this.ui.layoutManager?.setMobileRightPane('details');
            },
          },
          {
            label: 'AI World Builder',
            checked: Boolean(this.ui.aiPanelOpen),
            action: () => {
              this.ui.setAiPanelOpen(!this.ui.aiPanelOpen);
            },
          },
          {
            label: 'Lighting & Time',
            checked: Boolean(this.ui.lightingPanelOpen),
            action: () => {
              this.ui.setLightingPanelOpen(!this.ui.lightingPanelOpen);
            },
          },
          { sep: true },
          {
            label: 'Float Details Panel',
            action: () => this.ui.dockManager?.floatPanel('inspector'),
          },
          {
            label: 'Float AI World Builder',
            action: () => {
              this.ui.setAiPanelOpen(true);
              this.ui.dockManager?.floatPanel('ai-builder');
            },
          },
          {
            label: 'Float Lighting & Time',
            action: () => {
              this.ui.setLightingPanelOpen(true);
              this.ui.dockManager?.floatPanel('lighting-time');
            },
          },
          {
            label: 'Popout Details Window',
            action: () => this.ui.dockManager?.popoutPanel('inspector'),
          },
          {
            label: 'Popout Content Browser Window',
            action: () => this.ui.dockManager?.popoutPanel('bottom'),
          },
          {
            label: 'Dock All Floating/Popout Panels',
            action: () => {
              const count = this.ui.dockManager?.dockAllPanels?.() || 0;
              this.ui.showToast(
                count > 0 ? `Đã gắn lại ${count} cửa sổ về Dock chính.` : 'Tất cả panel đang gắn ở Dock chính.'
              );
            },
          },
          { sep: true },
          {
            label: 'Content Browser',
            action: () => this.ui.openBottomTab('assets'),
          },
          {
            label: 'Content Drawer',
            shortcut: 'Ctrl+Space',
            action: () => this.ui.contentBrowser?.toggleDrawer(),
          },
          {
            label: 'Output Log',
            action: () => this.ui.openBottomTab('console'),
          },
          {
            label: 'Message Log',
            action: () => this.ui.openBottomTab('problems'),
          },
          {
            label: 'Statistics',
            action: () => this.ui.openBottomTab('performance'),
          },
          { sep: true },
          {
            label: this.ui.layoutManager?.isMaximized()
              ? 'Restore Viewport Layout'
              : 'Maximize Viewport',
            shortcut: 'F11',
            action: () => this.ui.layoutManager?.toggleMaximizeViewport(),
          },
          {
            label: 'Reset Layout',
            action: () => this.ui.layoutManager?.resetLayout(),
          },
        ];

      case 'tools':
        return [
          {
            label: 'Material Manager...',
            action: () => this.ui.openMaterialManagerModal(),
          },
          {
            label: 'Prefab Manager...',
            action: () => this.ui.openPrefabManagerModal(),
          },
          {
            label: 'Array Placement...',
            action: () => this.ui.openArrayPlacementModal(),
          },
          { sep: true },
          {
            label: 'Create World Terrain Tiles',
            disabled: !ws.isOpenWorld || ws.getTerrainTileSets().length > 0,
            tooltip: ws.isOpenWorld ? 'Generate continuous world-space terrain Tiles' : 'Open World only',
            action: () => this.ui.createWorldTerrainTiles(),
          },
          {
            label: 'Convert Terrain to Tiles...',
            disabled: !ws.isOpenWorld || ws.getTerrains().length === 0,
            tooltip: ws.isOpenWorld ? 'Preview conversion and create a verified backup first' : 'Open World only',
            action: () => this.ui.openTerrainTileConversionModal(),
          },
          { sep: true },
          {
            label: 'Terrain Sculpt Brush',
            checked: this.ui.viewport._brushConfig?.enabled,
            action: () => this.ui.toggleTerrainBrushMode(),
          },
          {
            label: 'Snap Selection to Terrain',
            disabled: !hasSel,
            action: () => this.ui.snapSelectionToTerrain(),
          },
          { sep: true },
          {
            label: 'Run Self-Test',
            action: () => this.ui.triggerSelfTests(),
          },
          {
            label: 'Validate World',
            action: () => this.ui.runWorldValidationCheck(),
          },
        ];

      case 'select':
        return [
          {
            label: 'Select All',
            shortcut: 'Ctrl+A',
            action: () => {
              ws.setSelection(ws.getObjects().map((o) => o.objectId));
            },
          },
          {
            label: 'Deselect All',
            shortcut: 'Esc',
            action: () => ws.setSelection([]),
          },
          {
            label: 'Invert Selection',
            action: () => {
              const cur = new Set(ws.getSelection());
              ws.setSelection(
                ws.getObjects().filter((o) => !cur.has(o.objectId)).map((o) => o.objectId)
              );
            },
          },
          { sep: true },
          {
            label: 'Select Children / Descendants',
            disabled: !hasSel,
            action: () => {
              const next = new Set(sel);
              for (const id of sel) {
                for (const d of ws.getDescendants(id)) {
                  next.add(d.objectId);
                }
              }
              ws.setSelection([...next]);
            },
          },
        ];

      case 'object':
        return [
          {
            label: 'Focus Selected',
            shortcut: 'F',
            action: () => this.ui.viewport.focusSelection(),
          },
          {
            label: 'Snap to Floor',
            shortcut: 'End',
            disabled: !hasSel,
            action: () => this.snapSelectionToFloor(),
          },
          { sep: true },
          {
            label: 'Group Selected',
            disabled: !sameZone,
            action: () => this.ui.groupSelection(),
          },
          {
            label: 'Ungroup',
            disabled: !(singleObj && singleObj.type === 'group'),
            action: () => this.ui.ungroupSelection(),
          },
          { sep: true },
          {
            label: 'Toggle Visibility',
            disabled: !hasSel,
            action: () => this.toggleSelectionVisibility(),
          },
          {
            label: 'Rename',
            shortcut: 'F2',
            disabled: sel.length !== 1,
            action: () => {
              if (sel[0]) this.ui.outliner?.startInlineRename(sel[0]);
            },
          },
          {
            label: 'Duplicate',
            shortcut: 'Ctrl+D',
            disabled: !hasSel,
            action: () => this.ui.duplicateSelection(),
          },
          {
            label: 'Delete',
            shortcut: 'Del',
            disabled: !hasSel,
            action: () => this.ui.deleteSelection(),
          },
        ];

      case 'help':
        return [
          {
            label: 'Keyboard Shortcuts',
            action: () => this.openShortcutsModal(),
          },
          {
            label: 'Run Self-Test Suite',
            action: () => this.ui.triggerSelfTests(),
          },
          { sep: true },
          {
            label: 'About T-BEAT STUDIO',
            action: () => this.openAboutModal(),
          },
        ];

      default:
        return [];
    }
  }

  _buildQuickAddItems() {
    const ws = this.ui.worldState;
    const assets = ws.getAssets();
    const recent = this.recentAssetIds
      .map((id) => ws.getAsset(id))
      .filter(Boolean);
    const fallbackAssets =
      recent.length > 0 ? recent : assets.slice(0, 5);

    const items = fallbackAssets.map((a) => ({
      label: `+ ${a.name}`,
      shortcut: a.assetId,
      action: () => {
        const pos = this.ui.viewport.getViewCenterGroundPos?.() || [0, 0, 0];
        this.ui.commandManager.execute(
          new CreateObjectCommand({
            assetId: a.assetId,
            transform: { position: pos, rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );
        this.recordRecentAsset(a.assetId);
      },
    }));

    if (items.length > 0) items.push({ sep: true });

    items.push(
      {
        label: '+ Ground (Mặt đất)',
        action: () =>
          this.ui.commandManager.execute(
            new CreateProceduralObjectCommand({ generatorType: 'ground' })
          ),
      },
      {
        label: '+ Terrain (Procedural)',
        action: () =>
          this.ui.commandManager.execute(
            new CreateProceduralObjectCommand({ generatorType: 'terrain' })
          ),
      },
      { sep: true },
      { label: '+ Building Container', action: () => this.ui.createPhase4Entity('building') },
      { label: '+ Array Placement...', action: () => this.ui.openArrayPlacementModal() },
      { sep: true },
      { label: '+ Directional Light', action: () => this.ui.createPhase4Entity('light-directional') },
      { label: '+ Point Light', action: () => this.ui.createPhase4Entity('light-point') },
      { label: '+ Ambient Light', action: () => this.ui.createPhase4Entity('light-ambient') },
      { label: '+ Player Spawn Point', action: () => this.ui.createPhase4Entity('spawn') },
      { label: '+ Trigger Volume', action: () => this.ui.createPhase4Entity('trigger') },
      { label: '+ Terrain Heightmap', action: () => this.ui.createPhase4Entity('terrain') }
    );
    return items;
  }

  _buildModesItems() {
    const hasTerrain = this.ui.worldState.getTerrains().length > 0 || this.ui.worldState.getTerrainTileSets().length > 0;
    const isBrush = Boolean(this.ui.viewport._brushConfig?.enabled);
    return [
      {
        label: 'Select & Transform',
        checked: !isBrush,
        action: () => {
          if (isBrush) this.ui.toggleTerrainBrushMode();
        },
      },
      {
        label: 'Landscape (Terrain Sculpt)',
        checked: isBrush,
        disabled: !hasTerrain,
        tooltip: hasTerrain ? 'Bật / tắt cọ điêu khắc địa hình' : 'Sắp có (chưa có Terrain trong World)',
        action: () => this.ui.toggleTerrainBrushMode(),
      },
      { sep: true },
      { label: 'Foliage Paint', disabled: true, tooltip: 'Sắp có' },
      { label: 'Mesh Paint', disabled: true, tooltip: 'Sắp có' },
      { label: 'Modeling', disabled: true, tooltip: 'Sắp có' },
    ];
  }

  _buildSettingsItems() {
    const snap = this.ui.viewport.getSnapConfig?.() || {};
    const colOn = this.ui.viewport.getCollisionVisible();
    return [
      {
        label: 'Grid Snap',
        checked: snap.gridEnabled,
        action: () => this.ui.viewportUI?.toggleGridSnap(),
      },
      {
        label: 'Rotation Snap',
        checked: snap.rotEnabled,
        action: () => this.ui.viewportUI?.toggleRotSnap(),
      },
      {
        label: 'Collision Wireframes',
        checked: colOn,
        action: () => this.ui.viewportUI?.toggleCollisionVisible(),
      },
      { sep: true },
      { label: 'Material Manager...', action: () => this.ui.openMaterialManagerModal() },
      { label: 'Prefab Manager...', action: () => this.ui.openPrefabManagerModal() },
      { label: 'Checkpoints...', action: () => this.ui.openCheckpointsModal() },
      { label: 'Export world.json', action: () => this.ui.exportWorldJson() },
      { label: 'Export Open World .zip', disabled: !this.ui.worldState.isOpenWorld, action: () => this.ui.exportWorldZip() },
      { label: 'Export Project Package (.tbeat)...', action: () => this.ui.exportWorldTbeatPackage() },
      { label: 'Import Project Package (.tbeat / .zip)...', action: () => { if (this.ui.el.inputImportTbeat) { this.ui.el.inputImportTbeat.value = ''; this.ui.el.inputImportTbeat.click(); } } },
      { label: 'Relink Missing Assets...', action: () => this.ui.openRelinkMissingAssetsModal() },
      { label: 'Export Project Package (.zip)', action: () => this.ui.exportWorldProjectPackage() },
      { sep: true },
      { label: 'Reset Layout', action: () => this.ui.layoutManager?.resetLayout() },
      { label: 'Editor Preferences...', disabled: true, tooltip: 'Sắp có' },
      { label: 'Project Settings...', disabled: true, tooltip: 'Sắp có' },
    ];
  }

  snapSelectionToFloor() {
    const ws = this.ui.worldState;
    const sel = ws.getSelection();
    if (sel.length === 0) {
      this.ui.showToast('Hãy chọn ít nhất 1 Object để Snap xuống sàn.', true);
      return;
    }

    const hasSurface =
      ws.getTerrains().length > 0 ||
      zoneHasGroundOrTerrain(
        {
          objects: ws.getObjects(),
          terrains: ws.getTerrains(),
        },
        ws.getActiveZoneId()
      );
    if (hasSurface) {
      this.ui.commandManager.execute(new SnapToTerrainCommand({ objectIds: sel }));
      this.ui.showToast(`Đã đặt ${sel.length} Object lên mặt Terrain/Ground.`);
      return;
    }

    const updates = sel
      .map((id) => ws.getObject(id))
      .filter(Boolean)
      .map((obj) => ({
        objectId: obj.objectId,
        patch: {
          transform: {
            ...obj.transform,
            position: [obj.transform.position[0], 0, obj.transform.position[2]],
          },
        },
      }));
    if (updates.length > 0) {
      this.ui.commandManager.execute(
        new UpdateObjectsBatchCommand({ updates, label: 'Snap to Floor (Y=0)' })
      );
      this.ui.showToast(`Đã đặt ${updates.length} Object xuống sàn (Y = 0).`);
    }
  }

  toggleSelectionVisibility() {
    const ws = this.ui.worldState;
    const sel = ws.getSelection();
    if (sel.length === 0) return;
    const objs = sel.map((id) => ws.getObject(id)).filter(Boolean);
    const nextVis = objs.some((o) => !o.visible);
    if (objs.length === 1) {
      this.ui.commandManager.execute(
        new UpdateObjectCommand({
          objectId: objs[0].objectId,
          patch: { visible: nextVis },
        })
      );
    } else if (objs.length > 1) {
      this.ui.commandManager.execute(
        new UpdateObjectsBatchCommand({
          updates: objs.map((o) => ({
            objectId: o.objectId,
            patch: { visible: nextVis },
          })),
          label: 'Toggle Visibility',
        })
      );
    }
  }

  confirmNewWorld() {
    this.ui.openModal({
      title: 'Tạo World mới?',
      bodyHtml:
        'Toàn bộ Object, Zone và lịch sử Undo chưa xuất file sẽ được đặt lại về World trống (giữ Starter Asset Pack). Tiếp tục?',
      actions: [
        {
          label: 'Tạo World mới',
          className: 'danger',
          onClick: () => {
            this.ui.closeModal();
            this.ui.aiPreview?.clear();
            this.ui.worldState.replaceWorldData(null, { resetToDefaultAssets: true });
            this.ui.loadStarterAssetPack({ markCleanIfPristine: true });
            this.ui.commandManager.clearHistory({ markClean: true });
            this.ui.showToast('Đã khởi tạo World mới.');
          },
        },
        { label: 'Hủy', onClick: () => this.ui.closeModal() },
      ],
    });
  }

  openShortcutsModal() {
    const rows = [
      ['Q / W / E / R', 'Chuyển công cụ: Select / Move / Rotate / Scale'],
      ['Space', 'Xoay vòng chế độ Gizmo (Move → Rotate → Scale)'],
      ['Alt + Chuột trái', 'Xoay camera quanh tâm (UE5 Orbit)'],
      ['Chuột giữa kéo', 'Trượt camera (Pan)'],
      ['Giữ Chuột phải + WASD/QE', 'Bay tự do trong Viewport (FPS Fly)'],
      ['Chuột phải + Cuộn chuột', 'Tăng / giảm tốc độ bay Camera (1–8)'],
      ['F', 'Focus camera vào Object đang chọn'],
      ['End', 'Snap Object đang chọn xuống mặt Terrain / Y = 0'],
      ['G', 'Bật / tắt Game View (ẩn lưới & gizmo)'],
      ['F2', 'Đổi tên nhanh Object trong World Outliner'],
      ['F11', 'Phóng to / thu gọn Viewport'],
      ['Ctrl + Space', 'Mở / đóng Content Drawer'],
      ['Ctrl + D / Ctrl+C / Ctrl+V', 'Nhân bản / Sao chép / Dán Object'],
      ['Ctrl + Z / Ctrl + Y', 'Hoàn tác / Làm lại'],
      ['Ctrl + S / Ctrl + A / Esc', 'Lưu Project / Chọn tất cả / Bỏ chọn'],
    ];

    this.ui.openModal({
      title: 'Phím tắt chuẩn Unreal Engine — T-BEAT STUDIO',
      bodyHtml: `<table class="shortcuts-table">${rows
        .map(([k, desc]) => `<tr><td>${this.ui._escape(k)}</td><td>${this.ui._escape(desc)}</td></tr>`)
        .join('')}</table>`,
      actions: [{ label: 'Đóng', className: 'primary', onClick: () => this.ui.closeModal() }],
    });
  }

  openAboutModal() {
    this.ui.openModal({
      title: 'T-BEAT STUDIO — World Editor & AI Builder',
      bodyHtml: `
        <div><strong>Phiên bản:</strong> Phase 1–5 + UE5 Layout</div>
        <div style="margin-top:6px;">Kiến trúc <strong>WorldState</strong> bất biến • mọi thao tác qua <strong>CommandManager</strong> • Preview & Apply <strong>AI Build Plan</strong> dạng Transaction 1-Undo.</div>
      `,
      actions: [{ label: 'Đóng', className: 'primary', onClick: () => this.ui.closeModal() }],
    });
  }
}
