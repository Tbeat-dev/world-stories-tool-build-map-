import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState } from '../state.js';
import {
  CommandManager,
  ApplyBuildPlanCommand,
  CreateObjectCommand,
  CreateTerrainCommand,
  TerrainBrushCommand,
  UpdateObjectCommand,
  DeleteBuildPlanObjectsCommand,
  UpdateAssetCatalogCommand,
} from '../commands.js';
import { validateWorld } from '../validation.js';
import { buildAssetCatalogForLLM, normalizeAssetCatalog, STARTER_PACK_ASSETS } from './catalog.js';
import { MAX_PLAN_OPS, MAX_APPLY_OBJECTS, validateBuildPlan } from './buildPlan.js';
import { expandBuildPlan } from './scatter.js';
import {
  AIWorldBuilderClient,
  DEFAULT_PLAN_MODEL,
  GEMINI_API_BASE,
  maskApiKey,
  parsePlanResponse,
  prepareVisionImages,
  sanitizeSecretText,
} from './llmClient.js';
import {
  ASSET_CLASSIFY_SCHEMA,
  BUILD_PLAN_SCHEMA,
  SIMPLIFIED_BUILD_PLAN_SCHEMA,
  buildGenerationConfig,
} from './schemas.js';
import { isAiObject, isEditedAiObject, appendPromptHistory, MAX_PROMPT_HISTORY } from './provenance.js';

function createSeededState() {
  const ws = new WorldState();
  for (const item of STARTER_PACK_ASSETS) {
    ws._insertAsset(normalizeAssetCatalog(item));
  }
  const cm = new CommandManager(ws);
  return { ws, cm };
}

test('Asset Catalog excludes file paths and World Summary omits objects array', () => {
  const { ws, cm } = createSeededState();
  const catalog = buildAssetCatalogForLLM(ws.getAssets());
  assert.ok(catalog.length >= 7);
  const tree = catalog.find((a) => a.assetId === 'asset_tree_001');
  assert.ok(tree);
  assert.equal('path' in tree, false);
  assert.ok(tree.tags.includes('tree'));
  assert.equal(tree.placement, 'ground');

  cm.execute(new CreateObjectCommand({ assetId: 'asset_tree_001' }));
  const summary = ws.getWorldSummary();
  assert.equal(summary.totalObjects, 1);
  assert.equal('objects' in summary, false);
  assert.equal(summary.zones[0].objectCount, 1);

  cm.execute(
    new UpdateAssetCatalogCommand({
      assetId: 'asset_tree_001',
      patch: { tags: 'pine, custom', footprintRadius: 2.5 },
    })
  );
  assert.equal(ws.getAsset('asset_tree_001').footprintRadius, 2.5);
  cm.undo();
  assert.notEqual(ws.getAsset('asset_tree_001').footprintRadius, 2.5);
});

test('validateBuildPlan enforces op limit, scale > 0, finite numbers, unknown assets, and XSS guards', () => {
  const { ws } = createSeededState();

  const tooMany = Array.from({ length: MAX_PLAN_OPS + 1 }, (_, idx) => ({
    op: 'place',
    assetId: 'asset_tree_001',
    position: [idx, 0, 0],
  }));
  assert.equal(validateBuildPlan({ ops: tooMany }, { worldState: ws }).valid, false);

  assert.equal(
    validateBuildPlan(
      { ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0], scale: [1, -1, 1] }] },
      { worldState: ws }
    ).valid,
    false
  );

  assert.equal(
    validateBuildPlan(
      { ops: [{ op: 'place', assetId: 'asset_tree_001', position: [Number.NaN, 0, 0] }] },
      { worldState: ws }
    ).valid,
    false
  );

  assert.equal(
    validateBuildPlan(
      { ops: [{ op: 'place', assetId: 'asset_unknown_xyz', position: [0, 0, 0] }] },
      { worldState: ws }
    ).valid,
    false
  );

  assert.equal(
    validateBuildPlan(
      {
        summary: '<script>alert(1)</script>',
        ops: [{ op: 'place', assetId: 'asset_tree_001', position: [0, 0, 0] }],
      },
      { worldState: ws }
    ).valid,
    false
  );

  const mixed = validateBuildPlan(
    {
      ops: [
        { op: 'unsupported_op' },
        { op: 'place', assetId: 'asset_tree_001', position: [2, 0, 2] },
      ],
    },
    { worldState: ws }
  );
  assert.equal(mixed.valid, true);
  assert.equal(mixed.validOps.length, 1);
  assert.ok(mixed.warnings.length >= 1);
});

test('expandBuildPlan is deterministic by seed, respects avoid & bounds, snaps to Terrain, and caps at 500', () => {
  const { ws, cm } = createSeededState();

  const plan = {
    planId: 'plan_scatter_1',
    seed: 12345,
    target: {
      mode: 'new_zone',
      zoneName: 'Forest_A',
      bounds: { min: [-30, 0, -30], max: [30, 30, 30] },
    },
    ops: [
      {
        op: 'scatter',
        assetId: 'asset_tree_001',
        region: { type: 'rect', center: [0, 0], size: [50, 50] },
        count: 40,
        minSpacing: 2.5,
        scaleRange: [0.8, 1.2],
        avoid: [{ type: 'rect', center: [0, 0], size: [8, 50] }],
      },
      {
        op: 'line',
        assetId: 'asset_fence_001',
        from: [-10, 0, -10],
        to: [10, 0, -10],
        spacing: 2,
      },
    ],
  };

  const a = expandBuildPlan(plan, { worldState: ws });
  const b = expandBuildPlan(plan, { worldState: ws });
  assert.equal(a.ok, true);
  assert.deepEqual(a.objects, b.objects);
  assert.ok(
    a.objects.filter((o) => o.assetId === 'asset_tree_001').every((o) => Math.abs(o.position[0]) >= 4)
  );

  // Terrain snapping
  const ter = cm.execute(new CreateTerrainCommand({ zoneId: 'zone_0001', width: 40, depth: 40, resolution: 5 }));
  cm.execute(
    new TerrainBrushCommand({
      terrainId: ter.terrainId,
      deltas: [{ index: 12, oldVal: 0, newVal: 7.25 }],
    })
  );
  const snapped = expandBuildPlan(
    {
      seed: 1,
      target: { mode: 'add_to_zone', zoneId: 'zone_0001' },
      ops: [{ op: 'place', assetId: 'asset_house_001', position: [0, 0, 0] }],
    },
    { worldState: ws, targetMode: 'add_to_zone', targetZoneId: 'zone_0001' }
  );
  assert.equal(snapped.ok, true);
  assert.ok(Math.abs(snapped.objects[0].position[1] - 7.25) < 0.01);

  // Cap at 500
  const capped = expandBuildPlan(
    {
      seed: 1,
      target: { mode: 'new_zone', bounds: { min: [-50, 0, -50], max: [50, 30, 50] } },
      ops: [{ op: 'grid', assetId: 'asset_grass_001', origin: [0, 0, 0], rows: 25, cols: 25, spacing: [1.5, 1.5] }],
    },
    { worldState: ws }
  );
  assert.equal(capped.ok, true);
  assert.equal(capped.objects.length, MAX_APPLY_OBJECTS);
});

test('ApplyBuildPlanCommand rolls back on mid-error, supports 1-step Undo/Redo, and protects edited & user objects on Replace Zone', () => {
  const { ws, cm } = createSeededState();
  const userObj = cm.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'UserRock' }));

  const expanded = expandBuildPlan(
    {
      seed: 404,
      target: { mode: 'add_to_zone', zoneId: 'zone_0001' },
      ops: [
        { op: 'place', assetId: 'asset_tree_001', position: [-5, 0, 0], name: 'AI_Tree_1' },
        { op: 'place', assetId: 'asset_tree_001', position: [5, 0, 0], name: 'AI_Tree_2' },
        { op: 'add_light', kind: 'point', position: [0, 6, 0] },
        { op: 'add_spawn', position: [0, 0, 12], tag: 'player' },
      ],
    },
    { worldState: ws, targetMode: 'add_to_zone', targetZoneId: 'zone_0001' }
  );

  assert.throws(() => {
    cm.execute(
      new ApplyBuildPlanCommand({
        expandedPlan: expanded,
        mode: 'add_to_zone',
        targetZoneId: 'zone_0001',
        simulateMidError: true,
      })
    );
  });
  assert.equal(ws.getObjects().length, 1);
  assert.equal(validateWorld(ws.serializeWorld()).valid, true);

  const applied = cm.execute(
    new ApplyBuildPlanCommand({
      expandedPlan: expanded,
      prompt: 'Add 2 trees',
      mode: 'add_to_zone',
      targetZoneId: 'zone_0001',
    })
  );
  assert.equal(ws.getObjects().length, 3);
  assert.equal(ws.getLights().length, 1);
  assert.equal(ws.getSpawnPoints().length, 1);

  const ai1 = ws.getObject(applied.createdObjectIds[0]);
  const ai2 = ws.getObject(applied.createdObjectIds[1]);
  assert.equal(isAiObject(ai1), true);
  assert.equal(isEditedAiObject(ai1), false);

  // Edit ai2 manually
  cm.execute(new UpdateObjectCommand({ objectId: ai2.objectId, patch: { name: 'EditedTree' } }));
  assert.equal(isEditedAiObject(ws.getObject(ai2.objectId)), true);

  // Replace Zone without replaceEdited -> throws protection error
  const replacePlan = expandBuildPlan(
    {
      seed: 505,
      target: { mode: 'replace_zone', zoneId: 'zone_0001' },
      ops: [{ op: 'place', assetId: 'asset_house_001', position: [0, 0, -5], name: 'NewHouse' }],
    },
    { worldState: ws, targetMode: 'replace_zone', targetZoneId: 'zone_0001' }
  );
  assert.throws(() => {
    cm.execute(
      new ApplyBuildPlanCommand({
        expandedPlan: replacePlan,
        mode: 'replace_zone',
        targetZoneId: 'zone_0001',
        replaceEdited: false,
      })
    );
  });

  // Replace Zone with preserveEdited: true keeps userObj AND edited ai2, removing unedited ai1
  cm.execute(
    new ApplyBuildPlanCommand({
      expandedPlan: replacePlan,
      mode: 'replace_zone',
      targetZoneId: 'zone_0001',
      replaceEdited: false,
      preserveEdited: true,
    })
  );
  assert.equal(ws.hasObject(userObj.objectId), true);
  assert.equal(ws.hasObject(ai1.objectId), false);
  assert.equal(ws.hasObject(ai2.objectId), true);
  assert.equal(ws.getObjects().some((o) => o.name === 'NewHouse'), true);
  cm.undo();
  assert.equal(ws.hasObject(ai1.objectId), true);

  // Replace Zone with replaceEdited: true preserves userObj and removes AI objects
  cm.execute(
    new ApplyBuildPlanCommand({
      expandedPlan: replacePlan,
      mode: 'replace_zone',
      targetZoneId: 'zone_0001',
      replaceEdited: true,
    })
  );
  assert.equal(ws.hasObject(userObj.objectId), true);
  assert.equal(ws.hasObject(ai1.objectId), false);
  assert.equal(ws.hasObject(ai2.objectId), false);
  assert.equal(ws.getObjects().some((o) => o.name === 'NewHouse'), true);

  // 1-step Undo restores prior zone state including ai2
  cm.undo();
  assert.equal(ws.hasObject(ai2.objectId), true);
  assert.equal(ws.getObjects().some((o) => o.name === 'NewHouse'), false);

  // Redo re-applies cleanly
  cm.redo();
  assert.equal(ws.getObjects().some((o) => o.name === 'NewHouse'), true);

  // DeleteBuildPlanObjectsCommand deletes plan items & is undoable
  const lastPlanId = ws.getPromptHistory()[0].planId;
  const deleted = cm.execute(new DeleteBuildPlanObjectsCommand({ planId: lastPlanId }));
  assert.equal(deleted, 1);
  assert.equal(ws.getObjects().some((o) => o.name === 'NewHouse'), false);
  cm.undo();
  assert.equal(ws.getObjects().some((o) => o.name === 'NewHouse'), true);
});

test('parsePlanResponse strips markdown fences and Prompt History caps at 50 entries', () => {
  const parsed = parsePlanResponse('```json\n{"planId":"p_ok","seed":7,"ops":[]}\n```');
  assert.equal(parsed.planId, 'p_ok');

  let list = [];
  for (let i = 0; i < 60; i += 1) {
    list = appendPromptHistory(list, { promptId: `p_${i}` });
  }
  assert.equal(list.length, MAX_PROMPT_HISTORY);
  assert.equal(list[0].promptId, 'p_59');
});

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map.entries()),
  };
}

function makeGeminiOkResponse(text, { finishReason = 'STOP', promptTokens = 120, candidateTokens = 80, thoughtText = '' } = {}) {
  const parts = [];
  if (thoughtText) parts.push({ thought: true, text: thoughtText });
  parts.push({ text });
  return new Response(
    JSON.stringify({
      candidates: [{ finishReason, content: { parts } }],
      usageMetadata: {
        promptTokenCount: promptTokens,
        candidatesTokenCount: candidateTokens,
        totalTokenCount: promptTokens + candidateTokens,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

test('Gemini REST client sends key only in header, strips thought/fences, tracks usage, and masks secrets', async () => {
  const storage = createMemoryStorage();
  const requests = [];
  const fakeKey = 'AIzaSyUnitTestSecret1234567890abcd';
  const client = new AIWorldBuilderClient({
    storage,
    sleepFn: async () => {},
    fetchImpl: async (url, init) => {
      requests.push({ url, init, body: JSON.parse(init.body) });
      return makeGeminiOkResponse(
        '```json\n{"planId":"p_gem","summary":"Rừng thông","seed":77,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}\n```',
        { thoughtText: '{"not_for_output": true}', promptTokens: 200, candidateTokens: 90 }
      );
    },
  });

  client.setApiKey(fakeKey, { remember: false });
  assert.equal(client.getMaskedKey(), 'AIza****…abcd');
  assert.equal(Object.values(storage.dump()).some((v) => v.includes(fakeKey)), false);
  assert.ok(!sanitizeSecretText(`Failed with ${fakeKey}?key=${fakeKey}`, fakeKey).includes(fakeKey));

  const res = await client.generatePlan({
    prompt: 'Dựng rừng thông',
    assetCatalog: [{ assetId: 'asset_tree_001', name: 'tree_001' }],
    seed: 77,
  });

  assert.equal(res.plan.planId, 'p_gem');
  assert.equal(requests.length, 1);
  assert.equal(
    requests[0].url,
    `${GEMINI_API_BASE}/models/${DEFAULT_PLAN_MODEL}:generateContent`
  );
  assert.equal(requests[0].url.includes(fakeKey), false);
  assert.equal(requests[0].init.headers['x-goog-api-key'], fakeKey);
  assert.equal(requests[0].body.generationConfig.temperature, 0.2);
  assert.equal(requests[0].body.generationConfig.maxOutputTokens, 8192);
  assert.equal(
    requests[0].body.contents[0].parts.some((p) => Boolean(p.inlineData)),
    false
  );
  assert.equal(client.stats.promptTokens, 200);
  assert.equal(client.stats.candidateTokens, 90);
});

test('Gemini REST client falls back Mode A -> Mode B -> Simplified -> Plain JSON and persists mode', async () => {
  const storage = createMemoryStorage();
  const seenConfigs = [];
  let step = 0;

  const client = new AIWorldBuilderClient({
    storage,
    sleepFn: async () => {},
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      seenConfigs.push(body.generationConfig);
      step += 1;
      if (step === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Unknown name "responseFormat": Cannot find field.' } }),
          { status: 400 }
        );
      }
      if (step === 2) {
        return new Response(
          JSON.stringify({ error: { message: 'The specified schema produces a constraint that has too many states' } }),
          { status: 400 }
        );
      }
      return makeGeminiOkResponse('{"planId":"p_b","summary":"OK","seed":1,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}');
    },
  });
  client.setApiKey('AIzaSyTestSchemaKey12345');

  const res = await client.generatePlan({
    prompt: 'test',
    assetCatalog: [{ assetId: 'asset_tree_001', name: 'tree' }],
  });
  assert.equal(res.plan.planId, 'p_b');
  assert.ok('responseFormat' in seenConfigs[0]);
  assert.equal(seenConfigs[1].responseMimeType, 'application/json');
  assert.deepEqual(seenConfigs[1].responseJsonSchema, BUILD_PLAN_SCHEMA);
  assert.deepEqual(seenConfigs[2].responseJsonSchema, SIMPLIFIED_BUILD_PLAN_SCHEMA);
  assert.equal(client.getSchemaMode(DEFAULT_PLAN_MODEL), 'mode_b');

  // Verify generationConfig helper modes
  assert.equal(buildGenerationConfig({ schemaMode: 'plain_json', schema: ASSET_CLASSIFY_SCHEMA }).responseJsonSchema, undefined);
});

test('Gemini REST client handles SAFETY block, MAX_TOKENS, 429 Retry-After backoff, and listModels pagination', async () => {
  const storage = createMemoryStorage();
  const waits = [];
  let attempt = 0;

  const client = new AIWorldBuilderClient({
    storage,
    sleepFn: async (ms) => waits.push(ms),
    randomFn: () => 0.5,
    fetchImpl: async (url) => {
      if (url.includes('/models?pageToken=p2')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/imagen-3.0', displayName: 'Imagen', supportedGenerationMethods: ['generateContent'] },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/text-embedding-004', displayName: 'Embed', supportedGenerationMethods: ['embedContent'] },
            ],
            nextPageToken: 'p2',
          }),
          { status: 200 }
        );
      }

      attempt += 1;
      if (attempt <= 2) {
        return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), {
          status: 429,
          headers: { 'Retry-After': '1' },
        });
      }
      if (attempt === 3) {
        return makeGeminiOkResponse('{"planId":"p_ok","summary":"OK","seed":1,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}');
      }
      if (attempt === 4) {
        return new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 });
      }
      return makeGeminiOkResponse('{"planId":"cut', { finishReason: 'MAX_TOKENS' });
    },
  });
  client.setApiKey('AIzaSyRetryTestKey123456');

  const models = await client.listModels();
  assert.deepEqual(models.map((m) => m.id), ['gemini-2.5-flash', 'gemini-2.5-pro']);

  const ok = await client.generatePlan({ prompt: 'retry', assetCatalog: [{ assetId: 'asset_tree_001' }] });
  assert.equal(ok.plan.planId, 'p_ok');
  assert.deepEqual(waits, [1000, 1000]);

  await assert.rejects(
    () => client.generatePlan({ prompt: 'unsafe', assetCatalog: [{ assetId: 'asset_tree_001' }] }),
    /Bị bộ lọc an toàn chặn/
  );

  await assert.rejects(
    () => client.generatePlan({ prompt: 'long', assetCatalog: [{ assetId: 'asset_tree_001' }] }),
    (err) => err.code === 'MAX_TOKENS_TRUNCATED'
  );
});

test('Vision classifyAsset enforces max 4 images, <=1024px, sequential queue delay, 3-error pause, and hash cache', async () => {
  const storage = createMemoryStorage();
  const waits = [];
  let visionFetchCount = 0;

  const client = new AIWorldBuilderClient({
    storage,
    sleepFn: async (ms) => waits.push(ms),
    fetchImpl: async (_url, init) => {
      visionFetchCount += 1;
      const body = JSON.parse(init.body);
      const imgParts = body.contents[0].parts.filter((p) => Boolean(p.inlineData));
      assert.ok(imgParts.length <= 4);
      if (body.contents[0].parts[0].text.includes('fail_me')) {
        return new Response(JSON.stringify({ error: { message: 'Server busy' } }), { status: 500 });
      }
      return makeGeminiOkResponse('{"category":"tree","tags":["tree","pine"],"placement":"ground","recommendedScale":1.0}');
    },
  });
  client.setApiKey('AIzaSyVisionTestKey123456');
  client.updateSettings({ visionDelayMs: 4000 });

  const sixImages = Array.from({ length: 6 }, (_, i) => ({
    mimeType: 'image/jpeg',
    data: `ZmFrZUltYWdl${i}`,
    width: 1024,
    height: 1024,
  }));
  const prep = await prepareVisionImages(sixImages);
  assert.equal(prep.length, 4);

  const first = await client.classifyAsset({ assetId: 'a1', name: 'pine', images: sixImages });
  assert.equal(first.analysis.category, 'tree');
  assert.equal(visionFetchCount, 1);

  // Cache hit -> no extra fetch
  const cached = await client.classifyAsset({ assetId: 'a1', name: 'pine', images: sixImages });
  assert.equal(cached.analysis.category, 'tree');
  assert.equal(visionFetchCount, 1);

  // Second distinct asset hits queue interval
  await client.classifyAsset({ assetId: 'a2', name: 'oak', images: [sixImages[0]] });
  assert.equal(visionFetchCount, 2);
  assert.ok(waits.some((w) => w > 0 && w <= 4000));

  // 3 consecutive errors pause the queue
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(() =>
      client.classifyAsset({ assetId: `fail_me_${i}`, name: `fail_me_${i}`, images: [sixImages[0]], maxRetries: 0 })
    );
  }
  assert.equal(client.visionQueuePaused, true);
  await assert.rejects(
    () => client.classifyAsset({ assetId: 'a3', name: 'after_pause', images: [sixImages[0]] }),
    (err) => err.code === 'VISION_QUEUE_PAUSED'
  );
  client.resumeVisionQueue();
  assert.equal(client.visionQueuePaused, false);
});

