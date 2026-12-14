import { test, expect } from '@playwright/test';

async function importTextureAsset(page, name, hexColor) {
  const pngB64 = await page.evaluate((color) => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 16, 16);
    return c.toDataURL('image/png').split(',')[1];
  }, hexColor);

  await page.locator('#input-import-glb').setInputFiles([
    { name: `${name}.png`, mimeType: 'image/png', buffer: Buffer.from(pngB64, 'base64') },
  ]);
  await expect(page.locator('#modal-title')).toHaveText('Import Settings');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() =>
    page.evaluate((targetName) =>
      window.__WORLD_EDITOR__.worldState.getAssets().some((a) => a.name === targetName && a.type === 'texture'),
      name
    )
  ).toBe(true);
}

test('Details Material section supports picker, drag-drop, box-projection UV, Terrain_01 20x20 repeat, multi-select, clear X, usage count, and save/reload', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  await importTextureAsset(page, 'grass_albedo', '#38a169');

  // Create Box_01 (has UVs), Ramp_01 (UV-less), and Terrain_01
  const createdIds = await page.evaluate(async () => {
    const { worldState, commandManager } = window.__WORLD_EDITOR__;
    const { CreateProceduralObjectCommand, CreateTerrainCommand } = await import('/world-editor/commands.js');
    const box = commandManager.execute(new CreateProceduralObjectCommand({
      generatorType: 'primitive',
      name: 'Box_01',
      params: { shape: 'box', size: [2, 2, 2] },
    }));
    const ramp = commandManager.execute(new CreateProceduralObjectCommand({
      generatorType: 'primitive',
      name: 'Ramp_01',
      params: { shape: 'ramp', size: [3, 2, 4] },
      transform: { position: [5, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    }));
    const terrain = commandManager.execute(new CreateTerrainCommand({
      name: 'Terrain_01',
      width: 100,
      depth: 100,
      resolution: 17,
    }));
    worldState.setSelection([box.objectId], { primaryId: box.objectId });
    return { boxId: box.objectId, rampId: ramp.objectId, terrainId: terrain.terrainId };
  });

  // 1. Verify Material accordion on Box_01
  const matAcc = page.locator('#inspector-body .accordion-group[data-acc-key="material"]');
  await expect(matAcc).toBeVisible();
  await expect(matAcc.locator('.accordion-header')).toContainText('Material');
  await expect(matAcc.locator('#details-mat-color')).toBeVisible();
  await expect(matAcc.locator('#details-mat-map-drop')).toBeVisible();
  await expect(matAcc.locator('#details-mat-map-clear')).toBeDisabled();
  await expect(matAcc.locator('#details-mat-repeat-x')).toHaveValue('1');
  await expect(matAcc.locator('#details-mat-repeat-y')).toHaveValue('1');
  await expect(matAcc.locator('#details-mat-roughness')).toHaveValue('0.55');

  // Click Map slot -> pick grass_albedo from list
  await matAcc.locator('#details-mat-map-drop').click();
  const listBox = matAcc.locator('#details-mat-map-list');
  await expect(listBox).toBeVisible();
  await listBox.getByRole('option', { name: 'grass_albedo' }).click();

  // Verify Three.js GPU properties on Box_01 and Assets usage badge = 1
  await expect.poll(async () => {
    return await page.evaluate((boxId) => {
      const { viewport } = window.__WORLD_EDITOR__;
      const grp = viewport.getObject3D(boxId);
      const mesh = grp?.userData?.modelRoot?.children?.[0];
      const mat = mesh?.material;
      return {
        hasMap: Boolean(mat?.map),
        colorSpace: mat?.map?.colorSpace,
        wrapS: mat?.map?.wrapS,
        wrapT: mat?.map?.wrapT,
        repeatX: mat?.map?.repeat?.x,
        repeatY: mat?.map?.repeat?.y,
      };
    }, createdIds.boxId);
  }).toEqual({
    hasMap: true,
    colorSpace: 'srgb',
    wrapS: 1000, // THREE.RepeatWrapping
    wrapT: 1000,
    repeatX: 1,
    repeatY: 1,
  });

  await page.evaluate(() => window.__WORLD_EDITOR__.ui.openBottomTab('assets'));
  const grassCard = page.locator('.asset-card').filter({ hasText: 'grass_albedo' });
  await expect(grassCard.locator('.asset-count-chip')).toHaveText('1');

  // Update Base Color, Repeat X/Y, and Roughness on Box_01
  await page.locator('#details-mat-color').fill('#88cc44');
  await page.locator('#details-mat-color').dispatchEvent('change');
  await page.locator('#details-mat-repeat-x').fill('3');
  await page.locator('#details-mat-repeat-x').dispatchEvent('change');
  await page.locator('#details-mat-repeat-y').fill('4');
  await page.locator('#details-mat-repeat-y').dispatchEvent('change');
  await page.locator('#details-mat-roughness').fill('0.25');
  await page.locator('#details-mat-roughness').dispatchEvent('change');

  await expect.poll(async () => {
    return await page.evaluate((boxId) => {
      const grp = window.__WORLD_EDITOR__.viewport.getObject3D(boxId);
      const mat = grp?.userData?.modelRoot?.children?.[0]?.material;
      return {
        colorHex: mat?.color ? `#${mat.color.getHexString()}` : null,
        repeatX: mat?.map?.repeat?.x,
        repeatY: mat?.map?.repeat?.y,
        roughness: mat?.roughness,
      };
    }, createdIds.boxId);
  }).toEqual({
    colorHex: '#88cc44',
    repeatX: 3,
    repeatY: 4,
    roughness: 0.25,
  });

  // Click X clear button -> removes texture & decrements usage badge back to 0
  await expect(page.locator('#details-mat-map-clear')).toBeEnabled();
  await page.locator('#details-mat-map-clear').click();
  await expect.poll(async () => {
    return await page.evaluate((boxId) => {
      const grp = window.__WORLD_EDITOR__.viewport.getObject3D(boxId);
      const mat = grp?.userData?.modelRoot?.children?.[0]?.material;
      return mat?.map ?? null;
    }, createdIds.boxId);
  }).toBeNull();
  await expect(grassCard.locator('.asset-count-chip')).toHaveText('0');

  // 2. Select UV-less Ramp_01 and Drag & Drop grass_albedo from Assets onto Map slot
  await page.evaluate((rampId) => {
    const { worldState } = window.__WORLD_EDITOR__;
    worldState.setSelection([rampId], { primaryId: rampId });
  }, createdIds.rampId);

  const rampHasInitialUv = await page.evaluate((rampId) => {
    const mesh = window.__WORLD_EDITOR__.viewport.getObject3D(rampId)?.userData?.modelRoot?.children?.[0];
    return Boolean(mesh?.geometry?.attributes?.uv);
  }, createdIds.rampId);
  expect(rampHasInitialUv).toBe(false);

  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await grassCard.dispatchEvent('dragstart', { dataTransfer });
  await page.locator('#details-mat-map-drop').dispatchEvent('dragover', { dataTransfer });
  await page.locator('#details-mat-map-drop').dispatchEvent('drop', { dataTransfer });
  await grassCard.dispatchEvent('dragend', { dataTransfer });

  await expect.poll(async () => {
    return await page.evaluate((rampId) => {
      const mesh = window.__WORLD_EDITOR__.viewport.getObject3D(rampId)?.userData?.modelRoot?.children?.[0];
      return {
        hasMap: Boolean(mesh?.material?.map),
        uvCount: mesh?.geometry?.attributes?.uv?.count || 0,
      };
    }, createdIds.rampId);
  }).toEqual({
    hasMap: true,
    uvCount: 24,
  });
  await expect(grassCard.locator('.asset-count-chip')).toHaveText('1');

  // 3. Select Terrain_01 -> verify 20x20 default Repeat -> assign grass_albedo -> verify repeat(20, 20)
  await page.evaluate((terrainId) => {
    const { worldState, ui } = window.__WORLD_EDITOR__;
    worldState.setSelection([], {});
    ui.selectWorldEntity('terrain', terrainId);
  }, createdIds.terrainId);

  await expect(page.locator('#inspector-body .accordion-group[data-acc-key="material"]')).toBeVisible();
  await expect(page.locator('#details-mat-repeat-x')).toHaveValue('20');
  await expect(page.locator('#details-mat-repeat-y')).toHaveValue('20');

  await page.locator('#details-mat-map-drop').click();
  await page.locator('#details-mat-map-list').getByRole('option', { name: 'grass_albedo' }).click();

  await expect.poll(async () => {
    return await page.evaluate((terrainId) => {
      const mesh = window.__WORLD_EDITOR__.viewport.terrainMeshMap.get(terrainId);
      const mat = mesh?.material;
      return {
        hasMap: Boolean(mat?.map),
        colorSpace: mat?.map?.colorSpace,
        wrapS: mat?.map?.wrapS,
        wrapT: mat?.map?.wrapT,
        repeatX: mat?.map?.repeat?.x,
        repeatY: mat?.map?.repeat?.y,
      };
    }, createdIds.terrainId);
  }).toEqual({
    hasMap: true,
    colorSpace: 'srgb',
    wrapS: 1000,
    wrapT: 1000,
    repeatX: 20,
    repeatY: 20,
  });
  await expect(grassCard.locator('.asset-count-chip')).toHaveText('2');

  // 4. Multi-select Box_01 + Ramp_01 -> apply Repeat 2x2 & Roughness 0.8 -> Save & Reload check
  await page.evaluate(({ boxId, rampId }) => {
    window.__WORLD_EDITOR__.worldState.setSelection([boxId, rampId], { primaryId: boxId });
  }, createdIds);

  await expect(page.locator('#inspector-body .accordion-group[data-acc-key="material"]')).toBeVisible();
  await page.locator('#details-mat-repeat-x').fill('2');
  await page.locator('#details-mat-repeat-x').dispatchEvent('change');
  await page.locator('#details-mat-repeat-y').fill('2');
  await page.locator('#details-mat-repeat-y').dispatchEvent('change');
  await page.locator('#details-mat-roughness').fill('0.8');
  await page.locator('#details-mat-roughness').dispatchEvent('change');

  await expect.poll(async () => {
    return await page.evaluate(({ boxId, rampId }) => {
      const mBox = window.__WORLD_EDITOR__.viewport.getObject3D(boxId)?.userData?.modelRoot?.children?.[0]?.material;
      const mRamp = window.__WORLD_EDITOR__.viewport.getObject3D(rampId)?.userData?.modelRoot?.children?.[0]?.material;
      return {
        boxRough: mBox?.roughness,
        rampRough: mRamp?.roughness,
        rampRepX: mRamp?.map?.repeat?.x,
      };
    }, createdIds);
  }).toEqual({
    boxRough: 0.8,
    rampRough: 0.8,
    rampRepX: 2,
  });

  // Save and Reload simulation preserves all assignments & Terrain_01 materialRef
  const reloadedOk = await page.evaluate(async ({ boxId, rampId, terrainId }) => {
    const { worldState } = window.__WORLD_EDITOR__;
    const saved = JSON.parse(JSON.stringify(worldState.serializeWorld()));
    worldState.replaceWorldData(saved);
    const box = worldState.getObject(boxId);
    const ramp = worldState.getObject(rampId);
    const ter = worldState.getTerrain(terrainId);
    const terMat = ter?.materialRef ? worldState.getMaterial(ter.materialRef) : null;
    const rampMat = ramp?.materialRef ? worldState.getMaterial(ramp.materialRef) : null;
    return {
      boxRough: worldState.getMaterial(box?.materialRef)?.roughness,
      rampTex: rampMat?.maps?.albedo?.textureAssetId || null,
      terTex: terMat?.maps?.albedo?.textureAssetId || null,
      terRep: terMat?.uvTile,
    };
  }, createdIds);

  expect(reloadedOk.boxRough).toBe(0.8);
  expect(reloadedOk.rampTex).toBeTruthy();
  expect(reloadedOk.terTex).toBe(reloadedOk.rampTex);
  expect(reloadedOk.terRep).toEqual([20, 20]);
  expect(errors).toEqual([]);
});
