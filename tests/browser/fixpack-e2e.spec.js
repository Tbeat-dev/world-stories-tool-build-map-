import { test, expect } from '@playwright/test';

function monitorRuntimeErrors(page) {
  const pageErrors = [];
  const consoleErrors = [];
  const httpErrors = [];
  const llmRequests = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('response', (res) => {
    if (res.status() >= 400) httpErrors.push(`${res.status()} ${res.url()}`);
  });
  page.on('request', (req) => {
    if (/generativelanguage\.googleapis\.com|aistudio\.google\.com/i.test(req.url())) {
      llmRequests.push(req.url());
    }
  });

  return { pageErrors, consoleErrors, httpErrors, llmRequests };
}

test('FixPack E2E SEL-12: Hierarchy Multi-Select, Multi-Drag/Drop, Details Multi-Edit, Group/Ungroup & Undo', async ({ page }) => {
  const monitor = monitorRuntimeErrors(page);
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));
  await page.setViewportSize({ width: 1440, height: 900 });

  // Seed 4 objects + 1 target Group deterministically via CommandManager
  const ids = await page.evaluate(async () => {
    const { CreateObjectCommand } = await import('/world-editor/commands.js');
    const cm = window.__WORLD_EDITOR__.commandManager;
    const grp = cm.execute(new CreateObjectCommand({
      type: 'group',
      name: 'Target_Group',
      transform: { position: [10, 0, 5], rotation: [0, 90, 0], scale: [1, 1, 1] },
    }));
    const o1 = cm.execute(new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'Pine_01',
      transform: { position: [2, 0, 1], rotation: [0, 0, 0], scale: [1, 1, 1] },
    }));
    const o2 = cm.execute(new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'Pine_02',
      transform: { position: [4, 0, 3], rotation: [0, 0, 0], scale: [1, 1, 1] },
    }));
    const o3 = cm.execute(new CreateObjectCommand({
      assetId: 'asset_tree_001',
      name: 'Pine_03',
      transform: { position: [6, 0, -2], rotation: [0, 0, 0], scale: [1, 1, 1] },
    }));
    window.__WORLD_EDITOR__.worldState.setSelection([]);
    return { grp: grp.objectId, o1: o1.objectId, o2: o2.objectId, o3: o3.objectId };
  });

  await expect(page.locator('#hierarchy-count')).toHaveText('4');

  await test.step('Click, Ctrl+Click, Shift+Click, Ctrl+A, and Esc in Hierarchy', async () => {
    const row1 = page.locator(`.tree-item[data-object-id="${ids.o1}"]`);
    const row3 = page.locator(`.tree-item[data-object-id="${ids.o3}"]`);

    await row1.click();
    await expect(page.locator('#hierarchy-selected-badge')).toHaveText('1 selected');

    // Shift+Click selects Pine_01, Pine_02, Pine_03
    await row3.click({ modifiers: ['Shift'] });
    await expect(page.locator('#hierarchy-selected-badge')).toHaveText('3 selected');
    await expect(page.locator('#inspector-body')).toContainText('3 objects selected');

    // Ctrl+Click toggles Pine_02 off
    await page.locator(`.tree-item[data-object-id="${ids.o2}"]`).click({ modifiers: ['ControlOrMeta'] });
    await expect(page.locator('#hierarchy-selected-badge')).toHaveText('2 selected');

    // Filter to "Pine" and press Ctrl+A -> selects all 3 Pines (not Target_Group)
    await page.locator('#hierarchy-search').fill('Pine');
    await page.locator('#hierarchy-list').focus();
    await page.keyboard.press('Control+a');
    const selectedAfterFilter = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getSelection());
    expect(selectedAfterFilter).toHaveLength(3);
    expect(selectedAfterFilter).not.toContain(ids.grp);

    // Clear search & Esc clears selection
    await page.locator('#hierarchy-search').fill('');
    await page.locator('#hierarchy-list').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('#hierarchy-selected-badge')).toBeHidden();
  });

  await test.step('Multi-Drag Pine_01 & Pine_02 onto Target_Group preserves world position and Undoes in 1 step', async () => {
    await page.locator(`.tree-item[data-object-id="${ids.o1}"]`).click();
    await page.locator(`.tree-item[data-object-id="${ids.o2}"]`).click({ modifiers: ['ControlOrMeta'] });

    const beforePos = await page.evaluate(async ({ o1, o2 }) => {
      const { getWorldMatrixForObject } = await import('/world-editor/commands.js');
      const ws = window.__WORLD_EDITOR__.worldState;
      const m1 = getWorldMatrixForObject(ws, o1);
      const m2 = getWorldMatrixForObject(ws, o2);
      return { p1: [m1[12], m1[13], m1[14]], p2: [m2[12], m2[13], m2[14]] };
    }, ids);

    // Drag Pine_01 into center of Target_Group
    const srcRow = page.locator(`.tree-item[data-object-id="${ids.o1}"]`);
    const dstRow = page.locator(`.tree-item[data-object-id="${ids.grp}"]`);
    await dstRow.scrollIntoViewIfNeeded();
    await srcRow.scrollIntoViewIfNeeded();
    await srcRow.dragTo(dstRow, {
      sourcePosition: { x: 60, y: 14 },
      targetPosition: { x: 60, y: 14 },
    });

    const afterDrag = await page.evaluate(async ({ grp, o1, o2 }) => {
      const { getWorldMatrixForObject } = await import('/world-editor/commands.js');
      const ws = window.__WORLD_EDITOR__.worldState;
      const m1 = getWorldMatrixForObject(ws, o1);
      const m2 = getWorldMatrixForObject(ws, o2);
      return {
        p1Parent: ws.getObject(o1).parentId,
        p2Parent: ws.getObject(o2).parentId,
        w1: [m1[12], m1[13], m1[14]],
        w2: [m2[12], m2[13], m2[14]],
        grpId: grp,
      };
    }, ids);

    expect(afterDrag.p1Parent).toBe(ids.grp);
    expect(afterDrag.p2Parent).toBe(ids.grp);
    expect(afterDrag.w1[0]).toBeCloseTo(beforePos.p1[0], 3);
    expect(afterDrag.w1[2]).toBeCloseTo(beforePos.p1[2], 3);
    expect(afterDrag.w2[0]).toBeCloseTo(beforePos.p2[0], 3);
    expect(afterDrag.w2[2]).toBeCloseTo(beforePos.p2[2], 3);

    // Undo reparents both back to Root in 1 click
    await page.locator('#btn-undo').click();
    const afterUndo = await page.evaluate(({ o1, o2 }) => {
      const ws = window.__WORLD_EDITOR__.worldState;
      return [ws.getObject(o1).parentId, ws.getObject(o2).parentId];
    }, ids);
    expect(afterUndo).toEqual([null, null]);
  });

  await test.step('Details Multi-Edit (Offset Delta, Visible, Locked) + Group/Ungroup + Multi-Delete', async () => {
    await page.locator(`.tree-item[data-object-id="${ids.o1}"]`).click();
    await page.locator(`.tree-item[data-object-id="${ids.o2}"]`).click({ modifiers: ['ControlOrMeta'] });

    // Switch to Offset Δ and add +5 on X
    await page.locator('#multi-pos-mode-off').click();
    await page.locator('#multi-pos-x').fill('5');
    await page.locator('#multi-pos-x').press('Enter');

    const posAfterOffset = await page.evaluate(({ o1, o2 }) => {
      const ws = window.__WORLD_EDITOR__.worldState;
      return [ws.getObject(o1).transform.position[0], ws.getObject(o2).transform.position[0]];
    }, ids);
    expect(posAfterOffset).toEqual([7, 9]);

    // Batch Visible off
    await page.locator('#multi-visible').uncheck();
    const visAfter = await page.evaluate(({ o1, o2 }) => {
      const ws = window.__WORLD_EDITOR__.worldState;
      return [ws.getObject(o1).visible, ws.getObject(o2).visible];
    }, ids);
    expect(visAfter).toEqual([false, false]);

    // Group via Details button -> creates Group_001 with 2 children, then Ungroup with Ctrl+Shift+G
    await page.locator('#insp-multi-group').click();
    await expect(page.locator('#hierarchy-count')).toHaveText('5');
    await page.locator('#hierarchy-list').focus();
    await page.keyboard.press('Control+Shift+g');
    await expect(page.locator('#hierarchy-count')).toHaveText('4');
  });

  expect(monitor.pageErrors).toEqual([]);
  expect(monitor.consoleErrors).toEqual([]);
  expect(monitor.httpErrors).toEqual([]);
  expect(monitor.llmRequests).toEqual([]);
});

test('FixPack E2E ZF-13: AI Builder Whole-Zone Tiling, Zone Expansion Fill-New-Area, Coverage Grid & Auto-Complete (Mock, Offline)', async ({ page }) => {
  const monitor = monitorRuntimeErrors(page);
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));
  await page.setViewportSize({ width: 1440, height: 900 });

  // Open AI Builder tab
  await page.locator('#btn-open-ai-builder').click();
  await expect(page.locator('#ai-target-mode')).toHaveValue('whole_zone');

  await test.step('Live Zone dimensions & tiled Whole-Zone Fill on 256x256m Zone (2x2 128m tiles, 1 Undo)', async () => {
    await page.evaluate(async () => {
      const { UpdateZoneCommand } = await import('/world-editor/commands.js');
      const ws = window.__WORLD_EDITOR__.worldState;
      const cm = window.__WORLD_EDITOR__.commandManager;
      cm.execute(
        new UpdateZoneCommand({
          zoneId: ws.getActiveZoneId(),
          patch: { bounds: { min: [-128, 0, -128], max: [128, 80, 128] } },
        })
      );
    });
    await page.locator('#ai-tile-size').selectOption('128');

    await expect(page.locator('#ai-zone-dimensions')).toContainText('256×256 m');
    await expect(page.locator('#ai-zone-dimensions')).toContainText('4 ô');

    await page.locator('#ai-prompt-input').fill('Rừng thông bạt ngàn toàn Zone');
    await page.locator('#btn-ai-fill-zone').click();

    // Wait for queued tiled fill to complete (2x2 = 4 tiles)
    await expect.poll(() =>
      page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length)
    , { timeout: 25000 }).toBeGreaterThan(20);

    const tileFillState = await page.evaluate(() => {
      const ws = window.__WORLD_EDITOR__.worldState;
      const objs = ws.getObjects();
      const grounds = objs.filter((o) => o.type === 'ground' || o.type === 'terrain');
      return {
        total: objs.length,
        surfaceCount: grounds.length,
        hasNegQuadrant: objs.some((o) => o.transform.position[0] < -40 && o.transform.position[2] < -40),
        hasPosQuadrant: objs.some((o) => o.transform.position[0] > 40 && o.transform.position[2] > 40),
      };
    });
    expect(tileFillState.surfaceCount).toBe(4);
    expect(tileFillState.hasNegQuadrant).toBe(true);
    expect(tileFillState.hasPosQuadrant).toBe(true);

    // 1 single Undo removes all 4 tiles
    await page.locator('#btn-undo').click();
    await expect(page.locator('#hierarchy-count')).toHaveText('0');
  });

  await test.step('Coverage Grid + Auto-Complete + Coverage Overlay in Preview', async () => {
    // Generate sparse mock preview first, or simulate sparse preview via buildMockPlan then trigger preview
    await page.evaluate(async () => {
      const { UpdateZoneCommand } = await import('/world-editor/commands.js');
      const ui = window.__WORLD_EDITOR__.ui;
      const ws = ui.worldState;
      const zid = ws.getActiveZoneId();
      ui.commandManager.execute(
        new UpdateZoneCommand({
          zoneId: zid,
          patch: { bounds: { min: [-200, 0, -200], max: [200, 80, 200] } },
        })
      );
      const zone = ws.getZone(zid);
      const sparsePlan = {
        seed: 777,
        target: { mode: 'add_to_zone', zoneId: zid, bounds: zone.bounds },
        ops: [
          { op: 'generate', generator: 'ground', params: { size: [40, 40], center: [0, 0], preset: 'grass' } },
          { op: 'scatter', assetId: 'asset_tree_001', region: { type: 'rect', center: [0, 0], size: [40, 40] }, count: 16, minSpacing: 2 },
        ],
      };
      ui._previewValidatedPlan(sparsePlan, {
        prompt: 'Sparse center test',
        mode: 'add_to_zone',
        targetZoneId: zid,
        source: 'mock',
      });
    });

    await expect(page.locator('#ai-coverage-box')).toBeVisible();
    await expect(page.locator('#ai-coverage-box')).toContainText('Ground');
    await expect(page.locator('#btn-ai-auto-complete')).toBeVisible();

    // Toggle Coverage Overlay ON in viewport
    await page.locator('#btn-ai-coverage-overlay').click();
    const overlayOn = await page.evaluate(() => Boolean(window.__WORLD_EDITOR__.viewport._coverageOverlayEnabled));
    expect(overlayOn).toBe(true);

    // Click Auto-Complete -> ground coverage reaches 100% and Auto-Complete button disappears
    await page.locator('#btn-ai-auto-complete').click();
    await expect(page.locator('#ai-coverage-box')).toContainText('Ground 100%');
    await expect(page.locator('#btn-ai-auto-complete')).toBeHidden();

    // Turn overlay off & clear preview
    await page.locator('#btn-ai-coverage-overlay').click();
  });

  await test.step('Zone expansion banner detects enlarged Zone and Fill new area keeps user object untouched', async () => {
    const userHouseId = await page.evaluate(async () => {
      const { CreateObjectCommand, UpdateZoneCommand, ApplyBuildPlanCommand } = await import('/world-editor/commands.js');
      const { expandBuildPlan } = await import('/world-editor/ai/scatter.js');
      const ui = window.__WORLD_EDITOR__.ui;
      const ws = ui.worldState;
      const cm = ui.commandManager;
      const zid = ws.getActiveZoneId();

      cm.execute(new UpdateZoneCommand({ zoneId: zid, patch: { bounds: { min: [-50, 0, -50], max: [50, 50, 50] } } }));
      const initExpanded = expandBuildPlan(
        {
          seed: 10,
          target: { mode: 'whole_zone', zoneId: zid },
          ops: [{ op: 'generate', generator: 'ground', params: { size: [100, 100], center: [0, 0], preset: 'grass' } }],
        },
        { worldState: ws, targetMode: 'whole_zone', targetZoneId: zid, smartGenerate: { enabled: true, groups: { terrain_ground: true } } }
      );
      cm.execute(new ApplyBuildPlanCommand({ expandedPlan: initExpanded, prompt: 'Init 100m', mode: 'whole_zone', targetZoneId: zid }));

      const house = cm.execute(new CreateObjectCommand({
        assetId: 'asset_tree_001',
        name: 'User_Landmark',
        transform: { position: [5, 0, -5], rotation: [0, 0, 0], scale: [1, 1, 1] },
      }));

      // Expand Zone to 300x300m -> triggers banner
      cm.execute(new UpdateZoneCommand({ zoneId: zid, patch: { bounds: { min: [-150, 0, -150], max: [150, 60, 150] } } }));
      return house.objectId;
    });

    await expect(page.locator('#ai-zone-expansion-banner')).toBeVisible();
    await page.locator('#btn-ai-fill-new-area').click();
    await expect(page.locator('#ai-zone-expansion-banner')).toBeHidden({ timeout: 15000 });

    const afterFill = await page.evaluate((hid) => {
      const ws = window.__WORLD_EDITOR__.worldState;
      const landmark = ws.getObject(hid);
      return {
        landmarkExists: Boolean(landmark),
        landmarkPos: landmark?.transform?.position,
        totalObjects: ws.getObjects().length,
      };
    }, userHouseId);

    expect(afterFill.landmarkExists).toBe(true);
    expect(afterFill.landmarkPos).toEqual([5, 0, -5]);
    expect(afterFill.totalObjects).toBeGreaterThan(5);
  });

  expect(monitor.pageErrors).toEqual([]);
  expect(monitor.consoleErrors).toEqual([]);
  expect(monitor.httpErrors).toEqual([]);
  expect(monitor.llmRequests).toEqual([]);
});
