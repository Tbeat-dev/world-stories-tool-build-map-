/**
 * UE5 Viewport Toolbar & Drop-Surface Controller
 * Manages camera presets (Perspective / Ortho Top/Front/Right/Left/Back/Bottom),
 * Shading mode (Lit / Unlit / Wireframe), Show Flags (Grid/Axes/Collision/Bounds/Helpers/Game View),
 * Gizmo World/Local toggle, Grid/Rotation/Scale snapping, Camera Speed (1-8),
 * Stats Overlay chip, Empty Viewport Hint, and Content Browser -> Viewport Drag & Drop.
 */

import { CreateObjectCommand, UpdateObjectCommand } from '../commands.js';
import { ICONS } from '../strings.js';

export class ViewportUIController {
  constructor({ ui }) {
    this.ui = ui;
    this.statsVisible = false;
    this.gameView = false;
    this.boundsVisible = true;
    this.helpersVisible = true;
  }

  init() {
    this.el = {
      dropSurface: document.getElementById('viewport-drop-surface'),
      btnOptions: document.getElementById('btn-vp-options'),
      menuOptions: document.getElementById('menu-vp-options'),
      btnCamera: document.getElementById('btn-vp-camera'),
      menuCamera: document.getElementById('menu-vp-camera'),
      btnLit: document.getElementById('btn-vp-lit'),
      menuLit: document.getElementById('menu-vp-lit'),
      btnShow: document.getElementById('btn-vp-show'),
      menuShow: document.getElementById('menu-vp-show'),

      btnGizmoSpace: document.getElementById('btn-gizmo-space'),
      btnSnapGrid: document.getElementById('btn-snap-grid'),
      inputSnapGrid: document.getElementById('input-snap-grid'),
      btnSnapRot: document.getElementById('btn-snap-rot'),
      selectSnapRot: document.getElementById('select-snap-rot'),
      btnSnapScale: document.getElementById('btn-snap-scale'),
      selectSnapScale: document.getElementById('select-snap-scale'),
      selectCamSpeed: document.getElementById('select-cam-speed'),
      emptyHint: document.getElementById('viewport-empty-hint'),
    };

    this._bindPopovers();
    this._bindSnapAndSpace();
    this._bindDropSurface();
    this.updateEmptyHint();
    this.syncSnapButtons();
  }

  _bindPopovers() {
    this.el.btnOptions?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.ui.menuBar?.togglePopover(this.el.btnOptions, this.el.menuOptions, () => [
        {
          label: 'Show Stats Overlay',
          shortcut: 'stat fps',
          checked: this.statsVisible,
          action: () => this.toggleStats(),
        },
        {
          label: 'Game View (Hide Grid & Gizmos)',
          shortcut: 'G',
          checked: this.gameView,
          action: () => this.toggleGameView(),
        },
        { sep: true },
        {
          label: 'Focus Selected',
          shortcut: 'F',
          action: () => this.ui.viewport.focusSelection(),
        },
        {
          label: 'Reset Camera to Origin',
          action: () => this.selectCameraPreset('perspective'),
        },
        {
          label: 'Maximize Viewport',
          shortcut: 'F11',
          checked: this.ui.layoutManager?.isMaximized(),
          action: () => this.ui.layoutManager?.toggleMaximizeViewport(),
        },
      ]);
    });

    this.el.btnCamera?.addEventListener('click', (e) => {
      e.stopPropagation();
      const current = this.ui.el.cameraSelect?.value || 'perspective';
      const presets = [
        ['perspective', 'Perspective'],
        ['top', 'Top (Ortho)'],
        ['bottom', 'Bottom (Ortho)'],
        ['left', 'Left (Ortho)'],
        ['right', 'Right (Ortho)'],
        ['front', 'Front (Ortho)'],
        ['back', 'Back (Ortho)'],
      ];
      this.ui.menuBar?.togglePopover(
        this.el.btnCamera,
        this.el.menuCamera,
        () =>
          presets.map(([val, label]) => ({
            label,
            checked: current === val,
            action: () => this.selectCameraPreset(val),
          }))
      );
    });

    this.el.btnLit?.addEventListener('click', (e) => {
      e.stopPropagation();
      const current = this.ui.el.shadingSelect?.value || 'lit';
      const modes = [
        ['lit', 'Lit'],
        ['unlit', 'Unlit'],
        ['wireframe', 'Wireframe'],
      ];
      this.ui.menuBar?.togglePopover(
        this.el.btnLit,
        this.el.menuLit,
        () =>
          modes.map(([val, label]) => ({
            label,
            checked: current === val,
            action: () => this.selectShadingMode(val),
          }))
      );
    });

    this.el.btnShow?.addEventListener('click', (e) => {
      e.stopPropagation();
      const show = this.ui.viewport.getShowState?.() || {
        grid: true,
        axes: true,
        collision: this.ui.viewport.getCollisionVisible(),
        bounds: this.boundsVisible,
        helpers: this.helpersVisible,
      };
      this.ui.menuBar?.togglePopover(this.el.btnShow, this.el.menuShow, () => [
        {
          label: 'Grid',
          checked: show.grid,
          action: () => this.ui.el.btnToggleGrid?.click(),
        },
        {
          label: 'Axes Helper',
          checked: show.axes,
          action: () => this.ui.el.btnToggleAxis?.click(),
        },
        {
          label: 'Collision Wireframes',
          checked: show.collision,
          action: () => this.toggleCollisionVisible(),
        },
        {
          label: 'Zone Bounds',
          checked: this.boundsVisible,
          action: () => {
            this.boundsVisible = !this.boundsVisible;
            this.ui.viewport.setBoundsVisible?.(this.boundsVisible);
          },
        },
        {
          label: 'Light / Spawn / Trigger Helpers',
          checked: this.helpersVisible,
          action: () => {
            this.helpersVisible = !this.helpersVisible;
            this.ui.viewport.setHelpersVisible?.(this.helpersVisible);
          },
        },
        {
          label: 'Brazier Glow (Manual Night)',
          checked: Boolean(this.ui.viewport.getBrazierManualGlow?.()),
          action: () => {
            const cur = Boolean(this.ui.viewport.getBrazierManualGlow?.());
            const next = this.ui.viewport.setBrazierManualGlow?.(!cur);
            this.ui.showToast(`Brazier Glow: ${next ? 'BẬT (thủ công)' : 'AUTO (theo biến night)'}`);
          },
        },
        { sep: true },
        {
          label: 'Game View',
          shortcut: 'G',
          checked: this.gameView,
          action: () => this.toggleGameView(),
        },
      ]);
    });
  }

  _bindSnapAndSpace() {
    this.el.btnGizmoSpace?.addEventListener('click', () => {
      this.toggleGizmoSpace();
    });

    this.el.btnSnapGrid?.addEventListener('click', () => this.toggleGridSnap());
    this.el.inputSnapGrid?.addEventListener('change', () => {
      const val = Math.max(0.1, Number(this.el.inputSnapGrid.value) || 10);
      this.el.inputSnapGrid.value = String(val);
      this.ui.viewport.setSnapConfig?.({ gridStep: val });
    });

    this.el.btnSnapRot?.addEventListener('click', () => this.toggleRotSnap());
    this.el.selectSnapRot?.addEventListener('change', () => {
      const val = Number(this.el.selectSnapRot.value) || 10;
      this.ui.viewport.setSnapConfig?.({ rotStepDeg: val });
    });

    this.el.btnSnapScale?.addEventListener('click', () => this.toggleScaleSnap());
    this.el.selectSnapScale?.addEventListener('change', () => {
      const val = Number(this.el.selectSnapScale.value) || 0.25;
      this.ui.viewport.setSnapConfig?.({ scaleStep: val });
    });

    this.el.selectCamSpeed?.addEventListener('change', () => {
      const speed = Number(this.el.selectCamSpeed.value) || 4;
      this.ui.viewport.setCameraSpeed?.(speed);
    });

    this.ui.viewport.onCameraSpeedChanged = (speed) => {
      if (this.el.selectCamSpeed) {
        this.el.selectCamSpeed.value = String(speed);
      }
    };
  }

  _bindDropSurface() {
    const surface = this.el.dropSurface;
    if (!surface) return;

    surface.addEventListener('dragover', (e) => {
      const hasFile = e.dataTransfer?.types?.includes('Files');
      const hasAsset =
        this.ui._draggedAssetId ||
        e.dataTransfer?.types?.includes('application/x-tbeat-asset');
      if (!hasAsset && !hasFile) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      surface.classList.add('drop-active');
      if (!hasAsset) return;
      const assetId =
        this.ui._draggedAssetId || e.dataTransfer?.getData('application/x-tbeat-asset');
      const asset = assetId && this.ui.worldState.getAsset(assetId);
      if (asset?.type === 'model' || !asset?.type) {
        this.ui.viewport.previewAssetDropAtClientPos?.(assetId, e.clientX, e.clientY);
      }
    });

    surface.addEventListener('dragleave', (e) => {
      if (!surface.contains(e.relatedTarget)) {
        surface.classList.remove('drop-active');
        this.ui.viewport.clearDropGhost?.();
      }
    });

    surface.addEventListener('drop', (e) => {
      const droppedFiles = Array.from(e.dataTransfer?.files || []);
      const zipFile = droppedFiles.find((f) => /\.(zip|tbeat)$/i.test(f.name || ''));
      if (zipFile) {
        e.preventDefault();
        surface.classList.remove('drop-active');
        this.ui.viewport.clearDropGhost?.();
        this.ui._draggedAssetId = null;
        this.ui.openZipOrMapPackage?.(zipFile);
        return;
      }

      const assetId =
        this.ui._draggedAssetId || e.dataTransfer?.getData('application/x-tbeat-asset');
      surface.classList.remove('drop-active');
      this.ui.viewport.clearDropGhost?.();
      this.ui._draggedAssetId = null;
      if (!assetId || !this.ui.worldState.hasAsset(assetId)) return;

      e.preventDefault();
      const asset = this.ui.worldState.getAsset(assetId);
      if (asset?.type === 'audio') {
        const objectId = this.ui.viewport._pickObjectAt?.(e.clientX, e.clientY);
        const object = objectId && this.ui.worldState.getObject(objectId);
        const audioClass = asset.importSettings?.class || 'SFX';
        if (!object || object.type !== 'object') {
          this.ui.showToast('Thả Audio lên một Object trong Viewport để gán.', true);
          return;
        }
        if (audioClass === 'Music') {
          this.ui.showToast('Music được gán ở cấp World/Region, không phát như nguồn 3D.', true);
          return;
        }
        try {
          this.ui.commandManager.execute(new UpdateObjectCommand({ objectId, patch: { audio: { assetId, bus: ['SFX', 'Ambient', 'UI'].includes(audioClass) ? audioClass : 'SFX', class: audioClass, volume: 1, pitch: 1, loop: false, autoplay: false, spatial: true, distanceModel: 'inverse', refDistance: 5, maxDistance: 80, rolloff: 1, cullBeyondMax: true, cone: { inner: 360, outer: 360, outerGain: 0 }, trigger: { mode: 'manual', radius: 0, event: '', cooldown: 0.5, oneShot: true }, randomPitch: 0, randomVolume: 0, priority: 50 } } }));
          this.ui.showToast(`Đã gán ${asset.name} cho ${object.name}.`);
        } catch (error) { this.ui.showToast(error.message, true); }
        return;
      }
      if (asset?.type && asset.type !== 'model') {
        this.ui.showToast('Asset này không thể đặt trong Viewport. Dùng Details hoặc panel Environment để gán.', true);
        return;
      }
      const pos =
        this.ui.viewport.getDropWorldPosition?.(e.clientX, e.clientY) || [0, 0, 0];
      try {
        this.ui.commandManager.execute(
          new CreateObjectCommand({
            assetId,
            transform: { position: pos, rotation: [0, 0, 0], scale: [1, 1, 1] },
          })
        );
        this.ui.menuBar?.recordRecentAsset(assetId);
        const asset = this.ui.worldState.getAsset(assetId);
        this.ui.showToast(`Đã đặt "${asset?.name || assetId}" tại [${pos.join(', ')}].`);
      } catch (err) {
        this.ui.showToast(err.message, true);
      }
    });
  }

  selectCameraPreset(preset) {
    const labels = {
      perspective: 'Perspective',
      top: 'Top',
      bottom: 'Bottom',
      left: 'Left',
      right: 'Right',
      front: 'Front',
      back: 'Back',
    };
    const norm = labels[preset] ? preset : 'perspective';
    if (this.ui.el.cameraSelect) this.ui.el.cameraSelect.value = norm;
    if (this.el.btnCamera) {
      this.el.btnCamera.dataset.tooltip = `Camera View: ${labels[norm]}`;
      this.el.btnCamera.setAttribute('aria-label', `Camera View: ${labels[norm]}`);
      this.el.btnCamera.classList.toggle('active-toggle', norm !== 'perspective');
    }
    this.ui.viewport.setCameraPreset(norm);
  }

  selectShadingMode(mode) {
    const labels = { lit: 'Lit', unlit: 'Unlit', wireframe: 'Wireframe' };
    const norm = labels[mode] ? mode : 'lit';
    if (this.ui.el.shadingSelect) this.ui.el.shadingSelect.value = norm;
    if (this.el.btnLit) {
      this.el.btnLit.dataset.tooltip = `Shading: ${labels[norm]}`;
      this.el.btnLit.setAttribute('aria-label', `Shading: ${labels[norm]}`);
      this.el.btnLit.classList.toggle('active-toggle', norm !== 'lit');
    }
    this.ui.viewport.setShadingMode(norm);
  }

  toggleGizmoSpace(forceSpace = null) {
    const cur = this.ui.viewport.getGizmoSpace?.() || 'world';
    const next = forceSpace || (cur === 'world' ? 'local' : 'world');
    this.ui.viewport.setGizmoSpace?.(next);
    if (this.el.btnGizmoSpace) {
      const label = next === 'local' ? 'Local' : 'World';
      this.el.btnGizmoSpace.innerHTML = next === 'local' ? ICONS.cube : ICONS.globe;
      this.el.btnGizmoSpace.dataset.tooltip = `Gizmo Space: ${label}`;
      this.el.btnGizmoSpace.setAttribute('aria-label', `Gizmo Space: ${label}`);
      this.el.btnGizmoSpace.classList.toggle('active-toggle', next === 'local');
    }
    return next;
  }

  toggleGridSnap() {
    const cur = this.ui.viewport.getSnapConfig?.() || {};
    this.ui.viewport.setSnapConfig?.({ gridEnabled: !cur.gridEnabled });
    this.syncSnapButtons();
  }

  toggleRotSnap() {
    const cur = this.ui.viewport.getSnapConfig?.() || {};
    this.ui.viewport.setSnapConfig?.({ rotEnabled: !cur.rotEnabled });
    this.syncSnapButtons();
  }

  toggleScaleSnap() {
    const cur = this.ui.viewport.getSnapConfig?.() || {};
    this.ui.viewport.setSnapConfig?.({ scaleEnabled: !cur.scaleEnabled });
    this.syncSnapButtons();
  }

  syncSnapButtons() {
    const cfg = this.ui.viewport.getSnapConfig?.() || {};
    this.el.btnSnapGrid?.classList.toggle('active', Boolean(cfg.gridEnabled));
    this.el.btnSnapRot?.classList.toggle('active', Boolean(cfg.rotEnabled));
    this.el.btnSnapScale?.classList.toggle('active', Boolean(cfg.scaleEnabled));
  }

  toggleCollisionVisible() {
    const next = !this.ui.viewport.getCollisionVisible();
    this.ui.viewport.setCollisionVisible(next);
    this.ui.el.btnToggleCollision?.classList.toggle('active-toggle', next);
    this.ui.showToast(`Collision Wireframe: ${next ? 'BẬT' : 'TẮT'}`);
  }

  toggleStats(force = null) {
    this.statsVisible = force === null ? !this.statsVisible : Boolean(force);
    this.ui.el.viewportHud?.classList.toggle('visible', this.statsVisible);
    return this.statsVisible;
  }

  toggleGameView(force = null) {
    this.gameView = force === null ? !this.gameView : Boolean(force);
    this.ui.viewport.setGameView?.(this.gameView);
    this.el.btnShow?.classList.toggle('active-toggle', this.gameView);
    this.ui.showToast(`Game View: ${this.gameView ? 'BẬT' : 'TẮT'}`);
    return this.gameView;
  }

  updateEmptyHint() {
    if (!this.el.emptyHint) return;
    const count = this.ui.worldState.getObjects().length;
    this.el.emptyHint.classList.toggle('hidden', count > 0);
  }
}
