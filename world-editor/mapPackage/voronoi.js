/**
 * Exact bounded 2D Voronoi polygon partitioning via Sutherland-Hodgman half-plane clipping.
 * Used to turn Sylvan 7-biome seed coordinates into valid simple Region polygons covering [-worldHalf, worldHalf]^2.
 */

const VERTEX_EPS = 1e-5;

function clipPolygonHalfPlane(poly, nx, nz, c) {
  if (!poly || poly.length === 0) return [];
  const out = [];
  const evalPt = (p) => nx * p[0] + nz * p[1] + c;

  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const va = evalPt(a);
    const vb = evalPt(b);
    const insideA = va <= 1e-9;
    const insideB = vb <= 1e-9;

    if (insideA && insideB) {
      out.push(b);
    } else if (insideA && !insideB) {
      const denom = va - vb;
      if (Math.abs(denom) > 1e-12) {
        const t = Math.max(0, Math.min(1, va / denom));
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    } else if (!insideA && insideB) {
      const denom = va - vb;
      if (Math.abs(denom) > 1e-12) {
        const t = Math.max(0, Math.min(1, va / denom));
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      out.push(b);
    }
  }

  // Deduplicate near-identical consecutive vertices
  const cleaned = [];
  for (const pt of out) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > VERTEX_EPS) {
      cleaned.push([Math.round(pt[0] * 10000) / 10000, Math.round(pt[1] * 10000) / 10000]);
    }
  }
  if (cleaned.length > 1) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= VERTEX_EPS) {
      cleaned.pop();
    }
  }
  return cleaned;
}

export function extractBiomeSeedXZ(biome, index = 0) {
  const x = Number(
    biome?.cx ?? biome?.x ?? biome?.center?.[0] ?? biome?.seedPos?.[0] ?? biome?.landmark?.[0] ?? 0
  );
  const z = Number(
    biome?.cz ?? biome?.z ?? biome?.center?.[1] ?? biome?.seedPos?.[1] ?? biome?.landmark?.[2] ?? biome?.landmark?.[1] ?? 0
  );
  return [Number.isFinite(x) ? x : index * 10, Number.isFinite(z) ? z : 0];
}

/**
 * Computes clipped convex Voronoi polygons covering `bounds` for a list of seed items.
 */
export function computeClippedVoronoiPolygons(items = [], bounds = { minX: -180, minZ: -180, maxX: 180, maxZ: 180 }) {
  const minX = Number(bounds.minX ?? -180);
  const minZ = Number(bounds.minZ ?? -180);
  const maxX = Number(bounds.maxX ?? 180);
  const maxZ = Number(bounds.maxZ ?? 180);
  const baseBox = [
    [minX, minZ],
    [maxX, minZ],
    [maxX, maxZ],
    [minX, maxZ],
  ];

  const seeds = items.map((item, idx) => ({
    index: idx,
    item,
    xz: extractBiomeSeedXZ(item, idx),
  }));

  return seeds.map((target) => {
    let poly = baseBox.map((p) => [...p]);
    const [sx, sz] = target.xz;
    for (const other of seeds) {
      if (other.index === target.index) continue;
      const [tx, tz] = other.xz;
      const dx = tx - sx;
      const dz = tz - sz;
      if (Math.hypot(dx, dz) <= 1e-6) continue;
      const mx = (sx + tx) * 0.5;
      const mz = (sz + tz) * 0.5;
      // Half-plane: (x - mx)*dx + (z - mz)*dz <= 0  <=>  dx*x + dz*z - (dx*mx + dz*mz) <= 0
      poly = clipPolygonHalfPlane(poly, dx, dz, -(dx * mx + dz * mz));
      if (poly.length < 3) break;
    }
    return {
      index: target.index,
      biome: target.item,
      seedXZ: target.xz,
      points: poly,
    };
  });
}
