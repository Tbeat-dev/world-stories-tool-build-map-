/**
 * Phase 5+: Asset Role, Style, Module, Pivot, Facing & Material Analyzer
 * - Provides fast deterministic heuristic + Three.js geometry/material analysis.
 * - Optional Vision fusion when LLM Vision analysis is supplied.
 */

export const ASSET_ROLES = [
  'wall',
  'corner',
  'door',
  'window',
  'floor',
  'roof',
  'pillar',
  'stairs',
  'tree',
  'rock',
  'grass',
  'bush',
  'fence',
  'building',
  'prop',
  'character',
  'other',
];

export const PIVOT_TYPES = ['bottom_center', 'center', 'corner'];
export const FACING_DIRECTIONS = ['+Z', '-Z', '+X', '-X', 'none'];

const ROLE_RULES = [
  { role: 'door', re: /\b(door|doorway|entrance|portal|archway)\b/i },
  { role: 'window', re: /\b(window|shutter|casement)\b/i },
  { role: 'corner', re: /\b(corner|edge_wall)\b/i },
  { role: 'roof', re: /\b(roof|gable|shingle|chimney|awning)\b/i },
  { role: 'floor', re: /\b(floor|ground_tile|slab|plank|deck|pavement|road)\b/i },
  { role: 'wall', re: /\b(wall|facade|brick_wall|exterior_wall|interior_wall)\b/i },
  { role: 'pillar', re: /\b(pillar|column|post|beam)\b/i },
  { role: 'stairs', re: /\b(stair|stairs|step|ramp|ladder)\b/i },
  { role: 'building', re: /\b(house|cabin|hut|cottage|villa|building|tower|barn|castle|shop)\b/i },
  { role: 'fence', re: /\b(fence|gate|palisade|railing|barrier)\b/i },
  { role: 'tree', re: /\b(tree|pine|oak|birch|maple|palm|sapling)\b/i },
  { role: 'rock', re: /\b(rock|stone|boulder|cliff|pebble)\b/i },
  { role: 'grass', re: /\b(grass|fern|weed|herb|reed)\b/i },
  { role: 'bush', re: /\b(bush|shrub|hedge)\b/i },
  { role: 'character', re: /\b(character|hero|npc|enemy|warrior|skeleton|barbarian|player)\b/i },
  { role: 'prop', re: /\b(crate|box|chest|barrel|cart|lamp|lantern|bench|table|chair|prop)\b/i },
];

const STYLE_RULES = [
  { style: 'brick', re: /\b(brick|masonry|terracotta)\b/i },
  { style: 'stone', re: /\b(stone|rock|cobble|slate|granite|marble)\b/i },
  { style: 'wood', re: /\b(wood|timber|oak|pine|log|plank|rustic|cabin)\b/i },
  { style: 'metal', re: /\b(metal|iron|steel|brass|copper|sci_fi|scifi)\b/i },
  { style: 'medieval', re: /\b(medieval|fantasy|castle|tavern|village)\b/i },
  { style: 'modern', re: /\b(modern|urban|concrete|glass|office)\b/i },
  { style: 'nature', re: /\b(tree|pine|oak|grass|bush|fern|forest|leaf|foliage)\b/i },
];

const RADIAL_ROLES = new Set(['tree', 'rock', 'grass', 'bush', 'other']);
const ARCHITECTURAL_ROLES = new Set(['wall', 'corner', 'door', 'window', 'floor', 'roof', 'pillar', 'stairs']);

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function inferRoleFromText(name = '', path = '', tags = []) {
  const hay = `${String(name || '')} ${String(path || '')} ${(Array.isArray(tags) ? tags : []).join(' ')}`
    .replace(/[_/.\-]+/g, ' ');
  for (const rule of ROLE_RULES) {
    if (rule.re.test(hay)) return rule.role;
  }
  return 'prop';
}

export function inferStyleFromText(name = '', path = '', tags = []) {
  const hay = `${String(name || '')} ${String(path || '')} ${(Array.isArray(tags) ? tags : []).join(' ')}`
    .replace(/[_/.\-]+/g, ' ');
  for (const rule of STYLE_RULES) {
    if (rule.re.test(hay)) return rule.style;
  }
  return 'standard';
}

export function normalizeHexColor(val, fallback = '#cbd5e1') {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    return val.trim().toLowerCase();
  }
  return fallback;
}

export function normalizeAssetMaterials(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const m of rawList) {
    if (!m || typeof m !== 'object') continue;
    const name = String(m.name || m.materialName || `Mat_${out.length + 1}`).trim().slice(0, 60);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const roughness = Number.isFinite(Number(m.roughness))
      ? round4(Math.max(0, Math.min(1, Number(m.roughness))))
      : 0.7;
    const metalness = Number.isFinite(Number(m.metalness))
      ? round4(Math.max(0, Math.min(1, Number(m.metalness))))
      : 0.05;
    out.push({
      name,
      color: normalizeHexColor(m.color, '#cbd5e1'),
      roughness,
      metalness,
    });
  }
  return out;
}

export function extractMaterialsAndInfoFromThreeObject(root) {
  if (!root || typeof root.traverse !== 'function') {
    return { meshNames: [], materialInfos: [], minY: 0 };
  }
  const meshNames = [];
  const matMap = new Map();
  let minY = Number.POSITIVE_INFINITY;

  root.traverse((node) => {
    if (!node?.isMesh) return;
    if (node.name) meshNames.push(node.name);
    if (node.geometry) {
      if (!node.geometry.boundingBox && typeof node.geometry.computeBoundingBox === 'function') {
        node.geometry.computeBoundingBox();
      }
      if (node.geometry.boundingBox) {
        minY = Math.min(minY, node.geometry.boundingBox.min.y);
      }
    }
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const mat of mats) {
      if (!mat) continue;
      const matName = String(mat.name || `Material_${matMap.size + 1}`).trim();
      if (matMap.has(matName)) continue;
      let hex = '#cbd5e1';
      if (mat.color && typeof mat.color.getHexString === 'function') {
        hex = `#${mat.color.getHexString()}`;
      }
      matMap.set(matName, {
        name: matName,
        color: hex,
        roughness: Number.isFinite(mat.roughness) ? round4(mat.roughness) : 0.7,
        metalness: Number.isFinite(mat.metalness) ? round4(mat.metalness) : 0.05,
      });
    }
  });

  return {
    meshNames,
    materialInfos: Array.from(matMap.values()),
    minY: Number.isFinite(minY) ? round4(minY) : 0,
  };
}

function inferDefaultMaterialSwatch(role, style) {
  const colorByStyle = {
    brick: '#b45309',
    stone: '#64748b',
    wood: '#92400e',
    metal: '#94a3b8',
    nature: '#4d7c0f',
    medieval: '#a16207',
    modern: '#cbd5e1',
    standard: '#9ca3af',
  };
  return [
    {
      name: `${role}_${style}_mat`,
      color: colorByStyle[style] || '#9ca3af',
      roughness: style === 'metal' ? 0.35 : 0.78,
      metalness: style === 'metal' ? 0.75 : 0.05,
    },
  ];
}

export function analyzeAssetMetadata(
  asset,
  { meshNames = [], materialInfos = [], minY = 0, visionAnalysis = null } = {}
) {
  const name = String(asset?.name || '');
  const path = String(asset?.path || '');
  const tags = Array.isArray(asset?.tags) ? asset.tags : [];
  const size = Array.isArray(asset?.size) && asset.size.length === 3 ? asset.size : [2, 2, 2];

  const visionRole =
    visionAnalysis?.role && ASSET_ROLES.includes(visionAnalysis.role)
      ? visionAnalysis.role
      : visionAnalysis?.category && ASSET_ROLES.includes(visionAnalysis.category)
      ? visionAnalysis.category
      : null;

  const role =
    visionRole ||
    (asset?.role && ASSET_ROLES.includes(asset.role) && asset.confirmed ? asset.role : null) ||
    inferRoleFromText(name, `${path} ${meshNames.join(' ')}`, tags);

  const style =
    (typeof visionAnalysis?.style === 'string' && visionAnalysis.style.trim()) ||
    inferStyleFromText(name, path, tags);

  const moduleDims = {
    width: round4(Math.max(0.05, Number(asset?.module?.width ?? size[0]) || 2)),
    height: round4(Math.max(0.05, Number(asset?.module?.height ?? size[1]) || 2)),
    depth: round4(Math.max(0.05, Number(asset?.module?.depth ?? size[2]) || 2)),
  };

  let pivot = asset?.pivot;
  if (!PIVOT_TYPES.includes(pivot)) {
    if (role === 'corner') pivot = 'corner';
    else if (Math.abs(minY) <= 0.15 || (asset?.placement || 'ground') === 'ground') pivot = 'bottom_center';
    else pivot = 'center';
  }

  let facing = asset?.facing;
  if (!FACING_DIRECTIONS.includes(facing)) {
    facing = RADIAL_ROLES.has(role) ? 'none' : '+Z';
  }

  const parsedMaterials = normalizeAssetMaterials(materialInfos);
  const existingMaterials = normalizeAssetMaterials(asset?.materials);
  const materials =
    parsedMaterials.length > 0
      ? parsedMaterials
      : existingMaterials.length > 0
      ? existingMaterials
      : inferDefaultMaterialSwatch(role, style);

  const mergedTags = Array.from(
    new Set([
      ...tags.map((t) => String(t).toLowerCase()),
      role,
      style !== 'standard' ? style : null,
      ...(ARCHITECTURAL_ROLES.has(role) ? ['modular'] : []),
      ...(Array.isArray(visionAnalysis?.tags) ? visionAnalysis.tags.map((t) => String(t).toLowerCase()) : []),
    ].filter(Boolean))
  );

  return {
    role,
    style,
    module: moduleDims,
    pivot,
    facing,
    materials,
    tags: mergedTags,
    placement: visionAnalysis?.placement || asset?.placement || 'ground',
    analysis: {
      source: visionAnalysis ? 'vision+heuristic' : 'heuristic',
      confidence: Number.isFinite(visionAnalysis?.confidence)
        ? round4(visionAnalysis.confidence)
        : 0.85,
      analyzedAt: Date.now(),
      meshCount: meshNames.length,
    },
  };
}
