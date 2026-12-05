/**
 * Phase 5: AI Provenance & Prompt History Helpers
 * Tracks AI-generated objects (`metadata.generatedBy`), marks manual edits (`edited: true`),
 * safely collects replaceable AI entities in Replace Zone mode (never touching user objects),
 * and maintains bounded Prompt History (max 50 entries).
 */

export const MAX_PROMPT_HISTORY = 50;

function cloneVal(val) {
  if (typeof structuredClone === 'function') return structuredClone(val);
  return JSON.parse(JSON.stringify(val));
}

export function buildGeneratedByMeta({ planId, promptId, seed, edited = false }) {
  return {
    source: 'ai_builder',
    planId: String(planId || ''),
    promptId: String(promptId || ''),
    seed: Number(seed) || 0,
    edited: Boolean(edited),
  };
}

export function isAiObject(entity) {
  return Boolean(
    entity &&
      entity.metadata &&
      entity.metadata.generatedBy &&
      entity.metadata.generatedBy.source === 'ai_builder'
  );
}

export function isEditedAiObject(entity) {
  return isAiObject(entity) && Boolean(entity.metadata.generatedBy.edited);
}

export function markMetadataEdited(metadata) {
  const next = metadata && typeof metadata === 'object' ? cloneVal(metadata) : {};
  if (next.generatedBy && next.generatedBy.source === 'ai_builder') {
    next.generatedBy.edited = true;
  }
  return next;
}

export function collectZoneReplaceTargets(
  worldState,
  zoneId,
  { includeEdited = false } = {}
) {
  const objects = worldState.getObjectsInZone(zoneId);
  const lights = worldState.getLightsInZone(zoneId);
  const spawns = worldState.getSpawnPointsInZone(zoneId);
  const triggers = worldState.getTriggersInZone(zoneId);

  const editedObjects = [];
  const removableObjectIds = [];
  const preservedUserObjectIds = [];

  for (const obj of objects) {
    if (!isAiObject(obj)) {
      preservedUserObjectIds.push(obj.objectId);
      continue;
    }
    if (isEditedAiObject(obj)) {
      editedObjects.push(obj);
      if (includeEdited) {
        removableObjectIds.push(obj.objectId);
      }
    } else {
      removableObjectIds.push(obj.objectId);
    }
  }

  const removableLightIds = lights
    .filter((l) => l.metadata?.generatedBy?.source === 'ai_builder' && (includeEdited || !l.metadata.generatedBy.edited))
    .map((l) => l.lightId);
  const removableSpawnIds = spawns
    .filter((s) => s.metadata?.generatedBy?.source === 'ai_builder' && (includeEdited || !s.metadata.generatedBy.edited))
    .map((s) => s.spawnId);
  const removableTriggerIds = triggers
    .filter((t) => t.metadata?.generatedBy?.source === 'ai_builder' && (includeEdited || !t.metadata.generatedBy.edited))
    .map((t) => t.triggerId);

  return {
    removableObjectIds,
    editedObjectIds: editedObjects.map((o) => o.objectId),
    editedCount: editedObjects.length,
    preservedUserCount: preservedUserObjectIds.length,
    removableLightIds,
    removableSpawnIds,
    removableTriggerIds,
  };
}

export function collectAreaReplaceTargets(worldState, { bounds, area }, { includeEdited = false } = {}) {
  const region = area?.shape ? { regionId: 'ai_target', name: 'AI Target', shape: area.shape } : null;
  const objects = worldState.queryObjectsAABB(bounds).filter((object) =>
    !region || pointInRegion(object.transform?.position, region)
  );
  const editedObjects = objects.filter((object) => isEditedAiObject(object));
  const removableObjectIds = objects
    .filter((object) => isAiObject(object) && (includeEdited || !isEditedAiObject(object)))
    .map((object) => object.objectId);
  return {
    removableObjectIds,
    editedObjectIds: editedObjects.map((object) => object.objectId),
    editedCount: editedObjects.length,
    preservedUserCount: objects.filter((object) => !isAiObject(object)).length,
  };
}

export function appendPromptHistory(historyList, entry, maxEntries = MAX_PROMPT_HISTORY) {
  const base = Array.isArray(historyList) ? cloneVal(historyList) : [];
  base.unshift(cloneVal(entry));
  if (base.length > maxEntries) {
    base.length = maxEntries;
  }
  return base;
}
import { pointInRegion } from '../regions.js';
