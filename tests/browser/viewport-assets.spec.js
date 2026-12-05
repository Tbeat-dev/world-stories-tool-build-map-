import { test, expect } from '@playwright/test';

test('default library model loads into the Three.js viewport', async ({ page }) => {
  const failures = [];
  page.on('requestfailed', (request) => failures.push(`${request.url()}: ${request.failure()?.errorText}`));
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.viewport));

  const result = await page.evaluate(async () => {
    const { CreateObjectCommand } = await import('/world-editor/commands.js');
    const { commandManager, viewport } = window.__WORLD_EDITOR__;
    const object = commandManager.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
    return viewport.waitForObjectLoaded(object.objectId, 15_000);
  });

  expect(result.isErrorPlaceholder).toBe(false);
  expect(result.vertexCount).toBeGreaterThan(24);
  expect(failures).toEqual([]);
});
