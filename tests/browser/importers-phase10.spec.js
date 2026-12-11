import { test, expect } from '@playwright/test';

function makeWav() {
  const sampleRate = 44100;
  const channels = 2;
  const samples = sampleRate * channels;
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVE', 8);
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22); buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * 2, 28); buffer.writeUInt16LE(channels * 2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(dataSize, 40);
  for (let frame = 0; frame < sampleRate; frame += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * 440 * frame) / sampleRate) * 0x3000);
    buffer.writeInt16LE(value, 44 + frame * 4);
    buffer.writeInt16LE(value, 46 + frame * 4);
  }
  return buffer;
}

test('Content Browser exposes Import Texture / Image and imports PNG as a texture Asset', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));
  await page.evaluate(() => window.__WORLD_EDITOR__.ui.openBottomTab('assets'));

  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 32;
    const context = canvas.getContext('2d');
    context.fillStyle = '#e04080';
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });

  await page.locator('#btn-cb-import').click();
  const importTextureItem = page.getByRole('button', { name: 'Import Texture / Image...' });
  await expect(importTextureItem).toBeVisible();
  const fileChooserPromise = page.waitForEvent('filechooser');
  await importTextureItem.click();
  const fileChooser = await fileChooserPromise;
  await fileChooser.setFiles({ name: 'ui_import_texture.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });

  await expect(page.locator('#modal-title')).toHaveText('Import Settings');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().some((asset) => asset.name === 'ui_import_texture' && asset.type === 'texture'))).toBe(true);
  const importedTextureState = await page.evaluate(() => {
    const { worldState } = window.__WORLD_EDITOR__;
    const texture = worldState.getAssets().find((asset) => asset.name === 'ui_import_texture');
    return {
      assignedAsSky: worldState.getEnvironment()?.sky?.textureAssetId === texture?.assetId,
      aiCatalogIds: worldState.getAssetCatalog().map((asset) => asset.assetId),
      textureId: texture?.assetId,
    };
  });
  expect(importedTextureState.assignedAsSky).toBe(false);
  expect(importedTextureState.aiCatalogIds).not.toContain(importedTextureState.textureId);
  const textureCard = page.locator('.asset-card').filter({ hasText: 'ui_import_texture' });
  await expect(textureCard).toBeVisible();
  await expect(page.locator('#cb-breadcrumb')).toHaveText('Content');
  const folderPaths = await page.locator('#cb-folder-tree .cat-btn').evaluateAll((buttons) => buttons.map((button) => button.dataset.tooltip));
  expect(folderPaths).not.toContain('sha256');
  expect(folderPaths).not.toContain('asset');
  await expect(textureCard.locator('.asset-state-chip')).toHaveText('64 × 32');
  await expect(textureCard.locator('.asset-thumb-img')).toBeVisible();
  await expect.poll(() => textureCard.locator('.asset-thumb-img').getAttribute('src')).toMatch(/^data:image\/png/);

  const packageCheck = await page.evaluate(async () => {
    const { worldState, commandManager } = window.__WORLD_EDITOR__;
    const { CreateObjectCommand } = await import('/world-editor/commands.js');
    const { exportWorldProjectZip, readStoredZipEntries } = await import('/world-editor/zipArchive.js');
    const { verifyManifest } = await import('/world-editor/storage.js');
    commandManager.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'Package_Test_Rock' }));
    const liveTexturePath = worldState.getAssets().find((asset) => asset.name === 'ui_import_texture')?.path;
    const result = await exportWorldProjectZip(worldState);
    if (!result.ok) return { ok: false, errors: result.errors };
    const entries = readStoredZipEntries(result.bytes);
    const decoder = new TextDecoder();
    const world = JSON.parse(decoder.decode(entries.get('world.json')));
    const packageManifest = JSON.parse(decoder.decode(entries.get('package-manifest.json')));
    const texture = world.assets.find((asset) => asset.name === 'ui_import_texture');
    const model = world.assets.find((asset) => asset.assetId === 'asset_rock_001');
    return {
      ok: true,
      objectPreserved: world.objects.some((object) => object.name === 'Package_Test_Rock'),
      texturePath: texture.path,
      textureIncluded: entries.has(texture.path),
      textureBytes: entries.get(texture.path)?.byteLength || 0,
      modelPath: model.path,
      modelIncluded: entries.has(model.path),
      mappedAsset: packageManifest.files.some((file) => file.path === texture.path && file.assetIds.includes(texture.assetId)),
      manifestValid: (await verifyManifest(world, world.manifest)).valid,
      livePathUnchanged: worldState.getAssets().find((asset) => asset.name === 'ui_import_texture')?.path === liveTexturePath,
    };
  });
  expect(packageCheck.ok).toBe(true);
  expect(packageCheck.objectPreserved).toBe(true);
  expect(packageCheck.texturePath).toMatch(/^Assets\/Media\//);
  expect(packageCheck.textureIncluded).toBe(true);
  expect(packageCheck.textureBytes).toBeGreaterThan(0);
  expect(packageCheck.modelPath).toMatch(/^Assets\//);
  expect(packageCheck.modelIncluded).toBe(true);
  expect(packageCheck.mappedAsset).toBe(true);
  expect(packageCheck.manifestValid).toBe(true);
  expect(packageCheck.livePathUnchanged).toBe(true);
});

test('Phase 10 imports generated panorama and WAV, assigns Sky and audio by command', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));
  const pngBase64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#3060ff'; ctx.fillRect(0, 0, 512, 32);
    ctx.fillStyle = '#30c050'; ctx.fillRect(0, 224, 512, 32);
    ctx.fillStyle = '#e03030'; ctx.fillRect(0, 64, 128, 128);
    ctx.fillStyle = '#e0d030'; ctx.fillRect(128, 64, 128, 128);
    ctx.fillStyle = '#a030e0'; ctx.fillRect(256, 64, 128, 128);
    ctx.fillStyle = '#e08030'; ctx.fillRect(384, 64, 128, 128);
    ctx.fillStyle = '#fff'; ctx.fillRect(254, 126, 4, 4);
    return canvas.toDataURL('image/png').split(',')[1];
  });

  await page.locator('#input-import-glb').setInputFiles([
    { name: 'sky_test_2to1.png', mimeType: 'image/png', buffer: Buffer.from(pngBase64, 'base64') },
    { name: 'rock_scrape.wav', mimeType: 'audio/wav', buffer: makeWav() },
  ]);
  await expect(page.locator('#modal-title')).toHaveText('Import Settings');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().filter((asset) => ['texture', 'audio'].includes(asset.type)).length)).toBe(2);

  const imported = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().filter((asset) => ['texture', 'audio'].includes(asset.type)));
  const panorama = imported.find((asset) => asset.type === 'texture');
  const audio = imported.find((asset) => asset.type === 'audio');
  expect(panorama.usage).toBe('Panorama (bầu trời)');
  expect(panorama.path).toMatch(/^asset:\/\/sha256\//);
  expect(audio.importMetadata.duration).toBeCloseTo(1, 2);
  expect(audio.importMetadata.channels).toBe(1);
  expect(JSON.stringify(await page.evaluate(() => window.__WORLD_EDITOR__.worldState.serializeWorld()))).not.toContain('data:audio');
  const blobCheck = await page.evaluate(async (hashes) => {
    const { getContentBlobFromIDB } = await import('/world-editor/storage.js');
    const records = await Promise.all(hashes.map((hash) => getContentBlobFromIDB(hash)));
    return records.map((record) => ({ exists: Boolean(record?.blob), size: record?.blob?.size || 0 }));
  }, [panorama.hash, audio.hash]);
  expect(blobCheck.every((entry) => entry.exists && entry.size > 0)).toBe(true);
  const dedupe = await page.evaluate(async (hash) => {
    const { getContentBlobFromIDB } = await import('/world-editor/storage.js');
    const { importNonModelFiles } = await import('/world-editor/importers/pipeline.js');
    const { commandManager, worldState } = window.__WORLD_EDITOR__;
    const stored = await getContentBlobFromIDB(hash);
    const file = new File([stored.blob], stored.name, { type: stored.mimeType });
    const report = await importNonModelFiles([file], { worldState, commandManager });
    return { imported: report.imported.length, deduplicated: report.deduplicated.length, total: worldState.getAssets().filter((asset) => ['texture', 'audio'].includes(asset.type)).length };
  }, panorama.hash);
  expect(dedupe).toEqual({ imported: 0, deduplicated: 1, total: 2 });

  const skyUndo = await page.evaluate(async (assetId) => {
    const { commandManager, worldState } = window.__WORLD_EDITOR__;
    const { SetEnvironmentCommand } = await import('/world-editor/commands.js');
    const command = new SetEnvironmentCommand({ environment: { sky: { mode: 'panorama', textureAssetId: assetId, textureHash: worldState.getAsset(assetId).hash }, ambientSettings: { ibl: true } } });
    commandManager.execute(command);
    const assigned = worldState.getEnvironment().sky.mode;
    commandManager.undo();
    const undone = worldState.getEnvironment()?.sky?.mode || 'default';
    commandManager.redo();
    return { assigned, undone, redone: worldState.getEnvironment().sky.mode };
  }, panorama.assetId);
  expect(skyUndo).toEqual({ assigned: 'panorama', undone: 'default', redone: 'panorama' });
  await page.evaluate(() => window.__WORLD_EDITOR__.commandManager.undo());

  await page.evaluate(() => window.__WORLD_EDITOR__.ui.openBottomTab('assets'));
  await page.locator('#asset-type-filter').selectOption('texture');
  await page.getByRole('button', { name: `Use ${panorama.name} as sky` }).click();
  await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getEnvironment()?.sky?.mode)).toBe('panorama');
  await expect.poll(() => page.evaluate(() => Boolean(window.__WORLD_EDITOR__.viewport.scene.background?.isTexture))).toBe(true);

  const assignment = await page.evaluate(async () => {
    const { commandManager, worldState } = window.__WORLD_EDITOR__;
    const { CreateObjectCommand } = await import('/world-editor/commands.js');
    const rock = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'Rock_01' }));
    worldState.setSelection([rock.objectId]);
    window.__WORLD_EDITOR__.ui.openBottomTab('assets');
    window.__WORLD_EDITOR__.ui.renderInspector();
    return { objectId: rock.objectId };
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.__WORLD_EDITOR__.viewport.scene.background?.isTexture))).toBe(true);
  await page.locator('#asset-type-filter').selectOption('audio');
  await page.getByRole('button', { name: `Assign ${audio.name} to selected object` }).click();
  const assignedAudio = await page.evaluate((objectId) => {
    const { worldState } = window.__WORLD_EDITOR__;
    const rock = worldState.getObject(objectId);
    return { audio: rock.audio };
  }, assignment.objectId);
  expect(assignedAudio.audio.assetId).toBe(audio.assetId);
  expect(assignedAudio.audio.spatial).toBe(true);

  const undoReport = await page.evaluate(async (hashes) => {
    const { commandManager, worldState } = window.__WORLD_EDITOR__;
    const { SetEnvironmentCommand } = await import('/world-editor/commands.js');
    const { getContentBlobFromIDB } = await import('/world-editor/storage.js');
    commandManager.undo(); // audio assignment
    commandManager.undo(); // Rock_01
    commandManager.undo(); // Sky assignment
    commandManager.undo(); // import batch
    const assetsAbsent = !worldState.hasAsset('asset_audio_import_test') && !worldState.getAssets().some((asset) => ['texture', 'audio'].includes(asset.type));
    const blobsKeptForRedo = (await Promise.all(hashes.map((hash) => getContentBlobFromIDB(hash)))).every(Boolean);
    commandManager.redo();
    const assetsRestored = worldState.getAssets().filter((asset) => ['texture', 'audio'].includes(asset.type)).length === 2;
    commandManager.undo();
    commandManager.execute(new SetEnvironmentCommand({ environment: null })); // branch discards import redo resources
    return { assetsAbsent, blobsKeptForRedo, assetsRestored };
  }, [panorama.hash, audio.hash]);
  expect(undoReport.assetsAbsent).toBe(true);
  expect(undoReport.blobsKeptForRedo).toBe(true);
  expect(undoReport.assetsRestored).toBe(true);
  await expect.poll(() => page.evaluate(async (hashes) => {
    const { getContentBlobFromIDB } = await import('/world-editor/storage.js');
    return Promise.all(hashes.map(async (hash) => Boolean(await getContentBlobFromIDB(hash))));
  }, [panorama.hash, audio.hash])).toEqual([false, false]);
});

test('IMP-T2-GPU applies wrap, filter, mipmaps, maxSize, flipY, flipGreen onto live THREE.Texture without mutating original blob', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  const texB64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(128, 220, 255)';
    ctx.fillRect(0, 0, 512, 256);
    return canvas.toDataURL('image/png').split(',')[1];
  });

  await page.locator('#input-import-glb').setInputFiles([
    { name: 'rock_normal_nrm.png', mimeType: 'image/png', buffer: Buffer.from(texB64, 'base64') },
  ]);
  await expect(page.locator('#modal-title')).toHaveText('Import Settings');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().some((a) => a.name === 'rock_normal_nrm'))).toBe(true);

  const initialGpu = await page.evaluate(async () => {
    const { worldState, viewport } = window.__WORLD_EDITOR__;
    const asset = worldState.getAssets().find((a) => a.name === 'rock_normal_nrm');
    const tex = await viewport.textureManager.acquireTexture(asset, { ownerKey: 'test-owner' });
    return {
      assetId: asset.assetId,
      hash: asset.hash,
      width: tex.image.width,
      height: tex.image.height,
      greenSample: tex.image.getContext('2d').getImageData(4, 4, 1, 1).data[1],
      generateMipmaps: tex.generateMipmaps,
      wrapS: tex.wrapS,
      magFilter: tex.magFilter,
    };
  });
  expect(initialGpu.width).toBe(512);
  expect(initialGpu.height).toBe(256);
  expect(initialGpu.greenSample).toBe(220);

  // Click card in Content Browser to inspect it in Details, then edit GPU settings
  await page.evaluate(() => window.__WORLD_EDITOR__.ui.openBottomTab('assets'));
  await page.locator('.asset-card').filter({ hasText: 'rock_normal_nrm' }).click();
  await expect(page.locator('#insp-tex-vram')).toContainText('VRAM');
  await page.locator('#insp-tex-maxSize').selectOption('256');
  await page.locator('#insp-tex-wrap').selectOption('clamp');
  await page.locator('#insp-tex-filter').selectOption('nearest');
  await page.locator('#insp-tex-mips').uncheck();
  await page.locator('#insp-tex-flipy').uncheck();
  await page.locator('#insp-tex-flipg').check();
  await page.getByRole('button', { name: 'Apply Texture Settings' }).click();

  await expect.poll(async () => {
    return await page.evaluate(async (assetId) => {
      const { worldState, viewport } = window.__WORLD_EDITOR__;
      const asset = worldState.getAsset(assetId);
      const tex = await viewport.textureManager.acquireTexture(asset, { ownerKey: 'test-owner-2' });
      const blob = await (await import('/world-editor/storage.js')).getContentBlobFromIDB(asset.hash);
      const origBitmap = await createImageBitmap(blob.blob);
      const origW = origBitmap.width;
      origBitmap.close();
      return {
        gpuW: tex.image.width,
        gpuH: tex.image.height,
        origW,
        greenSample: tex.image.getContext('2d').getImageData(4, 4, 1, 1).data[1],
        generateMipmaps: tex.generateMipmaps,
        flipY: tex.flipY,
        wrapS: tex.wrapS,
        magFilter: tex.magFilter,
        minFilter: tex.minFilter,
      };
    }, initialGpu.assetId);
  }).toMatchObject({
    gpuW: 256,
    gpuH: 128,
    origW: 512,
    greenSample: 35,
    generateMipmaps: false,
    flipY: false,
    wrapS: 1001, // THREE.ClampToEdgeWrapping
    magFilter: 1003, // THREE.NearestFilter
    minFilter: 1003, // THREE.NearestFilter (no mipmaps)
  });
});

test('SKY-8-ARCHIVE exports .tbeat, imports with missing blob as status=missing, relinks by SHA-256, and merges in 1 Undo', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  const texB64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#38a169';
    ctx.fillRect(0, 0, 64, 64);
    return canvas.toDataURL('image/png').split(',')[1];
  });

  await page.locator('#input-import-glb').setInputFiles([
    { name: 'archive_grass_albedo.png', mimeType: 'image/png', buffer: Buffer.from(texB64, 'base64') },
  ]);
  await expect(page.locator('#modal-title')).toHaveText('Import Settings');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().some((a) => a.name === 'archive_grass_albedo'))).toBe(true);

  const flowResult = await page.evaluate(async () => {
    const { worldState, commandManager, viewport } = window.__WORLD_EDITOR__;
    const { exportTbeatPackage, dryRunImportTbeatPackage, applyTbeatPackageImport, relinkMissingAssets, StreamingZipWriter } = await import('/world-editor/packageArchive.js');
    const { getContentBlobFromIDB, deleteContentBlobFromIDB } = await import('/world-editor/storage.js');
    const { CreateObjectCommand, RelinkAssetsCommand } = await import('/world-editor/commands.js');

    const rock = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'Archive_Merge_Rock' }));
    const texAsset = worldState.getAssets().find((a) => a.name === 'archive_grass_albedo');
    const storedBlob = await getContentBlobFromIDB(texAsset.hash);
    const origTexBytes = new Uint8Array(await storedBlob.blob.arrayBuffer());

    const exported = await exportTbeatPackage(worldState, { projectName: 'BrowserArchive' });
    const dryOk = await dryRunImportTbeatPackage(exported.blob, worldState);

    // Create a partial .tbeat missing the texture blob
    const { openZipArchiveReader } = await import('/world-editor/packageArchive.js');
    const reader = await openZipArchiveReader(exported.blob);
    const parts = [];
    const writer = new StreamingZipWriter({ writeChunk: (chunk) => parts.push(chunk) });
    for (const entry of reader.entries.values()) {
      if (entry.name.startsWith(`assets/${texAsset.hash}`)) continue;
      await writer.addEntry(entry.name, await reader.readEntryBytes(entry.name), { compress: true });
    }
    await writer.finalize();
    const partialBlob = new Blob(parts, { type: 'application/zip' });
    const dryPartial = await dryRunImportTbeatPackage(partialBlob, worldState);

    // Delete original texture blob so import genuinely marks status=missing
    await deleteContentBlobFromIDB(texAsset.hash);
    const replaceRes = await applyTbeatPackageImport(dryPartial, {
      mode: 'replace',
      worldState,
      commandManager,
    });
    const missingAsset = worldState.getAssets().find((a) => a.hash === texAsset.hash);
    window.__WORLD_EDITOR__.ui.openBottomTab('assets');
    window.__WORLD_EDITOR__.ui.renderAssets();
    await new Promise((r) => setTimeout(r, 80));

    // Also verify Merge into existing world in 1 Undo
    const beforeMergeCount = worldState.getObjects().length;
    const dryMerge = await dryRunImportTbeatPackage(exported.blob, worldState);
    const mergeRes = await applyTbeatPackageImport(dryMerge, {
      mode: 'merge',
      worldState,
      commandManager,
    });
    const afterMergeCount = worldState.getObjects().length;
    commandManager.undo();
    const afterUndoCount = worldState.getObjects().length;

    return {
      exportOk: exported.ok,
      drySchemaOk: dryOk.ok,
      replaceOk: replaceRes.ok,
      mergeOk: mergeRes.ok,
      partialMissingCount: dryPartial.missingBlobs.length,
      missingStatus: missingAsset?.status,
      relinkedTargetId: missingAsset?.assetId,
      texHash: texAsset.hash,
      origTexBytesB64: btoa(String.fromCharCode(...origTexBytes)),
      mergeDelta: afterMergeCount - beforeMergeCount,
      undoRestored: afterUndoCount === beforeMergeCount,
      hadRock: Boolean(rock?.objectId),
      viewportSceneOk: Boolean(viewport?.scene),
    };
  });

  expect(flowResult.exportOk).toBe(true);
  expect(flowResult.drySchemaOk).toBe(true);
  expect(flowResult.replaceOk).toBe(true);
  expect(flowResult.mergeOk).toBe(true);
  expect(flowResult.partialMissingCount).toBe(1);
  expect(flowResult.missingStatus).toBe('missing');
  expect(flowResult.mergeDelta).toBeGreaterThanOrEqual(1);
  expect(flowResult.undoRestored).toBe(true);

  const missingCard = page.locator('.asset-card').filter({ hasText: 'archive_grass_albedo' });
  await expect(missingCard.locator('.badge.error')).toHaveText('Missing');

  // Relink missing asset by exact SHA-256 via relinkMissingAssets
  const relinkOut = await page.evaluate(async ({ origTexBytesB64 }) => {
    const { worldState, commandManager } = window.__WORLD_EDITOR__;
    const { relinkMissingAssets } = await import('/world-editor/packageArchive.js');
    const bin = Uint8Array.from(atob(origTexBytesB64), (c) => c.charCodeAt(0));
    const file = new File([bin], 'relocated_grass.png', { type: 'image/png' });
    const result = await relinkMissingAssets(worldState, [file], { commandManager });
    window.__WORLD_EDITOR__.ui.renderAssets();
    return { ok: result.ok, relinkedCount: result.relinked.length, stillMissingCount: result.stillMissing.length };
  }, { origTexBytesB64: flowResult.origTexBytesB64 });

  expect(relinkOut).toEqual({ ok: true, relinkedCount: 1, stillMissingCount: 0 });
  await expect(missingCard.locator('.badge.error')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().find((a) => a.name === 'archive_grass_albedo')?.status)).toBe('ok');
});

test('IMP-M1-EXTRACT extracts embedded GLB textures & PBR materials with SHA-256 dedup and Undoable Action button', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  const glbBytesB64 = await page.evaluate(async () => {
    const mkPngBytes = async (color) => {
      const c = document.createElement('canvas');
      c.width = 16; c.height = 16;
      const ctx = c.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 16, 16);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      return new Uint8Array(await blob.arrayBuffer());
    };
    const albedo = await mkPngBytes('#c85a32');
    const orm = await mkPngBytes('#ff9628');

    // Minimal valid triangle vertex buffer: 3 vec3 positions (36B) + 3 vec2 UVs (24B) = 60B
    const meshBytes = new Uint8Array(60);
    const mv = new DataView(meshBytes.buffer);
    [0,0,0, 1,0,0, 0,1,0].forEach((v, idx) => mv.setFloat32(idx * 4, v, true));
    [0,0, 1,0, 0,1].forEach((v, idx) => mv.setFloat32(36 + idx * 4, v, true));

    const totalBin = meshBytes.byteLength + albedo.byteLength + orm.byteLength;
    const gltf = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      buffers: [{ byteLength: totalBin }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
        { buffer: 0, byteOffset: 36, byteLength: 24, target: 34962 },
        { buffer: 0, byteOffset: 60, byteLength: albedo.byteLength },
        { buffer: 0, byteOffset: 60 + albedo.byteLength, byteLength: orm.byteLength },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0,0,0], max: [1,1,0] },
        { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
      ],
      images: [
        { name: 'glb_crate_albedo', bufferView: 2, mimeType: 'image/png' },
        { name: 'glb_crate_orm', bufferView: 3, mimeType: 'image/png' },
      ],
      textures: [{ source: 0 }, { source: 1 }],
      materials: [
        {
          name: 'Crate_Oak_Mat',
          pbrMetallicRoughness: {
            baseColorTexture: { index: 0 },
            metallicRoughnessTexture: { index: 1 },
          },
          occlusionTexture: { index: 1, strength: 0.8 },
        },
      ],
      meshes: [
        { primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] },
      ],
    };

    const jsonText = JSON.stringify(gltf);
    const enc = new TextEncoder();
    const jsonRaw = enc.encode(jsonText);
    const jsonPadLen = (4 - (jsonRaw.byteLength % 4)) % 4;
    const jsonLen = jsonRaw.byteLength + jsonPadLen;
    const binPadLen = (4 - (totalBin % 4)) % 4;
    const binLen = totalBin + binPadLen;
    const total = 12 + 8 + jsonLen + 8 + binLen;
    const glb = new Uint8Array(total);
    const dv = new DataView(glb.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jsonLen, true);
    dv.setUint32(16, 0x4e4f534a, true);
    glb.set(jsonRaw, 20);
    for (let i = 0; i < jsonPadLen; i += 1) glb[20 + jsonRaw.byteLength + i] = 0x20;

    const binOff = 20 + jsonLen;
    dv.setUint32(binOff, binLen, true);
    dv.setUint32(binOff + 4, 0x004e4942, true);
    glb.set(meshBytes, binOff + 8);
    glb.set(albedo, binOff + 8 + 60);
    glb.set(orm, binOff + 8 + 60 + albedo.byteLength);

    let binStr = '';
    for (let i = 0; i < glb.length; i += 1) binStr += String.fromCharCode(glb[i]);
    return btoa(binStr);
  });

  await page.locator('#input-import-glb').setInputFiles([
    { name: 'crate_embedded.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(glbBytesB64, 'base64') },
  ]);

  await expect.poll(() => page.evaluate(() => {
    const assets = window.__WORLD_EDITOR__.worldState.getAssets();
    const model = assets.find((a) => a.name === 'crate_embedded');
    const textures = assets.filter((a) => a.type === 'texture');
    const mats = assets.filter((a) => a.type === 'material');
    return { hasModel: Boolean(model), slots: model?.materialSlots?.length || 0, texCount: textures.length, matCount: mats.length };
  })).toEqual({ hasModel: true, slots: 1, texCount: 2, matCount: 1 });

  // Verify ORM shared texture across R/G/B and Undo cleans all extracted assets!
  const verifyResult = await page.evaluate(async () => {
    const { worldState, commandManager } = window.__WORLD_EDITOR__;
    const { getContentBlobFromIDB } = await import('/world-editor/storage.js');
    const model = worldState.getAssets().find((a) => a.name === 'crate_embedded');
    const matAsset = worldState.getAsset(model.materialSlots[0].materialAssetId);
    const rTex = worldState.getAsset(matAsset.materialParams.maps.roughness.textureAssetId);
    const aTex = worldState.getAsset(matAsset.materialParams.maps.albedo.textureAssetId);
    const blobOk = Boolean(await getContentBlobFromIDB(rTex.hash)) && Boolean(await getContentBlobFromIDB(aTex.hash));
    const sharedOrm = (
      matAsset.materialParams.maps.roughness.textureAssetId === matAsset.materialParams.maps.metalness.textureAssetId &&
      matAsset.materialParams.maps.roughness.textureAssetId === matAsset.materialParams.maps.ao.textureAssetId &&
      matAsset.materialParams.maps.roughness.channel === 'G' &&
      matAsset.materialParams.maps.metalness.channel === 'B' &&
      matAsset.materialParams.maps.ao.channel === 'R'
    );

    // Undo should remove model + extracted textures + material cleanly in 1 step
    commandManager.undo();
    const afterUndoCount = worldState.getAssets().filter((a) => ['texture', 'material'].includes(a.type) || a.name === 'crate_embedded').length;
    commandManager.redo();
    const afterRedoSlots = worldState.getAssets().find((a) => a.name === 'crate_embedded')?.materialSlots?.length || 0;

    return { blobOk, sharedOrm, afterUndoCount, afterRedoSlots };
  });
  expect(verifyResult).toEqual({ blobOk: true, sharedOrm: true, afterUndoCount: 0, afterRedoSlots: 1 });

  // Verify Model Asset Inspector exposes "Extract Materials & Textures" button cleanly
  await page.evaluate(() => window.__WORLD_EDITOR__.ui.openBottomTab('assets'));
  await page.locator('.asset-card').filter({ hasText: 'crate_embedded' }).click();
  await expect(page.locator('#insp-extract-glb-btn')).toBeVisible();
});

test('IMP-E1(a) supports PBR Material Asset, Texture-to-Ground apply, per-slot overrides, instanced batch split, and delete-replace guard', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  const pngs = await page.evaluate(() => {
    const mk = (hex) => {
      const c = document.createElement('canvas');
      c.width = 64; c.height = 64;
      const ctx = c.getContext('2d');
      ctx.fillStyle = hex;
      ctx.fillRect(0, 0, 64, 64);
      return c.toDataURL('image/png').split(',')[1];
    };
    return { albedo: mk('#7c5234'), normal: mk('#8080ff') };
  });

  // 1. Import Dirt_06_base texture
  await page.locator('#input-import-glb').setInputFiles([
    { name: 'Dirt_06_base.png', mimeType: 'image/png', buffer: Buffer.from(pngs.albedo, 'base64') },
  ]);
  await expect(page.locator('#modal-title')).toHaveText('Import Settings');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().some((a) => a.name === 'Dirt_06_base'))).toBe(true);

  // 2. Create Ground_01 and apply Dirt_06_base directly via Texture Asset Inspector
  await page.evaluate(async () => {
    const { commandManager, ui } = window.__WORLD_EDITOR__;
    const { CreateProceduralObjectCommand } = await import('/world-editor/commands.js');
    commandManager.execute(new CreateProceduralObjectCommand({
      generatorType: 'ground',
      name: 'Ground_01',
      params: { preset: 'dirt', tile: 4, uvRotation: 0 },
    }));
    window.__WORLD_EDITOR__.worldState.setSelection([]);
    const dirt = window.__WORLD_EDITOR__.worldState.getAssets().find((a) => a.name === 'Dirt_06_base');
    ui.selectedAssetId = dirt.assetId;
    ui.selectedWorldEntity = { kind: 'asset', id: dirt.assetId };
    ui.renderInspector();
  });

  await expect(page.locator('#insp-tex-apply-ground')).toBeVisible();
  await page.locator('#insp-tex-apply-ground').click();

  // Wait for Ground_01 mesh PBR material + texture map hydration on GPU
  await expect.poll(async () => {
    return await page.evaluate(() => {
      const { worldState, viewport } = window.__WORLD_EDITOR__;
      const ground = worldState.getObjects().find((o) => o.type === 'ground');
      const grp = ground ? viewport.getObject3D(ground.objectId) : null;
      const mesh = grp?.userData?.modelRoot?.children?.[0];
      return {
        hasMatId: Boolean(ground?.generator?.params?.materialId),
        hasGpuMap: Boolean(mesh?.material?.map),
        matIdOnMesh: mesh?.material?.userData?.pbrMaterialId || null,
      };
    });
  }).toMatchObject({ hasMatId: true, hasGpuMap: true });

  // 3. Verify 50+ instanced objects batch grouped by (assetId, slotSignature) + Used-by delete replace
  const batchAndReplaceRes = await page.evaluate(async () => {
    const { worldState, commandManager, viewport } = window.__WORLD_EDITOR__;
    const { CreateMaterialCommand, CreateObjectCommand, AssignObjectMaterialSlotsCommand, DeleteMaterialCommand } = await import('/world-editor/commands.js');
    const matA = commandManager.execute(new CreateMaterialCommand({ name: 'BatchMatA', color: '#aa4422' }));
    const matB = commandManager.execute(new CreateMaterialCommand({ name: 'BatchMatB', color: '#2244aa' }));
    const createdIds = [];
    for (let i = 0; i < 51; i += 1) {
      const o = commandManager.execute(new CreateObjectCommand({
        assetId: 'asset_rock_001',
        name: `BatchRock_${i}`,
        transform: { position: [i * 2, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      }));
      createdIds.push(o.objectId);
    }
    worldState.setSelection([]);
    await viewport.waitForObjectLoaded(createdIds[0], 10000);
    commandManager.execute(new AssignObjectMaterialSlotsCommand({
      objectIds: createdIds,
      slotIndex: 0,
      materialId: matA.materialId,
    }));
    const rockBatchesAllA = viewport.instancedBatches.filter((b) => b.assetId === 'asset_rock_001');
    const batchCountAllA = new Set(rockBatchesAllA.map((b) => b.slotSignature)).size;
    const batchSizeAllA = rockBatchesAllA[0]?.objectIds?.length || 0;

    commandManager.execute(new AssignObjectMaterialSlotsCommand({
      objectId: createdIds[0],
      slotIndex: 0,
      materialId: matB.materialId,
    }));
    const batchMatACount = viewport.instancedBatches.find((b) => b.assetId === 'asset_rock_001')?.objectIds?.length || 0;

    let blockedErr = false;
    try {
      commandManager.execute(new DeleteMaterialCommand({ materialId: matA.materialId, mode: 'block' }));
    } catch {
      blockedErr = true;
    }
    commandManager.execute(new DeleteMaterialCommand({
      materialId: matA.materialId,
      mode: 'replace',
      replacementMaterialId: matB.materialId,
    }));
    const rockReplaced = worldState.getObject(createdIds[1])?.materialSlots?.['0'] === matB.materialId;
    return { batchCountAllA, batchSizeAllA, batchMatACount, blockedErr, rockReplaced };
  });

  expect(batchAndReplaceRes).toEqual({
    batchCountAllA: 1,
    batchSizeAllA: 51,
    batchMatACount: 50,
    blockedErr: true,
    rockReplaced: true,
  });
});

test('IMP-E1(b) renders 4-layer PBR terrain blending on Terrain & TerrainTileSet without shader errors and degrades cleanly on low maxTextures', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  const texPngs = await page.evaluate(() => {
    const mk = (hex) => {
      const c = document.createElement('canvas');
      c.width = 32; c.height = 32;
      const ctx = c.getContext('2d');
      ctx.fillStyle = hex;
      ctx.fillRect(0, 0, 32, 32);
      return c.toDataURL('image/png').split(',')[1];
    };
    return {
      grass: mk('#4f7d3a'),
      dirt: mk('#755336'),
      rock: mk('#6a6e74'),
      snow: mk('#eef4fb'),
      normal: mk('#8080ff'),
    };
  });

  // Import 5 textures via UI without LLM
  await page.locator('#input-import-glb').setInputFiles([
    { name: 'Grass_01_base.png', mimeType: 'image/png', buffer: Buffer.from(texPngs.grass, 'base64') },
    { name: 'Dirt_01_base.png', mimeType: 'image/png', buffer: Buffer.from(texPngs.dirt, 'base64') },
    { name: 'Cliff_01_base.png', mimeType: 'image/png', buffer: Buffer.from(texPngs.rock, 'base64') },
    { name: 'Snow_01_base.png', mimeType: 'image/png', buffer: Buffer.from(texPngs.snow, 'base64') },
    { name: 'Terrain_norm.png', mimeType: 'image/png', buffer: Buffer.from(texPngs.normal, 'base64') },
  ]);
  await expect(page.locator('#modal-title')).toHaveText('Import Settings');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().filter((a) => a.type === 'texture').length)).toBe(5);

  // Create 4 PBR Materials + a Legacy Terrain, apply 4 blend layers, render WebGL frame
  const legacyRes = await page.evaluate(async () => {
    const { worldState, commandManager } = window.__WORLD_EDITOR__;
    const {
      CreateMaterialCommand,
      CreateTerrainCommand,
      UpdateTerrainLayersCommand,
    } = await import('/world-editor/commands.js');

    const findTex = (prefix) => worldState.getAssets().find((a) => a.name.startsWith(prefix))?.assetId;
    const normId = findTex('Terrain_norm');
    const specs = [
      ['LayerGrass', '#66aa55', findTex('Grass_01'), normId, -100, 15, 0, 32],
      ['LayerDirt', '#886644', findTex('Dirt_01'), normId, -100, 100, 22, 48],
      ['LayerRock', '#777c84', findTex('Cliff_01'), normId, -100, 200, 42, 90],
      ['LayerSnow', '#f2f7ff', findTex('Snow_01'), null, 18, 200, 0, 45],
    ];
    const mats = specs.map(([name, color, aId, nId]) => commandManager.execute(new CreateMaterialCommand({
      name,
      color,
      roughness: 0.85,
      metalness: 0.02,
      maps: {
        albedo: { textureAssetId: aId, texCoord: 0 },
        ...(nId ? { normal: { textureAssetId: nId, texCoord: 0 } } : {}),
      },
    })));
    const layers = specs.map((s, idx) => ({
      name: s[0],
      materialId: mats[idx].materialId,
      tile: 6 + idx * 2,
      heightMin: s[4],
      heightMax: s[5],
      slopeMin: s[6],
      slopeMax: s[7],
      triplanar: true,
    }));

    const ter = commandManager.execute(new CreateTerrainCommand({ name: 'BlendTerrain', width: 80, depth: 80, resolution: 17 }));
    commandManager.execute(new UpdateTerrainLayersCommand({ terrainId: ter.terrainId, layers }));
    return { terrainId: ter.terrainId, matIds: mats.map((m) => m.materialId), layers };
  });

  await expect.poll(() => page.evaluate((terId) => {
    const mesh = window.__WORLD_EDITOR__.viewport.terrainMeshMap.get(terId);
    return {
      mode: mesh?.material?.userData?.terrainBlendMode || null,
      layerCount: mesh?.material?.userData?.terrainBlendLayerCount || 0,
    };
  }, legacyRes.terrainId)).toEqual({ mode: 'full-pbr-blend', layerCount: 4 });

  // Force WebGL compile & draw frame to catch any GLSL compile errors in SwiftShader
  await page.evaluate(() => {
    const vp = window.__WORLD_EDITOR__.viewport;
    vp.renderer.compile(vp.scene, vp.camera);
    vp.renderer.render(vp.scene, vp.camera);
  });

  // Verify UI Inspector lists the Terrain & 4 Layer cards
  await page.evaluate((terId) => {
    const { ui, worldState } = window.__WORLD_EDITOR__;
    ui.selectedWorldEntity = { kind: 'terrain', id: terId };
    worldState.setSelection([]);
    ui.renderHierarchy();
    ui.renderInspector();
  }, legacyRes.terrainId);
  await expect(page.locator('.tb-layer-card')).toHaveCount(4);
  await expect(page.locator('#tb-add-layer-btn')).toBeDisabled();

  // Verify clean maxTextures degradation (simulated GPU with maxTextures = 4 => cap 2 < 4 albedo layers -> baseColor)
  await page.evaluate(() => {
    const vp = window.__WORLD_EDITOR__.viewport;
    vp._origMaxTex = vp.renderer.capabilities.maxTextures;
    Object.defineProperty(vp.renderer.capabilities, 'maxTextures', { value: 4, configurable: true });
    vp.syncTerrains();
  });
  await expect.poll(() => page.evaluate((terId) => {
    const mesh = window.__WORLD_EDITOR__.viewport.terrainMeshMap.get(terId);
    return mesh?.material?.userData?.terrainBlendMode || null;
  }, legacyRes.terrainId)).toBe('baseColor');

  // Restore maxTextures & verify Open World TerrainTileSet 4-layer blending
  await page.evaluate(() => {
    const vp = window.__WORLD_EDITOR__.viewport;
    Object.defineProperty(vp.renderer.capabilities, 'maxTextures', { value: vp._origMaxTex, configurable: true });
  });

  const tileSetId = await page.evaluate(async (layers) => {
    const { worldState, commandManager, viewport, ui } = window.__WORLD_EDITOR__;
    const { CreateTerrainTileSetCommand, UpdateTerrainLayersCommand } = await import('/world-editor/commands.js');
    const { migrateZoneWorldToV2 } = await import('/world-editor/migration.js');
    if (!worldState.isOpenWorld) {
      const mig = migrateZoneWorldToV2(worldState.serializeWorld(), { cellSize: 256, worldSize: [512, 512] });
      worldState.replaceWorldData(mig.data);
    }
    const ts = commandManager.execute(new CreateTerrainTileSetCommand({ name: 'OpenBlendTiles', heightScale: 45, seed: 7 }));
    commandManager.execute(new UpdateTerrainLayersCommand({ terrainSetId: ts.terrainSetId, layers }));
    viewport.syncTerrainTileSets();
    ui.selectedWorldEntity = { kind: 'terrainSet', id: ts.terrainSetId };
    ui.renderHierarchy();
    ui.renderInspector();
    return ts.terrainSetId;
  }, legacyRes.layers);

  await expect(page.locator('.world-entity-row[data-entity-kind="terrainSet"]')).toHaveCount(1);
  await expect(page.locator('.tb-layer-card')).toHaveCount(4);

  await expect.poll(() => page.evaluate((tsId) => {
    const entries = [...window.__WORLD_EDITOR__.viewport.terrainTileMeshMap.values()]
      .filter((m) => m.userData.terrainTileSetId === tsId);
    return {
      tileCount: entries.length,
      mode: entries[0]?.material?.userData?.terrainBlendMode || null,
    };
  }, tileSetId)).toMatchObject({ mode: 'full-pbr-blend' });

  await page.evaluate(() => {
    const vp = window.__WORLD_EDITOR__.viewport;
    vp.renderer.compile(vp.scene, vp.camera);
    vp.renderer.render(vp.scene, vp.camera);
  });

  // Undo layers on TileSet reverts cleanly to fallback
  await page.evaluate(() => {
    window.__WORLD_EDITOR__.commandManager.undo();
  });
  await expect.poll(() => page.evaluate((tsId) => {
    const entries = [...window.__WORLD_EDITOR__.viewport.terrainTileMeshMap.values()]
      .filter((m) => m.userData.terrainTileSetId === tsId);
    return entries[0]?.material?.userData?.terrainBlendMode || 'base-default';
  }, tileSetId)).toBe('base-default');

  expect(errors.filter((e) => !e.includes('WebSocket'))).toEqual([]);
});

test('IMP-S1-GENERAL rule-based Smart Assign scans assets without LLM, preserves manual edits, edits synonyms, and commits in 1 Undo', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  const setupRes = await page.evaluate(async () => {
    const { worldState, commandManager } = window.__WORLD_EDITOR__;
    const {
      ImportAssetsCommand,
      CreateProceduralObjectCommand,
      CreateObjectCommand,
      CreateMaterialCommand,
    } = await import('/world-editor/commands.js');

    commandManager.execute(new ImportAssetsCommand({
      assets: [
        { assetId: 'sa_pano', name: 'sunset_sky_2to1', path: 'asset://sha256/' + 'a'.repeat(64), type: 'texture', hash: 'a'.repeat(64), usage: 'Panorama (bầu trời)' },
        { assetId: 'sa_dirt_nrm', name: 'Dirt_06_normal', path: 'asset://sha256/' + 'b'.repeat(64), type: 'texture', hash: 'b'.repeat(64), usage: 'Normal' },
        { assetId: 'sa_audio_vi', name: 'tieng_da_lan', path: 'asset://sha256/' + 'c'.repeat(64), type: 'audio', usage: 'SFX', importSettings: { class: 'SFX' } },
      ],
    }));
    const matDirt = commandManager.execute(new CreateMaterialCommand({ name: 'Dirt_06_Mat', color: '#775533' }));
    const ground = commandManager.execute(new CreateProceduralObjectCommand({ generatorType: 'ground', name: 'Ground_01', params: { preset: 'dirt', materialId: matDirt.materialId } }));
    const rock = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'Rock_Cliff_01' }));
    return { matId: matDirt.materialId, groundId: ground.objectId, rockId: rock.objectId };
  });

  // Open Smart Assign Preview across whole project
  await page.evaluate(() => {
    window.__WORLD_EDITOR__.ui.openSmartAssignPreview({ scanAll: true });
  });
  await expect(page.locator('#modal-title')).toContainText('Smart Assign Preview');
  await expect(page.locator('.smart-assign-src-badge').first()).toHaveText('rule');
  await expect(page.locator('#smart-assign-rows')).toContainText('Material "Dirt_06_Mat" [normal]');
  await expect(page.locator('#smart-assign-rows')).toContainText('Rock_Cliff_01');

  // Toggle EN/VI synonym editor cleanly
  await page.locator('#smart-assign-toggle-syn').click();
  await expect(page.locator('#smart-assign-syn-text')).toBeVisible();

  // Apply checked auto-suggestions in 1 Undoable command
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => page.evaluate(({ matId, rockId }) => {
    const ws = window.__WORLD_EDITOR__.worldState;
    return {
      skyTex: ws.getEnvironment()?.sky?.textureAssetId || null,
      matNormal: ws.getMaterial(matId)?.maps?.normal?.textureAssetId || null,
      rockAudio: ws.getObject(rockId)?.audio?.assetId || null,
    };
  }, setupRes)).toEqual({
    skyTex: 'sa_pano',
    matNormal: 'sa_dirt_nrm',
    rockAudio: 'sa_audio_vi',
  });

  // 1 Undo restores all 3 targets cleanly
  const afterUndo = await page.evaluate(({ matId, rockId }) => {
    const { worldState, commandManager } = window.__WORLD_EDITOR__;
    commandManager.undo();
    return {
      sky: worldState.getEnvironment(),
      matNormal: worldState.getMaterial(matId)?.maps?.normal || null,
      rockAudio: worldState.getObject(rockId)?.audio || null,
    };
  }, setupRes);
  expect(afterUndo).toEqual({ sky: null, matNormal: null, rockAudio: null });
});

test('IMP-S1-LLM previews sanitized context, supports Disable-LLM toggle, runs free fallback & repair via stubbed route, shows rule/LLM badges, and applies in 1 Undo', async ({ page }) => {
  const seenUrls = [];
  let attempt = 0;
  let savedWestTarget = '';
  let savedMatTarget = '';

  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    const url = route.request().url();
    seenUrls.push(url);
    const body = route.request().postDataJSON();
    const userPrompt = body?.contents?.[0]?.parts?.[0]?.text || '';
    const jsonMatch = userPrompt.match(/\{[\s\S]*\}/);
    const parsedReq = jsonMatch ? JSON.parse(jsonMatch[0]) : {};
    const ambs = parsedReq.ambiguousAssets || [];
    const audEntry = ambs.find((a) => a.assetId === 'sa_llm_rock_sfx');
    const runesEntry = ambs.find((a) => a.assetId === 'sa_llm_runes');
    const foundWest = parsedReq.candidateTargets?.find((t) => String(t.label || '').includes('Rock_Cliff_West'))?.targetKey;
    if (foundWest) savedWestTarget = foundWest;
    const foundMat = (runesEntry?.allowedTargetKeys || []).find((k) => k.startsWith('mat-chan:'));
    if (foundMat) savedMatTarget = foundMat;
    const westTarget = savedWestTarget || (audEntry?.allowedTargetKeys || []).find((k) => k.includes(':'));
    const matTarget = savedMatTarget || foundMat;

    if (url.includes('gemini-4-hydrogen')) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { message: 'Overloaded free tier' } }),
      });
      return;
    }

    attempt += 1;
    if (attempt === 1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{invalid-json' }] } }],
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify({
                decisions: [
                  { assetId: 'sa_llm_rock_sfx', action: 'assign', targetKey: westTarget, confidence: 0.9, reason: 'Chọn Rock_Cliff_West' },
                  { assetId: 'sa_llm_runes', action: 'assign', targetKey: matTarget, confidence: 0.87, reason: 'Gán vào RunesMat albedo' },
                ],
              }),
            }],
          },
        }],
      }),
    });
  });

  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  const setup = await page.evaluate(async () => {
    const { commandManager, ui } = window.__WORLD_EDITOR__;
    const {
      ImportAssetsCommand,
      CreateMaterialCommand,
      CreateObjectCommand,
    } = await import('/world-editor/commands.js');

    ui.aiClient.provider = 'gemini';
    ui.aiClient.setApiKey('fake-playwright-key', { remember: false });

    commandManager.execute(new ImportAssetsCommand({
      assets: [
        { assetId: 'sa_llm_sky', name: 'sunset_sky_pano', path: 'C:\\local\\sky.png', type: 'texture', hash: 'd'.repeat(64), usage: 'Panorama (bầu trời)' },
        { assetId: 'sa_llm_rock_sfx', name: 'heavy_stone_impact', path: 'C:\\local\\stone.wav', type: 'audio', hash: 'e'.repeat(64), usage: 'SFX', importSettings: { class: 'SFX' } },
        { assetId: 'sa_llm_runes', name: 'ancient_runes_base', path: 'asset://sha256/' + 'f'.repeat(64), type: 'texture', hash: 'f'.repeat(64), usage: 'Albedo' },
      ],
    }));

    const mat = commandManager.execute(new CreateMaterialCommand({ name: 'RunesMat', color: '#8899aa' }));
    const rockEast = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'Rock_Cliff_East' }));
    const rockWest = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'Rock_Cliff_West' }));

    ui.openSmartAssignPreview({ scanAll: true });
    return { matId: mat.materialId, rockWestId: rockWest.objectId, rockEastId: rockEast.objectId };
  });

  await expect(page.locator('#modal-title')).toContainText('Smart Assign Preview');

  // Inspect sanitized LLM context before calling AI
  await page.locator('#smart-assign-toggle-llm-ctx').click();
  await expect(page.locator('#smart-assign-llm-ctx-text')).toBeVisible();
  const ctxJsonText = await page.locator('#smart-assign-llm-ctx-text').inputValue();
  const ctxObj = JSON.parse(ctxJsonText);
  expect(ctxObj.lockedAutoRuleCount).toBe(1);
  expect(ctxObj.ambiguousAssets.some((a) => a.assetId === 'sa_llm_sky')).toBe(false);
  expect(ctxObj.ambiguousAssets.some((a) => a.assetId === 'sa_llm_rock_sfx')).toBe(true);
  expect(ctxJsonText).not.toContain('C:\\local');
  expect(ctxJsonText).not.toContain('asset://sha256');

  // Verify Disable-LLM toggle blocks button
  await page.locator('#smart-assign-disable-llm').check();
  await expect(page.locator('#smart-assign-ask-llm')).toBeDisabled();
  await page.locator('#smart-assign-disable-llm').uncheck();
  await expect(page.locator('#smart-assign-ask-llm')).toBeEnabled();

  // Trigger manual LLM arbitration for ambiguous items
  await page.locator('#smart-assign-ask-llm').click();
  await expect(page.locator('#smart-assign-llm-status')).toContainText('gemini-3.5-flash-lite');
  await expect(page.locator('.smart-assign-src-badge[data-source="rule"]')).toHaveCount(1);
  await expect(page.locator('.smart-assign-src-badge[data-source="LLM"]')).toHaveCount(2);

  // Free fallback + 1 repair retry verified
  expect(seenUrls.some((u) => u.includes('gemini-4-hydrogen'))).toBe(true);
  expect(seenUrls.some((u) => u.includes('gemini-3.5-flash-lite'))).toBe(true);

  // Apply and verify 1-Undo atomicity
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => page.evaluate(({ matId, rockWestId }) => {
    const ws = window.__WORLD_EDITOR__.worldState;
    return {
      sky: ws.getEnvironment()?.sky?.textureAssetId || null,
      rockWestAudio: ws.getObject(rockWestId)?.audio?.assetId || null,
      matAlbedo: ws.getMaterial(matId)?.maps?.albedo?.textureAssetId || null,
    };
  }, setup)).toEqual({
    sky: 'sa_llm_sky',
    rockWestAudio: 'sa_llm_rock_sfx',
    matAlbedo: 'sa_llm_runes',
  });

  const undone = await page.evaluate(({ matId, rockWestId }) => {
    const { worldState, commandManager } = window.__WORLD_EDITOR__;
    commandManager.undo();
    return {
      sky: worldState.getEnvironment(),
      rockWestAudio: worldState.getObject(rockWestId)?.audio || null,
      matAlbedo: worldState.getMaterial(matId)?.maps?.albedo || null,
    };
  }, setup);
  expect(undone).toEqual({ sky: null, rockWestAudio: null, matAlbedo: null });
});

