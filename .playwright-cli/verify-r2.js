async page => {
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));

  await page.waitForSelector("#input-import-map-pkg", { state: "attached" });
  await page.setInputFiles("#input-import-map-pkg", ".playwright-cli/sylvan-e2e.zip");
  await page.getByRole("button", { name: /Nhập Map Package/i }).click();

  await page.waitForFunction(() => {
    const sel = document.getElementById("viewport-bookmark-select");
    return sel && !sel.hidden && sel.options.length > 1;
  }, null, { timeout: 30000 });

  await page.selectOption("#viewport-bookmark-select", "bmk_syl_sanctum_overview");

  await page.waitForFunction(() => {
    const vp = window.__WORLD_EDITOR__?.viewport;
    if (!vp) return false;
    const stats = vp.getFoliageRenderStats();
    return stats.loadedInstances >= 120 && stats.queuedBatches === 0;
  }, null, { timeout: 25000 });
  await page.waitForTimeout(500);

  const dayChecks = await page.evaluate(() => {
    const vp = window.__WORLD_EDITOR__.viewport;
    const ter = vp.terrainMeshMap.get("terrain_sylvan_001");
    const cMesh = ter?.userData?._chunkMap?.get("4,4");
    const p1 = vp.object3DMap.get("obj_syl_sanctum_pillar_01");
    const p1Pos = p1 ? (() => { const v = p1.position.clone(); p1.updateMatrixWorld(true); p1.getWorldPosition(v); return v.toArray(); })() : null;
    let activeBraziers = 0;
    for (const e of vp.lightEntryMap.values()) {
      if (e.lightDef?.metadata?.brazierCluster && e.light?.visible) activeBraziers++;
    }
    return {
      centerTerrainZ0: cMesh ? cMesh.geometry.attributes.position.getZ(0) : null,
      p1WorldPos: p1Pos,
      foliageStats: vp.getFoliageRenderStats(),
      objStatus: document.getElementById("status-objects-count")?.textContent,
      instStatus: document.getElementById("status-instanced-count")?.textContent,
      activeBraziersDay: activeBraziers,
    };
  });

  await page.screenshot({ path: ".playwright-cli/r2-sylvan-sanctum-day.png" });

  await page.selectOption("#viewport-bookmark-select", "bmk_syl_grove");
  await page.waitForTimeout(300);
  const groveCam = await page.evaluate(() => window.__WORLD_EDITOR__.viewport.camera.position.toArray());
  await page.selectOption("#viewport-bookmark-select", "bmk_syl_sanctum_overview");
  await page.waitForTimeout(300);

  await page.click("#btn-vp-show");
  await page.getByRole("button", { name: /Brazier Glow/i }).click();
  await page.click("#btn-open-lighting-time");
  await page.click(".lt-jump-btn[data-hour='21.5']");
  await page.waitForTimeout(600);

  const nightChecks = await page.evaluate(() => {
    const vp = window.__WORLD_EDITOR__.viewport;
    let activeBraziers = 0;
    let glowSpritesVisible = 0;
    for (const e of vp.lightEntryMap.values()) {
      if (e.lightDef?.metadata?.brazierCluster) {
        if (e.light?.visible) activeBraziers++;
        if (e.glowSprite?.visible) glowSpritesVisible++;
      }
    }
    return {
      manualGlow: vp.getBrazierManualGlow(),
      activeBraziersNight: activeBraziers,
      glowSpritesVisible,
      hour: vp.environmentRenderer?.getEnvVars?.()?.hour,
      nightVar: vp.environmentRenderer?.getEnvVars?.()?.night,
    };
  });

  await page.screenshot({ path: ".playwright-cli/r2-sylvan-night.png" });

  await page.click("#btn-open-lighting-time");
  await page.click("#btn-undo");
  await page.waitForFunction(() => {
    const sel = document.getElementById("viewport-bookmark-select");
    const st = document.getElementById("status-objects-count")?.textContent;
    return sel && sel.hidden === true && st === "0 obj";
  }, null, { timeout: 10000 });
  const afterUndo = {
    bookmarkHidden: await page.$eval("#viewport-bookmark-select", el => el.hidden),
    objStatus: await page.$eval("#status-objects-count", el => el.textContent),
    instStatus: await page.$eval("#status-instanced-count", el => el.textContent),
  };

  await page.click("#btn-redo");
  await page.waitForFunction(() => {
    const sel = document.getElementById("viewport-bookmark-select");
    const st = document.getElementById("status-objects-count")?.textContent;
    return sel && sel.hidden === false && st === "30 obj";
  }, null, { timeout: 10000 });
  const afterRedo = {
    bookmarkHidden: await page.$eval("#viewport-bookmark-select", el => el.hidden),
    objStatus: await page.$eval("#status-objects-count", el => el.textContent),
  };

  const selfTest = await page.evaluate(async () => {
    const rep = await window.__WORLD_EDITOR__.runSelfTests();
    const pkg = rep.results.filter(r => String(r?.id || "").startsWith("PKG-"));
    const failures = rep.results.filter(r => !r.pass && !r.skipped);
    return { passed: rep.passed, skipped: rep.skipped, failed: rep.failed, total: rep.total, pkg, failures };
  });

  return { dayChecks, groveCam, nightChecks, afterUndo, afterRedo, selfTest, pageErrors };
}
