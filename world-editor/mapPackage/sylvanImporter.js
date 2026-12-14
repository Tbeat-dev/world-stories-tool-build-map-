/**
 * Sylvan 7-Biome Map Package Importer (`sylvan_map_v1`)
 * Stage 3: 513x513 (8x8 chunked) Terrain + Non-premultiplied RGBA Splat (256->512, sum=255)
 *          + terrain.glb parity verification (PKG-4) + static terrain.glb mode.
 */

import { sha256Hex } from '../importers/registry.js';
import { normalizeAssetCatalog } from '../ai/catalog.js';
import { encodeHeightmapRLE } from '../commands.js';
import { createInstanceGroup } from '../instanceGroups.js';
import { OPEN_WORLD_SCHEMA_VERSION, getCellKey } from '../migration.js';
import { DEFAULT_LAYER } from '../state.js';
import {
  saveAssetBundleRecordToIDB,
  saveAssetPackageBatchToIDB,
  saveContentBlobToIDB,
} from '../storage.js';
import { createDefaultPhase7bEnvironment } from '../environment/envVariables.js';
import { getRegionIdsAt, polygonArea } from '../regions.js';
import { computeClippedVoronoiPolygons } from './voronoi.js';
import {
  extractGlbEmbeddedMaterialsAndTextures,
  extractGlbMeshPositions,
  matchSanctumGlbToManifest,
} from './glbInspect.js';
import {
  compareTerrainGridWithGlbVertices,
  decodePngRgbaNonPremultiplied,
  encodeRawRgbaPng,
  heightmapPngToTerrainGrid,
  resampleAndNormalizeSplatRgba,
} from './pngDecoder.js';
import { hexIntToCssHex, hexIntToLinearRgb, normalizeArchiveRel } from './sylvanAdapter.js';

function guessMimeFromPath(relPath) {
  const lower = String(relPath || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.glb')) return 'model/gltf-binary';
  if (lower.endsWith('.gltf')) return 'model/gltf+json';
  if (lower.endsWith('.bin')) return 'application/octet-stream';
  return 'application/octet-stream';
}

function baseNameFromPath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  const file = norm.split('/').pop() || 'asset';
  return file.replace(/\.[^.]+$/, '') || file;
}

function fileNameWithExt(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  return norm.split('/').pop() || 'resource.bin';
}

function resolveZipRelativePath(baseDir, refUri) {
  const cleanUri = decodeURIComponent(String(refUri || '').split('?')[0].split('#')[0])
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  const baseParts = baseDir ? baseDir.split('/').filter(Boolean) : [];
  const refParts = cleanUri.split('/').filter((p) => p && p !== '.');
  const out = [...baseParts];
  for (const seg of refParts) {
    if (seg === '..') {
      if (out.length > 0) out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join('/');
}

function toArrayBuffer(u8) {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Đã hủy Import Map Package.');
    err.name = 'AbortError';
    throw err;
  }
}

function sampleGridHeight(grid, resolution, worldSize, x, z) {
  if (!grid || !resolution || !worldSize) return 0;
  const half = worldSize / 2;
  const u = Math.max(0, Math.min(1, (x + half) / worldSize)) * (resolution - 1);
  const v = Math.max(0, Math.min(1, (z + half) / worldSize)) * (resolution - 1);
  const x0 = Math.floor(u);
  const z0 = Math.floor(v);
  const x1 = Math.min(resolution - 1, x0 + 1);
  const z1 = Math.min(resolution - 1, z0 + 1);
  const fx = u - x0;
  const fz = v - z0;
  const h00 = grid[z0 * resolution + x0];
  const h10 = grid[z0 * resolution + x1];
  const h01 = grid[z1 * resolution + x0];
  const h11 = grid[z1 * resolution + x1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

export async function createSylvanImporterContext(dryRun, options = {}) {
  const reader = dryRun?._reader;
  if (!reader) throw new Error('Thiếu ZIP reader từ bước Dry-run.');
  const manifest = dryRun.manifest || {};
  const rootPrefix = dryRun.rootPrefix || '';
  const persistToIdb = options.persistToIdb ?? (typeof indexedDB !== 'undefined');

  const assets = [];
  const materials = [];
  const objects = [];
  const terrains = [];
  const regions = [];
  const instanceGroups = [];
  const lights = [];
  const spawnPoints = [];
  const cameraBookmarks = [];
  const reportNotes = [];

  const shaToAssetId = new Map();
  const modelPathToAssetId = new Map();
  const sharedResourcesBySha = new Map(); // sha -> { resourceKey, path, name, type, buffer }
  const queuedAssetBundles = [];
  const customTexturesByKey = new Map();
  let assetCounter = 0;
  let modelCounter = 0;
  let matCounter = 0;

  const layers = [
    { ...DEFAULT_LAYER },
    { layerId: 'layer_syl_ground', name: 'Ground Clutter', visible: true, locked: false },
    { layerId: 'layer_syl_mid', name: 'Mid Foliage & Rocks', visible: true, locked: false },
    { layerId: 'layer_syl_canopy', name: 'Canopy Trees', visible: true, locked: false },
    { layerId: 'layer_syl_path', name: 'Trails & Sanctum', visible: true, locked: false },
  ];

  const readRelBytes = async (relPath, signal) => {
    throwIfAborted(signal);
    const full = normalizeArchiveRel(relPath, rootPrefix);
    if (!reader.has(full)) return null;
    return await reader.readEntryBytes(full, { signal });
  };

  const registerTextureBytes = async ({
    bytes,
    name,
    archivePath = '',
    usage = 'albedo',
    mimeType = 'image/png',
    srgb = true,
    wrapMode = 'repeat',
    repeat = [1, 1],
    signal = null,
  }) => {
    throwIfAborted(signal);
    const buf = toArrayBuffer(bytes);
    const sha = (await sha256Hex(buf)).toLowerCase();
    if (shaToAssetId.has(sha)) {
      return { assetId: shaToAssetId.get(sha), sha, deduplicated: true };
    }

    if (persistToIdb) {
      await saveContentBlobToIDB({ hash: sha, buffer: buf, mimeType, name });
    }
    if (options.collectDebugBlobs) {
      options.collectDebugBlobs.contentBlobs.push({ hash: sha, name, mimeType, byteLength: buf.byteLength });
    }

    assetCounter += 1;
    const assetId = `asset_syl_tex_${String(assetCounter).padStart(4, '0')}`;
    const asset = normalizeAssetCatalog({
      assetId,
      name,
      path: `asset://sha256/${sha}`,
      type: 'texture',
      mimeType,
      hash: sha,
      usage,
      status: 'ok',
      importSettings: {
        srgb,
        wrapMode,
        repeat,
      },
      metadata: {
        sourceArchivePath: archivePath || null,
        mapPackageId: 'sylvan_map_v1',
      },
    });
    assets.push(asset);
    shaToAssetId.set(sha, assetId);
    return { assetId, asset, sha, deduplicated: false };
  };

  const createTexturePbrMaterial = ({
    name,
    albedoAssetId = null,
    color = '#ffffff',
    roughness = 0.88,
    metalness = 0.02,
    repeat = [1, 1],
  }) => {
    matCounter += 1;
    const materialId = `mat_syl_${String(matCounter).padStart(4, '0')}`;
    const mat = {
      materialId,
      name,
      color,
      roughness,
      metalness,
      repeat: Array.isArray(repeat) ? [...repeat] : [1, 1],
      maps: albedoAssetId
        ? {
            albedo: {
              textureAssetId: albedoAssetId,
              repeat: Array.isArray(repeat) ? [...repeat] : [1, 1],
            },
          }
        : {},
    };
    materials.push(mat);
    return mat;
  };

  const nextModelAssetId = () => {
    modelCounter += 1;
    return `asset_syl_mdl_${String(modelCounter).padStart(4, '0')}`;
  };

  return {
    reader,
    manifest,
    rootPrefix,
    dryRun,
    persistToIdb,
    collectDebugBlobs: options.collectDebugBlobs || null,
    assets,
    materials,
    layers,
    objects,
    terrains,
    regions,
    instanceGroups,
    lights,
    spawnPoints,
    cameraBookmarks,
    reportNotes,
    shaToAssetId,
    modelPathToAssetId,
    sharedResourcesBySha,
    queuedAssetBundles,
    customTexturesByKey,
    readRelBytes,
    registerTextureBytes,
    createTexturePbrMaterial,
    nextModelAssetId,
  };
}

/**
 * Stage 3: Build Terrain (513x513 bicubic + light smoothing, 8x8 chunks, 256->512 non-premultiplied RGBA splat).
 */
export async function buildSylvanTerrainStage(ctx, options = {}) {
  const { manifest, dryRun, readRelBytes, registerTextureBytes, createTexturePbrMaterial, reportNotes } = ctx;
  const signal = options.signal || null;
  const worldSize = Number(manifest.worldSize) || 360;
  const minY = Number(manifest.heightRange?.minY ?? -1.34);
  const maxY = Number(manifest.heightRange?.maxY ?? 20.3298);
  const terrainMode = options.terrainMode || 'heightmap';
  const cellSize = 256;
  const defaultLayerId = DEFAULT_LAYER.layerId;

  const fallbackZoneId = 'zone_0001';
  let terrainGrid = null;

  const texPaths = dryRun.paths?.terrainTextures || [];
  const findTexPath = (candidates) => {
    for (const c of candidates) {
      const hit = texPaths.find((p) => baseNameFromPath(p).toLowerCase().includes(c));
      if (hit) return hit;
    }
    return null;
  };

  const slotSpecs = [
    { name: 'Sylvan_Grass', keys: ['grass'], fallbackColor: '#4c7338' },
    { name: 'Sylvan_Dirt', keys: ['dirt', 'soil', 'mud'], fallbackColor: '#6d543a' },
    { name: 'Sylvan_Sand', keys: ['sand'], fallbackColor: '#c2b082' },
    { name: 'Sylvan_Rock', keys: ['rock', 'stone', 'slate'], fallbackColor: '#6d7075' },
  ];

  const worldTileMeters = Math.max(1, worldSize / 20); // 360 / 20 = 18m -> 20x20 repeat
  const terrainLayers = [];
  if (terrainMode === 'heightmap') {
    for (const spec of slotSpecs) {
      const texRel = findTexPath(spec.keys);
      let albedoAssetId = null;
      if (texRel) {
        const bytes = await readRelBytes(texRel, signal);
        if (bytes) {
          const reg = await registerTextureBytes({
            bytes,
            name: baseNameFromPath(texRel),
            archivePath: texRel,
            usage: 'albedo',
            mimeType: guessMimeFromPath(texRel),
            srgb: true,
            wrapMode: 'repeat',
            signal,
          });
          albedoAssetId = reg.assetId;
        }
      }
      const mat = createTexturePbrMaterial({
        name: spec.name,
        albedoAssetId,
        color: albedoAssetId ? '#ffffff' : spec.fallbackColor,
        roughness: spec.keys[0] === 'rock' ? 0.92 : 0.88,
        metalness: 0.02,
      });
      terrainLayers.push({
        name: spec.name,
        materialId: mat.materialId,
        tile: worldTileMeters,
        tint: '#ffffff',
        blendSharpness: 4,
        weight: 1,
        triplanar: true,
      });
    }
  }

  let splatTextureAssetId = null;
  const splatRel = dryRun.paths?.splatPath || 'terrain/splat_map.png';
  if (terrainMode === 'heightmap') {
    const splatBytes = await readRelBytes(splatRel, signal);
    if (splatBytes) {
      const decodedSplat = await decodePngRgbaNonPremultiplied(splatBytes);
      const normSplat = resampleAndNormalizeSplatRgba(decodedSplat, { targetSize: 512 });
      const encodedSplatPng = encodeRawRgbaPng(normSplat.data, normSplat.width, normSplat.height);
      const splatReg = await registerTextureBytes({
        bytes: encodedSplatPng,
        name: 'Sylvan_Splat_512',
        archivePath: splatRel,
        usage: 'mask',
        mimeType: 'image/png',
        srgb: false,
        wrapMode: 'clamp',
        signal,
      });
      splatTextureAssetId = splatReg.assetId;
      reportNotes.push(
        `Splat map giải mã không premultiply (${decodedSplat.width}→512, chuẩn hóa tổng 255).`
      );
    }
  }

  const hmRel = dryRun.paths?.heightmapPath || 'terrain/heightmap.png';
  const hmBytes = await readRelBytes(hmRel, signal);
  if (hmBytes) {
    const decodedHm = await decodePngRgbaNonPremultiplied(hmBytes);
    terrainGrid = heightmapPngToTerrainGrid(decodedHm, {
      minY,
      maxY,
      targetSize: 513,
      smoothPasses: 1,
    });
  }

  const glbRel = dryRun.paths?.terrainGlbPath || 'terrain/terrain.glb';
  const glbBytes = await readRelBytes(glbRel, signal);
  let glbParity = null;
  if (glbBytes && terrainGrid) {
    try {
      const glbPos = extractGlbMeshPositions(glbBytes);
      if (glbPos.length >= 3) {
        glbParity = compareTerrainGridWithGlbVertices(terrainGrid, 513, worldSize, glbPos);
        reportNotes.push(
          `Đối chiếu độ cao terrain.glb (${glbParity.sampleCount} đỉnh): sai số tối đa ${glbParity.maxDiffM.toFixed(3)}m, RMSE ${glbParity.rmseM.toFixed(3)}m.`
        );
      }
    } catch (err) {
      reportNotes.push(`Không thể đối chiếu đỉnh terrain.glb: ${err.message}`);
    }
  }

  if (terrainMode === 'terrain_glb' && glbBytes) {
    const buf = toArrayBuffer(glbBytes);
    const sha = (await sha256Hex(buf)).toLowerCase();
    const assetId = 'asset_syl_terrain_glb';
    if (ctx.persistToIdb) {
      await saveAssetBundleRecordToIDB({
        assetId,
        mainFileName: 'terrain.glb',
        mainPath: glbRel,
        mainFileType: 'model/gltf-binary',
        mainBuffer: buf,
        resourceRefs: [],
      });
    }
    ctx.assets.push(
      normalizeAssetCatalog({
        assetId,
        name: 'SylvanTerrain_GLB',
        path: `asset://sha256/${sha}`,
        type: 'model',
        mimeType: 'model/gltf-binary',
        hash: sha,
        status: 'ok',
        metadata: { mapPackageId: 'sylvan_map_v1', sourceArchivePath: glbRel },
      })
    );
    ctx.objects.push({
      objectId: 'obj_syl_terrain_glb',
      type: 'object',
      name: 'SylvanTerrain_GLB',
      assetId,
      zoneId: fallbackZoneId,
      cellKey: getCellKey(0, 0, cellSize),
      layerId: defaultLayerId,
      regionIds: [],
      parentId: null,
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      visible: true,
      locked: true,
      materialRef: null,
      collision: { type: 'none', size: [worldSize, 25, worldSize] },
      metadata: { mapPackageId: 'sylvan_map_v1', terrainMode: 'terrain_glb' },
    });
  } else if (terrainGrid) {
    const roundedHeights = new Array(terrainGrid.length);
    for (let i = 0; i < terrainGrid.length; i += 1) {
      roundedHeights[i] = Math.round(terrainGrid[i] * 10000) / 10000;
    }
    ctx.terrains.push({
      terrainId: 'terrain_sylvan_001',
      name: 'SylvanTerrain',
      zoneId: fallbackZoneId,
      legacyZoneId: fallbackZoneId,
      width: worldSize,
      depth: worldSize,
      resolution: 513,
      position: [0, 0, 0],
      heights: encodeHeightmapRLE(roundedHeights),
      layers: terrainLayers,
      ...(splatTextureAssetId ? { splatTextureAssetId } : {}),
      splatRepeat: [20, 20],
      metadata: {
        chunkGrid: 8,
        chunkCells: 64,
        mapPackageId: 'sylvan_map_v1',
        ...(glbParity ? { glbParity } : {}),
      },
    });
  }

  return { terrainGrid, resolution: 513, worldSize, glbParity };
}

/**
 * Stage 4A: Register custom textures & SHA-256 deduplicated glTF/.bin/.png model bundles.
 */
export async function buildSylvanModelsAndCustomTexturesStage(ctx, options = {}) {
  const signal = options.signal || null;
  const {
    dryRun,
    manifest,
    readRelBytes,
    registerTextureBytes,
    createTexturePbrMaterial,
    modelPathToAssetId,
    sharedResourcesBySha,
    queuedAssetBundles,
    customTexturesByKey,
    reportNotes,
  } = ctx;

  // 1. Custom textures (birch_bark, cold_slate, neutral_grass, etc.)
  const customTexPaths = dryRun.paths?.customTextures || [];
  let customTexCount = 0;
  for (const rel of customTexPaths) {
    throwIfAborted(signal);
    const bytes = await readRelBytes(rel, signal);
    if (!bytes) continue;
    const base = baseNameFromPath(rel);
    const reg = await registerTextureBytes({
      bytes,
      name: base,
      archivePath: rel,
      usage: 'albedo',
      mimeType: guessMimeFromPath(rel),
      srgb: true,
      wrapMode: 'repeat',
      signal,
    });
    customTexturesByKey.set(base.toLowerCase(), reg.assetId);
    createTexturePbrMaterial({
      name: `Sylvan_${base}`,
      albedoAssetId: reg.assetId,
      color: '#ffffff',
      roughness: /slate|stone/i.test(base) ? 0.85 : 0.9,
      metalness: 0.02,
    });
    customTexCount += 1;
  }

  // 2. Collect unique .gltf / .glb paths from recipes & placements
  const recipeMap = manifest.recipes && typeof manifest.recipes === 'object' ? manifest.recipes : {};
  const modelSpecs = new Map(); // normalized rel -> { rel, category }
  for (const [key, r] of Object.entries(recipeMap)) {
    if (!r?.gltf) continue;
    const norm = String(r.gltf).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!modelSpecs.has(norm)) {
      modelSpecs.set(norm, {
        rel: norm,
        category: r.layer === 'canopy' || r.layer === 'mid' ? 'Nature' : 'Props',
        recipeKey: key,
      });
    }
  }
  for (const p of Array.isArray(manifest.placements) ? manifest.placements : []) {
    if (!p?.gltf) continue;
    const norm = String(p.gltf).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!modelSpecs.has(norm)) {
      modelSpecs.set(norm, {
        rel: norm,
        category: p.layer === 'canopy' || p.layer === 'mid' ? 'Nature' : 'Props',
        recipeKey: p.recipeKey || baseNameFromPath(norm),
      });
    }
  }

  let sharedRefHits = 0;
  let totalDepRefs = 0;

  for (const [rel, spec] of modelSpecs.entries()) {
    throwIfAborted(signal);
    const mainBytes = await readRelBytes(rel, signal);
    if (!mainBytes) {
      reportNotes.push(`Bỏ qua model thiếu trong gói: ${rel}`);
      continue;
    }

    const mainBuf = toArrayBuffer(mainBytes);
    const mainSha = (await sha256Hex(mainBuf)).toLowerCase();
    const isGlb = rel.toLowerCase().endsWith('.glb');
    const mimeType = isGlb ? 'model/gltf-binary' : 'model/gltf+json';
    const assetId = ctx.nextModelAssetId();
    const gltfDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    const resourceRefs = [];

    if (!isGlb) {
      let gltfJson = null;
      try {
        gltfJson = JSON.parse(new TextDecoder('utf-8').decode(mainBytes));
      } catch {
        gltfJson = null;
      }
      if (gltfJson && typeof gltfJson === 'object') {
        const depUris = [];
        for (const bufEntry of Array.isArray(gltfJson.buffers) ? gltfJson.buffers : []) {
          if (bufEntry?.uri && !String(bufEntry.uri).startsWith('data:')) depUris.push(String(bufEntry.uri));
        }
        for (const imgEntry of Array.isArray(gltfJson.images) ? gltfJson.images : []) {
          if (imgEntry?.uri && !String(imgEntry.uri).startsWith('data:')) depUris.push(String(imgEntry.uri));
        }
        const seenUri = new Set();
        for (const rawUri of depUris) {
          if (seenUri.has(rawUri)) continue;
          seenUri.add(rawUri);
          totalDepRefs += 1;
          const resolvedRel = resolveZipRelativePath(gltfDir, rawUri);
          const depBytes = await readRelBytes(resolvedRel, signal);
          if (!depBytes) {
            reportNotes.push(`Model ${rel} thiếu phụ thuộc "${rawUri}" (${resolvedRel}).`);
            continue;
          }
          const depBuf = toArrayBuffer(depBytes);
          const depSha = (await sha256Hex(depBuf)).toLowerCase();
          const resourceKey = `sylvan_${depSha}`;
          if (sharedResourcesBySha.has(depSha)) {
            sharedRefHits += 1;
          } else {
            sharedResourcesBySha.set(depSha, {
              resourceKey,
              path: resolvedRel,
              name: fileNameWithExt(resolvedRel),
              type: guessMimeFromPath(resolvedRel),
              buffer: depBuf,
            });
          }
          resourceRefs.push({
            uri: rawUri,
            resourceKey,
            name: fileNameWithExt(resolvedRel),
            path: resolvedRel,
          });
        }
      }
    }

    queuedAssetBundles.push({
      assetId,
      mainFileName: fileNameWithExt(rel),
      mainPath: rel,
      mainFileType: mimeType,
      mainBuffer: mainBuf,
      resourceRefs,
    });

    ctx.assets.push(
      normalizeAssetCatalog({
        assetId,
        name: baseNameFromPath(rel),
        path: `asset://sha256/${mainSha}`,
        type: 'model',
        category: spec.category,
        mimeType,
        hash: mainSha,
        status: 'ok',
        metadata: {
          mapPackageId: 'sylvan_map_v1',
          sourceArchivePath: rel,
          recipeKey: spec.recipeKey,
        },
      })
    );
    modelPathToAssetId.set(rel, assetId);
    modelPathToAssetId.set(rel.toLowerCase(), assetId);
  }

  // Flush batched asset bundles & SHA-deduplicated shared resources to IndexedDB once
  const sharedArr = Array.from(sharedResourcesBySha.values());
  if (ctx.persistToIdb && (queuedAssetBundles.length > 0 || sharedArr.length > 0)) {
    await saveAssetPackageBatchToIDB({
      sharedResources: sharedArr,
      assetBundles: queuedAssetBundles,
    });
  }
  if (ctx.collectDebugBlobs) {
    ctx.collectDebugBlobs.sharedResources.push(
      ...sharedArr.map((r) => ({ resourceKey: r.resourceKey, name: r.name, path: r.path, byteLength: r.buffer.byteLength }))
    );
    ctx.collectDebugBlobs.assetBundles.push(
      ...queuedAssetBundles.map((b) => ({ assetId: b.assetId, mainPath: b.mainPath, resourceRefs: b.resourceRefs }))
    );
  }

  reportNotes.push(
    `Đã nạp ${modelPathToAssetId.size / 2} model glTF, ${customTexCount} custom texture và ${sharedArr.length} tệp phụ thuộc duy nhất (tiết kiệm ${sharedRefHits}/${totalDepRefs} tham chiếu trùng SHA-256).`
  );
  return {
    modelCount: queuedAssetBundles.length,
    uniqueSharedCount: sharedArr.length,
    dedupedRefCount: sharedRefHits,
  };
}

function mapSylvanLayerId(layerName) {
  switch (String(layerName || '').toLowerCase()) {
    case 'ground': return 'layer_syl_ground';
    case 'mid': return 'layer_syl_mid';
    case 'canopy': return 'layer_syl_canopy';
    case 'path': return 'layer_syl_path';
    default: return DEFAULT_LAYER.layerId;
  }
}

/**
 * Stage 4B: Convert manifest.placements (7,225+) into tilted & tinted InstanceGroups partitioned by cell|asset|layer.
 */
export async function buildSylvanInstancesStage(ctx, terrainInfo, options = {}) {
  const signal = options.signal || null;
  const preset = options.preset || 'full';
  const manifest = ctx.manifest || {};
  const recipes = manifest.recipes && typeof manifest.recipes === 'object' ? manifest.recipes : {};
  const rawPlacements = Array.isArray(manifest.placements) ? manifest.placements : [];
  if (rawPlacements.length === 0) return { instanceCount: 0, groupCount: 0 };

  let placements = rawPlacements;
  if (preset === 'quick' && rawPlacements.length > 1800) {
    const stride = Math.ceil(rawPlacements.length / 1800);
    placements = rawPlacements.filter((_, idx) => idx % stride === 0);
    ctx.reportNotes.push(`Chế độ Nhanh: lấy mẫu ${placements.length}/${rawPlacements.length} instances.`);
  }

  const cellSize = 256;
  const terrainGrid = terrainInfo?.terrainGrid || null;
  const resolution = terrainInfo?.resolution || 513;
  const worldSize = terrainInfo?.worldSize || Number(manifest.worldSize) || 360;

  // Partition into buckets keyed by `${cellKey}|${assetId}|${layerId}`
  const buckets = new Map();
  let skippedMissingModel = 0;

  for (let idx = 0; idx < placements.length; idx += 1) {
    if ((idx & 255) === 0) throwIfAborted(signal);
    const p = placements[idx];
    if (!p) continue;
    const recipe = p.recipeKey && recipes[p.recipeKey] ? recipes[p.recipeKey] : null;
    const gltfRel = String(p.gltf || recipe?.gltf || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const assetId = ctx.modelPathToAssetId.get(gltfRel) || ctx.modelPathToAssetId.get(gltfRel.toLowerCase());
    if (!assetId) {
      skippedMissingModel += 1;
      continue;
    }

    const layerName = String(p.layer || recipe?.layer || 'mid').toLowerCase();
    const layerId = mapSylvanLayerId(layerName);
    const x = Number(p.x) || 0;
    const z = Number(p.z) || 0;
    const y = Number.isFinite(Number(p.y))
      ? Number(p.y)
      : sampleGridHeight(terrainGrid, resolution, worldSize, x, z);
    const cellKey = getCellKey(x, z, cellSize);
    const key = `${cellKey}|${assetId}|${layerId}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      const recipeKey = String(p.recipeKey || recipe?.key || gltfRel).toLowerCase();
      const isStaticRockOrProp = /rock|stone|boulder|stump|log|ruin|pillar|stela|brazier|wall/.test(recipeKey);
      const isFoliageLayer = layerName === 'canopy' || layerName === 'mid' || layerName === 'ground';
      bucket = {
        cellKey,
        assetId,
        layerId,
        drawDistance: layerName === 'canopy' ? 1500 : layerName === 'mid' ? 850 : 320,
        windSway: Boolean(isFoliageLayer && !isStaticRockOrProp),
        castShadow: recipe?.castShadow !== undefined ? Boolean(recipe.castShadow) : layerName !== 'ground',
        items: [],
        hasTilt: false,
        hasTint: false,
      };
      buckets.set(key, bucket);
    }

    const baseScale = Number(recipe?.baseScale ?? 1);
    const rawScale = p.scale;
    let sx = baseScale;
    let sy = baseScale;
    let sz = baseScale;
    if (Array.isArray(rawScale)) {
      sx = baseScale * (Number(rawScale[0]) || 1);
      sy = baseScale * (Number(rawScale[1]) || 1);
      sz = baseScale * (Number(rawScale[2]) || 1);
    } else if (Number.isFinite(Number(rawScale))) {
      const s = Number(rawScale);
      sx = baseScale * s;
      sy = baseScale * s;
      sz = baseScale * s;
    }
    const yaw = Number(p.rotY ?? p.yaw ?? 0) || 0;
    const tiltX = Number(p.tiltX ?? 0) || 0;
    const tiltZ = Number(p.tiltZ ?? 0) || 0;
    if (tiltX !== 0 || tiltZ !== 0) bucket.hasTilt = true;

    const tintRaw = p.tintHex ?? recipe?.barkTintHex ?? null;
    let rgb = null;
    if (tintRaw != null) {
      rgb = hexIntToLinearRgb(tintRaw);
      bucket.hasTint = true;
    }

    bucket.items.push({
      x, y, z, yaw, sx, sy, sz, tiltX, tiltZ, rgb,
      provenance: {
        mapPackageId: 'sylvan_map_v1',
        recipeKey: p.recipeKey || recipe?.key || null,
        biome: p.biome || null,
        ...(tintRaw != null ? { tintHex: hexIntToCssHex(tintRaw) } : {}),
      },
    });
  }

  let nextInstanceId = 1;
  let groupSeq = 0;
  let totalInstances = 0;

  for (const bucket of buckets.values()) {
    const count = bucket.items.length;
    if (count === 0) continue;
    groupSeq += 1;
    const groupId = `igroup_syl_${String(groupSeq).padStart(4, '0')}`;
    const transforms = new Float32Array(count * 8);
    const instanceIds = new Uint32Array(count);
    const tilts = bucket.hasTilt ? new Float32Array(count * 2) : null;
    const tintColors = bucket.hasTint ? new Float32Array(count * 3) : null;
    const provenance = new Array(count);

    for (let i = 0; i < count; i += 1) {
      const it = bucket.items[i];
      const o = i * 8;
      transforms[o] = it.x;
      transforms[o + 1] = it.y;
      transforms[o + 2] = it.z;
      transforms[o + 3] = it.yaw;
      transforms[o + 4] = it.sx;
      transforms[o + 5] = it.sy;
      transforms[o + 6] = it.sz;
      transforms[o + 7] = 0;
      instanceIds[i] = nextInstanceId++;
      if (tilts) {
        tilts[i * 2] = it.tiltX;
        tilts[i * 2 + 1] = it.tiltZ;
      }
      if (tintColors) {
        const c = it.rgb || [1, 1, 1];
        tintColors[i * 3] = c[0];
        tintColors[i * 3 + 1] = c[1];
        tintColors[i * 3 + 2] = c[2];
      }
      provenance[i] = it.provenance;
    }

    ctx.instanceGroups.push(
      createInstanceGroup({
        groupId,
        cellKey: bucket.cellKey,
        assetId: bucket.assetId,
        layerId: bucket.layerId,
        drawDistance: bucket.drawDistance,
        windSway: bucket.windSway,
        tintEnabled: bucket.hasTint,
        castShadow: bucket.castShadow,
        transforms,
        instanceIds,
        tilts,
        tintColors,
        provenance,
        source: 'map_package',
      })
    );
    totalInstances += count;
  }

  if (skippedMissingModel > 0) {
    ctx.reportNotes.push(`Bỏ qua ${skippedMissingModel} instance do thiếu model glTF tương ứng.`);
  }
  ctx.reportNotes.push(`Đã tạo ${totalInstances} instances trong ${ctx.instanceGroups.length} Instance Groups.`);
  return { instanceCount: totalInstances, groupCount: ctx.instanceGroups.length };
}

function normalizeOptionalHexColor(val) {
  if (val === undefined || val === null || val === '') return null;
  return hexIntToCssHex(val, null);
}

/**
 * Stage 5: Convert manifest.biomes into bounded Voronoi Region polygons with atmosphere overrides.
 */
export function buildSylvanRegionsStage(ctx) {
  const manifest = ctx.manifest || {};
  const biomes = Array.isArray(manifest.biomes) ? manifest.biomes : [];
  if (biomes.length === 0) return { regionCount: 0, totalArea: 0 };

  const worldHalf = Number(manifest.worldHalf) || (Number(manifest.worldSize) || 360) / 2;
  const blendWidth = Math.max(0.5, Number(manifest.blendWidth ?? 18) || 18);
  const cells = computeClippedVoronoiPolygons(biomes, {
    minX: -worldHalf,
    minZ: -worldHalf,
    maxX: worldHalf,
    maxZ: worldHalf,
  });

  let totalArea = 0;
  let seq = 0;
  for (const cell of cells) {
    if (!Array.isArray(cell.points) || cell.points.length < 3) continue;
    const area = polygonArea(cell.points);
    if (area <= 1e-4) continue;
    totalArea += area;
    seq += 1;

    const b = cell.biome || {};
    const atmo = b.atmosphere && typeof b.atmosphere === 'object' ? b.atmosphere : b;
    const fogColor = normalizeOptionalHexColor(atmo.fogColor ?? atmo.fog);
    const sunColor = normalizeOptionalHexColor(atmo.sunColor ?? atmo.sun);
    const hemiSkyColor = normalizeOptionalHexColor(
      atmo.hemiSkyColor ?? atmo.skyColor ?? atmo.hemiSky ?? atmo.skyZenith
    );
    const ambientColor = normalizeOptionalHexColor(
      atmo.ambientColor ?? atmo.groundColor ?? atmo.hemiGround ?? atmo.hemiGroundColor
    );

    const envOverride = {
      interior: false,
      blend: blendWidth,
      ...(fogColor ? { fogColor } : {}),
      ...(Number.isFinite(Number(atmo.fogDensity)) ? { fogDensity: Math.max(0, Number(atmo.fogDensity)) } : {}),
      ...(sunColor ? { sunColor } : {}),
      ...(hemiSkyColor ? { hemiSkyColor } : {}),
      ...(ambientColor ? { ambientColor } : {}),
      ...(Number.isFinite(Number(atmo.sunMult ?? atmo.sunIntensity))
        ? { sunMult: Math.max(0, Number(atmo.sunMult ?? atmo.sunIntensity)) }
        : {}),
      ...(Number.isFinite(Number(atmo.ambientMult ?? atmo.ambientIntensity))
        ? { ambientMult: Math.max(0, Number(atmo.ambientMult ?? atmo.ambientIntensity)) }
        : {}),
    };

    const safeSlug = String(b.id || `biome_${seq}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    ctx.regions.push({
      regionId: `region_syl_${safeSlug}`,
      name: String(b.name || b.id || `Biome ${seq}`),
      priority: 10,
      blend: blendWidth,
      shape: {
        type: 'polygon',
        points: cell.points,
      },
      environmentOverride: envOverride,
      metadata: {
        biomeId: b.id || safeSlug,
        seedXZ: cell.seedXZ,
        areaM2: Math.round(area * 100) / 100,
        mapPackageId: 'sylvan_map_v1',
      },
    });
  }

  ctx.reportNotes.push(
    `Đã tạo ${ctx.regions.length} Region Voronoi (tổng diện tích ${Math.round(totalArea).toLocaleString()} m², blend ${blendWidth}m).`
  );
  return { regionCount: ctx.regions.length, totalArea };
}

function round4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

function downsamplePointsEvenly(rawPoints, maxCount = 64) {
  const pts = [];
  for (const pt of Array.isArray(rawPoints) ? rawPoints : []) {
    if (Array.isArray(pt) && pt.length >= 2) {
      const x = Number(pt[0]);
      const z = Number(pt.length >= 3 ? pt[2] : pt[1]);
      if (Number.isFinite(x) && Number.isFinite(z)) pts.push([round4(x), round4(z)]);
    } else if (pt && typeof pt === 'object') {
      const x = Number(pt.x ?? pt[0]);
      const z = Number(pt.z ?? pt.y ?? pt[1]);
      if (Number.isFinite(x) && Number.isFinite(z)) pts.push([round4(x), round4(z)]);
    }
  }
  if (pts.length <= maxCount) return pts;
  const out = [];
  for (let i = 0; i < maxCount; i += 1) {
    const idx = Math.round((i / (maxCount - 1)) * (pts.length - 1));
    out.push(pts[idx]);
  }
  return out;
}

function normalizePoolLobeToLocal(rawLobe, poolX, poolZ) {
  if (!rawLobe) return null;
  if (Array.isArray(rawLobe)) {
    const rx = Math.max(0.5, Number(rawLobe[0]) || 6);
    const rz = Math.max(0.5, Number(rawLobe[1] ?? rx) || rx);
    const ox = Number(rawLobe[2] ?? 0) || 0;
    const oz = Number(rawLobe[3] ?? 0) || 0;
    const rot = Number(rawLobe[4] ?? 0) || 0;
    return { offset: [round4(ox), round4(oz)], rx: round4(rx), rz: round4(rz), rot: round4(rot) };
  }
  if (typeof rawLobe === 'object') {
    const rx = Math.max(0.5, Number(rawLobe.rx ?? rawLobe.radius?.[0] ?? 6) || 6);
    const rz = Math.max(0.5, Number(rawLobe.rz ?? rawLobe.radius?.[1] ?? rx) || rx);
    const rot = Number(rawLobe.rot ?? 0) || 0;
    let ox = 0;
    let oz = 0;
    if (Array.isArray(rawLobe.offset)) {
      ox = Number(rawLobe.offset[0]) || 0;
      oz = Number(rawLobe.offset[1]) || 0;
    } else if (rawLobe.dx !== undefined || rawLobe.dz !== undefined) {
      ox = Number(rawLobe.dx) || 0;
      oz = Number(rawLobe.dz) || 0;
    } else if (rawLobe.x !== undefined || rawLobe.z !== undefined) {
      const lx = Number(rawLobe.x) || 0;
      const lz = Number(rawLobe.z) || 0;
      // Treat as world coords when close to pool center or when pool has non-zero coords
      if (Math.hypot(lx - poolX, lz - poolZ) <= Math.max(rx * 4, 40) || Math.hypot(poolX, poolZ) > 1e-3) {
        ox = lx - poolX;
        oz = lz - poolZ;
      } else {
        ox = lx;
        oz = lz;
      }
    }
    return { offset: [round4(ox), round4(oz)], rx: round4(rx), rz: round4(rz), rot: round4(rot) };
  }
  return null;
}

/**
 * Stage 6A: Convert manifest.pools[] and manifest.trails[] into procedural water and conforming path objects.
 */
export function buildSylvanPoolsAndTrailsStage(ctx, _terrainInfo, options = {}) {
  const signal = options.signal || null;
  throwIfAborted(signal);
  const manifest = ctx.manifest || {};
  const fallbackZoneId = 'zone_0001';
  const cellSize = 256;
  const seed = Number.isInteger(Number(manifest.seed)) ? Number(manifest.seed) : 8421;
  const waterLevel = Number(manifest.waterLevel ?? -0.18);

  const pools = Array.isArray(manifest.pools) ? manifest.pools : [];
  let poolCount = 0;
  for (let i = 0; i < pools.length; i += 1) {
    const p = pools[i];
    if (!p || typeof p !== 'object') continue;
    const poolX = Number(p.x ?? p.cx ?? p.center?.[0] ?? p.lobeA?.x ?? 0) || 0;
    const poolZ = Number(p.z ?? p.cz ?? p.center?.[1] ?? p.lobeA?.z ?? 0) || 0;
    const level = Number.isFinite(Number(p.y ?? p.level)) ? Number(p.y ?? p.level) : waterLevel;
    const lobeA = normalizePoolLobeToLocal(p.lobeA, poolX, poolZ);
    const lobeB = normalizePoolLobeToLocal(p.lobeB, poolX, poolZ);

    const extX = Math.max(
      4,
      Number(p.rx) || 0,
      lobeA ? Math.abs(lobeA.offset[0]) + lobeA.rx : 8,
      lobeB ? Math.abs(lobeB.offset[0]) + lobeB.rx : 0
    );
    const extZ = Math.max(
      4,
      Number(p.rz) || 0,
      lobeA ? Math.abs(lobeA.offset[1]) + lobeA.rz : 8,
      lobeB ? Math.abs(lobeB.offset[1]) + lobeB.rz : 0
    );

    ctx.objects.push({
      objectId: `obj_syl_pool_${String(i + 1).padStart(3, '0')}`,
      type: 'water',
      name: String(p.name || p.id || `Sylvan_Pool_${i + 1}`),
      assetId: null,
      zoneId: fallbackZoneId,
      cellKey: getCellKey(poolX, poolZ, cellSize),
      layerId: 'layer_syl_path',
      regionIds: [],
      parentId: null,
      transform: {
        position: [round4(poolX), 0, round4(poolZ)],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
      visible: true,
      generator: {
        type: 'water',
        version: 1,
        seed: seed + i + 1,
        params: {
          level: round4(level),
          size: [round4(Math.max(4, extX * 2)), round4(Math.max(4, extZ * 2))],
          center: [0, 0],
          preset: ['lake', 'sea', 'swamp'].includes(String(p.preset || '').toLowerCase())
            ? String(p.preset).toLowerCase()
            : 'lake',
          opacity: Number.isFinite(Number(p.opacity)) ? Math.max(0.2, Math.min(1, Number(p.opacity))) : 0.78,
          animated: true,
          ...(lobeA ? { lobeA } : {}),
          ...(lobeB ? { lobeB } : {}),
        },
      },
      edits: [],
      collision: { type: 'none', size: [round4(extX * 2), 1, round4(extZ * 2)] },
      metadata: {
        mapPackageId: 'sylvan_map_v1',
        poolIndex: i,
        generatedBy: 'map_package',
      },
    });
    poolCount += 1;
  }

  const trails = Array.isArray(manifest.trails) ? manifest.trails : [];
  let trailCount = 0;
  for (let i = 0; i < trails.length; i += 1) {
    const tr = trails[i];
    if (!tr || typeof tr !== 'object') continue;
    const pts = downsamplePointsEvenly(tr.points || tr.path || tr.waypoints || [], 64);
    if (pts.length < 2) continue;

    const trailLabel = tr.name
      ? String(tr.name)
      : tr.targetBiome
        ? `Trail_to_${tr.targetBiome}`
        : `Sylvan_Trail_${i + 1}`;
    const width = Math.max(0.8, Math.min(16, Number(tr.width ?? 3.2) || 3.2));

    ctx.objects.push({
      objectId: `obj_syl_trail_${String(i + 1).padStart(3, '0')}`,
      type: 'path',
      name: trailLabel,
      assetId: null,
      zoneId: fallbackZoneId,
      cellKey: getCellKey(0, 0, cellSize),
      layerId: 'layer_syl_path',
      regionIds: [],
      parentId: null,
      transform: {
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
      visible: true,
      generator: {
        type: 'path',
        version: 1,
        seed: seed + 100 + i,
        params: {
          points: pts,
          width: round4(width),
          preset: ['dirt', 'cobble', 'stone', 'sand'].includes(String(tr.preset || '').toLowerCase())
            ? String(tr.preset).toLowerCase()
            : 'dirt',
          conform: true,
          carveDepth: 0,
          edgeNoise: 0.16,
        },
      },
      edits: [],
      collision: { type: 'none', size: [4, 1, 4] },
      metadata: {
        mapPackageId: 'sylvan_map_v1',
        trailIndex: i,
        targetBiome: tr.targetBiome || null,
        generatedBy: 'map_package',
      },
    });
    trailCount += 1;
  }

  if (poolCount > 0 || trailCount > 0) {
    ctx.reportNotes.push(`Đã dựng ${poolCount} hồ nước (Pools) và ${trailCount} đường mòn bám địa hình (Trails).`);
  }
  return { poolCount, trailCount };
}

/**
 * Stage 6B: Split Sanctum GLB into Group "Sanctum" + subgroups (Foundation_Obelisk, Pillars x4, Braziers x9, Stelae x10),
 * extract embedded textures/materials as shared Assets, and create 9 warm non-shadow Brazier PointLights.
 */
export async function buildSylvanSanctumAndBraziersStage(ctx, terrainInfo, options = {}) {
  const signal = options.signal || null;
  throwIfAborted(signal);
  const manifest = ctx.manifest || {};
  const dryRun = ctx.dryRun || {};
  const structures = manifest.structures && typeof manifest.structures === 'object' ? manifest.structures : {};
  const pillarsSpec = Array.isArray(structures.pillars) ? structures.pillars : [];
  const braziersSpec = Array.isArray(structures.braziers) ? structures.braziers : [];
  const stelaeSpec = Array.isArray(structures.stelae) ? structures.stelae : [];

  const sanctumRel = dryRun.paths?.sanctumGlbPath || 'sanctum/sanctum_structures.glb';
  const sanctumBytes = await ctx.readRelBytes(sanctumRel, signal);

  if (!sanctumBytes && pillarsSpec.length === 0 && braziersSpec.length === 0 && stelaeSpec.length === 0) {
    return { separable: false, pillarCount: 0, brazierCount: 0, steleCount: 0, lightCount: 0 };
  }

  const fallbackZoneId = 'zone_0001';
  const cellSize = 256;
  const terrainGrid = terrainInfo?.terrainGrid || null;
  const resolution = terrainInfo?.resolution || 513;
  const worldSize = terrainInfo?.worldSize || Number(manifest.worldSize) || 360;
  const seed = Number.isInteger(Number(manifest.seed)) ? Number(manifest.seed) : 8421;

  const makeGroupObj = (objectId, name, parentId = null) => ({
    objectId,
    type: 'group',
    name,
    assetId: null,
    zoneId: fallbackZoneId,
    cellKey: getCellKey(0, 0, cellSize),
    layerId: 'layer_syl_path',
    regionIds: [],
    parentId,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
    metadata: { mapPackageId: 'sylvan_map_v1', sanctumGroup: true },
  });

  const rootId = 'obj_syl_sanctum_root';
  const grpFoundationId = 'obj_syl_sanctum_grp_foundation';
  const grpPillarsId = 'obj_syl_sanctum_grp_pillars';
  const grpBraziersId = 'obj_syl_sanctum_grp_braziers';
  const grpStelaeId = 'obj_syl_sanctum_grp_stelae';

  ctx.objects.push(
    makeGroupObj(rootId, 'Sanctum', null),
    makeGroupObj(grpFoundationId, 'Foundation_Obelisk', rootId),
    makeGroupObj(grpPillarsId, 'Pillars', rootId),
    makeGroupObj(grpBraziersId, 'Braziers', rootId),
    makeGroupObj(grpStelaeId, 'Stelae', rootId)
  );

  let sanctumAssetId = null;
  let embeddedImageCount = 0;
  let embeddedMatCount = 0;
  let match = null;

  if (sanctumBytes) {
    const extracted = extractGlbEmbeddedMaterialsAndTextures(sanctumBytes);
    const imgIdxToAssetId = new Map();
    for (const img of extracted.images) {
      const reg = await ctx.registerTextureBytes({
        bytes: img.bytes,
        name: img.name,
        archivePath: `${sanctumRel}#img_${img.imageIndex}`,
        usage: 'albedo',
        mimeType: img.mimeType || 'image/png',
        srgb: true,
        wrapMode: 'repeat',
        signal,
      });
      imgIdxToAssetId.set(img.imageIndex, reg.assetId);
      embeddedImageCount += 1;
    }

    for (const m of extracted.materials) {
      ctx.createTexturePbrMaterial({
        name: m.name,
        albedoAssetId: imgIdxToAssetId.get(m.baseColorImageIndex) || null,
        color: m.color,
        roughness: m.roughness,
        metalness: m.metalness,
      });
      embeddedMatCount += 1;
    }

    const buf = toArrayBuffer(sanctumBytes);
    const sha = (await sha256Hex(buf)).toLowerCase();
    sanctumAssetId = 'asset_syl_sanctum_glb';
    if (ctx.persistToIdb) {
      await saveAssetBundleRecordToIDB({
        assetId: sanctumAssetId,
        mainFileName: fileNameWithExt(sanctumRel),
        mainPath: sanctumRel,
        mainFileType: 'model/gltf-binary',
        mainBuffer: buf,
        resourceRefs: [],
      });
    }
    if (ctx.collectDebugBlobs) {
      ctx.collectDebugBlobs.assetBundles.push({
        assetId: sanctumAssetId,
        mainPath: sanctumRel,
        resourceRefs: [],
      });
    }
    ctx.assets.push(
      normalizeAssetCatalog({
        assetId: sanctumAssetId,
        name: 'Sanctum_Structures',
        path: `asset://sha256/${sha}`,
        type: 'model',
        category: 'Architecture',
        mimeType: 'model/gltf-binary',
        hash: sha,
        status: 'ok',
        metadata: { mapPackageId: 'sylvan_map_v1', sourceArchivePath: sanctumRel },
      })
    );

    match = matchSanctumGlbToManifest(sanctumBytes, structures);
  }

  const resolvePosY = (spec, fallbackY = null) => {
    if (Number.isFinite(Number(spec?.y))) return Number(spec.y);
    if (Number.isFinite(fallbackY)) return fallbackY;
    return sampleGridHeight(terrainGrid, resolution, worldSize, Number(spec?.x) || 0, Number(spec?.z) || 0);
  };

  const makeMarkerObject = ({ objectId, name, parentId, pos, kind, index, radius = 0.65, height = 2.4, color = '#94a3b8' }) => ({
    objectId,
    type: 'primitive',
    name,
    assetId: null,
    zoneId: fallbackZoneId,
    cellKey: getCellKey(pos[0], pos[2], cellSize),
    layerId: 'layer_syl_path',
    regionIds: [],
    parentId,
    transform: {
      position: [round4(pos[0]), round4(pos[1]), round4(pos[2])],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    },
    visible: true,
    generator: {
      type: 'primitive',
      version: 1,
      seed: seed + 300 + index,
      params: {
        shape: kind === 'stele' ? 'box' : 'cylinder',
        size: [radius * 2, height, radius * 2],
        color,
      },
    },
    edits: [],
    collision: { type: 'box', size: [radius * 2, height, radius * 2] },
    metadata: {
      mapPackageId: 'sylvan_map_v1',
      structureKind: kind,
      structureIndex: index,
      markerOnly: true,
      generatedBy: 'map_package',
    },
  });

  const makeSplitModelObject = ({ objectId, name, parentId, pos, kind, index, nodeNames }) => ({
    objectId,
    type: 'object',
    name,
    assetId: sanctumAssetId,
    zoneId: fallbackZoneId,
    cellKey: getCellKey(pos[0], pos[2], cellSize),
    layerId: 'layer_syl_path',
    regionIds: [],
    parentId,
    transform: {
      position: [round4(pos[0]), round4(pos[1]), round4(pos[2])],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    },
    visible: true,
    materialRef: null,
    collision: { type: 'box', size: [1.6, 3.0, 1.6] },
    metadata: {
      mapPackageId: 'sylvan_map_v1',
      structureKind: kind,
      structureIndex: index,
      glbNodeNames: nodeNames,
      glbWorldPivot: [round4(pos[0]), round4(pos[1]), round4(pos[2])],
    },
  });

  const brazierPositions = [];

  if (sanctumAssetId && match?.separable) {
    if (match.foundationNodes.length > 0) {
      let sx = 0;
      let sz = 0;
      let minY = Infinity;
      for (const fn of match.foundationNodes) {
        sx += fn.worldPosition[0];
        sz += fn.worldPosition[2];
        minY = Math.min(minY, fn.worldPosition[1]);
      }
      const n = match.foundationNodes.length;
      const fx = sx / n;
      const fz = sz / n;
      const fy = Number.isFinite(minY) ? minY : 0;
      ctx.objects.push(
        makeSplitModelObject({
          objectId: 'obj_syl_sanctum_foundation',
          name: 'Sanctum_Foundation_Obelisk',
          parentId: grpFoundationId,
          pos: [fx, fy, fz],
          kind: 'foundation',
          index: 0,
          nodeNames: match.foundationNodes.map((fn) => fn.name),
        })
      );
    }

    for (const item of match.pillars) {
      const idx = item.index;
      const pos = item.position;
      if (item.nodes.length > 0) {
        ctx.objects.push(
          makeSplitModelObject({
            objectId: `obj_syl_sanctum_pillar_${String(idx + 1).padStart(2, '0')}`,
            name: `Sanctum_Pillar_${idx + 1}`,
            parentId: grpPillarsId,
            pos,
            kind: 'pillar',
            index: idx,
            nodeNames: item.nodes.map((n) => n.name),
          })
        );
      } else {
        ctx.objects.push(
          makeMarkerObject({
            objectId: `obj_syl_sanctum_pillar_${String(idx + 1).padStart(2, '0')}`,
            name: `Sanctum_Pillar_${idx + 1}_Marker`,
            parentId: grpPillarsId,
            pos,
            kind: 'pillar',
            index: idx,
            radius: 0.7,
            height: 4.5,
            color: '#9aa4b2',
          })
        );
      }
    }

    for (const item of match.braziers) {
      const idx = item.index;
      const pos = item.position;
      const brazierId = `obj_syl_sanctum_brazier_${String(idx + 1).padStart(2, '0')}`;
      if (item.nodes.length > 0) {
        ctx.objects.push(
          makeSplitModelObject({
            objectId: brazierId,
            name: `Sanctum_Brazier_${idx + 1}`,
            parentId: grpBraziersId,
            pos,
            kind: 'brazier',
            index: idx,
            nodeNames: item.nodes.map((n) => n.name),
          })
        );
      } else {
        ctx.objects.push(
          makeMarkerObject({
            objectId: brazierId,
            name: `Sanctum_Brazier_${idx + 1}_Marker`,
            parentId: grpBraziersId,
            pos,
            kind: 'brazier',
            index: idx,
            radius: 0.45,
            height: 1.4,
            color: '#ff9436',
          })
        );
      }
      brazierPositions.push({ index: idx, pos, objectId: brazierId });
    }

    for (const item of match.stelae) {
      const idx = item.index;
      const pos = item.position;
      if (item.nodes.length > 0) {
        ctx.objects.push(
          makeSplitModelObject({
            objectId: `obj_syl_sanctum_stele_${String(idx + 1).padStart(2, '0')}`,
            name: `Sanctum_Stele_${idx + 1}`,
            parentId: grpStelaeId,
            pos,
            kind: 'stele',
            index: idx,
            nodeNames: item.nodes.map((n) => n.name),
          })
        );
      } else {
        ctx.objects.push(
          makeMarkerObject({
            objectId: `obj_syl_sanctum_stele_${String(idx + 1).padStart(2, '0')}`,
            name: `Sanctum_Stele_${idx + 1}_Marker`,
            parentId: grpStelaeId,
            pos,
            kind: 'stele',
            index: idx,
            radius: 0.55,
            height: 2.6,
            color: '#738294',
          })
        );
      }
    }

    ctx.reportNotes.push(
      `Sanctum tách thành ${match.pillars.length} Pillars, ${match.braziers.length} Braziers, ${match.stelae.length} Stelae độc lập (dùng chung geometry/material; trích xuất ${embeddedImageCount} texture, ${embeddedMatCount} material nhúng).`
    );
  } else {
    // Merged/indivisible GLB or missing GLB -> keep original merged model + manifest structure markers
    if (sanctumAssetId) {
      ctx.objects.push({
        objectId: 'obj_syl_sanctum_merged',
        type: 'object',
        name: 'Sanctum_Merged_Model',
        assetId: sanctumAssetId,
        zoneId: fallbackZoneId,
        cellKey: getCellKey(0, 0, cellSize),
        layerId: 'layer_syl_path',
        regionIds: [],
        parentId: grpFoundationId,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        visible: true,
        materialRef: null,
        collision: { type: 'none', size: [24, 12, 24] },
        metadata: {
          mapPackageId: 'sylvan_map_v1',
          structureKind: 'merged',
        },
      });
    }

    pillarsSpec.forEach((p, idx) => {
      const pos = [Number(p.x) || 0, resolvePosY(p), Number(p.z) || 0];
      ctx.objects.push(
        makeMarkerObject({
          objectId: `obj_syl_sanctum_pillar_${String(idx + 1).padStart(2, '0')}`,
          name: `Sanctum_Pillar_${idx + 1}_Marker`,
          parentId: grpPillarsId,
          pos,
          kind: 'pillar',
          index: idx,
          radius: 0.7,
          height: 4.5,
          color: '#9aa4b2',
        })
      );
    });

    braziersSpec.forEach((b, idx) => {
      const pos = [Number(b.x) || 0, resolvePosY(b), Number(b.z) || 0];
      const brazierId = `obj_syl_sanctum_brazier_${String(idx + 1).padStart(2, '0')}`;
      ctx.objects.push(
        makeMarkerObject({
          objectId: brazierId,
          name: `Sanctum_Brazier_${idx + 1}_Marker`,
          parentId: grpBraziersId,
          pos,
          kind: 'brazier',
          index: idx,
          radius: 0.45,
          height: 1.4,
          color: '#ff9436',
        })
      );
      brazierPositions.push({ index: idx, pos, objectId: brazierId });
    });

    stelaeSpec.forEach((s, idx) => {
      const pos = [Number(s.x) || 0, resolvePosY(s), Number(s.z) || 0];
      ctx.objects.push(
        makeMarkerObject({
          objectId: `obj_syl_sanctum_stele_${String(idx + 1).padStart(2, '0')}`,
          name: `Sanctum_Stele_${idx + 1}_Marker`,
          parentId: grpStelaeId,
          pos,
          kind: 'stele',
          index: idx,
          radius: 0.55,
          height: 2.6,
          color: '#738294',
        })
      );
    });

    const totalMarkers = pillarsSpec.length + braziersSpec.length + stelaeSpec.length;
    if (sanctumAssetId) {
      ctx.reportNotes.push(
        `Sanctum GLB là mesh gộp (${match?.meshCount ?? 1} mesh, ${match?.nodeCount ?? 1} node): giữ nguyên model gốc + tạo ${totalMarkers} marker theo manifest (${embeddedImageCount} texture, ${embeddedMatCount} material).`
      );
    } else {
      ctx.reportNotes.push(`Không có sanctum_structures.glb: đã tạo ${totalMarkers} marker theo manifest.`);
    }
  }

  for (const bz of brazierPositions) {
    ctx.lights.push({
      lightId: `light_syl_brazier_${String(bz.index + 1).padStart(2, '0')}`,
      name: `Sanctum_Brazier_Light_${bz.index + 1}`,
      kind: 'point',
      zoneId: fallbackZoneId,
      color: '#ff9436',
      intensity: 3.2,
      position: [round4(bz.pos[0]), round4(bz.pos[1] + 1.35), round4(bz.pos[2])],
      castShadow: false,
      visible: true,
      metadata: {
        mapPackageId: 'sylvan_map_v1',
        brazierCluster: true,
        brazierIndex: bz.index,
        maxActiveLights: 4,
        nightReactive: true,
        linkedObjectId: bz.objectId,
      },
    });
  }

  return {
    separable: Boolean(match?.separable),
    pillarCount: pillarsSpec.length,
    brazierCount: braziersSpec.length,
    steleCount: stelaeSpec.length,
    lightCount: brazierPositions.length,
    embeddedImageCount,
    embeddedMatCount,
  };
}

/**
 * Stage 7: Build POI Camera Bookmarks from Sanctum + manifest.biomes[].landmark & camOffset.
 */
export function buildSylvanBookmarksStage(ctx, terrainInfo, options = {}) {
  throwIfAborted(options.signal || null);
  const manifest = ctx.manifest || {};
  const terrainGrid = terrainInfo?.terrainGrid || null;
  const resolution = terrainInfo?.resolution || 513;
  const worldSize = terrainInfo?.worldSize || Number(manifest.worldSize) || 360;

  const sanctumY = sampleGridHeight(terrainGrid, resolution, worldSize, 0, 0);
  ctx.cameraBookmarks.push({
    bookmarkId: 'bmk_syl_sanctum_overview',
    name: 'Sanctum Overview',
    biomeId: 'sanctum',
    position: [0, round4(sanctumY + 18), 32],
    target: [0, round4(sanctumY + 1.5), 0],
  });

  const biomes = Array.isArray(manifest.biomes) ? manifest.biomes : [];
  for (let i = 0; i < biomes.length; i += 1) {
    const b = biomes[i];
    if (!b || typeof b !== 'object') continue;
    const lm = b.landmark && typeof b.landmark === 'object' ? b.landmark : null;
    const tx = Number(lm?.x ?? b.cx ?? b.seed?.[0] ?? 0) || 0;
    const tz = Number(lm?.z ?? b.cz ?? b.seed?.[1] ?? 0) || 0;
    const ty = Number.isFinite(Number(lm?.y))
      ? Number(lm.y)
      : sampleGridHeight(terrainGrid, resolution, worldSize, tx, tz);

    const off = b.camOffset;
    const ox = Array.isArray(off) ? (Number(off[0]) || 16) : (Number(off?.x) || 16);
    const oy = Array.isArray(off) ? (Number(off[1]) || 11) : (Number(off?.y) || 11);
    const oz = Array.isArray(off) ? (Number(off[2]) || 20) : (Number(off?.z) || 20);

    const slug = String(b.id || `biome_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const name = String(b.name || b.id || `Biome ${i + 1}`);
    if (slug === 'sanctum' && !lm && !off) continue;

    ctx.cameraBookmarks.push({
      bookmarkId: `bmk_syl_${slug}`,
      name,
      biomeId: b.id || slug,
      position: [round4(tx + ox), round4(ty + oy), round4(tz + oz)],
      target: [round4(tx), round4(ty + 1.5), round4(tz)],
    });
  }

  if (ctx.cameraBookmarks.length > 0) {
    ctx.reportNotes.push(`Đã tạo ${ctx.cameraBookmarks.length} POI Camera Bookmarks.`);
  }
  return { bookmarkCount: ctx.cameraBookmarks.length };
}

/**
 * Full Sylvan Map Package import entrypoint (expands step-by-step across Stages 3–7).
 */
export async function importSylvanMapPackage(dryRun, _worldState, options = {}) {
  const onProgress = options.onProgress;
  const includeTerrain = options.includeTerrain !== false;
  const includeTextures = options.includeTextures !== false;
  const includeModels = options.includeModels !== false;
  const includeInstances = options.includeInstances !== undefined ? options.includeInstances !== false : includeModels;
  const includeBiomes = options.includeBiomes !== false;
  const includeSanctum = options.includeSanctum !== false;
  const includeWaterAndTrails = options.includeWaterAndTrails !== false;
  const includeBookmarks = options.includeBookmarks !== false;

  onProgress?.({ current: 10, total: 100, label: 'Đang chuẩn bị dữ liệu thế giới Sylvan…' });
  const ctx = await createSylvanImporterContext(dryRun, options);
  const worldSize = Number(ctx.manifest.worldSize) || 360;
  const seed = Number.isInteger(Number(ctx.manifest.seed)) ? Number(ctx.manifest.seed) : 8421;

  let terrainInfo = null;
  if (includeTerrain) {
    onProgress?.({ current: 22, total: 100, label: 'Đang dựng Terrain 513×513 (8×8 chunk) & Splat 4 kênh…' });
    terrainInfo = await buildSylvanTerrainStage(ctx, options);
  }

  if (includeModels || includeTextures) {
    onProgress?.({ current: 42, total: 100, label: 'Đang nạp model glTF & khử trùng lặp texture SHA-256…' });
    await buildSylvanModelsAndCustomTexturesStage(ctx, options);
  }

  if (includeInstances) {
    onProgress?.({ current: 58, total: 100, label: 'Đang phân cụm Instance Groups (tilt & tint)…' });
    await buildSylvanInstancesStage(ctx, terrainInfo, options);
  }

  if (includeWaterAndTrails) {
    onProgress?.({ current: 70, total: 100, label: 'Đang dựng hồ nước (Pools) & đường mòn (Trails)…' });
    buildSylvanPoolsAndTrailsStage(ctx, terrainInfo, options);
  }

  if (includeSanctum) {
    onProgress?.({ current: 80, total: 100, label: 'Đang tách Sanctum & cấu hình 9 đèn Brazier…' });
    await buildSylvanSanctumAndBraziersStage(ctx, terrainInfo, options);
  }

  if (includeBiomes) {
    onProgress?.({ current: 88, total: 100, label: 'Đang phân vùng Voronoi 7 biome & khí quyển…' });
    buildSylvanRegionsStage(ctx);
  }

  if (includeBookmarks) {
    buildSylvanBookmarksStage(ctx, terrainInfo, options);
  }

  // Ensure every object has exact regionIds matching spatial containment
  if (ctx.regions.length > 0) {
    for (const obj of ctx.objects) {
      if (Array.isArray(obj.transform?.position)) {
        obj.regionIds = getRegionIdsAt(obj.transform.position, ctx.regions);
      }
    }
  }

  const defaultZone = {
    zoneId: 'zone_0001',
    name: ctx.manifest.name || 'Sylvan Realm',
    bounds: {
      min: [-worldSize / 2, -64, -worldSize / 2],
      max: [worldSize / 2, 128, worldSize / 2],
    },
    metadata: { mapPackageId: 'sylvan_map_v1', seed },
  };

  const defaultEnv = createDefaultPhase7bEnvironment({
    time: { timeOfDay: 14.5, playing: false },
    fog: { mode: 'exp2', color: 'auto' },
  });

  const worldData = {
    schemaVersion: OPEN_WORLD_SCHEMA_VERSION,
    version: 4,
    legacyZones: [defaultZone],
    regions: ctx.regions,
    layers: ctx.layers,
    worldSettings: {
      cellSize: 256,
      worldSize: [512, 512],
      worldOrigin: [0, 0],
      loadRadiusCells: 2,
      streamBudgetMs: 4,
      memoryBudgetMB: 512,
      foliageInstanceLimit: 2_000_000,
      manualObjectLimit: 20_000,
      floatingOriginThreshold: 2_000,
      worldSeed: seed,
      activeLayerId: ctx.layers[0].layerId,
    },
    assets: ctx.assets,
    materials: ctx.materials,
    lights: ctx.lights,
    spawnPoints: ctx.spawnPoints,
    triggers: [],
    prefabs: [],
    terrains: ctx.terrains,
    terrainTileSets: [],
    instanceGroups: ctx.instanceGroups,
    terrainMode: 'legacy',
    environment: defaultEnv,
    objects: ctx.objects,
    promptHistory: [],
    ...(ctx.cameraBookmarks.length > 0 ? { cameraBookmarks: ctx.cameraBookmarks } : {}),
  };

  onProgress?.({ current: 95, total: 100, label: 'Hoàn tất dựng thế giới…' });
  return {
    ok: true,
    worldData,
    activeZoneId: defaultZone.zoneId,
    reportNotes: ctx.reportNotes,
  };
}
