/**
 * UE5 World Outliner Controller
 * Renders 3-column tree rows (Visibility Eye | Item Label | Type),
 * supports column sorting, inline rename (F2 / dblclick label),
 * double-click row to Focus in Viewport, Zone grouping, drag-reparenting,
 * Context Menu (Focus / Rename / Duplicate / Copy ID / Delete), and footer count.
 */

import {
  ChangeObjectZoneCommand,
  DeleteObjectsCommand,
  DuplicateObjectCommand,
  ReparentObjectCommand,
  UpdateObjectCommand,
} from '../commands.js';
import { isAiObject } from '../ai/provenance.js';
import { isProceduralObject } from '../state.js';
import { ICONS, STRINGS } from '../strings.js';

export class OutlinerController {
  constructor({ ui }) {
    this.ui = ui;
    this.sortBy = 'name'; // 'name' | 'type' | 'visible'
    this.sortDir = 'asc';
    this._inlineEditingId = null;
  }

  init() {
    this.el = {
      columns: document.getElementById('outliner-columns'),
      footer: document.getElementById('outliner-footer'),
      ctxFocus: document.getElementById('ctx-focus'),
      ctxCopyId: document.getElementById('ctx-copy-id'),
    };

    this.el.columns?.querySelectorAll('.outliner-col-btn[data-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const col = btn.dataset.sort;
        if (this.sortBy === col) {
          this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          this.sortBy = col;
          this.sortDir = 'asc';
        }
        this.el.columns
          .querySelectorAll('.outliner-col-btn')
          .forEach((b) => b.classList.toggle('active', b === btn));
        this.render();
      });
    });

    this.el.ctxFocus?.addEventListener('click', () => {
      const id = this.ui._ctxTargetObjectId;
      this.ui.el.contextMenu?.classList.remove('open');
      this.ui._ctxTargetObjectId = null;
      if (!id) return;
      this.ui.worldState.setSelection([id]);
      this.ui.viewport.focusSelection();
    });

    this.el.ctxCopyId?.addEventListener('click', () => {
      const id = this.ui._ctxTargetObjectId;
      this.ui.el.contextMenu?.classList.remove('open');
      this.ui._ctxTargetObjectId = null;
      if (!id) return;
      navigator.clipboard?.writeText(id);
      this.ui.showToast(`Đã sao chép ${id}`);
    });
  }

  startInlineRename(objectId) {
    if (!objectId || !this.ui.worldState.hasObject(objectId)) return;
    this._inlineEditingId = objectId;
    this.render();
    const input = this.ui.el.hierarchyList?.querySelector(
      `.tree-item[data-object-id="${objectId}"] .tree-inline-rename`
    );
    if (input) {
      input.focus();
      input.select();
    }
  }

  _sortObjects(list) {
    if (list.length <= 1) return list;
    const dir = this.sortDir === 'desc' ? -1 : 1;
    return [...list].sort((a, b) => {
      if (this.sortBy === 'visible') {
        const av = a.visible ? 1 : 0;
        const bv = b.visible ? 1 : 0;
        if (av !== bv) return (bv - av) * dir;
      } else if (this.sortBy === 'type') {
        const at = (a.type || 'object').localeCompare(b.type || 'object');
        if (at !== 0) return at * dir;
      }
      return a.name.localeCompare(b.name) * dir;
    });
  }

  _formatTypeLabel(obj) {
    if (obj.type === 'building') return 'Building';
    if (obj.type === 'group') return 'Group';
    if (isProceduralObject(obj)) {
      const cap = obj.type.charAt(0).toUpperCase() + obj.type.slice(1);
      return `${cap} · Gen`;
    }
    if (isAiObject(obj)) return 'AI Object';
    return 'Object';
  }

  render() {
    const ui = this.ui;
    const ws = ui.worldState;
    const zones = ws.getZones();
    const activeZoneId = ws.getActiveZoneId();
    const assets = ws.getAssets();

    if (ui.el.zoneActiveSelect) {
      ui.el.zoneActiveSelect.innerHTML = zones
        .map(
          (z) =>
            `<option value="${ui._escape(z.zoneId)}">${ui._escape(z.name)} (${ui._escape(z.zoneId)})</option>`
        )
        .join('');
      ui.el.zoneActiveSelect.value = activeZoneId;
      if (ui.el.btnDelZone) ui.el.btnDelZone.disabled = zones.length <= 1;
    }

    if (ui.el.filterZone) {
      const prevZ = ui.filterZone;
      ui.el.filterZone.innerHTML =
        `<option value="all">All Zones</option>` +
        zones
          .map(
            (z) =>
              `<option value="${ui._escape(z.zoneId)}">${ui._escape(z.name)}</option>`
          )
          .join('');
      ui.el.filterZone.value =
        prevZ === 'all' || zones.some((z) => z.zoneId === prevZ) ? prevZ : 'all';
      ui.filterZone = ui.el.filterZone.value;
    }

    if (ui.el.filterAsset) {
      const prevA = ui.filterAsset;
      ui.el.filterAsset.innerHTML =
        `<option value="all">All Assets</option>` +
        assets
          .map(
            (a) =>
              `<option value="${ui._escape(a.assetId)}">${ui._escape(a.name)}</option>`
          )
          .join('');
      ui.el.filterAsset.value =
        prevA === 'all' || assets.some((a) => a.assetId === prevA) ? prevA : 'all';
      ui.filterAsset = ui.el.filterAsset.value;
    }

    const { objects, hasActiveFilter, matchedIds, visibleIds } =
      ui.getFilteredHierarchyObjects();
    const selection = ws.getSelection();
    const selectionSet = new Set(selection);
    if (ui.el.hierarchyCount) ui.el.hierarchyCount.textContent = String(objects.length);
    if (this.el.footer) {
      this.el.footer.textContent = `${objects.length} objects (${selection.length} selected)`;
    }

    const listEl = ui.el.hierarchyList;
    if (!listEl) return;
    listEl.innerHTML = '';

    if (objects.length === 0 && zones.length <= 1) {
      const empty = document.createElement('div');
      empty.className = 'inspector-empty';
      empty.innerHTML = `${ICONS.cube}<span>${STRINGS.empty.hierarchy}</span>`;
      listEl.appendChild(empty);
      ui._renderWorldEntitiesSection(listEl);
      return;
    }

    const renderedOrderIds = [];

    for (const zone of zones) {
      if (ui.filterZone !== 'all' && zone.zoneId !== ui.filterZone) continue;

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
      zoneHeader.innerHTML = `<span style="flex:1;">${ui._escape(zone.name)} <span class="tree-meta">(${ui._escape(zone.zoneId)})</span></span><span class="badge">${zoneObjects.length}</span>`;
      zoneHeader.addEventListener('click', () => {
        ws.setActiveZoneId(zone.zoneId);
      });
      zoneHeader.addEventListener('dragover', (e) => {
        if (!ui._draggedObjectId) return;
        e.preventDefault();
        zoneHeader.classList.add('drag-over');
      });
      zoneHeader.addEventListener('dragleave', () => {
        zoneHeader.classList.remove('drag-over');
      });
      zoneHeader.addEventListener('drop', (e) => {
        e.preventDefault();
        zoneHeader.classList.remove('drag-over');
        const draggedId = ui._draggedObjectId;
        ui._draggedObjectId = null;
        if (!draggedId) return;
        try {
          ui.commandManager.execute(
            new ChangeObjectZoneCommand({
              objectId: draggedId,
              targetZoneId: zone.zoneId,
            })
          );
        } catch (err) {
          ui.showToast(err.message, true);
        }
      });

      listEl.appendChild(zoneHeader);

      const renderNode = (obj, depth) => {
        if (hasActiveFilter && !visibleIds.has(obj.objectId)) return;

        renderedOrderIds.push(obj.objectId);
        const kids = this._sortObjects(childrenByParent.get(obj.objectId) || []);
        const isCollapsed =
          !hasActiveFilter && ui.collapsedTreeNodes.has(obj.objectId);
        const isContainer = obj.type === 'group' || obj.type === 'building';

        const row = document.createElement('div');
        row.className = `tree-item${isContainer ? ' is-group' : ''}`;
        row.dataset.objectId = obj.objectId;
        if (selectionSet.has(obj.objectId)) row.classList.add('selected');
        if (hasActiveFilter && !matchedIds.has(obj.objectId)) {
          row.classList.add('dimmed');
        }
        row.draggable = this._inlineEditingId !== obj.objectId;

        // Col 1: Visibility Eye button (progressive disclosure on hover or when hidden)
        const eyeBtn = document.createElement('button');
        eyeBtn.type = 'button';
        eyeBtn.className = `tree-eye-btn${obj.visible ? '' : ' is-hidden'}`;
        eyeBtn.dataset.tooltip = STRINGS.tooltips.toggleEye;
        eyeBtn.setAttribute('aria-label', STRINGS.tooltips.toggleEye);
        eyeBtn.innerHTML = obj.visible ? ICONS.eyeOpen : ICONS.eyeOff;
        eyeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          ui.commandManager.execute(
            new UpdateObjectCommand({
              objectId: obj.objectId,
              patch: { visible: !obj.visible },
            })
          );
        });

        // Col 2: Collapse toggle
        const toggleEl = document.createElement('span');
        toggleEl.className = 'tree-toggle';
        toggleEl.textContent = kids.length > 0 ? (isCollapsed ? '▸' : '▾') : '';
        toggleEl.addEventListener('click', (e) => {
          if (kids.length === 0) return;
          e.stopPropagation();
          if (ui.collapsedTreeNodes.has(obj.objectId)) {
            ui.collapsedTreeNodes.delete(obj.objectId);
          } else {
            ui.collapsedTreeNodes.add(obj.objectId);
          }
          this.render();
        });

        // Col 3: Type icon
        const icon = document.createElement('span');
        icon.className = 'tree-icon';
        icon.innerHTML = isContainer
          ? ICONS.grid
          : isProceduralObject(obj)
          ? ICONS.terrain
          : ICONS.cube;

        // Col 4: Label (or inline rename input)
        let labelNode;
        if (this._inlineEditingId === obj.objectId) {
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'tree-inline-rename';
          input.value = obj.name;
          let finished = false;
          const finish = (commit) => {
            if (finished) return;
            finished = true;
            this._inlineEditingId = null;
            const nextName = input.value.trim();
            if (commit && nextName && nextName !== obj.name) {
              try {
                ui.commandManager.execute(
                  new UpdateObjectCommand({
                    objectId: obj.objectId,
                    patch: { name: nextName },
                  })
                );
                return;
              } catch (err) {
                ui.showToast(err.message, true);
              }
            }
            this.render();
          };
          input.addEventListener('click', (e) => e.stopPropagation());
          input.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              finish(true);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              finish(false);
            }
          });
          input.addEventListener('blur', () => finish(true));
          labelNode = input;
        } else {
          const nameEl = document.createElement('span');
          nameEl.className = 'tree-name';
          if (depth > 0) nameEl.style.paddingLeft = `${depth * 12}px`;
          nameEl.textContent =
            obj.type === 'building'
              ? `[B:${obj.metadata?.floors ?? 1}F] ${obj.name}`
              : obj.name;
          nameEl.dataset.tooltip = `${obj.name} (${obj.objectId})`;
          nameEl.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            this.startInlineRename(obj.objectId);
          });
          labelNode = nameEl;
        }

        // Col 5: Type label + progressive-disclosure hover actions
        const rightSlot = document.createElement('div');
        rightSlot.className = 'tree-right-slot';

        const typeEl = document.createElement('span');
        typeEl.className = 'tree-type-col';
        typeEl.textContent = this._formatTypeLabel(obj);

        const hoverActions = document.createElement('div');
        hoverActions.className = 'tree-hover-actions';

        const dupRowBtn = document.createElement('button');
        dupRowBtn.type = 'button';
        dupRowBtn.className = 'tree-action-btn';
        dupRowBtn.dataset.tooltip = STRINGS.tooltips.duplicate;
        dupRowBtn.setAttribute('aria-label', `Duplicate ${obj.name}`);
        dupRowBtn.innerHTML = ICONS.duplicate;
        dupRowBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          try {
            ui.commandManager.execute(
              new DuplicateObjectCommand({ objectIds: [obj.objectId] })
            );
          } catch (err) {
            ui.showToast(err.message, true);
          }
        });

        const delRowBtn = document.createElement('button');
        delRowBtn.type = 'button';
        delRowBtn.className = 'tree-action-btn danger';
        delRowBtn.dataset.tooltip = STRINGS.tooltips.delete;
        delRowBtn.setAttribute('aria-label', `Delete ${obj.name}`);
        delRowBtn.innerHTML = ICONS.trash;
        delRowBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          try {
            ui.commandManager.execute(
              new DeleteObjectsCommand({ objectIds: [obj.objectId] })
            );
          } catch (err) {
            ui.showToast(err.message, true);
          }
        });

        hoverActions.append(dupRowBtn, delRowBtn);
        rightSlot.append(typeEl, hoverActions);

        row.append(eyeBtn, toggleEl, icon, labelNode, rightSlot);

        row.addEventListener('click', (e) => {
          if (this._inlineEditingId === obj.objectId) return;
          if (e.shiftKey && ui._lastClickedHierarchyId) {
            const idxA = renderedOrderIds.indexOf(ui._lastClickedHierarchyId);
            const idxB = renderedOrderIds.indexOf(obj.objectId);
            if (idxA !== -1 && idxB !== -1) {
              const start = Math.min(idxA, idxB);
              const end = Math.max(idxA, idxB);
              ws.setSelection(renderedOrderIds.slice(start, end + 1));
              return;
            }
          }
          if (e.ctrlKey || e.metaKey) {
            const cur = ws.getSelection();
            const next = cur.includes(obj.objectId)
              ? cur.filter((id) => id !== obj.objectId)
              : [...cur, obj.objectId];
            ws.setSelection(next);
            ui._lastClickedHierarchyId = obj.objectId;
            return;
          }
          ui._lastClickedHierarchyId = obj.objectId;
          ws.setSelection([obj.objectId]);
        });

        row.addEventListener('dblclick', (e) => {
          if (e.target?.closest('.tree-name, .tree-eye-btn, .tree-toggle, .tree-inline-rename')) {
            return;
          }
          ws.setSelection([obj.objectId]);
          ui.viewport.focusSelection();
        });

        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          if (!ws.getSelection().includes(obj.objectId)) {
            ws.setSelection([obj.objectId]);
          }
          ui._ctxTargetObjectId = obj.objectId;
          if (ui.el.contextMenu) {
            ui.el.contextMenu.style.left = `${Math.min(e.clientX, window.innerWidth - 175)}px`;
            ui.el.contextMenu.style.top = `${Math.min(e.clientY, window.innerHeight - 150)}px`;
            ui.el.contextMenu.classList.add('open');
          }
        });

        row.addEventListener('dragstart', (e) => {
          ui._draggedObjectId = obj.objectId;
          e.dataTransfer?.setData('text/plain', obj.objectId);
        });
        row.addEventListener('dragend', () => {
          ui._draggedObjectId = null;
        });
        row.addEventListener('dragover', (e) => {
          if (!ui._draggedObjectId || ui._draggedObjectId === obj.objectId) return;
          e.preventDefault();
          row.classList.add('drag-over');
        });
        row.addEventListener('dragleave', () => {
          row.classList.remove('drag-over');
        });
        row.addEventListener('drop', (e) => {
          e.preventDefault();
          row.classList.remove('drag-over');
          const draggedId = ui._draggedObjectId;
          ui._draggedObjectId = null;
          if (!draggedId || draggedId === obj.objectId) return;
          try {
            ui.commandManager.execute(
              new ReparentObjectCommand({
                objectId: draggedId,
                newParentId: obj.objectId,
              })
            );
          } catch (err) {
            ui.showToast(err.message, true);
          }
        });

        listEl.appendChild(row);

        if (!isCollapsed) {
          for (const child of kids) {
            renderNode(child, depth + 1);
          }
        }
      };

      const roots = this._sortObjects(childrenByParent.get(null) || []);
      for (const rootObj of roots) {
        renderNode(rootObj, 0);
      }
    }

    ui._renderWorldEntitiesSection(listEl);
  }
}
