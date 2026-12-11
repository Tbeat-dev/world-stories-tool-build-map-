import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { WorldState } from '../state.js';
import { CommandManager, ExtractGlbMaterialsCommand, UpdateMaterialCommand } from '../commands.js';
import { sha256Hex } from './registry.js';
import {
  extractGltfEmbeddedData,
  extractGlbResourcesForModel,
  parseGlbContainer,
} from './glbExtract.js';

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const combined = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crc]);
}

function makeSolidPng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[row + 1 + x * 4] = rgba[0];
      raw[row + 1 + x * 4 + 1] = rgba[1];
      raw[row + 1 + x * 4 + 2] = rgba[2];
      raw[row + 1 + x * 4 + 3] = rgba[3];
    }
  }
  const idat = zlib.deflateSync(raw);
  return new Uint8Array(Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]));
}

function buildGlbBinary(gltfJson, binParts) {
  // Align BIN parts to 4 bytes & update bufferViews if needed (caller builds bufferViews cleanly)
  const rawBin = Buffer.concat(binParts.map((p) => Buffer.from(p)));
  const binPad = (4 - (rawBin.length % 4)) % 4;
  const binPadded = Buffer.concat([rawBin, Buffer.alloc(binPad)]);

  const jsonBufRaw = Buffer.from(JSON.stringify(gltfJson), 'utf8');
  const jsonPad = (4 - (jsonBufRaw.length % 4)) % 4;
  const jsonPadded = Buffer.concat([jsonBufRaw, Buffer.alloc(jsonPad, 0x20)]);

  const totalLen = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546c67, 0); // glTF
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);

  out.writeUInt32LE(jsonPadded.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // JSON
  jsonPadded.copy(out, 20);

  const binHdrOffset = 20 + jsonPadded.length;
  out.writeUInt32LE(binPadded.length, binHdrOffset);
  out.writeUInt32LE(0x004e4942, binHdrOffset + 4); // BIN\0
  binPadded.copy(out, binHdrOffset + 8);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

function createMemoryIdbHooks() {
  const blobs = new Map();
  return {
    blobs,
    idbHooks: {
      saveContentBlobToIDB: async ({ hash, buffer, mimeType, name }) => {
        blobs.set(hash, {
          hash,
          bytes: new Uint8Array(buffer),
          mimeType,
          name,
        });
      },
    },
  };
}

test('IMP-M1-EXTRACT: parses GLB, keeps raw PNG bytes without re-encode, deduplicates images, and maps ORM/texCoord/KHR_texture_transform', async () => {
  const albedoPng = makeSolidPng(16, 16, [210, 120, 60, 255]);
  const ormPng = makeSolidPng(16, 16, [255, 160, 40, 255]);
  const normalPng = makeSolidPng(16, 16, [128, 128, 255, 255]);
  // Identical bytes to albedoPng to prove dedup within GLB!
  const dupAlbedoPng = new Uint8Array(albedoPng);

  const expectedAlbedoSha = await sha256Hex(albedoPng.buffer);
  const expectedOrmSha = await sha256Hex(ormPng.buffer);

  const parts = [albedoPng, ormPng, normalPng, dupAlbedoPng];
  const bufferViews = [];
  let offset = 0;
  for (const part of parts) {
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: part.byteLength });
    offset += part.byteLength;
  }

  const gltf = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: offset }],
    bufferViews,
    samplers: [
      { wrapS: 33071, wrapT: 33071, magFilter: 9728 },
      { wrapS: 10497, wrapT: 10497, magFilter: 9729 },
    ],
    images: [
      { name: 'crate_albedo', bufferView: 0, mimeType: 'image/png' },
      { name: 'crate_orm', bufferView: 1, mimeType: 'image/png' },
      { name: 'crate_normal', bufferView: 2, mimeType: 'image/png' },
      { name: 'crate_albedo_copy', bufferView: 3, mimeType: 'image/png' },
    ],
    textures: [
      { source: 0, sampler: 0 },
      { source: 1, sampler: 1 },
      { source: 2, sampler: 1 },
      { source: 3, sampler: 1 },
    ],
    materials: [
      {
        name: 'Wood_Crate',
        doubleSided: true,
        pbrMetallicRoughness: {
          baseColorFactor: [0.8, 0.6, 0.4, 1.0],
          metallicFactor: 0.25,
          roughnessFactor: 0.75,
          baseColorTexture: {
            index: 0,
            texCoord: 1,
            extensions: {
              KHR_texture_transform: { offset: [0.5, 0.25], scale: [2, 3], rotation: 0.5 },
            },
          },
          metallicRoughnessTexture: { index: 1, texCoord: 0 },
        },
        normalTexture: { index: 2, scale: 0.85 },
        occlusionTexture: { index: 1, strength: 0.9 },
      },
      {
        name: 'Trim_Wood',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 3 },
        },
      },
    ],
    meshes: [
      { primitives: [{ material: 0 }, { material: 1 }] },
    ],
  };

  const glbBuf = buildGlbBinary(gltf, parts);
  const parsedContainer = parseGlbContainer(glbBuf);
  assert.equal(parsedContainer.json.materials.length, 2);

  const parsed = await extractGltfEmbeddedData({ glbBuffer: glbBuf, modelName: 'CrateBox' });
  // 4 images collapsed into 3 deduplicated textures!
  assert.equal(parsed.extractedTextures.length, 3);
  assert.equal(parsed.extractedMaterials.length, 2);

  const tex0 = parsed.extractedTextures.find((t) => t.hash === expectedAlbedoSha);
  const texOrm = parsed.extractedTextures.find((t) => t.hash === expectedOrmSha);
  assert.equal(tex0.colorSpace, 'srgb');
  assert.equal(tex0.usage, 'Albedo');
  assert.equal(tex0.settings.flipY, false);
  assert.equal(tex0.settings.wrap, 'clamp');
  assert.equal(tex0.settings.filter, 'nearest');
  // Byte-for-byte identical original PNG bytes!
  assert.deepEqual(tex0.bytes, albedoPng);

  assert.equal(texOrm.colorSpace, 'linear');
  assert.equal(texOrm.usage, 'ORM');

  const mat0 = parsed.extractedMaterials[0];
  assert.equal(mat0.maps.albedo.textureHash, expectedAlbedoSha);
  assert.equal(mat0.maps.albedo.texCoord, 1);
  assert.deepEqual(mat0.maps.albedo.transform.scale, [2, 3]);
  assert.equal(mat0.maps.roughness.channel, 'G');
  assert.equal(mat0.maps.metalness.channel, 'B');
  assert.equal(mat0.maps.ao.channel, 'R');
  assert.equal(mat0.maps.ao.textureHash, expectedOrmSha);
  assert.equal(mat0.maps.normal.scale, 0.85);
  assert.equal(mat0.doubleSided, true);

  // Material 1 shares same deduplicated Albedo SHA
  assert.equal(parsed.extractedMaterials[1].maps.albedo.textureHash, expectedAlbedoSha);

  // Commit into WorldState via ExtractGlbMaterialsCommand & test dedup + Undo
  const ws = new WorldState();
  const cm = new CommandManager(ws);
  ws._insertAsset({ assetId: 'asset_crate_glb', name: 'CrateBox', path: 'crate.glb' });

  const { blobs, idbHooks } = createMemoryIdbHooks();
  const prep1 = await extractGlbResourcesForModel({
    assetId: 'asset_crate_glb',
    modelName: 'CrateBox',
    glbBuffer: glbBuf,
    worldState: ws,
    idbHooks,
  });
  assert.equal(prep1.textureAssets.length, 3);
  assert.equal(prep1.materialAssets.length, 2);
  assert.equal(blobs.size, 3);

  cm.execute(new ExtractGlbMaterialsCommand({
    modelAssetId: 'asset_crate_glb',
    textureAssets: prep1.textureAssets,
    materialAssets: prep1.materialAssets,
    materialRecords: prep1.materialRecords,
    materialSlots: prep1.materialSlots,
  }));

  const crateAsset = ws.getAsset('asset_crate_glb');
  assert.equal(crateAsset.materialSlots.length, 2);
  assert.equal(crateAsset.materialSlots[0].name, 'Wood_Crate');
  assert.equal(ws.getAssets().filter((a) => a.type === 'texture').length, 3);
  assert.equal(ws.getAssets().filter((a) => a.type === 'material').length, 2);

  // Verify shared ORM channel mapping points to same textureAssetId across R/G/B
  const woodMat = ws.getAsset(crateAsset.materialSlots[0].materialAssetId);
  assert.equal(woodMat.materialParams.maps.roughness.textureAssetId, woodMat.materialParams.maps.metalness.textureAssetId);
  assert.equal(woodMat.materialParams.maps.roughness.textureAssetId, woodMat.materialParams.maps.ao.textureAssetId);

  // Extracting a second GLB reusing identical images reuses existing texture assets!
  ws._insertAsset({ assetId: 'asset_crate_glb_2', name: 'CrateBox2', path: 'crate2.glb' });
  const prep2 = await extractGlbResourcesForModel({
    assetId: 'asset_crate_glb_2',
    modelName: 'CrateBox2',
    glbBuffer: glbBuf,
    worldState: ws,
    idbHooks,
  });
  assert.equal(prep2.textureAssets.length, 0);
  assert.equal(prep2.reusedTextures.length, 3);

  // Undo restores pre-extract state cleanly
  cm.undo();
  assert.equal(ws.getAssets().filter((a) => a.type === 'texture').length, 0);
  assert.equal(ws.getAssets().filter((a) => a.type === 'material').length, 0);
  assert.equal(ws.getAsset('asset_crate_glb').materialSlots, undefined);
});

test('IMP-M1-EXTRACT: handles corrupt/truncated embedded images with warning & safe fallback without crashing import', async () => {
  const validPng = makeSolidPng(8, 8, [50, 200, 100, 255]);
  const corruptBytes = new Uint8Array([0x00, 0x11, 0x22, 0x33, 0x44, 0x55]); // garbage not PNG

  const gltf = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: validPng.byteLength + corruptBytes.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: validPng.byteLength },
      { buffer: 0, byteOffset: validPng.byteLength, byteLength: corruptBytes.byteLength },
    ],
    images: [
      { name: 'ok_albedo', bufferView: 0, mimeType: 'image/png' },
      { name: 'broken_normal', bufferView: 1, mimeType: 'image/png' },
    ],
    textures: [{ source: 0 }, { source: 1 }],
    materials: [
      {
        name: 'Mixed_Mat',
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, roughnessFactor: 0.6 },
        normalTexture: { index: 1 },
      },
    ],
    meshes: [{ primitives: [{ material: 0 }] }],
  };

  const glbBuf = buildGlbBinary(gltf, [validPng, corruptBytes]);
  const parsed = await extractGltfEmbeddedData({ glbBuffer: glbBuf, modelName: 'BrokenNormalModel' });
  assert.equal(parsed.extractedTextures.length, 1);
  assert.equal(parsed.skippedImages.length, 1);
  assert.equal(parsed.warnings.length, 1);
  assert.ok(parsed.extractedMaterials[0].maps.albedo);
  assert.equal(parsed.extractedMaterials[0].maps.normal, null);
});
