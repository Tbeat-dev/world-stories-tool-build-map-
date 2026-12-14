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

test.describe('Full-Feature Regression Suite (100% Offline)', () => {
  test('Full Suite A (FULL-01..03): Zones, Quick Add & Terrain Brush, Viewport Controls & Transform Lock', async ({ page }) => {
    const monitor = monitorRuntimeErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

    await test.step('FULL-01: Zone lifecycle (Create, Edit Bounds/Name, Duplicate, Delete, Undo/Redo)', async () => {
      const initialZones = await page.locator('#zone-active-select option').count();
      expect(initialZones).toBe(1);

      await page.locator('#btn-add-zone').click();
      await expect(page.locator('#zone-active-select option')).toHaveCount(2);

      await page.locator('#btn-edit-zone').click();
      await expect(page.locator('#modal-backdrop')).toHaveClass(/open/);
      await page.locator('#modal-zone-name').fill('Forest_North');
      await page.locator('#modal-zmin-x').fill('-80');
      await page.locator('#modal-zmax-x').fill('80');
      await page.locator('#modal-actions button', { hasText: 'Lưu Zone' }).click();
      await expect(page.locator('#modal-backdrop')).not.toHaveClass(/open/);
      await expect(page.locator('#status-zone-name')).toHaveText('Forest_North');

      await page.locator('#btn-dup-zone').click();
      await expect(page.locator('#zone-active-select option')).toHaveCount(3);

      await page.locator('#btn-del-zone').click();
      await expect(page.locator('#modal-backdrop')).toHaveClass(/open/);
      await page.locator('#modal-actions button', { hasText: 'Xóa Zone' }).click();
      await expect(page.locator('#zone-active-select option')).toHaveCount(2);

      await page.locator('#btn-undo').click();
      await expect(page.locator('#zone-active-select option')).toHaveCount(3);
      await page.locator('#btn-redo').click();
      await expect(page.locator('#zone-active-select option')).toHaveCount(2);
    });

    await test.step('FULL-02: Quick Add menu (Ground, Terrain, Building, Light, Spawn, Trigger, Heightmap) & Terrain Sculpt Brush toggle', async () => {
      for (const label of ['+ Ground (Mặt đất)', '+ Terrain (Procedural)', '+ Building Container']) {
        await page.locator('#btn-quick-add').click();
        await page.locator('#menu-quick-add .menu-action-btn', { hasText: label }).click();
      }
      await expect(page.locator('#hierarchy-count')).toHaveText('3');

      for (const label of ['+ Point Light', '+ Player Spawn Point', '+ Trigger Volume', '+ Terrain Heightmap']) {
        await page.locator('#btn-quick-add').click();
        await page.locator('#menu-quick-add .menu-action-btn', { hasText: label }).click();
      }

      const entityCounts = await page.evaluate(() => {
        const ws = window.__WORLD_EDITOR__.worldState;
        return {
          lights: ws.getLights().length,
          spawns: ws.getSpawnPoints().length,
          triggers: ws.getTriggers().length,
          terrains: ws.getTerrains().length,
        };
      });
      expect(entityCounts).toEqual({ lights: 1, spawns: 1, triggers: 1, terrains: 1 });

      await page.locator('#btn-modes-menu').click();
      await page.locator('#menu-modes .menu-action-btn', { hasText: 'Landscape (Terrain Sculpt)' }).click();
      await expect(page.locator('#terrain-brush-bar')).toBeVisible();
      await page.locator('#brush-mode-select').selectOption('lower');
      const brushMode = await page.evaluate(() => window.__WORLD_EDITOR__.viewport._brushConfig?.mode);
      expect(brushMode).toBe('lower');

      await page.locator('#btn-modes-menu').click();
      await page.locator('#menu-modes .menu-action-btn', { hasText: 'Select & Transform' }).click();
      await expect(page.locator('#terrain-brush-bar')).toBeHidden();
    });

    await test.step('FULL-03: Viewport Controls (Q/W/E/R, Gizmo Space, Snaps, Camera Presets, Shading, Game View, Focus, Transform Lock)', async () => {
      const rockCard = page.locator('.asset-card').filter({ hasText: 'rock_001' });
      await rockCard.hover();
      await rockCard.locator('button[aria-label="Place rock_001"]').click();
      await expect(page.locator('#hierarchy-count')).toHaveText('4');

      await page.locator('#btn-mode-select').click();
      await expect(page.locator('#btn-mode-select')).toHaveClass(/active/);
      await page.locator('#btn-mode-rotate').click();
      await expect(page.locator('#btn-mode-rotate')).toHaveClass(/active/);
      await page.locator('#btn-mode-scale').click();
      await expect(page.locator('#btn-mode-scale')).toHaveClass(/active/);
      await page.locator('#btn-mode-translate').click();
      await expect(page.locator('#btn-mode-translate')).toHaveClass(/active/);

      await page.locator('#btn-gizmo-space').click();
      await page.locator('#btn-gizmo-space').click();

      await page.locator('#btn-snap-grid').click();
      await page.locator('#input-snap-grid').fill('5');
      await page.locator('#input-snap-grid').dispatchEvent('change');
      await page.locator('#btn-snap-rot').click();
      await page.locator('#select-snap-rot').selectOption('45');
      await page.locator('#btn-snap-scale').click();
      await page.locator('#select-snap-scale').selectOption('0.5');

      const snapCfg = await page.evaluate(() => window.__WORLD_EDITOR__.viewport.getSnapConfig());
      expect(snapCfg.gridEnabled).toBe(true);
      expect(snapCfg.gridStep).toBe(5);
      expect(snapCfg.rotEnabled).toBe(true);
      expect(snapCfg.rotStepDeg).toBe(45);
      expect(snapCfg.scaleEnabled).toBe(true);
      expect(snapCfg.scaleStep).toBe(0.5);

      await page.locator('#btn-vp-camera').click();
      await page.locator('#menu-vp-camera .menu-action-btn', { hasText: 'Top (Ortho)' }).click();
      await expect(page.locator('#btn-vp-camera')).toHaveAttribute('aria-label', /Top/);
      await page.locator('#btn-vp-camera').click();
      await page.locator('#menu-vp-camera .menu-action-btn', { hasText: 'Perspective' }).click();
      await expect(page.locator('#btn-vp-camera')).toHaveAttribute('aria-label', /Perspective/);

      for (const [label, expected] of [['Wireframe', 'wireframe'], ['Unlit', 'unlit'], ['Lit', 'lit']]) {
        await page.locator('#btn-vp-lit').click();
        await page.locator('#menu-vp-lit .menu-action-btn', { hasText: new RegExp(`^${label}$`) }).click();
        const mode = await page.evaluate(() => window.__WORLD_EDITOR__.ui.el.shadingSelect?.value);
        expect(mode).toBe(expected);
      }

      await page.locator('#btn-vp-show').click();
      await page.locator('#menu-vp-show .menu-action-btn', { hasText: 'Collision Wireframes' }).click();
      await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.viewport.getCollisionVisible())).toBe(true);

      await page.locator('#btn-vp-options').click();
      await page.locator('#menu-vp-options .menu-action-btn', { hasText: 'Game View' }).click();
      await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.ui.viewportUI.gameView)).toBe(true);
      await page.locator('#btn-vp-options').click();
      await page.locator('#menu-vp-options .menu-action-btn', { hasText: 'Game View' }).click();

      await page.locator('#btn-focus-object').click();

      await expect(page.locator('#btn-inspector-lock')).toBeVisible();
      await page.locator('#btn-inspector-lock').click();
      await expect(page.locator('#inspector-position-x')).toBeDisabled();
      await page.locator('#btn-inspector-lock').click();
      await expect(page.locator('#inspector-position-x')).toBeEnabled();
    });

    expect(monitor.pageErrors).toEqual([]);
    expect(monitor.consoleErrors).toEqual([]);
    expect(monitor.httpErrors).toEqual([]);
    expect(monitor.llmRequests).toEqual([]);
  });

  test('Full Suite B (FULL-04..07): Menus, Materials/Prefabs/Array, Content Browser & Drawer, Console CLI & Checkpoints', async ({ page }) => {
    const monitor = monitorRuntimeErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

    await test.step('FULL-04: Select & Object Menus, Material Manager, Prefab Manager & Array Placement Modals', async () => {
      await page.evaluate(async () => {
        const { CreateObjectCommand } = await import('/world-editor/commands.js');
        const cm = window.__WORLD_EDITOR__.commandManager;
        cm.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'Rock_A', transform: { position: [0, 3, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }));
        cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'Tree_B', transform: { position: [4, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }));
      });

      const selectWrap = '#ue-menubar .menu-item-wrap[data-menu="select"]';
      await page.locator(`${selectWrap} .menu-trigger`).click();
      await page.locator(`${selectWrap} .menu-action-btn`, { hasText: /^Select All/ }).click();
      await expect(page.locator('#hierarchy-selected-badge')).toHaveText('2 selected');

      await page.locator(`${selectWrap} .menu-trigger`).click();
      await page.locator(`${selectWrap} .menu-action-btn`, { hasText: /^Invert Selection/ }).click();
      await expect(page.locator('#hierarchy-selected-badge')).toBeHidden();

      await page.locator(`${selectWrap} .menu-trigger`).click();
      await page.locator(`${selectWrap} .menu-action-btn`, { hasText: /^Select All/ }).click();

      const objWrap = '#ue-menubar .menu-item-wrap[data-menu="object"]';
      await page.locator(`${objWrap} .menu-trigger`).click();
      await page.locator(`${objWrap} .menu-action-btn`, { hasText: 'Group Selected' }).click();
      await expect(page.locator('#hierarchy-count')).toHaveText('3');

      await page.locator(`${objWrap} .menu-trigger`).click();
      await page.locator(`${objWrap} .menu-action-btn`, { hasText: 'Ungroup' }).click();
      await expect(page.locator('#hierarchy-count')).toHaveText('2');

      await page.locator('.tree-item', { hasText: 'Rock_A' }).click();
      await page.locator(`${objWrap} .menu-trigger`).click();
      await page.locator(`${objWrap} .menu-action-btn`, { hasText: 'Snap to Floor' }).click();
      const rockY = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().find((o) => o.name === 'Rock_A').transform.position[1]);
      expect(rockY).toBe(0);

      const toolsWrap = '#ue-menubar .menu-item-wrap[data-menu="tools"]';
      await page.locator(`${toolsWrap} .menu-trigger`).click();
      await page.locator(`${toolsWrap} .menu-action-btn`, { hasText: 'Material Manager...' }).click();
      await expect(page.locator('#modal-backdrop')).toHaveClass(/open/);
      await page.locator('#mm-name').fill('Mossy_Stone');
      await page.locator('#mm-rough').fill('0.85');
      await page.locator('#mm-create-btn').click();
      await expect(page.locator('#mm-pbr-editor')).toBeVisible();
      await page.locator('#mm-pbr-save-btn').click();
      await page.locator('.mat-apply-btn').first().click();
      await page.locator('#modal-actions button', { hasText: 'Đóng' }).click();

      const rockMatRef = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().find((o) => o.name === 'Rock_A').materialRef);
      expect(rockMatRef).toBeTruthy();

      await page.locator(`${toolsWrap} .menu-trigger`).click();
      await page.locator(`${toolsWrap} .menu-action-btn`, { hasText: 'Prefab Manager...' }).click();
      await page.locator('#pf-new-name').fill('Rock_Prefab');
      await page.locator('#pf-create-btn').click();
      await expect(page.locator('.pf-inst-btn')).toHaveCount(1);
      await page.locator('.pf-inst-btn').first().click();
      await expect(page.locator('#hierarchy-count')).toHaveText('3');

      await page.locator(`${toolsWrap} .menu-trigger`).click();
      await page.locator(`${toolsWrap} .menu-action-btn`, { hasText: 'Array Placement...' }).click();
      await page.locator('#modal-arr-count').fill('4');
      await page.locator('#modal-actions button', { hasText: 'Tạo Array' }).click();
      await expect(page.locator('#hierarchy-count')).toHaveText('7');
      await page.locator('#btn-undo').click();
      await expect(page.locator('#hierarchy-count')).toHaveText('3');
    });

    await test.step('FULL-05: Content Browser (Search, Filters, Sort, List/Grid View, Thumb Slider) & Content Drawer', async () => {
      const totalAssets = await page.locator('#asset-list .asset-card').count();
      expect(totalAssets).toBeGreaterThanOrEqual(4);

      await page.locator('#asset-search').fill('tree');
      const treeCount = await page.locator('#asset-list .asset-card').count();
      expect(treeCount).toBeGreaterThanOrEqual(1);
      expect(treeCount).toBeLessThan(totalAssets);
      await page.locator('#asset-search').fill('');

      await page.locator('#asset-type-filter').selectOption('glb');
      await expect(page.locator('#asset-list .asset-card').first()).toBeVisible();
      await page.locator('#asset-type-filter').selectOption('all');
      await page.locator('#asset-sort-select').selectOption('az');

      await page.locator('#btn-asset-view-list').click();
      await expect(page.locator('#asset-list')).toHaveClass(/list-mode/);
      await page.locator('#btn-asset-view-grid').click();
      await expect(page.locator('#asset-list')).not.toHaveClass(/list-mode/);

      await page.locator('#btn-cb-view-options').click();
      await expect(page.locator('#popover-cb-view-options')).toHaveClass(/open/);
      await page.locator('#cb-thumb-size-slider').fill('120');
      await page.locator('#cb-thumb-size-slider').dispatchEvent('input');
      await expect(page.locator('#cb-thumb-size-label')).toHaveText('120px');

      await page.locator('#btn-content-drawer').click();
      await expect(page.locator('#content-drawer')).toHaveClass(/open/);
      await expect(page.locator('#content-drawer-body #panel-assets')).toBeVisible();
      await page.locator('#btn-drawer-dock').click();
      await expect(page.locator('#content-drawer')).not.toHaveClass(/open/);
      await expect(page.locator('#bottom-pane-assets #panel-assets')).toBeVisible();
    });

    await test.step('FULL-06: Bottom Dock, Console CLI, Output Log Filters, Validation Alerts & Performance Stats', async () => {
      await page.locator('#cmd-input').fill('help');
      await page.locator('#cmd-form').dispatchEvent('submit');
      await expect(page.locator('#bottom-pane-console')).toHaveClass(/active/);
      await expect(page.locator('#console-log-list')).toContainText('Available Cmd commands');

      await page.locator('#cmd-input').fill('stat fps');
      await page.locator('#cmd-form').dispatchEvent('submit');
      await expect(page.locator('#viewport-hud')).toBeVisible();

      await page.locator('#cmd-input').fill('unknown_cmd_xyz');
      await page.locator('#cmd-form').dispatchEvent('submit');
      await expect(page.locator('#console-log-list')).toContainText('Unknown console command');

      await page.locator('.log-filter-btn[data-log-level="error"]').click();
      const errRows = await page.locator('#console-log-list .test-row').count();
      expect(errRows).toBe(1);
      await page.locator('.log-filter-btn[data-log-level="all"]').click();

      await page.locator('#output-log-search').fill('Viewport Stats');
      await expect(page.locator('#console-log-list .test-row')).toHaveCount(1);
      await page.locator('#output-log-search').fill('');

      await page.locator('#btn-clear-log').click();
      await expect(page.locator('#console-log-list .test-row')).toHaveCount(0);

      await page.locator('#btn-run-game').click();
      await expect(page.locator('#problems-badge')).toHaveText('0');
      await page.locator('.bottom-tab-btn[data-bottom-tab="performance"]').click();
      await expect(page.locator('#bottom-pane-performance')).toHaveClass(/active/);
      await expect(page.locator('#perf-stats')).not.toBeEmpty();
    });

    await test.step('FULL-07: Checkpoints Save/Restore, Atomic Save & world.json Serialization', async () => {
      const countBeforeCp = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length);

      const fileWrap = '#ue-menubar .menu-item-wrap[data-menu="file"]';
      await page.locator(`${fileWrap} .menu-trigger`).click();
      await page.locator(`${fileWrap} .menu-action-btn`, { hasText: 'Checkpoints...' }).click();
      await expect(page.locator('#modal-backdrop')).toHaveClass(/open/);
      await page.locator('#modal-cp-name').fill('Before_Modify');
      await page.locator('#modal-cp-create').click();
      await expect(page.locator('.cp-restore-btn')).toHaveCount(1);
      await page.locator('#modal-actions button', { hasText: 'Đóng' }).click();

      await page.evaluate(async () => {
        const { CreateObjectCommand } = await import('/world-editor/commands.js');
        const cm = window.__WORLD_EDITOR__.commandManager;
        cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'Extra_1' }));
        cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001', name: 'Extra_2' }));
      });
      await expect(page.locator('#hierarchy-count')).toHaveText(String(countBeforeCp + 2));

      await page.locator(`${fileWrap} .menu-trigger`).click();
      await page.locator(`${fileWrap} .menu-action-btn`, { hasText: 'Checkpoints...' }).click();
      await page.locator('.cp-restore-btn').first().click();
      await expect(page.locator('#hierarchy-count')).toHaveText(String(countBeforeCp));

      await page.locator('#btn-save').click();
      await expect(page.locator('#toolbar-save-badge')).toHaveText('Saved');
      const schemaCheck = await page.evaluate(async () => {
        const { validateWorld } = await import('/world-editor/validation.js');
        const data = window.__WORLD_EDITOR__.worldState.serializeWorld();
        return { valid: validateWorld(data).valid, objects: data.objects.length, version: data.schemaVersion };
      });
      expect(schemaCheck.valid).toBe(true);
      expect(schemaCheck.objects).toBe(countBeforeCp);
    });

    expect(monitor.pageErrors).toEqual([]);
    expect(monitor.consoleErrors).toEqual([]);
    expect(monitor.httpErrors).toEqual([]);
    expect(monitor.llmRequests).toEqual([]);
  });

  test('Full Suite C (FULL-08): Open World v2, World Map, Layers, Regions, Terrain Tiles & Floating Origin', async ({ page }) => {
    const monitor = monitorRuntimeErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

    page.on('dialog', async (dialog) => {
      await dialog.accept('Alpine Layer');
    });

    await page.evaluate(async () => {
      const { migrateZoneWorldToV2 } = await import('/world-editor/migration.js');
      const { CreateObjectCommand, CreateRegionCommand } = await import('/world-editor/commands.js');
      const ui = window.__WORLD_EDITOR__.ui;
      const ws = ui.worldState;
      const cm = ui.commandManager;

      const migration = migrateZoneWorldToV2(ws.serializeWorld());
      if (!migration.ok) throw new Error(migration.errors.join('; '));
      ws.replaceWorldData(migration.data, { reason: 'open-world-migration' });
      cm.clearHistory({ markClean: true });

      const firstAssetId = ws.getAssets()[0]?.assetId;
      cm.execute(new CreateObjectCommand({
        assetId: firstAssetId,
        name: 'Far_Pine',
        transform: { position: [120, 0, -80], rotation: [0, 0, 0], scale: [1, 1, 1] },
      }));
      cm.execute(new CreateRegionCommand({
        name: 'Alpine_Zone',
        biome: 'mountains',
        shape: { type: 'circle', center: [0, 0], radius: 300 },
        environmentOverride: { fog: { density: 0.008 } },
      }));
    });

    await expect(page.locator('#btn-add-layer')).toBeVisible();
    await page.locator('#btn-add-layer').click();
    await expect(page.locator('#active-layer-select')).toContainText('Alpine Layer');

    const toolsWrap = '#ue-menubar .menu-item-wrap[data-menu="tools"]';
    await page.locator(`${toolsWrap} .menu-trigger`).click();
    await page.locator(`${toolsWrap} .menu-action-btn`, { hasText: 'Create World Terrain Tiles' }).click();
    const tileSetCount = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getTerrainTileSets().length);
    expect(tileSetCount).toBe(1);

    await page.locator('#btn-world-map').click();
    await expect(page.locator('#world-map-canvas')).toBeVisible();
    await expect(page.locator('#world-map-status')).not.toBeEmpty();
    await page.locator('#modal-actions button', { hasText: 'Đóng' }).click();

    const originCheck = await page.evaluate(() => {
      const vp = window.__WORLD_EDITOR__.viewport;
      const before = [...vp.renderOrigin];
      vp.setCameraWorldPosition([3200, 120, -2400]);
      vp._updateFloatingOrigin();
      return {
        before,
        after: [...vp.renderOrigin],
        worldCam: vp.getCameraWorldPosition(),
      };
    });
    expect(Math.hypot(originCheck.after[0] - originCheck.before[0], originCheck.after[1] - originCheck.before[1])).toBeGreaterThan(500);
    expect(originCheck.worldCam.x).toBeCloseTo(3200, 0);

    expect(monitor.pageErrors).toEqual([]);
    expect(monitor.consoleErrors).toEqual([]);
    expect(monitor.httpErrors).toEqual([]);
    expect(monitor.llmRequests).toEqual([]);
  });

  test('Full Suite D (FULL-09..10): AI Builder Mock & Phase 7B Day/Night Cycle + Scene & Night Lights', async ({ page }) => {
    const monitor = monitorRuntimeErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

    await test.step('FULL-09: AI Builder + Smart Generate + Mock Plan Preview/Apply/Undo/Redo/Delete', async () => {
      await page.locator('#btn-open-ai-builder').click();
      await expect(page.locator('#panel-ai-builder')).toBeVisible();

      await page.locator('#ai-settings-card summary').click();
      await page.locator('#ai-provider-select').selectOption('mock');
      await page.locator('#ai-sg-water').check();
      await page.locator('#ai-sg-path').check();
      await page.locator('#ai-sg-primitive').check();

      await page.locator('#ai-prompt-input').fill('Ngôi làng nhỏ bên dòng suối và đường đá');
      await page.locator('#btn-ai-mock-plan').click();
      await expect(page.locator('#btn-ai-apply')).toBeVisible();

      await page.locator('#btn-ai-apply').click();
      await expect.poll(() => page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length)).toBeGreaterThan(5);
      await expect(page.locator('#ai-history-count')).toHaveText('1');

      const appliedCount = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getObjects().length);
      await page.locator('#btn-undo').click();
      await expect(page.locator('#hierarchy-count')).toHaveText('0');
      await page.locator('#btn-redo').click();
      await expect(page.locator('#hierarchy-count')).toHaveText(String(appliedCount));

      await page.locator('#ai-history-list button[aria-label="Delete Plan Objects"]').click();
      await expect(page.locator('#hierarchy-count')).toHaveText('0');
    });

    await test.step('FULL-10: Phase 7B Day/Night Cycle, Save Hour Undo/Redo, Lock, Curves/Vars/Bindings & Shadow Warning', async () => {
      await page.locator('#btn-open-lighting-time').click();
      await expect(page.locator('#panel-lighting-time')).toBeVisible();

      await page.locator('#lt-btn-enable-7b').click();
      await expect(page.locator('#lt-timeline-wrap')).toBeVisible();

      await page.evaluate(() => {
        window.__WORLD_EDITOR__.commandManager.clearHistory({ markClean: true });
      });

      await page.locator('.lt-jump-btn[data-hour="18"]').click();
      await expect(page.locator('#lt-clock-hhmm')).toHaveText('18:00');
      await page.locator('#lt-btn-commit-hour').click();
      const savedHour = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getEnvironment()?.time?.timeOfDay);
      expect(savedHour).toBeCloseTo(18, 2);

      await page.locator('#btn-undo').click();
      const revertedHour = await page.evaluate(() => window.__WORLD_EDITOR__.worldState.getEnvironment()?.time?.timeOfDay);
      expect(revertedHour).not.toBeCloseTo(18, 1);

      await page.locator('#lt-btn-lock').click();
      await expect(page.locator('#lt-btn-lock')).toHaveClass(/active-toggle/);
      await page.locator('#lt-btn-lock').click();

      await page.locator('[data-lt-tab="curves"]').click();
      await expect(page.locator('#lt-curve-svg')).toBeVisible();
      await page.locator('[data-lt-tab="vars"]').click();
      await expect(page.locator('[data-lt-var="daylight"]')).toBeVisible();
      await page.locator('[data-lt-tab="bindings"]').click();
      await expect(page.locator('#lt-tab-content')).toBeVisible();

      await page.evaluate(() => {
        const ui = window.__WORLD_EDITOR__.ui;
        ui.createPhase4Entity('light-point');
        ui.createPhase4Entity('light-point');
        ui.createPhase4Entity('light-point');
      });

      for (let i = 0; i < 3; i += 1) {
        await page.locator('.world-entity-row[data-entity-kind="light"]').nth(i).click();
        await page.locator('#we-light-shadow').check();
        await page.locator('#we-apply-btn').click();
      }
      await expect(page.locator('#we-light-shadow-warn')).toBeVisible();

      await page.locator('#we-light-night-bind').click();
      await expect(page.locator('.world-entity-row[data-entity-kind="light"] .entity-night-badge')).toHaveCount(1);
    });

    expect(monitor.pageErrors).toEqual([]);
    expect(monitor.consoleErrors).toEqual([]);
    expect(monitor.httpErrors).toEqual([]);
    expect(monitor.llmRequests).toEqual([]);
  });
});
