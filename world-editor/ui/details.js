/**
 * UE5 Details Panel Controller
 * Renders collapsible categorized property sections:
 * - Transform (World/Local Location toggle, per-row reset ↺, Uniform Scale lock, axis scrub)
 * - Rendering (Visible, Material Override, AI Provenance)
 * - Asset (Browse to Asset 🔍)
 * - Hierarchy (objectId + Copy, Name, Parent, Children)
 * - Zone & Collision
 * - Metadata & Building properties
 * Also supports Search Details filtering and Multi-Select batch editing in 1 Command.
 */

import * as THREE from 'three';
import {
  AssignObjectMaterialCommand,
  AssignObjectMaterialSlotsCommand,
  ChangeObjectsZoneBatchCommand,
  CreateMaterialFromTextureCommand,
  DeleteFoliageInstancesCommand,
  DemoteObjectToFoliageCommand,
  PromoteFoliageInstanceCommand,
  ChangeObjectZoneCommand,
  DuplicateObjectCommand,
  ReparentObjectCommand,
  ResnapToSurfaceCommand,
  SetEnvironmentCommand,
  UpdateAssetMaterialSlotsCommand,
  UpdateObjectCollisionCommand,
  UpdateObjectCommand,
  UpdateObjectsBatchCommand,
  UpdateProceduralParamsCommand,
  runWorldTransaction,
} from '../commands.js';
import { GENERATOR_REGISTRY, getDefaultGeneratorParams } from '../ai/generators/registry.js';
import { isAiObject, isEditedAiObject } from '../ai/provenance.js';
import { isProceduralObject } from '../state.js';
import { ICONS, STRINGS, resolveCssVarHex } from '../strings.js';
import { getContentBlobFromIDB } from '../storage.js';
import { renderMaterialSectionBody } from './detailsMaterial.js';

const DETAILS_ACCORDION_KEY = 'tbeat_ue5_details_acc_v1';

function formatNum(value) {
  return Number.isFinite(value) ? Number(value.toFixed(4)) : 0;
}

export class DetailsController {
  constructor({ ui }) {
    this.ui = ui;
    this.locationSpace = 'world'; // 'world' | 'local'
    this.uniformScaleLock = false;
    this.searchQuery = '';
    this.accordionState = {
      transform: true,
      procedural: true,
      material: true,
      rendering: true,
      asset: true,
      hierarchy: true,
      zoneCollision: true,
      metadata: false,
      general: true,
      advanced: false,
    };
    this._pendingResnapZoneId = null;
    this._procDebounceTimer = null;
    this._loadAccordionState();
  }

  init() {
    this.el = {
      searchInput: document.getElementById('details-search'),
      stickyBar: document.getElementById('details-sticky-bar'),
    };

    this.el.searchInput?.addEventListener('input', (e) => {
      this.searchQuery = e.target.value.trim().toLowerCase();
      this.render();
    });
  }

  _loadAccordionState() {
    try {
      const raw = localStorage.getItem(DETAILS_ACCORDION_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        Object.assign(this.accordionState, parsed);
      }
    } catch {
      // Ignore invalid localStorage payload
    }
  }

  _saveAccordionState() {
    try {
      localStorage.setItem(DETAILS_ACCORDION_KEY, JSON.stringify(this.accordionState));
    } catch {
      // Ignore storage quota errors
    }
  }

  _getDisplayPosition(obj) {
    if (this.locationSpace === 'local' || !obj.parentId) {
      return [...obj.transform.position];
    }
    const obj3d = this.ui.viewport.getObject3D(obj.objectId);
    if (!obj3d) return [...obj.transform.position];
    obj3d.updateMatrixWorld(true);
    const wp = new THREE.Vector3();
    obj3d.getWorldPosition(wp);
    return [formatNum(wp.x), formatNum(wp.y), formatNum(wp.z)];
  }

  _worldPosToLocal(obj, worldPosArr) {
    if (this.locationSpace === 'local' || !obj.parentId) {
      return worldPosArr;
    }
    const parent3d = this.ui.viewport.getObject3D(obj.parentId);
    if (!parent3d) return worldPosArr;
    parent3d.updateMatrixWorld(true);
    const localVec = parent3d.worldToLocal(new THREE.Vector3(...worldPosArr));
    return [formatNum(localVec.x), formatNum(localVec.y), formatNum(localVec.z)];
  }

  _buildAccordion(key, title, bodyBuilder, { searchTerms = '' } = {}) {
    const query = this.searchQuery;
    const isExpanded = query ? true : this.accordionState[key] !== false;

    const group = document.createElement('div');
    group.className = `accordion-group${isExpanded ? '' : ' collapsed'}`;
    group.dataset.accKey = key;

    const header = document.createElement('button');
    header.type = 'button';
    header.className = 'accordion-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = title;
    const toggleSpan = document.createElement('span');
    toggleSpan.textContent = isExpanded ? '▾' : '▸';
    header.append(titleSpan, toggleSpan);

    header.addEventListener('click', () => {
      const next = group.classList.contains('collapsed');
      this.accordionState[key] = next;
      this._saveAccordionState();
      group.classList.toggle('collapsed', !next);
      toggleSpan.textContent = next ? '▾' : '▸';
    });

    const body = document.createElement('div');
    body.className = 'accordion-body';
    bodyBuilder(body);

    if (query) {
      const rows = Array.from(body.querySelectorAll('.field-row'));
      let anyVisible = false;
      const secMatches = searchTerms.toLowerCase().includes(query);
      for (const r of rows) {
        const terms = (r.dataset.searchTerms || r.textContent || '').toLowerCase();
        const match = secMatches || terms.includes(query);
        r.style.display = match ? '' : 'none';
        if (match) anyVisible = true;
      }
      if (!anyVisible && !secMatches) {
        return null;
      }
    }

    group.append(header, body);
    return group;
  }

  render() {
    const ui = this.ui;
    const ws = ui.worldState;
    const body = ui.el.inspectorBody;
    if (!body) return;

    const selection = ws.getSelection();
    if (selection.length > 0) {
      ui.selectedWorldEntity = null;
    }

    if (selection.length > 1) {
      this._renderMultiSelect(body, selection);
      return;
    }

    const selectedId = selection[0] || null;
    const obj = selectedId ? ws.getObject(selectedId) : null;

    if (!obj) {
      const selectedInstance = ws.getSelectedInstance();
      const instanceGroup = selectedInstance ? ws.getInstanceGroupSummary(selectedInstance.groupId) : null;
      if (selectedInstance && instanceGroup) {
        if (ui.el.inspectorHeaderEdit) ui.el.inspectorHeaderEdit.style.display = 'none';
        if (ui.el.btnInspectorLock) ui.el.btnInspectorLock.style.display = 'none';
        if (ui.el.inspectorTabs) ui.el.inspectorTabs.style.display = 'none';
        const instanceData = ws.getInstanceData(selectedInstance.groupId, selectedInstance.instanceId);
        body.innerHTML = '';
        const card = document.createElement('div');
        card.className = 'inspector-empty';
        card.innerHTML = `${ICONS.grid}<span>Foliage Instance</span>`;
        const info = document.createElement('div');
        info.className = 'field-row';
        info.textContent = `Group ${instanceGroup.groupId} · Cell ${instanceGroup.cellKey} · ${ui.worldState.getAsset(instanceGroup.assetId)?.name || instanceGroup.assetId}`;
        body.append(card, info);
        const pos = document.createElement('div');
        pos.className = 'field-row';
        pos.textContent = instanceData
          ? `Position: ${instanceData.transform[0].toFixed(2)}, ${instanceData.transform[1].toFixed(2)}, ${instanceData.transform[2].toFixed(2)}`
          : 'Instance data unavailable';
        body.appendChild(pos);
        const actions = document.createElement('div');
        actions.className = 'field-row';
        const promote = document.createElement('button');
        promote.type = 'button';
        promote.textContent = 'Promote to Object';
        promote.addEventListener('click', () => {
          try { ui.commandManager.execute(new PromoteFoliageInstanceCommand(selectedInstance)); }
          catch (error) { ui.showToast(error.message, true); }
        });
        const erase = document.createElement('button');
        erase.type = 'button';
        erase.className = 'danger';
        erase.textContent = 'Erase Instance';
        erase.addEventListener('click', () => {
          try {
            ui.commandManager.execute(new DeleteFoliageInstancesCommand({ instances: [selectedInstance] }));
            ws.setSelectedInstance(null);
          } catch (error) { ui.showToast(error.message, true); }
        });
        actions.append(promote, erase);
        body.appendChild(actions);
        return;
      }
      if (ui.selectedWorldEntity && ui.renderWorldEntityInspector(body)) {
        return;
      }
      if (ui.el.inspectorHeaderEdit) ui.el.inspectorHeaderEdit.style.display = 'none';
      if (ui.el.btnInspectorLock) ui.el.btnInspectorLock.style.display = 'none';
      if (ui.el.inspectorTabs) ui.el.inspectorTabs.style.display = 'none';
      body.innerHTML = `<div class="inspector-empty">${ICONS.cube}<span>${STRINGS.empty.inspector}</span></div>`;
      const env = ws.getEnvironment();
      if (env) {
        body.appendChild(this._buildEnvironmentSummaryCard(env));
      }
      return;
    }

    if (ui.el.inspectorHeaderEdit) ui.el.inspectorHeaderEdit.style.display = 'flex';
    if (ui.el.btnInspectorLock) ui.el.btnInspectorLock.style.display = 'inline-flex';
    if (ui.el.inspectorNameHeader) ui.el.inspectorNameHeader.value = obj.name;

    body.innerHTML = '';

    // 1. Transform Section
    const tfAcc = this._buildAccordion(
      'transform',
      'Transform',
      (accBody) => {
        const tfError = document.createElement('div');
        tfError.className = 'inspector-error';

        const displayPos = this._getDisplayPosition(obj);

        const buildVec3Row = (labelText, key, values, searchTerms) => {
          const row = document.createElement('div');
          row.className = 'field-row';
          row.dataset.searchTerms = searchTerms;

          const head = document.createElement('div');
          head.className = 'tf-row-head';
          const lbl = document.createElement('span');
          lbl.className = 'tf-row-title';
          lbl.textContent = labelText;

          const actions = document.createElement('div');
          actions.className = 'tf-row-actions';

          if (key === 'position') {
            const spaceBtn = document.createElement('button');
            spaceBtn.type = 'button';
            spaceBtn.id = 'btn-details-loc-space';
            spaceBtn.className = `tf-mini-btn${this.locationSpace === 'local' ? ' active' : ''}`;
            spaceBtn.textContent = this.locationSpace === 'local' ? 'Local' : 'World';
            spaceBtn.dataset.tooltip = 'Toggle World / Local Space';
            spaceBtn.addEventListener('click', () => {
              this.locationSpace = this.locationSpace === 'world' ? 'local' : 'world';
              this.render();
            });
            actions.appendChild(spaceBtn);
          }

          if (key === 'scale') {
            const lockBtn = document.createElement('button');
            lockBtn.type = 'button';
            lockBtn.id = 'btn-details-scale-lock';
            lockBtn.className = `tf-mini-btn icon-only${this.uniformScaleLock ? ' active' : ''}`;
            lockBtn.innerHTML = ICONS.link;
            lockBtn.dataset.tooltip = 'Uniform Scale Lock';
            lockBtn.setAttribute('aria-label', 'Uniform Scale Lock');
            lockBtn.addEventListener('click', () => {
              this.uniformScaleLock = !this.uniformScaleLock;
              lockBtn.classList.toggle('active', this.uniformScaleLock);
            });
            actions.appendChild(lockBtn);
          }

          const resetBtn = document.createElement('button');
          resetBtn.type = 'button';
          resetBtn.id = `btn-details-reset-${key}`;
          resetBtn.className = 'tf-mini-btn icon-only';
          resetBtn.innerHTML = ICONS.refresh;
          resetBtn.dataset.tooltip = `Reset ${labelText}`;
          resetBtn.setAttribute('aria-label', `Reset ${labelText}`);
          resetBtn.disabled = ui.transformLocked;
          resetBtn.addEventListener('click', () => {
            const latest = ws.getObject(obj.objectId);
            if (!latest) return;
            const defaultVal = key === 'scale' ? [1, 1, 1] : [0, 0, 0];
            ui.commandManager.execute(
              new UpdateObjectCommand({
                objectId: obj.objectId,
                patch: {
                  transform: {
                    ...latest.transform,
                    [key]: defaultVal,
                  },
                },
              })
            );
          });
          actions.appendChild(resetBtn);

          head.append(lbl, actions);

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
            tag.dataset.tooltip = STRINGS.tooltips.scrubAxis;
            tag.textContent = axis;

            const input = document.createElement('input');
            input.type = 'text';
            input.inputMode = 'decimal';
            input.id = `inspector-${key}-${axis.toLowerCase()}`;
            input.placeholder = '0.0';
            input.value = String(formatNum(values[idx]));
            input.disabled = ui.transformLocked;

            const commitValue = (parsedVal, baseLatest) => {
              const latest = baseLatest || ws.getObject(obj.objectId);
              if (!latest) return;
              let nextVec;
              if (key === 'position') {
                const curDisp = this._getDisplayPosition(latest);
                curDisp[idx] = parsedVal;
                nextVec = this._worldPosToLocal(latest, curDisp);
              } else if (key === 'scale' && this.uniformScaleLock) {
                const prevAxis = latest.transform.scale[idx] || 1;
                const ratio = parsedVal / prevAxis;
                nextVec = latest.transform.scale.map((s, sIdx) =>
                  sIdx === idx ? parsedVal : Math.max(0.01, formatNum(s * ratio))
                );
              } else {
                nextVec = [...latest.transform[key]];
                nextVec[idx] = parsedVal;
              }

              ui.commandManager.execute(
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
            };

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

              try {
                commitValue(parsed);
              } catch (err) {
                input.classList.add('invalid');
                tfError.textContent = err.message;
              }
            });

            tag.addEventListener('pointerdown', (e) => {
              if (ui.transformLocked) return;
              e.preventDefault();
              const startX = e.clientX;
              const latestStart = ws.getObject(obj.objectId);
              if (!latestStart) return;
              const baseDisplay =
                key === 'position'
                  ? this._getDisplayPosition(latestStart)
                  : [...latestStart.transform[key]];
              const baseVal = baseDisplay[idx];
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
                if (key === 'position') {
                  const nextDisp = [...baseDisplay];
                  nextDisp[idx] = nextVal;
                  previewTf.position = this._worldPosToLocal(latestStart, nextDisp);
                } else if (key === 'scale' && this.uniformScaleLock) {
                  const ratio = nextVal / (baseVal || 1);
                  previewTf.scale = latestStart.transform.scale.map((s, sIdx) =>
                    sIdx === idx ? nextVal : Math.max(0.01, formatNum(s * ratio))
                  );
                } else {
                  previewTf[key][idx] = nextVal;
                }
                ui.viewport.previewObjectTransform(obj.objectId, previewTf);
              };

              const onUp = () => {
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
                if (lastVal !== baseVal) {
                  commitValue(lastVal, latestStart);
                }
              };

              window.addEventListener('pointermove', onMove);
              window.addEventListener('pointerup', onUp);
            });

            cell.append(tag, input);
            grid.appendChild(cell);
          });

          row.append(head, grid);
          accBody.appendChild(row);
        };

        buildVec3Row('Location', 'position', displayPos, 'location position x y z world local');
        buildVec3Row('Rotation (°)', 'rotation', obj.transform.rotation, 'rotation angle x y z');
        buildVec3Row('Scale', 'scale', obj.transform.scale, 'scale size uniform x y z');
        accBody.appendChild(tfError);
      },
      { searchTerms: 'transform location position rotation scale' }
    );
    if (tfAcc) body.appendChild(tfAcc);

    const isProc = isProceduralObject(obj);
    if (isProc) {
      const procAcc = this._buildProceduralSection(obj);
      if (procAcc) body.appendChild(procAcc);
    }

    if (obj.type === 'object') {
      const audioAcc = this._buildAccordion('audio', 'Audio Source', (accBody) => {
        const audioAssets = ws.getAssets().filter((asset) => asset.type === 'audio');
        if (!audioAssets.length) {
          const hint = document.createElement('div');
          hint.className = 'inspector-empty';
          hint.textContent = 'Import an audio asset to add a source.';
          accBody.appendChild(hint);
          return;
        }
        const current = obj.audio || {};
        const row = document.createElement('div');
        row.className = 'field-row';
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Audio asset');
        select.innerHTML = `<option value="">No audio source</option>${audioAssets.map((asset) => `<option value="${ui._escape(asset.assetId)}"${asset.assetId === current.assetId ? ' selected' : ''}>${ui._escape(asset.name)}</option>`).join('')}`;
        const commit = (patch) => ui.commandManager.execute(new UpdateObjectCommand({ objectId: obj.objectId, patch: { audio: { assetId: current.assetId, class: current.class || 'SFX', volume: current.volume ?? 1, loop: Boolean(current.loop), spatial: current.spatial !== false, refDistance: current.refDistance ?? 1, maxDistance: current.maxDistance ?? 40, ...patch } } }));
        select.addEventListener('change', () => {
          if (!select.value) ui.commandManager.execute(new UpdateObjectCommand({ objectId: obj.objectId, patch: { audio: null } }));
          else ui.commandManager.execute(new UpdateObjectCommand({ objectId: obj.objectId, patch: { audio: { assetId: select.value, class: current.class || 'SFX', volume: current.volume ?? 1, loop: Boolean(current.loop), spatial: current.spatial !== false, refDistance: current.refDistance ?? 1, maxDistance: current.maxDistance ?? 40 } } }));
        });
        row.appendChild(select);
        accBody.appendChild(row);
        if (!current.assetId) return;
        const previewRow = document.createElement('div');
        previewRow.className = 'field-row';
        const previewButton = document.createElement('button');
        previewButton.type = 'button';
        previewButton.textContent = 'Preview Audio';
        previewButton.addEventListener('click', async () => {
          const audioAsset = ws.getAsset(current.assetId);
          if (!audioAsset?.hash) { ui.showToast('Audio blob không có trong thư viện.', true); return; }
          try {
            ui._audioPreview?.pause?.();
            if (ui._audioPreviewUrl) URL.revokeObjectURL(ui._audioPreviewUrl);
            const record = await getContentBlobFromIDB(audioAsset.hash);
            if (!record?.blob) throw new Error('Không tìm thấy audio blob.');
            const url = URL.createObjectURL(record.blob);
            const player = new Audio(url);
            ui._audioPreview = player;
            ui._audioPreviewUrl = url;
            player.addEventListener('ended', () => { if (ui._audioPreview === player) { URL.revokeObjectURL(url); ui._audioPreview = null; ui._audioPreviewUrl = null; } }, { once: true });
            await player.play();
          } catch (error) { ui.showToast(`Không phát được audio preview: ${error.message}`, true); }
        });
        previewRow.appendChild(previewButton);
        accBody.appendChild(previewRow);
        const controls = document.createElement('div');
        controls.className = 'form-grid-2 field-row';
        controls.innerHTML = `<label>Volume<input type="number" min="0" max="2" step="0.05" value="${Number(current.volume ?? 1)}" aria-label="Audio volume" /></label><label>Class<select aria-label="Audio class"><option>SFX</option><option>Ambient</option><option>Music</option><option>UI</option><option>Voice</option></select></label><label class="checkbox-field"><input type="checkbox" ${current.loop ? 'checked' : ''}/> Loop</label><label class="checkbox-field"><input type="checkbox" ${current.spatial !== false ? 'checked' : ''}/> Spatial</label>`;
        const [volume, audioClass, loop, spatial] = [controls.querySelector('input[type=number]'), controls.querySelector('select'), ...controls.querySelectorAll('input[type=checkbox]')];
        audioClass.value = current.class || 'SFX';
        volume.addEventListener('change', () => commit({ volume: Math.max(0, Math.min(2, Number(volume.value) || 0)) }));
        audioClass.addEventListener('change', () => commit({ class: audioClass.value }));
        loop.addEventListener('change', () => commit({ loop: loop.checked }));
        spatial.addEventListener('change', () => commit({ spatial: spatial.checked }));
        accBody.appendChild(controls);
      }, { searchTerms: 'audio sound source volume loop spatial ambient music' });
      if (audioAcc) body.appendChild(audioAcc);
    }

    const isContainer = obj.type === 'group' || obj.type === 'building';
    if (!isContainer) {
      const matAcc = this._buildAccordion(
        'material',
        'Material',
        (accBody) => {
          renderMaterialSectionBody({
            container: accBody,
            ui,
            ws,
            objectIds: [obj.objectId],
          });
        },
        { searchTerms: 'material base color map texture repeat x y roughness' }
      );
      if (matAcc) body.appendChild(matAcc);
    }

    // 2. Rendering Section
    const renAcc = this._buildAccordion(
      'rendering',
      'Rendering',
      (accBody) => {
        const visRow = document.createElement('div');
        visRow.className = 'field-row';
        visRow.dataset.searchTerms = 'visible visibility show hide rendering';
        const visLabel = document.createElement('label');
        visLabel.className = 'checkbox-row';
        const visCheck = document.createElement('input');
        visCheck.type = 'checkbox';
        visCheck.id = 'inspector-visible';
        visCheck.checked = Boolean(obj.visible);
        visCheck.addEventListener('change', () => {
          ui.commandManager.execute(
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
        accBody.appendChild(visRow);

        if (!isContainer && !isProc) {
          const mats = ws.getMaterials();
          const matRow = document.createElement('div');
          matRow.className = 'field-row';
          matRow.dataset.searchTerms = 'material override shader color roughness metalness';
          const matSelOpts = [
            `<option value="">Material: Default</option>`,
            ...mats.map(
              (m) =>
                `<option value="${ui._escape(m.materialId)}"${obj.materialRef === m.materialId ? ' selected' : ''}>${ui._escape(m.name)}</option>`
            ),
          ].join('');
          matRow.innerHTML = `
            <div style="display:flex;gap:4px;">
              <div class="input-prefix-wrap" style="flex:1;" data-tooltip="Material Override">
                <span class="input-prefix">Mat</span>
                <select id="insp-mat-select" aria-label="Material Override">${matSelOpts}</select>
              </div>
              <button id="insp-mat-mgr-btn" class="icon-btn" type="button" data-tooltip="Material Manager" aria-label="Material Manager">${ICONS.settings}</button>
            </div>
          `;
          accBody.appendChild(matRow);
          const matSelect = matRow.querySelector('#insp-mat-select');
          matSelect.addEventListener('change', () => {
            ui.commandManager.execute(
              new AssignObjectMaterialCommand({
                objectId: obj.objectId,
                materialRef: matSelect.value || null,
              })
            );
          });
          matRow.querySelector('#insp-mat-mgr-btn').addEventListener('click', () => {
            ui.openMaterialManagerModal();
          });

          const slotDescriptors = ui.viewport?.getModelMaterialSlotDescriptors?.(obj.assetId) || [];
          const asset = obj.assetId ? ws.getAsset(obj.assetId) : null;
          if (slotDescriptors.length > 0 && !obj.materialRef) {
            this._slotScope = this._slotScope || 'instance';
            const slotWrap = document.createElement('div');
            slotWrap.className = 'field-row';
            slotWrap.dataset.searchTerms = 'material slots submesh instance asset override';
            const scopeHead = document.createElement('div');
            scopeHead.className = 'tf-row-head';
            scopeHead.innerHTML = `<span class="tf-row-title">Material Slots (${slotDescriptors.length})</span>`;
            const scopeSel = document.createElement('select');
            scopeSel.id = 'insp-slots-scope';
            scopeSel.setAttribute('aria-label', 'Material Slot Scope');
            scopeSel.style.width = 'auto';
            scopeSel.style.fontSize = '11px';
            scopeSel.innerHTML = `<option value="instance"${this._slotScope === 'instance' ? ' selected' : ''}>This Instance</option><option value="asset"${this._slotScope === 'asset' ? ' selected' : ''}>All Instances (Asset)</option>`;
            scopeSel.addEventListener('change', () => {
              this._slotScope = scopeSel.value;
              this.render();
            });
            scopeHead.appendChild(scopeSel);
            slotWrap.appendChild(scopeHead);

            for (const slotDesc of slotDescriptors) {
              const sRow = document.createElement('div');
              sRow.style.display = 'flex';
              sRow.style.gap = '4px';
              sRow.style.marginTop = '4px';
              const wrap = document.createElement('div');
              wrap.className = 'input-prefix-wrap';
              wrap.style.flex = '1';
              wrap.dataset.tooltip = `${slotDesc.name} (Slot ${slotDesc.slotIndex})`;
              const prefix = document.createElement('span');
              prefix.className = 'input-prefix';
              prefix.textContent = `[${slotDesc.slotIndex}]`;
              const sel = document.createElement('select');
              sel.className = 'insp-slot-mat-select';
              sel.dataset.slotIndex = String(slotDesc.slotIndex);
              sel.setAttribute('aria-label', `Slot ${slotDesc.slotIndex} ${slotDesc.name}`);
              const assetSlotMat = asset?.materialSlots?.find((s) => Number(s.slotIndex) === Number(slotDesc.slotIndex));
              const currentMatId = this._slotScope === 'asset'
                ? (assetSlotMat?.materialId || assetSlotMat?.materialAssetId || '')
                : (obj.materialSlots?.[slotDesc.slotIndex] ?? obj.materialSlots?.[String(slotDesc.slotIndex)] ?? '');
              const defaultOptLabel = this._slotScope === 'asset'
                ? `${slotDesc.name} (Default)`
                : `${slotDesc.name} (Inherit Asset)`;
              sel.innerHTML = `<option value="">${ui._escape(defaultOptLabel)}</option>${mats.map((m) => `<option value="${ui._escape(m.materialId)}"${currentMatId === m.materialId ? ' selected' : ''}>${ui._escape(m.name)}</option>`).join('')}`;
              sel.addEventListener('change', () => {
                try {
                  const val = sel.value || null;
                  if (this._slotScope === 'asset') {
                    ui.commandManager.execute(new UpdateAssetMaterialSlotsCommand({
                      assetId: obj.assetId,
                      slotIndex: slotDesc.slotIndex,
                      materialId: val,
                    }));
                  } else {
                    ui.commandManager.execute(new AssignObjectMaterialSlotsCommand({
                      objectId: obj.objectId,
                      slotIndex: slotDesc.slotIndex,
                      materialId: val,
                    }));
                  }
                } catch (err) {
                  ui.showToast(err.message, true);
                  this.render();
                }
              });
              wrap.append(prefix, sel);
              sRow.appendChild(wrap);
              slotWrap.appendChild(sRow);
            }
            accBody.appendChild(slotWrap);
          }
        }

        if (isAiObject(obj)) {
          const provRow = document.createElement('div');
          provRow.className = 'field-row';
          provRow.dataset.searchTerms = 'ai provenance generated seed plan';
          const edited = isEditedAiObject(obj);
          const gb = obj.metadata.generatedBy;
          const badge = document.createElement('div');
          badge.className = `badge ${edited ? 'warning' : 'loaded'}`;
          badge.id = 'inspector-ai-provenance';
          badge.textContent = edited
            ? `AI Generated • Đã chỉnh tay (${gb.planId}, seed ${gb.seed})`
            : `AI Generated (${gb.planId}, seed ${gb.seed})`;
          provRow.appendChild(badge);
          accBody.appendChild(provRow);
        }
      },
      { searchTerms: 'rendering visible material ai provenance' }
    );
    if (renAcc) body.appendChild(renAcc);

    // 3. Asset Section
    const asset = obj.assetId ? ws.getAsset(obj.assetId) : null;
    const assetUsedBy = obj.assetId ? ws.getAssetUsageCount(obj.assetId) : 0;
    const assetAcc = this._buildAccordion(
      'asset',
      'Asset',
      (accBody) => {
        const assetRow = document.createElement('div');
        assetRow.className = 'field-row';
        assetRow.dataset.searchTerms = 'asset glb gltf model mesh browse';
        if (isContainer) {
          assetRow.innerHTML = `<div class="readonly-value">${obj.type === 'building' ? 'Building' : 'Group'}</div>`;
        } else if (isProc) {
          const genType = obj.generator?.type || obj.type;
          const genVer = obj.generator?.version || 1;
          assetRow.innerHTML = `<div class="readonly-value">${ui._escape(genType)} · v${genVer}</div>`;
        } else {
          assetRow.innerHTML = `
            <div class="readonly-row">
              <div class="readonly-value" data-tooltip="${ui._escape(obj.assetId)} • ${assetUsedBy} inst">${ui._escape(asset ? asset.name : obj.assetId)} (${assetUsedBy})</div>
              <button id="btn-browse-to-asset" class="icon-btn" type="button" data-tooltip="Browse to Asset" aria-label="Browse to Asset">${ICONS.search}</button>
            </div>
          `;
          assetRow.querySelector('#btn-browse-to-asset')?.addEventListener('click', () => {
            ui.contentBrowser?.browseToAsset(obj.assetId);
          });
        }
        accBody.appendChild(assetRow);
      },
      { searchTerms: 'asset static mesh model browse procedural generator' }
    );
    if (assetAcc) body.appendChild(assetAcc);

    // 4. Hierarchy Section
    const children = ws.getChildren(obj.objectId);
    const allObjects = ws.getObjects();
    const hierAcc = this._buildAccordion(
      'hierarchy',
      'Hierarchy',
      (accBody) => {
        const idRow = document.createElement('div');
        idRow.className = 'field-row';
        idRow.dataset.searchTerms = 'objectid id copy type';
        const typeDesc =
          obj.type === 'building'
            ? 'Building'
            : obj.type === 'group'
            ? 'Group'
            : isProc
            ? `${obj.type} · procedural`
            : 'Object';
        const roWrap = document.createElement('div');
        roWrap.className = 'readonly-row';
        const idVal = document.createElement('div');
        idVal.className = 'readonly-value';
        idVal.dataset.tooltip = typeDesc;
        idVal.textContent = obj.objectId;
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'icon-btn';
        copyBtn.dataset.tooltip = STRINGS.tooltips.copyId;
        copyBtn.setAttribute('aria-label', STRINGS.tooltips.copyId);
        copyBtn.innerHTML = ICONS.copy;
        copyBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(obj.objectId);
          ui.showToast(`Đã sao chép ${obj.objectId}`);
        });
        roWrap.append(idVal, copyBtn);
        idRow.appendChild(roWrap);

        const nameRow = document.createElement('div');
        nameRow.className = 'field-row';
        nameRow.dataset.searchTerms = 'name label rename';
        const nameWrap = document.createElement('div');
        nameWrap.className = 'input-prefix-wrap';
        nameWrap.dataset.tooltip = 'Object Name';
        const namePrefix = document.createElement('span');
        namePrefix.className = 'input-prefix';
        namePrefix.textContent = 'Name';
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.id = 'inspector-name';
        nameInput.placeholder = 'Name';
        nameInput.value = obj.name;
        nameInput.addEventListener('change', () => {
          try {
            ui.commandManager.execute(
              new UpdateObjectCommand({
                objectId: obj.objectId,
                patch: { name: nameInput.value },
              })
            );
          } catch (err) {
            ui.showToast(err.message, true);
            nameInput.classList.add('invalid');
            nameInput.value = obj.name;
          }
        });
        nameWrap.append(namePrefix, nameInput);
        nameRow.appendChild(nameWrap);

        const parentRow = document.createElement('div');
        parentRow.className = 'field-row';
        parentRow.dataset.searchTerms = 'parent hierarchy root';
        const parentWrap = document.createElement('div');
        parentWrap.className = 'input-prefix-wrap';
        parentWrap.dataset.tooltip = 'Parent Object';
        const parentPrefix = document.createElement('span');
        parentPrefix.className = 'input-prefix';
        parentPrefix.textContent = 'Parent';
        const parentSelect = document.createElement('select');
        parentSelect.id = 'inspector-parent';
        parentSelect.setAttribute('aria-label', 'Parent');
        const rootOpt = document.createElement('option');
        rootOpt.value = '';
        rootOpt.textContent = 'Root (null)';
        parentSelect.appendChild(rootOpt);
        for (const candidate of allObjects) {
          if (candidate.objectId === obj.objectId) continue;
          if (candidate.zoneId !== obj.zoneId) continue;
          if (ws.isDescendant(candidate.objectId, obj.objectId)) continue;
          const opt = document.createElement('option');
          opt.value = candidate.objectId;
          opt.textContent = `${candidate.name} (${candidate.objectId})`;
          parentSelect.appendChild(opt);
        }
        parentSelect.value = obj.parentId || '';
        parentSelect.addEventListener('change', () => {
          const nextParent = parentSelect.value || null;
          try {
            ui.commandManager.execute(
              new ReparentObjectCommand({
                objectId: obj.objectId,
                newParentId: nextParent,
              })
            );
          } catch (err) {
            ui.showToast(err.message, true);
            parentSelect.value = obj.parentId || '';
          }
        });
        parentWrap.append(parentPrefix, parentSelect);
        parentRow.appendChild(parentWrap);

        const childRow = document.createElement('div');
        childRow.className = 'field-row';
        childRow.dataset.searchTerms = 'children child hierarchy';
        const childrenWrap = document.createElement('div');
        childrenWrap.className = 'children-chips';
        if (children.length === 0) {
          const none = document.createElement('span');
          none.style.color = 'var(--text-faint)';
          none.style.fontSize = '11px';
          none.textContent = 'No children';
          childrenWrap.appendChild(none);
          childRow.appendChild(childrenWrap);
        } else {
          const childHdr = document.createElement('div');
          childHdr.className = 'tf-row-head';
          childHdr.innerHTML = `<span class="tf-row-title">Children (${children.length})</span>`;
          for (const child of children) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'chip-btn';
            chip.textContent = child.name;
            chip.addEventListener('click', () => {
              ws.setSelection([child.objectId]);
            });
            childrenWrap.appendChild(chip);
          }
          childRow.append(childHdr, childrenWrap);
        }

        accBody.append(idRow, nameRow, parentRow, childRow);
      },
      { searchTerms: 'hierarchy objectid name parent children' }
    );
    if (hierAcc) body.appendChild(hierAcc);

    // 5. Region, Layer, Cell & Collision Section
    const zones = ws.getZones();
    const zcAcc = this._buildAccordion(
      'zoneCollision',
      ws.isOpenWorld ? 'World Partition' : 'Zone',
      (accBody) => {
        if (ws.isOpenWorld) {
          const regionNames = ws.getRegionIdsAt(obj.transform.position)
            .map((regionId) => ws.getRegion(regionId)?.name || regionId);
          const regionRow = document.createElement('div');
          regionRow.className = 'field-row';
          regionRow.dataset.searchTerms = 'region biome area';
          regionRow.innerHTML = `<div class="input-prefix-wrap"><span class="input-prefix">Region</span><span class="readonly-value">${regionNames.length ? regionNames.map((name) => ui._escape(name)).join(', ') : '—'}</span></div>`;
          const cellRow = document.createElement('div');
          cellRow.className = 'field-row';
          cellRow.dataset.searchTerms = 'cell partition';
          cellRow.innerHTML = `<div class="input-prefix-wrap"><span class="input-prefix">Cell</span><span class="readonly-value">${ui._escape(obj.cellKey || 'unknown')}</span></div>`;
          const layerRow = document.createElement('div');
          layerRow.className = 'field-row';
          layerRow.dataset.searchTerms = 'layer organization';
          const layerWrap = document.createElement('div');
          layerWrap.className = 'input-prefix-wrap';
          layerWrap.innerHTML = '<span class="input-prefix">Layer</span>';
          const layerSelect = document.createElement('select');
          layerSelect.id = 'inspector-layer';
          for (const layer of ws.getLayers()) {
            const option = document.createElement('option');
            option.value = layer.layerId;
            option.textContent = `${layer.name}${layer.locked ? ' (Locked)' : ''}`;
            option.disabled = Boolean(layer.locked && layer.layerId !== obj.layerId);
            layerSelect.appendChild(option);
          }
          layerSelect.value = obj.layerId;
          layerSelect.addEventListener('change', () => {
            try {
              ui.commandManager.execute(new UpdateObjectCommand({
                objectId: obj.objectId,
                patch: { layerId: layerSelect.value },
              }));
            } catch (error) {
              ui.showToast(error.message, true);
            }
          });
          layerWrap.appendChild(layerSelect);
          layerRow.appendChild(layerWrap);
          accBody.append(regionRow, layerRow, cellRow);
        } else {
        const zoneRow = document.createElement('div');
        zoneRow.className = 'field-row';
        zoneRow.dataset.searchTerms = 'zone area level';
        const zoneWrap = document.createElement('div');
        zoneWrap.className = 'input-prefix-wrap';
        zoneWrap.dataset.tooltip = 'Object Zone';
        const zonePrefix = document.createElement('span');
        zonePrefix.className = 'input-prefix';
        zonePrefix.textContent = 'Zone';
        const zoneSelect = document.createElement('select');
        zoneSelect.id = 'inspector-zone';
        zoneSelect.setAttribute('aria-label', 'Zone');
        for (const z of zones) {
          const opt = document.createElement('option');
          opt.value = z.zoneId;
          opt.textContent = `${z.name} (${z.zoneId})`;
          zoneSelect.appendChild(opt);
        }
        zoneSelect.value = obj.zoneId;
        zoneSelect.addEventListener('change', () => {
          try {
            ui.commandManager.execute(
              new ChangeObjectZoneCommand({
                objectId: obj.objectId,
                targetZoneId: zoneSelect.value,
              })
            );
          } catch (err) {
            ui.showToast(err.message, true);
            zoneSelect.value = obj.zoneId;
          }
        });
        zoneWrap.append(zonePrefix, zoneSelect);
        zoneRow.appendChild(zoneWrap);
        accBody.appendChild(zoneRow);
        }

        if (!isContainer) {
          const col = obj.collision || { type: 'box', size: [1, 1, 1] };
          const colRow = document.createElement('div');
          colRow.className = 'field-row';
          colRow.dataset.searchTerms = 'collision physics box bounds';
          colRow.innerHTML = `
            <div style="display:flex;gap:4px;align-items:center;">
              <div class="input-prefix-wrap" style="width:116px;" data-tooltip="Collision Mode">
                <span class="input-prefix">Col</span>
                <select id="insp-col-type" aria-label="Collision Type">
                  <option value="box"${col.type === 'box' ? ' selected' : ''}>Box</option>
                  <option value="none"${col.type === 'none' ? ' selected' : ''}>None</option>
                </select>
              </div>
              <span class="readonly-value" style="flex:1;">[${(col.size || [0, 0, 0]).join(', ')}]</span>
            </div>
          `;
          accBody.appendChild(colRow);
          colRow.querySelector('#insp-col-type').addEventListener('change', (e) => {
            ui.commandManager.execute(
              new UpdateObjectCollisionCommand({
                objectId: obj.objectId,
                type: e.target.value,
              })
            );
          });
        }

        if (obj.prefabRef?.prefabId) {
          const pf = ws.getPrefab(obj.prefabRef.prefabId);
          const pfRow = document.createElement('div');
          pfRow.className = 'field-row';
          pfRow.dataset.searchTerms = 'prefab link blueprint';
          pfRow.innerHTML = `
            <div class="readonly-row">
              <span class="readonly-value" data-tooltip="Prefab">${ui._escape(pf?.name || obj.prefabRef.prefabId)}</span>
              <button id="insp-edit-prefab" class="icon-btn" type="button" data-tooltip="Edit Prefab" aria-label="Edit Prefab">${ICONS.edit}</button>
            </div>
          `;
          accBody.appendChild(pfRow);
          pfRow.querySelector('#insp-edit-prefab').addEventListener('click', () => {
            ui.openEditPrefabModal(obj.prefabRef.prefabId);
          });
        }
      },
      { searchTerms: 'zone collision prefab' }
    );
    if (zcAcc) body.appendChild(zcAcc);

    // 6. Tags / Metadata Section
    const metaAcc = this._buildAccordion(
      'metadata',
      'Metadata',
      (accBody) => {
        if (obj.type === 'building') {
          const bRow = document.createElement('div');
          bRow.className = 'field-row';
          bRow.dataset.searchTerms = 'building floors tag metadata';
          bRow.innerHTML = `
            <div style="display:flex;gap:4px;">
              <div class="input-prefix-wrap" style="width:76px;" data-tooltip="Building Floors">
                <span class="input-prefix">Flr</span>
                <input id="insp-bldg-floors" type="number" min="1" step="1" value="${Number(obj.metadata?.floors ?? 1)}" placeholder="1" aria-label="Floors" />
              </div>
              <div class="input-prefix-wrap" style="flex:1;" data-tooltip="Building Tag">
                <span class="input-prefix">Tag</span>
                <input id="insp-bldg-tag" type="text" value="${ui._escape(obj.metadata?.tag ?? 'Building')}" placeholder="Tag" aria-label="Tag" />
              </div>
            </div>
          `;
          accBody.appendChild(bRow);
          const fInput = bRow.querySelector('#insp-bldg-floors');
          const tInput = bRow.querySelector('#insp-bldg-tag');
          const commitMeta = () => {
            ui.commandManager.execute(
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

        const metaRow = document.createElement('div');
        metaRow.className = 'field-row';
        metaRow.dataset.searchTerms = 'metadata tags custom';
        const metaEntries = Object.entries(obj.metadata || {});
        if (metaEntries.length === 0) {
          const emptyMeta = document.createElement('div');
          emptyMeta.style.color = 'var(--text-faint)';
          emptyMeta.style.fontSize = '11px';
          emptyMeta.textContent = 'No metadata';
          metaRow.appendChild(emptyMeta);
        } else {
          const tbl = document.createElement('div');
          tbl.className = 'kv-table';
          for (const [k, v] of metaEntries) {
            const line = document.createElement('div');
            line.textContent = `${k}: ${JSON.stringify(v)}`;
            tbl.appendChild(line);
          }
          metaRow.appendChild(tbl);
        }
        accBody.appendChild(metaRow);
      },
      { searchTerms: 'tags metadata building floors' }
    );
    if (metaAcc) body.appendChild(metaAcc);

    if (ws.isOpenWorld && obj.type === 'object' && obj.assetId && !obj.parentId && !obj.materialRef) {
      const row = document.createElement('div');
      row.className = 'field-row';
      const demote = document.createElement('button');
      demote.type = 'button';
      demote.textContent = 'Demote to Foliage Instance';
      demote.disabled = ws.isLayerLocked(obj.layerId);
      demote.addEventListener('click', () => {
        try { ui.commandManager.execute(new DemoteObjectToFoliageCommand({ objectId: obj.objectId })); }
        catch (error) { ui.showToast(error.message, true); }
      });
      row.appendChild(demote);
      body.appendChild(row);
    }

    if (this.searchQuery && body.children.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'inspector-empty';
      empty.innerHTML = `${ICONS.search}<span>No matches</span>`;
      body.appendChild(empty);
    }
  }

  _renderMultiSelect(body, selection) {
    const ui = this.ui;
    const ws = ui.worldState;
    if (ui.el.inspectorHeaderEdit) ui.el.inspectorHeaderEdit.style.display = 'none';
    if (ui.el.btnInspectorLock) ui.el.btnInspectorLock.style.display = 'none';
    if (ui.el.inspectorTabs) ui.el.inspectorTabs.style.display = 'none';

    const selectedObjs = selection.map((id) => ws.getObject(id)).filter(Boolean);
    if (selectedObjs.length === 0) return;

    this._multiPosMode = this._multiPosMode || 'absolute';
    const isOffset = this._multiPosMode === 'offset';

    const sameVec = (getter, axisIdx) => {
      const first = getter(selectedObjs[0])[axisIdx];
      return selectedObjs.every((o) => Math.abs(getter(o)[axisIdx] - first) < 1e-4);
    };
    const samePos = [0, 1, 2].map((i) => sameVec((o) => o.transform.position, i));
    const sameRot = [0, 1, 2].map((i) => sameVec((o) => o.transform.rotation, i));
    const sameScale = [0, 1, 2].map((i) => sameVec((o) => o.transform.scale, i));

    const allVis = selectedObjs.every((o) => o.visible);
    const someVis = selectedObjs.some((o) => o.visible);
    const allLocked = selectedObjs.every((o) => o.locked === true);
    const someLocked = selectedObjs.some((o) => o.locked === true);
    const sameZone = selectedObjs.every((o) => o.zoneId === selectedObjs[0].zoneId);
    const sameMat = selectedObjs.every((o) => (o.materialRef ?? null) === (selectedObjs[0].materialRef ?? null));
    const sameLayer = selectedObjs.every((o) => o.layerId === selectedObjs[0].layerId);

    const zones = ws.getZones();
    const materials = ws.getMaterials();
    const layers = ws.getLayers();

    const chips = selectedObjs
      .slice(0, 24)
      .map(
        (o) =>
          `<button type="button" class="chip-btn" data-pick-id="${ui._escape(o.objectId)}">${ui._escape(o.name)}</button>`
      )
      .join('') + (selectedObjs.length > 24 ? `<span class="tree-meta">+${selectedObjs.length - 24} more</span>` : '');

    const zoneOpts = [
      `<option value="">—</option>`,
      ...zones.map(
        (z) =>
          `<option value="${ui._escape(z.zoneId)}"${sameZone && selectedObjs[0].zoneId === z.zoneId ? ' selected' : ''}>${ui._escape(z.name)} (${ui._escape(z.zoneId)})</option>`
      ),
    ].join('');

    const matOpts = [
      `<option value="__MIXED__"${sameMat ? '' : ' selected'}>—</option>`,
      `<option value=""${sameMat && !selectedObjs[0].materialRef ? ' selected' : ''}>Default Material</option>`,
      ...materials.map(
        (m) =>
          `<option value="${ui._escape(m.materialId)}"${sameMat && selectedObjs[0].materialRef === m.materialId ? ' selected' : ''}>${ui._escape(m.name)}</option>`
      ),
    ].join('');

    const layerRowHtml = ws.isOpenWorld
      ? `<div class="field-row">
          <div class="input-prefix-wrap" data-tooltip="Batch Layer">
            <span class="input-prefix">Layer</span>
            <select id="multi-layer" aria-label="Batch Layer">
              <option value="">—</option>
              ${layers
                .map(
                  (l) =>
                    `<option value="${ui._escape(l.layerId)}"${sameLayer && selectedObjs[0].layerId === l.layerId ? ' selected' : ''}>${ui._escape(l.name)}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>`
      : '';

    body.innerHTML = `
      <div class="accordion-group">
        <div class="accordion-header"><span>${selectedObjs.length} objects selected</span></div>
        <div class="accordion-body">
          <div class="children-chips">${chips}</div>
          <div class="field-row" style="margin-top:8px;">
            <div class="tf-row-head" style="justify-content:space-between;">
              <span class="tf-row-title">Location</span>
              <div class="multi-tf-mode-row">
                <button type="button" id="multi-pos-mode-abs" class="multi-tf-mode-btn${!isOffset ? ' active' : ''}" data-tooltip="Set absolute coordinate">Absolute</button>
                <button type="button" id="multi-pos-mode-off" class="multi-tf-mode-btn${isOffset ? ' active' : ''}" data-tooltip="Add relative delta">Offset Δ</button>
              </div>
            </div>
            <div class="vec3-grid">
              <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="multi-pos-x" type="text" placeholder="${isOffset ? '+Δ' : '—'}" value="${!isOffset && samePos[0] ? formatNum(selectedObjs[0].transform.position[0]) : ''}" /></div>
              <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="multi-pos-y" type="text" placeholder="${isOffset ? '+Δ' : '—'}" value="${!isOffset && samePos[1] ? formatNum(selectedObjs[0].transform.position[1]) : ''}" /></div>
              <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="multi-pos-z" type="text" placeholder="${isOffset ? '+Δ' : '—'}" value="${!isOffset && samePos[2] ? formatNum(selectedObjs[0].transform.position[2]) : ''}" /></div>
            </div>
          </div>
          <div class="field-row">
            <div class="tf-row-head"><span class="tf-row-title">Rotation</span></div>
            <div class="vec3-grid">
              <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="multi-rot-x" type="text" placeholder="—" value="${sameRot[0] ? formatNum(selectedObjs[0].transform.rotation[0]) : ''}" /></div>
              <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="multi-rot-y" type="text" placeholder="—" value="${sameRot[1] ? formatNum(selectedObjs[0].transform.rotation[1]) : ''}" /></div>
              <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="multi-rot-z" type="text" placeholder="—" value="${sameRot[2] ? formatNum(selectedObjs[0].transform.rotation[2]) : ''}" /></div>
            </div>
          </div>
          <div class="field-row">
            <div class="tf-row-head"><span class="tf-row-title">Scale</span></div>
            <div class="vec3-grid">
              <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="multi-scale-x" type="text" placeholder="—" value="${sameScale[0] ? formatNum(selectedObjs[0].transform.scale[0]) : ''}" /></div>
              <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="multi-scale-y" type="text" placeholder="—" value="${sameScale[1] ? formatNum(selectedObjs[0].transform.scale[1]) : ''}" /></div>
              <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="multi-scale-z" type="text" placeholder="—" value="${sameScale[2] ? formatNum(selectedObjs[0].transform.scale[2]) : ''}" /></div>
            </div>
          </div>
          <div class="field-row" style="display:flex;gap:12px;align-items:center;">
            <label class="checkbox-row">
              <input id="multi-visible" type="checkbox" ${allVis ? 'checked' : ''} />
              <span>Visible</span>
            </label>
            <label class="checkbox-row">
              <input id="multi-locked" type="checkbox" ${allLocked ? 'checked' : ''} />
              <span>Locked</span>
            </label>
          </div>
          <div class="field-row">
            <div class="input-prefix-wrap" data-tooltip="Batch Material">
              <span class="input-prefix">Mat</span>
              <select id="multi-material" aria-label="Batch Material">${matOpts}</select>
            </div>
          </div>
          ${layerRowHtml}
          <div class="field-row">
            <div class="input-prefix-wrap" data-tooltip="Batch Zone">
              <span class="input-prefix">Zone</span>
              <select id="multi-zone" aria-label="Batch Zone">${zoneOpts}</select>
            </div>
          </div>
          <div style="display:flex;gap:4px;margin-top:8px;flex-wrap:wrap;">
            <button id="insp-multi-group" class="primary" type="button" data-tooltip="Group Selected (Ctrl+G)">Group</button>
            <button id="insp-multi-dup" class="icon-btn" type="button" data-tooltip="Duplicate (Ctrl+D)" aria-label="Duplicate">${ICONS.duplicate}</button>
            <button id="insp-multi-del" class="icon-btn danger" type="button" data-tooltip="Delete (Del)" aria-label="Delete">${ICONS.trash}</button>
          </div>
        </div>
      </div>
    `;

    const nonContainerIds = selectedObjs
      .filter((o) => o.type !== 'group' && o.type !== 'building')
      .map((o) => o.objectId);
    if (nonContainerIds.length > 0) {
      const multiMatAcc = this._buildAccordion(
        'material',
        'Material',
        (accBody) => {
          renderMaterialSectionBody({
            container: accBody,
            ui,
            ws,
            objectIds: nonContainerIds,
          });
        },
        { searchTerms: 'material base color map texture repeat x y roughness' }
      );
      if (multiMatAcc) body.appendChild(multiMatAcc);
    }

    const visCheck = body.querySelector('#multi-visible');
    if (visCheck) visCheck.indeterminate = someVis && !allVis;
    const lockCheck = body.querySelector('#multi-locked');
    if (lockCheck) lockCheck.indeterminate = someLocked && !allLocked;

    body.querySelectorAll('[data-pick-id]').forEach((btn) => {
      btn.addEventListener('click', () => ws.setSelection([btn.dataset.pickId], { primaryId: btn.dataset.pickId }));
    });

    body.querySelector('#multi-pos-mode-abs')?.addEventListener('click', () => {
      this._multiPosMode = 'absolute';
      this._renderMultiSelect(body, ws.getSelection());
    });
    body.querySelector('#multi-pos-mode-off')?.addEventListener('click', () => {
      this._multiPosMode = 'offset';
      this._renderMultiSelect(body, ws.getSelection());
    });

    const bindBatchAxis = (inputId, tfField, axisIdx, { allowOffset = false, minVal = -Infinity } = {}) => {
      const inp = body.querySelector(inputId);
      inp?.addEventListener('change', () => {
        const raw = inp.value.trim();
        if (!raw) return;
        const val = Number(raw);
        if (!Number.isFinite(val) || val <= minVal) {
          inp.classList.add('invalid');
          return;
        }
        inp.classList.remove('invalid');
        const useOffset = allowOffset && this._multiPosMode === 'offset';
        try {
          const updates = selectedObjs.map((o) => {
            const nextVec = [...o.transform[tfField]];
            nextVec[axisIdx] = useOffset ? formatNum(nextVec[axisIdx] + val) : val;
            return {
              objectId: o.objectId,
              patch: { transform: { ...o.transform, [tfField]: nextVec } },
            };
          });
          ui.commandManager.execute(
            new UpdateObjectsBatchCommand({
              updates,
              label: `Batch ${tfField}.${['X', 'Y', 'Z'][axisIdx]}`,
            })
          );
        } catch (err) {
          ui.showToast(err.message, true);
        }
      });
    };
    bindBatchAxis('#multi-pos-x', 'position', 0, { allowOffset: true });
    bindBatchAxis('#multi-pos-y', 'position', 1, { allowOffset: true });
    bindBatchAxis('#multi-pos-z', 'position', 2, { allowOffset: true });
    bindBatchAxis('#multi-rot-x', 'rotation', 0);
    bindBatchAxis('#multi-rot-y', 'rotation', 1);
    bindBatchAxis('#multi-rot-z', 'rotation', 2);
    bindBatchAxis('#multi-scale-x', 'scale', 0, { minVal: 0 });
    bindBatchAxis('#multi-scale-y', 'scale', 1, { minVal: 0 });
    bindBatchAxis('#multi-scale-z', 'scale', 2, { minVal: 0 });

    visCheck?.addEventListener('change', (e) => {
      const checked = e.target.checked;
      ui.commandManager.execute(
        new UpdateObjectsBatchCommand({
          updates: selectedObjs.map((o) => ({
            objectId: o.objectId,
            patch: { visible: checked },
          })),
          label: `Batch Visible (${selectedObjs.length})`,
        })
      );
    });

    lockCheck?.addEventListener('change', (e) => {
      const checked = e.target.checked;
      ui.commandManager.execute(
        new UpdateObjectsBatchCommand({
          updates: selectedObjs.map((o) => ({
            objectId: o.objectId,
            patch: { locked: checked },
          })),
          label: `Batch Locked (${selectedObjs.length})`,
        })
      );
    });

    body.querySelector('#multi-material')?.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === '__MIXED__') return;
      ui.commandManager.execute(
        new AssignObjectMaterialCommand({
          objectIds: selection,
          materialRef: val || null,
        })
      );
    });

    body.querySelector('#multi-layer')?.addEventListener('change', (e) => {
      const layerId = e.target.value;
      if (!layerId) return;
      ui.commandManager.execute(
        new UpdateObjectsBatchCommand({
          updates: selectedObjs.map((o) => ({
            objectId: o.objectId,
            patch: { layerId },
          })),
          label: `Batch Layer (${selectedObjs.length})`,
        })
      );
    });

    body.querySelector('#multi-zone')?.addEventListener('change', (e) => {
      const targetZoneId = e.target.value;
      if (!targetZoneId) return;
      try {
        ui.commandManager.execute(
          new ChangeObjectsZoneBatchCommand({
            objectIds: selection,
            targetZoneId,
          })
        );
      } catch (err) {
        ui.showToast(err.message, true);
      }
    });

    body.querySelector('#insp-multi-group')?.addEventListener('click', () => ui.groupSelection());
    body.querySelector('#insp-multi-dup')?.addEventListener('click', () => {
      ui.commandManager.execute(new DuplicateObjectCommand({ objectIds: selection }));
    });
    body.querySelector('#insp-multi-del')?.addEventListener('click', () => {
      ui.requestDeleteMultiple(selection);
    });
  }

  _buildEnvironmentSummaryCard(env) {
    const ui = this.ui;
    const entry = GENERATOR_REGISTRY.environment;
    const card = document.createElement('div');
    card.className = 'accordion-group';
    card.innerHTML = `
      <div class="accordion-header"><span>Environment</span></div>
      <div class="accordion-body">
        <div id="env-sky-drop" class="field-row" tabindex="0" aria-label="Drop panorama texture here" style="border:1px dashed var(--border-color);padding:8px;border-radius:4px;">Sky: ${ui._escape(env.sky?.textureAssetId ? (ui.worldState.getAsset(env.sky.textureAssetId)?.name || 'Missing asset') : env.sky?.mode || 'Procedural')} · Drop panorama here</div>
        <div class="field-row">
          <div class="input-prefix-wrap" data-tooltip="Look preset">
            <span class="input-prefix">Look</span>
            <select id="env-look" aria-label="Look preset">
              ${['stylized_forest_day', 'golden_hour', 'overcast', 'foggy_morning', 'dusk', 'night_moon', 'desert_noon', 'snow_day'].map((look) => `<option value="${look}"${(env.look || 'stylized_forest_day') === look ? ' selected' : ''}>${look.replaceAll('_', ' ')}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="input-prefix-wrap" data-tooltip="Time of Day">
            <span class="input-prefix">Time</span>
            <select id="env-time-of-day" aria-label="Time of Day">
              ${entry.schema.fields.timeOfDay.options
                .map(
                  (opt) =>
                    `<option value="${opt}"${env.timeOfDay === opt ? ' selected' : ''}>${opt}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap" data-tooltip="Sun Intensity">
            <span class="input-prefix">Sun</span>
            <input id="env-sun-intensity" type="number" min="0" max="10" step="0.1" value="${Number(env.sunIntensity ?? 2)}" placeholder="2.0" aria-label="Sun Intensity" />
          </div>
          <div class="input-prefix-wrap" data-tooltip="Ambient Light">
            <span class="input-prefix">Amb</span>
            <input id="env-ambient" type="number" min="0" max="4" step="0.05" value="${Number(env.ambient ?? 0.75)}" placeholder="0.75" aria-label="Ambient" />
          </div>
        </div>
        <div class="form-grid-2 field-row">
          <label class="checkbox-field"><input id="env-ibl" type="checkbox"${env.ambientSettings?.ibl ? ' checked' : ''} /> Sky IBL</label>
          <label class="checkbox-field"><input id="env-clouds-on" type="checkbox"${env.clouds?.on ? ' checked' : ''} /> Clouds</label>
        </div>
        <div class="field-row">
          <div class="input-prefix-wrap" data-tooltip="Procedural cloud coverage">
            <span class="input-prefix">Clouds</span>
            <input id="env-cloud-coverage" type="number" min="0" max="1" step="0.05" value="${Number(env.clouds?.coverage ?? 0.45)}" aria-label="Cloud coverage" />
          </div>
        </div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap" data-tooltip="Sun elevation in degrees">
            <span class="input-prefix">Elev°</span>
            <input id="env-sun-elevation" type="number" min="-90" max="90" step="1" value="${Number(env.sky?.sunElevation ?? 28)}" aria-label="Sun elevation" />
          </div>
          <div class="input-prefix-wrap" data-tooltip="Sun azimuth in degrees">
            <span class="input-prefix">Az°</span>
            <input id="env-sun-azimuth" type="number" min="0" max="360" step="1" value="${Number(env.sky?.sunAzimuth ?? 140)}" aria-label="Sun azimuth" />
          </div>
        </div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap" data-tooltip="Fog mode">
            <span class="input-prefix">Fog</span>
            <select id="env-fog-mode" aria-label="Fog mode">
              ${['none', 'exp2', 'height'].map((mode) => `<option value="${mode}"${(env.fog?.mode || 'exp2') === mode ? ' selected' : ''}>${mode}</option>`).join('')}
            </select>
          </div>
          <div class="input-prefix-wrap" data-tooltip="Quality preset">
            <span class="input-prefix">Quality</span>
            <select id="env-quality" aria-label="Quality">
              ${['auto', 'low', 'medium', 'high', 'ultra'].map((q) => `<option value="${q}"${(env.quality || 'auto') === q ? ' selected' : ''}>${q}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="input-prefix-wrap" data-tooltip="Fog Density">
            <span class="input-prefix">Fog</span>
            <input id="env-fog-density" type="number" min="0" max="0.05" step="0.0005" value="${Number(env.fog?.density ?? 0.0025)}" placeholder="0.0025" aria-label="Fog Density" />
          </div>
        </div>
        <div style="display:flex;gap:4px;margin-top:6px;">
          <button id="env-open-lt-btn" type="button" data-tooltip="Open Lighting &amp; Time Panel">Day/Night ☀</button>
          <button id="env-apply-btn" class="primary" type="button" style="flex:1;" data-tooltip="Apply Environment">Apply</button>
          <button id="env-reset-btn" class="icon-btn danger" type="button" data-tooltip="Reset Environment" aria-label="Reset Environment">${ICONS.refresh}</button>
        </div>
      </div>
    `;

    card.querySelector('#env-open-lt-btn')?.addEventListener('click', () => {
      ui.setLightingPanelOpen?.(true);
    });

    const skyDrop = card.querySelector('#env-sky-drop');
    skyDrop?.addEventListener('dragover', (event) => {
      const assetId = event.dataTransfer?.getData('application/x-tbeat-asset') || ui._draggedAssetId;
      const asset = assetId && ui.worldState.getAsset(assetId);
      if (asset?.type === 'texture' && asset.usage === 'Panorama (bầu trời)') {
        event.preventDefault();
        skyDrop.classList.add('drop-active');
      }
    });
    skyDrop?.addEventListener('dragleave', () => skyDrop.classList.remove('drop-active'));
    skyDrop?.addEventListener('drop', (event) => {
      event.preventDefault();
      skyDrop.classList.remove('drop-active');
      const assetId = event.dataTransfer?.getData('application/x-tbeat-asset') || ui._draggedAssetId;
      const asset = assetId && ui.worldState.getAsset(assetId);
      if (!asset || asset.type !== 'texture' || asset.usage !== 'Panorama (bầu trời)') {
        ui.showToast('Sky chỉ nhận texture Panorama (bầu trời).', true);
        return;
      }
      const current = ui.worldState.getEnvironment() || {};
      ui.commandManager.execute(new SetEnvironmentCommand({ environment: { ...current, sky: { ...(current.sky || {}), mode: 'panorama', textureAssetId: asset.assetId, textureHash: asset.hash, rotation: 0, exposure: 1 }, ambientSettings: { ...(current.ambientSettings || {}), ibl: true } }, label: 'Assign Panorama Sky' }));
    });

    const lookValues = {
      stylized_forest_day: { elevation: 28, azimuth: 140, sun: 3, ambient: 0.75, fog: 0.008, mode: 'height', color: '#ffd89a' },
      golden_hour: { elevation: 8, azimuth: 115, sun: 2.4, ambient: 0.55, fog: 0.004, mode: 'exp2', color: '#ffad70' },
      overcast: { elevation: 55, azimuth: 140, sun: 1.1, ambient: 0.9, fog: 0.006, mode: 'exp2', color: '#dce3eb' },
      foggy_morning: { elevation: 5, azimuth: 90, sun: 1.5, ambient: 0.65, fog: 0.012, mode: 'height', color: '#ffd8b0' },
      dusk: { elevation: -3, azimuth: 260, sun: 0.7, ambient: 0.45, fog: 0.006, mode: 'exp2', color: '#ff805f' },
      night_moon: { elevation: -18, azimuth: 180, sun: 0.15, ambient: 0.3, fog: 0.003, mode: 'exp2', color: '#a8c6ff' },
      desert_noon: { elevation: 72, azimuth: 175, sun: 3.2, ambient: 0.8, fog: 0.001, mode: 'none', color: '#fff2d1' },
      snow_day: { elevation: 35, azimuth: 145, sun: 2.1, ambient: 0.95, fog: 0.002, mode: 'exp2', color: '#fff9eb' },
    };
    card.querySelector('#env-look')?.addEventListener('change', (event) => {
      const values = lookValues[event.target.value];
      if (!values) return;
      card.querySelector('#env-sun-elevation').value = values.elevation;
      card.querySelector('#env-sun-azimuth').value = values.azimuth;
      card.querySelector('#env-sun-intensity').value = values.sun;
      card.querySelector('#env-ambient').value = values.ambient;
      card.querySelector('#env-fog-density').value = values.fog;
      card.querySelector('#env-fog-mode').value = values.mode;
    });

    card.querySelector('#env-apply-btn')?.addEventListener('click', () => {
      const timeOfDay = card.querySelector('#env-time-of-day')?.value || env.timeOfDay;
      const sunIntensity = Number(card.querySelector('#env-sun-intensity')?.value);
      const ambient = Number(card.querySelector('#env-ambient')?.value);
      const density = Number(card.querySelector('#env-fog-density')?.value);
      const look = card.querySelector('#env-look')?.value;
      const sunElevation = Number(card.querySelector('#env-sun-elevation')?.value);
      const sunAzimuth = Number(card.querySelector('#env-sun-azimuth')?.value);
      const fogMode = card.querySelector('#env-fog-mode')?.value;
      const quality = card.querySelector('#env-quality')?.value;
      const ibl = card.querySelector('#env-ibl')?.checked;
      const cloudsOn = card.querySelector('#env-clouds-on')?.checked;
      const cloudCoverage = Number(card.querySelector('#env-cloud-coverage')?.value);
      const { params } = entry.validate({
        ...env,
        timeOfDay,
        look,
        quality,
        sunColor: lookValues[look]?.color || env.sunColor,
        ambientSettings: { ...(env.ambientSettings || {}), ibl },
        clouds: { ...(env.clouds || {}), on: cloudsOn, coverage: cloudCoverage },
        sky: { ...(env.sky || {}), sunElevation, sunAzimuth },
        sunIntensity,
        ambient,
        fog: { ...(env.fog || {}), mode: fogMode, density },
      });
      ui.commandManager.execute(
        new SetEnvironmentCommand({ environment: params, label: 'Update World Environment' })
      );
    });

    card.querySelector('#env-reset-btn')?.addEventListener('click', () => {
      ui.commandManager.execute(
        new SetEnvironmentCommand({ environment: null, label: 'Reset World Environment' })
      );
    });

    return card;
  }

  _buildProceduralSection(obj) {
    const ui = this.ui;
    const ws = ui.worldState;
    const gen = obj.generator || {};
    const entry = GENERATOR_REGISTRY[gen.type];
    if (!entry) return null;

    const params = gen.params || {};
    const cost = entry.estimateCost(params);

    const commitUpdate = (paramsPatch, nextSeed = undefined, { mayChangeHeight = false, debounce = false } = {}) => {
      const run = () => {
        const latest = ws.getObject(obj.objectId);
        if (!latest) return;
        const hasSnappedInZone =
          mayChangeHeight &&
          (latest.type === 'terrain' || latest.type === 'ground') &&
          ws.getObjectsInZone(latest.zoneId).some(
            (o) => o.objectId !== latest.objectId && o.metadata?.snapped === true
          );
        if (hasSnappedInZone) {
          this._pendingResnapZoneId = latest.zoneId;
        }
        ui.commandManager.execute(
          new UpdateProceduralParamsCommand({
            objectId: obj.objectId,
            paramsPatch,
            seed: nextSeed,
          })
        );
      };

      clearTimeout(this._procDebounceTimer);
      if (debounce) {
        this._procDebounceTimer = setTimeout(run, 180);
      } else {
        run();
      }
    };

    return this._buildAccordion(
      'procedural',
      `Procedural: ${entry.schema?.label || gen.type}`,
      (accBody) => {
        const costBar = document.createElement('div');
        costBar.className = 'proc-cost-bar';
        costBar.innerHTML = `<span>~${cost.triangles.toLocaleString()} tris • ${cost.vertices.toLocaleString()} verts</span><span>v${gen.version || 1}</span>`;
        accBody.appendChild(costBar);

        if (
          this._pendingResnapZoneId &&
          this._pendingResnapZoneId === obj.zoneId &&
          (obj.type === 'terrain' || obj.type === 'ground')
        ) {
          const snappedCount = ws
            .getObjectsInZone(obj.zoneId)
            .filter((o) => o.objectId !== obj.objectId && o.metadata?.snapped === true).length;
          if (snappedCount > 0) {
            const banner = document.createElement('div');
            banner.className = 'proc-resnap-banner';
            banner.id = 'proc-resnap-banner';
            banner.innerHTML = `
              <span>Cập nhật vị trí ${snappedCount} Object đã bám địa hình theo địa hình mới?</span>
              <div style="display:flex;gap:4px;">
                <button id="btn-proc-resnap-yes" class="primary" type="button">Cập nhật</button>
                <button id="btn-proc-resnap-no" type="button">Giữ nguyên</button>
              </div>
            `;
            banner.querySelector('#btn-proc-resnap-yes')?.addEventListener('click', () => {
              this._pendingResnapZoneId = null;
              ui.commandManager.execute(new ResnapToSurfaceCommand({ zoneId: obj.zoneId }));
              ui.showToast(`Đã cập nhật vị trí ${snappedCount} Object theo địa hình mới.`);
            });
            banner.querySelector('#btn-proc-resnap-no')?.addEventListener('click', () => {
              this._pendingResnapZoneId = null;
              this.render();
            });
            accBody.appendChild(banner);
          }
        }

        const heightFields = new Set(['size', 'center', 'resolution', 'maxHeight', 'noise']);

        const renderField = (fieldKey, spec, currentVal, onChangeVal) => {
          const mayChangeHeight = heightFields.has(fieldKey) || fieldKey.startsWith('noise.');
          const row = document.createElement('div');
          row.className = 'field-row';
          row.dataset.searchTerms = `procedural ${gen.type} ${fieldKey} ${spec.label || ''}`;
          const fieldLabel = spec.label || fieldKey;
          const shortPrefix = fieldLabel.length > 10 ? fieldKey.split('.').pop().slice(0, 6) : fieldLabel;

          if (spec.type === 'material') {
            const mats = ws.getMaterials();
            const wrap = document.createElement('div');
            wrap.className = 'input-prefix-wrap';
            wrap.dataset.tooltip = fieldLabel;
            const prefix = document.createElement('span');
            prefix.className = 'input-prefix';
            prefix.textContent = 'Mat PBR';
            const sel = document.createElement('select');
            sel.id = `proc-field-${fieldKey}`;
            sel.setAttribute('aria-label', fieldLabel);
            sel.innerHTML = `<option value="">Default Preset (${ui._escape(params.preset || 'grass')})</option>${mats.map((m) => `<option value="${ui._escape(m.materialId)}"${currentVal === m.materialId ? ' selected' : ''}>${ui._escape(m.name)}</option>`).join('')}`;
            sel.addEventListener('change', () => {
              onChangeVal(sel.value || null, { mayChangeHeight: false });
            });
            wrap.append(prefix, sel);
            row.appendChild(wrap);

            const texAssets = ws.getAssets().filter((a) => a.type === 'texture');
            if (texAssets.length > 0 && obj.type === 'ground') {
              const quickRow = document.createElement('div');
              quickRow.style.display = 'flex';
              quickRow.style.gap = '4px';
              quickRow.style.marginTop = '4px';
              const texSel = document.createElement('select');
              texSel.id = 'proc-field-mat-from-tex-select';
              texSel.setAttribute('aria-label', 'Quick Apply Texture to Ground');
              texSel.style.flex = '1';
              texSel.innerHTML = `<option value="">+ Từ Texture (tạo Material)...</option>${texAssets.map((t) => `<option value="${ui._escape(t.assetId)}">${ui._escape(t.name)}</option>`).join('')}`;
              const texApplyBtn = document.createElement('button');
              texApplyBtn.type = 'button';
              texApplyBtn.id = 'proc-field-mat-from-tex-btn';
              texApplyBtn.textContent = 'Áp Texture';
              texApplyBtn.addEventListener('click', () => {
                if (!texSel.value) {
                  ui.showToast('Hãy chọn một Texture trong danh sách.', true);
                  return;
                }
                try {
                  const created = ui.commandManager.execute(new CreateMaterialFromTextureCommand({
                    textureAssetId: texSel.value,
                    groundObjectId: obj.objectId,
                  }));
                  ui.showToast(`Đã tạo Material "${created.name}" và gán lên ${obj.name}.`);
                } catch (err) {
                  ui.showToast(err.message, true);
                }
              });
              quickRow.append(texSel, texApplyBtn);
              row.appendChild(quickRow);
            }
          } else if (spec.type === 'select') {
            const wrap = document.createElement('div');
            wrap.className = 'input-prefix-wrap';
            wrap.dataset.tooltip = fieldLabel;
            const prefix = document.createElement('span');
            prefix.className = 'input-prefix';
            prefix.textContent = shortPrefix;
            const sel = document.createElement('select');
            sel.id = `proc-field-${fieldKey}`;
            sel.setAttribute('aria-label', fieldLabel);
            for (const optVal of spec.options || []) {
              const opt = document.createElement('option');
              opt.value = String(optVal);
              opt.textContent = String(optVal);
              if (String(currentVal) === String(optVal)) opt.selected = true;
              sel.appendChild(opt);
            }
            sel.addEventListener('change', () => {
              const next = typeof spec.options?.[0] === 'number' ? Number(sel.value) : sel.value;
              onChangeVal(next, { mayChangeHeight });
            });
            wrap.append(prefix, sel);
            row.appendChild(wrap);
          } else if (spec.type === 'boolean') {
            const chkLbl = document.createElement('label');
            chkLbl.className = 'checkbox-row';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.id = `proc-field-${fieldKey}`;
            cb.checked = Boolean(currentVal);
            cb.addEventListener('change', () => {
              onChangeVal(cb.checked, { mayChangeHeight });
            });
            const sp = document.createElement('span');
            sp.textContent = fieldLabel;
            chkLbl.append(cb, sp);
            row.appendChild(chkLbl);
          } else if (spec.type === 'vec2') {
            const head = document.createElement('div');
            head.className = 'tf-row-head';
            head.innerHTML = `<span class="tf-row-title">${ui._escape(fieldLabel)}</span>`;
            const grid = document.createElement('div');
            grid.className = 'proc-vec2-grid';
            const vals = Array.isArray(currentVal) ? currentVal : spec.default || [0, 0];
            const axes = fieldKey === 'size' ? ['W', 'D'] : ['X', 'Z'];
            const inputs = axes.map((ax, idx) => {
              const cell = document.createElement('div');
              cell.className = 'vec3-cell';
              const tag = document.createElement('span');
              tag.className = `axis-tag ${idx === 0 ? 'axis-x' : 'axis-z'}`;
              tag.textContent = ax;
              const inp = document.createElement('input');
              inp.type = 'number';
              inp.id = `proc-field-${fieldKey}-${idx}`;
              inp.min = String(spec.min?.[idx] ?? -10000);
              inp.max = String(spec.max?.[idx] ?? 10000);
              inp.step = '1';
              inp.placeholder = '0';
              inp.value = String(formatNum(Number(vals[idx] ?? 0)));
              cell.append(tag, inp);
              grid.appendChild(cell);
              return inp;
            });
            const commitVec2 = () => {
              const v0 = Number(inputs[0].value);
              const v1 = Number(inputs[1].value);
              if (Number.isFinite(v0) && Number.isFinite(v1)) {
                onChangeVal([v0, v1], { mayChangeHeight });
              }
            };
            inputs.forEach((inp) => inp.addEventListener('change', commitVec2));
            row.append(head, grid);
          } else if (spec.type === 'vec3') {
            const head = document.createElement('div');
            head.className = 'tf-row-head';
            head.innerHTML = `<span class="tf-row-title">${ui._escape(fieldLabel)}</span>`;
            const grid = document.createElement('div');
            grid.className = 'vec3-grid';
            const vals = Array.isArray(currentVal) ? currentVal : spec.default || [1, 1, 1];
            const axes = ['X', 'Y', 'Z'];
            const inputs = axes.map((ax, idx) => {
              const cell = document.createElement('div');
              cell.className = 'vec3-cell';
              const tag = document.createElement('span');
              tag.className = `axis-tag axis-${ax.toLowerCase()}`;
              tag.textContent = ax;
              const inp = document.createElement('input');
              inp.type = 'number';
              inp.id = `proc-field-${fieldKey}-${idx}`;
              inp.min = String(spec.min?.[idx] ?? 0.1);
              inp.max = String(spec.max?.[idx] ?? 200);
              inp.step = '0.25';
              inp.placeholder = '1';
              inp.value = String(formatNum(Number(vals[idx] ?? 1)));
              cell.append(tag, inp);
              grid.appendChild(cell);
              return inp;
            });
            const commitVec3 = () => {
              const next = inputs.map((i) => Number(i.value));
              if (next.every(Number.isFinite)) {
                onChangeVal(next, { mayChangeHeight });
              }
            };
            inputs.forEach((inp) => inp.addEventListener('change', commitVec3));
            row.append(head, grid);
          } else if (spec.type === 'color') {
            const wrap = document.createElement('div');
            wrap.style.display = 'flex';
            wrap.style.gap = '6px';
            wrap.style.alignItems = 'center';
            const titleEl = document.createElement('span');
            titleEl.className = 'tf-row-title';
            titleEl.style.flex = '1';
            titleEl.textContent = fieldLabel;
            const inp = document.createElement('input');
            inp.type = 'color';
            inp.id = `proc-field-${fieldKey}`;
            const defaultColorHex = resolveCssVarHex('--text-muted');
            inp.value = /^#[0-9a-fA-F]{6}$/.test(String(currentVal || ''))
              ? currentVal
              : defaultColorHex;
            inp.style.width = '46px';
            inp.style.padding = '2px';
            inp.dataset.tooltip = fieldLabel;
            inp.addEventListener('change', () => onChangeVal(inp.value, { mayChangeHeight: false }));
            const clrBtn = document.createElement('button');
            clrBtn.type = 'button';
            clrBtn.textContent = 'Preset';
            clrBtn.dataset.tooltip = 'Use Preset Color';
            clrBtn.disabled = !currentVal;
            clrBtn.addEventListener('click', () => onChangeVal('', { mayChangeHeight: false }));
            wrap.append(titleEl, inp, clrBtn);
            row.appendChild(wrap);
          } else if (spec.type === 'number_nullable') {
            const wrap = document.createElement('div');
            wrap.className = 'input-prefix-wrap';
            wrap.dataset.tooltip = fieldLabel;
            const prefix = document.createElement('span');
            prefix.className = 'input-prefix';
            prefix.textContent = shortPrefix;
            const inp = document.createElement('input');
            inp.type = 'number';
            inp.id = `proc-field-${fieldKey}`;
            inp.min = String(spec.min ?? -100);
            inp.max = String(spec.max ?? 300);
            inp.step = String(spec.step ?? 0.5);
            inp.placeholder = 'null';
            inp.setAttribute('aria-label', fieldLabel);
            inp.value = currentVal === null || currentVal === undefined ? '' : String(currentVal);
            inp.addEventListener('change', () => {
              const trimmed = inp.value.trim();
              if (!trimmed) onChangeVal(null, { mayChangeHeight: false });
              else if (Number.isFinite(Number(trimmed))) onChangeVal(Number(trimmed), { mayChangeHeight: false });
            });
            wrap.append(prefix, inp);
            row.appendChild(wrap);
          } else {
            const head = document.createElement('div');
            head.className = 'tf-row-head';
            head.innerHTML = `<span class="tf-row-title">${ui._escape(fieldLabel)}</span>`;
            const wrap = document.createElement('div');
            wrap.className = 'proc-range-row';
            const min = spec.min ?? 0;
            const max = spec.max ?? 100;
            const step = spec.step ?? 0.1;
            const val = Number(currentVal ?? spec.default ?? 0);

            const slider = document.createElement('input');
            slider.type = 'range';
            slider.min = String(min);
            slider.max = String(max);
            slider.step = String(step);
            slider.value = String(val);

            const numInp = document.createElement('input');
            numInp.type = 'number';
            numInp.id = `proc-field-${fieldKey}`;
            numInp.min = String(min);
            numInp.max = String(max);
            numInp.step = String(step);
            numInp.placeholder = '0';
            numInp.value = String(formatNum(val));

            slider.addEventListener('input', () => {
              numInp.value = slider.value;
              onChangeVal(Number(slider.value), { mayChangeHeight, debounce: true });
            });
            numInp.addEventListener('change', () => {
              const v = Number(numInp.value);
              if (Number.isFinite(v)) {
                slider.value = String(v);
                onChangeVal(v, { mayChangeHeight, debounce: false });
              }
            });
            wrap.append(slider, numInp);
            row.append(head, wrap);
          }

          accBody.appendChild(row);
        };

        for (const [fKey, fSpec] of Object.entries(entry.schema.fields || {})) {
          if (fKey === 'noise' && !fSpec.type) {
            const curNoise = params.noise || {};
            for (const [nKey, nSpec] of Object.entries(fSpec)) {
              renderField(`noise.${nKey}`, nSpec, curNoise[nKey] ?? nSpec.default, (nextVal, opts) => {
                commitUpdate({ noise: { ...curNoise, [nKey]: nextVal } }, undefined, opts);
              });
            }
          } else {
            renderField(fKey, fSpec, params[fKey] ?? fSpec.default, (nextVal, opts) => {
              commitUpdate({ [fKey]: nextVal }, undefined, opts);
            });
          }
        }

        if (gen.type === 'path' && Array.isArray(params.points)) {
          const ptsRow = document.createElement('div');
          ptsRow.className = 'field-row';
          ptsRow.dataset.searchTerms = 'path points waypoints coordinates';
          const ptsHead = document.createElement('div');
          ptsHead.className = 'tf-row-head';
          ptsHead.innerHTML = `<span class="tf-row-title">Waypoints (${params.points.length})</span>`;
          const addPtBtn = document.createElement('button');
          addPtBtn.type = 'button';
          addPtBtn.className = 'tf-mini-btn icon-only';
          addPtBtn.innerHTML = ICONS.plus;
          addPtBtn.dataset.tooltip = 'Add Waypoint';
          addPtBtn.setAttribute('aria-label', 'Add Waypoint');
          addPtBtn.addEventListener('click', () => {
            const last = params.points[params.points.length - 1] || [0, 0];
            const nextPts = [...params.points.map((pt) => [...pt]), [last[0] + 6, last[1]]];
            commitUpdate({ points: nextPts });
          });
          ptsHead.appendChild(addPtBtn);
          ptsRow.appendChild(ptsHead);

          const ptsList = document.createElement('div');
          ptsList.className = 'proc-points-list';
          params.points.forEach((pt, idx) => {
            const pr = document.createElement('div');
            pr.className = 'proc-point-row';
            const ix = document.createElement('input');
            ix.type = 'number';
            ix.step = '0.5';
            ix.placeholder = 'X';
            ix.value = String(formatNum(pt[0]));
            const iz = document.createElement('input');
            iz.type = 'number';
            iz.step = '0.5';
            iz.placeholder = 'Z';
            iz.value = String(formatNum(pt[1]));
            const updatePt = () => {
              const nx = Number(ix.value);
              const nz = Number(iz.value);
              if (Number.isFinite(nx) && Number.isFinite(nz)) {
                const nextPts = params.points.map((p, i) => (i === idx ? [nx, nz] : [...p]));
                commitUpdate({ points: nextPts });
              }
            };
            ix.addEventListener('change', updatePt);
            iz.addEventListener('change', updatePt);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'tf-mini-btn icon-only';
            delBtn.innerHTML = ICONS.close;
            delBtn.dataset.tooltip = 'Remove Waypoint';
            delBtn.setAttribute('aria-label', 'Remove Waypoint');
            delBtn.disabled = params.points.length <= 2;
            delBtn.addEventListener('click', () => {
              if (params.points.length <= 2) return;
              const nextPts = params.points.filter((_, i) => i !== idx);
              commitUpdate({ points: nextPts });
            });
            pr.append(ix, iz, delBtn);
            ptsList.appendChild(pr);
          });
          ptsRow.appendChild(ptsList);
          accBody.appendChild(ptsRow);
        }

        // Seed & Regenerate / Reset controls
        const seedRow = document.createElement('div');
        seedRow.className = 'field-row';
        seedRow.dataset.searchTerms = 'seed regenerate reset procedural';
        seedRow.innerHTML = `
          <div style="display:flex;gap:4px;">
            <div class="input-prefix-wrap" style="width:104px;" data-tooltip="Seed">
              <span class="input-prefix">Seed</span>
              <input id="proc-seed-input" type="number" min="1" step="1" value="${Number(gen.seed ?? params.seed ?? 12345)}" placeholder="12345" aria-label="Seed" />
            </div>
            <button id="btn-proc-regenerate" class="primary" type="button" style="flex:1;" data-tooltip="New Seed & Regenerate">Regenerate</button>
            <button id="btn-proc-reset" class="icon-btn" type="button" data-tooltip="Reset Parameters" aria-label="Reset Parameters">${ICONS.refresh}</button>
          </div>
        `;
        const seedInp = seedRow.querySelector('#proc-seed-input');
        seedInp?.addEventListener('change', () => {
          const val = Math.floor(Math.abs(Number(seedInp.value))) || 12345;
          commitUpdate(null, val, { mayChangeHeight: obj.type === 'terrain' });
        });
        seedRow.querySelector('#btn-proc-regenerate')?.addEventListener('click', () => {
          const nextSeed = Math.floor(10000 + Math.random() * 89999);
          commitUpdate(null, nextSeed, { mayChangeHeight: obj.type === 'terrain' });
        });
        seedRow.querySelector('#btn-proc-reset')?.addEventListener('click', () => {
          const def = getDefaultGeneratorParams(gen.type, {}, 12345);
          commitUpdate(def.params, def.seed, { mayChangeHeight: obj.type === 'terrain' || obj.type === 'ground' });
        });
        accBody.appendChild(seedRow);
      },
      { searchTerms: `procedural ${gen.type} params seed regenerate` }
    );
  }
}
