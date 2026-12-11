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

test('Handoff E2E Suite A: Minimal UI & Tooltips, Outliner, Environment Look-Dev, and Responsive Layout', async ({ page }) => {
  const monitor = monitorRuntimeErrors(page);
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  await test.step('E2E-UI-01: Minimal icon-first toolbar, custom hover tooltips (~200ms), and bottom dock tabs', async () => {
    const btnMetrics = await page.evaluate(() => {
      const ids = ['#btn-save', '#btn-undo', '#btn-redo', '#btn-add-object', '#btn-open-ai-builder'];
      return ids.map((sel) => {
        const el = document.querySelector(sel);
        const rect = el.getBoundingClientRect();
        return { sel, w: Math.round(rect.width), h: Math.round(rect.height), text: el.textContent.trim() };
      });
    });
    for (const m of btnMetrics) {
      expect(m.w).toBeGreaterThanOrEqual(24);
      expect(m.w).toBeLessThanOrEqual(40);
      expect(m.h).toBeGreaterThanOrEqual(24);
      expect(m.h).toBeLessThanOrEqual(40);
      expect(m.text).toBe('');
    }

    await page.locator('#btn-mode-translate').hover();
    const tooltip = page.locator('#tbeat-tooltip');
    await expect(tooltip).toHaveClass(/visible/, { timeout: 2000 });
    await expect(tooltip.locator('.tbeat-tooltip-text')).toHaveText('Move Tool');
    await expect(tooltip.locator('.tbeat-tooltip-kbd')).toHaveText('W');

    await page.locator('#btn-mode-translate').click();
    await expect(tooltip).not.toHaveClass(/visible/);

    await page.locator('.bottom-tab-btn[data-bottom-tab="problems"]').click();
    await expect(page.locator('#bottom-pane-problems')).toHaveClass(/active/);
    await expect(page.locator('#problems-badge')).toHaveText('0');
    await page.locator('.bottom-tab-btn[data-bottom-tab="assets"]').click();
    await expect(page.locator('#bottom-pane-assets')).toHaveClass(/active/);
  });

  await test.step('E2E-OUT-01 & E2E-ENV-01: Outliner, Details transform/rename/visibility, Environment Look-Dev presets, and Undo/Redo', async () => {
    const rockCard = page.locator('.asset-card').filter({ hasText: 'rock_001' });
    await rockCard.hover();
    await rockCard.locator('button[aria-label="Place rock_001"]').click();

    await expect(page.locator('#hierarchy-count')).toHaveText('1');
    await expect(page.locator('#inspector-position-x')).toBeVisible();

    const initialX = await page.locator('#inspector-position-x').inputValue();
    await page.locator('#inspector-position-x').fill('12.5');
    await page.locator('#inspector-position-x').press('Enter');
    await expect.poll(() =>
      page.evaluate(() => {
        const id = window.__WORLD_EDITOR__.worldState.getObjects()[0].objectId;
        return window.__WORLD_EDITOR__.viewport.getObject3D(id)?.position.x;
      })
    ).toBeCloseTo(12.5, 2);

    await page.locator('#btn-undo').click();
    await expect(page.locator('#inspector-position-x')).toHaveValue(initialX);

    await page.locator('#inspector-name-header').fill('Hero_Boulder');
    await page.locator('#inspector-name-header').press('Enter');
    await expect(page.locator('#hierarchy-list')).toContainText('Hero_Boulder');

    await page.locator('#hierarchy-list .tree-eye-btn').first().click();
    const isVisible = await page.evaluate(() => {
      const id = window.__WORLD_EDITOR__.worldState.getObjects()[0].objectId;
      return window.__WORLD_EDITOR__.viewport.getObject3D(id)?.visible;
    });
    expect(isVisible).toBe(false);

    await page.locator('#hierarchy-search').fill('NoSuchObjectXYZ');
    await expect(page.locator('#hierarchy-list')).toContainText('No objects');
    await page.locator('#hierarchy-search').fill('');
    await expect(page.locator('#hierarchy-list')).toContainText('Hero_Boulder');

    await page.locator('#btn-duplicate').click();
    await expect(page.locator('#hierarchy-count')).toHaveText('2');
    await page.locator('#btn-delete').click();
    await expect(page.locator('#hierarchy-count')).toHaveText('1');
    await page.locator('#btn-undo').click();
    await expect(page.locator('#hierarchy-count')).toHaveText('2');

    await page.evaluate(async () => {
      const { SetEnvironmentCommand } = await import('/world-editor/commands.js');
      const { GENERATOR_REGISTRY } = await import('/world-editor/ai/generators/registry.js');
      const { params } = GENERATOR_REGISTRY.environment.validate({ timeOfDay: 'day' });
      window.__WORLD_EDITOR__.commandManager.execute(new SetEnvironmentCommand({ environment: params }));
      window.__WORLD_EDITOR__.worldState.setSelection([]);
    });
    await expect(page.locator('#env-look')).toBeVisible();
    await page.locator('#env-look').selectOption('golden_hour');
    await page.locator('#env-clouds-on').check();
    await page.locator('#env-apply-btn').click();
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getEnvironment()?.look)).toBe('golden_hour');
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getEnvironment()?.clouds?.on)).toBe(true);

    await page.locator('#env-reset-btn').click();
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getEnvironment())).toBeNull();

    await page.locator('#btn-undo').click();
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getEnvironment()?.look)).toBe('golden_hour');
  });

  await test.step('E2E-RESP-01: Desktop (1440x900) and Mobile (390x844) layout integrity', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const desktopCheck = await page.evaluate(() => {
      const doc = document.documentElement;
      const leftRect = document.querySelector('.menubar-left')?.getBoundingClientRect();
      const rightRect = document.querySelector('.topbar-right')?.getBoundingClientRect();
      const canvasRect = document.querySelector('#viewport-container canvas')?.getBoundingClientRect();
      return {
        overflowX: doc.scrollWidth > window.innerWidth,
        headerNoOverlap: leftRect && rightRect ? leftRect.right <= rightRect.left + 1 : false,
        canvasW: canvasRect?.width || 0,
        canvasH: canvasRect?.height || 0,
      };
    });
    expect(desktopCheck.overflowX).toBe(false);
    expect(desktopCheck.headerNoOverlap).toBe(true);
    expect(desktopCheck.canvasW).toBeGreaterThan(400);
    expect(desktopCheck.canvasH).toBeGreaterThan(300);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#btn-open-ai-builder').click();
    await page.waitForTimeout(200);
    const mobileCheck = await page.evaluate(() => {
      const doc = document.documentElement;
      const leftRect = document.querySelector('.menubar-left')?.getBoundingClientRect();
      const rightRect = document.querySelector('.topbar-right')?.getBoundingClientRect();
      const statusLeft = document.querySelector('.status-bar-left')?.getBoundingClientRect();
      const statusRight = document.querySelector('.status-bar-right')?.getBoundingClientRect();
      return {
        overflowX: doc.scrollWidth > window.innerWidth,
        headerNoOverlap: leftRect && rightRect ? leftRect.right <= rightRect.left + 1 : false,
        statusNoOverlap: statusLeft && statusRight ? statusLeft.right <= statusRight.left + 1 : false,
      };
    });
    expect(mobileCheck.overflowX).toBe(false);
    expect(mobileCheck.headerNoOverlap).toBe(true);
    expect(mobileCheck.statusNoOverlap).toBe(true);
  });

  expect(monitor.pageErrors).toEqual([]);
  expect(monitor.consoleErrors).toEqual([]);
  expect(monitor.httpErrors).toEqual([]);
});

test('Handoff E2E Suite B: AI Builder Offline Workflow, WorldBlueprint Batch, Security & Atomic Save', async ({ page }) => {
  const monitor = monitorRuntimeErrors(page);
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

  await test.step('E2E-AI-01: AI Builder offline Mock workflow (Smart Generate -> Preview -> 1-Tx Apply -> Undo/Redo -> Delete Plan)', async () => {
    await page.locator('#btn-open-ai-builder').click();
    await expect(page.locator('#panel-ai-builder')).toBeVisible();

    await page.locator('#ai-sg-water').check();
    await page.locator('#ai-sg-path').check();
    await expect(page.locator('#ai-smart-gen-status')).toContainText('ground, terrain, water, path, environment');

    await page.locator('#ai-settings-card summary').click();
    await page.locator('#ai-provider-select').selectOption('mock');
    await expect(page.locator('#ai-provider-notice')).toContainText('Mock Mode (Offline)');

    await page.locator('#ai-prompt-input').fill('Khu rừng thông bên hồ và đường mòn nhỏ');
    await page.locator('#btn-ai-mock-plan').click();
    await expect(page.locator('#ai-plan-preview .ai-plan-card')).toBeVisible();
    await expect(page.locator('#btn-ai-apply')).toBeVisible();
    const ghostCount = await page.evaluate(() => window.__WORLD_EDITOR__.viewport.aiPreviewRoot.children.length);
    expect(ghostCount).toBeGreaterThan(0);

    await page.locator('#btn-ai-apply').click();
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length)).toBeGreaterThan(5);
    const appliedCount = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length);
    await expect(page.locator('#hierarchy-count')).toHaveText(String(appliedCount));
    await expect(page.locator('#ai-history-count')).toHaveText('1');
    await expect(page.locator('#toolbar-save-badge')).toHaveText('Unsaved ●');

    await page.locator('#btn-undo').click();
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length)).toBe(0);

    await page.locator('#btn-redo').click();
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length)).toBe(appliedCount);

    await page.locator('#ai-history-list button[aria-label="Delete Plan Objects"]').click();
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length)).toBe(0);
  });

  await test.step('E2E-IO-01: API Key masking security, corrupted file rejection, and Atomic Save', async () => {
    const isSettingsOpen = await page.locator('#ai-settings-card').evaluate((el) => Boolean(el.open));
    if (!isSettingsOpen) {
      await page.locator('#ai-settings-card summary').click();
    }
    await page.locator('#ai-provider-select').selectOption('gemini');
    const fakeKey = 'AIzaSyDummyHandoffTestKey_987654321';
    await page.locator('#ai-settings-secret-input').fill(fakeKey);
    await expect(page.locator('#ai-key-masked-hint')).toContainText('AIza');
    await expect(page.locator('#ai-key-masked-hint')).not.toContainText('HandoffTestKey');

    const serializedText = await page.evaluate(() => JSON.stringify(window.__WORLD_EDITOR__.worldState.serializeWorld()));
    expect(serializedText).not.toContain(fakeKey);

    await page.locator('#btn-ai-clear-key').click();
    await expect(page.locator('#ai-settings-secret-input')).toHaveValue('');

    const assetCountBefore = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getAssets().length);
    await page.locator('#input-import-glb').setInputFiles({
      name: 'broken_mesh.glb',
      mimeType: 'model/gltf-binary',
      buffer: Buffer.from('NOT_A_VALID_GLB_FILE'),
    });
    await expect(page.locator('#modal-backdrop')).toHaveClass(/open/);
    await page.locator('#modal-actions button').first().click();
    await expect(page.locator('#modal-backdrop')).not.toHaveClass(/open/);

    const stateAfterCorrupt = await page.evaluate(async () => {
      const { validateWorld } = await import('/world-editor/validation.js');
      return {
        assetCount: window.__WORLD_EDITOR__.worldState.getAssets().length,
        valid: validateWorld(window.__WORLD_EDITOR__.worldState.serializeWorld()).valid,
      };
    });
    expect(stateAfterCorrupt.assetCount).toBe(assetCountBefore);
    expect(stateAfterCorrupt.valid).toBe(true);

    await page.evaluate(async () => {
      const { CreateObjectCommand } = await import('/world-editor/commands.js');
      window.__WORLD_EDITOR__.commandManager.execute(new CreateObjectCommand({ assetId: 'asset_rock_001' }));
    });
    await expect(page.locator('#toolbar-save-badge')).toHaveText('Unsaved ●');
    await page.locator('#btn-save').click();
    await expect(page.locator('#toolbar-save-badge')).toHaveText('Saved');
  });

  await test.step('E2E-AI-02: WorldBlueprint UI generates Sample World, applies blueprint, and runs atomic Cell batch with Undo/Redo', async () => {
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));
    await page.evaluate(async () => {
      const { migrateZoneWorldToV2 } = await import('/world-editor/migration.js');
      const { worldState, ui, commandManager } = window.__WORLD_EDITOR__;
      const migrated = migrateZoneWorldToV2(worldState.serializeWorld(), { cellSize: 256, worldSeed: 4242 });
      worldState.replaceWorldData(migrated.data);
      commandManager.clearHistory({ markClean: true });
      ui.aiClient.provider = 'mock';
      ui.setAiPanelOpen(true);
    });

    await expect(page.locator('#btn-ai-world-blueprint-sample')).toBeEnabled();
    await page.locator('#btn-ai-world-blueprint-sample').click();
    await expect(page.locator('#ai-world-blueprint-preview .ai-blueprint-canvas')).toBeVisible();

    await page.getByRole('button', { name: 'Apply World Blueprint' }).click();
    await expect.poll(() => page.evaluate(() => Boolean(window.__WORLD_EDITOR__.worldState.getWorldBlueprint()))).toBe(true);

    await page.getByRole('button', { name: 'Generate Next Batch (up to 4 Cells)' }).click();
    await expect.poll(
      () => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length),
      { timeout: 20_000 }
    ).toBeGreaterThan(0);

    const countAfterBatch = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length);
    await page.evaluate(() => window.__WORLD_EDITOR__.commandManager.undo());
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length)).toBe(0);
    await page.evaluate(() => window.__WORLD_EDITOR__.commandManager.redo());
    await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length)).toBe(countAfterBatch);

    const valid = await page.evaluate(async () => {
      const { validateWorld } = await import('/world-editor/validation.js');
      return validateWorld(window.__WORLD_EDITOR__.worldState.serializeWorld()).valid;
    });
    expect(valid).toBe(true);
  });

  expect(monitor.pageErrors).toEqual([]);
  expect(monitor.llmRequests).toEqual([]);
});
