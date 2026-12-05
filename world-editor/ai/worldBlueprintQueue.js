const STAT_KEYS = [
  'opCount', 'objectCount', 'assetObjectCount', 'proceduralObjectCount',
  'proceduralCount', 'totalTriangles', 'buildingCount', 'lightCount',
  'spawnCount', 'triggerCount', 'materialOpCount',
];

export class WorldBlueprintCellQueue {
  constructor(jobs = [], { maxCellsPerBatch = 4, maxObjectsPerBatch = 2000 } = {}) {
    this.jobs = Array.isArray(jobs) ? jobs : [];
    this.maxCellsPerBatch = Math.max(1, Math.min(4, Math.floor(maxCellsPerBatch) || 4));
    this.maxObjectsPerBatch = Math.max(1, Math.min(2000, Math.floor(maxObjectsPerBatch) || 2000));
    this.cursor = 0;
    this.cancelRequested = false;
    this.pendingBatch = null;
    this.deferredEntry = null;
  }

  getProgress() {
    return {
      completedCells: this.cursor,
      totalCells: this.jobs.length,
      remainingCells: Math.max(0, this.jobs.length - this.cursor),
      nextCellKey: this.jobs[this.cursor]?.cellKey || null,
      hasPendingBatch: Boolean(this.pendingBatch),
      cancelled: this.cancelRequested,
      complete: this.cursor >= this.jobs.length,
    };
  }

  cancel() {
    this.cancelRequested = true;
    this.pendingBatch = null;
  }

  resume() {
    this.cancelRequested = false;
  }

  discardPendingBatch() {
    this.pendingBatch = null;
  }

  commitPendingBatch() {
    if (!this.pendingBatch) return false;
    this.cursor = this.pendingBatch.endIndex;
    this.pendingBatch = null;
    return true;
  }

  async prepareNextBatch({ generatePlan, expandPlan }) {
    if (this.cancelRequested) return { ok: false, cancelled: true, entries: [] };
    if (this.pendingBatch) return { ok: true, ...this.pendingBatch };
    if (this.cursor >= this.jobs.length) return { ok: true, entries: [], startIndex: this.cursor, endIndex: this.cursor, objectCount: 0 };
    if (typeof generatePlan !== 'function' || typeof expandPlan !== 'function') {
      throw new TypeError('Cell generation requires generatePlan and expandPlan callbacks.');
    }

    const entries = [];
    let objectCount = 0;
    let index = this.cursor;
    while (index < this.jobs.length && entries.length < this.maxCellsPerBatch && !this.cancelRequested) {
      const job = this.jobs[index];
      if (this.deferredEntry?.index === index) {
        const deferred = this.deferredEntry.entry;
        if (entries.length > 0 && objectCount + deferred.objectCount > this.maxObjectsPerBatch) break;
        entries.push(deferred);
        objectCount += deferred.objectCount;
        index += 1;
        this.deferredEntry = null;
        continue;
      }
      const plan = await generatePlan(job);
      if (this.cancelRequested) return { ok: false, cancelled: true, entries: [] };
      const expanded = await expandPlan(plan, job);
      if (!expanded?.ok) {
        throw new Error((expanded?.errors || ['Generated Cell Build Plan is invalid.']).join('; '));
      }
      const count = Number(expanded.stats?.objectCount) || 0;
      if (count > this.maxObjectsPerBatch) {
        throw new Error(`Cell ${job.cellKey} produced ${count} Objects; the batch limit is ${this.maxObjectsPerBatch}.`);
      }
      const entry = { job, expandedPlan: expanded, objectCount: count };
      if (entries.length > 0 && objectCount + count > this.maxObjectsPerBatch) {
        this.deferredEntry = { index, entry };
        break;
      }
      entries.push(entry);
      objectCount += count;
      index += 1;
    }

    if (this.cancelRequested) return { ok: false, cancelled: true, entries: [] };
    const batch = { entries, startIndex: this.cursor, endIndex: index, objectCount };
    this.pendingBatch = batch;
    return { ok: true, ...batch };
  }
}

function sumStats(entries) {
  const stats = Object.fromEntries(STAT_KEYS.map((key) => [key, 0]));
  const proceduralTypes = new Set();
  for (const { expandedPlan } of entries) {
    for (const key of STAT_KEYS) stats[key] += Number(expandedPlan.stats?.[key]) || 0;
    for (const type of expandedPlan.stats?.proceduralTypes || []) proceduralTypes.add(type);
  }
  stats.proceduralTypes = [...proceduralTypes];
  return stats;
}

export function mergeExpandedCellPlans(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('Cannot merge an empty Cell batch.');
  const minX = Math.min(...entries.map(({ job }) => job.bounds.min[0]));
  const minZ = Math.min(...entries.map(({ job }) => job.bounds.min[2]));
  const maxX = Math.max(...entries.map(({ job }) => job.bounds.max[0]));
  const maxZ = Math.max(...entries.map(({ job }) => job.bounds.max[2]));
  const first = entries[0].expandedPlan;
  const plans = entries.map(({ expandedPlan }) => expandedPlan);
  const operations = plans.flatMap((expanded) => expanded.plan?.ops || []);
  const mergedPlan = {
    ...first.plan,
    planId: `world_blueprint_batch_${entries[0].job.seed}`,
    summary: `World Blueprint batch: ${entries.map(({ job }) => job.cellKey).join(', ')}`,
    seed: entries[0].job.seed,
    target: {
      ...(first.plan?.target || {}),
      mode: 'add_to_area',
      bounds: { min: [minX, 0, minZ], max: [maxX, 512, maxZ] },
      area: {
        type: 'blueprint_batch',
        shape: { type: 'rectangle', min: [minX, minZ], max: [maxX, maxZ] },
      },
    },
    ops: operations,
  };
  return {
    ok: true,
    errors: [],
    warnings: plans.flatMap((expanded) => expanded.warnings || []),
    plan: mergedPlan,
    summary: mergedPlan.summary,
    seed: mergedPlan.seed,
    target: {
      mode: 'add_to_area',
      bounds: mergedPlan.target.bounds,
      area: mergedPlan.target.area,
    },
    objects: plans.flatMap((expanded) => expanded.objects || []),
    proceduralObjects: plans.flatMap((expanded) => expanded.proceduralObjects || []),
    terrainEdits: plans.flatMap((expanded) => expanded.terrainEdits || []),
    environment: null,
    missing: plans.flatMap((expanded) => expanded.missing || []),
    autoGroundNeeded: plans.some((expanded) => expanded.autoGroundNeeded),
    lights: plans.flatMap((expanded) => expanded.lights || []),
    spawnPoints: plans.flatMap((expanded) => expanded.spawnPoints || []),
    triggers: plans.flatMap((expanded) => expanded.triggers || []),
    materialOps: plans.flatMap((expanded) => expanded.materialOps || []),
    stats: sumStats(entries),
  };
}
