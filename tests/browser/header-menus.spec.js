import { test, expect } from '@playwright/test';

const HEADER_MENUS = ['file', 'edit', 'window', 'tools', 'select', 'object', 'help'];

async function assertDropdownVisibleAndUnclipped(page, wrapSelector, dropdownSelector) {
  const result = await page.evaluate(({ wrapSelector, dropdownSelector }) => {
    const wrap = wrapSelector ? document.querySelector(wrapSelector) : null;
    const dropdown = document.querySelector(dropdownSelector);
    const topbar = document.getElementById('topbar');
    if (!dropdown) return { ok: false, reason: `Missing ${dropdownSelector}` };

    const cs = getComputedStyle(dropdown);
    const rect = dropdown.getBoundingClientRect();
    const topbarRect = topbar?.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const firstBtn = dropdown.querySelector('.menu-action-btn:not(:disabled)') || dropdown.querySelector('.menu-action-btn');
    const btnRect = firstBtn?.getBoundingClientRect() || null;

    let hitTag = null;
    let hitInsideDropdown = false;
    if (btnRect && btnRect.width > 2 && btnRect.height > 2) {
      const cx = Math.min(vw - 2, Math.max(2, btnRect.left + Math.min(24, btnRect.width / 2)));
      const cy = Math.min(vh - 2, Math.max(2, btnRect.top + btnRect.height / 2));
      const hitEl = document.elementFromPoint(cx, cy);
      hitTag = hitEl ? `${hitEl.tagName}.${hitEl.className}` : null;
      hitInsideDropdown = Boolean(hitEl && dropdown.contains(hitEl));
    }

    return {
      ok: true,
      hasOpenClass: wrap ? wrap.classList.contains('open') : dropdown.classList.contains('open'),
      display: cs.display,
      visibility: cs.visibility,
      rect: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      },
      topbarBottom: topbarRect ? topbarRect.bottom : 0,
      btnRect: btnRect
        ? { left: btnRect.left, top: btnRect.top, right: btnRect.right, bottom: btnRect.bottom, width: btnRect.width, height: btnRect.height }
        : null,
      hitInsideDropdown,
      hitTag,
      vw,
      vh,
      actionCount: dropdown.querySelectorAll('.menu-action-btn').length,
    };
  }, { wrapSelector, dropdownSelector });

  expect(result.ok, result.reason).toBe(true);
  expect(result.hasOpenClass).toBe(true);
  expect(result.display).toBe('flex');
  expect(result.visibility).toBe('visible');
  expect(result.actionCount).toBeGreaterThan(0);
  expect(result.rect.width).toBeGreaterThanOrEqual(180);
  expect(result.rect.height).toBeGreaterThanOrEqual(80);
  expect(result.rect.left).toBeGreaterThanOrEqual(0);
  expect(result.rect.right).toBeLessThanOrEqual(result.vw + 1);
  expect(result.rect.bottom).toBeLessThanOrEqual(result.vh + 1);
  expect(result.btnRect).not.toBeNull();
  expect(result.btnRect.height).toBeGreaterThanOrEqual(18);
  expect(result.hitInsideDropdown, `Expected hit inside ${dropdownSelector}, got ${result.hitTag}`).toBe(true);
  return result;
}

test.describe('Header Menu Bar & Toolbar Popups', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__WORLD_EDITOR__?.ui?.menuBar));
  });

  test('TC-HDR-01: Clicking each of the 7 header menus opens an unclipped, clickable popup below the bar', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    for (const key of HEADER_MENUS) {
      const wrapSel = `#ue-menubar .menu-item-wrap[data-menu="${key}"]`;
      const trigger = page.locator(`${wrapSel} .menu-trigger`);
      await trigger.click();

      const info = await assertDropdownVisibleAndUnclipped(
        page,
        wrapSel,
        `${wrapSel} .menu-dropdown`
      );
      expect(info.rect.top).toBeGreaterThanOrEqual(info.topbarBottom - 4);
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    }

    expect(errors).toEqual([]);
  });

  test('TC-HDR-02: Toggle close on second click, Escape key, and outside click', async ({ page }) => {
    const fileWrap = '#ue-menubar .menu-item-wrap[data-menu="file"]';
    const fileTrigger = page.locator(`${fileWrap} .menu-trigger`);

    await fileTrigger.click();
    await assertDropdownVisibleAndUnclipped(page, fileWrap, `${fileWrap} .menu-dropdown`);

    // Second click closes same menu
    await fileTrigger.click();
    await expect(page.locator(fileWrap)).not.toHaveClass(/open/);
    await expect(fileTrigger).toHaveAttribute('aria-expanded', 'false');

    // Escape closes menu
    const editWrap = '#ue-menubar .menu-item-wrap[data-menu="edit"]';
    await page.locator(`${editWrap} .menu-trigger`).click();
    await assertDropdownVisibleAndUnclipped(page, editWrap, `${editWrap} .menu-dropdown`);
    await page.keyboard.press('Escape');
    await expect(page.locator(editWrap)).not.toHaveClass(/open/);

    // Outside click closes menu
    const windowWrap = '#ue-menubar .menu-item-wrap[data-menu="window"]';
    await page.locator(`${windowWrap} .menu-trigger`).click();
    await assertDropdownVisibleAndUnclipped(page, windowWrap, `${windowWrap} .menu-dropdown`);
    await page.locator('#viewport-container').click({ position: { x: 80, y: 80 } });
    await expect(page.locator(windowWrap)).not.toHaveClass(/open/);
  });

  test('TC-HDR-03: Hover switches menus only when a header menu is already open', async ({ page }) => {
    const fileWrap = '#ue-menubar .menu-item-wrap[data-menu="file"]';
    const toolsWrap = '#ue-menubar .menu-item-wrap[data-menu="tools"]';
    const helpWrap = '#ue-menubar .menu-item-wrap[data-menu="help"]';

    // Hovering while closed must NOT open
    await page.locator(`${toolsWrap} .menu-trigger`).hover();
    await expect(page.locator(toolsWrap)).not.toHaveClass(/open/);

    // Click File -> hover Tools -> hover Help switches cleanly
    await page.locator(`${fileWrap} .menu-trigger`).click();
    await assertDropdownVisibleAndUnclipped(page, fileWrap, `${fileWrap} .menu-dropdown`);

    await page.locator(toolsWrap).hover();
    await expect(page.locator(fileWrap)).not.toHaveClass(/open/);
    await assertDropdownVisibleAndUnclipped(page, toolsWrap, `${toolsWrap} .menu-dropdown`);

    await page.locator(helpWrap).hover();
    await expect(page.locator(toolsWrap)).not.toHaveClass(/open/);
    await assertDropdownVisibleAndUnclipped(page, helpWrap, `${helpWrap} .menu-dropdown`);
  });

  test('TC-HDR-04: Keyboard navigation (Alt+F, ArrowRight/Left, ArrowDown, Enter)', async ({ page }) => {
    await page.keyboard.press('Alt+f');
    await assertDropdownVisibleAndUnclipped(
      page,
      '#ue-menubar .menu-item-wrap[data-menu="file"]',
      '#ue-menubar .menu-item-wrap[data-menu="file"] .menu-dropdown'
    );

    await page.keyboard.press('ArrowRight');
    await assertDropdownVisibleAndUnclipped(
      page,
      '#ue-menubar .menu-item-wrap[data-menu="edit"]',
      '#ue-menubar .menu-item-wrap[data-menu="edit"] .menu-dropdown'
    );

    await page.keyboard.press('ArrowLeft');
    await assertDropdownVisibleAndUnclipped(
      page,
      '#ue-menubar .menu-item-wrap[data-menu="file"]',
      '#ue-menubar .menu-item-wrap[data-menu="file"] .menu-dropdown'
    );

    await page.keyboard.press('Alt+h');
    await assertDropdownVisibleAndUnclipped(
      page,
      '#ue-menubar .menu-item-wrap[data-menu="help"]',
      '#ue-menubar .menu-item-wrap[data-menu="help"] .menu-dropdown'
    );

    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('#modal-backdrop')).toHaveClass(/open/);
    await expect(page.locator('#modal-title')).toContainText('Phím tắt');
    await page.locator('#modal-actions button').first().click();
    await expect(page.locator('#modal-backdrop')).not.toHaveClass(/open/);
  });

  test('TC-HDR-05: Clicking real items inside header popups executes editor commands', async ({ page }) => {
    // Window -> Message Log switches bottom dock tab
    const windowSel = '#ue-menubar .menu-item-wrap[data-menu="window"]';
    await page.locator(`${windowSel} .menu-trigger`).click();
    await assertDropdownVisibleAndUnclipped(page, windowSel, `${windowSel} .menu-dropdown`);
    await page.locator(`${windowSel} .menu-action-btn`, { hasText: 'Message Log' }).click();
    await expect(page.locator('#bottom-pane-problems')).toHaveClass(/active/);
    await expect(page.locator(windowSel)).not.toHaveClass(/open/);

    // Help -> About opens About modal
    const helpSel = '#ue-menubar .menu-item-wrap[data-menu="help"]';
    await page.locator(`${helpSel} .menu-trigger`).click();
    await assertDropdownVisibleAndUnclipped(page, helpSel, `${helpSel} .menu-dropdown`);
    await page.locator(`${helpSel} .menu-action-btn`, { hasText: 'About T-BEAT STUDIO' }).click();
    await expect(page.locator('#modal-backdrop')).toHaveClass(/open/);
    await expect(page.locator('#modal-title')).toContainText('T-BEAT STUDIO');
    await page.locator('#modal-actions button').first().click();
  });

  test('TC-HDR-06: Compact desktop (1024x720) & mobile (390x844) keep header menus & toolbar popovers unclipped and on-screen', async ({ page }) => {
    // Compact laptop viewport: File menu can be tall, Help is near right edge
    await page.setViewportSize({ width: 1024, height: 720 });
    for (const key of ['file', 'help']) {
      const wrapSel = `#ue-menubar .menu-item-wrap[data-menu="${key}"]`;
      await page.locator(`${wrapSel} .menu-trigger`).click();
      await assertDropdownVisibleAndUnclipped(page, wrapSel, `${wrapSel} .menu-dropdown`);
    }
    await page.keyboard.press('Escape');

    // Narrow mobile viewport (390x844): neither .topbar nor .toolbar may clip popups
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#ue-menubar .menu-item-wrap[data-menu="file"] .menu-trigger').click();
    await assertDropdownVisibleAndUnclipped(
      page,
      '#ue-menubar .menu-item-wrap[data-menu="file"]',
      '#ue-menubar .menu-item-wrap[data-menu="file"] .menu-dropdown'
    );

    await page.locator('#btn-quick-add').click();
    await assertDropdownVisibleAndUnclipped(page, null, '#menu-quick-add');

    await page.locator('#btn-settings-menu').click();
    await assertDropdownVisibleAndUnclipped(page, null, '#menu-settings');
  });
});
