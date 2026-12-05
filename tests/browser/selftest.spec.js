import { test, expect } from '@playwright/test';

test('editor Self-Test suite passes through the real UI', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      console.error(message.text());
    }
  });
  page.on('requestfailed', (request) => {
    console.error(`Browser request failed: ${request.url()} (${request.failure()?.errorText || 'unknown'})`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) console.error(`Browser HTTP ${response.status()}: ${response.url()}`);
  });

  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui));
  await page.evaluate(() => window.__WORLD_EDITOR__.ui.openBottomTab('console'));
  await page.locator('#btn-run-selftest').click();
  await page.waitForFunction(() => {
    const summary = document.getElementById('selftest-summary')?.textContent || '';
    return /^SELF-TEST: \d+\/\d+ PASS$/.test(summary);
  }, null, { timeout: 9 * 60 * 1000 });

  const report = await page.evaluate(() => ({
    summary: document.getElementById('selftest-summary')?.textContent || '',
    results: Array.from(document.querySelectorAll('#selftest-results .test-row')).map((row) => ({
      status: row.querySelector('.test-status')?.textContent || '',
      text: row.textContent || '',
    })),
  }));
  const failures = report.results.filter((result) => result.status === 'FAIL');
  console.log(report.summary);
  console.log(`UI Self-Test cases: ${report.results.length}; failures: ${failures.length}`);
  if (failures.length) {
    console.error('Self-Test failures:', failures.map((failure) => failure.text).join('\n'));
  }
  expect(report.summary).toMatch(/^SELF-TEST: \d+\/\d+ PASS$/);
  expect(failures).toEqual([]);
  expect(pageErrors).toEqual([]);
});
