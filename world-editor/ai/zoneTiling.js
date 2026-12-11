/**
 * Zone Tiling, Async Fill Queue, Uncovered Gap Partitioning, and 4x4 Coverage Diagnostics
 * Phase Fix-Pack B4 / B5 / B6 (ZF-4, ZF-5, ZF-6, ZF-8, ZF-10, ZF-12)
 */

import { expandBuildPlan } from './scatter.js';

export const DEFAULT_TILE_SIZE = 256;
export const ALLOWED_TILE_SIZES = [128, 256, 512];
export const MAX_TILE_OBJECTS = 2000;
export const MAX_TERRAIN_RESOLUTION = 257;

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function normalizeTileSize(tileSize) {
  const num = Number(tileSize);
  if (ALLOWED_TILE_SIZES.includes(num)) return num;
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_TILE_SIZE;
  let best = DEFAULT_TILE_SIZE;
  let bestDist = Infinity;
  for (const cand of ALLOWED_TILE_SIZES) {
    const d = Math.abs(cand - num);
    if (d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
}

export function computeTileSeed(zoneSeed, tileKey, opIndex = 0) {
  const input = `${Number(zoneSeed) || 12345}:${String(tileKey || '0_0')}:${Number(opIndex) || 0}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 1;
}

export function partitionBoundsIntoTiles(bounds, tileSize = DEFAULT_TILE_SIZE) {
  const size = normalizeTileSize(tileSize);
  const b = bounds && bounds.min && bounds.max
    ? bounds
    : { min: [-50, 0, -50], max: [50, 50, 50] };
  const minX = Number(b.min[0]) || 0;
  const minY = Number(b.min[1]) || 0;
  const minZ = Number(b.min[2]) || 0;
  const maxX = Math.max(minX + 1, Number(b.max[0]) || minX + 1);
  const maxY = Math.max(minY + 1, Number(b.max[1]) || minY + 1);
  const maxZ = Math.max(minZ + 1, Number(b.max[2]) || minZ + 1);

  const totalW = maxX - minX;
  const totalD = maxZ - minZ;
  const totalArea = Math.max(1e-6, totalW * totalD);

  const cols = Math.max(1, Math.ceil(totalW / size - 1e-6));
  const rows = Math.max(1, Math.ceil(totalD / size - 1e-6));

  const tiles = [];
  let idx = 0;
  const total = cols * rows;
  for (let tz = 0; tz < rows; tz += 1) {
    const z0 = round4(minZ + tz * size);
    const z1 = tz === rows - 1 ? round4(maxZ) : round4(Math.min(maxZ, z0 + size));
    for (let tx = 0; tx < cols; tx += 1) {
      const x0 = round4(minX + tx * size);
      const x1 = tx === cols - 1 ? round4(maxX) : round4(Math.min(maxX, x0 + size));
      const w = round4(Math.max(0.1, x1 - x0));
      const d = round4(Math.max(0.1, z1 - z0));
      const areaM2 = round4(w * d);
      tiles.push({
        tx,
        tz,
        cols,
        rows,
        index: idx,
        total,
        tileKey: `${tx}_${tz}`,
        bounds: {
          min: [x0, minY, z0],
          max: [x1, maxY, z1],
        },
        center: [round4((x0 + x1) * 0.5), round4((z0 + z1) * 0.5)],
        size: [w, d],
        areaM2,
        areaFraction: areaM2 / totalArea,
      });
      idx += 1;
    }
  }
  return tiles;
}

function pointInTileHalfOpen(x, z, tile) {
  const minX = tile.bounds.min[0];
  const maxX = tile.bounds.max[0];
  const minZ = tile.bounds.min[2];
  const maxZ = tile.bounds.max[2];
  const onLastCol = tile.tx >= (tile.cols || 1) - 1;
  const onLastRow = tile.tz >= (tile.rows || 1) - 1;
  const inX = onLastCol ? x >= minX - 1e-6 && x <= maxX + 1e-6 : x >= minX - 1e-6 && x < maxX - 1e-6;
  const inZ = onLastRow ? z >= minZ - 1e-6 && z <= maxZ + 1e-6 : z >= minZ - 1e-6 && z < maxZ - 1e-6;
  return inX && inZ;
}

function intersectRectWithTile(cx, cz, w, d, tile) {
  const ax0 = cx - w * 0.5;
  const ax1 = cx + w * 0.5;
  const az0 = cz - d * 0.5;
  const az1 = cz + d * 0.5;

  const ix0 = Math.max(ax0, tile.bounds.min[0]);
  const ix1 = Math.min(ax1, tile.bounds.max[0]);
  const iz0 = Math.max(az0, tile.bounds.min[2]);
  const iz1 = Math.min(az1, tile.bounds.max[2]);

  const iw = ix1 - ix0;
  const id = iz1 - iz0;
  if (iw <= 0.1 || id <= 0.1) return null;
  return {
    center: [round4((ix0 + ix1) * 0.5), round4((iz0 + iz1) * 0.5)],
    size: [round4(iw), round4(id)],
    areaM2: iw * id,
    boxAreaM2: Math.max(1e-6, w * d),
  };
}

function clipSegmentToRect(x0, z0, x1, z1, minX, maxX, minZ, maxZ) {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dz = z1 - z0;
  const tests = [
    [-dx, x0 - minX],
    [dx, maxX - x0],
    [-dz, z0 - minZ],
    [dz, maxZ - z0],
  ];
  for (const [p, q] of tests) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [
    [round4(x0 + t0 * dx), round4(z0 + t0 * dz)],
    [round4(x0 + t1 * dx), round4(z0 + t1 * dz)],
  ];
}

function clipPolylineToTile(points, tile) {
  if (!Array.isArray(points) || points.length < 2) return [];
  const [minX, , minZ] = tile.bounds.min;
  const [maxX, , maxZ] = tile.bounds.max;
  const margin = 4; // slight overlap margin so path continuity across tile edges stays intact
  const out = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!Array.isArray(a) || !Array.isArray(b)) continue;
    const ax = Number(a[0]);
    const az = a.length >= 3 ? Number(a[2]) : Number(a[1]);
    const bx = Number(b[0]);
    const bz = b.length >= 3 ? Number(b[2]) : Number(b[1]);
    const seg = clipSegmentToRect(
      ax,
      az,
      bx,
      bz,
      minX - margin,
      maxX + margin,
      minZ - margin,
      maxZ + margin
    );
    if (seg) {
      if (out.length === 0) {
        out.push(seg[0], seg[1]);
      } else {
        const last = out[out.length - 1];
        if (Math.hypot(last[0] - seg[0][0], last[1] - seg[0][1]) > 0.05) {
          out.push(seg[0]);
        }
        out.push(seg[1]);
      }
    }
  }
  return out.length >= 2 ? out : [];
}

/**
 * Derive a deterministic tile-scoped Build Plan from a normalized master plan.
 * Shared terrain seed ensures <= 1mm seam continuity across adjacent tile edges.
 */
export function buildTileLocalPlan(
  masterPlan,
  tile,
  zoneBounds,
  { zoneSeed = null, maxTileObjects = MAX_TILE_OBJECTS, scatterCounts = null } = {}
) {
  const baseSeed = Number(zoneSeed ?? masterPlan?.seed) || 12345;
  const tileSeed = computeTileSeed(baseSeed, tile.tileKey, 0);
  const ops = [];
  let estimatedTileObjs = 0;

  const masterOps = Array.isArray(masterPlan?.ops) ? masterPlan.ops : [];
  for (let opIdx = 0; opIdx < masterOps.length; opIdx += 1) {
    const op = masterOps[opIdx];
    if (!op || typeof op !== 'object') continue;
    const opType = op.op;

    if (opType === 'generate') {
      const genType = String(op.generator || op.type || '').trim().toLowerCase();
      const params = op.params && typeof op.params === 'object' ? { ...op.params } : {};
      if (genType === 'environment') {
        if (tile.index === 0) {
          ops.push({ ...op, params });
        }
        continue;
      }
      if (genType === 'ground' || genType === 'terrain') {
        const isWholeZoneSurface =
          params.coverZone === true || masterPlan?.target?.mode === 'whole_zone';
        let subCenter = tile.center;
        let subSize = tile.size;
        if (!isWholeZoneSurface && Array.isArray(params.center) && Array.isArray(params.size)) {
          const hit = intersectRectWithTile(
            Number(params.center[0]) || 0,
            Number(params.center[1]) || 0,
            Math.max(1, Number(params.size[0]) || tile.size[0]),
            Math.max(1, Number(params.size[1]) || tile.size[1]),
            tile
          );
          if (!hit) continue;
          subCenter = hit.center;
          subSize = hit.size;
        }
        const tileParams = {
          ...params,
          center: subCenter,
          size: subSize,
          coverZone: false,
        };
        if (genType === 'terrain') {
          const reqRes = Number(params.resolution) || 65;
          tileParams.resolution = Math.min(MAX_TERRAIN_RESOLUTION, Math.max(33, reqRes));
          // Keep identical terrain seed across all tiles in the same Zone so fBm height matches 0.0mm at boundaries
          tileParams.seed = Number(params.seed ?? baseSeed) || baseSeed;
        }
        ops.push({
          ...op,
          name: op.name ? `${op.name}_${tile.tileKey}` : `${genType}_${tile.tileKey}`,
          params: tileParams,
        });
        continue;
      }
      if (genType === 'water') {
        const wc = Array.isArray(params.center) ? params.center : [0, 0];
        const ws = Array.isArray(params.size) ? params.size : [40, 40];
        const hit = intersectRectWithTile(
          Number(wc[0]) || 0,
          Number(wc[1]) || 0,
          Math.max(1, Number(ws[0]) || 1),
          Math.max(1, Number(ws[1]) || 1),
          tile
        );
        if (!hit) continue;
        ops.push({
          ...op,
          name: op.name ? `${op.name}_${tile.tileKey}` : `water_${tile.tileKey}`,
          params: { ...params, center: hit.center, size: hit.size },
        });
        continue;
      }
      if (genType === 'path') {
        const clipped = clipPolylineToTile(params.points, tile);
        if (clipped.length >= 2) {
          ops.push({
            ...op,
            name: op.name ? `${op.name}_${tile.tileKey}` : `path_${tile.tileKey}`,
            params: { ...params, points: clipped },
          });
        }
        continue;
      }
      if (genType === 'primitive') {
        const pPos = Array.isArray(params.position) ? params.position : [0, 0, 0];
        if (pointInTileHalfOpen(Number(pPos[0]) || 0, Number(pPos[2]) || 0, tile)) {
          ops.push({ ...op, params });
        }
        continue;
      }
    }

    if (opType === 'scatter') {
      const reg = op.region;
      if (!reg || !Array.isArray(reg.center)) continue;
      let rx = Number(reg.center[0]) || 0;
      let rz = Number(reg.center[1]) || 0;
      let rw;
      let rd;
      if (reg.type === 'circle') {
        const r = Math.max(1, Number(reg.radius) || 10);
        rw = r * 2;
        rd = r * 2;
      } else {
        rw = Math.max(1, Number(reg.size?.[0]) || 20);
        rd = Math.max(1, Number(reg.size?.[1]) || 20);
      }
      const hit = intersectRectWithTile(rx, rz, rw, rd, tile);
      if (!hit) continue;

      let count = 0;
      if (scatterCounts && scatterCounts.has(`${opIdx}:${tile.tileKey}`)) {
        count = scatterCounts.get(`${opIdx}:${tile.tileKey}`);
      } else if (Number.isFinite(op.density) && op.density > 0) {
        const cov = Number.isFinite(op.coverage) ? Math.max(0.01, Math.min(1, op.coverage)) : 1;
        const unit = op.densityUnit === 'per_m2' ? 'per_m2' : 'per_ha';
        count =
          unit === 'per_m2'
            ? Math.round(op.density * hit.areaM2 * cov)
            : Math.round(op.density * (hit.areaM2 / 10000) * cov);
      } else {
        const baseCount = Math.max(1, Number(op.count) || 1);
        const frac = hit.areaM2 / hit.boxAreaM2;
        count = Math.round(baseCount * frac);
        if (count === 0 && baseCount >= 1 && frac > 0.15) count = 1;
      }
      const roomLeft = Math.max(0, maxTileObjects - estimatedTileObjs);
      count = Math.min(roomLeft, Math.max(0, count));
      if (count <= 0) continue;
      estimatedTileObjs += count;

      const tileOp = {
        ...op,
        count,
        seed: computeTileSeed(baseSeed, tile.tileKey, opIdx),
        region: {
          type: 'rect',
          center: hit.center,
          size: hit.size,
        },
      };
      delete tileOp.density;
      delete tileOp.densityUnit;
      delete tileOp.coverage;
      delete tileOp.relative;
      ops.push(tileOp);
      continue;
    }

    if (opType === 'place' || opType === 'add_light' || opType === 'add_spawn') {
      const p = op.position;
      if (Array.isArray(p) && pointInTileHalfOpen(Number(p[0]) || 0, Number(p[2]) || 0, tile)) {
        if (estimatedTileObjs < maxTileObjects) {
          ops.push({ ...op });
          if (opType === 'place') estimatedTileObjs += 1;
        }
      }
      continue;
    }

    if (opType === 'modular_building') {
      const p = op.origin || [0, 0, 0];
      if (pointInTileHalfOpen(Number(p[0]) || 0, Number(p[2]) || 0, tile)) {
        if (estimatedTileObjs < maxTileObjects) {
          ops.push({ ...op });
          estimatedTileObjs += 10;
        }
      }
      continue;
    }

    if (opType === 'add_trigger') {
      const tb = op.bounds;
      if (tb?.min && tb?.max) {
        const cx = (tb.min[0] + tb.max[0]) * 0.5;
        const cz = (tb.min[2] + tb.max[2]) * 0.5;
        if (pointInTileHalfOpen(cx, cz, tile)) ops.push({ ...op });
      }
      continue;
    }

    if (opType === 'line' || opType === 'grid' || opType === 'ring') {
      const c = op.center || op.origin || op.from || [0, 0, 0];
      if (pointInTileHalfOpen(Number(c[0]) || 0, Number(c[2]) || 0, tile)) {
        ops.push({ ...op });
      }
      continue;
    }

    if (opType === 'set_material') {
      ops.push({ ...op });
    }
  }

  return {
    summary: `${masterPlan?.summary || 'Zone Tile'} [${tile.tileKey}]`,
    seed: tileSeed,
    target: {
      mode: 'add_to_zone',
      zoneId: masterPlan?.target?.zoneId || null,
      bounds: tile.bounds,
    },
    ops,
  };
}

/**
 * Pre-allocate exact scatter counts per tile so the sum across tiles matches master count
 * without edge rounding drift.
 */
export function allocateScatterCountsAcrossTiles(masterPlan, tiles) {
  const allocation = new Map();
  const masterOps = Array.isArray(masterPlan?.ops) ? masterPlan.ops : [];
  for (let opIdx = 0; opIdx < masterOps.length; opIdx += 1) {
    const op = masterOps[opIdx];
    if (!op || op.op !== 'scatter' || !op.region?.center) continue;
    const reg = op.region;
    const rx = Number(reg.center[0]) || 0;
    const rz = Number(reg.center[1]) || 0;
    const rw = reg.type === 'circle' ? Math.max(1, (Number(reg.radius) || 10) * 2) : Math.max(1, Number(reg.size?.[0]) || 20);
    const rd = reg.type === 'circle' ? rw : Math.max(1, Number(reg.size?.[1]) || 20);

    const hits = [];
    let totalOverlapArea = 0;
    for (const tile of tiles) {
      const hit = intersectRectWithTile(rx, rz, rw, rd, tile);
      if (hit) {
        hits.push({ tile, area: hit.areaM2 });
        totalOverlapArea += hit.areaM2;
      }
    }
    if (!hits.length || totalOverlapArea <= 0) continue;

    let targetTotal = Math.max(1, Number(op.count) || 1);
    if (Number.isFinite(op.density) && op.density > 0) {
      const cov = Number.isFinite(op.coverage) ? Math.max(0.01, Math.min(1, op.coverage)) : 1;
      const unit = op.densityUnit === 'per_m2' ? 'per_m2' : 'per_ha';
      const fullArea = reg.type === 'circle' ? Math.PI * (rw * 0.5) * (rw * 0.5) : rw * rd;
      targetTotal =
        unit === 'per_m2'
          ? Math.max(1, Math.round(op.density * fullArea * cov))
          : Math.max(1, Math.round(op.density * (fullArea / 10000) * cov));
    }

    const exact = hits.map((h) => ({
      tileKey: h.tile.tileKey,
      ideal: targetTotal * (h.area / totalOverlapArea),
    }));
    const floors = exact.map((e) => ({
      tileKey: e.tileKey,
      count: Math.floor(e.ideal),
      rem: e.ideal - Math.floor(e.ideal),
    }));
    let assigned = floors.reduce((s, f) => s + f.count, 0);
    const sortedRem = [...floors].sort((a, b) => b.rem - a.rem);
    let idx = 0;
    while (assigned < targetTotal && sortedRem.length > 0) {
      sortedRem[idx % sortedRem.length].count += 1;
      assigned += 1;
      idx += 1;
    }
    for (const entry of floors) {
      allocation.set(`${opIdx}:${entry.tileKey}`, entry.count);
    }
  }
  return allocation;
}

/**
 * Async resumable & cancellable tile-by-tile Zone Fill runner.
 * Yields between tiles so UI remains responsive; completed tiles survive Cancel.
 */
export class ZoneFillQueue {
  constructor({
    masterPlan,
    zoneBounds,
    worldState = null,
    assets = null,
    tileSize = DEFAULT_TILE_SIZE,
    zoneSeed = null,
    maxTileObjects = MAX_TILE_OBJECTS,
    smartGenerate = null,
  }) {
    this.masterPlan = masterPlan;
    this.zoneBounds = zoneBounds;
    this.worldState = worldState;
    this.assets = assets;
    this.tileSize = normalizeTileSize(tileSize);
    this.zoneSeed = Number(zoneSeed ?? masterPlan?.seed) || 12345;
    this.maxTileObjects = Math.min(MAX_TILE_OBJECTS, Math.max(10, Number(maxTileObjects) || MAX_TILE_OBJECTS));
    this.smartGenerate = smartGenerate;

    this.tiles = partitionBoundsIntoTiles(zoneBounds, this.tileSize);
    this.scatterCounts = allocateScatterCountsAcrossTiles(masterPlan, this.tiles);
    this.status = 'idle';
    this.paused = false;
    this.cancelled = false;
    this.completedTiles = [];
    this.activeTileIndex = -1;
    this._pauseWaiters = [];
  }

  getProgress() {
    const done = this.completedTiles.length;
    const total = this.tiles.length;
    const active = this.activeTileIndex >= 0 ? this.tiles[this.activeTileIndex] : null;
    return {
      completedCount: done,
      totalTiles: total,
      activeTileKey: active?.tileKey || null,
      pct: total > 0 ? Math.round((done / total) * 100) : 100,
      label: `Ô ${done}/${total}`,
      status: this.status,
    };
  }

  pause() {
    if (this.status === 'running') {
      this.paused = true;
      this.status = 'paused';
    }
  }

  resume() {
    if (this.paused) {
      this.paused = false;
      if (this.status === 'paused') this.status = 'running';
      const waiters = this._pauseWaiters.splice(0);
      waiters.forEach((fn) => fn());
    }
  }

  cancel() {
    this.cancelled = true;
    this.paused = false;
    this.status = 'cancelled';
    const waiters = this._pauseWaiters.splice(0);
    waiters.forEach((fn) => fn());
  }

  async _waitIfPaused() {
    if (!this.paused) return;
    await new Promise((resolve) => {
      this._pauseWaiters.push(resolve);
    });
  }

  async run({ onTileReady = null, onProgress = null, yieldMs = 0 } = {}) {
    this.status = 'running';
    for (let i = 0; i < this.tiles.length; i += 1) {
      await this._waitIfPaused();
      if (this.cancelled) {
        this.status = 'cancelled';
        onProgress?.(this.getProgress());
        return {
          ok: true,
          cancelled: true,
          completedTiles: this.completedTiles,
          totalTiles: this.tiles.length,
        };
      }
      this.activeTileIndex = i;
      const tile = this.tiles[i];
      onProgress?.(this.getProgress());

      const localPlan = buildTileLocalPlan(this.masterPlan, tile, this.zoneBounds, {
        zoneSeed: this.zoneSeed,
        maxTileObjects: this.maxTileObjects,
        scatterCounts: this.scatterCounts,
      });

      const expanded = expandBuildPlan(localPlan, {
        worldState: this.worldState,
        assets: this.assets,
        targetMode: 'add_to_zone',
        targetZoneId: this.masterPlan?.target?.zoneId || null,
        targetBounds: tile.bounds,
        smartGenerate: this.smartGenerate,
        maxObjects: this.maxTileObjects,
      });

      // Check cancel right after compute before mutating worldState
      if (this.cancelled) {
        this.status = 'cancelled';
        onProgress?.(this.getProgress());
        return {
          ok: true,
          cancelled: true,
          completedTiles: this.completedTiles,
          totalTiles: this.tiles.length,
        };
      }

      if (!expanded.ok) {
        this.status = 'error';
        throw new Error(`Tile ${tile.tileKey} expansion failed: ${(expanded.errors || []).join('; ')}`);
      }

      const tileResult = { tile, localPlan, expanded };
      if (typeof onTileReady === 'function') {
        await onTileReady(tileResult);
      }

      if (this.cancelled) {
        // Note: onTileReady already committed this tile atomically; record it cleanly as completed
        this.completedTiles.push(tileResult);
        this.status = 'cancelled';
        onProgress?.(this.getProgress());
        return {
          ok: true,
          cancelled: true,
          completedTiles: this.completedTiles,
          totalTiles: this.tiles.length,
        };
      }

      this.completedTiles.push(tileResult);
      onProgress?.(this.getProgress());

      if (i < this.tiles.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, yieldMs));
      }
    }

    this.activeTileIndex = -1;
    this.status = 'completed';
    onProgress?.(this.getProgress());
    return {
      ok: true,
      cancelled: false,
      completedTiles: this.completedTiles,
      totalTiles: this.tiles.length,
    };
  }
}

/**
 * Partition `(zoneBounds \ coveredBounds)` on XZ plane into <= 4 disjoint sub-rectangles.
 */
export function computeUncoveredRectangles(zoneBounds, coveredBounds, minStripMeters = 1) {
  if (!zoneBounds?.min || !zoneBounds?.max) return [];
  const zx0 = Number(zoneBounds.min[0]);
  const zy0 = Number(zoneBounds.min[1]) || 0;
  const zz0 = Number(zoneBounds.min[2]);
  const zx1 = Number(zoneBounds.max[0]);
  const zy1 = Number(zoneBounds.max[1]) || 50;
  const zz1 = Number(zoneBounds.max[2]);

  if (!coveredBounds?.min || !coveredBounds?.max) {
    return [{
      min: [round4(zx0), round4(zy0), round4(zz0)],
      max: [round4(zx1), round4(zy1), round4(zz1)],
      center: [round4((zx0 + zx1) * 0.5), round4((zz0 + zz1) * 0.5)],
      size: [round4(zx1 - zx0), round4(zz1 - zz0)],
    }];
  }

  const cx0 = Math.max(zx0, Number(coveredBounds.min[0]));
  const cz0 = Math.max(zz0, Number(coveredBounds.min[2]));
  const cx1 = Math.min(zx1, Number(coveredBounds.max[0]));
  const cz1 = Math.min(zz1, Number(coveredBounds.max[2]));

  if (cx1 <= cx0 || cz1 <= cz0) {
    return [{
      min: [round4(zx0), round4(zy0), round4(zz0)],
      max: [round4(zx1), round4(zy1), round4(zz1)],
      center: [round4((zx0 + zx1) * 0.5), round4((zz0 + zz1) * 0.5)],
      size: [round4(zx1 - zx0), round4(zz1 - zz0)],
    }];
  }

  const rects = [];
  const pushRect = (minX, minZ, maxX, maxZ) => {
    const w = maxX - minX;
    const d = maxZ - minZ;
    if (w >= minStripMeters && d >= minStripMeters) {
      rects.push({
        min: [round4(minX), round4(zy0), round4(minZ)],
        max: [round4(maxX), round4(zy1), round4(maxZ)],
        center: [round4((minX + maxX) * 0.5), round4((minZ + maxZ) * 0.5)],
        size: [round4(w), round4(d)],
      });
    }
  };

  // West & East full-height strips
  pushRect(zx0, zz0, cx0, zz1);
  pushRect(cx1, zz0, zx1, zz1);
  // South & North strips between clamped X
  pushRect(cx0, zz0, cx1, cz0);
  pushRect(cx0, cz1, cx1, zz1);

  return rects;
}

export function detectZoneExpansionGap(zone, minGapMeters = 1.0) {
  if (!zone || !zone.bounds) return { expanded: false, uncoveredRects: [] };
  const prevExtent = zone.metadata?.generatedExtent;
  if (!prevExtent?.min || !prevExtent?.max) {
    return { expanded: false, uncoveredRects: [] };
  }
  const dismissed = zone.metadata?.expansionPromptDismissedBounds;
  if (
    dismissed?.min &&
    dismissed?.max &&
    Math.abs(dismissed.min[0] - zone.bounds.min[0]) < 1e-3 &&
    Math.abs(dismissed.min[2] - zone.bounds.min[2]) < 1e-3 &&
    Math.abs(dismissed.max[0] - zone.bounds.max[0]) < 1e-3 &&
    Math.abs(dismissed.max[2] - zone.bounds.max[2]) < 1e-3
  ) {
    return { expanded: false, uncoveredRects: [] };
  }

  const uncoveredRects = computeUncoveredRectangles(zone.bounds, prevExtent, minGapMeters);
  if (uncoveredRects.length === 0) {
    return { expanded: false, uncoveredRects: [] };
  }
  const uncoveredAreaM2 = round4(
    uncoveredRects.reduce((sum, r) => sum + r.size[0] * r.size[1], 0)
  );
  return {
    expanded: true,
    zoneId: zone.zoneId,
    zoneName: zone.name || zone.zoneId,
    prevExtent,
    currentBounds: zone.bounds,
    uncoveredRects,
    uncoveredAreaM2,
    uncoveredAreaHa: round4(uncoveredAreaM2 / 10000),
  };
}

/**
 * 4x4 sector spatial coverage diagnostics (ground/terrain coverage % + per-sector object distribution).
 */
export function computeZoneCoverageReport(
  zoneBounds,
  { proceduralObjects = [], objects = [], foliagePositions = [], targetDensityPerHa = null } = {}
) {
  const b = zoneBounds && zoneBounds.min && zoneBounds.max
    ? zoneBounds
    : { min: [-50, 0, -50], max: [50, 50, 50] };
  const minX = Number(b.min[0]) || 0;
  const maxX = Math.max(minX + 1, Number(b.max[0]) || minX + 1);
  const minZ = Number(b.min[2]) || 0;
  const maxZ = Math.max(minZ + 1, Number(b.max[2]) || minZ + 1);
  const zoneW = maxX - minX;
  const zoneD = maxZ - minZ;

  const surfaceRects = [];
  for (const proc of proceduralObjects || []) {
    const type = proc?.generator?.type || proc?.type;
    if (type !== 'ground' && type !== 'terrain') continue;
    const p = proc?.generator?.params || {};
    if (!Array.isArray(p.size) || !Array.isArray(p.center)) continue;
    const hw = Math.max(0, Number(p.size[0]) || 0) * 0.5;
    const hd = Math.max(0, Number(p.size[1]) || 0) * 0.5;
    const cx = Number(p.center[0]) || 0;
    const cz = Number(p.center[1]) || 0;
    surfaceRects.push({ minX: cx - hw, maxX: cx + hw, minZ: cz - hd, maxZ: cz + hd });
  }

  const pointCoveredBySurface = (wx, wz) =>
    surfaceRects.some(
      (r) => wx >= r.minX - 1e-4 && wx <= r.maxX + 1e-4 && wz >= r.minZ - 1e-4 && wz <= r.maxZ + 1e-4
    );

  // Sample 20x20 grid (5x5 sub-samples per 4x4 sector) for exact groundCoveragePct
  const gridN = 20;
  let totalSamples = 0;
  let coveredSamples = 0;

  const sectorW = zoneW / 4;
  const sectorD = zoneD / 4;
  const sectors = [];
  for (let row = 0; row < 4; row += 1) {
    const rowCells = [];
    const sz0 = minZ + row * sectorD;
    const sz1 = sz0 + sectorD;
    for (let col = 0; col < 4; col += 1) {
      const sx0 = minX + col * sectorW;
      const sx1 = sx0 + sectorW;
      let cellTotal = 0;
      let cellCovered = 0;
      for (let subZ = 0; subZ < 5; subZ += 1) {
        const wz = sz0 + ((subZ + 0.5) / 5) * sectorD;
        for (let subX = 0; subX < 5; subX += 1) {
          const wx = sx0 + ((subX + 0.5) / 5) * sectorW;
          cellTotal += 1;
          totalSamples += 1;
          if (pointCoveredBySurface(wx, wz)) {
            cellCovered += 1;
            coveredSamples += 1;
          }
        }
      }
      rowCells.push({
        row,
        col,
        bounds: {
          min: [round4(sx0), Number(b.min[1]) || 0, round4(sz0)],
          max: [round4(sx1), Number(b.max[1]) || 50, round4(sz1)],
        },
        center: [round4((sx0 + sx1) * 0.5), round4((sz0 + sz1) * 0.5)],
        size: [round4(sectorW), round4(sectorD)],
        groundCoveragePct: Math.round((cellCovered / cellTotal) * 100),
        groundCovered: cellCovered / cellTotal >= 0.95,
        count: 0,
        densityRatio: 1,
        isSparse: false,
      });
    }
    sectors.push(rowCells);
  }

  const allPoints = [];
  for (const obj of objects || []) {
    if (obj?.type === 'building' || obj?.type === 'group') continue;
    const pos = obj?.position || obj?.transform?.position;
    if (Array.isArray(pos) && pos.length >= 3) {
      allPoints.push([Number(pos[0]), Number(pos[2])]);
    }
  }
  for (const fp of foliagePositions || []) {
    if (Array.isArray(fp) && fp.length >= 2) {
      allPoints.push([Number(fp[0]), Number(fp[fp.length >= 3 ? 2 : 1])]);
    }
  }

  for (const [wx, wz] of allPoints) {
    if (wx < minX - 1e-4 || wx > maxX + 1e-4 || wz < minZ - 1e-4 || wz > maxZ + 1e-4) continue;
    const col = Math.min(3, Math.max(0, Math.floor(((wx - minX) / zoneW) * 4)));
    const row = Math.min(3, Math.max(0, Math.floor(((wz - minZ) / zoneD) * 4)));
    sectors[row][col].count += 1;
  }

  const totalObjects = allPoints.length;
  const avgPerSector = totalObjects > 0 ? totalObjects / 16 : 0;
  const sectorAreaHa = (sectorW * sectorD) / 10000;
  const expectedPerSector =
    Number.isFinite(targetDensityPerHa) && targetDensityPerHa > 0
      ? targetDensityPerHa * sectorAreaHa
      : avgPerSector;

  const sparseSectors = [];
  for (const rowCells of sectors) {
    for (const cell of rowCells) {
      if (expectedPerSector >= 0.5) {
        cell.densityRatio = round4(cell.count / expectedPerSector);
        cell.isSparse = cell.densityRatio < 0.5;
      } else {
        cell.densityRatio = 1;
        cell.isSparse = false;
      }
      if (cell.isSparse || !cell.groundCovered) {
        sparseSectors.push(cell);
      }
    }
  }

  const groundCoveragePct =
    totalSamples > 0 ? Math.round((coveredSamples / totalSamples) * 100) : 0;
  const underCovered =
    groundCoveragePct < 95 || sparseSectors.some((s) => s.isSparse);

  const warnings = [];
  if (groundCoveragePct < 95) {
    warnings.push(`Mặt đất/Terrain chỉ phủ ${groundCoveragePct}% diện tích Zone (< 95%).`);
  }
  const sparseCount = sparseSectors.filter((s) => s.isSparse).length;
  if (sparseCount > 0) {
    warnings.push(`${sparseCount}/16 ô vùng có mật độ Object < 50% trung bình Zone.`);
  }

  return {
    groundCoveragePct,
    totalObjects,
    avgPerSector: round4(avgPerSector),
    sectors,
    sparseSectors,
    sparseSectorCount: sparseCount,
    underCovered,
    warnings,
  };
}

/**
 * Build a completion plan targeting uncovered ground + sparse (<50%) sectors.
 */
export function buildAutoCompleteGapPlan(
  report,
  zoneBounds,
  { basePlan = null, assetCatalog = [], seed = 12345 } = {}
) {
  const b = zoneBounds && zoneBounds.min && zoneBounds.max
    ? zoneBounds
    : { min: [-50, 0, -50], max: [50, 50, 50] };
  const zoneW = Math.max(10, round4(b.max[0] - b.min[0]));
  const zoneD = Math.max(10, round4(b.max[2] - b.min[2]));
  const cx = round4((b.min[0] + b.max[0]) * 0.5);
  const cz = round4((b.min[2] + b.max[2]) * 0.5);

  const nextPlan = basePlan ? JSON.parse(JSON.stringify(basePlan)) : {
    summary: 'Auto-Complete Zone Coverage',
    seed,
    target: { mode: 'whole_zone', zoneId: null, bounds: b },
    ops: [],
  };
  nextPlan.ops = Array.isArray(nextPlan.ops) ? nextPlan.ops : [];

  if (!report || report.groundCoveragePct < 95) {
    const existingGroundIdx = nextPlan.ops.findIndex(
      (op) => op.op === 'generate' && (op.generator === 'ground' || op.generator === 'terrain')
    );
    if (existingGroundIdx >= 0) {
      const g = nextPlan.ops[existingGroundIdx];
      g.params = { ...(g.params || {}), size: [zoneW, zoneD], center: [cx, cz], coverZone: true };
    } else {
      nextPlan.ops.unshift({
        op: 'generate',
        generator: 'ground',
        name: 'AutoComplete_Ground',
        params: { size: [zoneW, zoneD], center: [cx, cz], preset: 'grass', tile: 4, coverZone: true },
      });
    }
  }

  // Pick foliage/nature/prop asset to fill sparse sectors
  let fillAssetId = null;
  for (const op of nextPlan.ops) {
    if ((op.op === 'scatter' || op.op === 'place') && op.assetId) {
      fillAssetId = op.assetId;
      break;
    }
  }
  if (!fillAssetId && Array.isArray(assetCatalog) && assetCatalog.length > 0) {
    const nature = assetCatalog.find(
      (a) =>
        (!a.type || a.type === 'model') &&
        ['foliage', 'nature', 'rock', 'prop'].includes(a.role)
    ) || assetCatalog.find((a) => !a.type || a.type === 'model');
    fillAssetId = nature?.assetId || null;
  }

  if (fillAssetId && report?.sectors) {
    const targetPerSector = Math.max(4, Math.ceil(report.avgPerSector || 6));
    let sparseIdx = 0;
    for (const rowCells of report.sectors) {
      for (const cell of rowCells) {
        if (!cell.isSparse) continue;
        const needed = Math.max(2, targetPerSector - cell.count);
        nextPlan.ops.push({
          op: 'scatter',
          assetId: fillAssetId,
          count: needed,
          region: {
            type: 'rect',
            center: cell.center,
            size: cell.size,
          },
          minSpacing: 2.5,
          snapTo: 'ground',
          randomRotationY: true,
          scaleRange: [0.85, 1.25],
          seed: computeTileSeed(seed, `ac_${cell.row}_${cell.col}`, sparseIdx),
        });
        sparseIdx += 1;
      }
    }
  }

  return nextPlan;
}
