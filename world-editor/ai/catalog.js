/**
 * Phase 5: Asset Catalog & Starter GLB Pack Helpers
 * - Auto-suggests semantic tags from asset filenames/paths.
 * - Computes canonical bounding-box size & footprintRadius.
 * - Normalizes Asset Catalog metadata cleanly so WorldState serialization stays deterministic.
 * - Filters sensitive fields (paths, binary refs) before passing catalog to LLM.
 */

export const PLACEMENT_TYPES = ['ground', 'surface', 'air'];

const TAG_SYNONYMS = [
  { match: /\b(tree|pine|oak|birch|maple|palm|sapling)\b/i, tags: ['tree', 'nature', 'forest'] },
  { match: /\b(rock|stone|boulder|cliff|pebble)\b/i, tags: ['rock', 'stone', 'nature'] },
  { match: /\b(grass|fern|weed|herb|reed)\b/i, tags: ['grass', 'foliage', 'nature'] },
  { match: /\b(bush|shrub|hedge)\b/i, tags: ['bush', 'foliage', 'nature'] },
  { match: /\b(house|cabin|hut|cottage|home|villa|building|tower)\b/i, tags: ['house', 'building', 'village'] },
  { match: /\b(fence|wall|gate|palisade|railing)\b/i, tags: ['fence', 'prop', 'village'] },
  { match: /\b(crate|box|chest|barrel|prop|barrel|cart)\b/i, tags: ['crate', 'prop'] },
  { match: /\b(barbarian|warrior|skeleton|hero|npc|character|enemy)\b/i, tags: ['character', 'entity'] },
];

const KNOWN_CATALOG_DEFAULTS = {
  asset_tree_001: {
    tags: ['tree', 'nature', 'forest'],
    size: [3.2, 8.5, 3.1],
    footprintRadius: 1.6,
    defaultScale: 1.0,
    placement: 'ground',
  },
  asset_rock_001: {
    tags: ['rock', 'stone', 'nature'],
    size: [2.2, 1.5, 2.0],
    footprintRadius: 1.1,
    defaultScale: 1.0,
    placement: 'ground',
  },
  asset_grass_001: {
    tags: ['grass', 'foliage', 'nature'],
    size: [1.0, 0.6, 1.0],
    footprintRadius: 0.45,
    defaultScale: 1.0,
    placement: 'ground',
  },
  asset_house_001: {
    tags: ['house', 'building', 'village'],
    size: [6.0, 5.5, 6.0],
    footprintRadius: 3.4,
    defaultScale: 1.0,
    placement: 'ground',
  },
  asset_fence_001: {
    tags: ['fence', 'prop', 'village'],
    size: [2.0, 1.2, 0.3],
    footprintRadius: 0.85,
    defaultScale: 1.0,
    placement: 'ground',
  },
  asset_bush_001: {
    tags: ['bush', 'foliage', 'nature'],
    size: [1.8, 1.4, 1.8],
    footprintRadius: 0.9,
    defaultScale: 1.0,
    placement: 'ground',
  },
  asset_crate_001: {
    tags: ['crate', 'prop'],
    size: [1.2, 1.2, 1.2],
    footprintRadius: 0.7,
    defaultScale: 1.0,
    placement: 'ground',
  },
};

export const STARTER_PACK_ASSETS = [
  {
    assetId: 'asset_rock_001',
    name: 'rock_001',
    path: 'assets/models/environment/rock_001.glb',
    ...KNOWN_CATALOG_DEFAULTS.asset_rock_001,
  },
  {
    assetId: 'asset_grass_001',
    name: 'grass_001',
    path: 'assets/models/environment/grass_001.glb',
    ...KNOWN_CATALOG_DEFAULTS.asset_grass_001,
  },
  {
    assetId: 'asset_house_001',
    name: 'house_001',
    path: 'assets/models/environment/house_001.glb',
    ...KNOWN_CATALOG_DEFAULTS.asset_house_001,
  },
  {
    assetId: 'asset_fence_001',
    name: 'fence_001',
    path: 'assets/models/environment/fence_001.glb',
    ...KNOWN_CATALOG_DEFAULTS.asset_fence_001,
  },
  {
    assetId: 'asset_bush_001',
    name: 'bush_001',
    path: 'assets/models/environment/bush_001.glb',
    ...KNOWN_CATALOG_DEFAULTS.asset_bush_001,
  },
  {
    assetId: 'asset_crate_001',
    name: 'crate_001',
    path: 'assets/models/environment/crate_001.glb',
    ...KNOWN_CATALOG_DEFAULTS.asset_crate_001,
  },
];

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function suggestTagsFromName(name, path = '') {
  const combined = `${String(name || '')} ${String(path || '')}`;
  const tagSet = new Set();

  for (const rule of TAG_SYNONYMS) {
    if (rule.match.test(combined.replace(/[_/.\-]+/g, ' '))) {
      for (const t of rule.tags) tagSet.add(t);
    }
  }

  const tokens = String(name || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t));
  for (const tok of tokens) {
    tagSet.add(tok);
  }

  if (tagSet.size === 0) {
    tagSet.add('prop');
  }
  return Array.from(tagSet);
}

export function computeAssetCatalogFromBox(boxSize) {
  const raw = Array.isArray(boxSize) && boxSize.length === 3 ? boxSize : [2, 2, 2];
  const w = round4(Math.max(0.05, Number(raw[0]) || 1));
  const h = round4(Math.max(0.05, Number(raw[1]) || 1));
  const d = round4(Math.max(0.05, Number(raw[2]) || 1));
  const footprintRadius = round4(Math.max(0.2, Math.max(w, d) * 0.5));
  return {
    size: [w, h, d],
    footprintRadius,
  };
}

export function normalizeAssetCatalog(asset) {
  const known = KNOWN_CATALOG_DEFAULTS[asset?.assetId] || null;

  const rawSize =
    Array.isArray(asset?.size) &&
    asset.size.length === 3 &&
    asset.size.every((n) => Number.isFinite(n) && n > 0)
      ? asset.size
      : known?.size || [2, 2, 2];

  const size = [
    round4(Math.max(0.05, Number(rawSize[0]))),
    round4(Math.max(0.05, Number(rawSize[1]))),
    round4(Math.max(0.05, Number(rawSize[2]))),
  ];

  const defaultRadius = round4(Math.max(0.2, Math.max(size[0], size[2]) * 0.5));
  const footprintRadius =
    Number.isFinite(asset?.footprintRadius) && asset.footprintRadius > 0
      ? round4(Number(asset.footprintRadius))
      : known?.footprintRadius || defaultRadius;

  const defaultScale =
    Number.isFinite(asset?.defaultScale) && asset.defaultScale > 0
      ? round4(Number(asset.defaultScale))
      : known?.defaultScale || 1.0;

  const placement = PLACEMENT_TYPES.includes(asset?.placement)
    ? asset.placement
    : known?.placement || 'ground';

  let tags;
  if (Array.isArray(asset?.tags)) {
    const cleanSet = new Set();
    for (const t of asset.tags) {
      if (typeof t === 'string') {
        const clean = t.trim().toLowerCase();
        if (clean) cleanSet.add(clean);
      }
    }
    tags = Array.from(cleanSet);
  } else {
    tags = known ? [...known.tags] : suggestTagsFromName(asset?.name, asset?.path);
  }

  return {
    assetId: asset.assetId,
    name: asset.name,
    path: asset.path,
    tags,
    size,
    footprintRadius,
    defaultScale,
    placement,
  };
}

export function buildAssetCatalogForLLM(assets) {
  return (assets || []).map((a) => {
    const norm = normalizeAssetCatalog(a);
    return {
      assetId: norm.assetId,
      name: norm.name,
      tags: [...norm.tags],
      size: [...norm.size],
      footprintRadius: norm.footprintRadius,
      defaultScale: norm.defaultScale,
      placement: norm.placement,
    };
  });
}
