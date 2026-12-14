/**
 * Command Pattern & Undo/Redo Manager (Phase 1–5)
 * Maximum 50 undo steps. Stores lightweight data snapshots / deltas.
 * Includes Phase 5 AI Builder Commands:
 * - UpdateAssetCatalogCommand
 * - ApplyBuildPlanCommand (atomic Transaction, 1-step Undo, provenance, Replace Zone safety)
 * - DeleteBuildPlanObjectsCommand
 * - Automatic provenance `edited: true` marking on manual edits (restored on Undo)
 */

import {
  buildGeneratedByMeta,
  collectZoneReplaceTargets,
  isAiObject,
  markMetadataEdited,
} from './ai/provenance.js';
import { PLACEMENT_TYPES } from './ai/catalog.js';
import {
  getDefaultGeneratorParams,
  validateGeneratorOp,
} from './ai/generators/registry.js';
import { validate as validateEnvironmentParams } from './ai/generators/environment.js';
import { getHeightAt } from './ai/generators/heightQuery.js';
import {
  PROCEDURAL_OBJECT_TYPES,
  createDefaultCollision,
  createDefaultTransform,
  deepClone,
  isProceduralType,
} from './state.js';
import { validateTransform, validateWorld, validateZoneBounds } from './validation.js';
import { pointInRegion, validateRegion } from './regions.js';
import { validateWorldBlueprint } from './ai/worldBlueprint.js';
import {
  applyTerrainTileBrushChanges,
  applyTerrainTileBrushStroke,
  convertLegacyTerrainToTileSet,
  createTerrainTileSet,
  sampleTerrainTileSetHeight,
  validateTerrainTileSet,
} from './terrainTiles.js';
import { appendInstancesToGroups, removeInstanceFromGroup } from './instanceGroups.js';
import { getCellKey } from './migration.js';
import { deleteContentBlobFromIDB } from './storage.js';
import {
  estimateTextureGpuBytes,
  normalizeTextureSettings,
  textureColorSpace,
} from './importers/texture.js';
import {
  MAX_TERRAIN_BLEND_LAYERS,
  normalizeTerrainBlendLayers,
} from './render/terrainBlend.js';

export const MAX_UNDO_STEPS = 50;

export function runWorldTransaction(worldState, fn) {
  const preSnapshot = worldState.serializeWorld();
  const preActiveZoneId = worldState.getActiveZoneId();
  const preSelection = worldState.getSelection();
  try {
    const result = fn();
    const check = validateWorld(worldState.serializeWorld());
    if (!check.valid) {
      throw new Error(`Vi phạm toàn vẹn dữ liệu: ${check.errors.join('; ')}`);
    }
    return result;
  } catch (err) {
    worldState.replaceWorldData(preSnapshot, {
      activeZoneId: preActiveZoneId,
      selection: preSelection,
      reason: 'transaction-rollback',
    });
    throw err;
  }
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function eulerDegToQuat(rx, ry, rz) {
  const x = rx * DEG2RAD * 0.5;
  const y = ry * DEG2RAD * 0.5;
  const z = rz * DEG2RAD * 0.5;
  const c1 = Math.cos(x);
  const c2 = Math.cos(y);
  const c3 = Math.cos(z);
  const s1 = Math.sin(x);
  const s2 = Math.sin(y);
  const s3 = Math.sin(z);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ];
}

function composeTRS(tf) {
  const [px, py, pz] = tf.position;
  const [qx, qy, qz, qw] = eulerDegToQuat(...tf.rotation);
  const [sx, sy, sz] = tf.scale;

  const x2 = qx + qx;
  const y2 = qy + qy;
  const z2 = qz + qz;
  const xx = qx * x2;
  const xy = qx * y2;
  const xz = qx * z2;
  const yy = qy * y2;
  const yz = qy * z2;
  const zz = qz * z2;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;

  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    px, py, pz, 1,
  ];
}

function mulMat4(a, b) {
  const out = new Array(16);
  for (let col = 0; col < 4; col += 1) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function invMat4(m) {
  const n11 = m[0], n21 = m[1], n31 = m[2], n41 = m[3];
  const n12 = m[4], n22 = m[5], n32 = m[6], n42 = m[7];
  const n13 = m[8], n23 = m[9], n33 = m[10], n43 = m[11];
  const n14 = m[12], n24 = m[13], n34 = m[14], n44 = m[15];

  const t11 = n23 * n34 * n42 - n24 * n33 * n42 + n24 * n32 * n43 - n22 * n34 * n43 - n23 * n32 * n44 + n22 * n33 * n44;
  const t12 = n14 * n33 * n42 - n13 * n34 * n42 - n14 * n32 * n43 + n12 * n34 * n43 + n13 * n32 * n44 - n12 * n33 * n44;
  const t13 = n13 * n24 * n42 - n14 * n23 * n42 + n14 * n22 * n43 - n12 * n24 * n43 - n13 * n22 * n44 + n12 * n23 * n44;
  const t14 = n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34;

  const det = n11 * t11 + n21 * t12 + n31 * t13 + n41 * t14;
  if (Math.abs(det) < 1e-12) {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  const idet = 1 / det;
  return [
    t11 * idet,
    (n24 * n33 * n41 - n23 * n34 * n41 - n24 * n31 * n43 + n21 * n34 * n43 + n23 * n31 * n44 - n21 * n33 * n44) * idet,
    (n22 * n34 * n41 - n24 * n32 * n41 + n24 * n31 * n42 - n21 * n34 * n42 - n22 * n31 * n44 + n21 * n32 * n44) * idet,
    (n23 * n32 * n41 - n22 * n33 * n41 - n23 * n31 * n42 + n21 * n33 * n42 + n22 * n31 * n43 - n21 * n32 * n43) * idet,

    t12 * idet,
    (n13 * n34 * n41 - n14 * n33 * n41 + n14 * n31 * n43 - n11 * n34 * n43 - n13 * n31 * n44 + n11 * n33 * n44) * idet,
    (n14 * n32 * n41 - n12 * n34 * n41 - n14 * n31 * n42 + n11 * n34 * n42 + n12 * n31 * n44 - n11 * n32 * n44) * idet,
    (n12 * n33 * n41 - n13 * n32 * n41 + n13 * n31 * n42 - n11 * n33 * n42 - n12 * n31 * n43 + n11 * n32 * n43) * idet,

    t13 * idet,
    (n14 * n23 * n41 - n13 * n24 * n41 - n14 * n21 * n43 + n11 * n24 * n43 + n13 * n21 * n44 - n11 * n23 * n44) * idet,
    (n12 * n24 * n41 - n14 * n22 * n41 + n14 * n21 * n42 - n11 * n24 * n42 - n12 * n21 * n44 + n11 * n22 * n44) * idet,
    (n13 * n22 * n41 - n12 * n23 * n41 - n13 * n21 * n42 + n11 * n23 * n42 + n12 * n21 * n43 - n11 * n22 * n43) * idet,

    t14 * idet,
    (n13 * n24 * n31 - n14 * n23 * n31 + n14 * n21 * n33 - n11 * n24 * n33 - n13 * n21 * n34 + n11 * n23 * n34) * idet,
    (n14 * n22 * n31 - n12 * n24 * n31 - n14 * n21 * n32 + n11 * n24 * n32 + n12 * n21 * n34 - n11 * n22 * n34) * idet,
    (n12 * n23 * n31 - n13 * n22 * n31 + n13 * n21 * n32 - n11 * n23 * n32 - n12 * n21 * n33 + n11 * n22 * n33) * idet,
  ];
}

function decomposeTRS(m) {
  const sx = Math.hypot(m[0], m[1], m[2]) || 1;
  const sy = Math.hypot(m[4], m[5], m[6]) || 1;
  const sz = Math.hypot(m[8], m[9], m[10]) || 1;

  const r11 = m[0] / sx, r21 = m[1] / sx, r31 = m[2] / sx;
  const r12 = m[4] / sy, r22 = m[5] / sy, r32 = m[6] / sy;
  const r13 = m[8] / sz, r23 = m[9] / sz, r33 = m[10] / sz;

  const ry = Math.asin(Math.max(-1, Math.min(1, r13)));
  let rx, rz;
  if (Math.abs(r13) < 0.9999999) {
    rx = Math.atan2(-r23, r33);
    rz = Math.atan2(-r12, r11);
  } else {
    rx = Math.atan2(r32, r22);
    rz = 0;
  }

  return {
    position: [round4(m[12]), round4(m[13]), round4(m[14])],
    rotation: [round4(rx * RAD2DEG), round4(ry * RAD2DEG), round4(rz * RAD2DEG)],
    scale: [
      Math.max(0.0001, round4(sx)),
      Math.max(0.0001, round4(sy)),
      Math.max(0.0001, round4(sz)),
    ],
  };
}

export function getWorldMatrixForObject(worldState, objectId) {
  const chain = [];
  let cur = worldState.getObject(objectId);
  const seen = new Set();
  while (cur && !seen.has(cur.objectId)) {
    seen.add(cur.objectId);
    chain.unshift(cur);
    cur = cur.parentId ? worldState.getObject(cur.parentId) : null;
  }
  let mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const node of chain) {
    mat = mulMat4(mat, composeTRS(node.transform));
  }
  return mat;
}

export function getWorldPositionForObject(worldState, objectId) {
  const m = getWorldMatrixForObject(worldState, objectId);
  return [round4(m[12]), round4(m[13]), round4(m[14])];
}

export class CommandManager {
  constructor(worldState) {
    this.worldState = worldState;
    this.undoStack = [];
    this.redoStack = [];
    this._nextNodeId = 1;
    this._currentNodeId = 0;
    this._savedNodeId = 0;
    this._listeners = new Set();
  }

  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _notify() {
    const status = this.getStatus();
    for (const listener of this._listeners) {
      try {
        listener(status);
      } catch (err) {
        console.error('[CommandManager listener error]', err);
      }
    }
    this.worldState.emit('history:changed', status);
  }

  get isDirty() {
    return this._currentNodeId !== this._savedNodeId;
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  getStatus() {
    return {
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      isDirty: this.isDirty,
    };
  }

  markSaved() {
    this._savedNodeId = this._currentNodeId;
    this._notify();
  }

  clearHistory({ markClean = true } = {}) {
    for (const command of this.redoStack) {
      try { command.discardRedo?.(this.worldState); } catch (error) { console.warn('[CommandManager] Could not discard redo resources:', error); }
    }
    this.undoStack = [];
    this.redoStack = [];
    this._currentNodeId = 0;
    this._nextNodeId = 1;
    this._savedNodeId = markClean ? 0 : -1;
    this._notify();
  }

  execute(command) {
    assertCommandLayersEditable(this.worldState, command);
    const result = command.execute(this.worldState);
    command._prevNodeId = this._currentNodeId;
    command._nextNodeId = this._nextNodeId++;
    this._currentNodeId = command._nextNodeId;

    this.undoStack.push(command);
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }
    const discardedRedo = this.redoStack;
    this.redoStack = [];
    for (const undoneCommand of discardedRedo) {
      try { undoneCommand.discardRedo?.(this.worldState); } catch (error) { console.warn('[CommandManager] Could not discard redo resources:', error); }
    }
    this._notify();
    return result;
  }

  recordExecuted(command) {
    if (!command) return;
    command._prevNodeId = this._currentNodeId;
    command._nextNodeId = this._nextNodeId++;
    this._currentNodeId = command._nextNodeId;

    this.undoStack.push(command);
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }
    const discardedRedo = this.redoStack;
    this.redoStack = [];
    for (const undoneCommand of discardedRedo) {
      try { undoneCommand.discardRedo?.(this.worldState); } catch (error) { console.warn('[CommandManager] Could not discard redo resources:', error); }
    }
    this._notify();
  }

  undo() {
    if (!this.canUndo()) return false;
    const command = this.undoStack.pop();
    command.undo(this.worldState);
    this._currentNodeId = command._prevNodeId;
    this.redoStack.push(command);
    this._notify();
    return true;
  }

  redo() {
    if (!this.canRedo()) return false;
    const command = this.redoStack.pop();
    assertCommandLayersEditable(this.worldState, command);
    command.execute(this.worldState);
    this._currentNodeId = command._nextNodeId;
    this.undoStack.push(command);
    this._notify();
    return true;
  }
}

function assertCommandLayersEditable(worldState, command) {
  const ids = new Set([
    ...(Array.isArray(command?.objectIds) ? command.objectIds : []),
    ...(Array.isArray(command?.objects) ? command.objects.map((object) => object?.objectId) : []),
    command?.objectId,
    command?.newParentId,
  ].filter(Boolean));
  for (const objectId of ids) {
    const object = worldState.getObject?.(objectId);
    if (object && worldState.isLayerLocked?.(object.layerId)) {
      const layer = worldState.getLayer(object.layerId);
      throw new Error(`Layer "${layer?.name || object.layerId}" đang bị khóa.`);
    }
  }
  const nextLayerId = command?.patch?.layerId;
  if (nextLayerId && worldState.isLayerLocked?.(nextLayerId)) {
    const layer = worldState.getLayer(nextLayerId);
    throw new Error(`Layer "${layer?.name || nextLayerId}" đang bị khóa.`);
  }
}

function isContainerType(type) {
  return type === 'group' || type === 'building';
}

function isProceduralObjType(type) {
  return isProceduralType(type);
}

export function computeCollisionBoxSize(baseSize, rotationDeg, scale) {
  const bx = Math.abs((baseSize?.[0] ?? 1) * (scale?.[0] ?? 1));
  const by = Math.abs((baseSize?.[1] ?? 1) * (scale?.[1] ?? 1));
  const bz = Math.abs((baseSize?.[2] ?? 1) * (scale?.[2] ?? 1));
  const m = composeTRS({
    position: [0, 0, 0],
    rotation: rotationDeg || [0, 0, 0],
    scale: [1, 1, 1],
  });
  const sx = Math.abs(m[0]) * bx + Math.abs(m[4]) * by + Math.abs(m[8]) * bz;
  const sy = Math.abs(m[1]) * bx + Math.abs(m[5]) * by + Math.abs(m[9]) * bz;
  const sz = Math.abs(m[2]) * bx + Math.abs(m[6]) * by + Math.abs(m[10]) * bz;
  return [round4(sx), round4(sy), round4(sz)];
}

export class CreateObjectCommand {
  constructor({
    assetId = null,
    parentId = null,
    zoneId = null,
    transform = null,
    name = null,
    type = 'object',
    materialRef = null,
    collision = null,
    metadata = null,
  } = {}) {
    const resolvedType =
      type === 'building' ? 'building' : type === 'group' ? 'group' : 'object';
    this.label =
      resolvedType === 'building'
        ? 'Create Building'
        : resolvedType === 'group'
        ? 'Create Group'
        : 'Create Object';
    this.type = resolvedType;
    this.assetId = isContainerType(resolvedType) ? null : assetId;
    this.parentId = parentId ?? null;
    this.zoneId = zoneId ?? null;
    this.transform = transform ? deepClone(transform) : createDefaultTransform();
    this.name = name;
    this.materialRef = isContainerType(resolvedType) ? null : materialRef ?? null;
    this.collision = collision ? deepClone(collision) : null;
    this.metadata = metadata ? deepClone(metadata) : {};
    this._snapshot = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    if (this.type === 'object' && !worldState.hasAsset(this.assetId)) {
      throw new Error(`Không thể tạo Object: Asset "${this.assetId}" không tồn tại.`);
    }
    if (this.type === 'object' && worldState.getAsset(this.assetId)?.type && worldState.getAsset(this.assetId).type !== 'model') {
      throw new Error('Chỉ Asset loại model mới có thể được đặt thành Object.');
    }
    if (this.materialRef && !worldState.hasMaterial(this.materialRef)) {
      throw new Error(`Material "${this.materialRef}" không tồn tại.`);
    }

    let resolvedZoneId = this.zoneId || worldState.getActiveZoneId();
    if (this.parentId !== null) {
      const parentObj = worldState.getObject(this.parentId);
      if (!parentObj) {
        throw new Error(`Không thể tạo Object: Parent "${this.parentId}" không tồn tại.`);
      }
      if (!worldState.isOpenWorld && this.zoneId && this.zoneId !== parentObj.zoneId) {
        throw new Error('Parent và Child phải thuộc cùng một Zone.');
      }
      resolvedZoneId = parentObj.zoneId;
    }

    if (!worldState.hasZone(resolvedZoneId)) {
      throw new Error(`Zone "${resolvedZoneId}" không tồn tại.`);
    }

    const tfErrors = validateTransform(this.transform, 'CreateObject');
    if (tfErrors.length > 0) {
      throw new Error(tfErrors.join(' '));
    }

    if (!this._snapshot) {
      const objectId = worldState.generateObjectId();
      const name =
        typeof this.name === 'string' && this.name.trim() !== ''
          ? this.name.trim()
          : this.type === 'building'
          ? worldState.generateBuildingName()
          : this.type === 'group'
          ? worldState.generateGroupName()
          : worldState.generateObjectName();
      const baseSize = this.metadata?._baseCollisionSize || [1, 1, 1];
      const collision =
        this.collision ??
        (isContainerType(this.type)
          ? { type: 'none', size: [0, 0, 0] }
          : createDefaultCollision(
              computeCollisionBoxSize(
                baseSize,
                this.transform.rotation,
                this.transform.scale
              )
            ));
      const meta = deepClone(this.metadata || {});
      if (this.type === 'building') {
        if (meta.floors === undefined) meta.floors = 1;
        if (meta.tag === undefined) meta.tag = 'Building';
      }
      this._snapshot = {
        objectId,
        type: this.type,
        name,
        assetId: this.assetId,
        zoneId: resolvedZoneId,
        parentId: this.parentId,
        materialRef: this.materialRef,
        prefabRef: null,
        collision,
        transform: deepClone(this.transform),
        visible: true,
        metadata: meta,
      };
    }

    this._prevSelection = worldState.getSelection();
    worldState._insertObject(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'create',
      objectIds: [this._snapshot.objectId],
    });
    worldState.setSelection([this._snapshot.objectId]);
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._removeObjectsByIds(new Set([this._snapshot.objectId]));
    worldState.emit('world:changed', {
      reason: 'undo-create',
      objectIds: [this._snapshot.objectId],
    });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class UpdateObjectCommand {
  constructor({ objectId, patch }) {
    this.label = 'Update Object';
    this.objectId = objectId;
    this.after = deepClone(patch);
    this.before = null;
  }

  execute(worldState) {
    const current = worldState.getObject(this.objectId);
    if (!current) {
      throw new Error(`Object "${this.objectId}" không tồn tại.`);
    }

    if (
      current.locked === true &&
      this.after.locked !== false &&
      (this.after.transform !== undefined || this.after.parentId !== undefined)
    ) {
      throw new Error(`Object "${current.name}" đang bị khóa.`);
    }

    if (this.after.name !== undefined) {
      if (typeof this.after.name !== 'string' || this.after.name.trim() === '') {
        throw new Error('Tên Object không được để trống.');
      }
      this.after.name = this.after.name.trim();
    }

    if (this.after.audio !== undefined && this.after.audio !== null) {
      const audio = this.after.audio;
      const asset = worldState.getAsset(audio.assetId);
      if (!asset || asset.type !== 'audio') throw new Error('Audio Source phải tham chiếu Asset audio tồn tại.');
      if (!Number.isFinite(audio.volume ?? 1) || (audio.volume ?? 1) < 0 || (audio.volume ?? 1) > 2) throw new Error('Audio volume phải nằm trong [0, 2].');
      if (!Number.isFinite(audio.refDistance ?? 5) || (audio.refDistance ?? 5) <= 0 || !Number.isFinite(audio.maxDistance ?? 80) || (audio.maxDistance ?? 80) <= (audio.refDistance ?? 5)) throw new Error('Audio refDistance phải nhỏ hơn maxDistance.');
      if ((audio.class === 'Music' || audio.bus === 'Music' || asset.importSettings?.class === 'Music') && audio.spatial !== false) throw new Error('Music không thể gán làm nguồn âm thanh 3D.');
      this.after.audio = { bus: 'SFX', volume: 1, pitch: 1, loop: false, autoplay: false, spatial: true, distanceModel: 'inverse', refDistance: 5, maxDistance: 80, rolloff: 1, cullBeyondMax: true, priority: 50, ...deepClone(audio) };
    }

    if (this.after.transform !== undefined) {
      const mergedTransform = {
        position: this.after.transform.position ?? current.transform.position,
        rotation: this.after.transform.rotation ?? current.transform.rotation,
        scale: this.after.transform.scale ?? current.transform.scale,
      };
      const errors = validateTransform(mergedTransform, `Object "${this.objectId}"`);
      if (errors.length > 0) {
        throw new Error(errors.join(' '));
      }
      this.after.transform = deepClone(mergedTransform);

      if (
        this.after.collision === undefined &&
        current.collision?.type === 'box' &&
        !isContainerType(current.type)
      ) {
        const baseSize = current.metadata?._baseCollisionSize || [1, 1, 1];
        this.after.collision = {
          type: 'box',
          size: computeCollisionBoxSize(
            baseSize,
            mergedTransform.rotation,
            mergedTransform.scale
          ),
        };
      }
    }

    if (this.after.metadata !== undefined) {
      this.after.metadata = {
        ...(current.metadata || {}),
        ...deepClone(this.after.metadata),
      };
    } else if (isAiObject(current) && !current.metadata.generatedBy.edited) {
      this.after.metadata = markMetadataEdited(current.metadata);
    }

    if (!this.before) {
      this.before = {};
      if (this.after.name !== undefined) this.before.name = current.name;
      if (this.after.visible !== undefined) this.before.visible = current.visible;
      if (this.after.locked !== undefined) this.before.locked = Boolean(current.locked);
      if (this.after.order !== undefined) this.before.order = current.order ?? null;
      if (this.after.audio !== undefined) this.before.audio = current.audio ? deepClone(current.audio) : null;
      if (this.after.layerId !== undefined) this.before.layerId = current.layerId;
      if (this.after.materialRef !== undefined) this.before.materialRef = current.materialRef ?? null;
      if (this.after.collision !== undefined) {
        this.before.collision = current.collision ? deepClone(current.collision) : null;
      }
      if (this.after.metadata !== undefined) {
        this.before.metadata = deepClone(current.metadata || {});
      }
      if (this.after.transform !== undefined) {
        this.before.transform = deepClone(current.transform);
      }
    }

    worldState._patchObject(this.objectId, this.after);
    worldState.emit('world:changed', {
      reason: 'update',
      objectIds: [this.objectId],
    });
    return worldState.getObject(this.objectId);
  }

  undo(worldState) {
    if (!this.before) return;
    worldState._patchObject(this.objectId, this.before);
    worldState.emit('world:changed', {
      reason: 'undo-update',
      objectIds: [this.objectId],
    });
  }
}

export class UpdateObjectsBatchCommand {
  constructor({ updates, label = 'Update Selection' }) {
    this.label = label;
    this.updates = deepClone(updates);
    this._beforeList = null;
  }

  execute(worldState) {
    if (!Array.isArray(this.updates) || this.updates.length === 0) return;

    if (!this._beforeList) {
      this._beforeList = [];
      for (const item of this.updates) {
        const cur = worldState.getObject(item.objectId);
        if (!cur) throw new Error(`Object "${item.objectId}" không tồn tại.`);
        if (
          cur.locked === true &&
          item.patch.locked !== false &&
          (item.patch.transform !== undefined || item.patch.parentId !== undefined)
        ) {
          throw new Error(`Object "${cur.name}" đang bị khóa.`);
        }
        if (item.patch.transform) {
          const merged = {
            position: item.patch.transform.position ?? cur.transform.position,
            rotation: item.patch.transform.rotation ?? cur.transform.rotation,
            scale: item.patch.transform.scale ?? cur.transform.scale,
          };
          const errs = validateTransform(merged, `Object "${item.objectId}"`);
          if (errs.length > 0) throw new Error(errs.join(' '));
          item.patch.transform = deepClone(merged);
          if (
            item.patch.collision === undefined &&
            cur.collision?.type === 'box' &&
            !isContainerType(cur.type)
          ) {
            const baseSize = cur.metadata?._baseCollisionSize || [1, 1, 1];
            item.patch.collision = {
              type: 'box',
              size: computeCollisionBoxSize(baseSize, merged.rotation, merged.scale),
            };
          }
        }
        if (isAiObject(cur) && !cur.metadata.generatedBy.edited && item.patch.metadata === undefined) {
          item.patch.metadata = markMetadataEdited(cur.metadata);
        }
        const beforePatch = {};
        if (item.patch.name !== undefined) beforePatch.name = cur.name;
        if (item.patch.visible !== undefined) beforePatch.visible = cur.visible;
        if (item.patch.locked !== undefined) beforePatch.locked = Boolean(cur.locked);
        if (item.patch.order !== undefined) beforePatch.order = cur.order ?? null;
        if (item.patch.layerId !== undefined) beforePatch.layerId = cur.layerId;
        if (item.patch.materialRef !== undefined) beforePatch.materialRef = cur.materialRef ?? null;
        if (item.patch.collision !== undefined) {
          beforePatch.collision = cur.collision ? deepClone(cur.collision) : null;
        }
        if (item.patch.transform !== undefined) {
          beforePatch.transform = deepClone(cur.transform);
        }
        if (item.patch.metadata !== undefined) {
          beforePatch.metadata = deepClone(cur.metadata || {});
        }
        this._beforeList.push({ objectId: item.objectId, patch: beforePatch });
      }
    }

    for (const item of this.updates) {
      worldState._patchObject(item.objectId, item.patch);
    }
    worldState.emit('world:changed', {
      reason: 'batch-update',
      objectIds: this.updates.map((u) => u.objectId),
    });
  }

  undo(worldState) {
    if (!this._beforeList) return;
    for (const item of this._beforeList) {
      worldState._patchObject(item.objectId, item.patch);
    }
    worldState.emit('world:changed', {
      reason: 'undo-batch-update',
      objectIds: this._beforeList.map((u) => u.objectId),
    });
  }
}

export function filterTopSelectedIds(worldState, objectIds) {
  const uniqueIds = [];
  const seenInput = new Set();
  for (const id of objectIds || []) {
    if (typeof id === 'string' && !seenInput.has(id) && worldState.hasObject(id)) {
      seenInput.add(id);
      uniqueIds.push(id);
    }
  }
  return uniqueIds.filter((id) => {
    let cur = worldState.getObject(id);
    const chainSeen = new Set();
    while (cur && cur.parentId && !chainSeen.has(cur.objectId)) {
      chainSeen.add(cur.objectId);
      if (seenInput.has(cur.parentId)) return false;
      cur = worldState.getObject(cur.parentId);
    }
    return true;
  });
}

export class ReparentObjectCommand {
  constructor({ objectId, newParentId }) {
    this.label = 'Change Parent';
    this.objectId = objectId;
    this.newParentId = newParentId ?? null;
    this.oldParentId = undefined;
    this._prevMetadata = undefined;
    this._nextMetadata = undefined;
  }

  execute(worldState) {
    const current = worldState.getObject(this.objectId);
    if (!current) {
      throw new Error(`Object "${this.objectId}" không tồn tại.`);
    }
    if (current.locked === true) {
      throw new Error(`Object "${current.name}" đang bị khóa.`);
    }
    if (this.newParentId === this.objectId) {
      throw new Error('Object không thể làm parent của chính nó.');
    }
    if (this.newParentId !== null) {
      const parentObj = worldState.getObject(this.newParentId);
      if (!parentObj) {
        throw new Error(`Parent "${this.newParentId}" không tồn tại.`);
      }
      if (!worldState.isOpenWorld && parentObj.zoneId !== current.zoneId) {
        throw new Error('Parent và Child phải thuộc cùng một Zone.');
      }
      if (worldState.isDescendant(this.newParentId, this.objectId)) {
        throw new Error('Không thể chuyển Object vào bên trong con/cháu của chính nó.');
      }
    }

    if (this.oldParentId === undefined) {
      this.oldParentId = current.parentId ?? null;
      if (isAiObject(current) && !current.metadata.generatedBy.edited) {
        this._prevMetadata = deepClone(current.metadata || {});
        this._nextMetadata = markMetadataEdited(current.metadata);
      }
    }

    const patch = { parentId: this.newParentId };
    if (this._nextMetadata) patch.metadata = this._nextMetadata;
    worldState._patchObject(this.objectId, patch);
    worldState.emit('world:changed', {
      reason: 'reparent',
      objectIds: [this.objectId],
    });
  }

  undo(worldState) {
    if (this.oldParentId === undefined) return;
    const patch = { parentId: this.oldParentId };
    if (this._prevMetadata !== undefined) patch.metadata = this._prevMetadata;
    worldState._patchObject(this.objectId, patch);
    worldState.emit('world:changed', {
      reason: 'undo-reparent',
      objectIds: [this.objectId],
    });
  }
}

export class ReparentObjectsBatchCommand {
  constructor({
    objectIds,
    newParentId = null,
    keepWorldTransform = true,
    insertBeforeId = null,
    insertAfterId = null,
  }) {
    this.label = 'Reparent Object(s)';
    this.objectIds = Array.isArray(objectIds) ? [...new Set(objectIds)] : [];
    this.newParentId = newParentId ?? null;
    this.keepWorldTransform = Boolean(keepWorldTransform);
    this.insertBeforeId = insertBeforeId ?? null;
    this.insertAfterId = insertAfterId ?? null;
    this._changes = null;
    this._orderChanges = null;
  }

  execute(worldState) {
    if (!this._changes) {
      const topIds = filterTopSelectedIds(worldState, this.objectIds);
      if (topIds.length === 0) {
        throw new Error('Không có Object hợp lệ để di chuyển.');
      }

      const parentObj = this.newParentId !== null ? worldState.getObject(this.newParentId) : null;
      if (this.newParentId !== null && !parentObj) {
        throw new Error(`Parent "${this.newParentId}" không tồn tại.`);
      }

      for (const id of topIds) {
        const obj = worldState.getObject(id);
        if (!obj) throw new Error(`Object "${id}" không tồn tại.`);
        if (obj.locked === true) {
          throw new Error(`Object "${obj.name}" đang bị khóa.`);
        }
        if (this.newParentId !== null) {
          if (this.newParentId === id || worldState.isDescendant(this.newParentId, id)) {
            throw new Error('Không thể chuyển Object vào bên trong hoặc con/cháu của chính nó.');
          }
          if (!worldState.isOpenWorld && parentObj.zoneId !== obj.zoneId) {
            throw new Error('Parent và Child phải thuộc cùng một Zone.');
          }
        }
      }

      const parentWorldInv = this.newParentId
        ? invMat4(getWorldMatrixForObject(worldState, this.newParentId))
        : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

      this._changes = topIds.map((id) => {
        const cur = worldState.getObject(id);
        let nextTransform = null;
        if (this.keepWorldTransform && (cur.parentId ?? null) !== this.newParentId) {
          const wm = getWorldMatrixForObject(worldState, id);
          nextTransform = decomposeTRS(mulMat4(parentWorldInv, wm));
        }
        return {
          objectId: id,
          prevParentId: cur.parentId ?? null,
          nextParentId: this.newParentId,
          prevTransform: nextTransform ? deepClone(cur.transform) : null,
          nextTransform,
          prevMetadata: isAiObject(cur) && !cur.metadata.generatedBy.edited ? deepClone(cur.metadata || {}) : undefined,
          nextMetadata: isAiObject(cur) && !cur.metadata.generatedBy.edited ? markMetadataEdited(cur.metadata) : undefined,
        };
      });

      this._orderChanges = [];
      if (this.insertBeforeId || this.insertAfterId) {
        const targetZoneId = parentObj?.zoneId || worldState.getObject(topIds[0])?.zoneId || null;
        const topSet = new Set(topIds);
        const existingSiblings = worldState
          .getObjects()
          .filter(
            (o) =>
              (o.parentId ?? null) === this.newParentId &&
              (worldState.isOpenWorld || !targetZoneId || o.zoneId === targetZoneId) &&
              !topSet.has(o.objectId)
          )
          .sort((a, b) => {
            const ao = Number.isFinite(a.order) ? a.order : Infinity;
            const bo = Number.isFinite(b.order) ? b.order : Infinity;
            if (ao !== bo) return ao - bo;
            return a.name.localeCompare(b.name);
          });
        const orderedIds = existingSiblings.map((o) => o.objectId);
        const anchorId = this.insertBeforeId || this.insertAfterId;
        const anchorIdx = orderedIds.indexOf(anchorId);
        if (anchorIdx !== -1) {
          const insertIdx = this.insertBeforeId ? anchorIdx : anchorIdx + 1;
          orderedIds.splice(insertIdx, 0, ...topIds);
        } else {
          orderedIds.push(...topIds);
        }
        orderedIds.forEach((id, idx) => {
          const obj = worldState.getObject(id);
          if (!obj) return;
          const nextOrder = idx * 10;
          if (obj.order !== nextOrder) {
            this._orderChanges.push({
              objectId: id,
              prevOrder: obj.order ?? null,
              nextOrder,
            });
          }
        });
      }
    }

    return runWorldTransaction(worldState, () => {
      for (const ch of this._changes) {
        const patch = { parentId: ch.nextParentId };
        if (ch.nextTransform) patch.transform = ch.nextTransform;
        if (ch.nextMetadata) patch.metadata = ch.nextMetadata;
        worldState._patchObject(ch.objectId, patch);
      }
      for (const ord of this._orderChanges) {
        worldState._patchObject(ord.objectId, { order: ord.nextOrder });
      }
      worldState.emit('world:changed', {
        reason: 'reparent-batch',
        objectIds: this._changes.map((c) => c.objectId),
      });
    });
  }

  undo(worldState) {
    if (!this._changes) return;
    runWorldTransaction(worldState, () => {
      for (const ord of this._orderChanges || []) {
        worldState._patchObject(ord.objectId, { order: ord.prevOrder });
      }
      for (const ch of this._changes) {
        const patch = { parentId: ch.prevParentId };
        if (ch.prevTransform) patch.transform = ch.prevTransform;
        if (ch.prevMetadata !== undefined) patch.metadata = ch.prevMetadata;
        worldState._patchObject(ch.objectId, patch);
      }
      worldState.emit('world:changed', {
        reason: 'undo-reparent-batch',
        objectIds: this._changes.map((c) => c.objectId),
      });
    });
  }
}

export class DeleteObjectsCommand {
  constructor({ objectId = null, objectIds = null, mode = 'delete-subtree' }) {
    this.label = 'Delete Object(s)';
    this.targetIds = Array.isArray(objectIds)
      ? [...new Set(objectIds)]
      : objectId
      ? [objectId]
      : [];
    this.mode = mode;
    this._deletedSnapshots = null;
    this._reparentedChildren = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    if (this.targetIds.length === 0) {
      throw new Error('Không có Object nào được chọn để xóa.');
    }

    if (!this._deletedSnapshots) {
      this._prevSelection = worldState.getSelection();
      const deleteSet = new Set();
      const orderedDelete = [];
      const reparented = [];

      for (const id of this.targetIds) {
        const target = worldState.getObject(id);
        if (!target) throw new Error(`Object "${id}" không tồn tại.`);

        if (this.mode === 'keep-children') {
          if (!deleteSet.has(target.objectId)) {
            deleteSet.add(target.objectId);
            orderedDelete.push(target);
          }
        } else {
          const subtree = [target, ...worldState.getDescendants(id)];
          for (const node of subtree) {
            if (!deleteSet.has(node.objectId)) {
              deleteSet.add(node.objectId);
              orderedDelete.push(node);
            }
          }
        }
      }

      const lockedNode = orderedDelete.find((node) => node.locked === true);
      if (lockedNode) {
        throw new Error(`Object "${lockedNode.name}" đang bị khóa.`);
      }

      if (this.mode === 'keep-children') {
        for (const id of this.targetIds) {
          for (const child of worldState.getChildren(id)) {
            if (!deleteSet.has(child.objectId)) {
              const childWorld = getWorldMatrixForObject(worldState, child.objectId);
              reparented.push({
                childId: child.objectId,
                prevParentId: child.parentId,
                prevTransform: deepClone(child.transform),
                nextTransform: decomposeTRS(childWorld),
              });
            }
          }
        }
      }

      this._deletedSnapshots = orderedDelete;
      this._reparentedChildren = reparented;
    }

    for (const childRel of this._reparentedChildren) {
      worldState._patchObject(childRel.childId, {
        parentId: null,
        transform: childRel.nextTransform,
      });
    }

    const idsToRemove = new Set(this._deletedSnapshots.map((o) => o.objectId));
    worldState._removeObjectsByIds(idsToRemove);
    worldState.emit('world:changed', {
      reason: 'delete',
      objectIds: [...idsToRemove],
    });
    worldState.emit('selection:changed', {
      selection: worldState.getSelection(),
      primaryId: worldState.getPrimarySelectionId?.() || null,
    });
  }

  undo(worldState) {
    if (!this._deletedSnapshots) return;
    for (const snap of this._deletedSnapshots) {
      worldState._insertObject(snap);
    }
    for (const childRel of this._reparentedChildren) {
      worldState._patchObject(childRel.childId, {
        parentId: childRel.prevParentId,
        transform: childRel.prevTransform,
      });
    }
    worldState.emit('world:changed', {
      reason: 'undo-delete',
      objectIds: this._deletedSnapshots.map((o) => o.objectId),
    });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class DuplicateObjectCommand {
  constructor({ objectId = null, objectIds = null }) {
    this.label = 'Duplicate';
    this.sourceIds = Array.isArray(objectIds)
      ? [...new Set(objectIds)]
      : objectId
      ? [objectId]
      : [];
    this._createdSnapshots = null;
    this._rootNewIds = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    if (this.sourceIds.length === 0) {
      throw new Error('Không có Object nào để nhân bản.');
    }

    if (!this._createdSnapshots) {
      const sourceSet = new Set(this.sourceIds);
      const topRoots = [];
      for (const id of this.sourceIds) {
        const obj = worldState.getObject(id);
        if (!obj) throw new Error(`Object "${id}" không tồn tại.`);
        let hasSelectedAncestor = false;
        let cur = obj;
        const seen = new Set();
        while (cur && cur.parentId && !seen.has(cur.objectId)) {
          seen.add(cur.objectId);
          if (sourceSet.has(cur.parentId)) {
            hasSelectedAncestor = true;
            break;
          }
          cur = worldState.getObject(cur.parentId);
        }
        if (!hasSelectedAncestor) topRoots.push(obj);
      }

      this._createdSnapshots = [];
      this._rootNewIds = [];
      this._prevSelection = worldState.getSelection();

      for (const root of topRoots) {
        const descendants = worldState.getDescendants(root.objectId);
        const allSource = [root, ...descendants];
        const idMap = new Map();

        for (const src of allSource) {
          idMap.set(src.objectId, worldState.generateObjectId());
        }

        for (const src of allSource) {
          const newId = idMap.get(src.objectId);
          const newParentId =
            src.objectId === root.objectId
              ? root.parentId ?? null
              : idMap.get(src.parentId) ?? null;
          const newName =
            src.type === 'building'
              ? worldState.generateBuildingName()
              : src.type === 'group'
              ? worldState.generateGroupName()
              : worldState.generateObjectName();
          const isCont = isContainerType(src.type);
          const isProc = isProceduralObjType(src.type) || Boolean(src.generator);
          const cloned = {
            objectId: newId,
            type: isCont ? src.type : isProc ? src.type : 'object',
            name: newName,
            assetId: isCont || isProc ? null : src.assetId,
            zoneId: src.zoneId,
            parentId: newParentId,
            materialRef: src.materialRef ?? null,
            prefabRef: null,
            collision: src.collision ? deepClone(src.collision) : null,
            transform: deepClone(src.transform),
            visible: src.visible,
            ...(src.audio ? { audio: deepClone(src.audio) } : {}),
            ...(src.generator ? { generator: deepClone(src.generator) } : {}),
            ...(Array.isArray(src.edits) && src.edits.length > 0 ? { edits: deepClone(src.edits) } : {}),
            metadata: deepClone(src.metadata || {}),
          };
          this._createdSnapshots.push(cloned);
          worldState._insertObject(cloned);
        }
        this._rootNewIds.push(idMap.get(root.objectId));
      }

      worldState.emit('world:changed', {
        reason: 'duplicate',
        objectIds: this._createdSnapshots.map((o) => o.objectId),
      });
      worldState.setSelection(this._rootNewIds);
      return this.sourceIds.length === 1
        ? deepClone(this._createdSnapshots[0])
        : deepClone(this._createdSnapshots);
    }

    this._prevSelection = worldState.getSelection();
    for (const snap of this._createdSnapshots) {
      worldState._insertObject(snap);
    }
    worldState.emit('world:changed', {
      reason: 'duplicate',
      objectIds: this._createdSnapshots.map((o) => o.objectId),
    });
    worldState.setSelection(this._rootNewIds);
    return this.sourceIds.length === 1
      ? deepClone(this._createdSnapshots[0])
      : deepClone(this._createdSnapshots);
  }

  undo(worldState) {
    if (!this._createdSnapshots) return;
    const ids = new Set(this._createdSnapshots.map((o) => o.objectId));
    worldState._removeObjectsByIds(ids);
    worldState.emit('world:changed', {
      reason: 'undo-duplicate',
      objectIds: [...ids],
    });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class AddAssetCommand {
  constructor({
    name,
    path,
    assetId = null,
    tags = undefined,
    size = undefined,
    footprintRadius = undefined,
    defaultScale = undefined,
    placement = undefined,
    role = undefined,
    style = undefined,
    module = undefined,
    pivot = undefined,
    facing = undefined,
    materials = undefined,
    confirmed = undefined,
    analysis = undefined,
    assetFields = undefined,
    extractedBundle = null,
  }) {
    this.label = 'Import Asset';
    this.name = name;
    this.path = path;
    this.assetId = assetId;
    this.extractedBundle = extractedBundle ? deepClone(extractedBundle) : null;
    this.catalogFields = {
      tags,
      size,
      footprintRadius,
      defaultScale,
      placement,
      role,
      style,
      module,
      pivot,
      facing,
      materials,
      confirmed,
      analysis,
      ...(assetFields && typeof assetFields === 'object' ? deepClone(assetFields) : {}),
      ...(Array.isArray(extractedBundle?.materialSlots) && extractedBundle.materialSlots.length > 0
        ? { materialSlots: deepClone(extractedBundle.materialSlots) }
        : {}),
    };
    this._assetSnapshot = null;
    this._insertedTextureIds = [];
    this._insertedMaterialAssetIds = [];
    this._insertedMaterialRecordIds = [];
  }

  execute(worldState) {
    if (typeof this.name !== 'string' || this.name.trim() === '') {
      throw new Error('Tên Asset không được để trống.');
    }
    if (typeof this.path !== 'string' || this.path.trim() === '') {
      throw new Error('Đường dẫn Asset không được để trống.');
    }
    if (!this._assetSnapshot) {
      const id = this.assetId || worldState.generateAssetId();
      if (worldState.hasAsset(id)) {
        throw new Error(`Asset ID "${id}" đã tồn tại.`);
      }
      this._assetSnapshot = {
        assetId: id,
        name: this.name.trim(),
        path: this.path.trim(),
        ...this.catalogFields,
      };
    }
    this._insertedTextureIds = [];
    this._insertedMaterialAssetIds = [];
    this._insertedMaterialRecordIds = [];
    runWorldTransaction(worldState, () => {
      for (const texAsset of this.extractedBundle?.textureAssets || []) {
        if (!worldState.hasAsset(texAsset.assetId)) {
          worldState._insertAsset(texAsset);
          this._insertedTextureIds.push(texAsset.assetId);
        }
      }
      for (const matRec of this.extractedBundle?.materialRecords || []) {
        if (!worldState.hasMaterial(matRec.materialId)) {
          worldState._insertMaterial(matRec);
          this._insertedMaterialRecordIds.push(matRec.materialId);
        }
      }
      for (const matAsset of this.extractedBundle?.materialAssets || []) {
        if (!worldState.hasAsset(matAsset.assetId)) {
          worldState._insertAsset(matAsset);
          this._insertedMaterialAssetIds.push(matAsset.assetId);
        }
      }
      worldState._insertAsset(this._assetSnapshot);
    });
    worldState.emit('assets:changed', {
      reason: 'add',
      assetId: this._assetSnapshot.assetId,
    });
    return worldState.getAsset(this._assetSnapshot.assetId);
  }

  undo(worldState) {
    if (!this._assetSnapshot) return;
    if (worldState.getAssetUsageCount(this._assetSnapshot.assetId) > 0) {
      throw new Error('Không thể Undo Import Asset khi đang có Instance sử dụng.');
    }
    runWorldTransaction(worldState, () => {
      worldState._removeAssetById(this._assetSnapshot.assetId);
      for (const id of this._insertedMaterialAssetIds) {
        if (worldState.getAssetUsageCount(id) === 0) worldState._removeAssetById(id);
      }
      for (const id of this._insertedMaterialRecordIds) {
        if (worldState.getMaterialUsageCount(id) === 0) worldState._removeMaterialById(id);
      }
      for (const id of this._insertedTextureIds) {
        if (worldState.getAssetUsageCount(id) === 0) worldState._removeAssetById(id);
      }
    });
    worldState.emit('assets:changed', {
      reason: 'undo-add',
      assetId: this._assetSnapshot.assetId,
    });
  }
}

export class ExtractGlbMaterialsCommand {
  constructor({
    modelAssetId,
    textureAssets = [],
    materialAssets = [],
    materialRecords = [],
    materialSlots = [],
    legacyMaterialSummaries = null,
    label = 'Extract Materials & Textures',
  } = {}) {
    this.label = label;
    this.modelAssetId = modelAssetId;
    this.textureAssets = deepClone(textureAssets);
    this.materialAssets = deepClone(materialAssets);
    this.materialRecords = deepClone(materialRecords);
    this.materialSlots = deepClone(materialSlots);
    this.legacyMaterialSummaries = legacyMaterialSummaries ? deepClone(legacyMaterialSummaries) : null;
    this._prevModelAsset = null;
    this._insertedTextureIds = [];
    this._insertedMaterialAssetIds = [];
    this._insertedMaterialRecordIds = [];
  }

  execute(worldState) {
    const model = worldState.getAsset(this.modelAssetId);
    if (!model) throw new Error(`Model Asset "${this.modelAssetId}" không tồn tại.`);
    if (!this._prevModelAsset) {
      this._prevModelAsset = {
        materialSlots: model.materialSlots ? deepClone(model.materialSlots) : undefined,
        materials: model.materials ? deepClone(model.materials) : undefined,
      };
    }

    this._insertedTextureIds = [];
    this._insertedMaterialAssetIds = [];
    this._insertedMaterialRecordIds = [];

    runWorldTransaction(worldState, () => {
      for (const texAsset of this.textureAssets) {
        if (!worldState.hasAsset(texAsset.assetId)) {
          worldState._insertAsset(texAsset);
          this._insertedTextureIds.push(texAsset.assetId);
        }
      }
      for (const matRec of this.materialRecords) {
        if (!worldState.hasMaterial(matRec.materialId)) {
          worldState._insertMaterial(matRec);
          this._insertedMaterialRecordIds.push(matRec.materialId);
        }
      }
      for (const matAsset of this.materialAssets) {
        if (!worldState.hasAsset(matAsset.assetId)) {
          worldState._insertAsset(matAsset);
          this._insertedMaterialAssetIds.push(matAsset.assetId);
        }
      }
      worldState._patchAsset(this.modelAssetId, {
        materialSlots: deepClone(this.materialSlots),
        ...(this.legacyMaterialSummaries ? { materials: deepClone(this.legacyMaterialSummaries) } : {}),
      });
    });

    worldState.emit('assets:changed', {
      reason: 'extract-glb-materials',
      assetId: this.modelAssetId,
    });
    return worldState.getAsset(this.modelAssetId);
  }

  undo(worldState) {
    if (!this._prevModelAsset) return;
    const patch = {
      materialSlots: this._prevModelAsset.materialSlots !== undefined
        ? deepClone(this._prevModelAsset.materialSlots)
        : undefined,
      materials: this._prevModelAsset.materials !== undefined
        ? deepClone(this._prevModelAsset.materials)
        : [],
    };
    runWorldTransaction(worldState, () => {
      worldState._patchAsset(this.modelAssetId, patch);
      for (const id of this._insertedMaterialAssetIds) {
        if (worldState.getAssetUsageCount(id) > 0) {
          throw new Error(`Không thể Undo tách GLB vì Material "${id}" đang được dùng bởi đối tượng khác.`);
        }
        worldState._removeAssetById(id);
      }
      for (const id of this._insertedMaterialRecordIds) {
        if (worldState.getMaterialUsageCount(id) > 0) {
          throw new Error(`Không thể Undo tách GLB vì Material "${id}" đang được dùng bởi đối tượng khác.`);
        }
        worldState._removeMaterialById(id);
      }
      for (const id of this._insertedTextureIds) {
        if (worldState.getAssetUsageCount(id) > 0) {
          throw new Error(`Không thể Undo tách GLB vì Texture "${id}" đang được dùng bởi đối tượng khác.`);
        }
        worldState._removeAssetById(id);
      }
    });
    worldState.emit('assets:changed', {
      reason: 'undo-extract-glb-materials',
      assetId: this.modelAssetId,
    });
  }
}

export class ImportAssetsCommand {
  constructor({ assets = [], label = 'Import Asset Batch' } = {}) {
    this.label = label;
    this.assets = deepClone(assets);
    this._beforeIds = [];
  }

  execute(worldState) {
    if (!Array.isArray(this.assets) || this.assets.length === 0) throw new Error('Lô import không có Asset hợp lệ.');
    if (this._beforeIds.length === 0) {
      const insertedIds = [];
      try {
        runWorldTransaction(worldState, () => {
          for (const asset of this.assets) {
            if (!asset?.assetId || worldState.hasAsset(asset.assetId)) throw new Error(`Asset ID không hợp lệ hoặc đã tồn tại: ${asset?.assetId || '(trống)'}.`);
            worldState._insertAsset(asset);
            insertedIds.push(asset.assetId);
          }
        });
        this._beforeIds = insertedIds;
      } catch (error) {
        this._beforeIds = [];
        throw error;
      }
    } else {
      runWorldTransaction(worldState, () => this.assets.forEach((asset) => worldState._insertAsset(asset)));
    }
    worldState.emit('assets:changed', { reason: 'batch-import', assetIds: this.assets.map((asset) => asset.assetId) });
    return this.assets.map((asset) => worldState.getAsset(asset.assetId));
  }

  undo(worldState) {
    const used = this.assets.find((asset) => worldState.getAssetUsageCount(asset.assetId) > 0);
    if (used) throw new Error(`Không thể Undo lô import: Asset "${used.name}" đang được dùng.`);
    runWorldTransaction(worldState, () => this._beforeIds.forEach((assetId) => worldState._removeAssetById(assetId)));
    worldState.emit('assets:changed', { reason: 'undo-batch-import', assetIds: [...this._beforeIds] });
  }

  discardRedo(worldState) {
    const hashes = [...new Set(this.assets.map((asset) => asset.hash).filter(Boolean))];
    if (hashes.length) Promise.all(hashes.filter((hash) => !worldState.getAssets().some((asset) => asset.hash === hash)).map((hash) => deleteContentBlobFromIDB(hash))).catch((error) => console.warn('[ImportAssetsCommand] Could not remove unused blob after discarding redo:', error));
  }
}

export class UpdateAssetImportSettingsCommand {
  constructor({ assetId, settings = {}, usage = undefined } = {}) {
    this.label = 'Update Texture Settings';
    this.assetId = assetId;
    this.settings = deepClone(settings || {});
    this.usage = usage;
    this.before = null;
    this.after = null;
  }

  execute(worldState) {
    const cur = worldState.getAsset(this.assetId);
    if (!cur) throw new Error(`Asset "${this.assetId}" không tồn tại.`);
    if (cur.type !== 'texture') throw new Error(`Chỉ Asset loại texture mới chỉnh được Texture Import Settings.`);
    if (!this.before) {
      this.before = {
        usage: cur.usage,
        importSettings: deepClone(cur.importSettings || {}),
        importMetadata: deepClone(cur.importMetadata || {}),
      };
    }
    const mergedSettings = normalizeTextureSettings({
      ...(cur.importSettings || {}),
      ...this.settings,
      ...(this.usage !== undefined ? { usage: this.usage } : {}),
    }, cur.usage || 'Auto');
    const nextUsage = mergedSettings.usage === 'Auto' && cur.usage && cur.usage !== 'Auto'
      ? cur.usage
      : mergedSettings.usage;
    mergedSettings.usage = nextUsage;

    const prevMeta = cur.importMetadata || {};
    const srcW = prevMeta.sourceWidth || prevMeta.dimensions?.[0] || prevMeta.width || 1;
    const srcH = prevMeta.sourceHeight || prevMeta.dimensions?.[1] || prevMeta.height || 1;
    const scale = Math.min(1, mergedSettings.maxSize / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));
    const colorSpace = textureColorSpace(nextUsage);
    const estimatedGpuBytes = estimateTextureGpuBytes({
      width,
      height,
      generateMipmaps: mergedSettings.generateMipmaps,
    });

    this.after = {
      usage: nextUsage,
      importSettings: mergedSettings,
      importMetadata: {
        ...deepClone(prevMeta),
        usage: nextUsage,
        colorSpace,
        sourceWidth: srcW,
        sourceHeight: srcH,
        width,
        height,
        dimensions: [width, height],
        estimatedGpuBytes,
      },
    };
    worldState._patchAsset(this.assetId, this.after);
    worldState.emit('assets:changed', {
      reason: 'update-import-settings',
      assetIds: [this.assetId],
    });
    return worldState.getAsset(this.assetId);
  }

  undo(worldState) {
    if (!this.before) return;
    worldState._patchAsset(this.assetId, this.before);
    worldState.emit('assets:changed', {
      reason: 'update-import-settings',
      assetIds: [this.assetId],
    });
  }
}

export class UpdateAssetCatalogCommand {
  constructor({ assetId, patch }) {
    this.label = 'Update Asset Catalog';
    this.assetId = assetId;
    this.after = deepClone(patch || {});
    this.before = null;
  }

  execute(worldState) {
    const cur = worldState.getAsset(this.assetId);
    if (!cur) throw new Error(`Asset "${this.assetId}" không tồn tại.`);

    if (this.after.tags !== undefined) {
      if (typeof this.after.tags === 'string') {
        this.after.tags = this.after.tags
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean);
      } else if (!Array.isArray(this.after.tags)) {
        throw new Error('Asset tags phải là danh sách chuỗi.');
      }
    }
    if (this.after.footprintRadius !== undefined) {
      const r = Number(this.after.footprintRadius);
      if (!Number.isFinite(r) || r <= 0) {
        throw new Error('footprintRadius phải là số > 0.');
      }
      this.after.footprintRadius = round4(r);
    }
    if (this.after.defaultScale !== undefined) {
      const s = Number(this.after.defaultScale);
      if (!Number.isFinite(s) || s <= 0) {
        throw new Error('defaultScale phải là số > 0.');
      }
      this.after.defaultScale = round4(s);
    }
    if (this.after.placement !== undefined && !PLACEMENT_TYPES.includes(this.after.placement)) {
      throw new Error(`placement không hợp lệ: "${this.after.placement}".`);
    }
    if (this.after.size !== undefined) {
      if (
        !Array.isArray(this.after.size) ||
        this.after.size.length !== 3 ||
        this.after.size.some((v) => !Number.isFinite(v) || v <= 0)
      ) {
        throw new Error('Asset size phải gồm 3 số > 0.');
      }
    }

    if (this.after.role !== undefined) {
      this.after.role = String(this.after.role || 'prop').trim().toLowerCase();
    }
    if (this.after.style !== undefined) {
      this.after.style = String(this.after.style || 'standard').trim().toLowerCase();
    }
    if (this.after.module !== undefined && this.after.module && typeof this.after.module === 'object') {
      const w = Number(this.after.module.width);
      const h = Number(this.after.module.height);
      const d = Number(this.after.module.depth);
      if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0 || !Number.isFinite(d) || d <= 0) {
        throw new Error('Asset module {width, height, depth} phải > 0.');
      }
      this.after.module = { width: round4(w), height: round4(h), depth: round4(d) };
    }
    if (this.after.pivot !== undefined && !['bottom_center', 'center', 'corner'].includes(this.after.pivot)) {
      throw new Error(`pivot không hợp lệ: "${this.after.pivot}".`);
    }
    if (this.after.facing !== undefined && !['+Z', '-Z', '+X', '-X', 'none'].includes(this.after.facing)) {
      throw new Error(`facing không hợp lệ: "${this.after.facing}".`);
    }
    if (this.after.materials !== undefined && !Array.isArray(this.after.materials)) {
      throw new Error('Asset materials phải là danh sách object.');
    }
    if (this.after.confirmed !== undefined) {
      this.after.confirmed = Boolean(this.after.confirmed);
    }

    if (!this.before) {
      this.before = {
        tags: [...(cur.tags || [])],
        size: [...(cur.size || [2, 2, 2])],
        footprintRadius: cur.footprintRadius,
        defaultScale: cur.defaultScale,
        placement: cur.placement,
        role: cur.role,
        style: cur.style,
        module: cur.module ? deepClone(cur.module) : undefined,
        pivot: cur.pivot,
        facing: cur.facing,
        materials: Array.isArray(cur.materials) ? deepClone(cur.materials) : [],
        confirmed: Boolean(cur.confirmed),
        analysis: cur.analysis ? deepClone(cur.analysis) : null,
      };
    }

    worldState._patchAsset(this.assetId, this.after);
    worldState.emit('assets:changed', {
      reason: 'update-catalog',
      assetId: this.assetId,
    });
    return worldState.getAsset(this.assetId);
  }

  undo(worldState) {
    if (!this.before) return;
    worldState._patchAsset(this.assetId, this.before);
    worldState.emit('assets:changed', {
      reason: 'undo-update-catalog',
      assetId: this.assetId,
    });
  }
}

export class RemoveAssetCommand {
  constructor({ assetId, removeInstances = false }) {
    this.label = 'Remove Asset';
    this.assetId = assetId;
    this.removeInstances = removeInstances;
    this._assetSnapshot = null;
    this._removedObjects = null;
    this._reparentedChildren = null;
    this._prevSelection = null;
    this._removedAudioRefs = null;
    this._removedSky = null;
  }

  execute(worldState) {
    const asset = worldState.getAsset(this.assetId);
    if (!asset) {
      throw new Error(`Asset "${this.assetId}" không tồn tại.`);
    }

    const instances = worldState.getInstancesByAsset(this.assetId);
    const audioRefs = worldState.getObjects().filter((object) => object.audio?.assetId === this.assetId);
    const environment = worldState.getEnvironment();
    const usesSky = environment?.sky?.textureAssetId === this.assetId || environment?.sky?.hdriAssetId === this.assetId;
    const usesMoonTex = environment?.celestial?.moon?.textureAssetId === this.assetId;
    const usesMilkyTex = environment?.celestial?.stars?.milkyWayAssetId === this.assetId;
    const envRefCount = Number(usesSky) + Number(usesMoonTex) + Number(usesMilkyTex);
    if ((instances.length > 0 || audioRefs.length > 0 || envRefCount > 0) && !this.removeInstances) {
      throw new Error(
        `Asset "${asset.name}" đang được dùng bởi ${instances.length + audioRefs.length + envRefCount} tham chiếu.`
      );
    }

    if (!this._assetSnapshot) {
      this._assetSnapshot = asset;
      this._prevSelection = worldState.getSelection();

      const removeIdSet = new Set(instances.map((o) => o.objectId));
      const allObjects = worldState.getObjects();
      const orderedRemoved = [];
      const added = new Set();

      const addWithParentsFirst = (obj) => {
        if (added.has(obj.objectId)) return;
        if (obj.parentId && removeIdSet.has(obj.parentId)) {
          const parentObj = allObjects.find((x) => x.objectId === obj.parentId);
          if (parentObj) addWithParentsFirst(parentObj);
        }
        added.add(obj.objectId);
        orderedRemoved.push(obj);
      };
      for (const inst of instances) {
        addWithParentsFirst(inst);
      }
      this._removedObjects = orderedRemoved;
      this._removedAudioRefs = audioRefs.map((object) => ({ objectId: object.objectId, audio: deepClone(object.audio) }));
      this._removedSky = envRefCount > 0 ? deepClone(environment) : null;

      this._reparentedChildren = [];
      for (const obj of allObjects) {
        if (removeIdSet.has(obj.objectId)) continue;
        if (obj.parentId && removeIdSet.has(obj.parentId)) {
          let ancestorId = obj.parentId;
          while (ancestorId && removeIdSet.has(ancestorId)) {
            const anc = allObjects.find((x) => x.objectId === ancestorId);
            ancestorId = anc ? anc.parentId : null;
          }
          this._reparentedChildren.push({
            childId: obj.objectId,
            prevParentId: obj.parentId,
            nextParentId: ancestorId ?? null,
          });
        }
      }
    }

    return runWorldTransaction(worldState, () => {
      for (const rel of this._reparentedChildren) {
        worldState._patchObject(rel.childId, { parentId: rel.nextParentId });
      }

      const removeIds = new Set(this._removedObjects.map((o) => o.objectId));
      for (const ref of this._removedAudioRefs || []) {
        if (!removeIds.has(ref.objectId)) worldState._patchObject(ref.objectId, { audio: null });
      }
      if (envRefCount > 0 && environment) {
        const nextEnv = deepClone(environment);
        if (usesSky) {
          nextEnv.sky = { ...nextEnv.sky, mode: 'gradient', textureAssetId: null, textureHash: null, hdriAssetId: null };
        }
        if (usesMoonTex && nextEnv.celestial?.moon) {
          nextEnv.celestial.moon.textureAssetId = null;
        }
        if (usesMilkyTex && nextEnv.celestial?.stars) {
          nextEnv.celestial.stars.milkyWayAssetId = null;
        }
        worldState._setEnvironment(nextEnv);
      }
      if (removeIds.size > 0) {
        worldState._removeObjectsByIds(removeIds);
      }
      worldState._removeAssetById(this.assetId);

      worldState.emit('assets:changed', {
        reason: 'remove',
        assetId: this.assetId,
      });
      if (removeIds.size > 0 || this._reparentedChildren.length > 0) {
        worldState.emit('world:changed', {
          reason: 'remove-asset-instances',
          objectIds: [...removeIds],
        });
        worldState.emit('selection:changed', { selection: worldState.getSelection() });
      }
    });
  }

  undo(worldState) {
    if (!this._assetSnapshot) return;
    worldState._insertAsset(this._assetSnapshot);
    for (const snap of this._removedObjects) {
      worldState._insertObject(snap);
    }
    for (const rel of this._reparentedChildren) {
      worldState._patchObject(rel.childId, { parentId: rel.prevParentId });
    }
    for (const ref of this._removedAudioRefs || []) worldState._patchObject(ref.objectId, { audio: ref.audio });
    if (this._removedSky) worldState._setEnvironment(this._removedSky);

    worldState.emit('assets:changed', {
      reason: 'undo-remove',
      assetId: this.assetId,
    });
    if (this._removedObjects.length > 0 || this._reparentedChildren.length > 0) {
      worldState.emit('world:changed', {
        reason: 'undo-remove-asset-instances',
        objectIds: this._removedObjects.map((o) => o.objectId),
      });
      worldState.setSelection(this._prevSelection || []);
    }
  }
}

// =========================================================================
// PHASE 2 COMMANDS
// =========================================================================

export class UpdateLayerCommand {
  constructor({ layerId, patch }) {
    this.label = 'Update Layer';
    this.layerId = layerId;
    this.patch = deepClone(patch || {});
    this.before = null;
  }

  execute(worldState) {
    const layer = worldState.getLayer(this.layerId);
    if (!layer) throw new Error(`Layer "${this.layerId}" không tồn tại.`);
    if (!this.before) this.before = layer;
    worldState._patchLayer(this.layerId, this.patch);
    return worldState.getLayer(this.layerId);
  }

  undo(worldState) {
    if (this.before) worldState._patchLayer(this.layerId, this.before);
  }
}

export class CreateRegionCommand {
  constructor({ name = 'New Region', shape, priority = 0, biome = 'plains', blend = 0 }) {
    this.label = 'Create Region';
    this.name = String(name || '').trim();
    this.shape = deepClone(shape);
    this.priority = Number(priority);
    this.biome = String(biome || 'plains');
    this.blend = Number(blend) || 0;
    this.created = null;
  }

  execute(worldState) {
    if (!worldState.isOpenWorld) throw new Error('Regions are available after migrating this world to schema v2.');
    if (!this.name) throw new Error('Region name cannot be empty.');
    if (!this.created) {
      const ids = new Set(worldState.getRegions().map((region) => region.regionId));
      let index = 1;
      let regionId = `region_${String(index).padStart(4, '0')}`;
      while (ids.has(regionId)) {
        index += 1;
        regionId = `region_${String(index).padStart(4, '0')}`;
      }
      this.created = {
        regionId,
        name: this.name,
        shape: this.shape,
        priority: this.priority,
        biome: this.biome,
        blend: this.blend,
        overrides: {},
        gameplay: { tags: [] },
      };
    }
    const errors = validateRegion(this.created);
    if (errors.length) throw new Error(errors.join(' '));
    if (!worldState.getRegion(this.created.regionId)) worldState._insertRegion(this.created);
    return worldState.getRegion(this.created.regionId);
  }

  undo(worldState) {
    if (this.created) worldState._removeRegionById(this.created.regionId);
  }
}

export class DeleteRegionCommand {
  constructor({ regionId }) {
    this.label = 'Delete Region';
    this.regionId = regionId;
    this.region = null;
  }

  execute(worldState) {
    if (!this.region) this.region = worldState.getRegion(this.regionId);
    if (!this.region) throw new Error(`Region "${this.regionId}" does not exist.`);
    worldState._removeRegionById(this.regionId);
    return this.region;
  }

  undo(worldState) {
    if (this.region && !worldState.getRegion(this.regionId)) worldState._insertRegion(this.region);
  }
}

export class CreateLayerCommand {
  constructor({ name = 'New Layer' } = {}) {
    this.label = 'Create Layer';
    this.name = String(name || '').trim();
    this.created = null;
  }

  execute(worldState) {
    if (!this.name) throw new Error('Layer name cannot be empty.');
    if (!this.created) {
      const ids = new Set(worldState.getLayers().map((layer) => layer.layerId));
      let index = 1;
      let layerId = `layer_${String(index).padStart(3, '0')}`;
      while (ids.has(layerId)) {
        index += 1;
        layerId = `layer_${String(index).padStart(3, '0')}`;
      }
      this.created = { layerId, name: this.name, visible: true, locked: false };
    }
    if (!worldState.getLayer(this.created.layerId)) worldState._insertLayer(this.created);
    return worldState.getLayer(this.created.layerId);
  }

  undo(worldState) {
    if (this.created) worldState._removeLayerById(this.created.layerId);
  }
}

export class CreateZoneCommand {
  constructor({ name = null, bounds = null } = {}) {
    this.label = 'Create Zone';
    this.name = name;
    this.bounds = bounds
      ? deepClone(bounds)
      : { min: [-50, 0, -50], max: [50, 50, 50] };
    this._zoneSnapshot = null;
    this._prevActiveZoneId = null;
  }

  execute(worldState) {
    const err = validateZoneBounds(this.bounds, 'CreateZone');
    if (err.length > 0) throw new Error(err.join(' '));

    if (!this._zoneSnapshot) {
      const zoneId = worldState.generateZoneId();
      const name =
        typeof this.name === 'string' && this.name.trim() !== ''
          ? this.name.trim()
          : worldState.generateZoneName();
      this._zoneSnapshot = {
        zoneId,
        name,
        bounds: deepClone(this.bounds),
        metadata: {},
      };
    }

    this._prevActiveZoneId = worldState.getActiveZoneId();
    worldState._insertZone(this._zoneSnapshot);
    worldState.setActiveZoneId(this._zoneSnapshot.zoneId);
    worldState.emit('world:changed', {
      reason: 'create-zone',
      zoneId: this._zoneSnapshot.zoneId,
    });
    return deepClone(this._zoneSnapshot);
  }

  undo(worldState) {
    if (!this._zoneSnapshot) return;
    worldState._removeZoneById(this._zoneSnapshot.zoneId);
    if (this._prevActiveZoneId && worldState.hasZone(this._prevActiveZoneId)) {
      worldState.setActiveZoneId(this._prevActiveZoneId);
    }
    worldState.emit('world:changed', {
      reason: 'undo-create-zone',
      zoneId: this._zoneSnapshot.zoneId,
    });
  }
}

export class UpdateZoneCommand {
  constructor({ zoneId, patch }) {
    this.label = 'Update Zone';
    this.zoneId = zoneId;
    this.after = deepClone(patch);
    this.before = null;
  }

  execute(worldState) {
    const cur = worldState.getZone(this.zoneId);
    if (!cur) throw new Error(`Zone "${this.zoneId}" không tồn tại.`);

    if (this.after.name !== undefined) {
      if (typeof this.after.name !== 'string' || this.after.name.trim() === '') {
        throw new Error('Tên Zone không được để trống.');
      }
      this.after.name = this.after.name.trim();
    }
    if (this.after.bounds !== undefined) {
      const errs = validateZoneBounds(this.after.bounds, `Zone "${this.zoneId}"`);
      if (errs.length > 0) throw new Error(errs.join(' '));
    }

    if (!this.before) {
      this.before = {};
      if (this.after.name !== undefined) this.before.name = cur.name;
      if (this.after.bounds !== undefined) this.before.bounds = deepClone(cur.bounds);
    }

    worldState._patchZone(this.zoneId, this.after);
    worldState.emit('world:changed', { reason: 'update-zone', zoneId: this.zoneId });
    return worldState.getZone(this.zoneId);
  }

  undo(worldState) {
    if (!this.before) return;
    worldState._patchZone(this.zoneId, this.before);
    worldState.emit('world:changed', { reason: 'undo-update-zone', zoneId: this.zoneId });
  }
}

export class ChangeObjectZoneCommand {
  constructor({ objectId, targetZoneId }) {
    this.label = 'Change Object Zone';
    this.objectId = objectId;
    this.targetZoneId = targetZoneId;
    this._affected = null;
    this._rootPrevParentId = undefined;
  }

  execute(worldState) {
    const root = worldState.getObject(this.objectId);
    if (!root) throw new Error(`Object "${this.objectId}" không tồn tại.`);
    if (!worldState.hasZone(this.targetZoneId)) {
      throw new Error(`Zone "${this.targetZoneId}" không tồn tại.`);
    }
    if (root.zoneId === this.targetZoneId) return;

    if (!this._affected) {
      const subtree = [root, ...worldState.getDescendants(this.objectId)];
      this._affected = subtree.map((o) => ({
        objectId: o.objectId,
        prevZoneId: o.zoneId,
        prevMetadata: isAiObject(o) ? deepClone(o.metadata || {}) : undefined,
        nextMetadata:
          isAiObject(o) && !o.metadata.generatedBy.edited
            ? markMetadataEdited(o.metadata)
            : undefined,
      }));
      this._rootPrevParentId = root.parentId ?? null;
    }

    if (this._rootPrevParentId !== null) {
      worldState._patchObject(this.objectId, { parentId: null });
    }
    for (const item of this._affected) {
      const patch = { zoneId: this.targetZoneId };
      if (item.nextMetadata) patch.metadata = item.nextMetadata;
      worldState._patchObject(item.objectId, patch);
    }

    worldState.emit('world:changed', {
      reason: 'change-zone',
      objectIds: this._affected.map((a) => a.objectId),
    });
  }

  undo(worldState) {
    if (!this._affected) return;
    for (const item of this._affected) {
      const patch = { zoneId: item.prevZoneId };
      if (item.prevMetadata !== undefined) patch.metadata = item.prevMetadata;
      worldState._patchObject(item.objectId, patch);
    }
    if (this._rootPrevParentId !== null) {
      worldState._patchObject(this.objectId, { parentId: this._rootPrevParentId });
    }
    worldState.emit('world:changed', {
      reason: 'undo-change-zone',
      objectIds: this._affected.map((a) => a.objectId),
    });
  }
}

export class ChangeObjectsZoneBatchCommand {
  constructor({ objectIds, targetZoneId }) {
    this.label = 'Move Objects to Zone';
    this.objectIds = Array.isArray(objectIds) ? [...new Set(objectIds)] : [];
    this.targetZoneId = targetZoneId;
    this._affected = null;
    this._detachedRoots = null;
  }

  execute(worldState) {
    if (!worldState.hasZone(this.targetZoneId)) {
      throw new Error(`Zone "${this.targetZoneId}" không tồn tại.`);
    }
    if (!this._affected) {
      const topIds = filterTopSelectedIds(worldState, this.objectIds);
      const movableRoots = topIds.filter((id) => {
        const obj = worldState.getObject(id);
        return obj && obj.zoneId !== this.targetZoneId;
      });
      if (movableRoots.length === 0) {
        this._affected = [];
        this._detachedRoots = [];
        return;
      }

      const affected = [];
      const seen = new Set();
      const detachedRoots = [];
      for (const rootId of movableRoots) {
        const root = worldState.getObject(rootId);
        if (!root) continue;
        if (root.parentId) {
          const wm = getWorldMatrixForObject(worldState, rootId);
          detachedRoots.push({
            objectId: rootId,
            prevParentId: root.parentId,
            prevTransform: deepClone(root.transform),
            nextTransform: decomposeTRS(wm),
          });
        }
        for (const node of [root, ...worldState.getDescendants(rootId)]) {
          if (seen.has(node.objectId)) continue;
          seen.add(node.objectId);
          if (node.locked === true) {
            throw new Error(`Object "${node.name}" đang bị khóa.`);
          }
          affected.push({
            objectId: node.objectId,
            prevZoneId: node.zoneId,
            prevMetadata: isAiObject(node) && !node.metadata.generatedBy.edited ? deepClone(node.metadata || {}) : undefined,
            nextMetadata: isAiObject(node) && !node.metadata.generatedBy.edited ? markMetadataEdited(node.metadata) : undefined,
          });
        }
      }
      this._affected = affected;
      this._detachedRoots = detachedRoots;
    }

    if (this._affected.length === 0) return;
    return runWorldTransaction(worldState, () => {
      for (const det of this._detachedRoots) {
        worldState._patchObject(det.objectId, {
          parentId: null,
          transform: det.nextTransform,
        });
      }
      for (const item of this._affected) {
        const patch = { zoneId: this.targetZoneId };
        if (item.nextMetadata) patch.metadata = item.nextMetadata;
        worldState._patchObject(item.objectId, patch);
      }
      worldState.emit('world:changed', {
        reason: 'change-zone-batch',
        objectIds: this._affected.map((a) => a.objectId),
      });
    });
  }

  undo(worldState) {
    if (!this._affected || this._affected.length === 0) return;
    runWorldTransaction(worldState, () => {
      for (const item of this._affected) {
        const patch = { zoneId: item.prevZoneId };
        if (item.prevMetadata !== undefined) patch.metadata = item.prevMetadata;
        worldState._patchObject(item.objectId, patch);
      }
      for (const det of this._detachedRoots || []) {
        worldState._patchObject(det.objectId, {
          parentId: det.prevParentId,
          transform: det.prevTransform,
        });
      }
      worldState.emit('world:changed', {
        reason: 'undo-change-zone-batch',
        objectIds: this._affected.map((a) => a.objectId),
      });
    });
  }
}

export class DeleteZoneCommand {
  constructor({
    zoneId,
    mode = 'delete-objects',
    targetZoneId = null,
    simulateMidError = false,
  }) {
    this.label = 'Delete Zone';
    this.zoneId = zoneId;
    this.mode = mode;
    this.targetZoneId = targetZoneId;
    this.simulateMidError = simulateMidError;
    this._zoneSnapshot = null;
    this._affectedObjects = null;
    this._prevSelection = null;
    this._prevActiveZoneId = null;
  }

  execute(worldState) {
    const zones = worldState.getZones();
    if (zones.length <= 1) {
      throw new Error('Không thể xóa Zone cuối cùng của World.');
    }
    const zone = worldState.getZone(this.zoneId);
    if (!zone) throw new Error(`Zone "${this.zoneId}" không tồn tại.`);

    if (this.mode === 'move-objects') {
      if (!this.targetZoneId || this.targetZoneId === this.zoneId) {
        throw new Error('Phải chọn một Zone đích khác để chuyển Object.');
      }
      if (!worldState.hasZone(this.targetZoneId)) {
        throw new Error(`Zone đích "${this.targetZoneId}" không tồn tại.`);
      }
    }

    if (!this._zoneSnapshot) {
      this._zoneSnapshot = zone;
      this._prevSelection = worldState.getSelection();
      this._prevActiveZoneId = worldState.getActiveZoneId();

      const rawObjects = worldState.getObjectsInZone(this.zoneId);
      const ordered = [];
      const added = new Set();
      const byId = new Map(rawObjects.map((o) => [o.objectId, o]));
      const visit = (o) => {
        if (added.has(o.objectId)) return;
        if (o.parentId && byId.has(o.parentId)) visit(byId.get(o.parentId));
        added.add(o.objectId);
        ordered.push(o);
      };
      for (const o of rawObjects) visit(o);
      this._affectedObjects = ordered;
      this._affectedLights = worldState.getLightsInZone(this.zoneId);
      this._affectedSpawns = worldState.getSpawnPointsInZone(this.zoneId);
      this._affectedTriggers = worldState.getTriggersInZone(this.zoneId);
      this._affectedTerrains = worldState.getTerrainsInZone(this.zoneId);
    }

    return runWorldTransaction(worldState, () => {
      if (this.mode === 'move-objects') {
        for (const o of this._affectedObjects) {
          worldState._patchObject(o.objectId, { zoneId: this.targetZoneId });
        }
        for (const l of this._affectedLights) {
          worldState._patchLight(l.lightId, { zoneId: this.targetZoneId });
        }
        for (const sp of this._affectedSpawns) {
          worldState._patchSpawnPoint(sp.spawnId, { zoneId: this.targetZoneId });
        }
        for (const tr of this._affectedTriggers) {
          worldState._patchTrigger(tr.triggerId, { zoneId: this.targetZoneId });
        }
        for (const ter of this._affectedTerrains) {
          worldState._patchTerrain(ter.terrainId, { zoneId: this.targetZoneId });
        }
      } else {
        const ids = new Set(this._affectedObjects.map((o) => o.objectId));
        if (ids.size > 0) worldState._removeObjectsByIds(ids);
        for (const l of this._affectedLights) worldState._removeLightById(l.lightId);
        for (const sp of this._affectedSpawns) worldState._removeSpawnPointById(sp.spawnId);
        for (const tr of this._affectedTriggers) worldState._removeTriggerById(tr.triggerId);
        for (const ter of this._affectedTerrains) worldState._removeTerrainById(ter.terrainId);
      }

      if (this.simulateMidError) {
        throw new Error('Simulated mid-transaction failure during DeleteZone');
      }

      worldState._removeZoneById(this.zoneId);
      worldState.emit('world:changed', { reason: 'delete-zone', zoneId: this.zoneId });
      worldState.emit('zone:active-changed', { zoneId: worldState.getActiveZoneId() });
      worldState.emit('selection:changed', { selection: worldState.getSelection() });
    });
  }

  undo(worldState) {
    if (!this._zoneSnapshot) return;
    worldState._insertZone(this._zoneSnapshot);

    if (this.mode === 'move-objects') {
      for (const o of this._affectedObjects) {
        worldState._patchObject(o.objectId, { zoneId: this.zoneId });
      }
      for (const l of this._affectedLights || []) {
        worldState._patchLight(l.lightId, { zoneId: this.zoneId });
      }
      for (const sp of this._affectedSpawns || []) {
        worldState._patchSpawnPoint(sp.spawnId, { zoneId: this.zoneId });
      }
      for (const tr of this._affectedTriggers || []) {
        worldState._patchTrigger(tr.triggerId, { zoneId: this.zoneId });
      }
      for (const ter of this._affectedTerrains || []) {
        worldState._patchTerrain(ter.terrainId, { zoneId: this.zoneId });
      }
    } else {
      for (const o of this._affectedObjects) {
        worldState._insertObject(o);
      }
      for (const l of this._affectedLights || []) worldState._insertLight(l);
      for (const sp of this._affectedSpawns || []) worldState._insertSpawnPoint(sp);
      for (const tr of this._affectedTriggers || []) worldState._insertTrigger(tr);
      for (const ter of this._affectedTerrains || []) worldState._insertTerrain(ter);
    }

    if (this._prevActiveZoneId && worldState.hasZone(this._prevActiveZoneId)) {
      worldState.setActiveZoneId(this._prevActiveZoneId);
    }
    worldState.emit('world:changed', { reason: 'undo-delete-zone', zoneId: this.zoneId });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class DuplicateZoneCommand {
  constructor({ zoneId }) {
    this.label = 'Duplicate Zone';
    this.sourceZoneId = zoneId;
    this._newZoneSnapshot = null;
    this._newObjects = null;
    this._prevActiveZoneId = null;
  }

  execute(worldState) {
    const srcZone = worldState.getZone(this.sourceZoneId);
    if (!srcZone) throw new Error(`Zone "${this.sourceZoneId}" không tồn tại.`);

    if (!this._newZoneSnapshot) {
      this._prevActiveZoneId = worldState.getActiveZoneId();
      const newZoneId = worldState.generateZoneId();
      const newZoneName = worldState.generateZoneName();
      this._newZoneSnapshot = {
        zoneId: newZoneId,
        name: newZoneName,
        bounds: deepClone(srcZone.bounds),
        metadata: deepClone(srcZone.metadata || {}),
      };
      worldState._insertZone(this._newZoneSnapshot);

      const srcObjects = worldState.getObjectsInZone(this.sourceZoneId);
      const ordered = [];
      const added = new Set();
      const byId = new Map(srcObjects.map((o) => [o.objectId, o]));
      const visit = (o) => {
        if (added.has(o.objectId)) return;
        if (o.parentId && byId.has(o.parentId)) visit(byId.get(o.parentId));
        added.add(o.objectId);
        ordered.push(o);
      };
      for (const o of srcObjects) visit(o);

      const idMap = new Map();
      for (const o of ordered) {
        idMap.set(o.objectId, worldState.generateObjectId());
      }

      this._newObjects = [];
      for (const o of ordered) {
        const cloned = {
          objectId: idMap.get(o.objectId),
          type: isContainerType(o.type) ? o.type : 'object',
          name:
            o.type === 'building'
              ? worldState.generateBuildingName()
              : o.type === 'group'
              ? worldState.generateGroupName()
              : worldState.generateObjectName(),
          assetId: isContainerType(o.type) ? null : o.assetId,
          zoneId: newZoneId,
          parentId: o.parentId ? idMap.get(o.parentId) ?? null : null,
          materialRef: o.materialRef ?? null,
          prefabRef: null,
          collision: o.collision ? deepClone(o.collision) : null,
          transform: deepClone(o.transform),
          visible: o.visible,
          metadata: deepClone(o.metadata || {}),
        };
        this._newObjects.push(cloned);
        worldState._insertObject(cloned);
      }

      worldState.setActiveZoneId(newZoneId);
      worldState.emit('world:changed', {
        reason: 'duplicate-zone',
        zoneId: newZoneId,
      });
      return deepClone(this._newZoneSnapshot);
    }

    this._prevActiveZoneId = worldState.getActiveZoneId();
    worldState._insertZone(this._newZoneSnapshot);
    for (const o of this._newObjects) {
      worldState._insertObject(o);
    }
    worldState.setActiveZoneId(this._newZoneSnapshot.zoneId);
    worldState.emit('world:changed', {
      reason: 'duplicate-zone',
      zoneId: this._newZoneSnapshot.zoneId,
    });
    return deepClone(this._newZoneSnapshot);
  }

  undo(worldState) {
    if (!this._newZoneSnapshot) return;
    const ids = new Set(this._newObjects.map((o) => o.objectId));
    if (ids.size > 0) worldState._removeObjectsByIds(ids);
    worldState._removeZoneById(this._newZoneSnapshot.zoneId);
    if (this._prevActiveZoneId && worldState.hasZone(this._prevActiveZoneId)) {
      worldState.setActiveZoneId(this._prevActiveZoneId);
    }
    worldState.emit('world:changed', {
      reason: 'undo-duplicate-zone',
      zoneId: this._newZoneSnapshot.zoneId,
    });
  }
}

export class GroupObjectsCommand {
  constructor({ objectIds }) {
    this.label = 'Group Objects';
    this.objectIds = [...new Set(objectIds || [])];
    this._groupSnapshot = null;
    this._childChanges = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    if (this.objectIds.length === 0) {
      throw new Error('Chọn ít nhất 1 Object để Group.');
    }

    if (!this._groupSnapshot) {
      this._prevSelection = worldState.getSelection();
      const selectedSet = new Set(this.objectIds);
      const objects = this.objectIds.map((id) => {
        const o = worldState.getObject(id);
        if (!o) throw new Error(`Object "${id}" không tồn tại.`);
        return o;
      });

      const targetZoneId = objects[0].zoneId;
      if (!worldState.isOpenWorld && objects.some((o) => o.zoneId !== targetZoneId)) {
        throw new Error('Chỉ có thể Group các Object trong cùng một Zone.');
      }

      const topItems = [];
      for (const obj of objects) {
        let hasSelectedAnc = false;
        let cur = obj;
        const seen = new Set();
        while (cur && cur.parentId && !seen.has(cur.objectId)) {
          seen.add(cur.objectId);
          if (selectedSet.has(cur.parentId)) {
            hasSelectedAnc = true;
            break;
          }
          cur = worldState.getObject(cur.parentId);
        }
        if (!hasSelectedAnc) topItems.push(obj);
      }

      const firstParent = topItems[0].parentId ?? null;
      const commonParentId = topItems.every((o) => (o.parentId ?? null) === firstParent)
        ? firstParent
        : null;

      const worldMatrices = new Map();
      let sumX = 0, sumY = 0, sumZ = 0;
      for (const item of topItems) {
        const wm = getWorldMatrixForObject(worldState, item.objectId);
        worldMatrices.set(item.objectId, wm);
        sumX += wm[12];
        sumY += wm[13];
        sumZ += wm[14];
      }
      const centroidWorld = [
        round4(sumX / topItems.length),
        round4(sumY / topItems.length),
        round4(sumZ / topItems.length),
      ];

      const groupWorldMatrix = composeTRS({
        position: centroidWorld,
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      });
      const commonParentWorldInv = commonParentId
        ? invMat4(getWorldMatrixForObject(worldState, commonParentId))
        : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      const groupLocalTransform = decomposeTRS(
        mulMat4(commonParentWorldInv, groupWorldMatrix)
      );

      const groupId = worldState.generateObjectId();
      const groupName = worldState.generateGroupName();
      this._groupSnapshot = {
        objectId: groupId,
        type: 'group',
        name: groupName,
        assetId: null,
        zoneId: targetZoneId,
        parentId: commonParentId,
        transform: groupLocalTransform,
        visible: true,
        metadata: {},
      };

      const groupWorldInv = invMat4(groupWorldMatrix);
      this._childChanges = topItems.map((item) => {
        const wm = worldMatrices.get(item.objectId);
        const newLocalTf = decomposeTRS(mulMat4(groupWorldInv, wm));
        return {
          objectId: item.objectId,
          prevParentId: item.parentId ?? null,
          prevTransform: deepClone(item.transform),
          nextTransform: newLocalTf,
        };
      });
    }

    worldState._insertObject(this._groupSnapshot);
    for (const rel of this._childChanges) {
      worldState._patchObject(rel.objectId, {
        parentId: this._groupSnapshot.objectId,
        transform: rel.nextTransform,
      });
    }

    worldState.emit('world:changed', {
      reason: 'group',
      objectIds: [this._groupSnapshot.objectId],
    });
    worldState.setSelection([this._groupSnapshot.objectId]);
    return deepClone(this._groupSnapshot);
  }

  undo(worldState) {
    if (!this._groupSnapshot) return;
    for (const rel of this._childChanges) {
      worldState._patchObject(rel.objectId, {
        parentId: rel.prevParentId,
        transform: rel.prevTransform,
      });
    }
    worldState._removeObjectsByIds(new Set([this._groupSnapshot.objectId]));
    worldState.emit('world:changed', {
      reason: 'undo-group',
      objectIds: [this._groupSnapshot.objectId],
    });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class UngroupObjectCommand {
  constructor({ groupId }) {
    this.label = 'Ungroup';
    this.groupId = groupId;
    this._groupSnapshot = null;
    this._childChanges = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    const group = worldState.getObject(this.groupId);
    if (!group || group.type !== 'group') {
      throw new Error('Object được chọn không phải là Group.');
    }

    if (!this._groupSnapshot) {
      this._groupSnapshot = group;
      this._prevSelection = worldState.getSelection();
      const children = worldState.getChildren(this.groupId);
      const targetParentId = group.parentId ?? null;
      const targetParentInv = targetParentId
        ? invMat4(getWorldMatrixForObject(worldState, targetParentId))
        : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

      this._childChanges = children.map((child) => {
        const childWorld = getWorldMatrixForObject(worldState, child.objectId);
        const nextLocalTf = decomposeTRS(mulMat4(targetParentInv, childWorld));
        return {
          objectId: child.objectId,
          prevParentId: child.parentId ?? null,
          prevTransform: deepClone(child.transform),
          nextParentId: targetParentId,
          nextTransform: nextLocalTf,
        };
      });
    }

    for (const rel of this._childChanges) {
      worldState._patchObject(rel.objectId, {
        parentId: rel.nextParentId,
        transform: rel.nextTransform,
      });
    }
    worldState._removeObjectsByIds(new Set([this.groupId]));

    worldState.emit('world:changed', {
      reason: 'ungroup',
      objectIds: this._childChanges.map((c) => c.objectId),
    });
    worldState.setSelection(this._childChanges.map((c) => c.objectId));
  }

  undo(worldState) {
    if (!this._groupSnapshot) return;
    worldState._insertObject(this._groupSnapshot);
    for (const rel of this._childChanges) {
      worldState._patchObject(rel.objectId, {
        parentId: rel.prevParentId,
        transform: rel.prevTransform,
      });
    }
    worldState.emit('world:changed', {
      reason: 'undo-ungroup',
      objectIds: [this._groupSnapshot.objectId],
    });
    worldState.setSelection(this._prevSelection || [this._groupSnapshot.objectId]);
  }
}

export class PasteObjectsCommand {
  constructor({ snapshots, targetZoneId = null, offset = [1, 0, 1] }) {
    this.label = 'Paste Objects';
    this.sourceSnapshots = deepClone(snapshots || []);
    this.targetZoneId = targetZoneId;
    this.offset = [...offset];
    this._createdSnapshots = null;
    this._rootNewIds = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    if (this.sourceSnapshots.length === 0) {
      throw new Error('Clipboard trống.');
    }
    const zoneId = this.targetZoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(zoneId)) {
      throw new Error(`Zone "${zoneId}" không tồn tại.`);
    }

    if (!this._createdSnapshots) {
      this._prevSelection = worldState.getSelection();
      const srcIdSet = new Set(this.sourceSnapshots.map((s) => s.objectId));
      const idMap = new Map();
      for (const s of this.sourceSnapshots) {
        idMap.set(s.objectId, worldState.generateObjectId());
      }

      this._createdSnapshots = [];
      this._rootNewIds = [];

      for (const src of this.sourceSnapshots) {
        const isRootInClipboard = !src.parentId || !srcIdSet.has(src.parentId);
        const newId = idMap.get(src.objectId);
        const tf = deepClone(src.transform);
        if (isRootInClipboard) {
          tf.position[0] = round4(tf.position[0] + this.offset[0]);
          tf.position[1] = round4(tf.position[1] + this.offset[1]);
          tf.position[2] = round4(tf.position[2] + this.offset[2]);
          this._rootNewIds.push(newId);
        }

        const isCont = isContainerType(src.type);
        const isProc = isProceduralObjType(src.type) || Boolean(src.generator);
        const cloned = {
          objectId: newId,
          type: isCont ? src.type : isProc ? src.type : 'object',
          name:
            src.type === 'building'
              ? worldState.generateBuildingName()
              : src.type === 'group'
              ? worldState.generateGroupName()
              : worldState.generateObjectName(),
          assetId: isCont || isProc ? null : src.assetId,
          zoneId,
          parentId: isRootInClipboard ? null : idMap.get(src.parentId) ?? null,
          materialRef: src.materialRef ?? null,
          prefabRef: null,
          collision: src.collision ? deepClone(src.collision) : null,
          transform: tf,
          visible: Boolean(src.visible),
          ...(src.audio ? { audio: deepClone(src.audio) } : {}),
          ...(src.generator ? { generator: deepClone(src.generator) } : {}),
          ...(Array.isArray(src.edits) && src.edits.length > 0 ? { edits: deepClone(src.edits) } : {}),
          metadata: deepClone(src.metadata || {}),
        };
        this._createdSnapshots.push(cloned);
        worldState._insertObject(cloned);
      }
    } else {
      this._prevSelection = worldState.getSelection();
      for (const snap of this._createdSnapshots) {
        worldState._insertObject(snap);
      }
    }

    worldState.emit('world:changed', {
      reason: 'paste',
      objectIds: this._createdSnapshots.map((o) => o.objectId),
    });
    worldState.setSelection(this._rootNewIds);
    return deepClone(this._createdSnapshots);
  }

  undo(worldState) {
    if (!this._createdSnapshots) return;
    const ids = new Set(this._createdSnapshots.map((o) => o.objectId));
    worldState._removeObjectsByIds(ids);
    worldState.emit('world:changed', { reason: 'undo-paste', objectIds: [...ids] });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class ArrayPlacementCommand {
  constructor({
    assetId,
    zoneId = null,
    count = 5,
    spacingX = 2,
    spacingZ = 0,
    basePosition = [0, 0, 0],
  }) {
    this.label = `Array Placement (${count})`;
    this.assetId = assetId;
    this.zoneId = zoneId;
    this.count = Number(count);
    this.spacingX = Number(spacingX);
    this.spacingZ = Number(spacingZ);
    this.basePosition = [...basePosition];
    this._createdSnapshots = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    if (!worldState.hasAsset(this.assetId)) {
      throw new Error(`Asset "${this.assetId}" không tồn tại.`);
    }
    const targetZoneId = this.zoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(targetZoneId)) {
      throw new Error(`Zone "${targetZoneId}" không tồn tại.`);
    }
    if (!Number.isInteger(this.count) || this.count < 1 || this.count > 1000) {
      throw new Error('Số lượng Array Placement phải là số nguyên từ 1 đến 1000.');
    }
    if (
      !Number.isFinite(this.spacingX) ||
      !Number.isFinite(this.spacingZ) ||
      !Number.isFinite(this.basePosition[0]) ||
      !Number.isFinite(this.basePosition[1]) ||
      !Number.isFinite(this.basePosition[2])
    ) {
      throw new Error('Khoảng cách và vị trí gốc phải là số hữu hạn.');
    }

    return runWorldTransaction(worldState, () => {
      if (!this._createdSnapshots) {
        this._createdSnapshots = [];
        this._prevSelection = worldState.getSelection();
        for (let i = 0; i < this.count; i += 1) {
          const snap = {
            objectId: worldState.generateObjectId(),
            type: 'object',
            name: worldState.generateObjectName(),
            assetId: this.assetId,
            zoneId: targetZoneId,
            parentId: null,
            materialRef: null,
            prefabRef: null,
            collision: createDefaultCollision([1, 1, 1]),
            transform: {
              position: [
                round4(this.basePosition[0] + i * this.spacingX),
                round4(this.basePosition[1]),
                round4(this.basePosition[2] + i * this.spacingZ),
              ],
              rotation: [0, 0, 0],
              scale: [1, 1, 1],
            },
            visible: true,
            metadata: {},
          };
          this._createdSnapshots.push(snap);
          worldState._insertObject(snap);
        }
      } else {
        this._prevSelection = worldState.getSelection();
        for (const snap of this._createdSnapshots) {
          worldState._insertObject(snap);
        }
      }

      const createdIds = this._createdSnapshots.map((s) => s.objectId);
      worldState.emit('world:changed', {
        reason: 'array-placement',
        objectIds: createdIds,
      });
      worldState.setSelection(createdIds);
      return deepClone(this._createdSnapshots);
    });
  }

  undo(worldState) {
    if (!this._createdSnapshots) return;
    const ids = new Set(this._createdSnapshots.map((o) => o.objectId));
    worldState._removeObjectsByIds(ids);
    worldState.emit('world:changed', {
      reason: 'undo-array-placement',
      objectIds: [...ids],
    });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class RemoveAssetInstancesCommand {
  constructor({ assetId }) {
    this.label = 'Remove Asset Instances from World';
    this.assetId = assetId;
    this._removedObjects = null;
    this._reparentedChildren = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    const asset = worldState.getAsset(this.assetId);
    if (!asset) throw new Error(`Asset "${this.assetId}" không tồn tại.`);

    if (!this._removedObjects) {
      this._prevSelection = worldState.getSelection();
      const instances = worldState.getInstancesByAsset(this.assetId);
      const removeIdSet = new Set(instances.map((o) => o.objectId));
      const allObjects = worldState.getObjects();
      const orderedRemoved = [];
      const added = new Set();

      const addParentsFirst = (obj) => {
        if (added.has(obj.objectId)) return;
        if (obj.parentId && removeIdSet.has(obj.parentId)) {
          const p = allObjects.find((x) => x.objectId === obj.parentId);
          if (p) addParentsFirst(p);
        }
        added.add(obj.objectId);
        orderedRemoved.push(obj);
      };
      for (const inst of instances) addParentsFirst(inst);
      this._removedObjects = orderedRemoved;

      this._reparentedChildren = [];
      for (const obj of allObjects) {
        if (removeIdSet.has(obj.objectId)) continue;
        if (obj.parentId && removeIdSet.has(obj.parentId)) {
          let ancId = obj.parentId;
          while (ancId && removeIdSet.has(ancId)) {
            const anc = allObjects.find((x) => x.objectId === ancId);
            ancId = anc ? anc.parentId : null;
          }
          this._reparentedChildren.push({
            childId: obj.objectId,
            prevParentId: obj.parentId,
            nextParentId: ancId ?? null,
          });
        }
      }
    }

    return runWorldTransaction(worldState, () => {
      for (const rel of this._reparentedChildren) {
        worldState._patchObject(rel.childId, { parentId: rel.nextParentId });
      }
      const removeIds = new Set(this._removedObjects.map((o) => o.objectId));
      if (removeIds.size > 0) {
        worldState._removeObjectsByIds(removeIds);
      }
      worldState.emit('world:changed', {
        reason: 'remove-from-world',
        objectIds: [...removeIds],
      });
      worldState.emit('selection:changed', { selection: worldState.getSelection() });
      return removeIds.size;
    });
  }

  undo(worldState) {
    if (!this._removedObjects) return;
    for (const snap of this._removedObjects) {
      worldState._insertObject(snap);
    }
    for (const rel of this._reparentedChildren) {
      worldState._patchObject(rel.childId, { parentId: rel.prevParentId });
    }
    worldState.emit('world:changed', {
      reason: 'undo-remove-from-world',
      objectIds: this._removedObjects.map((o) => o.objectId),
    });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class RestoreCheckpointCommand {
  constructor({ checkpointData, checkpointName = 'Checkpoint' }) {
    this.label = `Restore "${checkpointName}"`;
    this.checkpointData = deepClone(checkpointData);
    this._prevWorld = null;
    this._prevActiveZoneId = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    if (!this._prevWorld) {
      this._prevWorld = worldState.serializeWorld();
      this._prevActiveZoneId = worldState.getActiveZoneId();
      this._prevSelection = worldState.getSelection();
    }

    return runWorldTransaction(worldState, () => {
      worldState.replaceWorldData(this.checkpointData, {
        reason: 'restore-checkpoint',
      });
    });
  }

  undo(worldState) {
    if (!this._prevWorld) return;
    worldState.replaceWorldData(this._prevWorld, {
      activeZoneId: this._prevActiveZoneId,
      selection: this._prevSelection || [],
      reason: 'undo-restore-checkpoint',
    });
  }
}

// ============================================================================
// PHASE 4 COMMANDS
// ============================================================================

export class CreateMaterialCommand {
  constructor({
    name = null,
    color = '#ffffff',
    roughness = 0.6,
    metalness = 0.1,
    opacity = 1.0,
    alphaMode = 'OPAQUE',
    alphaCutoff = 0.5,
    doubleSided = false,
    emissiveColor = '#000000',
    emissiveIntensity = 0.0,
    normalScale = 1.0,
    aoIntensity = 1.0,
    uvTile = [1, 1],
    uvOffset = [0, 0],
    uvRotation = 0,
    maps = null,
  } = {}) {
    this.label = 'Create Material';
    this.name = name;
    this.color = color;
    this.roughness = Number(roughness);
    this.metalness = Number(metalness);
    this.pbrExtras = {
      opacity: opacity !== undefined ? Number(opacity) : 1.0,
      alphaMode: ['OPAQUE', 'MASK', 'BLEND'].includes(alphaMode) ? alphaMode : 'OPAQUE',
      alphaCutoff: alphaCutoff !== undefined ? Number(alphaCutoff) : 0.5,
      doubleSided: Boolean(doubleSided),
      emissiveColor: emissiveColor || '#000000',
      emissiveIntensity: emissiveIntensity !== undefined ? Number(emissiveIntensity) : 0,
      normalScale: normalScale !== undefined ? Number(normalScale) : 1,
      aoIntensity: aoIntensity !== undefined ? Number(aoIntensity) : 1,
      uvTile: Array.isArray(uvTile) && uvTile.length >= 2 ? [Number(uvTile[0]) || 1, Number(uvTile[1]) || 1] : [1, 1],
      uvOffset: Array.isArray(uvOffset) && uvOffset.length >= 2 ? [Number(uvOffset[0]) || 0, Number(uvOffset[1]) || 0] : [0, 0],
      uvRotation: Number(uvRotation) || 0,
      maps: maps && typeof maps === 'object' ? deepClone(maps) : {},
    };
    this._snapshot = null;
    this._assetSnapshot = null;
  }

  execute(worldState) {
    if (!Number.isFinite(this.roughness) || this.roughness < 0 || this.roughness > 1) {
      throw new Error('Roughness phải nằm trong [0, 1].');
    }
    if (!Number.isFinite(this.metalness) || this.metalness < 0 || this.metalness > 1) {
      throw new Error('Metalness phải nằm trong [0, 1].');
    }
    for (const [slot, ref] of Object.entries(this.pbrExtras.maps || {})) {
      if (ref?.textureAssetId) {
        const tex = worldState.getAsset(ref.textureAssetId);
        if (!tex || tex.type !== 'texture') {
          throw new Error(`Channel "${slot}" tham chiếu Texture không tồn tại: "${ref.textureAssetId}".`);
        }
      }
    }
    if (!this._snapshot) {
      const materialId = worldState.generateMaterialId();
      const assetId = worldState.generateAssetId();
      const matName =
        typeof this.name === 'string' && this.name.trim()
          ? this.name.trim()
          : worldState.generateMaterialName();
      const basePbr = {
        materialId,
        assetId,
        name: matName,
        color: this.color || '#ffffff',
        roughness: round4(this.roughness),
        metalness: round4(this.metalness),
        ...deepClone(this.pbrExtras),
      };
      this._snapshot = basePbr;
      this._assetSnapshot = {
        assetId,
        materialId,
        name: matName,
        path: `asset://material/${assetId}`,
        type: 'material',
        tags: ['material', 'pbr'],
        size: [1, 1, 1],
        materialParams: deepClone(basePbr),
      };
    }
    runWorldTransaction(worldState, () => {
      worldState._insertMaterial(this._snapshot);
      if (this._assetSnapshot && !worldState.hasAsset(this._assetSnapshot.assetId)) {
        worldState._insertAsset(this._assetSnapshot);
      }
    });
    worldState.emit('assets:changed', { reason: 'create-material', assetId: this._assetSnapshot?.assetId });
    worldState.emit('world:changed', {
      reason: 'create-material',
      materialId: this._snapshot.materialId,
    });
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    runWorldTransaction(worldState, () => {
      worldState._removeMaterialById(this._snapshot.materialId);
      if (this._assetSnapshot) {
        worldState._removeAssetById(this._assetSnapshot.assetId);
      }
    });
    worldState.emit('assets:changed', { reason: 'undo-create-material', assetId: this._assetSnapshot?.assetId });
    worldState.emit('world:changed', {
      reason: 'undo-create-material',
      materialId: this._snapshot.materialId,
    });
  }
}

export class UpdateMaterialCommand {
  constructor({ materialId, patch }) {
    this.label = 'Update Material';
    this.materialId = materialId;
    this.after = deepClone(patch || {});
    this.before = null;
    this._linkedAssetId = null;
    this._beforeAssetParams = null;
  }

  execute(worldState) {
    const cur = worldState.getMaterial(this.materialId);
    if (!cur) throw new Error(`Material "${this.materialId}" không tồn tại.`);
    const resolvedMatId = cur.materialId;

    if (this.after.name !== undefined) {
      if (typeof this.after.name !== 'string' || !this.after.name.trim()) {
        throw new Error('Tên Material không được để trống.');
      }
      this.after.name = this.after.name.trim();
    }
    if (this.after.roughness !== undefined) {
      const r = Number(this.after.roughness);
      if (!Number.isFinite(r) || r < 0 || r > 1) {
        throw new Error('Roughness phải nằm trong [0, 1].');
      }
      this.after.roughness = round4(r);
    }
    if (this.after.metalness !== undefined) {
      const m = Number(this.after.metalness);
      if (!Number.isFinite(m) || m < 0 || m > 1) {
        throw new Error('Metalness phải nằm trong [0, 1].');
      }
      this.after.metalness = round4(m);
    }
    if (this.after.opacity !== undefined) {
      const o = Number(this.after.opacity);
      if (!Number.isFinite(o) || o < 0 || o > 1) {
        throw new Error('Opacity phải nằm trong [0, 1].');
      }
      this.after.opacity = round4(o);
    }
    if (this.after.maps && typeof this.after.maps === 'object') {
      for (const [slot, ref] of Object.entries(this.after.maps)) {
        if (ref?.textureAssetId) {
          const tex = worldState.getAsset(ref.textureAssetId);
          if (!tex || tex.type !== 'texture') {
            throw new Error(`Channel "${slot}" tham chiếu Texture không tồn tại: "${ref.textureAssetId}".`);
          }
        }
      }
    }

    const linkedAsset = (cur.assetId && worldState.getAsset(cur.assetId))
      || worldState.getAssets().find((a) => a.type === 'material' && a.materialId === resolvedMatId)
      || null;

    if (!this.before) {
      this.before = {};
      for (const key of Object.keys(this.after)) {
        this.before[key] = cur[key] !== undefined ? deepClone(cur[key]) : undefined;
      }
      if (linkedAsset) {
        this._linkedAssetId = linkedAsset.assetId;
        this._beforeAssetParams = linkedAsset.materialParams ? deepClone(linkedAsset.materialParams) : null;
      }
    }

    runWorldTransaction(worldState, () => {
      worldState._patchMaterial(resolvedMatId, this.after);
      if (this._linkedAssetId) {
        const updatedMat = worldState.getMaterial(resolvedMatId);
        worldState._patchAsset(this._linkedAssetId, {
          name: updatedMat.name,
          materialParams: updatedMat,
        });
      }
    });
    if (this._linkedAssetId) {
      worldState.emit('assets:changed', { reason: 'update-material', assetId: this._linkedAssetId });
    }
    worldState.emit('world:changed', {
      reason: 'update-material',
      materialId: resolvedMatId,
    });
    return worldState.getMaterial(resolvedMatId);
  }

  undo(worldState) {
    if (!this.before) return;
    const resolvedMatId = worldState.getMaterial(this.materialId)?.materialId || this.materialId;
    runWorldTransaction(worldState, () => {
      worldState._patchMaterial(resolvedMatId, this.before);
      if (this._linkedAssetId) {
        const restoredMat = worldState.getMaterial(resolvedMatId);
        worldState._patchAsset(this._linkedAssetId, {
          name: restoredMat?.name,
          materialParams: this._beforeAssetParams || restoredMat,
        });
      }
    });
    if (this._linkedAssetId) {
      worldState.emit('assets:changed', { reason: 'undo-update-material', assetId: this._linkedAssetId });
    }
    worldState.emit('world:changed', {
      reason: 'undo-update-material',
      materialId: resolvedMatId,
    });
  }
}

export class AssignObjectMaterialCommand {
  constructor({ objectId = null, objectIds = null, materialRef = null }) {
    this.label = 'Assign Material';
    this.targetIds = Array.isArray(objectIds)
      ? [...new Set(objectIds)]
      : objectId
      ? [objectId]
      : [];
    this.materialRef = materialRef ?? null;
    this._beforeList = null;
  }

  execute(worldState) {
    if (this.targetIds.length === 0) {
      throw new Error('Không có Object nào để gán Material.');
    }
    let resolvedRef = this.materialRef;
    if (resolvedRef !== null) {
      const mat = worldState.getMaterial(resolvedRef);
      if (!mat) throw new Error(`Material "${resolvedRef}" không tồn tại.`);
      resolvedRef = mat.materialId;
    }
    if (!this._beforeList) {
      this._beforeList = this.targetIds.map((id) => {
        const obj = worldState.getObject(id);
        if (!obj) throw new Error(`Object "${id}" không tồn tại.`);
        return {
          objectId: id,
          materialRef: obj.materialRef ?? null,
          prevMetadata: isAiObject(obj) ? deepClone(obj.metadata || {}) : undefined,
          nextMetadata:
            isAiObject(obj) && !obj.metadata.generatedBy.edited
              ? markMetadataEdited(obj.metadata)
              : undefined,
        };
      });
    }
    for (const item of this._beforeList) {
      const patch = { materialRef: resolvedRef };
      if (item.nextMetadata) patch.metadata = item.nextMetadata;
      worldState._patchObject(item.objectId, patch);
    }
    worldState.emit('world:changed', {
      reason: 'assign-material',
      objectIds: this.targetIds,
    });
  }

  undo(worldState) {
    if (!this._beforeList) return;
    for (const item of this._beforeList) {
      const patch = { materialRef: item.materialRef };
      if (item.prevMetadata !== undefined) patch.metadata = item.prevMetadata;
      worldState._patchObject(item.objectId, patch);
    }
    worldState.emit('world:changed', {
      reason: 'undo-assign-material',
      objectIds: this._beforeList.map((i) => i.objectId),
    });
  }
}

export class ApplyDetailsMaterialCommand {
  constructor({
    objectId = null,
    objectIds = null,
    terrainId = null,
    terrainSetId = null,
    patch = {},
    defaultRepeat = null,
    defaultColor = '#ffffff',
    defaultRoughness = 0.6,
    label = 'Edit Material',
  } = {}) {
    this.label = label;
    this.targetObjectIds = Array.isArray(objectIds)
      ? [...new Set(objectIds.filter(Boolean))]
      : objectId
      ? [objectId]
      : [];
    this.terrainId = terrainId || null;
    this.terrainSetId = terrainSetId || null;
    this.patch = deepClone(patch || {});
    this.defaultRepeat = Array.isArray(defaultRepeat) && defaultRepeat.length >= 2
      ? [Number(defaultRepeat[0]) || 1, Number(defaultRepeat[1]) || 1]
      : null;
    this.defaultColor = typeof defaultColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(defaultColor)
      ? defaultColor.toLowerCase()
      : '#ffffff';
    this.defaultRoughness = Number.isFinite(Number(defaultRoughness))
      ? Math.max(0, Math.min(1, Number(defaultRoughness)))
      : 0.6;
    this._plan = null;
  }

  execute(worldState) {
    if (this.targetObjectIds.length === 0 && !this.terrainId && !this.terrainSetId) {
      throw new Error('Không có đối tượng nào để cập nhật Material.');
    }

    if (this.patch.roughness !== undefined) {
      const r = Number(this.patch.roughness);
      if (!Number.isFinite(r) || r < 0 || r > 1) {
        throw new Error('Roughness phải nằm trong [0, 1].');
      }
      this.patch.roughness = round4(r);
    }
    if (this.patch.color !== undefined) {
      const c = String(this.patch.color || '').trim();
      if (!/^#[0-9a-fA-F]{6}$/.test(c)) {
        throw new Error('Base Color phải có định dạng #rrggbb.');
      }
      this.patch.color = c.toLowerCase();
    }
    if (this.patch.uvTile !== undefined) {
      const rx = Number(this.patch.uvTile?.[0]);
      const ry = Number(this.patch.uvTile?.[1]);
      if (!Number.isFinite(rx) || rx <= 0 || !Number.isFinite(ry) || ry <= 0) {
        throw new Error('Repeat X / Y phải là số dương.');
      }
      this.patch.uvTile = [
        round4(Math.max(0.01, Math.min(256, rx))),
        round4(Math.max(0.01, Math.min(256, ry))),
      ];
    }
    if (this.patch.textureAssetId !== undefined && this.patch.textureAssetId !== null) {
      const tex = worldState.getAsset(this.patch.textureAssetId);
      if (!tex || tex.type !== 'texture') {
        throw new Error(`Texture không tồn tại: "${this.patch.textureAssetId}".`);
      }
    }

    if (!this._plan) {
      const targets = [];
      for (const id of this.targetObjectIds) {
        const obj = worldState.getObject(id);
        if (!obj) throw new Error(`Object "${id}" không tồn tại.`);
        const curRef = obj.materialRef || (obj.type === 'ground' ? obj.generator?.params?.materialId : null) || null;
        targets.push({ kind: 'object', id, record: obj, currentMatRef: curRef, name: obj.name });
      }
      if (this.terrainId) {
        const tr = worldState.getTerrain(this.terrainId);
        if (!tr) throw new Error(`Terrain "${this.terrainId}" không tồn tại.`);
        targets.push({ kind: 'terrain', id: tr.terrainId, record: tr, currentMatRef: tr.materialRef || null, name: tr.name });
      }
      if (this.terrainSetId) {
        const ts = worldState.getTerrainTileSet(this.terrainSetId);
        if (!ts) throw new Error(`TerrainTileSet "${this.terrainSetId}" không tồn tại.`);
        targets.push({ kind: 'terrainSet', id: ts.terrainSetId, record: ts, currentMatRef: ts.materialRef || null, name: ts.name });
      }

      const refCountsInTargets = new Map();
      for (const t of targets) {
        if (t.currentMatRef) {
          refCountsInTargets.set(t.currentMatRef, (refCountsInTargets.get(t.currentMatRef) || 0) + 1);
        }
      }

      const applyPatchToMat = (matObj, { isTerrainTarget = false } = {}) => {
        const next = deepClone(matObj);
        if (this.patch.color !== undefined) next.color = this.patch.color;
        if (this.patch.roughness !== undefined) next.roughness = this.patch.roughness;
        if (this.patch.uvTile !== undefined) {
          next.uvTile = [...this.patch.uvTile];
        } else if (!Array.isArray(next.uvTile)) {
          next.uvTile = isTerrainTarget ? [20, 20] : (this.defaultRepeat ? [...this.defaultRepeat] : [1, 1]);
        }
        if (this.patch.textureAssetId !== undefined) {
          const maps = next.maps && typeof next.maps === 'object' ? { ...next.maps } : {};
          maps.albedo = this.patch.textureAssetId
            ? { textureAssetId: this.patch.textureAssetId, texCoord: 0 }
            : null;
          next.maps = maps;
        }
        return next;
      };

      const createdMaterials = [];
      const updatedMatById = new Map();
      const objectUpdates = [];
      const terrainUpdates = [];
      const tileSetUpdates = [];
      const allocatedIds = new Set();

      const allocMatId = () => {
        let cand = worldState.generateMaterialId();
        while (allocatedIds.has(cand) || worldState.hasAnyEntityId(cand)) {
          const m = /^mat_(\d+)$/.exec(cand);
          const n = m ? Number.parseInt(m[1], 10) + 1 : 1;
          cand = `mat_${String(n).padStart(4, '0')}`;
        }
        allocatedIds.add(cand);
        return cand;
      };

      for (const t of targets) {
        const isTerrainTarget = t.kind !== 'object'
          || t.record?.type === 'terrain'
          || /^terrain/i.test(String(t.name || ''));
        const curMat = t.currentMatRef ? worldState.getMaterial(t.currentMatRef) : null;
        const canEditInPlace = Boolean(
          curMat &&
          !curMat.assetId &&
          worldState.getMaterialUsageCount(curMat.materialId) <= (refCountsInTargets.get(t.currentMatRef) || 0)
        );

        let targetMatId;
        if (canEditInPlace) {
          targetMatId = curMat.materialId;
          if (!updatedMatById.has(targetMatId)) {
            updatedMatById.set(targetMatId, {
              materialId: targetMatId,
              before: deepClone(curMat),
              after: applyPatchToMat(curMat, { isTerrainTarget }),
            });
          }
        } else {
          targetMatId = allocMatId();
          const fallbackRep = this.defaultRepeat
            ? [...this.defaultRepeat]
            : (isTerrainTarget ? [20, 20] : [1, 1]);
          const base = curMat
            ? deepClone(curMat)
            : {
                color: this.defaultColor,
                roughness: this.defaultRoughness,
                metalness: 0.1,
                uvTile: fallbackRep,
                maps: { albedo: null },
              };
          delete base.assetId;
          base.materialId = targetMatId;
          base.name = `${t.name}_Mat`;
          createdMaterials.push(applyPatchToMat(base, { isTerrainTarget }));
        }

        if (t.kind === 'object') {
          const obj = t.record;
          objectUpdates.push({
            objectId: obj.objectId,
            beforeMaterialRef: obj.materialRef ?? null,
            afterMaterialRef: targetMatId,
            prevMetadata: isAiObject(obj) ? deepClone(obj.metadata || {}) : undefined,
            nextMetadata: isAiObject(obj) && !obj.metadata.generatedBy.edited
              ? markMetadataEdited(obj.metadata)
              : undefined,
          });
        } else if (t.kind === 'terrain') {
          terrainUpdates.push({
            terrainId: t.id,
            beforeMaterialRef: t.record.materialRef ?? null,
            afterMaterialRef: targetMatId,
          });
        } else if (t.kind === 'terrainSet') {
          tileSetUpdates.push({
            terrainSetId: t.id,
            beforeMaterialRef: t.record.materialRef ?? null,
            afterMaterialRef: targetMatId,
          });
        }
      }

      this._plan = {
        createdMaterials,
        updatedMaterials: [...updatedMatById.values()],
        objectUpdates,
        terrainUpdates,
        tileSetUpdates,
      };
    }

    runWorldTransaction(worldState, () => {
      for (const mat of this._plan.createdMaterials) {
        if (!worldState.hasMaterial(mat.materialId)) {
          worldState._insertMaterial(mat);
        }
      }
      for (const item of this._plan.updatedMaterials) {
        worldState._patchMaterial(item.materialId, item.after);
      }
      for (const item of this._plan.objectUpdates) {
        const patch = { materialRef: item.afterMaterialRef };
        if (item.nextMetadata) patch.metadata = item.nextMetadata;
        worldState._patchObject(item.objectId, patch);
      }
      for (const item of this._plan.terrainUpdates) {
        worldState._patchTerrain(item.terrainId, { materialRef: item.afterMaterialRef });
      }
      for (const item of this._plan.tileSetUpdates) {
        worldState._patchTerrainTileSet(item.terrainSetId, { materialRef: item.afterMaterialRef });
      }
    });

    worldState.emit('assets:changed', { reason: 'details-material' });
    worldState.emit('world:changed', {
      reason: 'details-material',
      objectIds: this.targetObjectIds,
      terrainId: this.terrainId,
      terrainSetId: this.terrainSetId,
    });
    return {
      materialIds: [
        ...this._plan.createdMaterials.map((m) => m.materialId),
        ...this._plan.updatedMaterials.map((m) => m.materialId),
      ],
    };
  }

  undo(worldState) {
    if (!this._plan) return;
    runWorldTransaction(worldState, () => {
      for (const item of this._plan.objectUpdates) {
        const patch = { materialRef: item.beforeMaterialRef };
        if (item.prevMetadata !== undefined) patch.metadata = item.prevMetadata;
        worldState._patchObject(item.objectId, patch);
      }
      for (const item of this._plan.terrainUpdates) {
        worldState._patchTerrain(item.terrainId, { materialRef: item.beforeMaterialRef });
      }
      for (const item of this._plan.tileSetUpdates) {
        worldState._patchTerrainTileSet(item.terrainSetId, { materialRef: item.beforeMaterialRef });
      }
      for (const item of this._plan.updatedMaterials) {
        worldState._patchMaterial(item.materialId, item.before);
      }
      for (const mat of this._plan.createdMaterials) {
        worldState._removeMaterialById(mat.materialId);
      }
    });
    worldState.emit('assets:changed', { reason: 'undo-details-material' });
    worldState.emit('world:changed', {
      reason: 'undo-details-material',
      objectIds: this.targetObjectIds,
      terrainId: this.terrainId,
      terrainSetId: this.terrainSetId,
    });
  }
}

export class AssignObjectMaterialSlotsCommand {
  constructor({ objectId = null, objectIds = null, slotIndex = null, materialId = null, materialSlots = null } = {}) {
    this.label = 'Assign Material Slot';
    this.targetIds = Array.isArray(objectIds)
      ? [...new Set(objectIds)]
      : objectId
      ? [objectId]
      : [];
    this.slotIndex = slotIndex;
    this.materialId = materialId ?? null;
    this.explicitSlots = materialSlots ? deepClone(materialSlots) : null;
    this._beforeList = null;
  }

  execute(worldState) {
    if (this.targetIds.length === 0) throw new Error('Không có Object nào để gán Material Slot.');
    let resolvedMatId = this.materialId;
    if (resolvedMatId !== null) {
      const mat = worldState.getMaterial(resolvedMatId);
      if (!mat) throw new Error(`Material "${resolvedMatId}" không tồn tại.`);
      resolvedMatId = mat.materialId;
    }
    if (!this._beforeList) {
      this._beforeList = this.targetIds.map((id) => {
        const obj = worldState.getObject(id);
        if (!obj) throw new Error(`Object "${id}" không tồn tại.`);
        return {
          objectId: id,
          prevSlots: obj.materialSlots ? deepClone(obj.materialSlots) : null,
        };
      });
    }
    runWorldTransaction(worldState, () => {
      for (const item of this._beforeList) {
        let nextSlots;
        if (this.explicitSlots !== null) {
          nextSlots = this.explicitSlots;
        } else {
          nextSlots = deepClone(item.prevSlots || {});
          const key = String(this.slotIndex);
          if (resolvedMatId === null) delete nextSlots[key];
          else nextSlots[key] = resolvedMatId;
        }
        worldState._patchObject(item.objectId, { materialSlots: nextSlots });
      }
    });
    worldState.emit('world:changed', { reason: 'assign-material-slots', objectIds: this.targetIds });
  }

  undo(worldState) {
    if (!this._beforeList) return;
    runWorldTransaction(worldState, () => {
      for (const item of this._beforeList) {
        worldState._patchObject(item.objectId, { materialSlots: item.prevSlots });
      }
    });
    worldState.emit('world:changed', { reason: 'undo-assign-material-slots', objectIds: this._beforeList.map((i) => i.objectId) });
  }
}

export class UpdateAssetMaterialSlotsCommand {
  constructor({ assetId, slotIndex = null, materialId = null, materialSlots = null } = {}) {
    this.label = 'Update Asset Material Slots';
    this.assetId = assetId;
    this.slotIndex = slotIndex;
    this.materialId = materialId ?? null;
    this.explicitSlots = materialSlots ? deepClone(materialSlots) : null;
    this._prevSlots = null;
  }

  execute(worldState) {
    const asset = worldState.getAsset(this.assetId);
    if (!asset) throw new Error(`Asset "${this.assetId}" không tồn tại.`);
    let resolvedMat = null;
    if (this.materialId !== null) {
      resolvedMat = worldState.getMaterial(this.materialId);
      if (!resolvedMat) throw new Error(`Material "${this.materialId}" không tồn tại.`);
    }
    if (this._prevSlots === null) {
      this._prevSlots = Array.isArray(asset.materialSlots) ? deepClone(asset.materialSlots) : [];
    }
    let nextSlots;
    if (this.explicitSlots !== null) {
      nextSlots = deepClone(this.explicitSlots);
    } else {
      nextSlots = deepClone(this._prevSlots);
      let slot = nextSlots.find((s) => Number(s.slotIndex) === Number(this.slotIndex));
      if (!slot) {
        slot = { slotIndex: Number(this.slotIndex) || 0, name: `Slot_${this.slotIndex}` };
        nextSlots.push(slot);
        nextSlots.sort((a, b) => a.slotIndex - b.slotIndex);
      }
      if (resolvedMat) {
        slot.materialId = resolvedMat.materialId;
        slot.materialAssetId = resolvedMat.assetId || resolvedMat.materialId;
      } else {
        delete slot.materialId;
        delete slot.materialAssetId;
      }
    }
    worldState._patchAsset(this.assetId, { materialSlots: nextSlots });
    worldState.emit('assets:changed', { reason: 'update-asset-material-slots', assetId: this.assetId });
    worldState.emit('world:changed', { reason: 'update-asset-material-slots', assetId: this.assetId });
    return worldState.getAsset(this.assetId);
  }

  undo(worldState) {
    if (this._prevSlots === null) return;
    worldState._patchAsset(this.assetId, { materialSlots: deepClone(this._prevSlots) });
    worldState.emit('assets:changed', { reason: 'undo-update-asset-material-slots', assetId: this.assetId });
    worldState.emit('world:changed', { reason: 'undo-update-asset-material-slots', assetId: this.assetId });
  }
}

export class DeleteMaterialCommand {
  constructor({
    materialId,
    mode = 'block',
    replacementMaterialId = null,
  }) {
    this.label = 'Delete Material';
    this.materialId = materialId;
    this.mode = mode;
    this.replacementMaterialId = replacementMaterialId ?? null;
    this._snapshot = null;
    this._linkedAssetSnapshot = null;
    this._affected = null;
    this._affectedAssets = null;
    this._affectedTerrains = null;
    this._affectedTileSets = null;
  }

  execute(worldState) {
    const mat = worldState.getMaterial(this.materialId);
    if (!mat) throw new Error(`Material "${this.materialId}" không tồn tại.`);
    const resolvedMatId = mat.materialId;
    const idSet = new Set([this.materialId, resolvedMatId, mat.assetId].filter(Boolean));

    const totalUsage = worldState.getMaterialUsageCount(resolvedMatId);
    if (totalUsage > 0 && this.mode === 'block') {
      throw new Error(
        `Material "${mat.name}" đang được dùng bởi ${totalUsage} tham chiếu. Hãy chọn Replace hoặc Cancel.`
      );
    }
    let resolvedReplacement = null;
    if (this.replacementMaterialId !== null) {
      const repMat = worldState.getMaterial(this.replacementMaterialId);
      if (!repMat) {
        throw new Error(`Material thay thế "${this.replacementMaterialId}" không tồn tại.`);
      }
      if (idSet.has(repMat.materialId)) {
        throw new Error('Material thay thế phải khác Material bị xóa.');
      }
      resolvedReplacement = repMat.materialId;
    }

    if (!this._snapshot) {
      this._snapshot = mat;
      const linkedAsset = (mat.assetId && worldState.getAsset(mat.assetId))
        || worldState.getAssets().find((a) => a.type === 'material' && a.materialId === resolvedMatId)
        || null;
      this._linkedAssetSnapshot = linkedAsset ? deepClone(linkedAsset) : null;

      this._affected = worldState.getObjectsByMaterial(resolvedMatId).map((u) => ({
        objectId: u.objectId,
        prevMaterialRef: u.materialRef ?? null,
        prevMaterialSlots: u.materialSlots ? deepClone(u.materialSlots) : undefined,
        prevGenParams: u.generator?.params ? deepClone(u.generator.params) : undefined,
      }));
      this._affectedAssets = worldState.getAssets()
        .filter((a) => Array.isArray(a.materialSlots) && a.materialSlots.some((s) => idSet.has(s?.materialId) || idSet.has(s?.materialAssetId)))
        .map((a) => ({ assetId: a.assetId, prevSlots: deepClone(a.materialSlots) }));
      this._affectedTerrains = (worldState._terrains || [])
        .filter((tr) => Array.isArray(tr.layers) && tr.layers.some((l) => idSet.has(l?.materialId)))
        .map((tr) => ({ terrainId: tr.terrainId, prevLayers: deepClone(tr.layers) }));
      this._affectedTileSets = (worldState._terrainTileSets || [])
        .filter((ts) => Array.isArray(ts.layers) && ts.layers.some((l) => idSet.has(l?.materialId)))
        .map((ts) => ({ terrainSetId: ts.terrainSetId, prevLayers: deepClone(ts.layers) }));
    }

    return runWorldTransaction(worldState, () => {
      for (const rel of this._affected) {
        const patch = {};
        if (idSet.has(rel.prevMaterialRef)) patch.materialRef = resolvedReplacement;
        if (rel.prevMaterialSlots) {
          const nextSlots = {};
          for (const [k, v] of Object.entries(rel.prevMaterialSlots)) {
            if (idSet.has(v)) {
              if (resolvedReplacement) nextSlots[k] = resolvedReplacement;
            } else {
              nextSlots[k] = v;
            }
          }
          patch.materialSlots = nextSlots;
        }
        if (rel.prevGenParams && idSet.has(rel.prevGenParams.materialId)) {
          patch.generator = {
            ...worldState.getObject(rel.objectId).generator,
            params: { ...rel.prevGenParams, materialId: resolvedReplacement },
          };
        }
        if (Object.keys(patch).length > 0) worldState._patchObject(rel.objectId, patch);
      }
      for (const aRef of this._affectedAssets || []) {
        const nextSlots = aRef.prevSlots.map((slot) => {
          if (!idSet.has(slot.materialId) && !idSet.has(slot.materialAssetId)) return slot;
          if (resolvedReplacement) {
            const repAsset = worldState.getMaterial(resolvedReplacement);
            return { ...slot, materialId: resolvedReplacement, materialAssetId: repAsset?.assetId || resolvedReplacement };
          }
          const copy = { ...slot };
          delete copy.materialId;
          delete copy.materialAssetId;
          return copy;
        });
        worldState._patchAsset(aRef.assetId, { materialSlots: nextSlots });
      }
      for (const trRef of this._affectedTerrains || []) {
        const nextLayers = trRef.prevLayers.map((l) => (idSet.has(l?.materialId) ? { ...l, materialId: resolvedReplacement } : l));
        worldState._patchTerrain(trRef.terrainId, { layers: nextLayers });
      }
      for (const tsRef of this._affectedTileSets || []) {
        const nextLayers = tsRef.prevLayers.map((l) => (idSet.has(l?.materialId) ? { ...l, materialId: resolvedReplacement } : l));
        worldState._patchTerrainTileSet?.(tsRef.terrainSetId, { layers: nextLayers });
      }

      worldState._removeMaterialById(resolvedMatId);
      if (this._linkedAssetSnapshot) {
        worldState._removeAssetById(this._linkedAssetSnapshot.assetId);
      }
      worldState.emit('assets:changed', { reason: 'delete-material', assetId: this._linkedAssetSnapshot?.assetId });
      worldState.emit('world:changed', {
        reason: 'delete-material',
        materialId: resolvedMatId,
        objectIds: this._affected.map((a) => a.objectId),
      });
    });
  }

  undo(worldState) {
    if (!this._snapshot) return;
    runWorldTransaction(worldState, () => {
      worldState._insertMaterial(this._snapshot);
      if (this._linkedAssetSnapshot && !worldState.hasAsset(this._linkedAssetSnapshot.assetId)) {
        worldState._insertAsset(this._linkedAssetSnapshot);
      }
      for (const rel of this._affected || []) {
        const patch = { materialRef: rel.prevMaterialRef };
        if (rel.prevMaterialSlots !== undefined) patch.materialSlots = rel.prevMaterialSlots;
        if (rel.prevGenParams !== undefined) {
          patch.generator = {
            ...worldState.getObject(rel.objectId).generator,
            params: deepClone(rel.prevGenParams),
          };
        }
        worldState._patchObject(rel.objectId, patch);
      }
      for (const aRef of this._affectedAssets || []) {
        worldState._patchAsset(aRef.assetId, { materialSlots: deepClone(aRef.prevSlots) });
      }
      for (const trRef of this._affectedTerrains || []) {
        worldState._patchTerrain(trRef.terrainId, { layers: deepClone(trRef.prevLayers) });
      }
      for (const tsRef of this._affectedTileSets || []) {
        worldState._patchTerrainTileSet?.(tsRef.terrainSetId, { layers: deepClone(tsRef.prevLayers) });
      }
    });
    worldState.emit('assets:changed', { reason: 'undo-delete-material', assetId: this._linkedAssetSnapshot?.assetId });
    worldState.emit('world:changed', {
      reason: 'undo-delete-material',
      materialId: this._snapshot.materialId,
      objectIds: (this._affected || []).map((a) => a.objectId),
    });
  }
}

function inferMaterialSlotFromTexture(texAsset) {
  const usage = String(texAsset?.usage || '').toLowerCase();
  if (usage.includes('normal')) return 'normal';
  if (usage.includes('rough')) return 'roughness';
  if (usage.includes('metal')) return 'metalness';
  if (usage === 'ao') return 'ao';
  if (usage.includes('emissive')) return 'emissive';
  if (usage.includes('opacity') || usage.includes('alpha')) return 'opacity';
  const name = String(texAsset?.name || '').toLowerCase();
  if (/(_nrm|_norm|normal)/.test(name)) return 'normal';
  if (/(_rough|roughness)/.test(name)) return 'roughness';
  if (/(_metal|metallic|metalness)/.test(name)) return 'metalness';
  if (/(_ao|_occ|ambientocclusion)/.test(name)) return 'ao';
  if (/(_emissive|_emit)/.test(name)) return 'emissive';
  if (/(_opacity|_alpha|mask)/.test(name)) return 'opacity';
  return 'albedo';
}

export class CreateMaterialFromTextureCommand {
  constructor({
    textureAssetId,
    channel = null,
    name = null,
    groundObjectId = null,
    targetObjectIds = null,
    roughness = 0.85,
    metalness = 0.02,
  } = {}) {
    this.label = 'Create Material from Texture';
    this.textureAssetId = textureAssetId;
    this.channel = channel || null;
    this.name = name;
    this.groundObjectId = groundObjectId || null;
    this.targetObjectIds = Array.isArray(targetObjectIds) ? [...new Set(targetObjectIds)] : [];
    this.roughness = Number(roughness);
    this.metalness = Number(metalness);
    this._createCmd = null;
    this._prevGroundParams = null;
    this._prevObjectRefs = null;
  }

  execute(worldState) {
    const tex = worldState.getAsset(this.textureAssetId);
    if (!tex || tex.type !== 'texture') {
      throw new Error(`Texture "${this.textureAssetId}" không tồn tại.`);
    }
    const slot = this.channel || inferMaterialSlotFromTexture(tex);
    if (!this._createCmd) {
      const matName = (typeof this.name === 'string' && this.name.trim())
        ? this.name.trim()
        : `${tex.name}_Mat`;
      this._createCmd = new CreateMaterialCommand({
        name: matName,
        color: '#ffffff',
        roughness: Number.isFinite(this.roughness) ? this.roughness : 0.85,
        metalness: Number.isFinite(this.metalness) ? this.metalness : 0.02,
        maps: { [slot]: { textureAssetId: tex.assetId, texCoord: 0 } },
      });
    }
    if (this.groundObjectId && this._prevGroundParams === null) {
      const groundObj = worldState.getObject(this.groundObjectId);
      if (!groundObj || groundObj.type !== 'ground') {
        throw new Error(`Ground "${this.groundObjectId}" không tồn tại.`);
      }
      this._prevGroundParams = deepClone(groundObj.generator?.params || {});
    }
    if (this.targetObjectIds.length > 0 && this._prevObjectRefs === null) {
      this._prevObjectRefs = this.targetObjectIds.map((id) => {
        const o = worldState.getObject(id);
        if (!o) throw new Error(`Object "${id}" không tồn tại.`);
        return { objectId: id, prevRef: o.materialRef ?? null };
      });
    }

    let createdMat = null;
    runWorldTransaction(worldState, () => {
      createdMat = this._createCmd.execute(worldState);
      if (this.groundObjectId) {
        const groundObj = worldState.getObject(this.groundObjectId);
        worldState._patchObject(this.groundObjectId, {
          generator: {
            ...groundObj.generator,
            params: {
              ...deepClone(this._prevGroundParams || {}),
              materialId: createdMat.materialId,
            },
          },
        });
      }
      for (const rel of this._prevObjectRefs || []) {
        worldState._patchObject(rel.objectId, { materialRef: createdMat.materialId });
      }
    });

    worldState.emit('assets:changed', { reason: 'create-material-from-texture', assetId: createdMat?.assetId });
    worldState.emit('world:changed', {
      reason: 'create-material-from-texture',
      materialId: createdMat?.materialId,
      objectIds: [this.groundObjectId, ...this.targetObjectIds].filter(Boolean),
    });
    return createdMat;
  }

  undo(worldState) {
    if (!this._createCmd) return;
    runWorldTransaction(worldState, () => {
      if (this.groundObjectId && this._prevGroundParams !== null) {
        const groundObj = worldState.getObject(this.groundObjectId);
        if (groundObj?.generator) {
          worldState._patchObject(this.groundObjectId, {
            generator: {
              ...groundObj.generator,
              params: deepClone(this._prevGroundParams),
            },
          });
        }
      }
      for (const rel of this._prevObjectRefs || []) {
        if (worldState.hasObject(rel.objectId)) {
          worldState._patchObject(rel.objectId, { materialRef: rel.prevRef });
        }
      }
      this._createCmd.undo(worldState);
    });
    worldState.emit('assets:changed', { reason: 'undo-create-material-from-texture' });
    worldState.emit('world:changed', {
      reason: 'undo-create-material-from-texture',
      objectIds: [this.groundObjectId, ...this.targetObjectIds].filter(Boolean),
    });
  }
}

export class CreateLightCommand {
  constructor({
    kind = 'point',
    name = null,
    color = '#fff4d6',
    intensity = 1.5,
    position = [0, 6, 0],
    rotation = [-45, 30, 0],
    zoneId = null,
    castShadow = false,
    metadata = null,
  } = {}) {
    this.label = 'Create Light';
    this.kind = kind;
    this.name = name;
    this.color = color;
    this.intensity = Number(intensity);
    this.position = [...position];
    this.rotation = [...rotation];
    this.zoneId = zoneId ?? null;
    this.castShadow = Boolean(castShadow);
    this.metadata = metadata ? deepClone(metadata) : {};
    this._snapshot = null;
  }

  execute(worldState) {
    if (!['directional', 'point', 'ambient'].includes(this.kind)) {
      throw new Error(`Loại Light không hợp lệ: "${this.kind}".`);
    }
    const resolvedZoneId = this.zoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(resolvedZoneId)) {
      throw new Error(`Zone "${resolvedZoneId}" không tồn tại.`);
    }
    if (!Number.isFinite(this.intensity) || this.intensity < 0) {
      throw new Error('Cường độ sáng (intensity) phải >= 0.');
    }

    if (!this._snapshot) {
      this._snapshot = {
        lightId: worldState.generateLightId(),
        name:
          typeof this.name === 'string' && this.name.trim()
            ? this.name.trim()
            : worldState.generateLightName(this.kind),
        kind: this.kind,
        color: this.color || '#fff4d6',
        intensity: round4(this.intensity),
        position: this.position.map((v) => round4(Number(v) || 0)),
        rotation: this.rotation.map((v) => round4(Number(v) || 0)),
        zoneId: resolvedZoneId,
        visible: true,
        castShadow: Boolean(this.castShadow),
        metadata: deepClone(this.metadata || {}),
      };
    }

    worldState._insertLight(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'create-light',
      lightId: this._snapshot.lightId,
    });
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._removeLightById(this._snapshot.lightId);
    worldState.emit('world:changed', {
      reason: 'undo-create-light',
      lightId: this._snapshot.lightId,
    });
  }
}

export class UpdateLightCommand {
  constructor({ lightId, patch }) {
    this.label = 'Update Light';
    this.lightId = lightId;
    this.after = deepClone(patch || {});
    this.before = null;
  }

  execute(worldState) {
    const cur = worldState.getLight(this.lightId);
    if (!cur) throw new Error(`Light "${this.lightId}" không tồn tại.`);

    if (this.after.intensity !== undefined) {
      const val = Number(this.after.intensity);
      if (!Number.isFinite(val) || val < 0) {
        throw new Error('Intensity phải >= 0.');
      }
      this.after.intensity = round4(val);
    }
    if (this.after.zoneId !== undefined && !worldState.hasZone(this.after.zoneId)) {
      throw new Error(`Zone "${this.after.zoneId}" không tồn tại.`);
    }
    if (this.after.position) {
      this.after.position = this.after.position.map((v) => round4(Number(v) || 0));
    }
    if (this.after.rotation) {
      this.after.rotation = this.after.rotation.map((v) => round4(Number(v) || 0));
    }
    if (isAiObject(cur) && !cur.metadata.generatedBy.edited && this.after.metadata === undefined) {
      this.after.metadata = markMetadataEdited(cur.metadata);
    }

    if (!this.before) {
      this.before = {};
      for (const k of Object.keys(this.after)) {
        this.before[k] = deepClone(cur[k]);
      }
    }

    worldState._patchLight(this.lightId, this.after);
    worldState.emit('world:changed', {
      reason: 'update-light',
      lightId: this.lightId,
    });
    return worldState.getLight(this.lightId);
  }

  undo(worldState) {
    if (!this.before) return;
    worldState._patchLight(this.lightId, this.before);
    worldState.emit('world:changed', {
      reason: 'undo-update-light',
      lightId: this.lightId,
    });
  }
}

export class DeleteLightCommand {
  constructor({ lightId }) {
    this.label = 'Delete Light';
    this.lightId = lightId;
    this._snapshot = null;
  }

  execute(worldState) {
    const cur = worldState.getLight(this.lightId);
    if (!cur) throw new Error(`Light "${this.lightId}" không tồn tại.`);
    if (!this._snapshot) this._snapshot = cur;
    worldState._removeLightById(this.lightId);
    worldState.emit('world:changed', {
      reason: 'delete-light',
      lightId: this.lightId,
    });
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._insertLight(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'undo-delete-light',
      lightId: this._snapshot.lightId,
    });
  }
}

export class CreateSpawnPointCommand {
  constructor({
    name = null,
    position = [0, 0, 0],
    rotation = [0, 0, 0],
    zoneId = null,
    tag = 'PlayerStart',
    metadata = null,
  } = {}) {
    this.label = 'Create Spawn Point';
    this.name = name;
    this.position = [...position];
    this.rotation = [...rotation];
    this.zoneId = zoneId ?? null;
    this.tag = tag;
    this.metadata = metadata ? deepClone(metadata) : {};
    this._snapshot = null;
  }

  execute(worldState) {
    const resolvedZoneId = this.zoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(resolvedZoneId)) {
      throw new Error(`Zone "${resolvedZoneId}" không tồn tại.`);
    }
    if (!this._snapshot) {
      this._snapshot = {
        spawnId: worldState.generateSpawnId(),
        name:
          typeof this.name === 'string' && this.name.trim()
            ? this.name.trim()
            : worldState.generateSpawnName(),
        zoneId: resolvedZoneId,
        position: this.position.map((v) => round4(Number(v) || 0)),
        rotation: this.rotation.map((v) => round4(Number(v) || 0)),
        tag: typeof this.tag === 'string' ? this.tag.trim() || 'PlayerStart' : 'PlayerStart',
        metadata: deepClone(this.metadata || {}),
      };
    }
    worldState._insertSpawnPoint(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'create-spawn',
      spawnId: this._snapshot.spawnId,
    });
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._removeSpawnPointById(this._snapshot.spawnId);
    worldState.emit('world:changed', {
      reason: 'undo-create-spawn',
      spawnId: this._snapshot.spawnId,
    });
  }
}

export class UpdateSpawnPointCommand {
  constructor({ spawnId, patch }) {
    this.label = 'Update Spawn Point';
    this.spawnId = spawnId;
    this.after = deepClone(patch || {});
    this.before = null;
  }

  execute(worldState) {
    const cur = worldState.getSpawnPoint(this.spawnId);
    if (!cur) throw new Error(`SpawnPoint "${this.spawnId}" không tồn tại.`);
    if (this.after.zoneId !== undefined && !worldState.hasZone(this.after.zoneId)) {
      throw new Error(`Zone "${this.after.zoneId}" không tồn tại.`);
    }
    if (this.after.position) {
      this.after.position = this.after.position.map((v) => round4(Number(v) || 0));
    }
    if (this.after.rotation) {
      this.after.rotation = this.after.rotation.map((v) => round4(Number(v) || 0));
    }
    if (isAiObject(cur) && !cur.metadata.generatedBy.edited && this.after.metadata === undefined) {
      this.after.metadata = markMetadataEdited(cur.metadata);
    }
    if (!this.before) {
      this.before = {};
      for (const k of Object.keys(this.after)) {
        this.before[k] = deepClone(cur[k]);
      }
    }
    worldState._patchSpawnPoint(this.spawnId, this.after);
    worldState.emit('world:changed', {
      reason: 'update-spawn',
      spawnId: this.spawnId,
    });
    return worldState.getSpawnPoint(this.spawnId);
  }

  undo(worldState) {
    if (!this.before) return;
    worldState._patchSpawnPoint(this.spawnId, this.before);
    worldState.emit('world:changed', {
      reason: 'undo-update-spawn',
      spawnId: this.spawnId,
    });
  }
}

export class DeleteSpawnPointCommand {
  constructor({ spawnId }) {
    this.label = 'Delete Spawn Point';
    this.spawnId = spawnId;
    this._snapshot = null;
  }

  execute(worldState) {
    const cur = worldState.getSpawnPoint(this.spawnId);
    if (!cur) throw new Error(`SpawnPoint "${this.spawnId}" không tồn tại.`);
    if (!this._snapshot) this._snapshot = cur;
    worldState._removeSpawnPointById(this.spawnId);
    worldState.emit('world:changed', {
      reason: 'delete-spawn',
      spawnId: this.spawnId,
    });
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._insertSpawnPoint(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'undo-delete-spawn',
      spawnId: this._snapshot.spawnId,
    });
  }
}

export class UpdateObjectCollisionCommand {
  constructor({ objectId, type = 'box', size = null, baseCollisionSize = null }) {
    this.label = 'Update Collision';
    this.objectId = objectId;
    this.type = type === 'none' ? 'none' : 'box';
    this.size = size ? [...size] : null;
    this.baseCollisionSize = baseCollisionSize ? [...baseCollisionSize] : null;
    this._before = null;
  }

  execute(worldState) {
    const cur = worldState.getObject(this.objectId);
    if (!cur) throw new Error(`Object "${this.objectId}" không tồn tại.`);
    if (!this._before) {
      this._before = {
        collision: deepClone(cur.collision || createDefaultCollision()),
        metadata: deepClone(cur.metadata || {}),
      };
    }
    let nextMeta = deepClone(cur.metadata || {});
    if (isAiObject(cur) && !cur.metadata.generatedBy.edited) {
      nextMeta = markMetadataEdited(nextMeta);
    }
    if (this.baseCollisionSize) {
      nextMeta._baseCollisionSize = this.baseCollisionSize.map((v) =>
        round4(Math.max(0.01, Number(v) || 1))
      );
    }
    const base = nextMeta._baseCollisionSize || [1, 1, 1];
    const nextSize =
      this.type === 'none'
        ? [0, 0, 0]
        : this.size
        ? this.size.map((v) => round4(Math.max(0, Number(v) || 0)))
        : computeCollisionBoxSize(base, cur.transform.rotation, cur.transform.scale);

    worldState._patchObject(this.objectId, {
      collision: { type: this.type, size: nextSize },
      metadata: nextMeta,
    });
    worldState.emit('world:changed', {
      reason: 'update-collision',
      objectIds: [this.objectId],
    });
    return worldState.getObject(this.objectId);
  }

  undo(worldState) {
    if (!this._before) return;
    worldState._patchObject(this.objectId, {
      collision: this._before.collision,
      metadata: this._before.metadata,
    });
    worldState.emit('world:changed', {
      reason: 'undo-update-collision',
      objectIds: [this.objectId],
    });
  }
}

export class CreateTriggerCommand {
  constructor({
    name = null,
    zoneId = null,
    bounds = { min: [-2, 0, -2], max: [2, 3, 2] },
    onEnter = '',
    onExit = '',
    metadata = null,
  } = {}) {
    this.label = 'Create Trigger';
    this.name = name;
    this.zoneId = zoneId ?? null;
    this.bounds = deepClone(bounds);
    this.onEnter = String(onEnter ?? '');
    this.onExit = String(onExit ?? '');
    this.metadata = metadata ? deepClone(metadata) : {};
    this._snapshot = null;
  }

  execute(worldState) {
    const resolvedZoneId = this.zoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(resolvedZoneId)) {
      throw new Error(`Zone "${resolvedZoneId}" không tồn tại.`);
    }
    const bErrs = validateZoneBounds(this.bounds, 'Trigger');
    if (bErrs.length > 0) throw new Error(bErrs.join(' '));

    if (!this._snapshot) {
      this._snapshot = {
        triggerId: worldState.generateTriggerId(),
        name:
          typeof this.name === 'string' && this.name.trim()
            ? this.name.trim()
            : worldState.generateTriggerName(),
        zoneId: resolvedZoneId,
        bounds: deepClone(this.bounds),
        onEnter: this.onEnter,
        onExit: this.onExit,
        metadata: deepClone(this.metadata || {}),
      };
    }

    worldState._insertTrigger(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'create-trigger',
      triggerId: this._snapshot.triggerId,
    });
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._removeTriggerById(this._snapshot.triggerId);
    worldState.emit('world:changed', {
      reason: 'undo-create-trigger',
      triggerId: this._snapshot.triggerId,
    });
  }
}

export class UpdateTriggerCommand {
  constructor({ triggerId, patch }) {
    this.label = 'Update Trigger';
    this.triggerId = triggerId;
    this.after = deepClone(patch || {});
    this.before = null;
  }

  execute(worldState) {
    const cur = worldState.getTrigger(this.triggerId);
    if (!cur) throw new Error(`Trigger "${this.triggerId}" không tồn tại.`);
    if (this.after.bounds) {
      const bErrs = validateZoneBounds(this.after.bounds, `Trigger "${this.triggerId}"`);
      if (bErrs.length > 0) throw new Error(bErrs.join(' '));
    }
    if (this.after.zoneId !== undefined && !worldState.hasZone(this.after.zoneId)) {
      throw new Error(`Zone "${this.after.zoneId}" không tồn tại.`);
    }
    if (isAiObject(cur) && !cur.metadata.generatedBy.edited && this.after.metadata === undefined) {
      this.after.metadata = markMetadataEdited(cur.metadata);
    }
    if (!this.before) {
      this.before = {};
      for (const k of Object.keys(this.after)) {
        this.before[k] = deepClone(cur[k]);
      }
    }
    worldState._patchTrigger(this.triggerId, this.after);
    worldState.emit('world:changed', {
      reason: 'update-trigger',
      triggerId: this.triggerId,
    });
    return worldState.getTrigger(this.triggerId);
  }

  undo(worldState) {
    if (!this.before) return;
    worldState._patchTrigger(this.triggerId, this.before);
    worldState.emit('world:changed', {
      reason: 'undo-update-trigger',
      triggerId: this.triggerId,
    });
  }
}

export class DeleteTriggerCommand {
  constructor({ triggerId }) {
    this.label = 'Delete Trigger';
    this.triggerId = triggerId;
    this._snapshot = null;
  }

  execute(worldState) {
    const cur = worldState.getTrigger(this.triggerId);
    if (!cur) throw new Error(`Trigger "${this.triggerId}" không tồn tại.`);
    if (!this._snapshot) this._snapshot = cur;
    worldState._removeTriggerById(this.triggerId);
    worldState.emit('world:changed', {
      reason: 'delete-trigger',
      triggerId: this.triggerId,
    });
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._insertTrigger(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'undo-delete-trigger',
      triggerId: this._snapshot.triggerId,
    });
  }
}

export class CreateBuildingCommand extends CreateObjectCommand {
  constructor({
    name = null,
    floors = 1,
    tag = 'Building',
    zoneId = null,
    parentId = null,
    transform = null,
  } = {}) {
    super({
      type: 'building',
      name,
      zoneId,
      parentId,
      transform,
      metadata: {
        floors: Math.max(1, Number.parseInt(floors, 10) || 1),
        tag: typeof tag === 'string' && tag.trim() ? tag.trim() : 'Building',
      },
    });
  }
}

export class CreatePrefabCommand {
  constructor({ name = null, sourceIds = null, objectIds = null } = {}) {
    this.label = 'Create Prefab';
    this.name = name;
    this.sourceIds = Array.isArray(objectIds)
      ? [...new Set(objectIds)]
      : Array.isArray(sourceIds)
      ? [...new Set(sourceIds)]
      : [];
    this._snapshot = null;
  }

  execute(worldState) {
    if (!this._snapshot) {
      if (this.sourceIds.length === 0) {
        throw new Error('Chọn ít nhất 1 Object/Group/Building để tạo Prefab.');
      }
      const sourceSet = new Set(this.sourceIds);
      const topRoots = [];
      for (const id of this.sourceIds) {
        const obj = worldState.getObject(id);
        if (!obj) throw new Error(`Object "${id}" không tồn tại.`);
        let hasAnc = false;
        let cur = obj;
        while (cur && cur.parentId) {
          if (sourceSet.has(cur.parentId)) {
            hasAnc = true;
            break;
          }
          cur = worldState.getObject(cur.parentId);
        }
        if (!hasAnc) topRoots.push(obj);
      }

      const nodes = [];
      let localCounter = 1;
      const nextLocalId = () => `n_${localCounter++}`;

      const appendSubtree = (srcObj, parentLocalId, overrideTransform = null) => {
        const lid = nextLocalId();
        nodes.push({
          localId: lid,
          parentLocalId,
          type: isContainerType(srcObj.type) ? srcObj.type : 'object',
          name: srcObj.name,
          assetId: isContainerType(srcObj.type) ? null : srcObj.assetId,
          transform: deepClone(overrideTransform || srcObj.transform),
          collision: srcObj.collision ? deepClone(srcObj.collision) : null,
          metadata: deepClone(srcObj.metadata || {}),
        });
        for (const child of worldState.getChildren(srcObj.objectId)) {
          appendSubtree(child, lid, null);
        }
      };

      if (topRoots.length === 1) {
        const rootTf = deepClone(topRoots[0].transform);
        rootTf.position = [0, 0, 0];
        appendSubtree(topRoots[0], null, rootTf);
      } else {
        const syntheticRootId = nextLocalId();
        nodes.push({
          localId: syntheticRootId,
          parentLocalId: null,
          type: 'group',
          name: this.name?.trim() || 'PrefabRoot',
          assetId: null,
          transform: createDefaultTransform(),
          collision: { type: 'none', size: [0, 0, 0] },
          metadata: {},
        });
        for (const root of topRoots) {
          appendSubtree(root, syntheticRootId, null);
        }
      }

      this._snapshot = {
        prefabId: worldState.generatePrefabId(),
        name:
          typeof this.name === 'string' && this.name.trim()
            ? this.name.trim()
            : worldState.generatePrefabName(),
        nodes,
      };
    }

    worldState._insertPrefab(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'create-prefab',
      prefabId: this._snapshot.prefabId,
    });
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._removePrefabById(this._snapshot.prefabId);
    worldState.emit('world:changed', {
      reason: 'undo-create-prefab',
      prefabId: this._snapshot.prefabId,
    });
  }
}

export class InstantiatePrefabCommand {
  constructor({ prefabId, zoneId = null, position = [0, 0, 0] }) {
    this.label = 'Instantiate Prefab';
    this.prefabId = prefabId;
    this.zoneId = zoneId ?? null;
    this.position = [...position];
    this._createdObjects = null;
    this._rootId = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    const prefab = worldState.getPrefab(this.prefabId);
    if (!prefab) throw new Error(`Prefab "${this.prefabId}" không tồn tại.`);
    const resolvedZoneId = this.zoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(resolvedZoneId)) {
      throw new Error(`Zone "${resolvedZoneId}" không tồn tại.`);
    }

    if (!this._createdObjects) {
      this._prevSelection = worldState.getSelection();
      const idMap = new Map();
      for (const node of prefab.nodes) {
        idMap.set(node.localId, worldState.generateObjectId());
      }
      this._createdObjects = [];
      for (const node of prefab.nodes) {
        const objId = idMap.get(node.localId);
        const parentId = node.parentLocalId ? idMap.get(node.parentLocalId) ?? null : null;
        const tf = deepClone(node.transform || createDefaultTransform());
        if (parentId === null) {
          tf.position = [
            round4(Number(this.position[0]) || 0),
            round4(Number(this.position[1]) || 0),
            round4(Number(this.position[2]) || 0),
          ];
          this._rootId = objId;
        }
        const snap = {
          objectId: objId,
          type: isContainerType(node.type) ? node.type : 'object',
          name: node.name || worldState.generateObjectName(),
          assetId: isContainerType(node.type) ? null : node.assetId,
          zoneId: resolvedZoneId,
          parentId,
          materialRef: null,
          prefabRef: { prefabId: this.prefabId, nodeLocalId: node.localId },
          collision: node.collision
            ? deepClone(node.collision)
            : isContainerType(node.type)
            ? { type: 'none', size: [0, 0, 0] }
            : createDefaultCollision(
                computeCollisionBoxSize([1, 1, 1], tf.rotation, tf.scale)
              ),
          transform: tf,
          visible: true,
          metadata: deepClone(node.metadata || {}),
        };
        this._createdObjects.push(snap);
      }
    }

    return runWorldTransaction(worldState, () => {
      for (const obj of this._createdObjects) {
        worldState._insertObject(obj);
      }
      worldState.emit('world:changed', {
        reason: 'instantiate-prefab',
        objectIds: this._createdObjects.map((o) => o.objectId),
      });
      if (this._rootId) worldState.setSelection([this._rootId]);
      return deepClone(this._createdObjects);
    });
  }

  undo(worldState) {
    if (!this._createdObjects) return;
    const ids = new Set(this._createdObjects.map((o) => o.objectId));
    worldState._removeObjectsByIds(ids);
    worldState.emit('world:changed', {
      reason: 'undo-instantiate-prefab',
      objectIds: [...ids],
    });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class UpdatePrefabCommand {
  constructor({
    prefabId,
    name = undefined,
    nodes = undefined,
    mode = 'update-instances',
  }) {
    this.label = 'Update Prefab';
    this.prefabId = prefabId;
    this.name = name;
    this.nodes = nodes ? deepClone(nodes) : undefined;
    this.mode = mode === 'prefab-only' ? 'prefab-only' : 'update-instances';
    this._beforePrefab = null;
    this._afterPrefab = null;
    this._beforeWorld = null;
    this._afterWorld = null;
  }

  execute(worldState) {
    const cur = worldState.getPrefab(this.prefabId);
    if (!cur) throw new Error(`Prefab "${this.prefabId}" không tồn tại.`);

    if (!this._beforePrefab) {
      this._beforePrefab = deepClone(cur);
      this._afterPrefab = {
        prefabId: cur.prefabId,
        name:
          typeof this.name === 'string' && this.name.trim()
            ? this.name.trim()
            : cur.name,
        nodes: this.nodes ? deepClone(this.nodes) : deepClone(cur.nodes),
      };
    }

    if (this.mode === 'prefab-only') {
      worldState._patchPrefab(this.prefabId, {
        name: this._afterPrefab.name,
        nodes: this._afterPrefab.nodes,
      });
      worldState.emit('world:changed', {
        reason: 'update-prefab-only',
        prefabId: this.prefabId,
      });
      return worldState.getPrefab(this.prefabId);
    }

    if (this._afterWorld) {
      worldState.replaceWorldData(this._afterWorld, {
        reason: 'update-prefab-instances',
      });
      return worldState.getPrefab(this.prefabId);
    }

    this._beforeWorld = worldState.serializeWorld();

    return runWorldTransaction(worldState, () => {
      worldState._patchPrefab(this.prefabId, {
        name: this._afterPrefab.name,
        nodes: this._afterPrefab.nodes,
      });

      const allLinked = worldState.getObjectsByPrefab(this.prefabId);
      const linkedSet = new Set(allLinked.map((o) => o.objectId));
      const rootObjects = allLinked.filter(
        (o) => !o.parentId || !linkedSet.has(o.parentId)
      );
      const masterRootNode =
        this._afterPrefab.nodes.find((n) => !n.parentLocalId) ||
        this._afterPrefab.nodes[0];

      for (const rootObj of rootObjects) {
        const subtree = [rootObj, ...worldState.getDescendants(rootObj.objectId)].filter(
          (o) => o.prefabRef?.prefabId === this.prefabId
        );
        const byLocalId = new Map();
        for (const o of subtree) {
          if (o.prefabRef?.nodeLocalId) {
            byLocalId.set(o.prefabRef.nodeLocalId, o);
          }
        }
        const nextLocalIds = new Set(this._afterPrefab.nodes.map((n) => n.localId));
        const idMap = new Map();

        for (const node of this._afterPrefab.nodes) {
          const existing = byLocalId.get(node.localId);
          idMap.set(node.localId, existing ? existing.objectId : worldState.generateObjectId());
        }

        const toDeleteIds = new Set();
        for (const o of subtree) {
          const lid = o.prefabRef?.nodeLocalId;
          if (!lid || !nextLocalIds.has(lid)) {
            toDeleteIds.add(o.objectId);
          }
        }
        if (toDeleteIds.size > 0) {
          worldState._removeObjectsByIds(toDeleteIds);
        }

        for (const node of this._afterPrefab.nodes) {
          const existing = byLocalId.get(node.localId);
          const objId = idMap.get(node.localId);
          const isRootNode = node.localId === masterRootNode.localId;
          const parentId = isRootNode
            ? rootObj.parentId ?? null
            : idMap.get(node.parentLocalId) ?? rootObj.objectId;
          const preservedMaterialRef = existing ? existing.materialRef ?? null : null;
          const targetTf = isRootNode
            ? deepClone(rootObj.transform)
            : deepClone(node.transform || createDefaultTransform());

          const nextPayload = {
            objectId: objId,
            type: isContainerType(node.type) ? node.type : 'object',
            name: node.name || existing?.name || worldState.generateObjectName(),
            assetId: isContainerType(node.type) ? null : node.assetId,
            zoneId: rootObj.zoneId,
            parentId,
            materialRef: preservedMaterialRef,
            prefabRef: { prefabId: this.prefabId, nodeLocalId: node.localId },
            collision: node.collision
              ? deepClone(node.collision)
              : isContainerType(node.type)
              ? { type: 'none', size: [0, 0, 0] }
              : createDefaultCollision(
                  computeCollisionBoxSize([1, 1, 1], targetTf.rotation, targetTf.scale)
                ),
            transform: targetTf,
            visible: existing ? existing.visible : true,
            metadata: deepClone(node.metadata || {}),
          };

          if (existing) {
            worldState._patchObject(objId, nextPayload);
          } else {
            worldState._insertObject(nextPayload);
          }
        }
      }

      this._afterWorld = worldState.serializeWorld();
      worldState.emit('world:changed', {
        reason: 'update-prefab-instances',
        prefabId: this.prefabId,
      });
      return worldState.getPrefab(this.prefabId);
    });
  }

  undo(worldState) {
    if (this.mode === 'prefab-only') {
      if (!this._beforePrefab) return;
      worldState._patchPrefab(this.prefabId, {
        name: this._beforePrefab.name,
        nodes: this._beforePrefab.nodes,
      });
      worldState.emit('world:changed', {
        reason: 'undo-update-prefab-only',
        prefabId: this.prefabId,
      });
      return;
    }
    if (!this._beforeWorld) return;
    worldState.replaceWorldData(this._beforeWorld, {
      reason: 'undo-update-prefab-instances',
    });
  }
}

export class DeletePrefabCommand {
  constructor({ prefabId, mode = 'block' }) {
    this.label = 'Delete Prefab';
    this.prefabId = prefabId;
    this.mode = mode;
    this._snapshot = null;
    this._unpackedRefs = null;
  }

  execute(worldState) {
    const pf = worldState.getPrefab(this.prefabId);
    if (!pf) throw new Error(`Prefab "${this.prefabId}" không tồn tại.`);
    const linked = worldState.getObjectsByPrefab(this.prefabId);
    if (linked.length > 0 && this.mode === 'block') {
      throw new Error(
        `Prefab "${pf.name}" đang được ${linked.length} node sử dụng. Hãy chọn Unpack hoặc Cancel.`
      );
    }

    if (!this._snapshot) {
      this._snapshot = pf;
      this._unpackedRefs = linked.map((o) => ({
        objectId: o.objectId,
        prefabRef: deepClone(o.prefabRef),
      }));
    }

    return runWorldTransaction(worldState, () => {
      for (const rel of this._unpackedRefs) {
        worldState._patchObject(rel.objectId, { prefabRef: null });
      }
      worldState._removePrefabById(this.prefabId);
      worldState.emit('world:changed', {
        reason: 'delete-prefab',
        prefabId: this.prefabId,
      });
    });
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._insertPrefab(this._snapshot);
    for (const rel of this._unpackedRefs || []) {
      worldState._patchObject(rel.objectId, { prefabRef: rel.prefabRef });
    }
    worldState.emit('world:changed', {
      reason: 'undo-delete-prefab',
      prefabId: this.prefabId,
    });
  }
}

// ============================================================================
// PHASE 4C: Heightmap RLE & Terrain Brush + Snap to Terrain
// ============================================================================

export function encodeHeightmapRLE(floatArray) {
  if (!floatArray || floatArray.length === 0) return [];
  const runs = [];
  let prev = round4(Number(floatArray[0]) || 0);
  let count = 1;
  for (let i = 1; i < floatArray.length; i += 1) {
    const val = round4(Number(floatArray[i]) || 0);
    if (val === prev) {
      count += 1;
    } else {
      runs.push(count, prev);
      prev = val;
      count = 1;
    }
  }
  runs.push(count, prev);
  return runs;
}

export function decodeHeightmapRLE(runs, expectedLength = null) {
  const out = [];
  if (!Array.isArray(runs) || runs.length === 0) {
    if (Number.isInteger(expectedLength) && expectedLength > 0) {
      return new Array(expectedLength).fill(0);
    }
    return out;
  }
  if (Array.isArray(runs[0])) {
    for (const entry of runs) {
      const count = Math.max(0, Number.parseInt(entry[0], 10) || 0);
      const val = Number(entry[1]) || 0;
      for (let i = 0; i < count; i += 1) out.push(val);
    }
  } else {
    for (let i = 0; i < runs.length; i += 2) {
      const count = Math.max(0, Number.parseInt(runs[i], 10) || 0);
      const val = Number(runs[i + 1]) || 0;
      for (let k = 0; k < count; k += 1) out.push(val);
    }
  }
  if (Number.isInteger(expectedLength) && expectedLength > 0) {
    while (out.length < expectedLength) out.push(0);
    if (out.length > expectedLength) out.length = expectedLength;
  }
  return out;
}

export function sampleTerrainHeightAt(worldState, x, z, zoneId = null) {
  for (const tileSet of [...(worldState.getTerrainTileSets?.() || [])].reverse()) {
    const height = sampleTerrainTileSetHeight(tileSet, x, z);
    if (Number.isFinite(height)) return height;
  }
  const terrains = zoneId
    ? worldState.getTerrainsInZone(zoneId)
    : worldState.getTerrains();
  for (const ter of terrains) {
    const cx = ter.position?.[0] ?? ter.center?.[0] ?? 0;
    const baseY = ter.position?.[1] ?? 0;
    const cz = ter.position?.[2] ?? ter.center?.[1] ?? 0;
    const halfW = ter.width * 0.5;
    const halfD = ter.depth * 0.5;
    if (x < cx - halfW || x > cx + halfW || z < cz - halfD || z > cz + halfD) {
      continue;
    }
    const res = ter.resolution;
    const grid = decodeHeightmapRLE(ter.heights, res * res);
    const u = ((x - (cx - halfW)) / ter.width) * (res - 1);
    const v = ((z - (cz - halfD)) / ter.depth) * (res - 1);
    const x0 = Math.max(0, Math.min(res - 1, Math.floor(u)));
    const z0 = Math.max(0, Math.min(res - 1, Math.floor(v)));
    const x1 = Math.min(res - 1, x0 + 1);
    const z1 = Math.min(res - 1, z0 + 1);
    const fx = u - x0;
    const fz = v - z0;
    const h00 = grid[z0 * res + x0];
    const h10 = grid[z0 * res + x1];
    const h01 = grid[z1 * res + x0];
    const h11 = grid[z1 * res + x1];
    const h0 = h00 * (1 - fx) + h10 * fx;
    const h1 = h01 * (1 - fx) + h11 * fx;
    return round4(baseY + h0 * (1 - fz) + h1 * fz);
  }
  return null;
}

export class CreateTerrainCommand {
  constructor({
    name = null,
    zoneId = null,
    width = 100,
    depth = 100,
    resolution = 33,
    position = null,
    center = null,
    defaultHeight = 0,
  } = {}) {
    this.label = 'Create Terrain';
    this.name = name;
    this.zoneId = zoneId ?? null;
    this.width = Number(width);
    this.depth = Number(depth);
    this.resolution = Number.parseInt(resolution, 10);
    if (Array.isArray(position) && position.length === 3) {
      this.position = [
        round4(Number(position[0]) || 0),
        round4(Number(position[1]) || 0),
        round4(Number(position[2]) || 0),
      ];
    } else if (Array.isArray(center) && center.length >= 2) {
      this.position = [
        round4(Number(center[0]) || 0),
        0,
        round4(Number(center[1]) || 0),
      ];
    } else {
      this.position = [0, 0, 0];
    }
    this.defaultHeight = round4(Number(defaultHeight) || 0);
    this._snapshot = null;
  }

  execute(worldState) {
    const resolvedZoneId = this.zoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(resolvedZoneId)) {
      throw new Error(`Zone "${resolvedZoneId}" không tồn tại.`);
    }
    if (!Number.isFinite(this.width) || this.width <= 0 || !Number.isFinite(this.depth) || this.depth <= 0) {
      throw new Error('Terrain width và depth phải > 0.');
    }
    if (!Number.isInteger(this.resolution) || this.resolution < 2 || this.resolution > 257) {
      throw new Error('Terrain resolution phải từ 2 đến 257.');
    }
    if (!this._snapshot) {
      const total = this.resolution * this.resolution;
      this._snapshot = {
        terrainId: worldState.generateTerrainId(),
        name:
          typeof this.name === 'string' && this.name.trim()
            ? this.name.trim()
            : worldState.generateTerrainName(),
        zoneId: resolvedZoneId,
        width: round4(this.width),
        depth: round4(this.depth),
        resolution: this.resolution,
        position: [...this.position],
        heights: [total, this.defaultHeight],
      };
    }
    worldState._insertTerrain(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'create-terrain',
      terrainId: this._snapshot.terrainId,
    });
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._removeTerrainById(this._snapshot.terrainId);
    worldState.emit('world:changed', {
      reason: 'undo-create-terrain',
      terrainId: this._snapshot.terrainId,
    });
  }
}

export class DeleteTerrainCommand {
  constructor({ terrainId }) {
    this.label = 'Delete Terrain';
    this.terrainId = terrainId;
    this._snapshot = null;
  }

  execute(worldState) {
    const cur = worldState.getTerrain(this.terrainId);
    if (!cur) throw new Error(`Terrain "${this.terrainId}" không tồn tại.`);
    if (!this._snapshot) this._snapshot = cur;
    worldState._removeTerrainById(this.terrainId);
    worldState.emit('world:changed', {
      reason: 'delete-terrain',
      terrainId: this.terrainId,
    });
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._insertTerrain(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'undo-delete-terrain',
      terrainId: this._snapshot.terrainId,
    });
  }
}

export class TerrainBrushCommand {
  constructor({ terrainId, deltas, mode = 'raise' }) {
    this.label = `Terrain Brush (${mode})`;
    this.terrainId = terrainId;
    this.deltas = (deltas || []).map((d) => ({
      index: d.index,
      oldVal: round4(Number(d.oldVal) || 0),
      newVal: round4(Number(d.newVal) || 0),
    }));
  }

  execute(worldState) {
    const ter = worldState.getTerrain(this.terrainId);
    if (!ter) throw new Error(`Terrain "${this.terrainId}" không tồn tại.`);
    if (this.deltas.length === 0) return;
    const total = ter.resolution * ter.resolution;
    const grid = decodeHeightmapRLE(ter.heights, total);
    for (const d of this.deltas) {
      if (d.index >= 0 && d.index < total) {
        grid[d.index] = d.newVal;
      }
    }
    worldState._patchTerrain(this.terrainId, {
      heights: encodeHeightmapRLE(grid),
    });
    worldState.emit('world:changed', {
      reason: 'terrain-brush',
      terrainId: this.terrainId,
    });
  }

  undo(worldState) {
    const ter = worldState.getTerrain(this.terrainId);
    if (!ter) return;
    if (this.deltas.length === 0) return;
    const total = ter.resolution * ter.resolution;
    const grid = decodeHeightmapRLE(ter.heights, total);
    for (const d of this.deltas) {
      if (d.index >= 0 && d.index < total) {
        grid[d.index] = d.oldVal;
      }
    }
    worldState._patchTerrain(this.terrainId, {
      heights: encodeHeightmapRLE(grid),
    });
    worldState.emit('world:changed', {
      reason: 'undo-terrain-brush',
      terrainId: this.terrainId,
    });
  }
}

export class UpdateTerrainLayersCommand {
  constructor({ terrainId = null, terrainSetId = null, layers = [] } = {}) {
    this.label = 'Update Terrain Layers';
    this.terrainId = terrainId || null;
    this.terrainSetId = terrainSetId || null;
    this.rawLayers = Array.isArray(layers) ? deepClone(layers) : [];
    this._prevLayers = null;
    this._nextLayers = null;
  }

  execute(worldState) {
    if (this.rawLayers.length > MAX_TERRAIN_BLEND_LAYERS) {
      throw new Error(`Terrain vượt quá tối đa ${MAX_TERRAIN_BLEND_LAYERS} layer blend.`);
    }
    const isTileSet = Boolean(this.terrainSetId);
    const target = isTileSet
      ? worldState.getTerrainTileSet(this.terrainSetId)
      : worldState.getTerrain(this.terrainId);
    if (!target) {
      throw new Error(
        isTileSet
          ? `Terrain Tile Set "${this.terrainSetId}" không tồn tại.`
          : `Terrain "${this.terrainId}" không tồn tại.`
      );
    }

    if (this._prevLayers === null) {
      this._prevLayers = deepClone(Array.isArray(target.layers) ? target.layers : []);
    }

    const normalized = normalizeTerrainBlendLayers(this.rawLayers);
    for (const layer of normalized) {
      if (!layer.materialId) continue;
      const mat = worldState.getMaterial(layer.materialId);
      const matAsset = worldState.getAsset(layer.materialId);
      if (!mat && !(matAsset && matAsset.type === 'material')) {
        throw new Error(`Terrain layer "${layer.name}" tham chiếu Material không tồn tại: "${layer.materialId}".`);
      }
    }
    this._nextLayers = normalized;

    runWorldTransaction(worldState, () => {
      if (isTileSet) {
        worldState._patchTerrainTileSet(this.terrainSetId, { layers: deepClone(this._nextLayers) });
      } else {
        worldState._patchTerrain(this.terrainId, { layers: deepClone(this._nextLayers) });
      }
      worldState.emit('world:changed', {
        reason: 'terrain-layers',
        terrainId: this.terrainId,
        terrainSetId: this.terrainSetId,
      });
    });
    return deepClone(this._nextLayers);
  }

  undo(worldState) {
    if (this._prevLayers === null) return;
    runWorldTransaction(worldState, () => {
      if (this.terrainSetId) {
        worldState._patchTerrainTileSet(this.terrainSetId, { layers: deepClone(this._prevLayers) });
      } else if (this.terrainId) {
        worldState._patchTerrain(this.terrainId, { layers: deepClone(this._prevLayers) });
      }
      worldState.emit('world:changed', {
        reason: 'undo-terrain-layers',
        terrainId: this.terrainId,
        terrainSetId: this.terrainSetId,
      });
    });
  }
}

export class CreateTerrainTileSetCommand {
  constructor(options = {}) {
    this.label = 'Create World Terrain Tiles';
    this.options = deepClone(options);
    this._snapshot = null;
  }

  execute(worldState) {
    if (!worldState.isOpenWorld) throw new Error('Terrain Tiles require an Open World project.');
    if (!this._snapshot) {
      const settings = worldState.getWorldSettings();
      const size = settings.worldSize || [4096, 4096];
      const origin = settings.worldOrigin || [0, 0];
      this._snapshot = createTerrainTileSet({
        terrainSetId: worldState.generateTerrainTileSetId(),
        tileSize: settings.cellSize,
        worldBounds: {
          minX: origin[0] - size[0] / 2,
          maxX: origin[0] + size[0] / 2,
          minZ: origin[1] - size[1] / 2,
          maxZ: origin[1] + size[1] / 2,
        },
        seed: settings.worldSeed,
        ...this.options,
      });
    }
    const checked = validateTerrainTileSet(this._snapshot);
    if (!checked.valid) throw new Error(checked.errors.join(' '));
    worldState._insertTerrainTileSet(this._snapshot);
    worldState.emit('world:changed', { reason: 'create-terrain-tiles', terrainSetId: this._snapshot.terrainSetId });
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._removeTerrainTileSetById(this._snapshot.terrainSetId);
    worldState.emit('world:changed', { reason: 'undo-create-terrain-tiles', terrainSetId: this._snapshot.terrainSetId });
  }
}

export class TerrainTileBrushCommand {
  constructor({ terrainSetId, samples = [], mode = 'raise' }) {
    this.label = `Terrain Tile Brush (${mode})`;
    this.terrainSetId = terrainSetId;
    this.samples = deepClone(samples);
    this.mode = mode;
    this._changes = null;
    this._touchedTileKeys = [];
  }

  execute(worldState) {
    const current = worldState.getTerrainTileSet(this.terrainSetId);
    if (!current) throw new Error(`Terrain Tile Set "${this.terrainSetId}" does not exist.`);
    if (!this._changes) {
      const samples = this.samples.map((sample) => ({ ...sample, mode: sample.mode || this.mode }));
      const result = applyTerrainTileBrushStroke(current, samples);
      this._changes = result.changes;
      this._touchedTileKeys = result.touchedTileKeys;
      if (Object.keys(this._changes.after).length === 0) return;
      worldState._replaceTerrainTileSet(result.terrainTileSet, this._touchedTileKeys);
    } else {
      worldState._replaceTerrainTileSet(applyTerrainTileBrushChanges(current, this._changes, 'after'), this._touchedTileKeys);
    }
    worldState.emit('world:changed', { reason: 'terrain-tile-brush', terrainSetId: this.terrainSetId, tileKeys: this._touchedTileKeys });
  }

  undo(worldState) {
    if (!this._changes || Object.keys(this._changes.before).length === 0) return;
    const current = worldState.getTerrainTileSet(this.terrainSetId);
    if (!current) return;
    worldState._replaceTerrainTileSet(applyTerrainTileBrushChanges(current, this._changes, 'before'), this._touchedTileKeys);
    worldState.emit('world:changed', { reason: 'undo-terrain-tile-brush', terrainSetId: this.terrainSetId, tileKeys: this._touchedTileKeys });
  }
}

export class AddFoliageInstancesCommand {
  constructor({ instances = [], drawDistance = 1500, source = 'manual', label = 'Paint Foliage' } = {}) {
    this.label = label;
    this.instances = deepClone(instances);
    this.drawDistance = drawDistance;
    this.source = source;
    this._beforeGroups = new Map();
    this._afterGroups = new Map();
    this._createdGroupIds = new Set();
    this._executed = false;
  }

  execute(worldState) {
    if (!worldState.isOpenWorld) throw new Error('Foliage Instance Groups require an Open World project.');
    if (!this._executed) {
      if (worldState.getFoliageInstanceCount() + this.instances.length > worldState.getWorldSettings().foliageInstanceLimit) {
        throw new Error(`World foliage limit ${worldState.getWorldSettings().foliageInstanceLimit.toLocaleString()} would be exceeded.`);
      }
      const normalized = this.instances.map((instance) => ({
        ...instance,
        cellKey: instance.cellKey || getCellKey(instance.position[0], instance.position[2], worldState.getCellSize()),
        layerId: instance.layerId || worldState.getActiveLayerId(),
      }));
      const lockedLayer = normalized.find((instance) => worldState.isLayerLocked(instance.layerId));
      if (lockedLayer) throw new Error(`Layer "${lockedLayer.layerId}" is locked.`);
      const updated = appendInstancesToGroups(worldState._instanceGroups, normalized, {
        createGroupId: () => worldState.generateInstanceGroupId(),
        createInstanceId: () => worldState.generateInstanceId(),
        drawDistance: this.drawDistance,
        source: this.source,
      });
      const currentById = new Map(worldState._instanceGroups.map((group) => [group.groupId, group]));
      for (const group of updated) {
        if (currentById.get(group.groupId) === group) continue;
        const previous = currentById.get(group.groupId);
        if (previous) this._beforeGroups.set(group.groupId, serializeInstanceGroupForCommand(previous));
        else this._createdGroupIds.add(group.groupId);
        this._afterGroups.set(group.groupId, serializeInstanceGroupForCommand(group));
      }
      this._executed = true;
    }
    for (const groupId of this._createdGroupIds) {
      if (!worldState.hasInstanceGroup(groupId)) worldState._insertInstanceGroup(this._afterGroups.get(groupId));
    }
    for (const [groupId, group] of this._afterGroups) {
      if (!this._createdGroupIds.has(groupId)) worldState._replaceInstanceGroup(group);
    }
    const groupIds = [...this._afterGroups.keys()];
    worldState.emit('world:changed', { reason: 'paint-foliage', groupIds, instanceCount: this.instances.length });
    return { groupIds, instanceCount: this.instances.length };
  }

  undo(worldState) {
    for (const groupId of this._createdGroupIds) worldState._removeInstanceGroup(groupId);
    for (const [groupId, group] of this._beforeGroups) {
      if (worldState.hasInstanceGroup(groupId)) worldState._replaceInstanceGroup(group);
      else worldState._insertInstanceGroup(group);
    }
    worldState.emit('world:changed', { reason: 'undo-paint-foliage' });
  }
}

export class DeleteFoliageInstanceCommand {
  constructor({ groupId, instanceId }) {
    this.label = 'Erase Foliage Instance';
    this.groupId = groupId;
    this.instanceId = Number(instanceId);
    this._before = null;
    this._after = null;
  }

  execute(worldState) {
    const group = worldState._instanceGroups.find((entry) => entry.groupId === this.groupId);
    if (!group) throw new Error(`Instance Group "${this.groupId}" does not exist.`);
    if (worldState.isLayerLocked(group.layerId)) throw new Error(`Layer "${group.layerId}" is locked.`);
    if (!this._before) this._before = serializeInstanceGroupForCommand(group);
    const result = removeInstanceFromGroup(group, this.instanceId);
    if (!result.removed) throw new Error(`Instance ${this.instanceId} does not exist in group ${this.groupId}.`);
    this._after = result.group.count > 0 ? serializeInstanceGroupForCommand(result.group) : null;
    if (this._after) worldState._replaceInstanceGroup(this._after);
    else worldState._removeInstanceGroup(this.groupId);
    worldState.emit('world:changed', { reason: 'erase-foliage-instance', groupId: this.groupId, instanceId: this.instanceId });
  }

  undo(worldState) {
    if (this._before) {
      if (worldState.hasInstanceGroup(this.groupId)) worldState._replaceInstanceGroup(this._before);
      else worldState._insertInstanceGroup(this._before);
      worldState.emit('world:changed', { reason: 'undo-erase-foliage-instance', groupId: this.groupId, instanceId: this.instanceId });
    }
  }
}

export class DeleteFoliageInstancesCommand {
  constructor({ instances = [] } = {}) {
    this.label = 'Erase Foliage';
    this.instances = deepClone(instances);
    this._beforeGroups = new Map();
  }

  execute(worldState) {
    const changed = new Map();
    let removedCount = 0;
    for (const item of this.instances) {
      const group = changed.has(item.groupId)
        ? changed.get(item.groupId)
        : worldState._instanceGroups.find((entry) => entry.groupId === item.groupId);
      if (!group) continue;
      if (worldState.isLayerLocked(group.layerId)) throw new Error(`Layer "${group.layerId}" is locked.`);
      if (!this._beforeGroups.has(group.groupId)) this._beforeGroups.set(group.groupId, serializeInstanceGroupForCommand(group));
      const result = removeInstanceFromGroup(group, item.instanceId);
      if (result.removed) {
        removedCount += 1;
        changed.set(group.groupId, result.group.count > 0 ? result.group : null);
      }
    }
    for (const [groupId, group] of changed) {
      if (group) worldState._replaceInstanceGroup(serializeInstanceGroupForCommand(group));
      else worldState._removeInstanceGroup(groupId);
    }
    worldState.emit('world:changed', { reason: 'erase-foliage', removedCount, groupIds: [...changed.keys()] });
    return { removedCount, groupIds: [...changed.keys()] };
  }

  undo(worldState) {
    for (const [groupId, group] of this._beforeGroups) {
      if (worldState.hasInstanceGroup(groupId)) worldState._replaceInstanceGroup(group);
      else worldState._insertInstanceGroup(group);
    }
    worldState.emit('world:changed', { reason: 'undo-erase-foliage' });
  }
}

function serializeInstanceGroupForCommand(group) {
  return {
    groupId: group.groupId,
    cellKey: group.cellKey,
    assetId: group.assetId,
    layerId: group.layerId,
    drawDistance: group.drawDistance,
    windSway: Boolean(group.windSway),
    tintEnabled: Boolean(group.tintEnabled),
    count: group.count,
    source: group.source,
    transforms: Array.from(group.transforms),
    instanceIds: Array.from(group.instanceIds),
    provenance: group.provenance.map((entry) => entry ? deepClone(entry) : null),
  };
}

export class PromoteFoliageInstanceCommand {
  constructor({ groupId, instanceId }) {
    this.label = 'Promote Instance to Object';
    this.groupId = groupId;
    this.instanceId = Number(instanceId);
    this._beforeGroup = null;
    this._afterGroup = null;
    this._object = null;
  }

  execute(worldState) {
    const group = worldState._instanceGroups.find((entry) => entry.groupId === this.groupId);
    if (!group) throw new Error(`Instance Group "${this.groupId}" does not exist.`);
    if (worldState.isLayerLocked(group.layerId)) throw new Error(`Layer "${group.layerId}" is locked.`);
    if (!this._object) {
      this._beforeGroup = serializeInstanceGroupForCommand(group);
      const result = removeInstanceFromGroup(group, this.instanceId);
      if (!result.removed) throw new Error(`Instance ${this.instanceId} does not exist.`);
      this._afterGroup = result.group.count > 0 ? serializeInstanceGroupForCommand(result.group) : null;
      const [x, y, z, yaw, sx, sy, sz] = result.removed.transform;
      const generatedBy = result.removed.provenance;
      this._object = {
        objectId: worldState.generateObjectId(),
        type: 'object',
        name: worldState.generateObjectName(),
        assetId: group.assetId,
        zoneId: worldState.getActiveZoneId(),
        legacyZoneId: null,
        parentId: null,
        layerId: group.layerId,
        transform: { position: [x, y, z], rotation: [0, yaw * (180 / Math.PI), 0], scale: [sx, sy, sz] },
        visible: true,
        metadata: generatedBy ? { generatedBy: deepClone(generatedBy) } : {},
      };
    }
    if (this._afterGroup) worldState._replaceInstanceGroup(this._afterGroup);
    else worldState._removeInstanceGroup(this.groupId);
    if (!worldState.hasObject(this._object.objectId)) worldState._insertObject(this._object);
    worldState.emit('world:changed', { reason: 'promote-foliage-instance', groupId: this.groupId, instanceId: this.instanceId, objectId: this._object.objectId });
    return deepClone(this._object);
  }

  undo(worldState) {
    if (!this._beforeGroup || !this._object) return;
    worldState._removeObjectsByIds(new Set([this._object.objectId]));
    if (worldState.hasInstanceGroup(this.groupId)) worldState._replaceInstanceGroup(this._beforeGroup);
    else worldState._insertInstanceGroup(this._beforeGroup);
    worldState.emit('world:changed', { reason: 'undo-promote-foliage-instance' });
  }
}

export class DemoteObjectToFoliageCommand {
  constructor({ objectId, drawDistance = 1500 }) {
    this.label = 'Demote Object to Foliage Instance';
    this.objectId = objectId;
    this.drawDistance = drawDistance;
    this._object = null;
    this._groupId = null;
    this._instanceId = null;
    this._beforeGroup = null;
    this._afterGroup = null;
  }

  execute(worldState) {
    const object = worldState.getObject(this.objectId);
    if (!object) throw new Error(`Object "${this.objectId}" does not exist.`);
    if (object.type !== 'object' || !object.assetId || object.parentId || object.materialRef) {
      throw new Error('Only an unparented static Object without a material override can be demoted.');
    }
    if (!worldState.isOpenWorld) throw new Error('Demote to Foliage requires an Open World project.');
    if (worldState.isLayerLocked(object.layerId)) throw new Error(`Layer "${object.layerId}" is locked.`);
    if (!this._object) this._object = object;
    const cellKey = getCellKey(object.transform.position[0], object.transform.position[2], worldState.getCellSize());
    let group = worldState._instanceGroups.find((entry) => entry.cellKey === cellKey && entry.assetId === object.assetId && entry.layerId === object.layerId);
    if (!group) {
      this._groupId ||= worldState.generateInstanceGroupId();
      group = { groupId: this._groupId, cellKey, assetId: object.assetId, layerId: object.layerId, drawDistance: this.drawDistance, windSway: true, source: object.metadata?.generatedBy ? 'ai' : 'manual', count: 0, transforms: new Float32Array(), instanceIds: new Uint32Array(), provenance: [] };
    } else if (!this._beforeGroup) {
      this._groupId = group.groupId;
      this._beforeGroup = serializeInstanceGroupForCommand(group);
    }
    this._instanceId ||= worldState.generateInstanceId();
    const packed = [
      ...Array.from(group.transforms),
      object.transform.position[0], object.transform.position[1], object.transform.position[2],
      (object.transform.rotation[1] || 0) * (Math.PI / 180),
      ...object.transform.scale,
      0,
    ];
    const groupAfter = {
      ...group,
      count: group.count + 1,
      transforms: packed,
      instanceIds: [...Array.from(group.instanceIds), this._instanceId],
      provenance: [...group.provenance, object.metadata?.generatedBy ? deepClone(object.metadata.generatedBy) : null],
    };
    if (!this._afterGroup) this._afterGroup = serializeInstanceGroupForCommand(groupAfter);
    if (worldState.hasInstanceGroup(groupAfter.groupId)) worldState._replaceInstanceGroup(groupAfter);
    else worldState._insertInstanceGroup(groupAfter);
    worldState._removeObjectsByIds(new Set([this.objectId]));
    worldState.emit('world:changed', { reason: 'demote-object-to-foliage', objectId: this.objectId, groupId: groupAfter.groupId, instanceId: this._instanceId });
  }

  undo(worldState) {
    if (!this._object) return;
    if (this._beforeGroup) worldState._replaceInstanceGroup(this._beforeGroup);
    else worldState._removeInstanceGroup(this._groupId);
    if (!worldState.hasObject(this.objectId)) worldState._insertObject(this._object);
    worldState.emit('world:changed', { reason: 'undo-demote-object-to-foliage', objectId: this.objectId });
  }
}

export class ConvertLegacyTerrainToTilesCommand {
  constructor({ seed = 1, tileSize = null } = {}) {
    this.label = 'Convert Terrain to Tiles';
    this.seed = seed;
    this.tileSize = tileSize;
    this._sourceTerrains = null;
    this._tileSets = null;
  }

  execute(worldState) {
    if (!worldState.isOpenWorld) throw new Error('Convert Terrain to Tiles is available in Open World projects.');
    if (!this._sourceTerrains) {
      this._sourceTerrains = worldState.getTerrains();
      if (this._sourceTerrains.length === 0) throw new Error('There are no legacy heightmap terrains to convert.');
      const tileSize = this.tileSize || worldState.getCellSize();
      this._tileSets = this._sourceTerrains.map((terrain) => convertLegacyTerrainToTileSet(terrain, {
        tileSize,
        seed: this.seed,
        terrainSetId: worldState.generateTerrainTileSetId(),
      }).terrainTileSet);
      for (const tileSet of this._tileSets) {
        const validation = validateTerrainTileSet(tileSet);
        if (!validation.valid) throw new Error(validation.errors.join(' '));
        if (worldState.hasTerrainTileSet(tileSet.terrainSetId)) throw new Error(`Terrain Tile Set "${tileSet.terrainSetId}" already exists.`);
      }
    }
    const inserted = [];
    try {
      for (const tileSet of this._tileSets) {
        worldState._insertTerrainTileSet(tileSet);
        inserted.push(tileSet.terrainSetId);
      }
      for (const terrain of this._sourceTerrains) worldState._removeTerrainById(terrain.terrainId);
    } catch (error) {
      for (const id of inserted) worldState._removeTerrainTileSetById(id);
      for (const terrain of this._sourceTerrains) {
        if (!worldState.hasTerrain(terrain.terrainId)) worldState._insertTerrain(terrain);
      }
      throw error;
    }
    worldState.emit('world:changed', { reason: 'convert-terrain-to-tiles', terrainSetIds: this._tileSets.map((set) => set.terrainSetId) });
    return deepClone(this._tileSets);
  }

  undo(worldState) {
    for (const tileSet of this._tileSets || []) worldState._removeTerrainTileSetById(tileSet.terrainSetId);
    for (const terrain of this._sourceTerrains || []) {
      if (!worldState.hasTerrain(terrain.terrainId)) worldState._insertTerrain(terrain);
    }
    worldState.emit('world:changed', { reason: 'undo-convert-terrain-to-tiles' });
  }
}

export class SnapToTerrainCommand {
  constructor({ objectId = null, objectIds = null, yOffset = 0 }) {
    this.label = 'Snap to Terrain';
    this.targetIds = Array.isArray(objectIds)
      ? [...new Set(objectIds)]
      : objectId
      ? [objectId]
      : [];
    this.yOffset = Number(yOffset) || 0;
    this._changes = null;
  }

  execute(worldState) {
    if (this.targetIds.length === 0) {
      throw new Error('Chọn ít nhất 1 Object để Snap lên Terrain.');
    }
    if (!this._changes) {
      this._changes = [];
      for (const id of this.targetIds) {
        const obj = worldState.getObject(id);
        if (!obj) throw new Error(`Object "${id}" không tồn tại.`);
        const wm = getWorldMatrixForObject(worldState, id);
        const wx = wm[12];
        const wz = wm[14];
        const sampled =
          sampleTerrainHeightAt(worldState, wx, wz, obj.zoneId) ??
          sampleTerrainHeightAt(worldState, wx, wz, null);
        if (sampled === null) {
          throw new Error(
            `Không có Terrain nào phủ vị trí (${round4(wx)}, ${round4(wz)}) của "${obj.name}".`
          );
        }
        const targetWorldY = round4(sampled + this.yOffset);
        const parentWorldY = obj.parentId
          ? getWorldMatrixForObject(worldState, obj.parentId)[13]
          : 0;
        const nextLocalY = round4(targetWorldY - parentWorldY);
        const prevPos = [...obj.transform.position];
        const nextPos = [prevPos[0], nextLocalY, prevPos[2]];
        this._changes.push({
          objectId: id,
          prevTransform: deepClone(obj.transform),
          nextTransform: {
            ...deepClone(obj.transform),
            position: nextPos,
          },
          prevMetadata: isAiObject(obj) ? deepClone(obj.metadata || {}) : undefined,
          nextMetadata:
            isAiObject(obj) && !obj.metadata.generatedBy.edited
              ? markMetadataEdited(obj.metadata)
              : undefined,
        });
      }
    }

    for (const ch of this._changes) {
      const patch = { transform: ch.nextTransform };
      if (ch.nextMetadata) patch.metadata = ch.nextMetadata;
      worldState._patchObject(ch.objectId, patch);
    }
    worldState.emit('world:changed', {
      reason: 'snap-to-terrain',
      objectIds: this._changes.map((c) => c.objectId),
    });
  }

  undo(worldState) {
    if (!this._changes) return;
    for (const ch of this._changes) {
      const patch = { transform: ch.prevTransform };
      if (ch.prevMetadata !== undefined) patch.metadata = ch.prevMetadata;
      worldState._patchObject(ch.objectId, patch);
    }
    worldState.emit('world:changed', {
      reason: 'undo-snap-to-terrain',
      objectIds: this._changes.map((c) => c.objectId),
    });
  }
}

// ============================================================================
// PHASE 5: AI World Builder Transactional Commands
// ============================================================================

export class ApplyBuildPlanCommand {
  constructor({
    expandedPlan,
    prompt = '',
    mode = null,
    targetZoneId = null,
    replaceEdited = false,
    preserveEdited = false,
    simulateMidError = false,
  }) {
    this.label = 'Apply AI Build Plan';
    this.expandedPlan = deepClone(expandedPlan);
    this.prompt = String(prompt || '').trim();
    this.mode = mode || expandedPlan?.target?.mode || 'new_zone';
    this.targetZoneId = targetZoneId ?? expandedPlan?.target?.zoneId ?? null;
    this.replaceEdited = Boolean(replaceEdited);
    this.preserveEdited = Boolean(preserveEdited);
    this.simulateMidError = Boolean(simulateMidError);

    this._beforeWorld = null;
    this._beforeActiveZoneId = null;
    this._beforeSelection = null;
    this._afterWorld = null;
    this._afterActiveZoneId = null;
    this._resultSummary = null;
  }

  execute(worldState) {
    if (!this.expandedPlan || !this.expandedPlan.ok) {
      throw new Error('Build Plan chưa hợp lệ nên không thể Apply.');
    }

    if (this._afterWorld) {
      worldState.replaceWorldData(this._afterWorld, {
        activeZoneId: this._afterActiveZoneId,
        reason: 'apply-build-plan-redo',
      });
      return deepClone(this._resultSummary);
    }

    this._beforeWorld = worldState.serializeWorld();
    this._beforeActiveZoneId = worldState.getActiveZoneId();
    this._beforeSelection = worldState.getSelection();

    return runWorldTransaction(worldState, () => {
      const plan = this.expandedPlan.plan;
      const planId = worldState.generatePlanId();
      const promptId = worldState.generatePromptId();
      const seed = Number(this.expandedPlan.seed) || 12345;
      const provenanceMeta = {
        generatedBy: buildGeneratedByMeta({ planId, promptId, seed, edited: false }),
      };

      let resolvedZoneId = this.targetZoneId || worldState.getActiveZoneId();
      let createdZoneId = null;
      const isAreaMode = this.mode === 'add_to_area' || this.mode === 'replace_area';

      if (this.mode === 'new_zone') {
        const zoneId = worldState.generateZoneId();
        const zoneName = plan?.target?.zoneName || worldState.generateZoneName();
        const bounds = plan?.target?.bounds || { min: [-50, 0, -50], max: [50, 50, 50] };
        const bErrs = validateZoneBounds(bounds, 'AI New Zone');
        if (bErrs.length > 0) throw new Error(bErrs.join(' '));
        worldState._insertZone({
          zoneId,
          name: zoneName,
          bounds: deepClone(bounds),
          metadata: deepClone(provenanceMeta),
        });
        worldState.setActiveZoneId(zoneId);
        resolvedZoneId = zoneId;
        createdZoneId = zoneId;
      } else if (
        this.mode === 'whole_zone' ||
        this.mode === 'add_to_zone' ||
        this.mode === 'replace_zone' ||
        this.mode === 'selection_bounds' ||
        this.mode === 'around_camera'
      ) {
        if (!worldState.hasZone(resolvedZoneId)) {
          throw new Error(`Zone đích "${resolvedZoneId}" không tồn tại.`);
        }
        if (this.mode === 'replace_zone' || this.mode === 'whole_zone') {
          const targets = collectZoneReplaceTargets(worldState, resolvedZoneId, {
            includeEdited: this.replaceEdited,
          });
          if (targets.editedCount > 0 && !this.replaceEdited && !this.preserveEdited) {
            throw new Error(
              `Zone đang có ${targets.editedCount} AI Object đã chỉnh tay. Hãy xác nhận ghi đè để tiếp tục.`
            );
          }
          if (targets.removableObjectIds.length > 0) {
            worldState._removeObjectsByIds(new Set(targets.removableObjectIds));
          }
          for (const lid of targets.removableLightIds) worldState._removeLightById(lid);
          for (const sid of targets.removableSpawnIds) worldState._removeSpawnPointById(sid);
          for (const tid of targets.removableTriggerIds) worldState._removeTriggerById(tid);
        }
      } else if (isAreaMode) {
        if (!worldState.isOpenWorld) throw new Error('Target Area requires a schema v2 world.');
        const area = this.expandedPlan.target?.area;
        if (!area || !this.expandedPlan.target?.bounds) throw new Error('Target Area is missing its shape or bounds.');
        if (this.mode === 'replace_area') {
          const region = { regionId: 'ai_target', name: 'AI Target', shape: area.shape };
          const areaObjects = worldState.queryObjectsAABB(this.expandedPlan.target.bounds).filter((object) =>
            (!area.shape || pointInRegion(object.transform?.position, region)) &&
            isAiObject(object) && !worldState.isLayerLocked(object.layerId)
          );
          const edited = areaObjects.filter((object) => object.metadata?.generatedBy?.edited);
          if (edited.length && !this.replaceEdited && !this.preserveEdited) {
            throw new Error(`Target Area contains ${edited.length} edited AI object(s); confirmation is required.`);
          }
          const removable = areaObjects
            .filter((object) => this.replaceEdited || !object.metadata?.generatedBy?.edited)
            .map((object) => object.objectId);
          if (removable.length) worldState._removeObjectsByIds(new Set(removable));
          const foliageToRemove = [];
          for (const group of worldState._instanceGroups) {
            const transforms = group.transforms;
            for (let index = 0; index < group.count; index += 1) {
              const provenance = group.provenance[index];
              if (!provenance?.planId || provenance.edited) continue;
              const x = transforms[index * 8];
              const z = transforms[index * 8 + 2];
              if (x < this.expandedPlan.target.bounds.min[0] || x > this.expandedPlan.target.bounds.max[0] ||
                  z < this.expandedPlan.target.bounds.min[2] || z > this.expandedPlan.target.bounds.max[2]) continue;
              if (area.shape && !pointInRegion([x, 0, z], region)) continue;
              foliageToRemove.push({ groupId: group.groupId, instanceId: group.instanceIds[index] });
            }
          }
          if (foliageToRemove.length) new DeleteFoliageInstancesCommand({ instances: foliageToRemove }).execute(worldState);
        }
      }

      const createdObjectIds = [];
      const createdProceduralIds = [];
      const createdLightIds = [];
      const createdSpawnIds = [];
      const createdTriggerIds = [];
      const createdMaterialIds = [];
      const foliageInstances = [];
      let createdInstanceCount = 0;
      let createdInstanceGroupIds = [];
      let assignedMaterialCount = 0;
      const tempIdMap = new Map();
      const objRoleById = new Map();

      // Phase 5 Smart Generate: Apply environment, pending terrainEdits, and procedural objects
      if (this.expandedPlan.environment && !isAreaMode) {
        worldState._setEnvironment({
          ...deepClone(this.expandedPlan.environment),
          metadata: deepClone(provenanceMeta),
        });
      }

      for (const te of this.expandedPlan.terrainEdits || []) {
        const targetTerrain = worldState.getObject(te.targetObjectId);
        if (targetTerrain) {
          const nextEdits = [
            ...(Array.isArray(targetTerrain.edits) ? targetTerrain.edits : []),
            deepClone(te.edit),
          ];
          worldState._patchObject(targetTerrain.objectId, { edits: nextEdits });
        }
      }

      const proceduralToCreate = this.expandedPlan.proceduralObjects || [];
      for (const proc of proceduralToCreate) {
        const objectId = worldState.generateObjectId();
        const pos = Array.isArray(proc.position) ? proc.position : [0, 0, 0];
        const rot = Array.isArray(proc.rotation) ? proc.rotation : [0, 0, 0];
        const scale = Array.isArray(proc.scale) ? proc.scale : [1, 1, 1];
        const col =
          proc.type === 'primitive'
            ? createDefaultCollision(
                computeCollisionBoxSize(proc.generator?.params?.size || [1, 1, 1], rot, scale)
              )
            : { type: 'none', size: [0, 0, 0] };
        const snap = {
          objectId,
          type: proc.type,
          name: proc.name || worldState.generateObjectName(),
          assetId: null,
          zoneId: resolvedZoneId,
          parentId: null,
          materialRef: null,
          prefabRef: null,
          collision: col,
          transform: {
            position: [...pos],
            rotation: [...rot],
            scale: [...scale],
          },
          visible: true,
          generator: deepClone(proc.generator),
          ...(Array.isArray(proc.edits) && proc.edits.length > 0 ? { edits: deepClone(proc.edits) } : {}),
          metadata: {
            ...deepClone(provenanceMeta),
            ...(proc.snapped ? { snapped: true } : {}),
          },
        };
        worldState._insertObject(snap);
        createdObjectIds.push(objectId);
        createdProceduralIds.push(objectId);
      }

      const objectsToCreate = this.expandedPlan.objects || [];
      const halfIdx = Math.max(1, Math.floor(objectsToCreate.length / 2));

      for (let i = 0; i < objectsToCreate.length; i += 1) {
        const item = objectsToCreate[i];
        if (worldState.isOpenWorld && item.foliageCandidate && !item.parentTempId) {
          const position = [...item.position];
          const cellKey = getCellKey(position[0], position[2], worldState.getCellSize());
          foliageInstances.push({
            assetId: item.assetId,
            layerId: worldState.getActiveLayerId(),
            position,
            rotationY: (Number(item.rotation?.[1]) || 0) * (Math.PI / 180),
            scale: Array.isArray(item.scale) ? [...item.scale] : [1, 1, 1],
            cellKey,
            source: 'ai',
            generatedBy: {
              ...buildGeneratedByMeta({ planId, promptId, seed, edited: false }),
              source: 'ai',
              cellKey,
            },
          });
          if (this.simulateMidError && i + 1 >= halfIdx) {
            throw new Error('Simulated mid-transaction failure during ApplyBuildPlan');
          }
          continue;
        }
        const isContainer = item.type === 'building' || item.type === 'group';
        if (!isContainer && !worldState.hasAsset(item.assetId)) {
          throw new Error(`Asset "${item.assetId}" không tồn tại trong Asset Library.`);
        }
        const objectId = worldState.generateObjectId();
        if (item.tempId) {
          tempIdMap.set(item.tempId, objectId);
        }
        const parentId = item.parentTempId ? tempIdMap.get(item.parentTempId) || null : null;
        const pos = parentId && Array.isArray(item.localPosition) ? item.localPosition : item.position;
        const rot = parentId && Array.isArray(item.localRotation) ? item.localRotation : item.rotation;
        const scale = Array.isArray(item.scale) ? item.scale : [1, 1, 1];

        let snap;
        if (isContainer) {
          snap = {
            objectId,
            type: item.type,
            name: item.name || (item.type === 'building' ? worldState.generateBuildingName() : worldState.generateGroupName()),
            assetId: null,
            zoneId: resolvedZoneId,
            parentId,
            materialRef: null,
            prefabRef: null,
            collision: null,
            transform: {
              position: [...pos],
              rotation: [...rot],
              scale: [...scale],
            },
            visible: true,
            metadata: {
              ...deepClone(provenanceMeta),
              ...(item.snapped ? { snapped: true } : {}),
              ...(item.type === 'building'
                ? {
                    floors: Math.max(1, Number(item.floors) || 1),
                    tag: item.tag || 'Modular',
                  }
                : {}),
            },
          };
        } else {
          const asset = worldState.getAsset(item.assetId);
          const baseSize = item.assetSize || asset?.size || [1, 1, 1];
          snap = {
            objectId,
            type: 'object',
            name: item.name || worldState.generateObjectName(),
            assetId: item.assetId,
            zoneId: resolvedZoneId,
            parentId,
            materialRef: null,
            prefabRef: null,
            collision: createDefaultCollision(
              computeCollisionBoxSize(baseSize, rot, scale)
            ),
            transform: {
              position: [...pos],
              rotation: [...rot],
              scale: [...scale],
            },
            visible: true,
            metadata: {
              ...deepClone(provenanceMeta),
              ...(item.snapped ? { snapped: true } : {}),
            },
          };
        }
        worldState._insertObject(snap);
        createdObjectIds.push(objectId);
        if (!isContainer) {
          const a = worldState.getAsset(item.assetId);
          objRoleById.set(objectId, item.role || a?.role || null);
        }

        if (this.simulateMidError && i + 1 >= halfIdx) {
          throw new Error('Simulated mid-transaction failure during ApplyBuildPlan');
        }
      }

      if (foliageInstances.length > 0) {
        const result = new AddFoliageInstancesCommand({
          instances: foliageInstances,
          source: 'ai',
          label: 'AI Scatter Foliage',
        }).execute(worldState);
        createdInstanceCount = result.instanceCount;
        createdInstanceGroupIds = result.groupIds;
      }

      if (this.simulateMidError && objectsToCreate.length === 0) {
        throw new Error('Simulated mid-transaction failure during ApplyBuildPlan');
      }

      for (const l of this.expandedPlan.lights || []) {
        const lightId = worldState.generateLightId();
        worldState._insertLight({
          lightId,
          name: l.name || worldState.generateLightName(),
          kind: l.kind || 'directional',
          zoneId: resolvedZoneId,
          color: l.color || '#fff4d6',
          intensity: Number.isFinite(l.intensity) ? l.intensity : 1,
          position: [...(l.position || [10, 18, 12])],
          rotation: [...(l.rotation || [-45, 30, 0])],
          visible: true,
          metadata: deepClone(provenanceMeta),
        });
        createdLightIds.push(lightId);
      }

      for (const sp of this.expandedPlan.spawnPoints || []) {
        const spawnId = worldState.generateSpawnId();
        worldState._insertSpawnPoint({
          spawnId,
          name: sp.name || worldState.generateSpawnName(),
          zoneId: resolvedZoneId,
          position: [...(sp.position || [0, 0, 0])],
          rotation: [...(sp.rotation || [0, 0, 0])],
          tag: sp.tag || 'player',
          metadata: deepClone(provenanceMeta),
        });
        createdSpawnIds.push(spawnId);
      }

      for (const tr of this.expandedPlan.triggers || []) {
        const triggerId = worldState.generateTriggerId();
        worldState._insertTrigger({
          triggerId,
          name: tr.name || worldState.generateTriggerName(),
          zoneId: resolvedZoneId,
          bounds: deepClone(tr.bounds),
          onEnter: tr.onEnter || '',
          onExit: tr.onExit || '',
          metadata: deepClone(provenanceMeta),
        });
        createdTriggerIds.push(triggerId);
      }

      const createdSet = new Set(createdObjectIds);
      for (const mOp of this.expandedPlan.materialOps || []) {
        let resolvedMatId =
          mOp.materialId && worldState.hasMaterial(mOp.materialId) ? mOp.materialId : null;
        if (!resolvedMatId) {
          const existing = worldState
            .getMaterials()
            .find(
              (m) =>
                m.name.toLowerCase() === String(mOp.name || '').toLowerCase() &&
                m.color.toLowerCase() === String(mOp.color || '').toLowerCase()
            );
          if (existing) {
            resolvedMatId = existing.materialId;
          } else {
            resolvedMatId = worldState.generateMaterialId();
            worldState._insertMaterial({
              materialId: resolvedMatId,
              name: mOp.name || worldState.generateMaterialName(),
              color: mOp.color || '#94a3b8',
              roughness: Number.isFinite(mOp.roughness) ? mOp.roughness : 0.65,
              metalness: Number.isFinite(mOp.metalness) ? mOp.metalness : 0.08,
              metadata: deepClone(provenanceMeta),
            });
            createdMaterialIds.push(resolvedMatId);
          }
        }

        const hasTargets = Array.isArray(mOp.targets) && mOp.targets.length > 0;
        const hasSelector = Boolean(hasTargets || mOp.assetId || mOp.role || mOp.targetName);
        const candidates =
          (this.mode === 'add_to_area' || this.mode === 'replace_area')
            ? worldState.queryObjectsAABB(this.expandedPlan.target.bounds).filter((object) => {
                const area = this.expandedPlan.target.area;
                return !area?.shape || pointInRegion(object.transform?.position, {
                  regionId: 'ai_target', name: 'AI Target', shape: area.shape,
                });
              })
            : createdObjectIds.length > 0 && !hasTargets
            ? createdObjectIds.map((id) => worldState.getObject(id)).filter(Boolean)
            : worldState.getObjectsInZone(resolvedZoneId);

        const targetNameLow = mOp.targetName ? mOp.targetName.toLowerCase() : '';
        for (const obj of candidates) {
          if (
            !obj ||
            obj.type === 'building' ||
            obj.type === 'group' ||
            isProceduralObjType(obj.type)
          ) {
            continue;
          }
          if (!hasSelector && !createdSet.has(obj.objectId)) continue;
          if (
            hasTargets &&
            !mOp.targets.includes(obj.objectId) &&
            !mOp.targets.includes(obj.name) &&
            !mOp.targets.includes(obj.assetId)
          ) {
            continue;
          }
          if (mOp.assetId && obj.assetId !== mOp.assetId) continue;
          if (mOp.role) {
            const objRole = objRoleById.get(obj.objectId) || worldState.getAsset(obj.assetId)?.role;
            if (objRole !== mOp.role) continue;
          }
          if (targetNameLow) {
            const parentObj = obj.parentId ? worldState.getObject(obj.parentId) : null;
            const matchSelf = obj.name.toLowerCase().includes(targetNameLow);
            const matchParent = parentObj ? parentObj.name.toLowerCase().includes(targetNameLow) : false;
            if (!matchSelf && !matchParent) continue;
          }
          worldState._patchObject(obj.objectId, { materialRef: resolvedMatId });
          assignedMaterialCount += 1;
        }
      }

      const appliedExtent = this.expandedPlan.generatedExtent
        ? deepClone(this.expandedPlan.generatedExtent)
        : null;
      if (resolvedZoneId && !isAreaMode && worldState.hasZone(resolvedZoneId) && appliedExtent) {
        const curZone = worldState.getZone(resolvedZoneId);
        const curMeta = deepClone(curZone?.metadata || {});
        const prevExtent = curMeta.generatedExtent;
        const mergeExtent = (a, b) =>
          a && b && Array.isArray(a.min) && Array.isArray(a.max)
            ? {
                min: [
                  Math.min(a.min[0], b.min[0]),
                  Math.min(a.min[1], b.min[1]),
                  Math.min(a.min[2], b.min[2]),
                ],
                max: [
                  Math.max(a.max[0], b.max[0]),
                  Math.max(a.max[1], b.max[1]),
                  Math.max(a.max[2], b.max[2]),
                ],
              }
            : deepClone(b);
        const nextExtent =
          this.mode === 'whole_zone' || this.mode === 'replace_zone' || this.mode === 'new_zone'
            ? appliedExtent
            : mergeExtent(prevExtent, appliedExtent);
        worldState._patchZone(resolvedZoneId, {
          metadata: {
            ...curMeta,
            ...deepClone(provenanceMeta),
            generatedExtent: nextExtent,
            zoneBoundsAtGenerate: deepClone(curZone?.bounds || this.expandedPlan.zoneBoundsAtGenerate || this.expandedPlan.target?.bounds || null),
            lastGeneratedPlanId: planId,
            expansionPromptDismissedBounds: null,
          },
        });
      }

      worldState._appendPromptHistory({
        promptId,
        planId,
        prompt: this.prompt || this.expandedPlan.summary || 'AI Build Plan',
        summary: this.expandedPlan.summary || '',
        seed,
        mode: this.mode,
        zoneId: resolvedZoneId,
        generatedExtent: appliedExtent,
        zoneBoundsAtGenerate: deepClone(this.expandedPlan.zoneBoundsAtGenerate || this.expandedPlan.target?.bounds || null),
        createdObjectIds,
        createdInstanceGroupIds,
        createdInstanceCount,
        createdProceduralIds,
        createdLightIds,
        createdSpawnIds,
        createdTriggerIds,
        createdMaterialIds,
        environmentApplied: Boolean(this.expandedPlan.environment),
        objectCount: createdObjectIds.length,
        instanceCount: createdInstanceCount,
        createdAt: Date.now(),
      });

      this._afterWorld = worldState.serializeWorld();
      this._afterActiveZoneId = resolvedZoneId;
      this._resultSummary = {
        planId,
        promptId,
        seed,
        zoneId: resolvedZoneId,
        createdZoneId,
        generatedExtent: appliedExtent,
        createdObjectIds,
        createdInstanceGroupIds,
        createdInstanceCount,
        createdProceduralIds,
        createdLightIds,
        createdSpawnIds,
        createdTriggerIds,
        createdMaterialIds,
        assignedMaterialCount,
        environmentApplied: Boolean(this.expandedPlan.environment),
      };

      worldState.emit('world:changed', {
        reason: 'apply-build-plan',
        planId,
        zoneId: resolvedZoneId,
        objectIds: createdObjectIds,
      });
      if (createdZoneId) {
        worldState.emit('zone:active-changed', { zoneId: resolvedZoneId });
      }
      return deepClone(this._resultSummary);
    });
  }

  undo(worldState) {
    if (!this._beforeWorld) return;
    worldState.replaceWorldData(this._beforeWorld, {
      activeZoneId: this._beforeActiveZoneId,
      selection: this._beforeSelection || [],
      reason: 'undo-apply-build-plan',
    });
  }
}

export class ApplyZoneTileFillCommand {
  constructor({
    expandedTiles = [],
    prompt = '',
    mode = 'whole_zone',
    targetZoneId = null,
    seed = 12345,
    replaceEdited = false,
    preserveEdited = false,
    replaceExisting = true,
  } = {}) {
    this.label = 'Fill Zone (Tiled)';
    this.expandedTiles = Array.isArray(expandedTiles) ? expandedTiles : [];
    this.prompt = String(prompt || '').trim();
    this.mode = mode || 'whole_zone';
    this.targetZoneId = targetZoneId;
    this.seed = Number(seed) || 12345;
    this.replaceEdited = Boolean(replaceEdited);
    this.preserveEdited = Boolean(preserveEdited);
    this.replaceExisting = Boolean(replaceExisting);

    this._beforeWorld = null;
    this._beforeActiveZoneId = null;
    this._beforeSelection = null;
    this._afterWorld = null;
    this._afterActiveZoneId = null;
    this._resultSummary = null;

    this._planId = null;
    this._promptId = null;
    this._started = false;
    this._finalized = false;
    this._committedTiles = 0;
    this._createdObjectIds = [];
    this._createdProceduralIds = [];
    this._createdLightIds = [];
    this._createdSpawnIds = [];
    this._createdTriggerIds = [];
    this._createdMaterialIds = [];
    this._createdInstanceGroupIds = [];
    this._createdInstanceCount = 0;
    this._environmentApplied = false;
    this._mergedExtent = null;
  }

  _mergeExtent(a, b) {
    if (!a || !Array.isArray(a.min) || !Array.isArray(a.max)) return b ? deepClone(b) : null;
    if (!b || !Array.isArray(b.min) || !Array.isArray(b.max)) return deepClone(a);
    return {
      min: [
        Math.min(a.min[0], b.min[0]),
        Math.min(a.min[1], b.min[1]),
        Math.min(a.min[2], b.min[2]),
      ],
      max: [
        Math.max(a.max[0], b.max[0]),
        Math.max(a.max[1], b.max[1]),
        Math.max(a.max[2], b.max[2]),
      ],
    };
  }

  begin(worldState) {
    if (this._started) return;
    const zoneId = this.targetZoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(zoneId)) {
      throw new Error(`Zone đích "${zoneId}" không tồn tại.`);
    }
    this.targetZoneId = zoneId;
    this._beforeWorld = worldState.serializeWorld();
    this._beforeActiveZoneId = worldState.getActiveZoneId();
    this._beforeSelection = worldState.getSelection();
    this._planId = worldState.generatePlanId();
    this._promptId = worldState.generatePromptId();
    this._started = true;

    if (this.replaceExisting) {
      const targets = collectZoneReplaceTargets(worldState, zoneId, {
        includeEdited: this.replaceEdited,
      });
      if (targets.editedCount > 0 && !this.replaceEdited && !this.preserveEdited) {
        throw new Error(
          `Zone đang có ${targets.editedCount} AI Object đã chỉnh tay. Hãy xác nhận ghi đè để tiếp tục.`
        );
      }
      if (
        targets.removableObjectIds.length > 0 ||
        targets.removableLightIds.length > 0 ||
        targets.removableSpawnIds.length > 0 ||
        targets.removableTriggerIds.length > 0
      ) {
        runWorldTransaction(worldState, () => {
          if (targets.removableObjectIds.length > 0) {
            worldState._removeObjectsByIds(new Set(targets.removableObjectIds));
          }
          for (const lid of targets.removableLightIds) worldState._removeLightById(lid);
          for (const sid of targets.removableSpawnIds) worldState._removeSpawnPointById(sid);
          for (const tid of targets.removableTriggerIds) worldState._removeTriggerById(tid);
        });
      }
    }
  }

  commitTile(worldState, expandedPlan) {
    if (!this._started) this.begin(worldState);
    if (!expandedPlan || !expandedPlan.ok) return null;

    const resolvedZoneId = this.targetZoneId;
    const planId = this._planId;
    const promptId = this._promptId;
    const seed = Number(expandedPlan.seed) || this.seed;
    const provenanceMeta = {
      generatedBy: buildGeneratedByMeta({ planId, promptId, seed, edited: false }),
    };

    const tileCreatedObjectIds = [];
    const tileObjRoleById = new Map();
    const foliageInstances = [];

    runWorldTransaction(worldState, () => {
      if (expandedPlan.environment && !this._environmentApplied) {
        worldState._setEnvironment({
          ...deepClone(expandedPlan.environment),
          metadata: deepClone(provenanceMeta),
        });
        this._environmentApplied = true;
      }

      for (const proc of expandedPlan.proceduralObjects || []) {
        const objectId = worldState.generateObjectId();
        const pos = Array.isArray(proc.position) ? proc.position : [0, 0, 0];
        const rot = Array.isArray(proc.rotation) ? proc.rotation : [0, 0, 0];
        const scale = Array.isArray(proc.scale) ? proc.scale : [1, 1, 1];
        const col =
          proc.type === 'primitive'
            ? createDefaultCollision(
                computeCollisionBoxSize(proc.generator?.params?.size || [1, 1, 1], rot, scale)
              )
            : { type: 'none', size: [0, 0, 0] };
        worldState._insertObject({
          objectId,
          type: proc.type,
          name: proc.name || worldState.generateObjectName(),
          assetId: null,
          zoneId: resolvedZoneId,
          parentId: null,
          materialRef: null,
          prefabRef: null,
          collision: col,
          transform: { position: [...pos], rotation: [...rot], scale: [...scale] },
          visible: true,
          generator: deepClone(proc.generator),
          ...(Array.isArray(proc.edits) && proc.edits.length > 0 ? { edits: deepClone(proc.edits) } : {}),
          metadata: {
            ...deepClone(provenanceMeta),
            ...(proc.snapped ? { snapped: true } : {}),
          },
        });
        tileCreatedObjectIds.push(objectId);
        this._createdObjectIds.push(objectId);
        this._createdProceduralIds.push(objectId);
      }

      const tempIdMap = new Map();
      for (const item of expandedPlan.objects || []) {
        if (worldState.isOpenWorld && item.foliageCandidate && !item.parentTempId) {
          const position = [...item.position];
          const cellKey = getCellKey(position[0], position[2], worldState.getCellSize());
          foliageInstances.push({
            assetId: item.assetId,
            layerId: worldState.getActiveLayerId(),
            position,
            rotationY: (Number(item.rotation?.[1]) || 0) * (Math.PI / 180),
            scale: Array.isArray(item.scale) ? [...item.scale] : [1, 1, 1],
            cellKey,
            source: 'ai',
            generatedBy: {
              ...buildGeneratedByMeta({ planId, promptId, seed, edited: false }),
              source: 'ai',
              cellKey,
            },
          });
          continue;
        }
        const isContainer = item.type === 'building' || item.type === 'group';
        if (!isContainer && !worldState.hasAsset(item.assetId)) {
          continue;
        }
        const objectId = worldState.generateObjectId();
        if (item.tempId) tempIdMap.set(item.tempId, objectId);
        const parentId = item.parentTempId ? tempIdMap.get(item.parentTempId) || null : null;
        const pos = parentId && Array.isArray(item.localPosition) ? item.localPosition : item.position;
        const rot = parentId && Array.isArray(item.localRotation) ? item.localRotation : item.rotation;
        const scale = Array.isArray(item.scale) ? item.scale : [1, 1, 1];
        if (isContainer) {
          worldState._insertObject({
            objectId,
            type: item.type,
            name: item.name || (item.type === 'building' ? worldState.generateBuildingName() : worldState.generateGroupName()),
            assetId: null,
            zoneId: resolvedZoneId,
            parentId,
            materialRef: null,
            prefabRef: null,
            collision: null,
            transform: { position: [...pos], rotation: [...rot], scale: [...scale] },
            visible: true,
            metadata: {
              ...deepClone(provenanceMeta),
              ...(item.snapped ? { snapped: true } : {}),
            },
          });
        } else {
          const asset = worldState.getAsset(item.assetId);
          const baseSize = item.assetSize || asset?.size || [1, 1, 1];
          worldState._insertObject({
            objectId,
            type: 'object',
            name: item.name || worldState.generateObjectName(),
            assetId: item.assetId,
            zoneId: resolvedZoneId,
            parentId,
            materialRef: null,
            prefabRef: null,
            collision: createDefaultCollision(computeCollisionBoxSize(baseSize, rot, scale)),
            transform: { position: [...pos], rotation: [...rot], scale: [...scale] },
            visible: true,
            metadata: {
              ...deepClone(provenanceMeta),
              ...(item.snapped ? { snapped: true } : {}),
            },
          });
          tileObjRoleById.set(objectId, item.role || asset?.role || null);
        }
        tileCreatedObjectIds.push(objectId);
        this._createdObjectIds.push(objectId);
      }

      if (foliageInstances.length > 0) {
        const res = new AddFoliageInstancesCommand({
          instances: foliageInstances,
          source: 'ai',
          label: 'AI Tile Foliage',
        }).execute(worldState);
        this._createdInstanceCount += res.instanceCount;
        this._createdInstanceGroupIds.push(...res.groupIds);
      }

      for (const l of expandedPlan.lights || []) {
        const lightId = worldState.generateLightId();
        worldState._insertLight({
          lightId,
          name: l.name || worldState.generateLightName(),
          kind: l.kind || 'directional',
          zoneId: resolvedZoneId,
          color: l.color || '#fff4d6',
          intensity: Number.isFinite(l.intensity) ? l.intensity : 1,
          position: [...(l.position || [10, 18, 12])],
          rotation: [...(l.rotation || [-45, 30, 0])],
          visible: true,
          metadata: deepClone(provenanceMeta),
        });
        this._createdLightIds.push(lightId);
      }

      for (const sp of expandedPlan.spawnPoints || []) {
        const spawnId = worldState.generateSpawnId();
        worldState._insertSpawnPoint({
          spawnId,
          name: sp.name || worldState.generateSpawnName(),
          zoneId: resolvedZoneId,
          position: [...(sp.position || [0, 0, 0])],
          rotation: [...(sp.rotation || [0, 0, 0])],
          tag: sp.tag || 'player',
          metadata: deepClone(provenanceMeta),
        });
        this._createdSpawnIds.push(spawnId);
      }

      for (const tr of expandedPlan.triggers || []) {
        const triggerId = worldState.generateTriggerId();
        worldState._insertTrigger({
          triggerId,
          name: tr.name || worldState.generateTriggerName(),
          zoneId: resolvedZoneId,
          bounds: deepClone(tr.bounds),
          onEnter: tr.onEnter || '',
          onExit: tr.onExit || '',
          metadata: deepClone(provenanceMeta),
        });
        this._createdTriggerIds.push(triggerId);
      }

      const createdSet = new Set(tileCreatedObjectIds);
      for (const mOp of expandedPlan.materialOps || []) {
        let resolvedMatId = mOp.materialId && worldState.hasMaterial(mOp.materialId) ? mOp.materialId : null;
        if (!resolvedMatId) {
          resolvedMatId = worldState.generateMaterialId();
          worldState._insertMaterial({
            materialId: resolvedMatId,
            name: mOp.name || worldState.generateMaterialName(),
            color: mOp.color || '#94a3b8',
            roughness: Number.isFinite(mOp.roughness) ? mOp.roughness : 0.65,
            metalness: Number.isFinite(mOp.metalness) ? mOp.metalness : 0.08,
            metadata: deepClone(provenanceMeta),
          });
          this._createdMaterialIds.push(resolvedMatId);
        }
        for (const objId of createdSet) {
          const obj = worldState.getObject(objId);
          if (!obj || obj.type === 'building' || obj.type === 'group' || isProceduralObjType(obj.type)) continue;
          if (mOp.assetId && obj.assetId !== mOp.assetId) continue;
          if (mOp.role) {
            const r = tileObjRoleById.get(objId) || worldState.getAsset(obj.assetId)?.role;
            if (r !== mOp.role) continue;
          }
          worldState._patchObject(objId, { materialRef: resolvedMatId });
        }
      }

      if (expandedPlan.generatedExtent) {
        this._mergedExtent = this._mergeExtent(this._mergedExtent, expandedPlan.generatedExtent);
      }
      this._committedTiles += 1;
    });

    worldState.emit('world:changed', {
      reason: 'apply-zone-tile-progress',
      planId,
      zoneId: resolvedZoneId,
      objectIds: tileCreatedObjectIds,
    });
    return tileCreatedObjectIds.length;
  }

  finalize(worldState, { cancelled = false } = {}) {
    if (this._finalized) return deepClone(this._resultSummary);
    const resolvedZoneId = this.targetZoneId;
    runWorldTransaction(worldState, () => {
      if (resolvedZoneId && worldState.hasZone(resolvedZoneId)) {
        const curZone = worldState.getZone(resolvedZoneId);
        const curMeta = deepClone(curZone?.metadata || {});
        const prevExtent = this.replaceExisting && !cancelled ? null : curMeta.generatedExtent;
        const nextExtent = this._mergeExtent(prevExtent, this._mergedExtent);
        worldState._patchZone(resolvedZoneId, {
          metadata: {
            ...curMeta,
            generatedExtent: nextExtent,
            zoneBoundsAtGenerate: deepClone(curZone.bounds),
            lastGeneratedPlanId: this._planId,
            expansionPromptDismissedBounds: null,
          },
        });
      }

      worldState._appendPromptHistory({
        promptId: this._promptId,
        planId: this._planId,
        prompt: this.prompt || 'Tiled Zone Fill',
        summary: `Tiled Zone Fill (${this._committedTiles} tiles${cancelled ? ', cancelled' : ''})`,
        seed: this.seed,
        mode: this.mode,
        zoneId: resolvedZoneId,
        generatedExtent: deepClone(this._mergedExtent),
        zoneBoundsAtGenerate: deepClone(worldState.getZone(resolvedZoneId)?.bounds || null),
        createdObjectIds: [...this._createdObjectIds],
        createdInstanceGroupIds: [...this._createdInstanceGroupIds],
        createdInstanceCount: this._createdInstanceCount,
        createdProceduralIds: [...this._createdProceduralIds],
        createdLightIds: [...this._createdLightIds],
        createdSpawnIds: [...this._createdSpawnIds],
        createdTriggerIds: [...this._createdTriggerIds],
        createdMaterialIds: [...this._createdMaterialIds],
        environmentApplied: this._environmentApplied,
        objectCount: this._createdObjectIds.length,
        instanceCount: this._createdInstanceCount,
        createdAt: Date.now(),
      });
    });

    this._afterWorld = worldState.serializeWorld();
    this._afterActiveZoneId = resolvedZoneId;
    this._finalized = true;
    this._resultSummary = {
      planId: this._planId,
      promptId: this._promptId,
      seed: this.seed,
      zoneId: resolvedZoneId,
      committedTiles: this._committedTiles,
      cancelled,
      generatedExtent: deepClone(this._mergedExtent),
      createdObjectIds: [...this._createdObjectIds],
      createdProceduralIds: [...this._createdProceduralIds],
      createdInstanceCount: this._createdInstanceCount,
      objectCount: this._createdObjectIds.length,
    };

    worldState.emit('world:changed', {
      reason: 'apply-zone-tile-fill',
      planId: this._planId,
      zoneId: resolvedZoneId,
      objectIds: this._createdObjectIds,
    });
    return deepClone(this._resultSummary);
  }

  rollback(worldState) {
    if (!this._beforeWorld) return;
    worldState.replaceWorldData(this._beforeWorld, {
      activeZoneId: this._beforeActiveZoneId,
      selection: this._beforeSelection || [],
      reason: 'rollback-zone-tile-fill',
    });
  }

  execute(worldState) {
    if (this._afterWorld) {
      worldState.replaceWorldData(this._afterWorld, {
        activeZoneId: this._afterActiveZoneId,
        reason: 'redo-zone-tile-fill',
      });
      return deepClone(this._resultSummary);
    }
    this.begin(worldState);
    for (const tilePlan of this.expandedTiles) {
      this.commitTile(worldState, tilePlan);
    }
    return this.finalize(worldState);
  }

  undo(worldState) {
    if (!this._beforeWorld) return;
    worldState.replaceWorldData(this._beforeWorld, {
      activeZoneId: this._beforeActiveZoneId,
      selection: this._beforeSelection || [],
      reason: 'undo-zone-tile-fill',
    });
  }
}

export class ApplyWorldBlueprintCommand {
  constructor({ blueprint } = {}) {
    this.label = 'Apply World Blueprint';
    this.blueprint = deepClone(blueprint);
    this.beforeWorld = null;
    this.afterWorld = null;
    this.beforeActiveZoneId = null;
    this.beforeSelection = null;
    this.summary = null;
  }

  execute(worldState) {
    if (!worldState.isOpenWorld) throw new Error('WorldBlueprint requires an Open World project.');
    if (!this.blueprint) throw new Error('WorldBlueprint is missing.');
    if (this.afterWorld) {
      worldState.replaceWorldData(this.afterWorld, {
        activeZoneId: this.beforeActiveZoneId,
        selection: this.beforeSelection,
        reason: 'redo-world-blueprint',
      });
      return deepClone(this.summary);
    }

    this.beforeWorld = worldState.serializeWorld();
    this.beforeActiveZoneId = worldState.getActiveZoneId();
    this.beforeSelection = worldState.getSelection();
    return runWorldTransaction(worldState, () => {
      const validation = validateWorldBlueprint(this.blueprint, { worldSettings: worldState.getWorldSettings() });
      if (!validation.valid) throw new Error(validation.errors.join('; '));
      const blueprint = validation.blueprint;
      for (const region of worldState.getRegions().filter((item) => item.metadata?.worldBlueprintId)) {
        worldState._removeRegionById(region.regionId);
      }
      for (const set of worldState.getTerrainTileSets().filter((item) => item.worldBlueprintId)) {
        worldState._removeTerrainTileSetById(set.terrainSetId);
      }
      worldState.updateWorldSettings({ worldSeed: blueprint.worldSeed });
      worldState._setWorldBlueprint(blueprint);

      const usedRegionIds = new Set(worldState.getRegions().map((region) => region.regionId));
      const regionIds = [];
      for (const [index, source] of blueprint.regions.entries()) {
        const baseId = `reg_bp_${blueprint.worldSeed.toString(16)}_${String(index + 1).padStart(2, '0')}`;
        let regionId = baseId;
        let suffix = 1;
        while (usedRegionIds.has(regionId)) regionId = `${baseId}_${suffix++}`;
        usedRegionIds.add(regionId);
        worldState._insertRegion({
          regionId,
          name: source.name,
          shape: { type: 'polygon', points: deepClone(source.polygon) },
          priority: source.priority,
          biome: source.biome,
          overrides: {},
          gameplay: {},
          blend: source.blend,
          metadata: { worldBlueprintId: blueprint.blueprintId },
        });
        regionIds.push(regionId);
      }

      let terrainSetId = null;
      if (worldState.getTerrainTileSets().length === 0) {
        const settings = worldState.getWorldSettings();
        const origin = settings.worldOrigin || [0, 0];
        const size = settings.worldSize || [4096, 4096];
        const biomeElevation = { ocean: 8, plains: 16, wetlands: 14, desert: 20, urban: 12, forest: 28, snow: 38, hills: 48, mountains: 86 };
        const biomeCounts = new Map();
        for (const row of blueprint.grid.cells) for (const biome of row) biomeCounts.set(biome, (biomeCounts.get(biome) || 0) + 1);
        const total = [...biomeCounts.values()].reduce((sum, count) => sum + count, 0) || 1;
        const heightScale = [...biomeCounts].reduce((sum, [biome, count]) => sum + (biomeElevation[biome] || 20) * count, 0) / total;
        const dominantBiome = [...biomeCounts].sort((a, b) => b[1] - a[1])[0]?.[0] || 'plains';
        const set = {
          ...createTerrainTileSet({
          terrainSetId: worldState.generateTerrainTileSetId(),
          name: `${blueprint.name} Terrain`,
          tileSize: settings.cellSize,
          origin,
          worldBounds: {
            minX: origin[0] - size[0] / 2,
            maxX: origin[0] + size[0] / 2,
            minZ: origin[1] - size[1] / 2,
            maxZ: origin[1] + size[1] / 2,
          },
          seed: blueprint.worldSeed,
          heightScale,
          noise: { frequency: 0.00065, octaves: 3, persistence: 0.56, lacunarity: 2 },
          palette: dominantBiome,
          }),
          worldBlueprintId: blueprint.blueprintId,
        };
        const terrainValidation = validateTerrainTileSet(set);
        if (!terrainValidation.valid) throw new Error(terrainValidation.errors.join('; '));
        worldState._insertTerrainTileSet(set);
        terrainSetId = set.terrainSetId;
      }
      this.summary = {
        blueprintId: blueprint.blueprintId,
        cellCount: blueprint.grid.cols * blueprint.grid.rows,
        settlementCount: blueprint.settlements.length,
        roadCount: blueprint.roads.length,
        riverCount: blueprint.rivers.length,
        regionIds,
        terrainSetId,
      };
      this.afterWorld = worldState.serializeWorld();
      return deepClone(this.summary);
    });
  }

  undo(worldState) {
    if (!this.beforeWorld) return;
    worldState.replaceWorldData(this.beforeWorld, {
      activeZoneId: this.beforeActiveZoneId,
      selection: this.beforeSelection,
      reason: 'undo-world-blueprint',
    });
  }
}

export class ApplyWorldBlueprintCellBatchCommand {
  constructor({ entries = [], prompt = '', simulateMidError = false } = {}) {
    this.label = 'Generate World Cells';
    this.entries = deepClone(entries);
    this.prompt = String(prompt || '');
    this.simulateMidError = Boolean(simulateMidError);
    this.beforeWorld = null;
    this.afterWorld = null;
    this.beforeActiveZoneId = null;
    this.beforeSelection = null;
    this.summary = null;
  }

  execute(worldState) {
    if (!worldState.isOpenWorld) throw new Error('Cell generation requires an Open World project.');
    if (!Array.isArray(this.entries) || this.entries.length < 1 || this.entries.length > 4) {
      throw new Error('A Cell generation batch must contain between 1 and 4 Cells.');
    }
    const cellKeys = this.entries.map((entry) => entry?.job?.cellKey);
    if (cellKeys.some((key) => typeof key !== 'string') || new Set(cellKeys).size !== cellKeys.length) {
      throw new Error('A Cell batch must have one valid plan per unique Cell.');
    }
    const objectCount = this.entries.reduce((sum, entry) => sum + (Number(entry?.expandedPlan?.stats?.objectCount ?? entry?.objectCount) || 0), 0);
    if (objectCount > 2000) throw new Error(`A Cell batch cannot exceed 2,000 Objects (received ${objectCount}).`);
    const invalidEntry = this.entries.find((entry) => !entry?.expandedPlan?.ok || !entry?.expandedPlan?.target?.bounds || !entry?.expandedPlan?.target?.area);
    if (invalidEntry) throw new Error(`Cell ${invalidEntry?.job?.cellKey || '?'} is missing a validated, bounded Build Plan.`);
    if (worldState.isLayerLocked(worldState.getActiveLayerId())) {
      throw new Error(`Layer "${worldState.getActiveLayerId()}" is locked.`);
    }
    if (this.afterWorld) {
      worldState.replaceWorldData(this.afterWorld, {
        activeZoneId: this.beforeActiveZoneId,
        selection: this.beforeSelection,
        reason: 'redo-world-blueprint-cells',
      });
      return deepClone(this.summary);
    }

    this.beforeWorld = worldState.serializeWorld();
    this.beforeActiveZoneId = worldState.getActiveZoneId();
    this.beforeSelection = worldState.getSelection();
    try {
      this.summary = runWorldTransaction(worldState, () => {
        const summaries = [];
        for (const [index, entry] of this.entries.entries()) {
          const cellCommand = new ApplyBuildPlanCommand({
            expandedPlan: entry.expandedPlan,
            prompt: this.prompt,
            mode: 'add_to_area',
            targetZoneId: null,
          });
          summaries.push(cellCommand.execute(worldState));
          if (this.simulateMidError && index === Math.floor(this.entries.length / 2)) {
            throw new Error('Simulated Cell batch failure.');
          }
        }
        return {
          cellKeys,
          objectCount,
          planIds: summaries.map((summary) => summary.planId),
          createdObjectIds: summaries.flatMap((summary) => summary.createdObjectIds || []),
          createdInstanceCount: summaries.reduce((sum, summary) => sum + (summary.createdInstanceCount || 0), 0),
        };
      });
      this.afterWorld = worldState.serializeWorld();
      return deepClone(this.summary);
    } catch (error) {
      worldState.replaceWorldData(this.beforeWorld, {
        activeZoneId: this.beforeActiveZoneId,
        selection: this.beforeSelection,
        reason: 'rollback-world-blueprint-cells',
      });
      throw error;
    }
  }

  undo(worldState) {
    if (!this.beforeWorld) return;
    worldState.replaceWorldData(this.beforeWorld, {
      activeZoneId: this.beforeActiveZoneId,
      selection: this.beforeSelection,
      reason: 'undo-world-blueprint-cells',
    });
  }
}

export class DeleteBuildPlanObjectsCommand {
  constructor({ planId, removeHistoryEntry = false }) {
    this.label = 'Delete AI Build Plan Objects';
    this.planId = planId;
    this.removeHistoryEntry = Boolean(removeHistoryEntry);
    this._beforeWorld = null;
    this._beforeActiveZoneId = null;
    this._beforeSelection = null;
  }

  execute(worldState) {
    this._beforeWorld = worldState.serializeWorld();
    this._beforeActiveZoneId = worldState.getActiveZoneId();
    this._beforeSelection = worldState.getSelection();

    return runWorldTransaction(worldState, () => {
      const objIds = new Set(
        worldState
          .getObjects()
          .filter((o) => o.metadata?.generatedBy?.planId === this.planId)
          .map((o) => o.objectId)
      );
      if (objIds.size > 0) {
        worldState._removeObjectsByIds(objIds);
      }
      for (const l of worldState.getLights()) {
        if (l.metadata?.generatedBy?.planId === this.planId) {
          worldState._removeLightById(l.lightId);
        }
      }
      const generatedInstanceIds = [];
      for (const group of worldState._instanceGroups) {
        for (let index = 0; index < group.count; index += 1) {
          if (group.provenance[index]?.planId === this.planId) {
            generatedInstanceIds.push({ groupId: group.groupId, instanceId: group.instanceIds[index] });
          }
        }
      }
      if (generatedInstanceIds.length) new DeleteFoliageInstancesCommand({ instances: generatedInstanceIds }).execute(worldState);
      for (const s of worldState.getSpawnPoints()) {
        if (s.metadata?.generatedBy?.planId === this.planId) {
          worldState._removeSpawnPointById(s.spawnId);
        }
      }
      for (const t of worldState.getTriggers()) {
        if (t.metadata?.generatedBy?.planId === this.planId) {
          worldState._removeTriggerById(t.triggerId);
        }
      }
      const env = worldState.getEnvironment ? worldState.getEnvironment() : null;
      if (env?.metadata?.generatedBy?.planId === this.planId) {
        worldState._setEnvironment(null);
      }
      if (this.removeHistoryEntry) {
        worldState._setPromptHistory(
          worldState.getPromptHistory().filter((h) => h.planId !== this.planId)
        );
      }
      worldState.emit('world:changed', {
        reason: 'delete-ai-plan',
        planId: this.planId,
        objectIds: [...objIds],
      });
      return objIds.size;
    });
  }

  undo(worldState) {
    if (!this._beforeWorld) return;
    worldState.replaceWorldData(this._beforeWorld, {
      activeZoneId: this._beforeActiveZoneId,
      selection: this._beforeSelection || [],
      reason: 'undo-delete-ai-plan',
    });
  }
}

// ============================================================================
// PHASE 5 SMART GENERATE COMMANDS
// ============================================================================

export class CreateProceduralObjectCommand {
  constructor({
    generatorType,
    params = {},
    seed = null,
    name = null,
    zoneId = null,
    transform = null,
    metadata = null,
  }) {
    this.label = `Quick Add ${String(generatorType || 'Procedural')}`;
    this.generatorType = String(generatorType || 'ground').trim().toLowerCase();
    this.params = deepClone(params || {});
    this.seed = seed ?? 12345;
    this.name = name;
    this.zoneId = zoneId ?? null;
    this.transform = transform ? deepClone(transform) : null;
    this.metadata = metadata ? deepClone(metadata) : {};
    this._snapshot = null;
    this._prevSelection = null;
  }

  execute(worldState) {
    if (!PROCEDURAL_OBJECT_TYPES.includes(this.generatorType)) {
      throw new Error(`Procedural generator "${this.generatorType}" không được hỗ trợ cho Object.`);
    }
    const targetZoneId = this.zoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(targetZoneId)) {
      throw new Error(`Zone "${targetZoneId}" không tồn tại.`);
    }

    if (!this._snapshot) {
      const zone = worldState.getZone(targetZoneId);
      const zoneW = Math.max(16, (zone.bounds.max[0] - zone.bounds.min[0]));
      const zoneD = Math.max(16, (zone.bounds.max[2] - zone.bounds.min[2]));
      const zoneCx = (zone.bounds.min[0] + zone.bounds.max[0]) * 0.5;
      const zoneCz = (zone.bounds.min[2] + zone.bounds.max[2]) * 0.5;

      const defaultsOverride = { ...this.params };
      if ((this.generatorType === 'ground' || this.generatorType === 'terrain') && !defaultsOverride.size) {
        defaultsOverride.size = [zoneW, zoneD];
      }
      if ((this.generatorType === 'ground' || this.generatorType === 'terrain' || this.generatorType === 'water') && !defaultsOverride.center) {
        defaultsOverride.center = [zoneCx, zoneCz];
      }

      const genSpec = getDefaultGeneratorParams(this.generatorType, defaultsOverride, this.seed);
      const objectId = worldState.generateObjectId();
      const labelMap = {
        ground: 'Ground',
        terrain: 'Terrain',
        water: 'Water',
        path: 'Path',
        primitive: 'Primitive',
      };
      const defaultName = `${labelMap[this.generatorType] || 'Procedural'}_${objectId.replace('obj_', '')}`;
      const tf = this.transform
        ? deepClone(this.transform)
        : this.generatorType === 'primitive'
        ? {
            position: [...(genSpec.params.position || [0, 0, 0])],
            rotation: [...(genSpec.params.rotation || [0, 0, 0])],
            scale: [1, 1, 1],
          }
        : createDefaultTransform();

      const col =
        this.generatorType === 'primitive'
          ? createDefaultCollision(
              computeCollisionBoxSize(genSpec.params.size || [1, 1, 1], tf.rotation, tf.scale)
            )
          : { type: 'none', size: [0, 0, 0] };

      this._snapshot = {
        objectId,
        type: this.generatorType,
        name:
          typeof this.name === 'string' && this.name.trim()
            ? this.name.trim()
            : defaultName,
        assetId: null,
        zoneId: targetZoneId,
        parentId: null,
        materialRef: null,
        prefabRef: null,
        collision: col,
        transform: tf,
        visible: true,
        generator: genSpec,
        metadata: deepClone(this.metadata || {}),
      };
    }

    this._prevSelection = worldState.getSelection();
    worldState._insertObject(this._snapshot);
    worldState.emit('world:changed', {
      reason: 'create-procedural',
      objectIds: [this._snapshot.objectId],
    });
    worldState.setSelection([this._snapshot.objectId]);
    return deepClone(this._snapshot);
  }

  undo(worldState) {
    if (!this._snapshot) return;
    worldState._removeObjectsByIds(new Set([this._snapshot.objectId]));
    worldState.emit('world:changed', {
      reason: 'undo-create-procedural',
      objectIds: [this._snapshot.objectId],
    });
    worldState.setSelection(this._prevSelection || []);
  }
}

export class UpdateProceduralParamsCommand {
  constructor({
    objectId,
    paramsPatch = null,
    seed = undefined,
    edits = undefined,
    resetToDefaults = false,
    label = 'Update Procedural Params',
  }) {
    this.label = label;
    this.objectId = objectId;
    this.paramsPatch = paramsPatch ? deepClone(paramsPatch) : null;
    this.seed = seed;
    this.edits = edits;
    this.resetToDefaults = Boolean(resetToDefaults);
    this._before = null;
    this._after = null;
  }

  execute(worldState) {
    const cur = worldState.getObject(this.objectId);
    if (!cur || !cur.generator) {
      throw new Error(`Procedural object "${this.objectId}" không tồn tại.`);
    }

    if (!this._before) {
      this._before = {
        generator: deepClone(cur.generator),
        edits: Array.isArray(cur.edits) ? deepClone(cur.edits) : [],
        transform: deepClone(cur.transform),
        collision: cur.collision ? deepClone(cur.collision) : null,
        metadata: deepClone(cur.metadata || {}),
      };

      let nextGenerator;
      if (this.resetToDefaults) {
        const prevCenter = cur.generator.params?.center;
        const prevSize = cur.generator.params?.size;
        const overrides = {};
        if (Array.isArray(prevCenter)) overrides.center = prevCenter;
        if (Array.isArray(prevSize) && (cur.type === 'ground' || cur.type === 'terrain')) {
          overrides.size = prevSize;
        }
        nextGenerator = getDefaultGeneratorParams(
          cur.generator.type,
          overrides,
          this.seed ?? cur.generator.seed ?? 12345
        );
      } else {
        const mergedParams = {
          ...deepClone(cur.generator.params || {}),
          ...(this.paramsPatch || {}),
        };
        if (
          this.paramsPatch?.noise &&
          typeof this.paramsPatch.noise === 'object' &&
          cur.generator.params?.noise
        ) {
          mergedParams.noise = {
            ...cur.generator.params.noise,
            ...this.paramsPatch.noise,
          };
        }
        const nextSeed =
          this.seed !== undefined
            ? Number(this.seed) || 12345
            : mergedParams.seed ?? cur.generator.seed ?? 12345;
        mergedParams.seed = nextSeed;
        const validated = validateGeneratorOp(
          { generator: cur.generator.type, seed: nextSeed, params: mergedParams },
          nextSeed
        );
        if (!validated.ok) {
          throw new Error(validated.error || 'Tham số generator không hợp lệ.');
        }
        nextGenerator = {
          type: validated.generatorType,
          version: validated.version,
          seed: validated.seed,
          params: validated.params,
        };
      }

      const nextEdits =
        this.edits !== undefined
          ? deepClone(this.edits)
          : Array.isArray(cur.edits)
          ? deepClone(cur.edits)
          : [];

      const nextMeta =
        isAiObject(cur) && !cur.metadata.generatedBy.edited
          ? markMetadataEdited(cur.metadata)
          : deepClone(cur.metadata || {});

      this._after = {
        generator: nextGenerator,
        edits: nextEdits,
        metadata: nextMeta,
      };
      if (nextGenerator.type === 'primitive') {
        this._after.collision = createDefaultCollision(
          computeCollisionBoxSize(
            nextGenerator.params.size || [1, 1, 1],
            cur.transform.rotation,
            cur.transform.scale
          )
        );
      }
    }

    worldState._patchObject(this.objectId, this._after);
    worldState.emit('world:changed', {
      reason: 'update-procedural',
      objectIds: [this.objectId],
    });
    return worldState.getObject(this.objectId);
  }

  undo(worldState) {
    if (!this._before) return;
    worldState._patchObject(this.objectId, this._before);
    worldState.emit('world:changed', {
      reason: 'undo-update-procedural',
      objectIds: [this.objectId],
    });
  }
}

export class ResnapToSurfaceCommand {
  constructor({ zoneId = null, objectIds = null, onlySnapped = true } = {}) {
    this.label = 'Re-snap Objects to Surface';
    this.zoneId = zoneId ?? null;
    this.objectIds = Array.isArray(objectIds) ? [...objectIds] : null;
    this.onlySnapped = Boolean(onlySnapped);
    this._changes = null;
  }

  execute(worldState) {
    const resolvedZoneId = this.zoneId || worldState.getActiveZoneId();
    if (!worldState.hasZone(resolvedZoneId)) {
      throw new Error(`Zone "${resolvedZoneId}" không tồn tại.`);
    }

    return runWorldTransaction(worldState, () => {
      if (!this._changes) {
        this._changes = [];
        const zoneObjs = worldState.getObjectsInZone(resolvedZoneId);
        const targetSet = this.objectIds ? new Set(this.objectIds) : null;
        for (const obj of zoneObjs) {
          if (
            obj.type === 'terrain' ||
            obj.type === 'ground' ||
            obj.type === 'water' ||
            obj.type === 'path' ||
            obj.type === 'group'
          ) {
            continue;
          }
          // Skip children inside buildings/groups (moving root building moves its parts cleanly)
          if (obj.parentId) continue;
          if (targetSet && !targetSet.has(obj.objectId)) continue;
          if (!targetSet && this.onlySnapped && !obj.metadata?.snapped) continue;

          const x = obj.transform.position[0];
          const z = obj.transform.position[2];
          const nextY = round4(getHeightAt(x, z, worldState, resolvedZoneId));
          if (Math.abs(nextY - obj.transform.position[1]) < 1e-4) continue;

          this._changes.push({
            objectId: obj.objectId,
            prevTransform: deepClone(obj.transform),
            nextTransform: {
              ...deepClone(obj.transform),
              position: [x, nextY, z],
            },
          });
        }
      }

      for (const ch of this._changes) {
        worldState._patchObject(ch.objectId, { transform: ch.nextTransform });
      }
      worldState.emit('world:changed', {
        reason: 'resnap-to-surface',
        objectIds: this._changes.map((c) => c.objectId),
      });
      return this._changes.length;
    });
  }

  undo(worldState) {
    if (!this._changes) return;
    for (const ch of this._changes) {
      worldState._patchObject(ch.objectId, { transform: ch.prevTransform });
    }
    worldState.emit('world:changed', {
      reason: 'undo-resnap-to-surface',
      objectIds: this._changes.map((c) => c.objectId),
    });
  }
}

export class SetEnvironmentCommand {
  constructor({ environment = null } = {}) {
    this.label = environment ? 'Set Environment' : 'Reset Environment';
    this.nextEnv = environment ? deepClone(environment) : null;
    this._beforeEnv = undefined;
    this._afterEnv = undefined;
  }

  execute(worldState) {
    if (this._beforeEnv === undefined) {
      this._beforeEnv = worldState.getEnvironment();
      if (this.nextEnv) {
        const { params } = validateEnvironmentParams(this.nextEnv);
        this._afterEnv = {
          ...params,
          ...(this.nextEnv.metadata ? { metadata: deepClone(this.nextEnv.metadata) } : {}),
        };
      } else {
        this._afterEnv = null;
      }
    }

    worldState._setEnvironment(this._afterEnv);
    worldState.emit('world:changed', { reason: 'set-environment' });
    return worldState.getEnvironment();
  }

  undo(worldState) {
    worldState._setEnvironment(this._beforeEnv);
    worldState.emit('world:changed', { reason: 'undo-set-environment' });
  }
}

export class SmartAssignAssetsCommand {
  constructor({ assignments = [], overwrite = false } = {}) {
    this.label = 'Smart Assign Assets';
    this.assignments = deepClone(assignments);
    this.overwrite = Boolean(overwrite);
    this._beforeEnvironment = undefined;
    this._beforeObjects = null;
    this._beforeMaterials = null;
    this._beforeTerrains = null;
    this._beforeTileSets = null;
    this._beforeRegions = null;
    this._createdMatCommands = null;
  }

  execute(worldState) {
    if (!Array.isArray(this.assignments) || this.assignments.length === 0) {
      throw new Error('Smart Assign plan không có mục hợp lệ.');
    }
    if (this._beforeEnvironment === undefined) this._beforeEnvironment = worldState.getEnvironment();
    if (!this._beforeObjects) this._beforeObjects = new Map();
    if (!this._beforeMaterials) this._beforeMaterials = new Map();
    if (!this._beforeTerrains) this._beforeTerrains = new Map();
    if (!this._beforeTileSets) this._beforeTileSets = new Map();
    if (!this._beforeRegions) this._beforeRegions = new Map();
    const isFirstRun = this._createdMatCommands === null;
    if (isFirstRun) this._createdMatCommands = [];
    let createdIdx = 0;

    const snapshotObject = (obj) => {
      if (!this._beforeObjects.has(obj.objectId)) {
        this._beforeObjects.set(obj.objectId, {
          audio: obj.audio ? deepClone(obj.audio) : null,
          materialRef: obj.materialRef ?? null,
          materialSlots: obj.materialSlots ? deepClone(obj.materialSlots) : null,
          generator: obj.generator ? deepClone(obj.generator) : undefined,
        });
      }
    };

    const resolveOrCreateMaterialForTexture = (texAsset) => {
      // Reuse existing material created directly from this albedo texture if present
      const existing = worldState.getMaterials().find(
        (m) => m.maps?.albedo?.textureAssetId === texAsset.assetId
      );
      if (existing) return existing;

      if (!isFirstRun && this._createdMatCommands[createdIdx]) {
        const cmd = this._createdMatCommands[createdIdx++];
        return cmd.execute(worldState);
      }
      const cmd = new CreateMaterialCommand({
        name: `${texAsset.name}_Mat`,
        color: '#ffffff',
        roughness: 0.85,
        metalness: 0.02,
        maps: { albedo: { textureAssetId: texAsset.assetId, texCoord: 0 } },
      });
      this._createdMatCommands.push(cmd);
      createdIdx += 1;
      return cmd.execute(worldState);
    };

    const touchedObjIds = new Set();
    let assetsMutated = false;

    return runWorldTransaction(worldState, () => {
      for (const item of this.assignments) {
        const asset = item.assetId ? worldState.getAsset(item.assetId) : null;

        if (item.kind === 'sky') {
          if (!asset || asset.type !== 'texture' || asset.usage !== 'Panorama (bầu trời)') {
            throw new Error(`Asset "${item.assetId}" không tương thích với Sky.`);
          }
          const current = worldState.getEnvironment() || {};
          if (!this.overwrite && current.sky?.textureAssetId && current.sky.textureAssetId !== asset.assetId) {
            throw new Error('Sky đã có texture; bật Overwrite để thay thế.');
          }
          const { params } = validateEnvironmentParams({
            ...current,
            sky: {
              ...(current.sky || {}),
              mode: 'panorama',
              textureAssetId: asset.assetId,
              textureHash: asset.hash,
              rotation: item.rotation ?? 0,
            },
            ambientSettings: { ...(current.ambientSettings || {}), ibl: true },
          });
          worldState._setEnvironment({
            ...params,
            ...(current.metadata ? { metadata: deepClone(current.metadata) } : {}),
          });
        } else if (item.kind === 'audio') {
          if (!asset || asset.type !== 'audio') throw new Error(`Asset "${item.assetId}" không phải Audio.`);
          const object = worldState.getObject(item.objectId);
          if (!object || object.type !== 'object') throw new Error(`Object đích "${item.objectId}" không tồn tại.`);
          const audioClass = asset.importSettings?.class || 'SFX';
          if (audioClass === 'Music') throw new Error('Music không tương thích với nguồn âm thanh 3D.');
          if (!this.overwrite && object.audio && object.audio.assetId !== asset.assetId) {
            throw new Error(`Object "${object.name}" đã có Audio Source.`);
          }
          snapshotObject(object);
          touchedObjIds.add(object.objectId);
          worldState._patchObject(object.objectId, {
            audio: {
              assetId: asset.assetId,
              bus: ['SFX', 'Ambient', 'UI'].includes(audioClass) ? audioClass : 'SFX',
              class: audioClass,
              volume: 1,
              pitch: 1,
              loop: audioClass === 'Ambient',
              autoplay: false,
              spatial: true,
              distanceModel: 'inverse',
              refDistance: 5,
              maxDistance: 80,
              rolloff: 1,
              cullBeyondMax: true,
              cone: { inner: 360, outer: 360, outerGain: 0 },
              trigger: { mode: 'manual', radius: 0, event: '', cooldown: 0.5, oneShot: true },
              randomPitch: 0,
              randomVolume: 0,
              priority: 50,
            },
          });
        } else if (item.kind === 'region-audio') {
          if (!asset || asset.type !== 'audio') throw new Error(`Asset "${item.assetId}" không phải Audio.`);
          const region = worldState.getRegions?.().find((r) => r.regionId === item.regionId);
          if (!region) throw new Error(`Region "${item.regionId}" không tồn tại.`);
          if (!this.overwrite && region.audio?.assetId && region.audio.assetId !== asset.assetId) {
            throw new Error(`Region "${region.name}" đã có Audio.`);
          }
          if (!this._beforeRegions.has(region.regionId)) {
            this._beforeRegions.set(region.regionId, region.audio ? deepClone(region.audio) : undefined);
          }
          const audioClass = asset.importSettings?.class || 'Ambient';
          worldState._patchRegion(region.regionId, {
            audio: {
              assetId: asset.assetId,
              class: audioClass,
              bus: ['Music', 'Ambient', 'SFX'].includes(audioClass) ? audioClass : 'Ambient',
              loop: true,
              volume: 0.8,
            },
          });
        } else if (item.kind === 'material-channel') {
          if (!asset || asset.type !== 'texture') throw new Error(`Asset "${item.assetId}" không phải Texture.`);
          const mat = worldState.getMaterial(item.materialId);
          if (!mat) throw new Error(`Material "${item.materialId}" không tồn tại.`);
          const channel = item.channel || 'albedo';
          const existingMap = mat.maps?.[channel];
          if (!this.overwrite && existingMap?.textureAssetId && existingMap.textureAssetId !== asset.assetId) {
            throw new Error(`Material "${mat.name}" [${channel}] đã có Texture.`);
          }
          if (!this._beforeMaterials.has(mat.materialId)) {
            const linkedAsset = (mat.assetId && worldState.getAsset(mat.assetId))
              || worldState.getAssets().find((a) => a.type === 'material' && a.materialId === mat.materialId);
            this._beforeMaterials.set(mat.materialId, {
              maps: deepClone(mat.maps || {}),
              assetId: linkedAsset?.assetId || null,
              assetParams: linkedAsset?.materialParams ? deepClone(linkedAsset.materialParams) : null,
            });
          }
          const nextMaps = { ...(mat.maps || {}), [channel]: { textureAssetId: asset.assetId, texCoord: 0 } };
          worldState._patchMaterial(mat.materialId, { maps: nextMaps });
          const linkedAssetId = this._beforeMaterials.get(mat.materialId).assetId;
          if (linkedAssetId) {
            const curAsset = worldState.getAsset(linkedAssetId);
            worldState._patchAsset(linkedAssetId, {
              materialParams: { ...(curAsset?.materialParams || {}), maps: deepClone(nextMaps) },
            });
            assetsMutated = true;
          }
        } else if (item.kind === 'ground-material' || item.kind === 'ground-texture') {
          const groundObj = worldState.getObject(item.objectId);
          if (!groundObj || groundObj.type !== 'ground') {
            throw new Error(`Ground "${item.objectId}" không tồn tại.`);
          }
          const curMatId = groundObj.generator?.params?.materialId || null;
          let targetMatId = item.materialId || null;
          if (item.kind === 'ground-texture') {
            if (!asset || asset.type !== 'texture') throw new Error(`Texture "${item.assetId}" không tồn tại.`);
            const createdMat = resolveOrCreateMaterialForTexture(asset);
            targetMatId = createdMat.materialId;
            assetsMutated = true;
          } else {
            const mat = worldState.getMaterial(targetMatId);
            if (!mat) throw new Error(`Material "${targetMatId}" không tồn tại.`);
            targetMatId = mat.materialId;
          }
          if (!this.overwrite && curMatId && curMatId !== targetMatId) {
            throw new Error(`${groundObj.name} đã được gán Material; bật Overwrite để thay.`);
          }
          snapshotObject(groundObj);
          touchedObjIds.add(groundObj.objectId);
          worldState._patchObject(groundObj.objectId, {
            generator: {
              ...groundObj.generator,
              params: {
                ...deepClone(groundObj.generator?.params || {}),
                materialId: targetMatId,
              },
            },
          });
        } else if (item.kind === 'terrain-layer') {
          const isTileSet = Boolean(item.terrainSetId);
          const target = isTileSet
            ? worldState.getTerrainTileSet(item.terrainSetId)
            : worldState.getTerrain(item.terrainId);
          if (!target) {
            throw new Error(`Terrain đích không tồn tại.`);
          }
          let targetMatId = item.materialId || null;
          if (!targetMatId) {
            if (!asset || asset.type !== 'texture') throw new Error(`Asset "${item.assetId}" không hợp lệ cho Terrain layer.`);
            const createdMat = resolveOrCreateMaterialForTexture(asset);
            targetMatId = createdMat.materialId;
            assetsMutated = true;
          } else {
            const mat = worldState.getMaterial(targetMatId);
            if (!mat) throw new Error(`Material "${targetMatId}" không tồn tại.`);
            targetMatId = mat.materialId;
          }
          const prevLayers = normalizeTerrainBlendLayers(target.layers || []);
          if (isTileSet && !this._beforeTileSets.has(target.terrainSetId)) {
            this._beforeTileSets.set(target.terrainSetId, deepClone(target.layers || []));
          } else if (!isTileSet && !this._beforeTerrains.has(target.terrainId)) {
            this._beforeTerrains.set(target.terrainId, deepClone(target.layers || []));
          }
          if (prevLayers.some((l) => l.materialId === targetMatId)) {
            continue;
          }
          if (prevLayers.length >= MAX_TERRAIN_BLEND_LAYERS) {
            if (!this.overwrite) throw new Error('Terrain đã đạt tối đa 4 layer; bật Overwrite để thay layer cuối.');
            prevLayers[MAX_TERRAIN_BLEND_LAYERS - 1] = {
              ...prevLayers[MAX_TERRAIN_BLEND_LAYERS - 1],
              materialId: targetMatId,
              name: asset?.name || `Layer ${MAX_TERRAIN_BLEND_LAYERS}`,
            };
          } else {
            prevLayers.push({
              layerIndex: prevLayers.length,
              name: asset?.name || `Layer ${prevLayers.length + 1}`,
              materialId: targetMatId,
              tile: 8,
              tint: '#ffffff',
              heightMin: -10000,
              heightMax: 10000,
              slopeMin: 0,
              slopeMax: 90,
              blendSharpness: 4,
              weight: 1,
              triplanar: true,
            });
          }
          const nextLayers = normalizeTerrainBlendLayers(prevLayers);
          if (isTileSet) {
            worldState._patchTerrainTileSet(target.terrainSetId, { layers: nextLayers });
          } else {
            worldState._patchTerrain(target.terrainId, { layers: nextLayers });
          }
        } else if (item.kind === 'object-slot') {
          const object = worldState.getObject(item.objectId);
          if (!object || object.type !== 'object') throw new Error(`Object "${item.objectId}" không tồn tại.`);
          const mat = worldState.getMaterial(item.materialId || item.assetId);
          if (!mat) throw new Error(`Material "${item.materialId || item.assetId}" không tồn tại.`);
          const slotIdx = Number.isInteger(item.slotIndex) ? item.slotIndex : 0;
          const existingSlot = object.materialSlots?.[slotIdx] ?? object.materialSlots?.[String(slotIdx)] ?? object.materialRef ?? null;
          if (!this.overwrite && existingSlot && existingSlot !== mat.materialId) {
            throw new Error(`${object.name}[${slotIdx}] đã có Material; bật Overwrite để thay.`);
          }
          snapshotObject(object);
          touchedObjIds.add(object.objectId);
          const nextSlots = { ...(object.materialSlots || {}), [slotIdx]: mat.materialId };
          worldState._patchObject(object.objectId, { materialSlots: nextSlots });
        } else {
          throw new Error(`Smart Assign op không hỗ trợ: ${item.kind}.`);
        }
      }
      if (assetsMutated) {
        worldState.emit('assets:changed', { reason: 'smart-assign-assets' });
      }
      worldState.emit('world:changed', {
        reason: 'smart-assign-assets',
        objectIds: [...touchedObjIds],
      });
      return true;
    });
  }

  undo(worldState) {
    return runWorldTransaction(worldState, () => {
      if (this._beforeEnvironment !== undefined) {
        worldState._setEnvironment(this._beforeEnvironment);
      }
      for (const [objectId, snap] of this._beforeObjects || []) {
        const patch = {
          audio: snap.audio ?? null,
          materialRef: snap.materialRef ?? null,
          materialSlots: snap.materialSlots ?? null,
        };
        if (snap.generator !== undefined) patch.generator = deepClone(snap.generator);
        worldState._patchObject(objectId, patch);
      }
      for (const [materialId, snap] of this._beforeMaterials || []) {
        worldState._patchMaterial(materialId, { maps: deepClone(snap.maps) });
        if (snap.assetId && snap.assetParams) {
          worldState._patchAsset(snap.assetId, { materialParams: deepClone(snap.assetParams) });
        }
      }
      for (const [terrainId, prevLayers] of this._beforeTerrains || []) {
        worldState._patchTerrain(terrainId, { layers: deepClone(prevLayers) });
      }
      for (const [terrainSetId, prevLayers] of this._beforeTileSets || []) {
        worldState._patchTerrainTileSet(terrainSetId, { layers: deepClone(prevLayers) });
      }
      for (const [regionId, prevAudio] of this._beforeRegions || []) {
        worldState._patchRegion(regionId, { audio: prevAudio });
      }
      for (let i = (this._createdMatCommands?.length || 0) - 1; i >= 0; i -= 1) {
        this._createdMatCommands[i].undo(worldState);
      }
      worldState.emit('assets:changed', { reason: 'undo-smart-assign-assets' });
      worldState.emit('world:changed', {
        reason: 'undo-smart-assign-assets',
        objectIds: [...(this._beforeObjects?.keys() || [])],
      });
    });
  }
}

export class MergeProjectPackageCommand {
  constructor({ mergedWorldData, label = 'Merge Project Package' } = {}) {
    this.label = label;
    this.mergedWorldData = deepClone(mergedWorldData);
    this._beforeSnapshot = null;
    this._beforeActiveZoneId = null;
    this._beforeSelection = null;
  }

  execute(worldState) {
    if (!this._beforeSnapshot) {
      this._beforeSnapshot = worldState.serializeWorld();
      this._beforeActiveZoneId = worldState.getActiveZoneId();
      this._beforeSelection = worldState.getSelection();
    }
    return runWorldTransaction(worldState, () => {
      worldState.replaceWorldData(this.mergedWorldData, {
        activeZoneId: this._beforeActiveZoneId,
        selection: this._beforeSelection,
        reason: 'merge-project-package',
      });
      return true;
    });
  }

  undo(worldState) {
    if (!this._beforeSnapshot) return;
    worldState.replaceWorldData(this._beforeSnapshot, {
      activeZoneId: this._beforeActiveZoneId,
      selection: this._beforeSelection,
      reason: 'undo-merge-project-package',
    });
  }
}

export class RelinkAssetsCommand {
  constructor({ updates = [], label = 'Relink Missing Assets' } = {}) {
    this.label = label;
    this.updates = deepClone(updates);
    this._before = null;
  }

  execute(worldState) {
    if (!Array.isArray(this.updates) || this.updates.length === 0) {
      return [];
    }
    return runWorldTransaction(worldState, () => {
      if (!this._before) {
        this._before = this.updates.map((u) => {
          const cur = worldState.getAsset(u.assetId);
          return {
            assetId: u.assetId,
            snapshot: cur ? deepClone(cur) : null,
          };
        });
      }
      const touched = [];
      for (const item of this.updates) {
        if (!worldState.hasAsset(item.assetId)) continue;
        worldState._patchAsset(item.assetId, item.patch);
        touched.push(item.assetId);
      }
      worldState.emit('assets:changed', { reason: 'relink-assets', assetIds: touched });
      return touched;
    });
  }

  undo(worldState) {
    if (!this._before) return;
    const touched = [];
    for (const prev of this._before) {
      if (!prev.snapshot || !worldState.hasAsset(prev.assetId)) continue;
      worldState._patchAsset(prev.assetId, prev.snapshot);
      touched.push(prev.assetId);
    }
    worldState.emit('assets:changed', { reason: 'undo-relink-assets', assetIds: touched });
  }
}

export class ImportMapPackageCommand {
  constructor({
    nextWorldData,
    activeZoneId = null,
    selection = [],
    label = 'Import Map Package',
  } = {}) {
    this.label = label;
    this.nextWorldData = deepClone(nextWorldData);
    this.nextActiveZoneId = activeZoneId;
    this.nextSelection = Array.isArray(selection) ? [...selection] : [];
    this._beforeSnapshot = null;
    this._beforeActiveZoneId = null;
    this._beforeSelection = null;
  }

  execute(worldState) {
    if (!this._beforeSnapshot) {
      this._beforeSnapshot = worldState.serializeWorld();
      this._beforeActiveZoneId = worldState.getActiveZoneId();
      this._beforeSelection = worldState.getSelection();
    }
    return runWorldTransaction(worldState, () => {
      worldState.replaceWorldData(this.nextWorldData, {
        activeZoneId: this.nextActiveZoneId,
        selection: this.nextSelection,
        reason: 'import-map-package',
      });
      return true;
    });
  }

  undo(worldState) {
    if (!this._beforeSnapshot) return;
    worldState.replaceWorldData(this._beforeSnapshot, {
      activeZoneId: this._beforeActiveZoneId,
      selection: this._beforeSelection,
      reason: 'undo-import-map-package',
    });
  }
}

