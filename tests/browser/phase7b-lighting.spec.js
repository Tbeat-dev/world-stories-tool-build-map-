import { test, expect } from '@playwright/test';

test.describe('Phase 7B Lighting & Day/Night Cycle E2E', () => {
  test('opens Lighting & Time panel, upgrades scene, scrubs/plays without dirtying, and edits Night Lights', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));

    // 1. Open Lighting & Time dock panel via Window menu
    const windowWrap = page.locator('#ue-menubar .menu-item-wrap[data-menu="window"]');
    await windowWrap.locator('.menu-trigger').click();
    await windowWrap.locator('.menu-dropdown .menu-action-btn', { hasText: /^Lighting & Time$/ }).click();
    await expect(page.locator('#panel-lighting-time')).toBeVisible();

    // 2. Upgrade static legacy scene to Phase 7B Stylized Day/Night
    const enableBtn = page.locator('#lt-btn-enable-7b');
    await expect(enableBtn).toBeVisible();
    await enableBtn.click();
    await expect(page.locator('#lt-timeline-wrap')).toBeVisible();

    // Mark history clean after upgrade so preview scrub/play can prove zero-dirty invariant
    await page.evaluate(() => {
      window.__WORLD_EDITOR__.commandManager.clearHistory({ markClean: true });
    });

    // 3. Quick-jump Sunset & Night + Play/Pause without dirtying CommandManager
    await page.locator('.lt-jump-btn[data-hour="18"]').click();
    await expect(page.locator('#lt-clock-hhmm')).toHaveText('18:00');
    await page.locator('.lt-jump-btn[data-hour="21.5"]').click();
    await expect(page.locator('#lt-clock-hhmm')).toHaveText('21:30');
    await expect(page.locator('#lt-phase-badge')).toHaveText('Night');

    await page.locator('#lt-btn-play').click();
    await expect(page.locator('#lt-btn-play')).toContainText('Pause');
    await page.locator('#lt-btn-play').click();
    await expect(page.locator('#lt-btn-play')).toContainText('Play');

    const isDirtyAfterPreview = await page.evaluate(() => window.__WORLD_EDITOR__.commandManager.isDirty);
    expect(isDirtyAfterPreview).toBe(false);

    // 4. Switch across Curves, Variables, Bindings tabs
    await page.locator('[data-lt-tab="curves"]').click();
    await expect(page.locator('#lt-curve-svg')).toBeVisible();

    await page.locator('[data-lt-tab="vars"]').click();
    await expect(page.locator('[data-lt-var="night"]')).toBeVisible();

    await page.locator('[data-lt-tab="bindings"]').click();
    await expect(page.locator('#lt-tab-content')).toBeVisible();

    // 5. Create Point Light in separated Scene & Night Lights group and toggle 1-click Night binding + Undo/Redo
    await page.evaluate(() => {
      window.__WORLD_EDITOR__.ui.createPhase4Entity('light-point');
    });
    await expect(page.locator('#entity-lights-header')).toContainText('Scene & Night Lights');
    await expect(page.locator('.world-entity-row[data-entity-kind="light"]')).toHaveCount(1);

    // Select Kelvin preset & bind to Night cycle
    await page.locator('.lt-kelvin-btn[data-kelvin="2200"]').click();
    await page.locator('#we-light-night-bind').click();
    await expect(page.locator('.world-entity-row[data-entity-kind="light"] .entity-night-badge')).toBeVisible();
    await expect(page.locator('#we-light-night-bind')).toContainText('Remove Night Binding');

    // Undo binding -> badge disappears; Redo -> badge returns
    await page.evaluate(() => {
      window.__WORLD_EDITOR__.commandManager.undo();
    });
    await expect(page.locator('.world-entity-row[data-entity-kind="light"] .entity-night-badge')).toHaveCount(0);

    await page.evaluate(() => {
      window.__WORLD_EDITOR__.commandManager.redo();
    });
    await expect(page.locator('.world-entity-row[data-entity-kind="light"] .entity-night-badge')).toHaveCount(1);

    expect(pageErrors).toEqual([]);
  });
});
