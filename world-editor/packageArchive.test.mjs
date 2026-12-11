import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState } from './state.js';
import { CommandManager, CreateObjectCommand } from './commands.js';
import { normalizeAssetCatalog } from './ai/catalog.js';
import { sha256Hex } from './importers/registry.js';
import {
  StreamingZipWriter,
  TBEAT_PACKAGE_FORMAT,
  applyTbeatPackageImport,
  dryRunImportTbeatPackage,
  exportTbeatPackage,
  openZipArchiveReader,
  relinkMissingAssets,
} from './packageArchive.js';

function createMemoryIdbStore() {
  const contentBlobs = new Map();
  const assetBundles = new Map();
  const sharedResources = new Map();

  return {
    contentBlobs,
    assetBundles,
    sharedResources,
    hooks: {
      hasContentBlobInIDB: async (hash) => contentBlobs.has(String(hash).toLowerCase()),
      getContentBlobFromIDB: async (hash) => {
        const rec = contentBlobs.get(String(hash).toLowerCase());
        return rec ? { ...rec, blob: new Blob([rec.buffer], { type: rec.mimeType }) } : null;
      },
      saveContentBlobToIDB: async ({ hash, buffer, mimeType = 'application/octet-stream', name = '' }) => {
        contentBlobs.set(String(hash).toLowerCase(), {
          hash: String(hash).toLowerCase(),
          buffer: buffer instanceof ArrayBuffer ? buffer : buffer.slice(0),
          mimeType,
          name,
        });
        return true;
      },
      deleteContentBlobFromIDB: async (hash) => contentBlobs.delete(String(hash).toLowerCase()),
      hasAssetBundleInIDB: async (assetId) => assetBundles.has(assetId),
      getAssetBundleFromIDB: async (assetId) => {
        const rec = assetBundles.get(assetId);
        if (!rec) return null;
        if (rec.mainBuffer) {
          return {
            assetId: rec.assetId,
            mainFileName: rec.mainFileName,
            mainPath: rec.mainPath,
            mainFile: new File([rec.mainBuffer], rec.mainFileName, { type: rec.mainFileType || 'model/gltf-binary' }),
            resolvedResources: (rec.resourceRefs || []).map((r) => {
              const s = sharedResources.get(r.resourceKey);
              return s ? { ...r, path: s.path, name: s.name, file: new File([s.buffer], s.name, { type: s.type }) } : null;
            }).filter(Boolean),
          };
        }
        return rec;
      },
      saveAssetBundleRecordToIDB: async (record) => {
        assetBundles.set(record.assetId, record);
        return true;
      },
      deleteAssetBundleFromIDB: async (assetId) => assetBundles.delete(assetId),
      saveSharedResourceRecordToIDB: async (record) => {
        sharedResources.set(record.resourceKey, record);
        return true;
      },
      deleteSharedResourceFromIDB: async (key) => sharedResources.delete(key),
    },
  };
}

async function seedWorldWithBlobs(store) {
  const ws = new WorldState();
  const cm = new CommandManager(ws);

  // Model bundle in IDB
  const glbBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]);
  const modelId = ws.generateAssetId();
  ws._insertAsset(normalizeAssetCatalog({
    assetId: modelId,
    name: 'crate_pkg',
    path: 'crate_pkg.glb',
    type: 'model',
  }));
  await store.hooks.saveAssetBundleRecordToIDB({
    assetId: modelId,
    mainFileName: 'crate_pkg.glb',
    mainPath: 'crate_pkg.glb',
    mainFileType: 'model/gltf-binary',
    mainBuffer: glbBytes.buffer,
    resourceRefs: [],
  });

  // Two textures with identical bytes -> deduplicate inside archive
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3, 4]);
  const pngHash = await sha256Hex(pngBytes.buffer);
  await store.hooks.saveContentBlobToIDB({ hash: pngHash, buffer: pngBytes.buffer, mimeType: 'image/png', name: 'brick_albedo.png' });

  const tex1 = ws.generateAssetId();
  const tex2 = ws.generateAssetId();
  ws._insertAsset(normalizeAssetCatalog({
    assetId: tex1,
    name: 'brick_albedo_a',
    path: `asset://sha256/${pngHash}`,
    type: 'texture',
    hash: pngHash,
    mimeType: 'image/png',
    byteLength: pngBytes.byteLength,
  }));
  ws._insertAsset(normalizeAssetCatalog({
    assetId: tex2,
    name: 'brick_albedo_b',
    path: `asset://sha256/${pngHash}`,
    type: 'texture',
    hash: pngHash,
    mimeType: 'image/png',
    byteLength: pngBytes.byteLength,
  }));

  // Remove default starter model that has no file in Node
  ws._removeAssetById('asset_tree_001');
  cm.execute(new CreateObjectCommand({ assetId: modelId, name: 'Crate_01' }));

  return { ws, cm, modelId, tex1, tex2, pngHash, pngBytes };
}

test('SKY-8-ARCHIVE: Streaming .tbeat export deduplicates blobs, strips inline binaries, and round-trips into fresh DB', async () => {
  const srcStore = createMemoryIdbStore();
  const { ws, pngHash } = await seedWorldWithBlobs(srcStore);

  const progressEvents = [];
  const exported = await exportTbeatPackage(ws, {
    idbHooks: srcStore.hooks,
    onProgress: (ev) => progressEvents.push(ev),
  });
  assert.equal(exported.ok, true);
  assert.equal(exported.assetCount, 3);
  assert.equal(exported.uniqueBlobCount, 2); // 1 model + 1 deduped png!
  assert.ok(progressEvents.length >= 3);

  const reader = await openZipArchiveReader(exported.blob);
  assert.equal(reader.has('manifest.json'), true);
  assert.equal(reader.has('world.json'), true);
  const worldJsonText = await reader.readEntryText('world.json');
  assert.equal(worldJsonText.includes('data:image'), false);
  const manifest = JSON.parse(await reader.readEntryText('manifest.json'));
  assert.equal(manifest.format, TBEAT_PACKAGE_FORMAT);
  assert.equal(manifest.assets.filter((a) => a.sha256 === pngHash).length, 2);

  // Import into completely fresh WorldState & IDB store via Dry-run -> Open as New
  const dstStore = createMemoryIdbStore();
  const dstWs = new WorldState();
  const dstCm = new CommandManager(dstWs);
  const dryRun = await dryRunImportTbeatPackage(exported.blob, dstWs);
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.missingBlobs.length, 0);
  assert.equal(dryRun.corruptBlobs.length, 0);

  const applied = await applyTbeatPackageImport(dryRun, {
    mode: 'replace',
    worldState: dstWs,
    commandManager: dstCm,
    idbHooks: dstStore.hooks,
  });
  assert.equal(applied.ok, true);
  assert.equal(dstWs.getAssets().length, 3);
  assert.equal(dstWs.getObjects().some((o) => o.name === 'Crate_01'), true);
  assert.equal(dstStore.contentBlobs.has(pngHash), true);
  assert.equal(dstStore.assetBundles.size, 1);
});

test('SKY-8-ARCHIVE: Dry-run rejects newer schemaVersion and Merge remaps colliding IDs in 1 Undo', async () => {
  const srcStore = createMemoryIdbStore();
  const { ws } = await seedWorldWithBlobs(srcStore);
  const exported = await exportTbeatPackage(ws, { idbHooks: srcStore.hooks });
  assert.equal(exported.ok, true);

  // Build synthetic newer-schema .tbeat
  const writerChunks = [];
  const w = new StreamingZipWriter({ writeChunk: (c) => writerChunks.push(c) });
  const futureWorld = { ...ws.serializeWorld(), schemaVersion: 99 };
  await w.addEntry('world.json', JSON.stringify(futureWorld));
  await w.addEntry('manifest.json', JSON.stringify({ format: TBEAT_PACKAGE_FORMAT, packageVersion: 2, schemaVersion: 99 }));
  await w.finalize();
  const futureDry = await dryRunImportTbeatPackage(new Blob(writerChunks), ws);
  assert.equal(futureDry.ok, false);
  assert.match(futureDry.errors[0], /schemaVersion 99/i);

  // Merge same package into world that already contains those exact IDs -> must detect collisions and remap cleanly in 1 Undo!
  const dryRun = await dryRunImportTbeatPackage(exported.blob, ws);
  assert.equal(dryRun.ok, true);
  assert.ok(dryRun.conflictCount >= 3);

  const cm = new CommandManager(ws);
  const beforeObjCount = ws.getObjects().length;
  const beforeAssetCount = ws.getAssets().length;
  const merged = await applyTbeatPackageImport(dryRun, {
    mode: 'merge',
    worldState: ws,
    commandManager: cm,
    idbHooks: srcStore.hooks,
  });
  assert.equal(merged.ok, true);
  assert.equal(ws.getObjects().length, beforeObjCount * 2);
  assert.equal(ws.getAssets().length, beforeAssetCount * 2);
  assert.equal(cm.canUndo(), true);

  // Single Undo reverts entire merge cleanly
  cm.undo();
  assert.equal(ws.getObjects().length, beforeObjCount);
  assert.equal(ws.getAssets().length, beforeAssetCount);
});

test('SKY-8-ARCHIVE: Mid-import error and AbortSignal trigger full atomic rollback of IDB & WorldState', async () => {
  const srcStore = createMemoryIdbStore();
  const { ws, pngHash } = await seedWorldWithBlobs(srcStore);
  const exported = await exportTbeatPackage(ws, { idbHooks: srcStore.hooks });
  assert.equal(exported.ok, true);

  const dstStore = createMemoryIdbStore();
  const dstWs = new WorldState();
  const beforeJson = JSON.stringify(dstWs.serializeWorld());
  const dryRun = await dryRunImportTbeatPackage(exported.blob, dstWs);
  assert.equal(dryRun.ok, true);

  const failed = await applyTbeatPackageImport(dryRun, {
    mode: 'replace',
    worldState: dstWs,
    idbHooks: dstStore.hooks,
    _simulateMidError: true,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.rolledBack, true);
  assert.equal(dstStore.contentBlobs.size, 0);
  assert.equal(dstStore.assetBundles.size, 0);
  assert.equal(JSON.stringify(dstWs.serializeWorld()), beforeJson);

  // Also test AbortSignal cancel during dry-run / import
  const controller = new AbortController();
  controller.abort();
  const aborted = await applyTbeatPackageImport(dryRun, {
    mode: 'replace',
    worldState: dstWs,
    idbHooks: dstStore.hooks,
    signal: controller.signal,
  });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.canceled, true);
  assert.equal(dstStore.contentBlobs.has(pngHash), false);
});

test('SKY-8-ARCHIVE: Partial missing blob imports with status=missing and Relink restores by exact SHA-256', async () => {
  const srcStore = createMemoryIdbStore();
  const { ws, pngHash, pngBytes } = await seedWorldWithBlobs(srcStore);
  // Delete the texture blob before export with allowMissingBlobs: true
  srcStore.contentBlobs.delete(pngHash);

  const strictFail = await exportTbeatPackage(ws, { idbHooks: srcStore.hooks, allowMissingBlobs: false });
  assert.equal(strictFail.ok, false);
  assert.equal(strictFail.missingAssets.length, 2);

  const partialExport = await exportTbeatPackage(ws, { idbHooks: srcStore.hooks, allowMissingBlobs: true });
  assert.equal(partialExport.ok, true);
  assert.equal(partialExport.missingAssets.length, 2);

  const dstStore = createMemoryIdbStore();
  const dstWs = new WorldState();
  const dstCm = new CommandManager(dstWs);
  const dryRun = await dryRunImportTbeatPackage(partialExport.blob, dstWs);
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.missingBlobs.length, 2);

  const imported = await applyTbeatPackageImport(dryRun, {
    mode: 'replace',
    worldState: dstWs,
    commandManager: dstCm,
    allowPartialMissing: true,
    idbHooks: dstStore.hooks,
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.missingAssets.length, 2);
  assert.equal(dstWs.getAssets().filter((a) => a.status === 'missing').length, 2);

  // Relink using wrong file -> unmatched, then real file -> matches SHA-256 and clears missing status
  const wrongFile = new File([new Uint8Array([1, 2, 3])], 'wrong.png', { type: 'image/png' });
  const realFile = new File([pngBytes], 'brick_relinked.png', { type: 'image/png' });
  const relinkRes = await relinkMissingAssets(dstWs, [wrongFile, realFile], {
    commandManager: dstCm,
    idbHooks: dstStore.hooks,
  });
  assert.equal(relinkRes.relinked.length, 2);
  assert.equal(relinkRes.unmatchedFiles.length, 1);
  assert.equal(relinkRes.stillMissing.length, 0);
  assert.equal(dstStore.contentBlobs.has(pngHash), true);
  assert.equal(dstWs.getAssets().some((a) => a.status === 'missing'), false);
});

test('SKY-8-ARCHIVE: Random-access ZIP reader inspects >120MB virtual archive touching only tail & central directory', async () => {
  // Construct a valid sparse ZIP source whose virtual total size > 120 MiB without allocating 120 MiB in RAM
  const bigAssetSize = 125 * 1024 * 1024;
  const smallPayload = new TextEncoder().encode('{"schemaVersion":2,"version":4,"regions":[],"layers":[{"layerId":"layer_default","name":"Default","visible":true,"locked":false}],"worldSettings":{"cellSize":256,"worldSize":[4096,4096],"worldOrigin":[0,0]},"assets":[],"objects":[],"cellIndex":{}}');

  // Record byte ranges of a virtual chunked source
  const nameA = new TextEncoder().encode('world.json');
  const nameB = new TextEncoder().encode('assets/big.bin');
  const nameC = new TextEncoder().encode('manifest.json');

  const lhA = new Uint8Array(30 + nameA.length);
  const lvA = new DataView(lhA.buffer);
  lvA.setUint32(0, 0x04034b50, true); lvA.setUint16(4, 20, true); lvA.setUint16(6, 0x0800, true);
  lvA.setUint32(18, smallPayload.length, true); lvA.setUint32(22, smallPayload.length, true); lvA.setUint16(26, nameA.length, true);
  lhA.set(nameA, 30);

  const offsetB = lhA.length + smallPayload.length;
  const lhB = new Uint8Array(30 + nameB.length);
  const lvB = new DataView(lhB.buffer);
  lvB.setUint32(0, 0x04034b50, true); lvB.setUint16(4, 20, true); lvB.setUint16(6, 0x0800, true);
  lvB.setUint32(18, bigAssetSize, true); lvB.setUint32(22, bigAssetSize, true); lvB.setUint16(26, nameB.length, true);
  lhB.set(nameB, 30);

  const offsetC = offsetB + lhB.length + bigAssetSize;
  const manifestBytes = new TextEncoder().encode(JSON.stringify({
    format: TBEAT_PACKAGE_FORMAT,
    packageVersion: 2,
    schemaVersion: 2,
    assets: [],
  }));
  const lhC = new Uint8Array(30 + nameC.length);
  const lvC = new DataView(lhC.buffer);
  lvC.setUint32(0, 0x04034b50, true); lvC.setUint16(4, 20, true); lvC.setUint16(6, 0x0800, true);
  lvC.setUint32(18, manifestBytes.length, true); lvC.setUint32(22, manifestBytes.length, true); lvC.setUint16(26, nameC.length, true);
  lhC.set(nameC, 30);

  // Helper CRC from above
  const crcA = (await import('./packageArchive.js')).crc32Bytes(smallPayload);
  lvA.setUint32(14, crcA, true);
  const crcC = (await import('./packageArchive.js')).crc32Bytes(manifestBytes);
  lvC.setUint32(14, crcC, true);

  const cdOffset = offsetC + lhC.length + manifestBytes.length;
  const makeCd = (nb, crc, sz, off) => {
    const c = new Uint8Array(46 + nb.length);
    const v = new DataView(c.buffer);
    v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true); v.setUint16(8, 0x0800, true);
    v.setUint32(16, crc, true); v.setUint32(20, sz, true); v.setUint32(24, sz, true); v.setUint16(28, nb.length, true); v.setUint32(42, off, true);
    c.set(nb, 46);
    return c;
  };
  const cdAll = [
    makeCd(nameA, crcA, smallPayload.length, 0),
    makeCd(nameB, 0, bigAssetSize, offsetB),
    makeCd(nameC, crcC, manifestBytes.length, offsetC),
  ];
  const cdSize = cdAll.reduce((s, x) => s + x.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 3, true); ev.setUint16(10, 3, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, cdOffset, true);
  const totalVirtualSize = cdOffset + cdSize + eocd.length;
  assert.ok(totalVirtualSize > 120 * 1024 * 1024);

  const segments = [
    [0, lhA],
    [lhA.length, smallPayload],
    [offsetB, lhB],
    [offsetC, lhC],
    [offsetC + lhC.length, manifestBytes],
    [cdOffset, cdAll[0]],
    [cdOffset + cdAll[0].length, cdAll[1]],
    [cdOffset + cdAll[0].length + cdAll[1].length, cdAll[2]],
    [cdOffset + cdSize, eocd],
  ];

  let totalBytesSliced = 0;
  const sparseArchive = {
    size: totalVirtualSize,
    slice(start, end) {
      totalBytesSliced += Math.max(0, end - start);
      const out = new Uint8Array(end - start);
      for (const [segStart, segBytes] of segments) {
        const segEnd = segStart + segBytes.length;
        const ovStart = Math.max(start, segStart);
        const ovEnd = Math.min(end, segEnd);
        if (ovStart < ovEnd) {
          out.set(segBytes.subarray(ovStart - segStart, ovEnd - segStart), ovStart - start);
        }
      }
      return out;
    },
  };

  const dryRun = await dryRunImportTbeatPackage(sparseArchive, null, { verifyChecksums: false });
  assert.equal(dryRun.ok, true);
  assert.ok(dryRun.estimatedBytes > 120 * 1024 * 1024);
  assert.ok(totalBytesSliced < 256 * 1024, `Expected random-access dry-run < 256KB, read ${totalBytesSliced} bytes`);
});
