import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { crc32Bytes } from '../packageArchive.js';
import { detectZipPackageKind, dryRunMapPackage, listMapPackageAdapters } from './registry.js';
import { hexIntToCssHex, SYLVAN_ADAPTER_ID } from './sylvanAdapter.js';
import {
  compareTerrainGridWithGlbVertices,
  decodePngRgbaNonPremultiplied,
  encodeRawRgbaPng,
  heightmapPngToTerrainGrid,
  resampleAndNormalizeSplatRgba,
} from './pngDecoder.js';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { buildInstanceMatrices } from '../instanceGroups.js';
import { WorldState } from '../state.js';
import { CommandManager, CreateObjectCommand, ImportMapPackageCommand, decodeHeightmapRLE } from '../commands.js';
import { validateWorld } from '../validation.js';
import { computeEnvironmentVariables, computeRegionBlendedAtmosphere } from '../environment/envVariables.js';
import { polygonArea, resolveRegionAt, validateRegion } from '../regions.js';
import { planTerrainBlendShader } from '../render/terrainBlend.js';
import { convertLegacyTerrainToTileSet } from '../terrainTiles.js';
import { importSylvanMapPackage } from './sylvanImporter.js';

function makeTestZip(entries, { deflate = true } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const [name, content] of entries) {
    const nb = enc.encode(name);
    const raw = content instanceof Uint8Array ? content : enc.encode(content);
    const comp = deflate ? new Uint8Array(zlib.deflateRawSync(raw)) : raw;
    const method = deflate ? 8 : 0;
    const crc = crc32Bytes(raw);

    const local = new Uint8Array(30 + nb.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, comp.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nb.length, true);
    local.set(nb, 30);
    locals.push(local, comp);

    const central = new Uint8Array(46 + nb.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, comp.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nb.length, true);
    cv.setUint32(42, offset, true);
    central.set(nb, 46);
    centrals.push(central);
    offset += local.length + comp.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

test('PKG-1: Map Package Adapter Registry registers sylvan_map_v1 and detects ZIP kinds via Central Directory only', async () => {
  const adapters = listMapPackageAdapters();
  assert.ok(adapters.some((a) => a.id === SYLVAN_ADAPTER_ID));

  const sylvanZip = makeTestZip([
    ['map_manifest.json', JSON.stringify({ version: '1.0.0', worldSize: 360 })],
    ['terrain/heightmap.png', new Uint8Array([1, 2, 3])],
  ]);
  const wrappedZip = makeTestZip([
    ['sylvan_open_world_map_1/map_manifest.json', JSON.stringify({ version: '1.0.0', worldSize: 360 })],
  ]);
  const tbeatZip = makeTestZip([
    ['manifest.json', '{}'],
    ['world.json', '{}'],
  ]);
  const owZip = makeTestZip([
    ['manifest.json', '{}'],
    ['cells/0,0.json', '{}'],
  ]);
  const unknownZip = makeTestZip([['readme.txt', 'hello']]);

  const d1 = await detectZipPackageKind(sylvanZip);
  assert.equal(d1.kind, 'map_package');
  assert.equal(d1.adapterId, SYLVAN_ADAPTER_ID);
  assert.equal(d1.rootPrefix, '');

  const d2 = await detectZipPackageKind(wrappedZip);
  assert.equal(d2.kind, 'map_package');
  assert.equal(d2.rootPrefix, 'sylvan_open_world_map_1/');

  assert.equal((await detectZipPackageKind(tbeatZip)).kind, 'tbeat_project');
  assert.equal((await detectZipPackageKind(owZip)).kind, 'open_world_cells');
  assert.equal((await detectZipPackageKind(unknownZip)).kind, 'unknown_zip');
});

test('PKG-1: hexIntToCssHex converts Sylvan integer colors accurately', () => {
  assert.equal(hexIntToCssHex(3227689), '#314029');
  assert.equal(hexIntToCssHex(16771252), '#ffe8b4');
  assert.equal(hexIntToCssHex(10935728), '#a6ddb0');
  assert.equal(hexIntToCssHex(3490336), '#354220');
});

test('PKG-1: pure-JS PNG decoder preserves RGB with low alpha (A=5, no premultiply) & normalizes splat 256->512 sum=255', async () => {
  // Build 4x4 RGBA splat with non-normalized sums (e.g. 209..298) and low A=5
  const raw = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i += 1) {
    raw[i * 4] = 200;
    raw[i * 4 + 1] = 80;
    raw[i * 4 + 2] = 13;
    raw[i * 4 + 3] = 5; // sum = 298!
  }
  const pngBytes = encodeRawRgbaPng(raw, 4, 4);
  const decoded = await decodePngRgbaNonPremultiplied(pngBytes);
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 4);
  assert.equal(decoded.data[0], 200);
  assert.equal(decoded.data[1], 80);
  assert.equal(decoded.data[2], 13);
  assert.equal(decoded.data[3], 5);

  const norm = resampleAndNormalizeSplatRgba(decoded, { targetSize: 16 });
  assert.equal(norm.width, 16);
  assert.equal(norm.height, 16);
  for (let i = 0; i < 16 * 16; i += 1) {
    const o = i * 4;
    const sum = norm.data[o] + norm.data[o + 1] + norm.data[o + 2] + norm.data[o + 3];
    assert.equal(sum, 255, `Pixel ${i} sum must equal 255`);
    assert.ok(norm.data[o] > norm.data[o + 1] && norm.data[o + 3] >= 3);
  }
});

test('PKG-1 / PKG-4: heightmap bicubic 512->513 resampling stays smooth and matches GLB test surface', async () => {
  const w = 32;
  const h = 32;
  const rgba = new Uint8Array(w * h * 4);
  for (let z = 0; z < h; z += 1) {
    for (let x = 0; x < w; x += 1) {
      const v = Math.round(((x + z) / (w + h - 2)) * 255);
      const o = (z * w + x) * 4;
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  }
  const png = await decodePngRgbaNonPremultiplied(encodeRawRgbaPng(rgba, w, h));
  const grid = heightmapPngToTerrainGrid(png, { minY: -2, maxY: 18, targetSize: 65, smoothPasses: 1 });
  assert.equal(grid.length, 65 * 65);
  assert.ok(Math.abs(grid[0] - (-2)) < 0.4);
  assert.ok(Math.abs(grid[grid.length - 1] - 18) < 0.4);

  const fakeGlbPos = new Float32Array([0, 8, 0, -180, -2, -180, 180, 18, 180]);
  const cmp = compareTerrainGridWithGlbVertices(grid, 65, 360, fakeGlbPos);
  assert.equal(cmp.sampleCount, 3);
  assert.ok(cmp.maxDiffM < 0.5, `Expected diff < 0.5m, got ${cmp.maxDiffM}`);
});

test('PKG-1: dryRunMapPackage reads manifest and counts without mutating WorldState', async () => {
  const ws = new WorldState();
  const before = JSON.stringify(ws.serializeWorld());
  const manifest = {
    version: '1.0.0',
    name: 'Sylvan Test Realm',
    seed: 8421,
    worldSize: 360,
    worldHalf: 180,
    waterLevel: -0.18,
    heightRange: { minY: -1.34, maxY: 20.3298 },
    biomes: [{ id: 'b0' }, { id: 'b1' }],
    trails: [{ targetBiome: 'b1', points: [{ x: 0, z: 0 }, { x: 10, z: 10 }] }],
    pools: [{ x: 10, z: 10, lobeA: [8, 6], lobeB: [5, 5] }],
    recipes: { pine: { key: 'pine', gltf: 'assets/glTF/pine.gltf', layer: 'canopy', baseScale: 1 } },
    placements: [{ recipeKey: 'pine', layer: 'canopy', biome: 'b0', x: 1, y: 0, z: 1, scale: 1, rotY: 0, gltf: 'assets/glTF/pine.gltf' }],
    structures: { pillars: [{ x: 0, z: 0 }], braziers: [{ x: 2, z: 2 }], stelae: [{ x: 4, z: 4 }] },
  };
  const dummyPng = encodeRawRgbaPng(new Uint8Array([255, 0, 0, 255]), 1, 1);
  const zip = makeTestZip([
    ['map_manifest.json', JSON.stringify(manifest)],
    ['terrain/heightmap.png', dummyPng],
    ['terrain/splat_map.png', dummyPng],
    ['terrain/textures/grass_05.png', dummyPng],
    ['assets/custom_textures/birch_bark.png', dummyPng],
    ['assets/glTF/pine.gltf', '{}'],
  ]);

  const dry = await dryRunMapPackage(zip, ws);
  assert.equal(dry.ok, true);
  assert.equal(dry.adapterId, SYLVAN_ADAPTER_ID);
  assert.equal(dry.packageName, 'Sylvan Test Realm');
  assert.equal(dry.counts.biomes, 2);
  assert.equal(dry.counts.trails, 1);
  assert.equal(dry.counts.pools, 1);
  assert.equal(dry.counts.placements, 1);
  assert.equal(dry.counts.pillars, 1);
  assert.equal(dry.counts.braziers, 1);
  assert.equal(dry.counts.stelae, 1);
  assert.equal(dry.counts.terrainTextures, 1);
  assert.equal(dry.counts.customTextures, 1);
  assert.equal(JSON.stringify(ws.serializeWorld()), before, 'Dry-run must not mutate WorldState');
});

test('PKG-2: ImportMapPackageCommand replaces world in one transaction and Undo restores exact hash', () => {
  const ws = new WorldState();
  const cm = new CommandManager(ws);
  cm.execute(new CreateObjectCommand({ name: 'ExistingMarker', assetId: 'asset_tree_001', position: [5, 0, 5] }));
  const preHash = JSON.stringify(ws.serializeWorld());

  const nextWorld = ws.serializeWorld();
  nextWorld.objects = [];
  nextWorld.zones[0].name = 'Sylvan_Zone_001';

  cm.execute(new ImportMapPackageCommand({
    nextWorldData: nextWorld,
    label: 'Import Map Package (Sylvan Test)',
  }));
  assert.equal(ws.getObjects().length, 0);
  assert.equal(ws.getZones()[0].name, 'Sylvan_Zone_001');
  assert.equal(cm.canUndo(), true);

  cm.undo();
  assert.equal(JSON.stringify(ws.serializeWorld()), preHash, 'Undo 1 step must restore exact pre-import hash');
});

function makeTestGlbWithPositions(positionsFloat32) {
  const jsonObj = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'OpenWorldTerrain', mesh: 0 }],
    meshes: [{ name: 'OpenWorldTerrain', primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: positionsFloat32.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positionsFloat32.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: positionsFloat32.length / 3, type: 'VEC3' }],
  };
  let jsonBytes = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad) {
    const padded = new Uint8Array(jsonBytes.length + jsonPad);
    padded.set(jsonBytes);
    padded.fill(0x20, jsonBytes.length);
    jsonBytes = padded;
  }
  const binRaw = new Uint8Array(positionsFloat32.buffer, positionsFloat32.byteOffset, positionsFloat32.byteLength);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const binBytes = new Uint8Array(binRaw.length + binPad);
  binBytes.set(binRaw);

  const totalLen = 12 + 8 + jsonBytes.length + 8 + binBytes.length;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const binOff = 20 + jsonBytes.length;
  view.setUint32(binOff, binBytes.length, true);
  view.setUint32(binOff + 4, 0x004e4942, true);
  out.set(binBytes, binOff + 8);
  return out;
}

test('Stage 3 / PKG-4: 513x513 chunked terrain, RGBA splat asset, GLB parity & tile conversion pass validation', async () => {
  const hmW = 64;
  const hmRgba = new Uint8Array(hmW * hmW * 4);
  for (let z = 0; z < hmW; z += 1) {
    for (let x = 0; x < hmW; x += 1) {
      const val = Math.round(((x + z) / (2 * (hmW - 1))) * 255);
      const o = (z * hmW + x) * 4;
      hmRgba[o] = val; hmRgba[o + 1] = val; hmRgba[o + 2] = val; hmRgba[o + 3] = 255;
    }
  }
  const splatRgba = new Uint8Array(32 * 32 * 4);
  for (let i = 0; i < 32 * 32; i += 1) {
    splatRgba[i * 4] = 180;
    splatRgba[i * 4 + 1] = 40;
    splatRgba[i * 4 + 2] = 30;
    splatRgba[i * 4 + 3] = 5;
  }
  const texPng = encodeRawRgbaPng(new Uint8Array([100, 140, 80, 255]), 1, 1);

  const sampleVerts = new Float32Array([
    -180, -1.34, -180,
    0, (-1.34 + 20.3298) / 2, 0,
    180, 20.3298, 180,
  ]);
  const glbBytes = makeTestGlbWithPositions(sampleVerts);

  const manifest = {
    version: '1.0.0',
    name: 'Sylvan Terrain Test',
    seed: 8421,
    worldSize: 360,
    worldHalf: 180,
    waterLevel: -0.18,
    heightRange: { minY: -1.34, maxY: 20.3298 },
    biomes: [],
    trails: [],
    pools: [],
    recipes: {},
    placements: [],
    structures: { pillars: [], braziers: [], stelae: [] },
  };

  const zip = makeTestZip([
    ['map_manifest.json', JSON.stringify(manifest)],
    ['terrain/heightmap.png', encodeRawRgbaPng(hmRgba, hmW, hmW)],
    ['terrain/splat_map.png', encodeRawRgbaPng(splatRgba, 32, 32)],
    ['terrain/terrain.glb', glbBytes],
    ['terrain/textures/grass_05.png', texPng],
    ['terrain/textures/dirt.png', texPng],
    ['terrain/textures/sand.png', texPng],
    ['terrain/textures/rock.png', texPng],
  ]);

  const dry = await dryRunMapPackage(zip);
  assert.equal(dry.ok, true);

  const res = await importSylvanMapPackage(dry, null, { persistToIdb: false, terrainMode: 'heightmap' });
  assert.equal(res.ok, true);
  assert.equal(res.worldData.terrains.length, 1);

  const ter = res.worldData.terrains[0];
  assert.equal(ter.width, 360);
  assert.equal(ter.depth, 360);
  assert.equal(ter.resolution, 513);
  assert.equal(decodeHeightmapRLE(ter.heights, 513 * 513).length, 513 * 513);
  assert.equal(ter.metadata.chunkGrid, 8);
  assert.equal(ter.metadata.chunkCells, 64);
  assert.equal(ter.layers.length, 4);
  assert.equal(ter.layers[0].tile, 18);
  assert.ok(ter.splatTextureAssetId);
  assert.ok(ter.metadata.glbParity.maxDiffM < 0.35, `Expected GLB parity < 0.35m, got ${ter.metadata.glbParity.maxDiffM}`);

  const ws = new WorldState();
  ws.replaceWorldData(res.worldData);
  const check = validateWorld(ws.serializeWorld());
  assert.equal(check.valid, true, check.errors.join('; '));

  // Verify Phase 9 Convert Terrain to Tiles compatibility
  const converted = convertLegacyTerrainToTileSet(ter, { tileSize: 256, seed: 8421 });
  assert.ok(converted.tileKeys.length >= 4);
  assert.equal(converted.terrainTileSet.legacySource.resolution, 513);

  // Verify terrainBlend sampler planning with splat map
  const matDefs = ter.layers.map((l) => res.worldData.materials.find((m) => m.materialId === l.materialId));
  const plan16 = planTerrainBlendShader({ layers: ter.layers, materialDefs: matDefs, maxTextures: 16, hasSplatMap: true });
  assert.equal(plan16.useSplatMap, true);
  assert.ok(plan16.samplerCount <= 14);
});

test('Stage 4: buildInstanceMatrices matches Three.js YXZ Euler (yaw, tiltX, tiltZ) & linear RGB tintColors', () => {
  const transforms = [14.5, 3.25, -22.1, 1.15, 1.8, 2.2, 1.5, 0];
  const tilts = [0.18, -0.12];
  const tintColors = [0.25, 0.5, 0.75];
  const built = buildInstanceMatrices(transforms, { includeColors: true, tilts, tintColors });

  const expected = new Matrix4().compose(
    new Vector3(14.5, 3.25, -22.1),
    new Quaternion().setFromEuler(new Euler(tilts[0], transforms[3], tilts[1], 'YXZ')),
    new Vector3(1.8, 2.2, 1.5)
  );
  for (let i = 0; i < 16; i += 1) {
    assert.ok(Math.abs(built.matrices[i] - expected.elements[i]) < 1e-5, `Matrix element ${i} mismatch`);
  }
  assert.ok(Math.abs(built.colors[0] - 0.25) < 1e-6);
  assert.ok(Math.abs(built.colors[1] - 0.5) < 1e-6);
  assert.ok(Math.abs(built.colors[2] - 0.75) < 1e-6);
});

test('Stage 4: custom textures, SHA-256 shared glTF .png/.bin dedupe, and 7,225 tilted/tinted instances', async () => {
  const sharedGrassPng = encodeRawRgbaPng(new Uint8Array([40, 160, 50, 255, 50, 170, 60, 255, 60, 180, 70, 255, 70, 190, 80, 255]), 2, 2);
  const birchBarkPng = encodeRawRgbaPng(new Uint8Array([220, 215, 200, 255]), 1, 1);
  const coldSlatePng = encodeRawRgbaPng(new Uint8Array([90, 100, 115, 255]), 1, 1);
  const binA = new Uint8Array([1, 2, 3, 4]);
  const binB = new Uint8Array([5, 6, 7, 8]);

  const gltfA = JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ uri: 'pine.bin', byteLength: 4 }],
    images: [{ uri: 'shared_foliage.png' }, { uri: '../custom_textures/birch_bark.png' }],
  });
  const gltfB = JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ uri: 'fern.bin', byteLength: 4 }],
    images: [{ uri: 'shared_foliage.png' }],
  });

  const placements = [];
  for (let i = 0; i < 7225; i += 1) {
    const isCanopy = i % 5 === 0;
    const x = ((i * 73) % 340) - 170;
    const z = ((i * 137) % 340) - 170;
    placements.push({
      recipeKey: isCanopy ? 'pine' : 'fern',
      layer: isCanopy ? 'canopy' : 'ground',
      biome: 'b0',
      x,
      y: 1.5,
      z,
      scale: 0.9 + (i % 4) * 0.1,
      rotY: (i % 360) * (Math.PI / 180),
      tiltX: ((i % 7) - 3) * 0.03,
      tiltZ: ((i % 5) - 2) * 0.03,
      tintHex: isCanopy ? 0xffe8b4 : 0xa6ddb0,
      gltf: isCanopy ? 'assets/glTF/pine.gltf' : 'assets/glTF/fern.gltf',
    });
  }

  const hmPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(128), 8, 8);
  const splatPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(64), 8, 8);
  const manifest = {
    version: '1.0.0',
    name: 'Sylvan 7225 Test',
    seed: 8421,
    worldSize: 360,
    worldHalf: 180,
    waterLevel: -0.18,
    heightRange: { minY: -1.34, maxY: 20.3298 },
    biomes: [],
    trails: [],
    pools: [],
    recipes: {
      pine: { key: 'pine', gltf: 'assets/glTF/pine.gltf', layer: 'canopy', baseScale: 1.5, castShadow: true },
      fern: { key: 'fern', gltf: 'assets/glTF/fern.gltf', layer: 'ground', baseScale: 0.8, castShadow: false },
    },
    placements,
    structures: { pillars: [], braziers: [], stelae: [] },
  };

  const zip = makeTestZip([
    ['map_manifest.json', JSON.stringify(manifest)],
    ['terrain/heightmap.png', hmPng],
    ['terrain/splat_map.png', splatPng],
    ['terrain/textures/grass_05.png', sharedGrassPng],
    ['assets/custom_textures/birch_bark.png', birchBarkPng],
    ['assets/custom_textures/cold_slate.png', coldSlatePng],
    ['assets/glTF/pine.gltf', gltfA],
    ['assets/glTF/pine.bin', binA],
    ['assets/glTF/fern.gltf', gltfB],
    ['assets/glTF/fern.bin', binB],
    ['assets/glTF/shared_foliage.png', sharedGrassPng],
  ]);

  const dry = await dryRunMapPackage(zip);
  assert.equal(dry.ok, true);

  const debugBlobs = { contentBlobs: [], sharedResources: [], assetBundles: [] };
  const res = await importSylvanMapPackage(dry, null, {
    persistToIdb: false,
    preset: 'full',
    collectDebugBlobs: debugBlobs,
  });
  assert.equal(res.ok, true);

  // Verify shared_foliage.png was deduplicated to 1 sharedResource record across both models + 2 .bin + 1 birch_bark
  assert.equal(debugBlobs.assetBundles.length, 2);
  assert.equal(debugBlobs.sharedResources.length, 4, 'Expected 2 .bin + 1 shared_foliage.png + 1 birch_bark.png');
  const sharedImgResources = debugBlobs.sharedResources.filter((r) => r.name === 'shared_foliage.png');
  assert.equal(sharedImgResources.length, 1);

  const ws = new WorldState();
  ws.replaceWorldData(res.worldData);
  assert.equal(ws.getFoliageInstanceCount(), 7225);

  const check = validateWorld(ws.serializeWorld());
  assert.equal(check.valid, true, check.errors.join('; '));

  // Verify shadow cast setting & tilt/tint presence
  const groups = ws.getInstanceGroups();
  const fernGroup = groups.find((g) => g.layerId === 'layer_syl_ground');
  const pineGroup = groups.find((g) => g.layerId === 'layer_syl_canopy');
  assert.equal(fernGroup.castShadow, false);
  assert.equal(pineGroup.castShadow, true);
  assert.ok(Array.isArray(pineGroup.tilts) && pineGroup.tilts.length === pineGroup.count * 2);
  assert.ok(Array.isArray(pineGroup.tintColors) && pineGroup.tintColors.length === pineGroup.count * 3);

  // Quick preset thins large placements deterministically
  const quickRes = await importSylvanMapPackage(dry, null, { persistToIdb: false, preset: 'quick' });
  const quickTotal = quickRes.worldData.instanceGroups.reduce((s, g) => s + g.count, 0);
  assert.ok(quickTotal > 0 && quickTotal <= 1850, `Expected quick thinned total <= 1850, got ${quickTotal}`);
});

test('Stage 5: 7 Voronoi biomes tile 360x360 cleanly (area = 129,600 m^2) and blend atmosphere colors smoothly', async () => {
  const biomes = [
    { id: 'sanctum', name: 'Ancient Sanctum', cx: 0, cz: 0, atmosphere: { fogColor: 0x314029, fogDensity: 0.008, sunColor: 0xffe8b4, skyColor: 0x6ea6d8, groundColor: 0x354220 } },
    { id: 'birch', name: 'Silver Birchwood', cx: -105, cz: -95, atmosphere: { fogColor: 0xa6ddb0, fogDensity: 0.004, sunColor: 0xfff6dc, skyColor: 0x89c4f4, groundColor: 0x4b5e36 } },
    { id: 'pine', name: 'Deep Pine Highlands', cx: 110, cz: -90, atmosphere: { fogColor: 0x24342e, fogDensity: 0.011, sunColor: 0xdbe9ff, skyColor: 0x3d5c6e, groundColor: 0x222c24 } },
    { id: 'marsh', name: 'Misty Fen', cx: -115, cz: 85, atmosphere: { fogColor: 0x526b62, fogDensity: 0.016, sunColor: 0xcfe8d5, skyColor: 0x627c7a, groundColor: 0x2e3b32 } },
    { id: 'meadow', name: 'Sunlit Glade', cx: 95, cz: 100, atmosphere: { fogColor: 0xcbe8b8, fogDensity: 0.003, sunColor: 0xfff0c2, skyColor: 0x82ccff, groundColor: 0x55733b } },
    { id: 'ridge', name: 'Slate Ridge', cx: -10, cz: -140, atmosphere: { fogColor: 0x707b8a, fogDensity: 0.006, sunColor: 0xedf2ff, skyColor: 0x5d728a, groundColor: 0x444852 } },
    { id: 'cove', name: 'Whispering Hollow', cx: 15, cz: 135, atmosphere: { fogColor: 0x40595c, fogDensity: 0.009, sunColor: 0xd8f3ec, skyColor: 0x48767d, groundColor: 0x283836 } },
  ];

  const hmPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(128), 8, 8);
  const splatPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(64), 8, 8);
  const manifest = {
    version: '1.0.0',
    name: 'Sylvan 7 Biomes',
    seed: 8421,
    worldSize: 360,
    worldHalf: 180,
    blendWidth: 18,
    biomes,
    trails: [],
    pools: [],
    recipes: {},
    placements: [],
    structures: { pillars: [], braziers: [], stelae: [] },
  };
  const zip = makeTestZip([
    ['map_manifest.json', JSON.stringify(manifest)],
    ['terrain/heightmap.png', hmPng],
    ['terrain/splat_map.png', splatPng],
  ]);

  const dry = await dryRunMapPackage(zip);
  const res = await importSylvanMapPackage(dry, null, { persistToIdb: false, includeModels: false, includeInstances: false });
  assert.equal(res.ok, true);
  assert.equal(res.worldData.regions.length, 7);

  let areaSum = 0;
  for (const reg of res.worldData.regions) {
    const errs = validateRegion(reg);
    assert.deepEqual(errs, [], `Region ${reg.regionId} failed validation: ${errs.join('; ')}`);
    areaSum += polygonArea(reg.shape.points);
  }
  assert.ok(Math.abs(areaSum - 360 * 360) < 0.5, `Expected Voronoi total area 129600 m^2, got ${areaSum}`);

  for (const b of biomes) {
    const hit = resolveRegionAt([b.cx, 0, b.cz], res.worldData.regions);
    assert.ok(hit && hit.metadata.biomeId === b.id, `Seed (${b.cx},${b.cz}) must resolve to ${b.id}`);
  }

  const ws = new WorldState();
  ws.replaceWorldData(res.worldData);
  const worldCheck = validateWorld(ws.serializeWorld());
  assert.equal(worldCheck.valid, true, worldCheck.errors.join('; '));

  // Verify smooth atmosphere blend across Sanctum -> Silver Birchwood
  const baseVars = computeEnvironmentVariables({ timeOfDay: 14.5, environment: res.worldData.environment });
  const weights = new Map();
  const inSanctum = computeRegionBlendedAtmosphere({
    vars: baseVars,
    cameraPosition: [0, 2, 0],
    regions: res.worldData.regions,
    activeWeights: weights,
    dtSec: 0,
  });
  assert.equal(inSanctum.activeRegionId, 'region_syl_sanctum');
  assert.equal(inSanctum.vars.fogColor, '#314029');
  assert.equal(inSanctum.vars.sunColor, '#ffe8b4');
  assert.equal(inSanctum.vars.skyZenith, '#6ea6d8');

  const partialBirch = computeRegionBlendedAtmosphere({
    vars: baseVars,
    cameraPosition: [-105, 2, -95],
    regions: res.worldData.regions,
    activeWeights: weights,
    dtSec: 0.1,
  });
  assert.equal(partialBirch.activeRegionId, 'region_syl_birch');
  assert.notEqual(partialBirch.vars.fogColor, '#314029');
  assert.notEqual(partialBirch.vars.fogColor, '#a6ddb0', 'dtSec=0.1 must interpolate smoothly instead of snapping');
});

function makeMultiNodeSanctumGlb(nodeSpecs, embeddedPngBytes = null) {
  // Build simple multi-node GLB with optional embedded PNG texture & material
  const posChunks = [];
  let totalPosBytes = 0;
  for (const spec of nodeSpecs) {
    const cx = spec.x || 0;
    const cy = spec.y || 0;
    const cz = spec.z || 0;
    const tri = new Float32Array([
      cx - 0.5, cy, cz - 0.5,
      cx + 0.5, cy, cz - 0.5,
      cx, cy + 2.0, cz + 0.5,
    ]);
    posChunks.push(tri);
    totalPosBytes += tri.byteLength;
  }
  const pngLen = embeddedPngBytes ? embeddedPngBytes.byteLength : 0;
  const binLen = totalPosBytes + pngLen;
  const binRaw = new Uint8Array(binLen);
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  const nodes = [];

  let offset = 0;
  for (let i = 0; i < nodeSpecs.length; i += 1) {
    const spec = nodeSpecs[i];
    const tri = posChunks[i];
    binRaw.set(new Uint8Array(tri.buffer, tri.byteOffset, tri.byteLength), offset);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: tri.byteLength });
    accessors.push({ bufferView: i, componentType: 5126, count: 3, type: 'VEC3' });
    meshes.push({
      name: spec.meshName || spec.name,
      primitives: [{ attributes: { POSITION: i }, ...(embeddedPngBytes ? { material: 0 } : {}) }],
    });
    nodes.push({ name: spec.name, mesh: i });
    offset += tri.byteLength;
  }

  const images = [];
  const textures = [];
  const materials = [];
  if (embeddedPngBytes) {
    binRaw.set(embeddedPngBytes, offset);
    const imgBvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: pngLen });
    images.push({ name: 'sanctum_stone_tex', mimeType: 'image/png', bufferView: imgBvIdx });
    textures.push({ source: 0 });
    materials.push({
      name: 'SanctumStoneMat',
      pbrMetallicRoughness: {
        baseColorFactor: [0.85, 0.85, 0.85, 1.0],
        roughnessFactor: 0.78,
        metallicFactor: 0.08,
        baseColorTexture: { index: 0 },
      },
      emissiveFactor: [0.1, 0.05, 0.0],
    });
  }

  const jsonObj = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    ...(materials.length ? { materials, textures, images } : {}),
    buffers: [{ byteLength: binRaw.byteLength }],
    bufferViews,
    accessors,
  };

  let jsonBytes = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad) {
    const p = new Uint8Array(jsonBytes.length + jsonPad);
    p.set(jsonBytes);
    p.fill(0x20, jsonBytes.length);
    jsonBytes = p;
  }
  const binPad = (4 - (binRaw.byteLength % 4)) % 4;
  const binBytes = new Uint8Array(binRaw.byteLength + binPad);
  binBytes.set(binRaw);

  const totalLen = 12 + 8 + jsonBytes.length + 8 + binBytes.length;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const binOff = 20 + jsonBytes.length;
  view.setUint32(binOff, binBytes.length, true);
  view.setUint32(binOff + 4, 0x004e4942, true);
  out.set(binBytes, binOff + 8);
  return out;
}

test('Stage 6: 4 dual-lobe pools, 6 trails, separable Sanctum GLB (4 pillars/9 braziers/10 stelae), merged fallback & <=4 nearest brazier lights', async () => {
  const { build: buildWater, validate: validateWater } = await import('../ai/generators/water.js');
  const { build: buildPath } = await import('../ai/generators/path.js');
  const { selectNearestBrazierLightIds, computeBrazierFrameState } = await import('./brazierLighting.js');

  const hmPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(128), 8, 8);
  const splatPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(64), 8, 8);
  const sanctumTexPng = encodeRawRgbaPng(new Uint8Array([140, 145, 155, 255, 130, 135, 145, 255, 120, 125, 135, 255, 150, 155, 165, 255]), 2, 2);

  const pillars = Array.from({ length: 4 }, (_, i) => ({
    x: (i < 2 ? -1 : 1) * 8,
    y: 1.5,
    z: (i % 2 === 0 ? -1 : 1) * 8,
  }));
  const braziers = Array.from({ length: 9 }, (_, i) => {
    const ang = (i / 9) * Math.PI * 2;
    return { x: Math.cos(ang) * 14, y: 1.2, z: Math.sin(ang) * 14 };
  });
  const stelae = Array.from({ length: 10 }, (_, i) => {
    const ang = (i / 10) * Math.PI * 2 + 0.15;
    return { x: Math.cos(ang) * 20, y: 1.0, z: Math.sin(ang) * 20 };
  });

  const nodeSpecs = [
    { name: 'SanctumBase', x: 0, y: 0, z: 0 },
    { name: 'CenterObelisk', x: 0, y: 1, z: 0 },
    ...pillars.map((p, i) => ({ name: `Pillar_${i}`, ...p })),
    ...braziers.map((b, i) => ({ name: `Brazier_${i}`, ...b })),
    ...stelae.map((s, i) => ({ name: `Stele_${i}`, ...s })),
  ];
  const separableGlb = makeMultiNodeSanctumGlb(nodeSpecs, sanctumTexPng);

  const pools = [
    { x: 45, z: -30, lobeA: { x: 45, z: -30, rx: 9, rz: 6 }, lobeB: { x: 52, z: -26, rx: 6, rz: 5 } },
    { x: -55, z: 40, lobeA: [10, 7, 0, 0], lobeB: [6, 5, 6, -3] },
    { x: 75, z: 65, lobeA: [8, 8], lobeB: [5, 4, -5, 4] },
    { x: -80, z: -60, lobeA: [7, 9], lobeB: [5, 6, 4, 5] },
  ];
  const longTrailPts = Array.from({ length: 90 }, (_, k) => [k * 1.5 - 60, Math.sin(k * 0.2) * 15]);
  const trails = Array.from({ length: 6 }, (_, i) => ({
    targetBiome: `b${i}`,
    width: 3.4,
    points: i === 0 ? longTrailPts : [[0, 0], [15 * (i + 1), -10 * i], [30 * (i + 1), 12 * i]],
  }));

  const manifest = {
    version: '1.0.0',
    name: 'Sylvan Stage 6',
    seed: 8421,
    worldSize: 360,
    worldHalf: 180,
    waterLevel: -0.18,
    biomes: [{ id: 'sanctum', name: 'Sanctum', cx: 0, cz: 0, atmosphere: { fogColor: 0x314029 } }],
    pools,
    trails,
    recipes: {},
    placements: [],
    structures: { pillars, braziers, stelae },
  };

  const zip = makeTestZip([
    ['map_manifest.json', JSON.stringify(manifest)],
    ['terrain/heightmap.png', hmPng],
    ['terrain/splat_map.png', splatPng],
    ['sanctum/sanctum_structures.glb', separableGlb],
  ]);

  const dry = await dryRunMapPackage(zip);
  const res = await importSylvanMapPackage(dry, null, { persistToIdb: false });
  assert.equal(res.ok, true);

  const ws = new WorldState();
  ws.replaceWorldData(res.worldData);
  const v = validateWorld(ws.serializeWorld());
  assert.equal(v.valid, true, v.errors.join('; '));

  // Verify 4 pools & organic lobe mesh build
  const waterObjs = ws.getObjects().filter((o) => o.type === 'water');
  assert.equal(waterObjs.length, 4);
  for (const wObj of waterObjs) {
    const wValid = validateWater(wObj.generator.params, wObj.generator.seed);
    assert.ok(wValid.params.lobeA && wValid.params.lobeB);
    const builtPool = buildWater(wObj.generator.params);
    const mesh = builtPool.children[0];
    assert.ok(mesh.geometry.attributes.position.count > 100);
    assert.ok(Math.abs(mesh.position.y - 0) < 1e-6);
  }

  // Verify 6 trails & <= 64 downsampled span-preserving points
  const pathObjs = ws.getObjects().filter((o) => o.type === 'path');
  assert.equal(pathObjs.length, 6);
  assert.equal(pathObjs[0].generator.params.points.length, 64);
  assert.deepEqual(pathObjs[0].generator.params.points[0], [-60, 0]);
  const builtTrail = buildPath(pathObjs[0].generator.params, { getHeightAt: () => 2.5 });
  assert.ok(builtTrail.children[0].geometry.attributes.position.count > 20);

  // Verify Sanctum hierarchy, shared asset + embedded texture/material extraction
  const objs = ws.getObjects();
  const root = objs.find((o) => o.name === 'Sanctum' && o.type === 'group');
  assert.ok(root);
  const subGroups = objs.filter((o) => o.parentId === root.objectId && o.type === 'group');
  assert.equal(subGroups.length, 4);

  const pillarObjs = objs.filter((o) => o.metadata?.structureKind === 'pillar');
  const brazierObjs = objs.filter((o) => o.metadata?.structureKind === 'brazier');
  const steleObjs = objs.filter((o) => o.metadata?.structureKind === 'stele');
  assert.equal(pillarObjs.length, 4);
  assert.equal(brazierObjs.length, 9);
  assert.equal(steleObjs.length, 10);
  assert.ok(pillarObjs.every((p) => p.assetId === 'asset_syl_sanctum_glb' && p.metadata.glbNodeNames.length >= 1));
  assert.ok(res.worldData.assets.some((a) => a.type === 'texture' && a.name === 'sanctum_stone_tex'));
  assert.ok(res.worldData.materials.some((m) => m.name === 'SanctumStoneMat' && m.maps?.albedo?.textureAssetId));

  // Verify 9 brazier non-shadow PointLights & max-4 nearest culling
  const lights = ws.getLights();
  assert.equal(lights.length, 9);
  assert.ok(lights.every((l) => l.kind === 'point' && l.castShadow === false && l.metadata?.brazierCluster));

  const camNear0 = [braziers[0].x, 2, braziers[0].z];
  const camOpposite = [braziers[4].x, 2, braziers[4].z];
  const active0 = selectNearestBrazierLightIds(lights, camNear0, 4);
  const active4 = selectNearestBrazierLightIds(lights, camOpposite, 4);
  assert.equal(active0.size, 4);
  assert.equal(active4.size, 4);
  assert.ok(active0.has('light_syl_brazier_01'));
  assert.ok(active4.has('light_syl_brazier_05'));
  assert.notDeepEqual([...active0], [...active4], 'Nearest 4 braziers must update dynamically when camera moves');

  const dayFrame = computeBrazierFrameState({ lights, cameraPosition: camNear0, nightFactor: 0, manualBoost: 0, timeSec: 1.0 });
  const nightFrame = computeBrazierFrameState({ lights, cameraPosition: camNear0, nightFactor: 1, manualBoost: 0, timeSec: 1.0 });
  const manualFrame = computeBrazierFrameState({ lights, cameraPosition: camNear0, nightFactor: 0, manualBoost: 1, timeSec: 1.0 });
  assert.ok(
    nightFrame.perLight.get('light_syl_brazier_01').lightIntensity >
    dayFrame.perLight.get('light_syl_brazier_01').lightIntensity * 2.5
  );
  assert.equal(
    manualFrame.perLight.get('light_syl_brazier_01').lightIntensity,
    nightFrame.perLight.get('light_syl_brazier_01').lightIntensity
  );
  assert.equal(nightFrame.perLight.get('light_syl_brazier_05').lightIntensity, 0, 'Beyond 4 nearest must keep PointLight off');
  assert.ok(nightFrame.perLight.get('light_syl_brazier_05').spriteOpacity > 0.3, 'Distant braziers still emit glow sprite');

  // Verify merged/indivisible GLB fallback preserves original model + creates manifest markers + warning note
  const mergedGlb = makeMultiNodeSanctumGlb([{ name: 'MergedSanctum', x: 0, y: 0, z: 0 }]);
  const mergedZip = makeTestZip([
    ['map_manifest.json', JSON.stringify(manifest)],
    ['terrain/heightmap.png', hmPng],
    ['terrain/splat_map.png', splatPng],
    ['sanctum/sanctum_structures.glb', mergedGlb],
  ]);
  const mergedDry = await dryRunMapPackage(mergedZip);
  const mergedRes = await importSylvanMapPackage(mergedDry, null, { persistToIdb: false });
  assert.equal(mergedRes.ok, true);
  assert.ok(mergedRes.worldData.objects.some((o) => o.objectId === 'obj_syl_sanctum_merged'));
  assert.equal(mergedRes.worldData.objects.filter((o) => o.metadata?.markerOnly).length, 23);
  assert.ok(mergedRes.reportNotes.some((n) => /mesh gộp/i.test(n)));
});

test('Stage 7: POI Camera Bookmarks, quality-tiered brazier fire particles & WorldState serialization parity', async () => {
  const { shouldEnableBrazierFireParticles } = await import('./brazierLighting.js');

  assert.equal(shouldEnableBrazierFireParticles({ quality: 'low', isSoftwareGl: false, shadingMode: 'lit' }), false);
  assert.equal(shouldEnableBrazierFireParticles({ quality: 'high', isSoftwareGl: true, shadingMode: 'lit' }), false);
  assert.equal(shouldEnableBrazierFireParticles({ quality: 'high', isSoftwareGl: false, shadingMode: 'wireframe' }), false);
  assert.equal(shouldEnableBrazierFireParticles({ quality: 'medium', isSoftwareGl: false, shadingMode: 'lit' }), true);
  assert.equal(shouldEnableBrazierFireParticles({ quality: 'high', isSoftwareGl: false, shadingMode: 'lit' }), true);
  assert.equal(shouldEnableBrazierFireParticles({ quality: 'ultra', isSoftwareGl: false, shadingMode: 'unlit' }), true);

  // Legacy WorldState without bookmarks must omit cameraBookmarks from serializeWorld()
  const legacyWs = new WorldState();
  const legacyJson = legacyWs.serializeWorld();
  assert.equal('cameraBookmarks' in legacyJson, false, 'Empty cameraBookmarks must not alter legacy serialized snapshot');

  const hmPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(128), 8, 8);
  const splatPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(64), 8, 8);
  const biomes = [
    { id: 'sanctum', name: 'Sanctum', cx: 0, cz: 0 },
    { id: 'grove', name: 'Emerald Grove', cx: 80, cz: -40, landmark: { x: 84, y: 5, z: -42 }, camOffset: [12, 8, 18] },
    { id: 'birch', name: 'Silver Birch', cx: -70, cz: -60, landmark: { x: -72, y: 6, z: -58 }, camOffset: [-10, 9, 16] },
    { id: 'marsh', name: 'Mire Hollow', cx: 70, cz: 85, landmark: { x: 74, y: 1, z: 88 }, camOffset: [14, 7, 14] },
    { id: 'pine', name: 'Alpine Pine', cx: -85, cz: 70, landmark: { x: -80, y: 12, z: 72 }, camOffset: [15, 12, 22] },
    { id: 'meadow', name: 'Sun Meadow', cx: 10, cz: -95, landmark: { x: 12, y: 3, z: -90 }, camOffset: [16, 10, 18] },
    { id: 'ruins', name: 'Ancient Ruins', cx: -10, cz: 95, landmark: { x: -12, y: 4, z: 98 }, camOffset: [12, 9, -18] },
  ];
  const manifest = {
    version: '1.0.0',
    name: 'Sylvan Stage 7',
    seed: 8421,
    worldSize: 360,
    worldHalf: 180,
    waterLevel: -0.18,
    biomes,
    recipes: {},
    placements: [],
  };
  const zip = makeTestZip([
    ['map_manifest.json', JSON.stringify(manifest)],
    ['terrain/heightmap.png', hmPng],
    ['terrain/splat_map.png', splatPng],
  ]);

  const dry = await dryRunMapPackage(zip);
  const res = await importSylvanMapPackage(dry, null, { persistToIdb: false });
  assert.equal(res.ok, true);
  assert.equal(res.worldData.cameraBookmarks.length, 7);
  assert.equal(res.worldData.cameraBookmarks[0].name, 'Sanctum Overview');
  const groveBm = res.worldData.cameraBookmarks.find((b) => b.biomeId === 'grove');
  assert.deepEqual(groveBm.target, [84, 6.5, -42]);
  assert.deepEqual(groveBm.position, [96, 13, -24]);

  const ws = new WorldState();
  ws.replaceWorldData(res.worldData);
  const serialized = ws.serializeWorld();
  assert.equal(serialized.cameraBookmarks.length, 7);
  assert.ok(serialized.terrains[0].splatTextureAssetId);
  assert.deepEqual(serialized.terrains[0].splatRepeat, [20, 20]);
  assert.equal(validateWorld(serialized).valid, true);
});

test('Stage 8: Full Stages 3-7 world 1-step Undo/Redo exact hash parity & exportWorldCellsZip round-trip', async () => {
  const { exportWorldCellsZip, importWorldCellsZip } = await import('../zipArchive.js');

  const hmPng = encodeRawRgbaPng(new Uint8Array(8 * 8 * 4).fill(140), 8, 8);
  const splatRaw = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < 64; i += 1) {
    splatRaw[i * 4] = 150;
    splatRaw[i * 4 + 1] = 60;
    splatRaw[i * 4 + 2] = 20;
    splatRaw[i * 4 + 3] = 5;
  }
  const splatPng = encodeRawRgbaPng(splatRaw, 8, 8);
  const customTexPng = encodeRawRgbaPng(new Uint8Array(4 * 4 * 4).fill(210), 4, 4);
  const sanctumTexPng = encodeRawRgbaPng(new Uint8Array(2 * 2 * 4).fill(175), 2, 2);

  const sharedTex = encodeRawRgbaPng(new Uint8Array(2 * 2 * 4).fill(190), 2, 2);
  const glbPos = new Float32Array([0, 0, 0, 0.5, 0, 0, 0.25, 1, 0]);
  const binBytes = new Uint8Array(glbPos.buffer.slice(0));
  const gltfJson = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ name: 'TreeMat', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ uri: 'oak_bark.png' }],
    buffers: [{ uri: 'oak.bin', byteLength: binBytes.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binBytes.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
  });

  const pillars = Array.from({ length: 4 }, (_, i) => ({ x: (i < 2 ? -8 : 8), y: 1.5, z: (i % 2 === 0 ? -8 : 8) }));
  const braziers = Array.from({ length: 9 }, (_, i) => {
    const a = (i / 9) * Math.PI * 2;
    return { x: Math.cos(a) * 14, y: 1.2, z: Math.sin(a) * 14 };
  });
  const stelae = Array.from({ length: 10 }, (_, i) => {
    const a = (i / 10) * Math.PI * 2 + 0.1;
    return { x: Math.cos(a) * 20, y: 1.0, z: Math.sin(a) * 20 };
  });
  const sanctumGlb = makeMultiNodeSanctumGlb([
    { name: 'SanctumBase', x: 0, y: 0, z: 0 },
    ...pillars.map((p, i) => ({ name: `Pillar_${i}`, ...p })),
    ...braziers.map((b, i) => ({ name: `Brazier_${i}`, ...b })),
    ...stelae.map((s, i) => ({ name: `Stele_${i}`, ...s })),
  ], sanctumTexPng);

  const biomes = [
    { id: 'sanctum', name: 'Sanctum', cx: 0, cz: 0, atmosphere: { fogColor: 0x314029 } },
    { id: 'grove', name: 'Emerald Grove', cx: 90, cz: -50, landmark: { x: 92, y: 4, z: -48 }, camOffset: [12, 8, 16], atmosphere: { fogColor: 0x2d5a3c } },
    { id: 'birch', name: 'Silver Birch', cx: -90, cz: -50, landmark: { x: -88, y: 5, z: -46 }, camOffset: [-12, 8, 16], atmosphere: { fogColor: 0xa6ddb0 } },
    { id: 'marsh', name: 'Mire Hollow', cx: 85, cz: 80, landmark: { x: 80, y: 1, z: 82 }, camOffset: [14, 7, 14], atmosphere: { fogColor: 0x354220 } },
    { id: 'pine', name: 'Alpine Pine', cx: -85, cz: 80, landmark: { x: -82, y: 10, z: 78 }, camOffset: [15, 11, 18], atmosphere: { fogColor: 0x3b4d5e } },
    { id: 'meadow', name: 'Sun Meadow', cx: 0, cz: -105, landmark: { x: 2, y: 3, z: -100 }, camOffset: [16, 10, 16], atmosphere: { fogColor: 0xffe8b4 } },
    { id: 'ruins', name: 'Ancient Ruins', cx: 0, cz: 105, landmark: { x: -2, y: 4, z: 102 }, camOffset: [12, 9, -16], atmosphere: { fogColor: 0x616b78 } },
  ];

  const placements = Array.from({ length: 7225 }, (_, i) => ({
    recipeKey: 'oak',
    layer: i % 3 === 0 ? 'canopy' : i % 3 === 1 ? 'mid' : 'ground',
    biome: biomes[i % biomes.length].id,
    x: ((i * 73) % 300) - 150,
    z: ((i * 137) % 300) - 150,
    scale: 0.75 + (i % 5) * 0.1,
    rotY: (i % 6) * 0.5,
    tiltX: (i % 4) * 0.05,
    tiltZ: (i % 3) * -0.04,
    tintHex: i % 2 === 0 ? 0x62a84a : 0x84c45c,
    gltf: 'assets/glTF/oak.gltf',
  }));

  const manifest = {
    version: '1.0.0',
    name: 'Sylvan Stage 8 Complete',
    seed: 8421,
    worldSize: 360,
    worldHalf: 180,
    waterLevel: -0.18,
    blendWidth: 18,
    biomes,
    pools: [
      { x: 45, z: -30, lobeA: [9, 6, 0, 0], lobeB: [6, 5, 7, 4] },
      { x: -55, z: 40, lobeA: [10, 7, 0, 0], lobeB: [6, 5, 6, -3] },
      { x: 75, z: 65, lobeA: [8, 8, 0, 0], lobeB: [5, 4, -5, 4] },
      { x: -80, z: -60, lobeA: [7, 9, 0, 0], lobeB: [5, 6, 4, 5] },
    ],
    trails: Array.from({ length: 6 }, (_, i) => ({
      targetBiome: biomes[(i + 1) % biomes.length].id,
      width: 3.2,
      points: [[0, 0], [20 * (i + 1), -10 * i], [40 * (i + 1), 15 * i]],
    })),
    structures: { pillars, braziers, stelae },
    recipes: { oak: { key: 'oak', layer: 'canopy', gltf: 'assets/glTF/oak.gltf', baseScale: 1 } },
    placements,
  };

  const zip = makeTestZip([
    ['map_manifest.json', JSON.stringify(manifest)],
    ['terrain/heightmap.png', hmPng],
    ['terrain/splat_map.png', splatPng],
    ['terrain/textures/grass_05.png', customTexPng],
    ['assets/custom_textures/birch_bark.png', customTexPng],
    ['sanctum/sanctum_structures.glb', sanctumGlb],
    ['assets/glTF/oak.gltf', gltfJson],
    ['assets/glTF/oak.bin', binBytes],
    ['assets/glTF/oak_bark.png', sharedTex],
  ]);

  const dry = await dryRunMapPackage(zip);
  const res = await importSylvanMapPackage(dry, null, { persistToIdb: false });
  assert.equal(res.ok, true);

  // Set up dirty existing WorldState before importing
  const ws = new WorldState();
  const cm = new CommandManager(ws);
  const preObj = cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', transform: { position: [5, 0, 5], rotation: [0, 0, 0], scale: [1, 1, 1] } }));
  assert.ok(ws.hasObject(preObj.objectId));
  const preImportHash = JSON.stringify(ws.serializeWorld());

  cm.execute(new ImportMapPackageCommand({
    nextWorldData: res.worldData,
    activeZoneId: res.activeZoneId,
    label: 'Import Sylvan Stage 8',
  }));
  assert.equal(ws.isOpenWorld, true);
  assert.equal(ws.getTerrains().length, 1);
  assert.equal(ws.getRegions().length, 7);
  assert.equal(ws.getLights().length, 9);
  assert.equal(ws.getCameraBookmarks().length, 7);
  assert.equal(ws.getInstanceGroups().reduce((s, g) => s + g.count, 0), 7225);

  // 1-step Undo must restore EXACT pre-import world hash
  cm.undo();
  assert.equal(JSON.stringify(ws.serializeWorld()), preImportHash, '1-step Undo must restore exact pre-import JSON snapshot');

  // Redo restores full Sylvan world
  cm.redo();
  const sylvanSerialized = ws.serializeWorld();
  assert.equal(validateWorld(sylvanSerialized).valid, true);
  assert.equal(sylvanSerialized.cameraBookmarks.length, 7);

  // Export & re-import via Open World Cells ZIP preserves terrain splat, instances, regions, lights, bookmarks
  const exported = await exportWorldCellsZip(ws);
  assert.equal(exported.ok, true, exported.errors?.join('; '));
  const reimported = await importWorldCellsZip(exported.bytes);
  assert.equal(reimported.ok, true, reimported.errors?.join('; '));

  const ws2 = new WorldState();
  ws2.replaceWorldData(reimported.data);
  assert.equal(ws2.getTerrains()[0].splatTextureAssetId, ws.getTerrains()[0].splatTextureAssetId);
  assert.deepEqual(ws2.getTerrains()[0].splatRepeat, [20, 20]);
  assert.equal(ws2.getRegions().length, 7);
  assert.equal(ws2.getLights().length, 9);
  assert.equal(ws2.getCameraBookmarks().length, 7);
  assert.equal(ws2.getInstanceGroups().reduce((s, g) => s + g.count, 0), 7225);
});





