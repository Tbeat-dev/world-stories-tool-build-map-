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
  ChangeObjectZoneCommand,
  DuplicateObjectCommand,
  ReparentObjectCommand,
  UpdateObjectCollisionCommand,
  UpdateObjectCommand,
  UpdateObjectsBatchCommand,
  runWorldTransaction,
} from '../commands.js';
import { isAiObject, isEditedAiObject } from '../ai/provenance.js';
import { ICONS, STRINGS } from '../strings.js';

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
      rendering: true,
      asset: true,
      hierarchy: true,
      zoneCollision: true,
      metadata: false,
      general: true,
      advanced: false,
    };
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
      if (ui.selectedWorldEntity && ui.renderWorldEntityInspector(body)) {
        return;
      }
      if (ui.el.inspectorHeaderEdit) ui.el.inspectorHeaderEdit.style.display = 'none';
      if (ui.el.btnInspectorLock) ui.el.btnInspectorLock.style.display = 'none';
      if (ui.el.inspectorTabs) ui.el.inspectorTabs.style.display = 'none';
      body.innerHTML = `<div class="inspector-empty">${ICONS.cube}<span>${STRINGS.empty.inspector}</span></div>`;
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
          const lbl = document.createElement('label');
          lbl.className = 'field-label';
          lbl.style.marginBottom = '0';
          lbl.textContent = labelText;

          const actions = document.createElement('div');
          actions.className = 'tf-row-actions';

          if (key === 'position') {
            const spaceBtn = document.createElement('button');
            spaceBtn.type = 'button';
            spaceBtn.id = 'btn-details-loc-space';
            spaceBtn.className = `tf-mini-btn${this.locationSpace === 'local' ? ' active' : ''}`;
            spaceBtn.textContent = this.locationSpace === 'local' ? 'Local' : 'World';
            spaceBtn.title = 'Chuyển Location giữa World và Local';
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
            lockBtn.className = `tf-mini-btn${this.uniformScaleLock ? ' active' : ''}`;
            lockBtn.textContent = '🔗';
            lockBtn.title = 'Khóa tỉ lệ đồng nhất (Uniform Scale)';
            lockBtn.addEventListener('click', () => {
              this.uniformScaleLock = !this.uniformScaleLock;
              lockBtn.classList.toggle('active', this.uniformScaleLock);
            });
            actions.appendChild(lockBtn);
          }

          const resetBtn = document.createElement('button');
          resetBtn.type = 'button';
          resetBtn.id = `btn-details-reset-${key}`;
          resetBtn.className = 'tf-mini-btn';
          resetBtn.textContent = '↺';
          resetBtn.title = `Reset ${labelText} về mặc định`;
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
            tag.title = STRINGS.tooltips.scrubAxis;
            tag.textContent = axis;

            const input = document.createElement('input');
            input.type = 'text';
            input.inputMode = 'decimal';
            input.id = `inspector-${key}-${axis.toLowerCase()}`;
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

    // 2. Rendering Section
    const isContainer = obj.type === 'group' || obj.type === 'building';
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

        if (!isContainer) {
          const mats = ws.getMaterials();
          const matRow = document.createElement('div');
          matRow.className = 'field-row';
          matRow.dataset.searchTerms = 'material override shader color roughness metalness';
          const matSelOpts = [
            `<option value="">Mặc định Asset (null)</option>`,
            ...mats.map(
              (m) =>
                `<option value="${ui._escape(m.materialId)}"${obj.materialRef === m.materialId ? ' selected' : ''}>${ui._escape(m.name)} (${ui._escape(m.color)})</option>`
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
          assetRow.innerHTML = `<label class="field-label">Static Mesh / Asset</label><div class="readonly-value">null (${obj.type === 'building' ? 'Building' : 'Group'} container)</div>`;
        } else {
          assetRow.innerHTML = `
            <label class="field-label">assetId • Used by: <strong>${assetUsedBy}</strong> Instance(s)</label>
            <div class="readonly-row">
              <div class="readonly-value">${ui._escape(obj.assetId)}${asset ? ` (${ui._escape(asset.name)})` : ''}</div>
              <button id="btn-browse-to-asset" type="button" title="Mở và định vị Asset trong Content Browser">🔍 Browse</button>
            </div>
          `;
          assetRow.querySelector('#btn-browse-to-asset')?.addEventListener('click', () => {
            ui.contentBrowser?.browseToAsset(obj.assetId);
          });
        }
        accBody.appendChild(assetRow);
      },
      { searchTerms: 'asset static mesh model browse' }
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
        const idLbl = document.createElement('label');
        idLbl.className = 'field-label';
        idLbl.textContent = `objectId (${obj.type === 'building' ? 'Building' : obj.type === 'group' ? 'Group' : 'Object'})`;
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
          ui.showToast(`Đã sao chép ${obj.objectId}`);
        });
        roWrap.append(idVal, copyBtn);
        idRow.append(idLbl, roWrap);

        const nameRow = document.createElement('div');
        nameRow.className = 'field-row';
        nameRow.dataset.searchTerms = 'name label rename';
        const nameLabel = document.createElement('label');
        nameLabel.className = 'field-label';
        nameLabel.textContent = 'Name';
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.id = 'inspector-name';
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
        nameRow.append(nameLabel, nameInput);

        const parentRow = document.createElement('div');
        parentRow.className = 'field-row';
        parentRow.dataset.searchTerms = 'parent hierarchy root';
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
        parentRow.append(parentLabel, parentSelect);

        const childRow = document.createElement('div');
        childRow.className = 'field-row';
        childRow.dataset.searchTerms = 'children child hierarchy';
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
              ws.setSelection([child.objectId]);
            });
            childrenWrap.appendChild(chip);
          }
        }
        childRow.append(childrenLabel, childrenWrap);

        accBody.append(idRow, nameRow, parentRow, childRow);
      },
      { searchTerms: 'hierarchy objectid name parent children' }
    );
    if (hierAcc) body.appendChild(hierAcc);

    // 5. Zone & Collision Section
    const zones = ws.getZones();
    const zcAcc = this._buildAccordion(
      'zoneCollision',
      'Zone & Collision',
      (accBody) => {
        const zoneRow = document.createElement('div');
        zoneRow.className = 'field-row';
        zoneRow.dataset.searchTerms = 'zone area level';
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
        zoneRow.append(zoneLbl, zoneSelect);
        accBody.appendChild(zoneRow);

        if (!isContainer) {
          const col = obj.collision || { type: 'box', size: [1, 1, 1] };
          const colRow = document.createElement('div');
          colRow.className = 'field-row';
          colRow.dataset.searchTerms = 'collision physics box bounds';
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
            <label class="field-label">Prefab Link</label>
            <div style="display:flex;gap:4px;align-items:center;">
              <span class="readonly-value" style="flex:1;">${ui._escape(pf?.name || obj.prefabRef.prefabId)}</span>
              <button id="insp-edit-prefab" type="button">Edit</button>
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
      'Tags / Metadata',
      (accBody) => {
        if (obj.type === 'building') {
          const bRow = document.createElement('div');
          bRow.className = 'field-row';
          bRow.dataset.searchTerms = 'building floors tag metadata';
          bRow.innerHTML = `
            <label class="field-label">Building Metadata</label>
            <div style="display:flex;gap:6px;">
              <input id="insp-bldg-floors" type="number" min="1" step="1" value="${Number(obj.metadata?.floors ?? 1)}" style="width:68px;" title="Số tầng" />
              <input id="insp-bldg-tag" type="text" value="${ui._escape(obj.metadata?.tag ?? 'Building')}" placeholder="Tag" style="flex:1;" />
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
          emptyMeta.textContent = 'Metadata trống ({})';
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

    if (this.searchQuery && body.children.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'inspector-empty';
      empty.textContent = `Không tìm thấy thuộc tính khớp "${this.searchQuery}".`;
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

    const samePosX = selectedObjs.every((o) => o.transform.position[0] === selectedObjs[0].transform.position[0]);
    const samePosY = selectedObjs.every((o) => o.transform.position[1] === selectedObjs[0].transform.position[1]);
    const samePosZ = selectedObjs.every((o) => o.transform.position[2] === selectedObjs[0].transform.position[2]);
    const allVis = selectedObjs.every((o) => o.visible);
    const sameZone = selectedObjs.every((o) => o.zoneId === selectedObjs[0].zoneId);
    const zones = ws.getZones();

    const chips = selectedObjs
      .map(
        (o) =>
          `<button type="button" class="chip-btn" data-pick-id="${ui._escape(o.objectId)}">${ui._escape(o.name)}</button>`
      )
      .join('');

    const zoneOpts = [
      `<option value="">— Nhiều Zone —</option>`,
      ...zones.map(
        (z) =>
          `<option value="${ui._escape(z.zoneId)}"${sameZone && selectedObjs[0].zoneId === z.zoneId ? ' selected' : ''}>${ui._escape(z.name)} (${ui._escape(z.zoneId)})</option>`
      ),
    ].join('');

    body.innerHTML = `
      <div class="accordion-group">
        <div class="accordion-header"><span>Multi-Select (${selectedObjs.length} Objects)</span></div>
        <div class="accordion-body">
          <div class="children-chips">${chips}</div>
          <div class="field-row" style="margin-top:8px;">
            <label class="field-label">Batch Location (đặt cùng tọa độ)</label>
            <div class="vec3-grid">
              <div class="vec3-cell"><span class="axis-tag axis-x">X</span><input id="multi-pos-x" type="text" placeholder="—" value="${samePosX ? selectedObjs[0].transform.position[0] : ''}" /></div>
              <div class="vec3-cell"><span class="axis-tag axis-y">Y</span><input id="multi-pos-y" type="text" placeholder="—" value="${samePosY ? selectedObjs[0].transform.position[1] : ''}" /></div>
              <div class="vec3-cell"><span class="axis-tag axis-z">Z</span><input id="multi-pos-z" type="text" placeholder="—" value="${samePosZ ? selectedObjs[0].transform.position[2] : ''}" /></div>
            </div>
          </div>
          <div class="field-row">
            <label class="checkbox-row">
              <input id="multi-visible" type="checkbox" ${allVis ? 'checked' : ''} />
              <span>Visible (${selectedObjs.length} Objects)</span>
            </label>
          </div>
          <div class="field-row">
            <label class="field-label">Batch Zone</label>
            <select id="multi-zone">${zoneOpts}</select>
          </div>
          <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;">
            <button id="insp-multi-group" class="primary" type="button">Group (${selectedObjs.length})</button>
            <button id="insp-multi-dup" type="button">Duplicate</button>
            <button id="insp-multi-del" class="danger" type="button">Delete</button>
          </div>
        </div>
      </div>
    `;

    body.querySelectorAll('[data-pick-id]').forEach((btn) => {
      btn.addEventListener('click', () => ws.setSelection([btn.dataset.pickId]));
    });

    const bindBatchAxis = (inputId, axisIdx) => {
      const inp = body.querySelector(inputId);
      inp?.addEventListener('change', () => {
        const val = Number(inp.value.trim());
        if (!Number.isFinite(val)) {
          inp.classList.add('invalid');
          return;
        }
        inp.classList.remove('invalid');
        const updates = selectedObjs.map((o) => {
          const nextPos = [...o.transform.position];
          nextPos[axisIdx] = val;
          return {
            objectId: o.objectId,
            patch: { transform: { ...o.transform, position: nextPos } },
          };
        });
        ui.commandManager.execute(
          new UpdateObjectsBatchCommand({
            updates,
            label: `Batch Location.${['X', 'Y', 'Z'][axisIdx]}`,
          })
        );
      });
    };
    bindBatchAxis('#multi-pos-x', 0);
    bindBatchAxis('#multi-pos-y', 1);
    bindBatchAxis('#multi-pos-z', 2);

    body.querySelector('#multi-visible')?.addEventListener('change', (e) => {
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

    body.querySelector('#multi-zone')?.addEventListener('change', (e) => {
      const targetZoneId = e.target.value;
      if (!targetZoneId) return;
      runWorldTransaction(ws, () => {
        for (const o of selectedObjs) {
          if (o.zoneId !== targetZoneId) {
            ui.commandManager.execute(
              new ChangeObjectZoneCommand({
                objectId: o.objectId,
                targetZoneId,
              })
            );
          }
        }
      });
    });

    body.querySelector('#insp-multi-group')?.addEventListener('click', () => ui.groupSelection());
    body.querySelector('#insp-multi-dup')?.addEventListener('click', () => {
      ui.commandManager.execute(new DuplicateObjectCommand({ objectIds: selection }));
    });
    body.querySelector('#insp-multi-del')?.addEventListener('click', () => {
      ui.requestDeleteMultiple(selection);
    });
  }
}
