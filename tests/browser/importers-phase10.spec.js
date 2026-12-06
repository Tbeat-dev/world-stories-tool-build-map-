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
