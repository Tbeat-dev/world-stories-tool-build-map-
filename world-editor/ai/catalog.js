/**
 * Phase 5: Asset Catalog & Starter GLB Pack Helpers
 * - Auto-suggests semantic tags from asset filenames/paths.
 * - Computes canonical bounding-box size & footprintRadius.
 * - Normalizes Asset Catalog metadata cleanly so WorldState serialization stays deterministic.
 * - Filters sensitive fields (paths, binary refs) before passing catalog to LLM.
 */

import {
  ASSET_ROLES,
  FACING_DIRECTIONS,
  PIVOT_TYPES,
  inferRoleFromText,
  inferStyleFromText,
  normalizeAssetMaterials,
} from './assetAnalyzer.js';

export { ASSET_ROLES, FACING_DIRECTIONS, PIVOT_TYPES };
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

  const role =
    typeof asset?.role === 'string' && ASSET_ROLES.includes(asset.role.trim().toLowerCase())
      ? asset.role.trim().toLowerCase()
      : inferRoleFromText(asset?.name, asset?.path, tags);

  const style =
    typeof asset?.style === 'string' && asset.style.trim()
      ? asset.style.trim().toLowerCase().slice(0, 40)
      : inferStyleFromText(asset?.name, asset?.path, tags);

  const rawMod = asset?.module && typeof asset.module === 'object' ? asset.module : {};
  const moduleDims = {
    width: round4(Math.max(0.05, Number(rawMod.width ?? size[0]) || size[0])),
    height: round4(Math.max(0.05, Number(rawMod.height ?? size[1]) || size[1])),
    depth: round4(Math.max(0.05, Number(rawMod.depth ?? size[2]) || size[2])),
  };

  const pivot = PIVOT_TYPES.includes(asset?.pivot)
    ? asset.pivot
    : role === 'corner'
    ? 'corner'
    : placement === 'ground'
    ? 'bottom_center'
    : 'center';

  const facing = FACING_DIRECTIONS.includes(asset?.facing)
    ? asset.facing
    : ['tree', 'rock', 'grass', 'bush', 'other'].includes(role)
    ? 'none'
    : '+Z';

  const materials = normalizeAssetMaterials(asset?.materials);
  const confirmed = Boolean(asset?.confirmed);
  const analysis =
    asset?.analysis && typeof asset.analysis === 'object' ? { ...asset.analysis } : null;

  const assetType = ['model', 'texture', 'audio', 'hdr', 'material', 'heightmap', 'data'].includes(asset?.type)
    ? asset.type
    : 'model';

  return {
    assetId: asset.assetId,
    name: asset.name,
    path: asset.path,
    tags,
    size,
    footprintRadius,
    defaultScale,
    placement,
    role,
    style,
    module: moduleDims,
    pivot,
    facing,
    materials,
    confirmed,
    analysis,
    type: assetType,
    ...(typeof asset?.materialId === 'string' && asset.materialId ? { materialId: asset.materialId } : {}),
    ...(Array.isArray(asset?.materialSlots) ? { materialSlots: structuredClone(asset.materialSlots) } : {}),
    ...(asset?.materialParams && typeof asset.materialParams === 'object' ? { materialParams: structuredClone(asset.materialParams) } : {}),
    ...(typeof asset?.hash === 'string' ? { hash: asset.hash } : {}),
    ...(typeof asset?.mimeType === 'string' ? { mimeType: asset.mimeType } : {}),
    ...(Number.isFinite(asset?.byteLength) ? { byteLength: Math.max(0, Math.floor(asset.byteLength)) } : {}),
    ...(asset?.importSettings && typeof asset.importSettings === 'object' ? { importSettings: structuredClone(asset.importSettings) } : {}),
    ...(asset?.source && typeof asset.source === 'object' ? { source: structuredClone(asset.source) } : {}),
    ...(typeof asset?.usage === 'string' ? { usage: asset.usage } : {}),
    ...(asset?.status === 'missing' || asset?.status === 'ok' ? { status: asset.status } : {}),
    ...(typeof asset?.missingReason === 'string' && asset.missingReason ? { missingReason: asset.missingReason } : {}),
    ...(asset?.bundleManifest && typeof asset.bundleManifest === 'object' ? { bundleManifest: structuredClone(asset.bundleManifest) } : {}),
    ...(asset?.importMetadata && typeof asset.importMetadata === 'object' ? { importMetadata: structuredClone(asset.importMetadata) } : {}),
    ...(Array.isArray(asset?.missingResources) ? { missingResources: [...asset.missingResources] } : {}),
  };
}

export function buildAssetCatalogForLLM(assets) {
  return (assets || []).filter((a) => !a?.type || a.type === 'model').map((a) => {
    const norm = normalizeAssetCatalog(a);
    return {
      assetId: norm.assetId,
      name: norm.name,
      role: norm.role,
      style: norm.style,
      tags: [...norm.tags],
      size: [...norm.size],
      module: { ...norm.module },
      pivot: norm.pivot,
      facing: norm.facing,
      footprintRadius: norm.footprintRadius,
      defaultScale: norm.defaultScale,
      placement: norm.placement,
      materials: norm.materials.map((m) => ({
        name: m.name,
        color: m.color,
        roughness: m.roughness,
        metalness: m.metalness,
      })),
      confirmed: norm.confirmed,
    };
  });
}
