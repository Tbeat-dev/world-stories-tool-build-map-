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
  UpdateLayerCommand,
  UpdateObjectCommand,
  PromoteFoliageInstanceCommand,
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
    this._virtualRows = [];
    this._virtualRowHeight = 28;
  }

  init() {
    this.el = {
      columns: document.getElementById('outliner-columns'),
      footer: document.getElementById('outliner-footer'),
      ctxFocus: document.getElementById('ctx-focus'),
      ctxCopyId: document.getElementById('ctx-copy-id'),
      groupBy: document.getElementById('outliner-group-by'),
    };
    this.el.groupBy?.addEventListener('change', () => this.render());
    this.el.hierarchyList = document.getElementById('hierarchy-list');
    this.el.hierarchyList?.addEventListener('scroll', () => this._renderVirtualWindow());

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

  _setVirtualRows(rows) {
    this._virtualRows = rows;
    this._renderVirtualWindow();
  }

  _renderVirtualWindow() {
    const listEl = this.ui.el.hierarchyList;
    if (!listEl || !this._virtualRows) return;
    const rowHeight = this._virtualRowHeight;
    const visibleCount = Math.max(1, Math.ceil((listEl.clientHeight || 560) / rowHeight));
    const overscan = 24;
    const start = Math.max(0, Math.floor(listEl.scrollTop / rowHeight) - overscan);
    const end = Math.min(this._virtualRows.length, start + visibleCount + overscan * 2);
    const fragment = document.createDocumentFragment();
    if (start > 0) {
      const spacer = document.createElement('div');
      spacer.className = 'outliner-virtual-spacer';
      spacer.style.height = `${start * rowHeight}px`;
      fragment.appendChild(spacer);
    }
    for (let index = start; index < end; index += 1) this._virtualRows[index](fragment);
    if (end < this._virtualRows.length) {
      const spacer = document.createElement('div');
      spacer.className = 'outliner-virtual-spacer';
      spacer.style.height = `${(this._virtualRows.length - end) * rowHeight}px`;
      fragment.appendChild(spacer);
    }
    listEl.replaceChildren(fragment);
    this.ui._renderWorldEntitiesSection(listEl);
  }

  render() {
    const ui = this.ui;
    const ws = ui.worldState;
    const zones = ws.getZones();
    const regions = ws.getRegions();
    const layers = ws.getLayers();
    const isOpenWorld = ws.isOpenWorld;
    const activeZoneId = ws.getActiveZoneId();
    const assets = ws.getAssets();
    const zoneBar = document.querySelector('.zone-bar');
    if (zoneBar) zoneBar.hidden = isOpenWorld;
    const rootDropzone = document.getElementById('root-dropzone');
    if (rootDropzone && isOpenWorld) rootDropzone.textContent = 'Kéo thả vào đây để đưa lên Root';
    if (ui.el.outlinerGroupBy) ui.el.outlinerGroupBy.hidden = !isOpenWorld;
    if (ui.el.filterLayer) ui.el.filterLayer.hidden = !isOpenWorld;
    if (ui.el.btnAddLayer) ui.el.btnAddLayer.hidden = !isOpenWorld;
    if (ui.el.activeLayerSelect) {
      ui.el.activeLayerSelect.hidden = !isOpenWorld;
      ui.el.activeLayerSelect.innerHTML = layers.map((layer) =>
        `<option value="${ui._escape(layer.layerId)}">New: ${ui._escape(layer.name)}</option>`
      ).join('');
      ui.el.activeLayerSelect.value = ws.getActiveLayerId();
    }
    if (ui.el.btnAddRegion) ui.el.btnAddRegion.hidden = !isOpenWorld;
    if (ui.el.btnDeleteRegion) {
      ui.el.btnDeleteRegion.hidden = !isOpenWorld || !ws.getRegion(ui.filterZone);
    }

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
      const filterGroups = isOpenWorld ? regions : zones;
      const filterId = isOpenWorld ? 'regionId' : 'zoneId';
      ui.el.filterZone.title = isOpenWorld ? 'Lọc theo Region' : 'Lọc theo Zone';
      ui.el.filterZone.innerHTML = `<option value="all">${isOpenWorld ? 'All Regions' : 'All Zones'}</option>` +
        filterGroups.map((item) => `<option value="${ui._escape(item[filterId])}">${ui._escape(item.name)}</option>`).join('');
      ui.el.filterZone.value = prevZ === 'all' || filterGroups.some((item) => item[filterId] === prevZ) ? prevZ : 'all';
      ui.filterZone = ui.el.filterZone.value;
    }

    if (ui.el.filterLayer) {
      const prevLayer = ui.filterLayer || 'all';
      ui.el.filterLayer.innerHTML = `<option value="all">All Layers</option>` +
        layers.map((layer) => `<option value="${ui._escape(layer.layerId)}">${ui._escape(layer.name)}</option>`).join('');
      ui.el.filterLayer.value = prevLayer === 'all' || layers.some((layer) => layer.layerId === prevLayer) ? prevLayer : 'all';
      ui.filterLayer = ui.el.filterLayer.value;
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
    const instanceGroups = isOpenWorld ? ws.getInstanceGroupSummaries() : [];
    const groupBy = ui.el.outlinerGroupBy?.value || 'layer';
    const selection = ws.getSelection();
    const selectionSet = new Set(selection);
    if (ui.el.hierarchyCount) ui.el.hierarchyCount.textContent = String(objects.length);
    if (this.el.footer) {
      const foliageCount = instanceGroups.reduce((sum, group) => sum + group.count, 0);
      this.el.footer.textContent = `${objects.length} objects · ${instanceGroups.length} foliage groups / ${foliageCount.toLocaleString()} instances (${selection.length} selected)`;
    }

    const listEl = ui.el.hierarchyList;
    if (!listEl) return;
    listEl.innerHTML = '';

    if (objects.length === 0 && instanceGroups.length === 0 && (isOpenWorld || zones.length <= 1)) {
      const empty = document.createElement('div');
      empty.className = 'inspector-empty';
      empty.innerHTML = `${ICONS.cube}<span>${STRINGS.empty.hierarchy}</span>`;
      listEl.appendChild(empty);
      ui._renderWorldEntitiesSection(listEl);
      return;
    }

    const layerById = new Map(layers.map((layer) => [layer.layerId, layer]));
    let groupEntries;
    if (isOpenWorld) {
      const regionById = new Map(regions.map((region) => [region.regionId, region]));
      const groupsById = new Map();
      const addToGroup = (id, label, object) => {
        if (!groupsById.has(id)) groupsById.set(id, { id, label, objects: [] });
        groupsById.get(id).objects.push(object);
      };
      for (const object of objects) {
        if (groupBy === 'flat') {
          addToGroup('world', 'World', object);
        } else if (groupBy === 'cell') {
          const key = object.cellKey || 'unknown';
          addToGroup(key, `Cell ${key}`, object);
        } else if (groupBy === 'region') {
          const ids = object.regionIds?.length ? object.regionIds : ['none'];
          for (const id of ids) addToGroup(id, id === 'none' ? 'No Region' : (regionById.get(id)?.name || id), object);
        } else {
          const id = object.layerId || layers[0]?.layerId || 'layer_default';
          addToGroup(id, layerById.get(id)?.name || id, object);
        }
      }
      groupEntries = [...groupsById.values()].sort((a, b) => a.label.localeCompare(b.label));
    } else {
      groupEntries = zones.map((zone) => ({
        id: zone.zoneId,
        label: zone.name,
        zone,
        objects: objects.filter((object) => object.zoneId === zone.zoneId),
      }));
    }

    const renderedOrderIds = [];
    const rowRenderers = [];

    for (const group of groupEntries) {
      const zone = group.zone;
      if (isOpenWorld && groupBy === 'region' && ui.filterZone !== 'all' && group.id !== ui.filterZone) continue;
      const zoneObjects = group.objects;
      const childrenByParent = new Map();
      for (const obj of zoneObjects) {
        const key = obj.parentId ?? null;
        if (!childrenByParent.has(key)) childrenByParent.set(key, []);
        childrenByParent.get(key).push(obj);
      }

      const zoneHeader = document.createElement('div');
      zoneHeader.className = isOpenWorld ? 'zone-group-header world-partition-header' : `zone-group-header${
        zone.zoneId === activeZoneId ? ' active-zone' : ''
      }`;
      if (isOpenWorld) zoneHeader.dataset.partitionKey = group.id;
      else zoneHeader.dataset.zoneId = zone.zoneId;
      zoneHeader.innerHTML = `<span style="flex:1;">${ui._escape(group.label)} <span class="tree-meta">(${ui._escape(group.id)})</span></span><span class="badge">${zoneObjects.length}</span>`;
      if (isOpenWorld) {
        if (groupBy === 'layer') {
          const layer = layerById.get(group.id);
          if (layer) {
            const controls = document.createElement('span');
            controls.className = 'layer-group-controls';
            controls.style.display = 'inline-flex';
            controls.style.gap = '4px';
            const visibilityButton = document.createElement('button');
            visibilityButton.type = 'button';
            visibilityButton.className = 'icon-btn';
            visibilityButton.textContent = layer.visible === false ? '◌' : '◉';
            visibilityButton.title = layer.visible === false ? 'Show Layer' : 'Hide Layer';
            visibilityButton.setAttribute('aria-label', visibilityButton.title);
            visibilityButton.addEventListener('click', (event) => {
              event.stopPropagation();
              ui.commandManager.execute(new UpdateLayerCommand({
                layerId: layer.layerId,
                patch: { visible: layer.visible === false },
              }));
            });
            const lockButton = document.createElement('button');
            lockButton.type = 'button';
            lockButton.className = 'icon-btn';
            lockButton.textContent = layer.locked ? '🔒' : '🔓';
            lockButton.title = layer.locked ? 'Unlock Layer' : 'Lock Layer';
            lockButton.setAttribute('aria-label', lockButton.title);
            lockButton.addEventListener('click', (event) => {
              event.stopPropagation();
              ui.commandManager.execute(new UpdateLayerCommand({
                layerId: layer.layerId,
                patch: { locked: !layer.locked },
              }));
            });
            controls.append(visibilityButton, lockButton);
            zoneHeader.appendChild(controls);
          }
        }
        zoneHeader.addEventListener('click', () => {
          if (groupBy === 'region' && group.id !== 'none') {
            ui.filterZone = group.id;
            if (ui.el.filterZone) ui.el.filterZone.value = group.id;
            this.render();
          }
        });
      } else {
        zoneHeader.addEventListener('click', () => ws.setActiveZoneId(zone.zoneId));
        zoneHeader.addEventListener('dragover', (e) => {
          if (!ui._draggedObjectId) return;
          e.preventDefault();
          zoneHeader.classList.add('drag-over');
        });
        zoneHeader.addEventListener('dragleave', () => zoneHeader.classList.remove('drag-over'));
        zoneHeader.addEventListener('drop', (e) => {
          e.preventDefault();
          zoneHeader.classList.remove('drag-over');
          const draggedId = ui._draggedObjectId;
          ui._draggedObjectId = null;
          if (!draggedId) return;
          try {
            ui.commandManager.execute(new ChangeObjectZoneCommand({ objectId: draggedId, targetZoneId: zone.zoneId }));
          } catch (err) {
            ui.showToast(err.message, true);
          }
        });
      }

      rowRenderers.push((fragment) => fragment.appendChild(zoneHeader));

      const renderNode = (obj, depth) => {
        if (hasActiveFilter && !visibleIds.has(obj.objectId)) return;

        renderedOrderIds.push(obj.objectId);
        const kids = this._sortObjects(childrenByParent.get(obj.objectId) || []);
        const isCollapsed =
          !hasActiveFilter && ui.collapsedTreeNodes.has(obj.objectId);
        const isContainer = obj.type === 'group' || obj.type === 'building';

        rowRenderers.push((fragment) => {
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

        fragment.appendChild(row);
        });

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

      const visibleFoliageGroups = instanceGroups.filter((foliageGroup) => {
        if (groupBy === 'cell') return group.id === foliageGroup.cellKey;
        if (groupBy === 'layer') return group.id === foliageGroup.layerId;
        if (groupBy === 'region') return group.id === 'none';
        return groupBy === 'flat';
      });
      for (const foliageGroup of visibleFoliageGroups) {
        const asset = ws.getAsset(foliageGroup.assetId);
        rowRenderers.push((fragment) => {
          const row = document.createElement('div');
          const selectedInstance = ws.getSelectedInstance();
          row.className = `tree-item is-group${selectedInstance?.groupId === foliageGroup.groupId ? ' selected' : ''}`;
          row.dataset.instanceGroupId = foliageGroup.groupId;
          const eye = document.createElement('span');
          eye.className = 'tree-eye-btn';
          eye.textContent = '◉';
          const toggle = document.createElement('span');
          toggle.className = 'tree-toggle';
          const icon = document.createElement('span');
          icon.className = 'tree-icon';
          icon.innerHTML = ICONS.grid;
          const label = document.createElement('span');
          label.className = 'tree-name';
          label.textContent = `${asset?.name || foliageGroup.assetId} · ${foliageGroup.count.toLocaleString()} instances`;
          label.dataset.tooltip = `${foliageGroup.groupId} · Cell ${foliageGroup.cellKey}`;
          const right = document.createElement('div');
          right.className = 'tree-right-slot';
          const type = document.createElement('span');
          type.className = 'tree-type-col';
          type.textContent = 'Foliage';
          const actions = document.createElement('div');
          actions.className = 'tree-hover-actions';
          const promote = document.createElement('button');
          promote.type = 'button';
          promote.className = 'tree-action-btn';
          promote.textContent = '↑';
          promote.title = 'Promote selected instance to Object';
          promote.addEventListener('click', (event) => {
            event.stopPropagation();
            try {
              const selected = ws.getSelectedInstance();
              ui.commandManager.execute(new PromoteFoliageInstanceCommand({
                groupId: foliageGroup.groupId,
                instanceId: selected?.groupId === foliageGroup.groupId ? selected.instanceId : foliageGroup.firstInstanceId,
              }));
            } catch (error) { ui.showToast(error.message, true); }
          });
          actions.append(promote);
          right.append(type, actions);
          row.append(eye, toggle, icon, label, right);
          row.addEventListener('click', () => {
            ws.setSelectedInstance({ groupId: foliageGroup.groupId, instanceId: foliageGroup.firstInstanceId });
          });
          row.addEventListener('dblclick', () => {
            const [x, y, z] = foliageGroup.firstPosition;
            ui.viewport.setOrbitTargetWorldPosition([x, y, z]);
            ui.viewport.setCameraWorldPosition([x + 24, y + 24, z + 24]);
          });
          fragment.appendChild(row);
        });
      }
    }

    this._setVirtualRows(rowRenderers);
  }
}
