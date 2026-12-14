/**
 * Sylvan 7-Biome Map Package Adapter (`sylvan_map_v1`)
 * Handles `map_manifest.json` v1.0.0 archives (`sylvan_open_world_map_1.zip`).
 */

import { registerMapPackageAdapter } from './registry.js';

export const SYLVAN_ADAPTER_ID = 'sylvan_map_v1';

/**
 * Converts a packed 24-bit integer RGB value (e.g. 3227689) to `#rrggbb`.
 */
export function hexIntToCssHex(value, fallback = '#ffffff') {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(0, Math.min(0xffffff, Math.round(n))) >>> 0;
  return `#${clamped.toString(16).padStart(6, '0')}`;
}

export function srgbChannelToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function hexIntToLinearRgb(value) {
  const css = hexIntToCssHex(value, '#ffffff');
  const r = parseInt(css.slice(1, 3), 16) / 255;
  const g = parseInt(css.slice(3, 5), 16) / 255;
  const b = parseInt(css.slice(5, 7), 16) / 255;
  return [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)];
}

export function normalizeArchiveRel(relPath, rootPrefix = '') {
  const clean = String(relPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  return rootPrefix ? `${rootPrefix}${clean}` : clean;
}

export const SYLVAN_MAP_ADAPTER = {
  id: SYLVAN_ADAPTER_ID,
  label: 'Sylvan 7-Biome Map Package (v1.0)',

  matchArchive(reader, { hasRel }) {
    return hasRel('map_manifest.json');
  },

  async dryRun(reader, worldState = null, {
    rootPrefix = '',
    totalUncompressedBytes = 0,
    totalCompressedBytes = 0,
    onProgress = null,
    signal = null,
  } = {}) {
    if (signal?.aborted) return { ok: false, canceled: true, errors: ['Đã hủy kiểm tra gói map.'] };

    onProgress?.({ phase: 'manifest', current: 1, total: 3, label: 'Đang đọc map_manifest.json…' });
    const manifestPath = normalizeArchiveRel('map_manifest.json', rootPrefix);
    let manifest;
    try {
      manifest = JSON.parse(await reader.readEntryText(manifestPath, { signal }));
    } catch (error) {
      return { ok: false, errors: [`Không đọc được map_manifest.json: ${error.message}`] };
    }

    const errors = [];
    const warnings = [];
    if (!manifest || typeof manifest !== 'object') {
      return { ok: false, errors: ['map_manifest.json không phải JSON object hợp lệ.'] };
    }
    if (!Number.isFinite(Number(manifest.worldSize)) || Number(manifest.worldSize) <= 0) {
      errors.push('map_manifest.json thiếu worldSize hợp lệ.');
    }

    const filesMap = manifest.files && typeof manifest.files === 'object' ? manifest.files : {};
    const heightmapPath = filesMap.heightmap || 'terrain/heightmap.png';
    const splatPath = filesMap.splatMap || filesMap.splat || 'terrain/splat_map.png';
    const terrainGlbPath = filesMap.terrainGlb || filesMap.terrain || 'terrain/terrain.glb';
    const sanctumGlbPath = filesMap.sanctumGlb || filesMap.sanctum || 'sanctum/sanctum_structures.glb';

    const hasPath = (rel) => Boolean(rel && reader.has(normalizeArchiveRel(rel, rootPrefix)));

    const hasHeightmap = hasPath(heightmapPath);
    const hasSplat = hasPath(splatPath);
    const hasTerrainGlb = hasPath(terrainGlbPath);
    const hasSanctumGlb = hasPath(sanctumGlbPath);

    if (!hasHeightmap && !hasTerrainGlb) {
      errors.push('Thiếu cả terrain/heightmap.png lẫn terrain/terrain.glb trong gói.');
    }
    if (!hasSplat) warnings.push('Thiếu terrain/splat_map.png — sẽ dùng trộn theo độ cao/dốc mặc định.');

    // Verify all recipe .gltf/.glb entries exist in Central Directory
    onProgress?.({ phase: 'recipes', current: 2, total: 3, label: 'Kiểm tra công thức & đường dẫn tài nguyên…' });
    const recipes = manifest.recipes && typeof manifest.recipes === 'object' ? manifest.recipes : {};
    const recipeList = Object.values(recipes);
    const missingRecipes = [];
    const referencedModelPaths = new Set();
    for (const r of recipeList) {
      const p = r?.gltf;
      if (!p) continue;
      referencedModelPaths.add(p);
      if (!hasPath(p)) missingRecipes.push(p);
    }
    if (missingRecipes.length) {
      warnings.push(`${missingRecipes.length} tệp glTF trong recipes không có trong gói (${missingRecipes.slice(0, 3).join(', ')}).`);
    }

    const biomes = Array.isArray(manifest.biomes) ? manifest.biomes : [];
    const trails = Array.isArray(manifest.trails) ? manifest.trails : [];
    const pools = Array.isArray(manifest.pools) ? manifest.pools : [];
    const placements = Array.isArray(manifest.placements) ? manifest.placements : [];
    const structures = manifest.structures && typeof manifest.structures === 'object' ? manifest.structures : {};
    const pillars = Array.isArray(structures.pillars) ? structures.pillars : [];
    const braziers = Array.isArray(structures.braziers) ? structures.braziers : [];
    const stelae = Array.isArray(structures.stelae) ? structures.stelae : [];

    // Estimate storage & large-texture warnings from Central Directory
    let estimatedBytes = totalUncompressedBytes;
    if (!estimatedBytes) {
      for (const entry of reader.entries.values()) estimatedBytes += entry.uncompressedSize || 0;
    }
    const largeEntries = [];
    const terrainTexEntries = [];
    const customTexEntries = [];
    for (const [name, entry] of reader.entries.entries()) {
      const rel = rootPrefix && name.startsWith(rootPrefix) ? name.slice(rootPrefix.length) : name;
      if (entry.uncompressedSize >= 3 * 1024 * 1024) {
        largeEntries.push({ path: rel, bytes: entry.uncompressedSize });
      }
      if (/^terrain\/textures\/.+\.(png|jpe?g|webp)$/i.test(rel)) terrainTexEntries.push(rel);
      if (/^assets\/custom_textures\/.+\.(png|jpe?g|webp)$/i.test(rel)) customTexEntries.push(rel);
    }
    if (largeEntries.length > 0) {
      warnings.push(`${largeEntries.length} texture dung lượng lớn (>= 3 MB, ví dụ ${largeEntries[0].path}) sẽ được khử trùng lặp SHA-256.`);
    }

    let quotaEstimate = null;
    if (globalThis.navigator?.storage?.estimate) {
      try {
        quotaEstimate = await navigator.storage.estimate();
        const quota = quotaEstimate?.quota || 0;
        const used = quotaEstimate?.usage || 0;
        if (quota > 0 && used + estimatedBytes > quota * 0.85) {
          warnings.push(`Dung lượng giải nén (~${Math.round(estimatedBytes / 1024 / 1024)} MB) tiến gần hạn mức IndexedDB trình duyệt.`);
        }
      } catch {
        // Ignore unavailable StorageManager
      }
    }

    onProgress?.({ phase: 'done', current: 3, total: 3, label: 'Hoàn tất kiểm tra Dry-Run.' });

    const existingObjects = worldState?.getObjects?.()?.length || 0;
    const existingTerrains = worldState?.getTerrains?.()?.length || 0;

    return {
      ok: errors.length === 0,
      readOnly: true,
      adapterId: SYLVAN_ADAPTER_ID,
      adapterLabel: this.label,
      rootPrefix,
      packageName: manifest.name || 'Sylvan Map',
      version: manifest.version || '1.0.0',
      seed: manifest.seed ?? 1,
      worldSize: Number(manifest.worldSize) || 360,
      worldHalf: Number(manifest.worldHalf) || (Number(manifest.worldSize) || 360) / 2,
      waterLevel: Number(manifest.waterLevel ?? 0),
      heightRange: {
        minY: Number(manifest.heightRange?.minY ?? 0),
        maxY: Number(manifest.heightRange?.maxY ?? 20),
      },
      estimatedBytes,
      compressedBytes: totalCompressedBytes,
      quotaEstimate,
      counts: {
        entries: reader.entries.size,
        biomes: biomes.length,
        trails: trails.length,
        pools: pools.length,
        recipes: recipeList.length,
        uniqueModels: referencedModelPaths.size,
        placements: placements.length,
        pillars: pillars.length,
        braziers: braziers.length,
        stelae: stelae.length,
        terrainTextures: terrainTexEntries.length,
        customTextures: customTexEntries.length,
      },
      capabilities: {
        hasHeightmap,
        hasSplat,
        hasTerrainGlb,
        hasSanctumGlb,
      },
      paths: {
        heightmapPath,
        splatPath,
        terrainGlbPath,
        sanctumGlbPath,
        terrainTextures: terrainTexEntries,
        customTextures: customTexEntries,
      },
      existingWorldSummary: {
        objects: existingObjects,
        terrains: existingTerrains,
      },
      manifest,
      warnings,
      errors,
      _reader: reader,
    };
  },

  async importPackage(dryRun, worldState, options = {}) {
    const { importSylvanMapPackage } = await import('./sylvanImporter.js');
    return await importSylvanMapPackage(dryRun, worldState, options);
  },
};

registerMapPackageAdapter(SYLVAN_MAP_ADAPTER);
