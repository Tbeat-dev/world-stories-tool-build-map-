/**
 * UE5 World Outliner Controller
 * Supports:
 * - Multi-select (Click, Ctrl/Cmd+Click, Shift+Click range, Ctrl+Shift+Click append range,
 *   Alt+Click subtree, Ctrl+A visible filtered, Esc clear, Arrow/Shift+Arrow/Left/Right keyboard nav)
 * - Fast incremental DOM selection sync (< 50ms on 2,000+ objects via virtual window)
 * - Multi-object Drag & Drop (custom "N objects" drag badge, insert-before/after/reparent-into,
 *   loop guard, 600ms hover auto-expand, edge auto-scroll, Root drop, Zone header transfer modal)
 * - Progressive disclosure Visibility Eye + Object Lock toggles (batch-aware)
 */

import {
  ChangeObjectsZoneBatchCommand,
  DeleteObjectsCommand,
  DuplicateObjectCommand,
  ReparentObjectsBatchCommand,
  UpdateLayerCommand,
  UpdateObjectCommand,
  UpdateObjectsBatchCommand,
  PromoteFoliageInstanceCommand,
  filterTopSelectedIds,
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
    this._visibleOrderIds = [];
    this._rowIndexById = new Map();
    this._anchorId = null;
    this._focusId = null;
    this._hoverExpandTimer = null;
    this._hoverExpandTargetId = null;
    this._dragBadgeEl = null;
    this._lastVirtualRange = null;
    this._lastDropPlacement = null;
  }

  init() {
    const doc = document;
    this.el = {
      columns: doc.getElementById('outliner-columns'),
      footer: doc.getElementById('outliner-footer'),
      selectedBadge: doc.getElementById('hierarchy-selected-badge'),
      ctxFocus: doc.getElementById('ctx-focus'),
      ctxCopyId: doc.getElementById('ctx-copy-id'),
      groupBy: doc.getElementById('outliner-group-by'),
      hierarchyList: doc.getElementById('hierarchy-list'),
    };
    this.el.groupBy?.addEventListener('change', () => this.render());

    const listEl = this.el.hierarchyList;
    if (listEl) {
      listEl.tabIndex = 0;
      listEl.setAttribute('role', 'tree');
      listEl.setAttribute('aria-multiselectable', 'true');
      listEl.addEventListener('scroll', () => this._renderVirtualWindow());
      listEl.addEventListener('click', (e) => {
        if (
          e.target === listEl ||
          e.target?.classList?.contains('outliner-virtual-spacer') ||
          e.target?.classList?.contains('inspector-empty')
        ) {
          this._anchorId = null;
          this._focusId = null;
          this.ui.worldState.setSelection([]);
        }
      });
      listEl.addEventListener('keydown', (e) => this._handleTreeKeydown(e));
    }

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
      this.ui.worldState.setSelection([id], { primaryId: id });
      this.ui.viewport.focusSelection();
    });

    this.el.ctxCopyId?.addEventListener('click', () => {
      const id = this.ui._ctxTargetObjectId;
      this.ui.el.contextMenu?.classList.remove('open');
      this.ui._ctxTargetObjectId = null;
      if (!id) return;
      const sel = this.ui.worldState.getSelection();
      const textToCopy = sel.length > 1 && sel.includes(id) ? sel.join(', ') : id;
      navigator.clipboard?.writeText(textToCopy);
      this.ui.showToast(`Đã sao chép ${textToCopy}`);
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this._getDraggedIds().length > 0) {
        this._clearDragState();
      }
    });
  }

  getVisibleOrderIds() {
    return [...this._visibleOrderIds];
  }

  _getDoc() {
    return this.el?.hierarchyList?.ownerDocument || this.ui.el?.hierarchyList?.ownerDocument || document;
  }

  _getDraggedIds() {
    if (Array.isArray(this.ui._draggedObjectIds) && this.ui._draggedObjectIds.length > 0) {
      return this.ui._draggedObjectIds;
    }
    return this.ui._draggedObjectId ? [this.ui._draggedObjectId] : [];
  }

  _clearHoverExpandTimer() {
    if (this._hoverExpandTimer) {
      clearTimeout(this._hoverExpandTimer);
      this._hoverExpandTimer = null;
    }
    this._hoverExpandTargetId = null;
  }

  _clearDropIndicators() {
    const listEl = this.el?.hierarchyList || this.ui.el?.hierarchyList;
    listEl?.querySelectorAll('.drag-over, .drag-insert-before, .drag-insert-after, .drag-invalid').forEach((el) => {
      el.classList.remove('drag-over', 'drag-insert-before', 'drag-insert-after', 'drag-invalid');
    });
    this.ui.el?.rootDropzone?.classList.remove('drag-over');
  }

  _clearDragState() {
    this.ui._draggedObjectIds = null;
    this.ui._draggedObjectId = null;
    this._lastDropPlacement = null;
    this._clearHoverExpandTimer();
    this._clearDropIndicators();
    if (this._dragBadgeEl) {
      this._dragBadgeEl.remove();
      this._dragBadgeEl = null;
    }
  }

  _createDragBadge(count, fallbackLabel) {
    const doc = this._getDoc();
    if (this._dragBadgeEl) {
      this._dragBadgeEl.remove();
    }
    const badge = doc.createElement('div');
    badge.className = 'dnd-drag-badge';
    badge.textContent = count > 1 ? `${count} objects` : fallbackLabel;
    doc.body?.appendChild(badge);
    this._dragBadgeEl = badge;
    return badge;
  }

  _canDropDraggedOnto(draggedIds, targetObj, placement) {
    const ws = this.ui.worldState;
    if (!draggedIds || draggedIds.length === 0 || !targetObj) return false;
    const topIds = filterTopSelectedIds(ws, draggedIds);
    if (topIds.length === 0) return false;

    for (const id of topIds) {
      const src = ws.getObject(id);
      if (!src || src.locked === true) return false;
      if (!ws.isOpenWorld && src.zoneId !== targetObj.zoneId) return false;
      if (placement === 'reparent-into') {
        if (id === targetObj.objectId || ws.isDescendant(targetObj.objectId, id)) {
          return false;
        }
      } else {
        const targetParentId = targetObj.parentId ?? null;
        if (targetParentId && (id === targetParentId || ws.isDescendant(targetParentId, id))) {
          return false;
        }
      }
    }
    if (placement === 'reparent-into' && draggedIds.includes(targetObj.objectId)) {
      return false;
    }
    return true;
  }

  _getDropPlacement(row, clientY) {
    const rect = row.getBoundingClientRect();
    const relY = clientY - rect.top;
    const ratio = rect.height > 0 ? relY / rect.height : 0.5;
    if (ratio < 0.25) return 'insert-before';
    if (ratio > 0.75) return 'insert-after';
    return 'reparent-into';
  }

  _autoScrollDuringDrag(clientY) {
    const listEl = this.el?.hierarchyList || this.ui.el?.hierarchyList;
    if (!listEl || !Number.isFinite(clientY) || clientY <= 0) return;
    if (listEl.scrollHeight <= listEl.clientHeight + 2) return;
    const rect = listEl.getBoundingClientRect();
    const edge = Math.min(10, Math.max(4, Math.floor(rect.height * 0.08)));
    if (clientY < rect.top + edge) {
      listEl.scrollTop = Math.max(0, listEl.scrollTop - 12);
    } else if (clientY > rect.bottom - edge) {
      listEl.scrollTop = Math.min(
        listEl.scrollHeight - listEl.clientHeight,
        listEl.scrollTop + 12
      );
    }
  }

  _scrollObjectIntoView(objectId) {
    const listEl = this.el?.hierarchyList || this.ui.el?.hierarchyList;
    if (!listEl || !objectId) return;
    const rowIdx = this._rowIndexById.get(objectId);
    if (rowIdx === undefined) return;
    const top = rowIdx * this._virtualRowHeight;
    const bottom = top + this._virtualRowHeight;
    const viewTop = listEl.scrollTop;
    const viewBottom = viewTop + (listEl.clientHeight || 400);
    if (top < viewTop) {
      listEl.scrollTop = top;
      this._renderVirtualWindow();
    } else if (bottom > viewBottom) {
      listEl.scrollTop = Math.max(0, bottom - (listEl.clientHeight || 400));
      this._renderVirtualWindow();
    }
  }

  _handleTreeKeydown(e) {
    if (this._inlineEditingId) return;
    const tag = e.target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    const ws = this.ui.worldState;
    const order = this._visibleOrderIds;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = (e.key || '').toLowerCase();

    if (ctrl && key === 'a') {
      e.preventDefault();
      e.stopPropagation();
      if (order.length > 0) {
        this._anchorId = order[0];
        this._focusId = order[order.length - 1];
        ws.setSelection(order, { primaryId: this._focusId });
        this.syncSelectionDom();
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      this._clearDragState();
      ws.setSelection([]);
      return;
    }

    if (e.key === 'F2') {
      e.preventDefault();
      const targetId = ws.getPrimarySelectionId?.() || ws.getSelectedObjectId();
      if (targetId) this.startInlineRename(targetId);
      return;
    }

    if (order.length === 0) return;

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const curId = this._focusId && order.includes(this._focusId)
        ? this._focusId
        : ws.getPrimarySelectionId?.() || ws.getSelectedObjectId();
      const curIdx = curId ? order.indexOf(curId) : -1;
      const nextIdx =
        curIdx === -1
          ? delta > 0
            ? 0
            : order.length - 1
          : Math.max(0, Math.min(order.length - 1, curIdx + delta));
      const nextId = order[nextIdx];
      if (!nextId) return;

      this._focusId = nextId;
      if (e.shiftKey) {
        const anchorId = this._anchorId && order.includes(this._anchorId) ? this._anchorId : curId || nextId;
        this._anchorId = anchorId;
        const aIdx = order.indexOf(anchorId);
        const start = Math.min(aIdx, nextIdx);
        const end = Math.max(aIdx, nextIdx);
        ws.setSelection(order.slice(start, end + 1), { primaryId: nextId });
      } else {
        this._anchorId = nextId;
        ws.setSelection([nextId], { primaryId: nextId });
      }
      this._scrollObjectIntoView(nextId);
      this.syncSelectionDom();
      return;
    }

    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const curId = this._focusId || ws.getPrimarySelectionId?.() || ws.getSelectedObjectId();
      if (!curId) return;
      const kids = ws.getChildren(curId);
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowRight') {
        if (kids.length > 0 && this.ui.collapsedTreeNodes.has(curId)) {
          this.ui.collapsedTreeNodes.delete(curId);
          this.render();
        } else if (kids.length > 0) {
          const firstChildId = kids[0].objectId;
          this._focusId = firstChildId;
          this._anchorId = firstChildId;
          ws.setSelection([firstChildId], { primaryId: firstChildId });
          this._scrollObjectIntoView(firstChildId);
        }
      } else {
        if (kids.length > 0 && !this.ui.collapsedTreeNodes.has(curId)) {
          this.ui.collapsedTreeNodes.add(curId);
          this.render();
        } else {
          const obj = ws.getObject(curId);
          if (obj?.parentId && ws.hasObject(obj.parentId)) {
            this._focusId = obj.parentId;
            this._anchorId = obj.parentId;
            ws.setSelection([obj.parentId], { primaryId: obj.parentId });
            this._scrollObjectIntoView(obj.parentId);
          }
        }
      }
    }
  }

  syncSelectionDom() {
    const ui = this.ui;
    const ws = ui.worldState;
    const selection = ws.getSelection();
    const selectionSet = new Set(selection);
    const primaryId = ws.getPrimarySelectionId?.() || selection[0] || null;
    const listEl = this.el?.hierarchyList || ui.el?.hierarchyList;

    if (listEl) {
      const rows = listEl.querySelectorAll('.tree-item[data-object-id]');
      for (const row of rows) {
        const id = row.dataset.objectId;
        const isSelected = selectionSet.has(id);
        row.classList.toggle('selected', isSelected);
        row.classList.toggle('primary-selected', isSelected && id === primaryId);
        row.classList.toggle('focused-row', id === this._focusId);
        row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      }
    }

    const badge = this.el?.selectedBadge || this._getDoc().getElementById('hierarchy-selected-badge');
    if (badge) {
      badge.hidden = selection.length === 0;
      badge.textContent = `${selection.length} selected`;
    }

    const footer = this.el?.footer || this._getDoc().getElementById('outliner-footer');
    if (footer) {
      const { objects } = ui.getFilteredHierarchyObjects();
      if (ws.isOpenWorld) {
        const instanceGroups = ws.getInstanceGroupSummaries();
        const foliageCount = instanceGroups.reduce((sum, group) => sum + group.count, 0);
        footer.textContent = `${objects.length} objects · ${instanceGroups.length} foliage groups / ${foliageCount.toLocaleString()} instances (${selection.length} selected)`;
      } else {
        footer.textContent = `${objects.length} objects (${selection.length} selected)`;
      }
    }
  }

  startInlineRename(objectId) {
    if (!objectId || !this.ui.worldState.hasObject(objectId)) return;
    this._inlineEditingId = objectId;
    this.render();
    this._scrollObjectIntoView(objectId);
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
      const ao = Number.isFinite(a.order) ? a.order : Infinity;
      const bo = Number.isFinite(b.order) ? b.order : Infinity;
      if (ao !== bo) return ao - bo;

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
    this._lastVirtualRange = null;
    this._renderVirtualWindow();
  }

  _renderVirtualWindow() {
    const listEl = this.ui.el.hierarchyList;
    if (!listEl || !this._virtualRows) return;
    const doc = this._getDoc();
    const rowHeight = this._virtualRowHeight;
    const visibleCount = Math.max(1, Math.ceil((listEl.clientHeight || 560) / rowHeight));
    const overscan = 24;
    const start = Math.max(0, Math.floor(listEl.scrollTop / rowHeight) - overscan);
    const end = Math.min(this._virtualRows.length, start + visibleCount + overscan * 2);
    if (
      this._lastVirtualRange &&
      this._lastVirtualRange.start === start &&
      this._lastVirtualRange.end === end &&
      this._lastVirtualRange.len === this._virtualRows.length
    ) {
      return;
    }
    this._lastVirtualRange = { start, end, len: this._virtualRows.length };
    const fragment = doc.createDocumentFragment();
    if (start > 0) {
      const spacer = doc.createElement('div');
      spacer.className = 'outliner-virtual-spacer';
      spacer.style.height = `${start * rowHeight}px`;
      fragment.appendChild(spacer);
    }
    for (let index = start; index < end; index += 1) this._virtualRows[index](fragment);
    if (end < this._virtualRows.length) {
      const spacer = doc.createElement('div');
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
    const doc = this._getDoc();
    const zones = ws.getZones();
    const regions = ws.getRegions();
    const layers = ws.getLayers();
    const isOpenWorld = ws.isOpenWorld;
    const activeZoneId = ws.getActiveZoneId();
    const assets = ws.getAssets();
    const zoneBar = doc.querySelector('.zone-bar');
    if (zoneBar) zoneBar.hidden = isOpenWorld;
    const rootDropzone = doc.getElementById('root-dropzone');
    if (rootDropzone && isOpenWorld) rootDropzone.textContent = 'Kéo thả vào đây để đưa lên Root';
    if (ui.el.outlinerGroupBy) ui.el.outlinerGroupBy.hidden = !isOpenWorld;
    if (ui.el.filterLayer) ui.el.filterLayer.hidden = !isOpenWorld;
    if (ui.el.btnAddLayer) ui.el.btnAddLayer.hidden = !isOpenWorld;
    if (ui.el.activeLayerSelect) {
      ui.el.activeLayerSelect.hidden = !isOpenWorld;
      ui.el.activeLayerSelect.innerHTML = layers
        .map((layer) => `<option value="${ui._escape(layer.layerId)}">New: ${ui._escape(layer.name)}</option>`)
        .join('');
      ui.el.activeLayerSelect.value = ws.getActiveLayerId();
    }
    if (ui.el.btnAddRegion) ui.el.btnAddRegion.hidden = !isOpenWorld;
    if (ui.el.btnDeleteRegion) {
      ui.el.btnDeleteRegion.hidden = !isOpenWorld || !ws.getRegion(ui.filterZone);
    }

    if (ui.el.zoneActiveSelect) {
      ui.el.zoneActiveSelect.innerHTML = zones
        .map((z) => `<option value="${ui._escape(z.zoneId)}">${ui._escape(z.name)} (${ui._escape(z.zoneId)})</option>`)
        .join('');
      ui.el.zoneActiveSelect.value = activeZoneId;
      if (ui.el.btnDelZone) ui.el.btnDelZone.disabled = zones.length <= 1;
    }

    if (ui.el.filterZone) {
      const prevZ = ui.filterZone;
      const filterGroups = isOpenWorld ? regions : zones;
      const filterId = isOpenWorld ? 'regionId' : 'zoneId';
      ui.el.filterZone.title = isOpenWorld ? 'Lọc theo Region' : 'Lọc theo Zone';
      ui.el.filterZone.innerHTML =
        `<option value="all">${isOpenWorld ? 'All Regions' : 'All Zones'}</option>` +
        filterGroups.map((item) => `<option value="${ui._escape(item[filterId])}">${ui._escape(item.name)}</option>`).join('');
      ui.el.filterZone.value =
        prevZ === 'all' || filterGroups.some((item) => item[filterId] === prevZ) ? prevZ : 'all';
      ui.filterZone = ui.el.filterZone.value;
    }

    if (ui.el.filterLayer) {
      const prevLayer = ui.filterLayer || 'all';
      ui.el.filterLayer.innerHTML =
        `<option value="all">All Layers</option>` +
        layers.map((layer) => `<option value="${ui._escape(layer.layerId)}">${ui._escape(layer.name)}</option>`).join('');
      ui.el.filterLayer.value =
        prevLayer === 'all' || layers.some((layer) => layer.layerId === prevLayer) ? prevLayer : 'all';
      ui.filterLayer = ui.el.filterLayer.value;
    }

    if (ui.el.filterAsset) {
      const prevA = ui.filterAsset;
      ui.el.filterAsset.innerHTML =
        `<option value="all">All Assets</option>` +
        assets.map((a) => `<option value="${ui._escape(a.assetId)}">${ui._escape(a.name)}</option>`).join('');
      ui.el.filterAsset.value =
        prevA === 'all' || assets.some((a) => a.assetId === prevA) ? prevA : 'all';
      ui.filterAsset = ui.el.filterAsset.value;
    }

    const { objects, hasActiveFilter, matchedIds, visibleIds } = ui.getFilteredHierarchyObjects();
    const instanceGroups = isOpenWorld ? ws.getInstanceGroupSummaries() : [];
    const groupBy = ui.el.outlinerGroupBy?.value || 'layer';
    const selection = ws.getSelection();
    const selectionSet = new Set(selection);
    const primaryId = ws.getPrimarySelectionId?.() || selection[0] || null;
    if (ui.el.hierarchyCount) ui.el.hierarchyCount.textContent = String(objects.length);
    const selectedBadge = this.el?.selectedBadge || doc.getElementById('hierarchy-selected-badge');
    if (selectedBadge) {
      selectedBadge.hidden = selection.length === 0;
      selectedBadge.textContent = `${selection.length} selected`;
    }
    if (this.el?.footer) {
      if (isOpenWorld) {
        const foliageCount = instanceGroups.reduce((sum, group) => sum + group.count, 0);
        this.el.footer.textContent = `${objects.length} objects · ${instanceGroups.length} foliage groups / ${foliageCount.toLocaleString()} instances (${selection.length} selected)`;
      } else {
        this.el.footer.textContent = `${objects.length} objects (${selection.length} selected)`;
      }
    }

    const listEl = ui.el.hierarchyList;
    if (!listEl) return;
    listEl.innerHTML = '';

    if (objects.length === 0 && instanceGroups.length === 0 && (isOpenWorld || zones.length <= 1)) {
      this._visibleOrderIds = [];
      this._rowIndexById = new Map();
      const empty = doc.createElement('div');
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
          for (const id of ids) addToGroup(id, id === 'none' ? 'No Region' : regionById.get(id)?.name || id, object);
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
    const rowIndexById = new Map();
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

      const zoneHeader = doc.createElement('div');
      zoneHeader.className = isOpenWorld
        ? 'zone-group-header world-partition-header'
        : `zone-group-header${zone.zoneId === activeZoneId ? ' active-zone' : ''}`;
      if (isOpenWorld) zoneHeader.dataset.partitionKey = group.id;
      else zoneHeader.dataset.zoneId = zone.zoneId;
      zoneHeader.innerHTML = `<span style="flex:1;">${ui._escape(group.label)} <span class="tree-meta">(${ui._escape(group.id)})</span></span><span class="badge">${zoneObjects.length}</span>`;

      if (isOpenWorld) {
        if (groupBy === 'layer') {
          const layer = layerById.get(group.id);
          if (layer) {
            const controls = doc.createElement('span');
            controls.className = 'layer-group-controls';
            controls.style.display = 'inline-flex';
            controls.style.gap = '4px';
            const visibilityButton = doc.createElement('button');
            visibilityButton.type = 'button';
            visibilityButton.className = 'icon-btn';
            visibilityButton.textContent = layer.visible === false ? '◌' : '◉';
            visibilityButton.title = layer.visible === false ? 'Show Layer' : 'Hide Layer';
            visibilityButton.setAttribute('aria-label', visibilityButton.title);
            visibilityButton.addEventListener('click', (event) => {
              event.stopPropagation();
              ui.commandManager.execute(
                new UpdateLayerCommand({
                  layerId: layer.layerId,
                  patch: { visible: layer.visible === false },
                })
              );
            });
            const lockButton = doc.createElement('button');
            lockButton.type = 'button';
            lockButton.className = 'icon-btn';
            lockButton.textContent = layer.locked ? '🔒' : '🔓';
            lockButton.title = layer.locked ? 'Unlock Layer' : 'Lock Layer';
            lockButton.setAttribute('aria-label', lockButton.title);
            lockButton.addEventListener('click', (event) => {
              event.stopPropagation();
              ui.commandManager.execute(
                new UpdateLayerCommand({
                  layerId: layer.layerId,
                  patch: { locked: !layer.locked },
                })
              );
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
          if (this._getDraggedIds().length === 0) return;
          e.preventDefault();
          zoneHeader.classList.add('drag-over');
        });
        zoneHeader.addEventListener('dragleave', () => zoneHeader.classList.remove('drag-over'));
        zoneHeader.addEventListener('drop', (e) => {
          e.preventDefault();
          zoneHeader.classList.remove('drag-over');
          const draggedIds = this._getDraggedIds();
          this._clearDragState();
          if (draggedIds.length === 0) return;

          const topIds = filterTopSelectedIds(ws, draggedIds);
          if (topIds.length === 0) return;
          const crossZoneRoots = topIds.filter((id) => ws.getObject(id)?.zoneId !== zone.zoneId);

          if (crossZoneRoots.length === 0) {
            try {
              ui.commandManager.execute(
                new ReparentObjectsBatchCommand({
                  objectIds: topIds,
                  newParentId: null,
                  keepWorldTransform: true,
                })
              );
            } catch (err) {
              ui.showToast(err.message, true);
            }
            return;
          }

          ui.openModal({
            title: `Chuyển ${topIds.length} object sang ${zone.name}?`,
            bodyHtml: `Chuyển <strong>${topIds.length}</strong> object (cùng children của chúng) sang Zone <strong>${ui._escape(zone.name)}</strong>? Các parent bên ngoài vùng chọn sẽ được đưa về Root.`,
            actions: [
              {
                label: 'Chuyển Zone',
                className: 'primary',
                onClick: () => {
                  ui.closeModal();
                  try {
                    ui.commandManager.execute(
                      new ChangeObjectsZoneBatchCommand({
                        objectIds: topIds,
                        targetZoneId: zone.zoneId,
                      })
                    );
                    ui.showToast(`Đã chuyển ${topIds.length} object sang ${zone.name}.`);
                  } catch (err) {
                    ui.showToast(err.message, true);
                  }
                },
              },
              {
                label: 'Hủy',
                onClick: () => ui.closeModal(),
              },
            ],
          });
        });
      }

      rowRenderers.push((fragment) => fragment.appendChild(zoneHeader));

      const renderNode = (obj, depth) => {
        if (hasActiveFilter && !visibleIds.has(obj.objectId)) return;

        renderedOrderIds.push(obj.objectId);
        rowIndexById.set(obj.objectId, rowRenderers.length);
        const kids = this._sortObjects(childrenByParent.get(obj.objectId) || []);
        const isCollapsed = !hasActiveFilter && ui.collapsedTreeNodes.has(obj.objectId);
        const isContainer = obj.type === 'group' || obj.type === 'building';

        rowRenderers.push((fragment) => {
          const curSelection = ws.getSelection();
          const curSelectionSet = new Set(curSelection);
          const curPrimaryId = ws.getPrimarySelectionId?.() || curSelection[0] || null;
          const isSelected = curSelectionSet.has(obj.objectId);

          const row = doc.createElement('div');
          row.className = `tree-item${isContainer ? ' is-group' : ''}${isSelected ? ' selected' : ''}${
            isSelected && obj.objectId === curPrimaryId ? ' primary-selected' : ''
          }${obj.objectId === this._focusId ? ' focused-row' : ''}`;
          row.dataset.objectId = obj.objectId;
          row.setAttribute('role', 'treeitem');
          row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
          if (hasActiveFilter && !matchedIds.has(obj.objectId)) {
            row.classList.add('dimmed');
          }
          row.draggable = this._inlineEditingId !== obj.objectId;

          // Col 1: Visibility Eye button (applies to selection when multi-selected)
          const eyeBtn = doc.createElement('button');
          eyeBtn.type = 'button';
          eyeBtn.className = `tree-eye-btn${obj.visible ? '' : ' is-hidden'}`;
          eyeBtn.dataset.tooltip = STRINGS.tooltips.toggleEye;
          eyeBtn.setAttribute('aria-label', STRINGS.tooltips.toggleEye);
          eyeBtn.innerHTML = obj.visible ? ICONS.eyeOpen : ICONS.eyeOff;
          eyeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const sel = ws.getSelection();
            const targetVis = !obj.visible;
            if (sel.length > 1 && sel.includes(obj.objectId)) {
              ui.commandManager.execute(
                new UpdateObjectsBatchCommand({
                  updates: sel.map((id) => ({ objectId: id, patch: { visible: targetVis } })),
                  label: `Toggle Visible (${sel.length})`,
                })
              );
            } else {
              ui.commandManager.execute(
                new UpdateObjectCommand({
                  objectId: obj.objectId,
                  patch: { visible: targetVis },
                })
              );
            }
          });

          // Col 2: Collapse toggle
          const toggleEl = doc.createElement('span');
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
          const icon = doc.createElement('span');
          icon.className = 'tree-icon';
          icon.innerHTML = isContainer
            ? ICONS.grid
            : isProceduralObject(obj)
            ? ICONS.terrain
            : ICONS.cube;

          // Col 4: Label (or inline rename input)
          let labelNode;
          if (this._inlineEditingId === obj.objectId) {
            const input = doc.createElement('input');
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
            const nameEl = doc.createElement('span');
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

          // Col 5: Type label + Lock & progressive-disclosure hover actions
          const rightSlot = doc.createElement('div');
          rightSlot.className = 'tree-right-slot';

          const lockBtn = doc.createElement('button');
          lockBtn.type = 'button';
          lockBtn.className = `tree-lock-btn${obj.locked ? ' is-locked' : ''}`;
          lockBtn.dataset.tooltip = obj.locked ? 'Unlock Object' : 'Lock Object';
          lockBtn.setAttribute('aria-label', lockBtn.dataset.tooltip);
          lockBtn.innerHTML = ICONS.lock;
          lockBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const sel = ws.getSelection();
            const targetLocked = !obj.locked;
            if (sel.length > 1 && sel.includes(obj.objectId)) {
              ui.commandManager.execute(
                new UpdateObjectsBatchCommand({
                  updates: sel.map((id) => ({ objectId: id, patch: { locked: targetLocked } })),
                  label: targetLocked ? `Lock ${sel.length} Objects` : `Unlock ${sel.length} Objects`,
                })
              );
            } else {
              ui.commandManager.execute(
                new UpdateObjectCommand({
                  objectId: obj.objectId,
                  patch: { locked: targetLocked },
                })
              );
            }
          });

          const typeEl = doc.createElement('span');
          typeEl.className = 'tree-type-col';
          typeEl.textContent = this._formatTypeLabel(obj);

          const hoverActions = doc.createElement('div');
          hoverActions.className = 'tree-hover-actions';

          const dupRowBtn = doc.createElement('button');
          dupRowBtn.type = 'button';
          dupRowBtn.className = 'tree-action-btn';
          dupRowBtn.dataset.tooltip = STRINGS.tooltips.duplicate;
          dupRowBtn.setAttribute('aria-label', `Duplicate ${obj.name}`);
          dupRowBtn.innerHTML = ICONS.duplicate;
          dupRowBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const sel = ws.getSelection();
            const ids = sel.length > 1 && sel.includes(obj.objectId) ? sel : [obj.objectId];
            try {
              ui.commandManager.execute(new DuplicateObjectCommand({ objectIds: ids }));
            } catch (err) {
              ui.showToast(err.message, true);
            }
          });

          const delRowBtn = doc.createElement('button');
          delRowBtn.type = 'button';
          delRowBtn.className = 'tree-action-btn danger';
          delRowBtn.dataset.tooltip = STRINGS.tooltips.delete;
          delRowBtn.setAttribute('aria-label', `Delete ${obj.name}`);
          delRowBtn.innerHTML = ICONS.trash;
          delRowBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const sel = ws.getSelection();
            const ids = sel.length > 1 && sel.includes(obj.objectId) ? sel : [obj.objectId];
            try {
              ui.commandManager.execute(new DeleteObjectsCommand({ objectIds: ids }));
            } catch (err) {
              ui.showToast(err.message, true);
            }
          });

          hoverActions.append(dupRowBtn, delRowBtn);
          rightSlot.append(lockBtn, typeEl, hoverActions);

          row.append(eyeBtn, toggleEl, icon, labelNode, rightSlot);

          row.addEventListener('click', (e) => {
            if (this._inlineEditingId === obj.objectId) return;
            e.stopPropagation();
            listEl.focus({ preventScroll: true });
            const cur = ws.getSelection();
            this._focusId = obj.objectId;

            // Alt+Click: select node and entire subtree
            if (e.altKey) {
              const subtreeIds = [obj.objectId, ...ws.getDescendants(obj.objectId).map((d) => d.objectId)];
              const next = e.ctrlKey || e.metaKey
                ? [...new Set([...cur, ...subtreeIds])]
                : subtreeIds;
              this._anchorId = obj.objectId;
              ws.setSelection(next, { primaryId: obj.objectId });
              ui._lastClickedHierarchyId = obj.objectId;
              return;
            }

            // Shift+Click or Ctrl+Shift+Click: range in visible renderedOrderIds
            if (e.shiftKey) {
              const anchorId = this._anchorId || ui._lastClickedHierarchyId;
              const idxA = anchorId ? renderedOrderIds.indexOf(anchorId) : -1;
              const idxB = renderedOrderIds.indexOf(obj.objectId);
              if (idxA !== -1 && idxB !== -1) {
                const start = Math.min(idxA, idxB);
                const end = Math.max(idxA, idxB);
                const rangeIds = renderedOrderIds.slice(start, end + 1);
                if (e.ctrlKey || e.metaKey) {
                  const merged = [...cur];
                  const mergedSet = new Set(cur);
                  for (const rid of rangeIds) {
                    if (!mergedSet.has(rid)) {
                      mergedSet.add(rid);
                      merged.push(rid);
                    }
                  }
                  ws.setSelection(merged, { primaryId: obj.objectId });
                } else {
                  ws.setSelection(rangeIds, { primaryId: obj.objectId });
                }
                return;
              }
            }

            // Ctrl/Cmd+Click: toggle single item
            if (e.ctrlKey || e.metaKey) {
              const exists = cur.includes(obj.objectId);
              const next = exists ? cur.filter((id) => id !== obj.objectId) : [...cur, obj.objectId];
              this._anchorId = obj.objectId;
              ui._lastClickedHierarchyId = obj.objectId;
              ws.setSelection(next, { primaryId: exists ? null : obj.objectId });
              return;
            }

            // Plain click
            this._anchorId = obj.objectId;
            ui._lastClickedHierarchyId = obj.objectId;
            ws.setSelection([obj.objectId], { primaryId: obj.objectId });
          });

          row.addEventListener('dblclick', (e) => {
            if (e.target?.closest('.tree-name, .tree-eye-btn, .tree-lock-btn, .tree-toggle, .tree-inline-rename')) {
              return;
            }
            ws.setSelection([obj.objectId], { primaryId: obj.objectId });
            ui.viewport.focusSelection();
          });

          row.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            if (!ws.getSelection().includes(obj.objectId)) {
              this._anchorId = obj.objectId;
              this._focusId = obj.objectId;
              ws.setSelection([obj.objectId], { primaryId: obj.objectId });
            }
            ui._ctxTargetObjectId = obj.objectId;
            if (ui.el.contextMenu) {
              ui.el.contextMenu.style.left = `${Math.min(e.clientX, window.innerWidth - 190)}px`;
              ui.el.contextMenu.style.top = `${Math.min(e.clientY, window.innerHeight - 240)}px`;
              ui.el.contextMenu.classList.add('open');
            }
          });

          row.addEventListener('dragstart', (e) => {
            const curSel = ws.getSelection();
            const dragIds = curSel.includes(obj.objectId)
              ? curSel
              : (() => {
                  ws.setSelection([obj.objectId], { primaryId: obj.objectId });
                  return [obj.objectId];
                })();
            ui._draggedObjectIds = [...dragIds];
            ui._draggedObjectId = dragIds[0] || null;
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', JSON.stringify(dragIds));
              if (typeof e.dataTransfer.setDragImage === 'function') {
                const badge = this._createDragBadge(dragIds.length, obj.name);
                e.dataTransfer.setDragImage(badge, 12, 12);
              }
            }
          });

          row.addEventListener('dragend', () => {
            this._clearDragState();
          });

          row.addEventListener('dragover', (e) => {
            const draggedIds = this._getDraggedIds();
            if (draggedIds.length === 0) return;
            e.preventDefault();

            const placement = this._getDropPlacement(row, e.clientY);
            if (placement !== 'reparent-into') {
              this._autoScrollDuringDrag(e.clientY);
            }
            const valid = this._canDropDraggedOnto(draggedIds, obj, placement);
            if (e.dataTransfer) {
              e.dataTransfer.dropEffect = valid ? 'move' : 'none';
            }

            row.classList.remove('drag-over', 'drag-insert-before', 'drag-insert-after', 'drag-invalid');
            if (!valid) {
              row.classList.add('drag-invalid');
              this._lastDropPlacement = null;
              this._clearHoverExpandTimer();
              return;
            }
            this._lastDropPlacement = { objectId: obj.objectId, placement };
            if (placement === 'insert-before') row.classList.add('drag-insert-before');
            else if (placement === 'insert-after') row.classList.add('drag-insert-after');
            else row.classList.add('drag-over');

            if (placement === 'reparent-into' && isCollapsed && kids.length > 0) {
              if (this._hoverExpandTargetId !== obj.objectId) {
                this._clearHoverExpandTimer();
                this._hoverExpandTargetId = obj.objectId;
                this._hoverExpandTimer = setTimeout(() => {
                  if (ui.collapsedTreeNodes.has(obj.objectId)) {
                    ui.collapsedTreeNodes.delete(obj.objectId);
                    this.render();
                  }
                }, 600);
              }
            } else {
              this._clearHoverExpandTimer();
            }
          });

          row.addEventListener('dragleave', () => {
            row.classList.remove('drag-over', 'drag-insert-before', 'drag-insert-after', 'drag-invalid');
            if (this._hoverExpandTargetId === obj.objectId) {
              this._clearHoverExpandTimer();
            }
          });

          row.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const placement =
              (!e.clientY || e.clientY <= 0) && this._lastDropPlacement?.objectId === obj.objectId
                ? this._lastDropPlacement.placement
                : this._getDropPlacement(row, e.clientY);
            const draggedIds = this._getDraggedIds();
            this._clearDragState();
            if (draggedIds.length === 0) return;

            const newParentId = placement === 'reparent-into' ? obj.objectId : obj.parentId ?? null;
            const insertBeforeId = placement === 'insert-before' ? obj.objectId : null;
            const insertAfterId = placement === 'insert-after' ? obj.objectId : null;

            try {
              ui.commandManager.execute(
                new ReparentObjectsBatchCommand({
                  objectIds: draggedIds,
                  newParentId,
                  keepWorldTransform: true,
                  insertBeforeId,
                  insertAfterId,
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
          const row = doc.createElement('div');
          const selectedInstance = ws.getSelectedInstance();
          row.className = `tree-item is-group${selectedInstance?.groupId === foliageGroup.groupId ? ' selected' : ''}`;
          row.dataset.instanceGroupId = foliageGroup.groupId;
          const eye = doc.createElement('span');
          eye.className = 'tree-eye-btn';
          eye.textContent = '◉';
          const toggle = doc.createElement('span');
          toggle.className = 'tree-toggle';
          const icon = doc.createElement('span');
          icon.className = 'tree-icon';
          icon.innerHTML = ICONS.grid;
          const label = doc.createElement('span');
          label.className = 'tree-name';
          label.textContent = `${asset?.name || foliageGroup.assetId} · ${foliageGroup.count.toLocaleString()} instances`;
          label.dataset.tooltip = `${foliageGroup.groupId} · Cell ${foliageGroup.cellKey}`;
          const right = doc.createElement('div');
          right.className = 'tree-right-slot';
          const type = doc.createElement('span');
          type.className = 'tree-type-col';
          type.textContent = 'Foliage';
          const actions = doc.createElement('div');
          actions.className = 'tree-hover-actions';
          const promote = doc.createElement('button');
          promote.type = 'button';
          promote.className = 'tree-action-btn';
          promote.textContent = '↑';
          promote.title = 'Promote selected instance to Object';
          promote.addEventListener('click', (event) => {
            event.stopPropagation();
            try {
              const selected = ws.getSelectedInstance();
              ui.commandManager.execute(
                new PromoteFoliageInstanceCommand({
                  groupId: foliageGroup.groupId,
                  instanceId:
                    selected?.groupId === foliageGroup.groupId
                      ? selected.instanceId
                      : foliageGroup.firstInstanceId,
                })
              );
            } catch (error) {
              ui.showToast(error.message, true);
            }
          });
          actions.append(promote);
          right.append(type, actions);
          row.append(eye, toggle, icon, label, right);
          row.addEventListener('click', () => {
            ws.setSelectedInstance({
              groupId: foliageGroup.groupId,
              instanceId: foliageGroup.firstInstanceId,
            });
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

    this._visibleOrderIds = renderedOrderIds;
    this._rowIndexById = rowIndexById;
    this._setVirtualRows(rowRenderers);
  }
}
