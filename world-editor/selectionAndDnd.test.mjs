import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_ZONE, WorldState } from './state.js';
import {
  CommandManager,
  CreateObjectCommand,
  CreateZoneCommand,
  DeleteObjectsCommand,
  GroupObjectsCommand,
  ReparentObjectCommand,
  ReparentObjectsBatchCommand,
  ChangeObjectsZoneBatchCommand,
  UngroupObjectCommand,
  UpdateObjectCommand,
  UpdateObjectsBatchCommand,
  filterTopSelectedIds,
  getWorldMatrixForObject,
} from './commands.js';
import { validateWorld } from './validation.js';
import { OutlinerController } from './ui/outliner.js';

function createSeeded() {
  const ws = new WorldState();
  const cm = new CommandManager(ws);
  return { ws, cm };
}

function assertVecClose(a, b, tol = 1e-4, label = 'vec') {
  assert.equal(a.length, b.length, `${label} length mismatch`);
  for (let i = 0; i < a.length; i += 1) {
    assert.ok(
      Math.abs(a[i] - b[i]) <= tol,
      `${label}[${i}] expected ${b[i]} got ${a[i]} (diff ${Math.abs(a[i] - b[i])})`
    );
  }
}

function extractWorldPos(mat) {
  return [mat[12], mat[13], mat[14]];
}

// Lightweight DOM stub so OutlinerController click/keyboard/render/syncSelectionDom can be unit-tested in Node
function createMiniDom() {
  const elementsById = new Map();
  class ClassList {
    constructor(el) {
      this.el = el;
      this.set = new Set();
    }
    _syncFromString(str) {
      this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...tokens) {
      for (const t of tokens) if (t) this.set.add(t);
    }
    remove(...tokens) {
      for (const t of tokens) this.set.delete(t);
    }
    toggle(token, force) {
      if (force === undefined) {
        if (this.set.has(token)) {
          this.set.delete(token);
          return false;
        }
        this.set.add(token);
        return true;
      }
      if (force) this.set.add(token);
      else this.set.delete(token);
      return Boolean(force);
    }
    contains(token) {
      return this.set.has(token);
    }
  }
  class MiniElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.style = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new ClassList(this);
      this._id = '';
      this._textContent = '';
      this._innerHTML = '';
      this.hidden = false;
      this.disabled = false;
      this.scrollTop = 0;
      this.clientHeight = 600;
      this.value = '';
    }
    set id(val) {
      if (this._id) elementsById.delete(this._id);
      this._id = String(val || '');
      if (this._id) elementsById.set(this._id, this);
    }
    get id() {
      return this._id;
    }
    set className(val) {
      this.classList._syncFromString(val);
    }
    get className() {
      return [...this.classList.set].join(' ');
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
    }
    get textContent() {
      if (this.children.length > 0 && !this._textContent) {
        return this.children.map((c) => c.textContent).join('');
      }
      return this._textContent;
    }
    set innerHTML(val) {
      this._innerHTML = String(val ?? '');
      if (val === '') this.children = [];
    }
    get innerHTML() {
      return this._innerHTML;
    }
    appendChild(child) {
      if (child.isFragment) {
        for (const c of child.children) this.appendChild(c);
        child.children = [];
        return child;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }
    replaceChildren(...nodes) {
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      }
    }
    setAttribute(name, val) {
      this.attributes.set(name, String(val));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const evt = {
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      for (const fn of this.listeners.get(evt.type) || []) {
        fn(evt);
      }
    }
    focus() {}
    select() {}
    closest() {
      return null;
    }
    getBoundingClientRect() {
      return { top: 0, bottom: 28, left: 0, right: 200, width: 200, height: 28 };
    }
    querySelectorAll(selector) {
      const res = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (matchesSelector(ch, selector)) res.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return res;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }
  function matchesSelector(el, selector) {
    if (selector === '.tree-item[data-object-id]') {
      return el.classList?.contains('tree-item') && Boolean(el.dataset?.objectId);
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1).split('[')[0];
      return el.classList?.contains(cls);
    }
    return false;
  }

  const doc = {
    body: new MiniElement('body'),
    createElement(tag) {
      const el = new MiniElement(tag);
      el.ownerDocument = doc;
      return el;
    },
    createDocumentFragment() {
      return {
        isFragment: true,
        children: [],
        appendChild(c) {
          this.children.push(c);
          return c;
        },
      };
    },
    getElementById(id) {
      return elementsById.get(id) || null;
    },
    querySelector() {
      return null;
    },
  };

  for (const id of [
    'outliner-columns',
    'outliner-footer',
    'hierarchy-selected-badge',
    'hierarchy-count',
    'hierarchy-list',
    'root-dropzone',
    'ctx-focus',
    'ctx-copy-id',
  ]) {
    const el = doc.createElement('div');
    el.id = id;
    doc.body.appendChild(el);
  }
  return doc;
}

test('SEL-1: Selection model (Set + primaryId) tracks primary, filters invalid IDs, and emits events', () => {
  const { ws, cm } = createSeeded();
  const a = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'A' }));
  const b = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'B' }));
  const c = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'C' }));

  const events = [];
  ws.subscribe((type, payload) => {
    if (type === 'selection:changed') events.push(payload);
  });

  ws.setSelection([a.objectId, b.objectId, 'non_existent', a.objectId], { primaryId: b.objectId });
  assert.deepEqual(ws.getSelection(), [a.objectId, b.objectId]);
  assert.equal(ws.getSelectionSet() instanceof Set, true);
  assert.equal(ws.getSelectionSet().has(a.objectId), true);
  assert.equal(ws.getSelectionSet().has(b.objectId), true);
  assert.equal(ws.getPrimarySelectionId(), b.objectId);
  assert.equal(ws.getSelectedObjectId(), b.objectId);

  assert.equal(events.length, 1);
  assert.deepEqual(events[0], { selection: [a.objectId, b.objectId], primaryId: b.objectId });

  // No-op when identical selection + primary
  ws.setSelection([a.objectId, b.objectId], { primaryId: b.objectId });
  assert.equal(events.length, 1);

  // primaryId: null falls back to last item in list
  ws.setSelection([a.objectId, c.objectId], { primaryId: null });
  assert.equal(ws.getPrimarySelectionId(), c.objectId);

  // Empty clears both
  ws.setSelection([]);
  assert.deepEqual(ws.getSelection(), []);
  assert.equal(ws.getPrimarySelectionId(), null);
});

test('SEL-2 & SEL-3: Outliner supports Click, Ctrl+Click, Shift range, Ctrl+Shift append, Alt+Subtree, Ctrl+A filtered, Esc & Arrows', () => {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const doc = createMiniDom();
  globalThis.document = doc;
  globalThis.window = { addEventListener() {}, innerWidth: 1440, innerHeight: 900 };

  try {
    const { ws, cm } = createSeeded();
    const g = cm.execute(new CreateObjectCommand({ type: 'group', name: 'G_Alpha' }));
    const gChild = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', parentId: g.objectId, name: 'G_Child' }));
    const b1 = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'Rock_1' }));
    const b2 = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'Rock_2' }));
    const b3 = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'Tree_3' }));

    let searchText = '';
    const collapsedTreeNodes = new Set();
    const ui = {
      worldState: ws,
      commandManager: cm,
      collapsedTreeNodes,
      filterZone: 'all',
      filterAsset: 'all',
      filterLayer: 'all',
      _escape: (s) => String(s ?? ''),
      _renderWorldEntitiesSection() {},
      showToast() {},
      viewport: { focusSelection() {} },
      el: {
        hierarchyList: doc.getElementById('hierarchy-list'),
        hierarchyCount: doc.getElementById('hierarchy-count'),
        rootDropzone: doc.getElementById('root-dropzone'),
      },
      getFilteredHierarchyObjects() {
        const all = ws.getObjects();
        if (!searchText) {
          return {
            objects: all,
            hasActiveFilter: false,
            matchedIds: new Set(all.map((o) => o.objectId)),
            visibleIds: new Set(all.map((o) => o.objectId)),
          };
        }
        const matched = all.filter((o) => o.name.toLowerCase().includes(searchText.toLowerCase()));
        const matchedIds = new Set(matched.map((o) => o.objectId));
        return {
          objects: all,
          hasActiveFilter: true,
          matchedIds,
          visibleIds: new Set(matchedIds),
        };
      },
    };

    const outliner = new OutlinerController({ ui });
    outliner.init();
    outliner.render();

    const findRow = (id) =>
      ui.el.hierarchyList.querySelectorAll('.tree-item[data-object-id]').find((r) => r.dataset.objectId === id);

    // Order expanded: G_Alpha, G_Child, Rock_1, Rock_2, Tree_3
    assert.deepEqual(outliner.getVisibleOrderIds(), [
      g.objectId,
      gChild.objectId,
      b1.objectId,
      b2.objectId,
      b3.objectId,
    ]);

    // Click G_Alpha, then Shift+Click Rock_2 -> selects [G_Alpha, G_Child, Rock_1, Rock_2]
    findRow(g.objectId).dispatchEvent({ type: 'click' });
    assert.deepEqual(ws.getSelection(), [g.objectId]);

    findRow(b2.objectId).dispatchEvent({ type: 'click', shiftKey: true });
    assert.deepEqual(ws.getSelection(), [g.objectId, gChild.objectId, b1.objectId, b2.objectId]);
    assert.equal(ws.getPrimarySelectionId(), b2.objectId);

    // Collapse G_Alpha -> Shift+Click skips G_Child
    collapsedTreeNodes.add(g.objectId);
    outliner.render();
    assert.deepEqual(outliner.getVisibleOrderIds(), [g.objectId, b1.objectId, b2.objectId, b3.objectId]);

    findRow(g.objectId).dispatchEvent({ type: 'click' });
    findRow(b2.objectId).dispatchEvent({ type: 'click', shiftKey: true });
    assert.deepEqual(ws.getSelection(), [g.objectId, b1.objectId, b2.objectId]);

    // Ctrl+Click toggles b1 off, then Ctrl+Shift+Click to b3 appends [b2, b3] (preserving existing G_Alpha)
    findRow(b1.objectId).dispatchEvent({ type: 'click', ctrlKey: true });
    assert.deepEqual(ws.getSelection(), [g.objectId, b2.objectId]);
    findRow(b3.objectId).dispatchEvent({ type: 'click', ctrlKey: true, shiftKey: true });
    assert.ok(ws.getSelection().includes(g.objectId));
    assert.ok(ws.getSelection().includes(b1.objectId));
    assert.ok(ws.getSelection().includes(b2.objectId));
    assert.ok(ws.getSelection().includes(b3.objectId));

    // Alt+Click on G_Alpha selects G_Alpha + G_Child (entire subtree)
    findRow(g.objectId).dispatchEvent({ type: 'click', altKey: true });
    assert.deepEqual(ws.getSelection(), [g.objectId, gChild.objectId]);

    // Filter to "Rock" -> Ctrl+A selects ONLY Rock_1 and Rock_2
    searchText = 'Rock';
    outliner.render();
    ui.el.hierarchyList.dispatchEvent({ type: 'keydown', ctrlKey: true, key: 'a' });
    assert.deepEqual(ws.getSelection(), [b1.objectId, b2.objectId]);

    // ArrowDown + Shift+ArrowUp keyboard navigation
    searchText = '';
    outliner.render();
    findRow(b1.objectId).dispatchEvent({ type: 'click' });
    ui.el.hierarchyList.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    assert.deepEqual(ws.getSelection(), [b2.objectId]);
    ui.el.hierarchyList.dispatchEvent({ type: 'keydown', key: 'ArrowDown', shiftKey: true });
    assert.deepEqual(ws.getSelection(), [b2.objectId, b3.objectId]);

    // Esc clears selection
    ui.el.hierarchyList.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.deepEqual(ws.getSelection(), []);
  } finally {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  }
});

test('SEL-4 & SEL-5: ReparentObjectsBatchCommand preserves world transform, prevents loops/double-reparent, reorders siblings, and Undoes cleanly', () => {
  const { ws, cm } = createSeeded();
  const groupA = cm.execute(
    new CreateObjectCommand({
      type: 'group',
      name: 'GroupA',
      transform: { position: [10, 2, -4], rotation: [0, 90, 0], scale: [2, 2, 2] },
    })
  );
  const targetGroup = cm.execute(
    new CreateObjectCommand({
      type: 'group',
      name: 'TargetGroup',
      transform: { position: [-5, 1, 8], rotation: [0, 45, 0], scale: [1.5, 1.5, 1.5] },
    })
  );
  const childInsideA = cm.execute(
    new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'ChildA',
      parentId: groupA.objectId,
      transform: { position: [3, 0, 1], rotation: [0, 15, 0], scale: [1, 1, 1] },
    })
  );
  const freeObj = cm.execute(
    new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'FreeObj',
      transform: { position: [12, 4, -7], rotation: [10, 20, 0], scale: [1, 2, 1] },
    })
  );

  // filterTopSelectedIds removes descendant when parent is also selected
  assert.deepEqual(
    filterTopSelectedIds(ws, [groupA.objectId, childInsideA.objectId, freeObj.objectId]),
    [groupA.objectId, freeObj.objectId]
  );

  const worldPosGroupABefore = extractWorldPos(getWorldMatrixForObject(ws, groupA.objectId));
  const worldPosChildBefore = extractWorldPos(getWorldMatrixForObject(ws, childInsideA.objectId));
  const worldPosFreeBefore = extractWorldPos(getWorldMatrixForObject(ws, freeObj.objectId));

  // Reparent [groupA, childInsideA, freeObj] into targetGroup in 1 batch command
  cm.execute(
    new ReparentObjectsBatchCommand({
      objectIds: [groupA.objectId, childInsideA.objectId, freeObj.objectId],
      newParentId: targetGroup.objectId,
      keepWorldTransform: true,
    })
  );

  // childInsideA kept groupA as parent (not double-reparented to targetGroup)
  assert.equal(ws.getObject(groupA.objectId).parentId, targetGroup.objectId);
  assert.equal(ws.getObject(childInsideA.objectId).parentId, groupA.objectId);
  assert.equal(ws.getObject(freeObj.objectId).parentId, targetGroup.objectId);

  // World positions invariant <= 5e-4 (local TRS is rounded to 4 decimals in decomposeTRS)
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, groupA.objectId)), worldPosGroupABefore, 5e-4, 'groupA');
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, childInsideA.objectId)), worldPosChildBefore, 5e-4, 'childInsideA');
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, freeObj.objectId)), worldPosFreeBefore, 5e-4, 'freeObj');

  // Loop guard: cannot reparent targetGroup into groupA or childInsideA
  assert.throws(() => {
    cm.execute(
      new ReparentObjectsBatchCommand({
        objectIds: [targetGroup.objectId],
        newParentId: childInsideA.objectId,
      })
    );
  }, /con\/cháu/i);

  // Sibling order swap: insert freeObj before groupA inside targetGroup
  cm.execute(
    new ReparentObjectsBatchCommand({
      objectIds: [freeObj.objectId],
      newParentId: targetGroup.objectId,
      insertBeforeId: groupA.objectId,
    })
  );
  assert.ok(ws.getObject(freeObj.objectId).order < ws.getObject(groupA.objectId).order);

  // Undo order change
  assert.equal(cm.undo(), true);
  assert.equal(ws.getObject(freeObj.objectId).order ?? null, null);

  // Undo batch reparent -> restored to root & world positions match
  assert.equal(cm.undo(), true);
  assert.equal(ws.getObject(groupA.objectId).parentId, null);
  assert.equal(ws.getObject(freeObj.objectId).parentId, null);
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, groupA.objectId)), worldPosGroupABefore, 1e-4, 'undo groupA');
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, freeObj.objectId)), worldPosFreeBefore, 1e-4, 'undo freeObj');

  // Redo batch reparent
  assert.equal(cm.redo(), true);
  assert.equal(ws.getObject(groupA.objectId).parentId, targetGroup.objectId);
  assert.equal(ws.getObject(freeObj.objectId).parentId, targetGroup.objectId);

  // Drop back to Root (newParentId: null)
  cm.execute(
    new ReparentObjectsBatchCommand({
      objectIds: [groupA.objectId, freeObj.objectId],
      newParentId: null,
      keepWorldTransform: true,
    })
  );
  assert.equal(ws.getObject(groupA.objectId).parentId, null);
  assert.equal(ws.getObject(freeObj.objectId).parentId, null);
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, freeObj.objectId)), worldPosFreeBefore, 1e-4, 'root drop freeObj');
});

test('SEL-6: ChangeObjectsZoneBatchCommand moves top objects + descendants across zones, detaches external parent, preserves world pos, 1-step Undo/Redo', () => {
  const { ws, cm } = createSeeded();
  const zone1 = DEFAULT_ZONE.zoneId;
  const zone2 = cm.execute(new CreateZoneCommand({ name: 'North' })).zoneId;

  const stayGroup = cm.execute(
    new CreateObjectCommand({
      type: 'group',
      name: 'StayGroup',
      zoneId: zone1,
      transform: { position: [10, 0, 5], rotation: [0, 90, 0], scale: [1, 1, 1] },
    })
  );
  const subGroup = cm.execute(
    new CreateObjectCommand({
      type: 'group',
      name: 'SubGroup',
      parentId: stayGroup.objectId,
      transform: { position: [4, 2, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    })
  );
  const leaf = cm.execute(
    new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'Leaf',
      parentId: subGroup.objectId,
      transform: { position: [1, 3, -2], rotation: [0, 0, 0], scale: [1, 1, 1] },
    })
  );

  const subWorldBefore = extractWorldPos(getWorldMatrixForObject(ws, subGroup.objectId));
  const leafWorldBefore = extractWorldPos(getWorldMatrixForObject(ws, leaf.objectId));

  // Select subGroup + leaf (subGroup's parent stayGroup is NOT selected -> subGroup detached to root in zone2)
  cm.execute(
    new ChangeObjectsZoneBatchCommand({
      objectIds: [subGroup.objectId, leaf.objectId],
      targetZoneId: zone2,
    })
  );

  assert.equal(ws.getObject(stayGroup.objectId).zoneId, zone1);
  assert.equal(ws.getObject(subGroup.objectId).zoneId, zone2);
  assert.equal(ws.getObject(subGroup.objectId).parentId, null);
  assert.equal(ws.getObject(leaf.objectId).zoneId, zone2);
  assert.equal(ws.getObject(leaf.objectId).parentId, subGroup.objectId);
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, subGroup.objectId)), subWorldBefore, 1e-4, 'subGroup world');
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, leaf.objectId)), leafWorldBefore, 1e-4, 'leaf world');

  // 1-step Undo restores zone1 & stayGroup parent
  assert.equal(cm.undo(), true);
  assert.equal(ws.getObject(subGroup.objectId).zoneId, zone1);
  assert.equal(ws.getObject(subGroup.objectId).parentId, stayGroup.objectId);
  assert.equal(ws.getObject(leaf.objectId).zoneId, zone1);
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, leaf.objectId)), leafWorldBefore, 1e-4, 'undo leaf world');

  // 1-step Redo
  assert.equal(cm.redo(), true);
  assert.equal(ws.getObject(subGroup.objectId).zoneId, zone2);
  assert.equal(ws.getObject(leaf.objectId).zoneId, zone2);
});

test('SEL-7: GroupObjectsCommand & UngroupObjectCommand preserve world transforms and support Undo/Redo', () => {
  const { ws, cm } = createSeeded();
  const objA = cm.execute(
    new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'A',
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    })
  );
  const objB = cm.execute(
    new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'B',
      transform: { position: [10, 4, -6], rotation: [0, 30, 0], scale: [1, 1, 1] },
    })
  );

  const grp = cm.execute(new GroupObjectsCommand({ objectIds: [objA.objectId, objB.objectId] }));
  assert.equal(grp.type, 'group');
  assertVecClose(grp.transform.position, [5, 2, -3], 1e-4, 'group centroid');
  assert.equal(ws.getObject(objA.objectId).parentId, grp.objectId);
  assert.equal(ws.getObject(objB.objectId).parentId, grp.objectId);
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, objA.objectId)), [0, 0, 0], 1e-4);
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, objB.objectId)), [10, 4, -6], 1e-4);

  cm.execute(new UngroupObjectCommand({ groupId: grp.objectId }));
  assert.equal(ws.hasObject(grp.objectId), false);
  assert.equal(ws.getObject(objA.objectId).parentId, null);
  assertVecClose(ws.getObject(objB.objectId).transform.position, [10, 4, -6], 1e-4);

  assert.equal(cm.undo(), true);
  assert.equal(ws.hasObject(grp.objectId), true);
  assert.equal(cm.undo(), true);
  assert.equal(ws.hasObject(grp.objectId), false);
  assert.equal(ws.getObject(objA.objectId).parentId, null);
});

test('SEL-8: DeleteObjectsCommand supports delete-subtree and keep-children (preserving world transform)', () => {
  const { ws, cm } = createSeeded();
  const grp = cm.execute(
    new CreateObjectCommand({
      type: 'group',
      name: 'Holder',
      transform: { position: [6, 2, 0], rotation: [0, 90, 0], scale: [1, 1, 1] },
    })
  );
  const c1 = cm.execute(
    new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'C1',
      parentId: grp.objectId,
      transform: { position: [2, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    })
  );
  const c1WorldBefore = extractWorldPos(getWorldMatrixForObject(ws, c1.objectId));

  // keep-children promotes c1 to Root while keeping world position
  cm.execute(new DeleteObjectsCommand({ objectIds: [grp.objectId], mode: 'keep-children' }));
  assert.equal(ws.hasObject(grp.objectId), false);
  assert.equal(ws.hasObject(c1.objectId), true);
  assert.equal(ws.getObject(c1.objectId).parentId, null);
  assertVecClose(extractWorldPos(getWorldMatrixForObject(ws, c1.objectId)), c1WorldBefore, 1e-4, 'kept child world');

  // Undo restores Holder + child
  cm.undo();
  assert.equal(ws.hasObject(grp.objectId), true);
  assert.equal(ws.getObject(c1.objectId).parentId, grp.objectId);

  // delete-subtree removes both
  cm.execute(new DeleteObjectsCommand({ objectIds: [grp.objectId], mode: 'delete-subtree' }));
  assert.equal(ws.hasObject(grp.objectId), false);
  assert.equal(ws.hasObject(c1.objectId), false);
  cm.undo();
  assert.equal(ws.hasObject(grp.objectId), true);
  assert.equal(ws.hasObject(c1.objectId), true);
});

test('SEL-9: Object locked=true blocks transform/reparent/delete/zone-change until unlocked, and validates schema', () => {
  const { ws, cm } = createSeeded();
  const obj = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'LockedObj' }));
  const grp = cm.execute(new CreateObjectCommand({ type: 'group', name: 'TargetGrp' }));
  const zone2 = cm.execute(new CreateZoneCommand({ name: 'Z2' })).zoneId;

  cm.execute(new UpdateObjectCommand({ objectId: obj.objectId, patch: { locked: true, order: 20 } }));
  assert.equal(ws.getObject(obj.objectId).locked, true);
  assert.equal(ws.getObject(obj.objectId).order, 20);

  // World serialization & validation passes with locked + order
  const res = validateWorld(ws.serializeWorld());
  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, []);

  assert.throws(() => {
    cm.execute(new UpdateObjectCommand({ objectId: obj.objectId, patch: { transform: { position: [5, 0, 0] } } }));
  }, /khóa/i);
  assert.throws(() => {
    cm.execute(new UpdateObjectsBatchCommand({ updates: [{ objectId: obj.objectId, patch: { transform: { position: [5, 0, 0] } } }] }));
  }, /khóa/i);
  assert.throws(() => {
    cm.execute(new ReparentObjectCommand({ objectId: obj.objectId, newParentId: grp.objectId }));
  }, /khóa/i);
  assert.throws(() => {
    cm.execute(new ReparentObjectsBatchCommand({ objectIds: [obj.objectId], newParentId: grp.objectId }));
  }, /khóa/i);
  assert.throws(() => {
    cm.execute(new ChangeObjectsZoneBatchCommand({ objectIds: [obj.objectId], targetZoneId: zone2 }));
  }, /khóa/i);
  assert.throws(() => {
    cm.execute(new DeleteObjectsCommand({ objectIds: [obj.objectId] }));
  }, /khóa/i);

  // Unlock works cleanly and restores editing
  cm.execute(new UpdateObjectsBatchCommand({ updates: [{ objectId: obj.objectId, patch: { locked: false } }] }));
  assert.equal(ws.getObject(obj.objectId).locked, false);
  cm.execute(new UpdateObjectCommand({ objectId: obj.objectId, patch: { transform: { position: [5, 0, 0] } } }));
  assertVecClose(ws.getObject(obj.objectId).transform.position, [5, 0, 0], 1e-4);
});

test('SEL-10 & SEL-11: Selection sync on 2,000+ objects stays < 50ms via virtual outliner window', () => {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const doc = createMiniDom();
  globalThis.document = doc;
  globalThis.window = { addEventListener() {}, innerWidth: 1440, innerHeight: 900 };

  try {
    const ws = new WorldState();
    const cm = new CommandManager(ws);
    const ids = [];
    for (let i = 0; i < 2000; i += 1) {
      const id = `obj_${String(i + 1).padStart(4, '0')}`;
      ids.push(id);
      ws._insertObject({
        objectId: id,
        type: 'object',
        name: `Tree_${String(i + 1).padStart(4, '0')}`,
        assetId: 'asset_tree_001',
        zoneId: DEFAULT_ZONE.zoneId,
        parentId: null,
        materialRef: null,
        prefabRef: null,
        collision: { type: 'box', size: [1, 1, 1] },
        transform: { position: [i % 50, 0, Math.floor(i / 50)], rotation: [0, 0, 0], scale: [1, 1, 1] },
        visible: true,
        metadata: {},
      });
    }

    const ui = {
      worldState: ws,
      commandManager: cm,
      collapsedTreeNodes: new Set(),
      filterZone: 'all',
      filterAsset: 'all',
      filterLayer: 'all',
      _escape: (s) => String(s ?? ''),
      _renderWorldEntitiesSection() {},
      showToast() {},
      el: {
        hierarchyList: doc.getElementById('hierarchy-list'),
        hierarchyCount: doc.getElementById('hierarchy-count'),
        rootDropzone: doc.getElementById('root-dropzone'),
      },
      getFilteredHierarchyObjects() {
        const all = ws.getObjects();
        return {
          objects: all,
          hasActiveFilter: false,
          matchedIds: new Set(ids),
          visibleIds: new Set(ids),
        };
      },
    };

    const outliner = new OutlinerController({ ui });
    outliner.init();
    outliner.render();
    assert.equal(outliner.getVisibleOrderIds().length, 2000);

    const t0 = performance.now();
    ws.setSelection(ids.slice(0, 500), { primaryId: ids[0] });
    outliner.syncSelectionDom();
    const elapsedMs = performance.now() - t0;

    assert.equal(ws.getSelection().length, 500);
    assert.equal(doc.getElementById('hierarchy-selected-badge').textContent, '500 selected');
    assert.ok(elapsedMs < 50, `Selection sync on 2,000 objects took ${elapsedMs.toFixed(2)}ms (>= 50ms)`);
  } finally {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  }
});
