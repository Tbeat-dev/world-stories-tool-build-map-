/**
 * Dockview Windowing & Layout Persistence Controller
 * Wraps dockview-core to provide Unreal Engine 5-style dockable, splittable,
 * floating (in-page windows), and popout (multi-window) panels while preserving
 * all canonical T-BEAT STUDIO DOM IDs and zero-data-mutation invariants.
 */

import { createDockview, themeAbyss } from 'dockview-core';

export const DOCKVIEW_STORAGE_KEY = 'tbeat_dockview_layout_v1';

export const DOCK_PANEL_DEFS = {
  viewport: {
    id: 'viewport',
    title: 'Viewport',
    domId: 'panel-viewport',
    canFloat: false,
    canPopout: false,
    closable: false,
    minWidth: 320,
    minHeight: 180,
  },
  outliner: {
    id: 'outliner',
    title: 'World Outliner',
    domId: 'panel-hierarchy',
    canFloat: true,
    canPopout: true,
    closable: false,
    minWidth: 230,
    minHeight: 120,
  },
  inspector: {
    id: 'inspector',
    title: 'Details',
    domId: 'panel-inspector',
    canFloat: true,
    canPopout: true,
    closable: false,
    minWidth: 230,
    minHeight: 150,
  },
  'ai-builder': {
    id: 'ai-builder',
    title: 'AI World Builder',
    domId: 'panel-ai-builder',
    canFloat: true,
    canPopout: true,
    closable: true,
    minWidth: 260,
    minHeight: 220,
  },
  bottom: {
    id: 'bottom',
    title: 'Content Browser & Logs',
    domId: 'bottom-dock',
    canFloat: true,
    canPopout: true,
    closable: false,
    minWidth: 260,
    minHeight: 34,
  },
};

function createDockActionBtn(symbol, actionName, title, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dv-tbeat-action-btn';
  btn.dataset.dockAction = actionName;
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.textContent = symbol;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return btn;
}

export class DockManager {
  constructor({ ui, layoutManager }) {
    this.ui = ui;
    this.layoutManager = layoutManager;
    this.api = null;
    this.hostEl = null;
    this.stagingEl = null;
    this._saveTimer = null;
    this._restoring = false;
  }

  init() {
    this.hostEl = document.getElementById('dock-workbench');
    this.stagingEl = document.getElementById('dock-staging');
    if (!this.hostEl) return false;

    const manager = this;
    this.api = createDockview(this.hostEl, {
      theme: themeAbyss,
      floatingGroupBounds: 'boundedWithinViewport',
      disableAutoResizing: false,
      defaultRenderer: 'onlyWhenVisible',
      createComponent(options) {
        const el = document.createElement('div');
        el.className = 'dv-tbeat-panel-host';
        let mountedDom = null;
        let panelId = options.id;
        return {
          element: el,
          init(params) {
            panelId = params?.id || options.id;
            const domId = params?.domId || DOCK_PANEL_DEFS[panelId]?.domId;
            if (domId) {
              mountedDom = document.getElementById(domId);
              if (mountedDom) {
                mountedDom.hidden = false;
                el.appendChild(mountedDom);
              }
            }
          },
          dispose() {
            if (mountedDom && manager.stagingEl && !manager.stagingEl.contains(mountedDom)) {
              if (panelId === 'ai-builder') mountedDom.hidden = true;
              manager.stagingEl.appendChild(mountedDom);
            }
            if (panelId === 'ai-builder' && manager.ui) {
              manager.ui.aiPanelOpen = false;
              manager.ui.el.btnOpenAiBuilder?.classList.remove('active-toggle');
            }
          },
        };
      },
      createRightHeaderActionComponent(group) {
        const bar = document.createElement('div');
        bar.className = 'dv-tbeat-header-actions';

        const refresh = () => {
          bar.innerHTML = '';
          const active = group.activePanel;
          const pId = active?.id || '';
          const def = DOCK_PANEL_DEFS[pId];
          const locType = group.api?.location?.type || 'grid';
          if (!def) return;

          if (pId === 'viewport') {
            bar.appendChild(
              createDockActionBtn('⛶', 'maximize', 'Phóng to / Thu nhỏ Viewport (F11)', () => {
                manager.layoutManager?.toggleMaximizeViewport();
              })
            );
            return;
          }

          if (locType === 'floating' || locType === 'popout') {
            bar.appendChild(
              createDockActionBtn('⊡', 'dock', 'Gắn lại vào khung chính (Dock)', () => {
                manager.dockPanel(pId);
              })
            );
          }

          if (def.canFloat && locType !== 'floating') {
            bar.appendChild(
              createDockActionBtn('⧉', 'float', 'Tách cửa sổ nổi (Floating)', () => {
                manager.floatPanel(pId);
              })
            );
          }

          if (def.canPopout && locType !== 'popout') {
            bar.appendChild(
              createDockActionBtn('⬈', 'popout', 'Mở ra cửa sổ trình duyệt riêng (Popout)', () => {
                manager.popoutPanel(pId);
              })
            );
          }
        };

        const d1 = group.api.onDidActivePanelChange(refresh);
        const d2 = group.api.onDidLocationChange(refresh);
        return {
          element: bar,
          init() {
            refresh();
          },
          dispose() {
            d1?.dispose?.();
            d2?.dispose?.();
          },
        };
      },
      getTabContextMenuItems(params) {
        const pId = params?.panel?.id;
        const def = DOCK_PANEL_DEFS[pId];
        if (!def) return [];
        const items = [];
        if (def.canFloat) items.push('float');
        if (def.canPopout) items.push('popout');
        items.push('maximize');
        if (def.closable) items.push('separator', 'close');
        return items;
      },
    });

    this.api.onDidLayoutChange(() => {
      if (!this._restoring) {
        clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
          this.saveLayout();
          this.ui?.viewport?.resize?.();
        }, 60);
      }
      this.ui?.viewport?.resize?.();
    });

    this.api.onDidAddPopoutGroup((popoutGroup) => {
      this._syncPopoutStyles(popoutGroup.window);
      setTimeout(() => this.ui?.viewport?.resize?.(), 30);
    });

    this.api.onDidRemovePopoutGroup(() => {
      setTimeout(() => this.ui?.viewport?.resize?.(), 30);
    });

    if (!this.restoreLayout()) {
      this.buildDefaultLayout();
    }
    return true;
  }

  _syncPopoutStyles(targetWin) {
    if (!targetWin || !targetWin.document || !targetWin.document.head) return;
    try {
      const targetDoc = targetWin.document;
      for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        const clone = targetDoc.createElement('link');
        clone.rel = 'stylesheet';
        clone.href = link.href;
        targetDoc.head.appendChild(clone);
      }
      for (const styleEl of document.querySelectorAll('head > style')) {
        const clone = targetDoc.createElement('style');
        clone.textContent = styleEl.textContent || '';
        targetDoc.head.appendChild(clone);
      }
      targetDoc.title = 'T-BEAT STUDIO — Popout Panel';
    } catch {
      // Ignore cross-window access issues if closed early
    }
  }

  _stageAllPanels() {
    if (!this.stagingEl) return;
    for (const def of Object.values(DOCK_PANEL_DEFS)) {
      const dom = document.getElementById(def.domId);
      if (dom && !this.stagingEl.contains(dom)) {
        this.stagingEl.appendChild(dom);
      }
    }
  }

  _applyPanelConstraints() {
    if (!this.api) return;
    for (const def of Object.values(DOCK_PANEL_DEFS)) {
      const panel = this.api.getPanel(def.id);
      if (!panel) continue;
      panel.api?.setConstraints?.({
        minimumWidth: def.minWidth,
        minimumHeight: def.minHeight,
      });
    }
  }

  buildDefaultLayout() {
    if (!this.api) return;
    this._restoring = true;
    try {
      this._stageAllPanels();
      this.api.clear();

      const vp = this.api.addPanel({
        id: 'viewport',
        title: 'Viewport',
        component: 'tbeatPanel',
        params: { id: 'viewport', domId: 'panel-viewport' },
        minimumWidth: DOCK_PANEL_DEFS.viewport.minWidth,
        minimumHeight: DOCK_PANEL_DEFS.viewport.minHeight,
      });

      const outliner = this.api.addPanel({
        id: 'outliner',
        title: 'World Outliner',
        component: 'tbeatPanel',
        params: { id: 'outliner', domId: 'panel-hierarchy' },
        position: { referencePanel: vp, direction: 'right' },
        minimumWidth: DOCK_PANEL_DEFS.outliner.minWidth,
        minimumHeight: DOCK_PANEL_DEFS.outliner.minHeight,
        initialWidth: 320,
      });

      this.api.addPanel({
        id: 'bottom',
        title: 'Content Browser & Logs',
        component: 'tbeatPanel',
        params: { id: 'bottom', domId: 'bottom-dock' },
        position: { referencePanel: vp, direction: 'below' },
        minimumWidth: DOCK_PANEL_DEFS.bottom.minWidth,
        minimumHeight: DOCK_PANEL_DEFS.bottom.minHeight,
        initialHeight: 240,
      });

      this.api.addPanel({
        id: 'inspector',
        title: 'Details',
        component: 'tbeatPanel',
        params: { id: 'inspector', domId: 'panel-inspector' },
        position: { referencePanel: outliner, direction: 'below' },
        minimumWidth: DOCK_PANEL_DEFS.inspector.minWidth,
        minimumHeight: DOCK_PANEL_DEFS.inspector.minHeight,
      });

      vp.api.setActive();
      const rect = this.hostEl?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        this.api.layout(Math.round(rect.width), Math.round(rect.height), true);
      }
      this.syncFromLayoutState();
    } finally {
      this._restoring = false;
      this.ui?.viewport?.resize?.();
    }
  }

  syncFromLayoutState() {
    if (!this.api || !this.layoutManager) return;
    this._applyPanelConstraints();
    const state = this.layoutManager.state;
    const rect = this.hostEl?.getBoundingClientRect();
    const totalW = Math.round(rect?.width || this.hostEl?.clientWidth || window.innerWidth || 1280);
    const totalH = Math.round(rect?.height || this.hostEl?.clientHeight || Math.max(400, (window.innerHeight || 720) - 96));
    if (totalW > 0 && totalH > 0 && (this.api.width !== totalW || this.api.height !== totalH)) {
      this.api.layout(totalW, totalH, true);
    }

    const outlinerPanel = this.api.getPanel('outliner');
    const inspectorPanel = this.api.getPanel('inspector');
    const bottomPanel = this.api.getPanel('bottom');
    const viewportPanel = this.api.getPanel('viewport');
    const aiPanel = this.api.getPanel('ai-builder');

    const aiInGrid = Boolean(aiPanel?.group && aiPanel.group.api.location?.type === 'grid');
    let safeRightW = Math.min(state.rightWidth || 320, Math.round(totalW * (aiInGrid ? 0.28 : 0.4)));
    safeRightW = Math.max(240, safeRightW);
    let safeAiW = Math.min(state.aiWidth || 300, Math.round(totalW * 0.26));
    safeAiW = Math.max(260, safeAiW);
    if (aiInGrid && totalW >= 820 && safeAiW + safeRightW > totalW - 340) {
      const availSide = totalW - 340;
      safeRightW = Math.max(240, Math.round(availSide * 0.48));
      safeAiW = Math.max(260, availSide - safeRightW);
    }

    const bottomH = state.bottomCollapsed
      ? 34
      : Math.min(state.bottomHeight || 240, Math.round(totalH * 0.45));

    if (aiInGrid) {
      aiPanel.group.api.setSize({ width: safeAiW });
    }
    if (outlinerPanel?.group && outlinerPanel.group.api.location?.type === 'grid') {
      outlinerPanel.group.api.setSize({ width: safeRightW });
    }
    if (inspectorPanel?.group && inspectorPanel.group.api.location?.type === 'grid') {
      inspectorPanel.group.api.setSize({ width: safeRightW });
    }
    if (outlinerPanel?.group && inspectorPanel?.group && outlinerPanel.group !== inspectorPanel.group) {
      const outlinerH = Math.max(120, Math.round((totalH * (state.outlinerPct || 40)) / 100));
      outlinerPanel.group.api.setSize({ height: outlinerH });
    }
    if (bottomPanel?.group && bottomPanel.group.api.location?.type === 'grid') {
      bottomPanel.group.api.setSize({ height: bottomH });
    }
    if (viewportPanel) {
      if (state.maximized) {
        if (!this.api.hasMaximizedGroup()) {
          this.api.maximizeGroup(viewportPanel);
        }
      } else if (this.api.hasMaximizedGroup()) {
        this.api.exitMaximizedGroup();
      }
    }
    setTimeout(() => this.ui?.viewport?.resize?.(), 15);
  }

  ensurePanelOpen(panelId) {
    if (!this.api) return null;
    const existing = this.api.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
      this.syncFromLayoutState();
      return existing;
    }
    const def = DOCK_PANEL_DEFS[panelId];
    if (!def) return null;

    const vp = this.api.getPanel('viewport');
    let position;
    if (panelId === 'ai-builder') {
      position = vp ? { referencePanel: vp, direction: 'left' } : { direction: 'left' };
    } else if (panelId === 'outliner') {
      position = vp ? { referencePanel: vp, direction: 'right' } : { direction: 'right' };
    } else if (panelId === 'inspector') {
      const outliner = this.api.getPanel('outliner');
      position = outliner
        ? { referencePanel: outliner, direction: 'below' }
        : vp
        ? { referencePanel: vp, direction: 'right' }
        : { direction: 'right' };
    } else if (panelId === 'bottom') {
      position = vp ? { referencePanel: vp, direction: 'below' } : { direction: 'below' };
    }

    const panel = this.api.addPanel({
      id: def.id,
      title: def.title,
      component: 'tbeatPanel',
      params: { id: def.id, domId: def.domId },
      position,
      minimumWidth: def.minWidth,
      minimumHeight: def.minHeight,
      initialWidth: panelId === 'ai-builder' ? Math.min(this.layoutManager?.state?.aiWidth || 300, 320) : undefined,
    });
    this.syncFromLayoutState();
    setTimeout(() => this.ui?.viewport?.resize?.(), 20);
    return panel;
  }

  closePanel(panelId) {
    if (!this.api) return false;
    const panel = this.api.getPanel(panelId);
    if (!panel) return false;
    this.api.removePanel(panel);
    this.syncFromLayoutState();
    setTimeout(() => this.ui?.viewport?.resize?.(), 20);
    return true;
  }

  setAiPanelOpen(open) {
    if (!this.api) return false;
    if (open) {
      this.ensurePanelOpen('ai-builder');
      return true;
    }
    this.closePanel('ai-builder');
    return false;
  }

  floatPanel(panelId, bounds = null) {
    if (!this.api) return null;
    const def = DOCK_PANEL_DEFS[panelId];
    if (!def || !def.canFloat) return null;
    const panel = this.ensurePanelOpen(panelId);
    if (!panel) return null;
    if (panel.group?.api?.location?.type === 'floating') {
      panel.api.setActive();
      return panel;
    }
    const rect = this.hostEl?.getBoundingClientRect() || { width: 1200, height: 640 };
    const defaultW = panelId === 'bottom' ? Math.min(720, Math.round(rect.width * 0.65)) : 360;
    const defaultH = panelId === 'bottom' ? 280 : Math.min(480, Math.round(rect.height * 0.78));
    const opts = bounds || {
      x: Math.max(24, Math.round((rect.width - defaultW) * 0.5)),
      y: Math.max(24, Math.round((rect.height - defaultH) * 0.35)),
      width: defaultW,
      height: defaultH,
    };
    this.api.addFloatingGroup(panel, opts);
    const fg = this.api.component?._floatingGroupService?.floatingGroups?.find(
      (entry) => entry.group === panel.group || entry.gridview?.element?.contains(panel.group?.element)
    );
    if (fg) {
      fg.overlay.setBounds({
        left: opts.x,
        top: opts.y,
        width: opts.width || defaultW,
        height: opts.height || defaultH,
      });
      const gvRect = fg.gridview.element.getBoundingClientRect();
      const targetW = Math.round(gvRect.width || opts.width || defaultW);
      const targetH = Math.round(gvRect.height || Math.max(120, (opts.height || defaultH) - 24));
      if (targetW > 0 && targetH > 0) {
        fg.gridview.layout(targetW, targetH);
      }
    }
    panel.api.setActive();
    this.saveLayout();
    setTimeout(() => this.ui?.viewport?.resize?.(), 20);
    return panel;
  }

  async popoutPanel(panelId, { popoutUrl = null } = {}) {
    if (!this.api) return false;
    const def = DOCK_PANEL_DEFS[panelId];
    if (!def || !def.canPopout) return false;
    const panel = this.ensurePanelOpen(panelId);
    if (!panel) return false;
    try {
      const ok = await this.api.addPopoutGroup(panel, {
        position: { width: 440, height: 560, left: 120, top: 90 },
        ...(popoutUrl ? { popoutUrl } : {}),
      });
      if (!ok) {
        this.ui?.showToast?.(
          'Trình duyệt đã chặn cửa sổ Popout — vui lòng cho phép Pop-up hoặc dùng chế độ Floating.',
          true
        );
      }
      setTimeout(() => this.ui?.viewport?.resize?.(), 20);
      return Boolean(ok);
    } catch (err) {
      this.ui?.showToast?.(`Không mở được Popout: ${err?.message || err}`, true);
      return false;
    }
  }

  dockPanel(panelId) {
    if (!this.api) return false;
    const panel = this.api.getPanel(panelId);
    if (!panel) return false;
    const loc = panel.group?.api?.location?.type;
    if (loc === 'grid') {
      panel.api.setActive();
      return true;
    }
    const vp = this.api.getPanel('viewport');
    const outliner = this.api.getPanel('outliner');
    let targetGroup = null;
    let direction = 'right';
    if (panelId === 'ai-builder') {
      targetGroup = vp?.group;
      direction = 'left';
    } else if (panelId === 'bottom') {
      targetGroup = vp?.group;
      direction = 'below';
    } else if (panelId === 'inspector') {
      if (outliner && outliner.group?.api?.location?.type === 'grid') {
        targetGroup = outliner.group;
        direction = 'below';
      } else {
        targetGroup = vp?.group;
        direction = 'right';
      }
    } else if (panelId === 'outliner') {
      targetGroup = vp?.group;
      direction = 'right';
    }

    if (targetGroup) {
      panel.api.moveTo({ group: targetGroup, position: direction });
      if (panelId === 'bottom') {
        panel.group?.api?.setSize({ height: this.layoutManager?.state?.bottomHeight || 240 });
      } else if (panelId === 'ai-builder') {
        panel.group?.api?.setSize({ width: this.layoutManager?.state?.aiWidth || 320 });
      } else {
        panel.group?.api?.setSize({ width: this.layoutManager?.state?.rightWidth || 340 });
      }
      panel.api.setActive();
      this.saveLayout();
      setTimeout(() => this.ui?.viewport?.resize?.(), 20);
      return true;
    }
    return false;
  }

  dockAllPanels() {
    if (!this.api) return 0;
    let count = 0;
    for (const pId of ['outliner', 'inspector', 'bottom', 'ai-builder']) {
      const p = this.api.getPanel(pId);
      const loc = p?.group?.api?.location?.type;
      if (loc === 'floating' || loc === 'popout') {
        if (this.dockPanel(pId)) count += 1;
      }
    }
    return count;
  }

  getPanelPlacement(panelId) {
    const p = this.api?.getPanel(panelId);
    if (!p) return 'closed';
    return p.group?.api?.location?.type || 'grid';
  }

  saveLayout() {
    if (!this.api) return;
    try {
      const json = this.api.toJSON();
      localStorage.setItem(DOCKVIEW_STORAGE_KEY, JSON.stringify(json));
    } catch {
      // Ignore storage quota errors
    }
  }

  restoreLayout() {
    if (!this.api) return false;
    try {
      const raw = localStorage.getItem(DOCKVIEW_STORAGE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      const panels = data?.panels || {};
      if (!panels.viewport || !panels.outliner || !panels.inspector || !panels.bottom) {
        return false;
      }
      this._restoring = true;
      this._stageAllPanels();
      this.api.fromJSON(data);
      this._applyPanelConstraints();
      const outlinerW = this.api.getPanel('outliner')?.group?.api?.width;
      const inspectorW = this.api.getPanel('inspector')?.group?.api?.width;
      if ((typeof outlinerW === 'number' && outlinerW < 200) || (typeof inspectorW === 'number' && inspectorW < 200)) {
        this.syncFromLayoutState();
      }
      const aiActive = Boolean(this.api.getPanel('ai-builder'));
      if (this.ui) {
        this.ui.aiPanelOpen = aiActive;
        this.ui.el.btnOpenAiBuilder?.classList.toggle('active-toggle', aiActive);
      }
      setTimeout(() => this.ui?.viewport?.resize?.(), 20);
      return true;
    } catch {
      return false;
    } finally {
      this._restoring = false;
    }
  }

  resetLayout() {
    try {
      localStorage.removeItem(DOCKVIEW_STORAGE_KEY);
    } catch {
      // Ignore
    }
    if (this.ui) {
      this.ui.aiPanelOpen = false;
      this.ui.el.btnOpenAiBuilder?.classList.remove('active-toggle');
    }
    this.buildDefaultLayout();
  }
}
