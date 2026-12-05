import { test, expect } from '@playwright/test';

test('editor Self-Test suite passes through the real UI', async ({ page }) => {
  test.setTimeout(9 * 60 * 1000);
  const pageErrors = [];
  const llmRequests = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    if (/generativelanguage\.googleapis\.com|aistudio\.google\.com/i.test(request.url())) {
      llmRequests.push(request.url());
    }
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) console.log(`Main frame navigated: ${frame.url()}`);
  });
  page.on('crash', () => console.error('Browser page renderer crashed'));
  page.on('close', () => console.error('Browser page closed'));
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
  await expect(page.locator('#ai-art-direction-hint')).toContainText('Stylized Storybook Fantasy');
  await page.evaluate(() => window.__WORLD_EDITOR__.ui.openBottomTab('console'));
  const runReport = await page.evaluate(() => window.__WORLD_EDITOR__.ui.triggerSelfTests());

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
  expect(runReport.passed).toBe(runReport.total);
  expect(runReport.total).toBe(report.results.length);
  expect(failures).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(llmRequests).toEqual([]);
});
