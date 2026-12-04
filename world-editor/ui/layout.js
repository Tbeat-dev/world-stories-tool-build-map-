/**
 * UE5 Layout Manager
 * Manages panel proportions, draggable vertical/horizontal splitters,
 * Maximize Viewport (F11), responsive <1100px Outliner/Details tab switching,
 * and localStorage persistence + Reset Layout.
 */

import { DockManager } from './dockManager.js';

const LAYOUT_STORAGE_KEY = 'tbeat_ue5_layout_v1';

export const DEFAULT_LAYOUT = {
  aiWidth: 320,
  rightWidth: 340,
  outlinerPct: 40,
  bottomHeight: 240,
  bottomCollapsed: false,
  maximized: false,
};

export class LayoutManager {
  constructor({ ui }) {
    this.ui = ui;
    this.state = { ...DEFAULT_LAYOUT };
    this._mobilePane = 'outliner';
    this.dockManager = null;
  }

  init() {
    this.el = {
      appShell: document.getElementById('app-shell'),
      workspace: document.getElementById('workspace'),
      panelAiBuilder: document.getElementById('panel-ai-builder'),
      splitterAi: document.getElementById('splitter-ai'),
      rightColumn: document.getElementById('right-column'),
      splitterRight: document.getElementById('splitter-right'),
      splitterRightH: document.getElementById('splitter-right-h'),
      splitterBottom: document.getElementById('splitter-bottom'),
      bottomDock: document.getElementById('bottom-dock'),
      rightMobileTabs: document.getElementById('right-mobile-tabs'),
    };

    this._load();

    if (this.el.appShell) {
      this.el.appShell.classList.add('dockview-active');
    }
    this.dockManager = new DockManager({ ui: this.ui, layoutManager: this });
    const dockOk = this.dockManager.init();
    if (!dockOk && this.el.appShell) {
      this.el.appShell.classList.remove('dockview-active');
    }

    this._apply();
    this._bindSplitters();
    this._bindMobileTabs();
  }

  _load() {
    try {
      const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Number.isFinite(parsed.aiWidth)) {
        this.state.aiWidth = Math.min(480, Math.max(260, parsed.aiWidth));
      }
      if (Number.isFinite(parsed.rightWidth)) {
        this.state.rightWidth = Math.min(520, Math.max(280, parsed.rightWidth));
      }
      if (Number.isFinite(parsed.outlinerPct)) {
        this.state.outlinerPct = Math.min(75, Math.max(22, parsed.outlinerPct));
      }
      if (Number.isFinite(parsed.bottomHeight)) {
        this.state.bottomHeight = Math.min(420, Math.max(120, parsed.bottomHeight));
      }
      if (typeof parsed.bottomCollapsed === 'boolean') {
        this.state.bottomCollapsed = parsed.bottomCollapsed;
      }
    } catch {
      // Ignore invalid localStorage payload
    }
  }

  _save() {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage quota errors
    }
  }

  _apply() {
    const { appShell, workspace, rightColumn, bottomDock } = this.el;
    if (workspace) {
      workspace.style.setProperty('--ai-width', `${this.state.aiWidth}px`);
      workspace.style.setProperty('--right-width', `${this.state.rightWidth}px`);
    }
    if (rightColumn) {
      const top = Math.round(this.state.outlinerPct);
      const bottom = Math.max(20, 100 - top);
      rightColumn.style.setProperty('--outliner-ratio', `${top}fr`);
      rightColumn.style.setProperty('--details-ratio', `${bottom}fr`);
    }
    if (appShell) {
      appShell.style.setProperty('--bottom-height', `${this.state.bottomHeight}px`);
      appShell.classList.toggle('bottom-collapsed', Boolean(this.state.bottomCollapsed));
      appShell.classList.toggle('viewport-maximized', Boolean(this.state.maximized));
    }
    if (bottomDock) {
      bottomDock.classList.toggle('collapsed', Boolean(this.state.bottomCollapsed));
    }
    if (this.ui.el.btnToggleBottom) {
      this.ui.el.btnToggleBottom.textContent = this.state.bottomCollapsed ? '▴' : '▾';
    }
    this.dockManager?.syncFromLayoutState();
  }

  resetLayout() {
    this.state = { ...DEFAULT_LAYOUT };
    this._save();
    this.dockManager?.resetLayout();
    this._apply();
    this.ui.el.workspace?.classList.remove('right-collapsed');
    this.ui.el.panelInspector?.classList.remove('collapsed');
    this.ui.el.panelHierarchy?.classList.remove('collapsed');
    this.ui.setAiPanelOpen?.(false);
    this.ui.openBottomTab('assets');
    setTimeout(() => this.ui.viewport.resize(), 20);
    this.ui.showToast('Đã khôi phục bố cục mặc định (UE5 Layout).');
  }

  setBottomCollapsed(collapsed) {
    this.state.bottomCollapsed = Boolean(collapsed);
    this._save();
    this._apply();
    setTimeout(() => this.ui.viewport.resize(), 20);
  }

  toggleMaximizeViewport(force = null) {
    const next = force === null ? !this.state.maximized : Boolean(force);
    this.state.maximized = next;
    this._apply();
    if (this.ui.el.btnFullscreenViewport) {
      this.ui.el.btnFullscreenViewport.classList.toggle('active-toggle', next);
    }
    setTimeout(() => this.ui.viewport.resize(), 20);
    return next;
  }

  isMaximized() {
    return Boolean(this.state.maximized);
  }

  setMobileRightPane(pane) {
    this._mobilePane = pane === 'details' ? 'details' : 'outliner';
    if (this.el.rightColumn) {
      this.el.rightColumn.dataset.mobilePane = this._mobilePane;
    }
    document.querySelectorAll('#right-mobile-tabs .mobile-tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mobilePane === this._mobilePane);
    });
    setTimeout(() => this.ui.viewport.resize(), 20);
  }

  _bindMobileTabs() {
    this.setMobileRightPane('outliner');
    document.querySelectorAll('#right-mobile-tabs .mobile-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setMobileRightPane(btn.dataset.mobilePane);
      });
    });
  }

  _bindSplitters() {
    const attach = (splitter, onMove) => {
      if (!splitter) return;
      splitter.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        splitter.classList.add('dragging');
        const move = (ev) => onMove(ev);
        const up = () => {
          splitter.classList.remove('dragging');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          this._save();
          this.ui.viewport.resize();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      });
    };

    attach(this.el.splitterAi, (e) => {
      const rect = this.el.workspace.getBoundingClientRect();
      const width = Math.min(480, Math.max(260, Math.round(e.clientX - rect.left)));
      this.state.aiWidth = width;
      this.el.workspace.style.setProperty('--ai-width', `${width}px`);
    });

    attach(this.el.splitterRight, (e) => {
      const rect = this.el.workspace.getBoundingClientRect();
      const width = Math.min(520, Math.max(280, Math.round(rect.right - e.clientX)));
      this.state.rightWidth = width;
      this.el.workspace.style.setProperty('--right-width', `${width}px`);
    });

    attach(this.el.splitterRightH, (e) => {
      const rect = this.el.rightColumn.getBoundingClientRect();
      if (rect.height <= 0) return;
      const pct = Math.min(
        75,
        Math.max(22, Math.round(((e.clientY - rect.top) / rect.height) * 100))
      );
      this.state.outlinerPct = pct;
      this.el.rightColumn.style.setProperty('--outliner-ratio', `${pct}fr`);
      this.el.rightColumn.style.setProperty('--details-ratio', `${100 - pct}fr`);
    });

    attach(this.el.splitterBottom, (e) => {
      const shellRect = this.el.appShell.getBoundingClientRect();
      const statusH = 25;
      const rawH = Math.round(shellRect.bottom - statusH - e.clientY);
      const height = Math.min(420, Math.max(120, rawH));
      this.state.bottomHeight = height;
      this.state.bottomCollapsed = false;
      this._apply();
    });
  }
}
