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
import { analyzeAssetMetadata } from './assetAnalyzer.js';
import { MAX_PLAN_OPS, MAX_APPLY_OBJECTS, validateBuildPlan } from './buildPlan.js';
import { expandBuildPlan } from './scatter.js';
import {
  AIWorldBuilderClient,
  DEFAULT_PLAN_MODEL,
  FALLBACK_MODEL_CHAIN,
  GEMINI_API_BASE,
  HYDROGEN_MODEL_ID,
  REPAIR_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
  WORLD_BLUEPRINT_SYSTEM_PROMPT,
  assertAllowedModel,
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

test('AI Builder does not receive imported PNG/Cubemap textures as placement assets', () => {
  const catalog = buildAssetCatalogForLLM([
    { assetId: 'model_tree', name: 'tree_001', type: 'model', path: 'models/tree.glb' },
    { assetId: 'texture_cubemap', name: 'Cubemap_Sky.png', type: 'texture', usage: 'Cubemap', path: 'asset://sha256/abc123' },
  ]);
  assert.deepEqual(catalog.map((asset) => asset.assetId), ['model_tree']);
  assert.equal(catalog.some((asset) => asset.type === 'texture' || asset.name.includes('Cubemap')), false);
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
  assert.equal(requests[0].body.systemInstruction.parts[0].text, SYSTEM_PROMPT);
  assert.match(requests[0].body.systemInstruction.parts[0].text, /ART DIRECTION SKILL/);
  assert.match(requests[0].body.systemInstruction.parts[0].text, /stylized storybook fantasy adventure/);
  assert.match(requests[0].body.contents[0].parts[0].text, /artDirectionProfile/);
  assert.equal(DEFAULT_PLAN_MODEL, HYDROGEN_MODEL_ID);
  assert.equal(requests[0].body.generationConfig.temperature, undefined);
  assert.equal(requests[0].body.generationConfig.maxOutputTokens, undefined);
  assert.equal(
    requests[0].body.contents[0].parts.some((p) => Boolean(p.inlineData)),
    false
  );
  assert.equal(client.stats.promptTokens, 200);
  assert.equal(client.stats.candidateTokens, 90);
});

test('AI Builder carries art direction into per-Cell Build Plan requests', async () => {
  let requestBody;
  const client = new AIWorldBuilderClient({
    sleepFn: async () => {},
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return makeGeminiOkResponse('{"planId":"p_cell","summary":"Cell plan","seed":45,"target":{"mode":"add_to_area"},"ops":[]}');
    },
  });
  client.setApiKey('AIzaSyCellArtDirectionTest123456');

  await client.generatePlan({
    prompt: 'Build a forest clearing',
    mode: 'add_to_area',
    seed: 45,
    targetBounds: { min: [-128, 0, -128], max: [128, 128, 128] },
    blueprintCell: { cellKey: '0,0', biome: 'forest', neighbors: { north: 'forest' } },
    assetCatalog: [{ assetId: 'asset_tree_001', name: 'tree' }],
  });

  assert.equal(requestBody.systemInstruction.parts[0].text, SYSTEM_PROMPT);
  assert.match(requestBody.contents[0].parts[0].text, /generate_blueprint_cell/);
  assert.match(requestBody.contents[0].parts[0].text, /stylized storybook fantasy adventure/);
  assert.match(requestBody.contents[0].parts[0].text, /userStyleOverridesDefault/);
});

test('AI repair requests retain the project art direction while fixing a plan', async () => {
  let requestBody;
  const client = new AIWorldBuilderClient({
    sleepFn: async () => {},
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return makeGeminiOkResponse('{"planId":"p_repaired","summary":"Repaired village","seed":12,"target":{"mode":"add_to_zone"},"ops":[]}');
    },
  });
  client.setApiKey('AIzaSyRepairArtDirectionTest123456');

  await client.repairPlan({
    prompt: 'A small village',
    mode: 'add_to_zone',
    seed: 12,
    assetCatalog: [{ assetId: 'asset_house_001', name: 'house' }],
  }, ['The previous plan was invalid.']);

  assert.equal(requestBody.systemInstruction.parts[0].text, REPAIR_SYSTEM_PROMPT);
  assert.match(requestBody.systemInstruction.parts[0].text, /ART DIRECTION SKILL/);
  assert.match(requestBody.contents[0].parts[0].text, /A small village/);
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
  assert.deepEqual(models.map((m) => m.id), ['gemini-2.5-flash']);

  client.enableFallbackChain = false;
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

test('Free-only guard blocks paid models before fetch and Hydrogen falls back on 503', async () => {
  const storage = createMemoryStorage();
  const calledUrls = [];
  const client = new AIWorldBuilderClient({
    storage,
    sleepFn: async () => {},
    fetchImpl: async (url) => {
      calledUrls.push(url);
      if (url.includes(`models/${HYDROGEN_MODEL_ID}:generateContent`)) {
        return new Response(JSON.stringify({ error: { message: 'Overloaded' } }), { status: 503 });
      }
      return makeGeminiOkResponse(
        '{"planId":"p_fb","summary":"Fallback OK","seed":9,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}'
      );
    },
  });
  client.setApiKey('AIzaSyFreeGuardTest123');

  assert.throws(() => assertAllowedModel('gemini-2.5-pro'), (err) => err.code === 'DISALLOWED_MODEL');
  await assert.rejects(
    () =>
      client.generatePlan({
        model: 'gemini-2.5-pro',
        prompt: 'blocked',
        assetCatalog: [{ assetId: 'asset_tree_001' }],
      }),
    (err) => err.code === 'DISALLOWED_MODEL'
  );
  assert.equal(calledUrls.length, 0);

  const res = await client.generatePlan({
    prompt: 'fallback on 503',
    assetCatalog: [{ assetId: 'asset_tree_001' }],
    maxRetries: 0,
  });
  assert.equal(res.plan.planId, 'p_fb');
  assert.equal(res.model, FALLBACK_MODEL_CHAIN[1]);
  assert.equal(calledUrls.length, 2);

  client.dailyLimit = 2;
  await assert.rejects(
    () => client.generatePlan({ prompt: 'quota', assetCatalog: [{ assetId: 'asset_tree_001' }] }),
    (err) => err.code === 'FREE_QUOTA_REACHED'
  );
});

test('Tolerant validator normalizes avoid region aliases, keeps valid ops with warnings, and expands/applies modular_building', () => {
  const { ws, cm } = createSeededState();
  ws._insertAsset(normalizeAssetCatalog({ assetId: 'asset_wall_001', name: 'Wall_Brick', path: 'virtual://starter/wall.glb', size: [2, 3, 0.4] }));
  ws._insertAsset(normalizeAssetCatalog({ assetId: 'asset_door_001', name: 'Door_Oak', path: 'virtual://starter/door.glb', size: [2, 3, 0.4] }));
  ws._insertAsset(normalizeAssetCatalog({ assetId: 'asset_roof_001', name: 'Roof_Tile', path: 'virtual://starter/roof.glb', size: [2, 0.8, 2] }));

  const tolerantRes = validateBuildPlan(
    {
      planId: 'plan_tolerant_1',
      seed: 33,
      ops: [
        {
          op: 'scatter',
          assetId: 'asset_tree_001',
          region: { type: 'box', center: [0, 0], size: [30, 30] },
          count: 10,
          avoid: [
            { type: 'sphere', center: [0, 0], radius: 4 },
            { type: 'polygon_invalid_xyz', points: [] },
          ],
        },
        { op: 'place', assetId: 'asset_missing_999', position: [1, 0, 1] },
      ],
    },
    { worldState: ws }
  );

  assert.equal(tolerantRes.valid, true);
  assert.equal(tolerantRes.validOps.length, 1);
  assert.equal(tolerantRes.validOps[0].region.type, 'rect');
  assert.equal(tolerantRes.validOps[0].avoid.length, 1);
  assert.equal(tolerantRes.validOps[0].avoid[0].type, 'circle');
  assert.ok(tolerantRes.warnings.length >= 2);
  assert.equal(tolerantRes.skippedOps.length, 1);

  const modExpanded = expandBuildPlan(
    {
      planId: 'plan_mod_1',
      seed: 44,
      target: { mode: 'new_zone', zoneName: 'ModVillage', bounds: { min: [-30, 0, -30], max: [30, 30, 30] } },
      ops: [
        {
          op: 'modular_building',
          name: 'Cottage_01',
          origin: [0, 0, 0],
          cols: 2,
          depthCols: 2,
          floors: 1,
          rotationY: 0,
          parts: { wall: 'asset_wall_001', door: 'asset_door_001', roof: 'asset_roof_001' },
        },
      ],
    },
    { worldState: ws }
  );

  assert.equal(modExpanded.ok, true);
  assert.equal(modExpanded.stats.buildingCount, 1);
  const bldgPreview = modExpanded.objects.find((o) => o.type === 'building');
  assert.ok(bldgPreview);
  const childPreviews = modExpanded.objects.filter((o) => o.parentTempId === bldgPreview.tempId);
  assert.ok(childPreviews.length >= 12);

  const applied = cm.execute(
    new ApplyBuildPlanCommand({
      expandedPlan: modExpanded,
      prompt: 'Build modular cottage',
      mode: 'new_zone',
    })
  );
  const bldgState = ws.getObjects().find((o) => o.type === 'building' && o.name === 'Cottage_01');
  assert.ok(bldgState);
  const childrenInState = ws.getObjects().filter((o) => o.parentId === bldgState.objectId);
  assert.equal(childrenInState.length, childPreviews.length);
  assert.equal(validateWorld(ws.serializeWorld()).valid, true);

  cm.undo();
  assert.equal(ws.hasObject(bldgState.objectId), false);
  cm.redo();
  assert.equal(ws.getObjects().some((o) => o.objectId === applied.createdObjectIds[0]), true);
});

test('Asset Analyzer extracts role/style/module/materials and set_material op creates/assigns Material with 1-Undo', () => {
  const { ws, cm } = createSeededState();
  const wallRaw = {
    assetId: 'asset_brick_wall_01',
    name: 'Exterior_Brick_Wall',
    path: 'virtual://kit/brick_wall.glb',
    size: [2, 3, 0.4],
  };
  const analyzed = analyzeAssetMetadata(wallRaw, {
    meshNames: ['WallMesh'],
    materialInfos: [{ name: 'Brick_Red', color: '#b45309', roughness: 0.8, metalness: 0.05 }],
  });
  assert.equal(analyzed.role, 'wall');
  assert.equal(analyzed.style, 'brick');
  assert.deepEqual(analyzed.module, { width: 2, height: 3, depth: 0.4 });
  assert.equal(analyzed.pivot, 'bottom_center');
  assert.equal(analyzed.facing, '+Z');
  assert.equal(analyzed.materials[0].name, 'Brick_Red');

  ws._insertAsset(normalizeAssetCatalog({ ...wallRaw, ...analyzed }));
  const llmCat = buildAssetCatalogForLLM(ws.getAssets());
  const wallLlm = llmCat.find((a) => a.assetId === 'asset_brick_wall_01');
  assert.equal('path' in wallLlm, false);
  assert.equal(wallLlm.role, 'wall');
  assert.equal(wallLlm.materials[0].color, '#b45309');

  const matPlan = expandBuildPlan(
    {
      planId: 'plan_mat_1',
      seed: 88,
      target: { mode: 'new_zone', zoneName: 'MatZone' },
      ops: [
        {
          op: 'modular_building',
          name: 'Brick_Tower',
          origin: [0, 0, 0],
          cols: 1,
          depthCols: 1,
          floors: 1,
          parts: { wall: 'asset_brick_wall_01', roof: 'asset_rock_001' },
        },
        {
          op: 'set_material',
          name: 'Mossy_Brick',
          color: '#65a30d',
          roughness: 0.85,
          metalness: 0.05,
          role: 'wall',
          targetName: 'Brick_Tower',
        },
      ],
    },
    { worldState: ws }
  );
  assert.equal(matPlan.ok, true);
  assert.equal(matPlan.stats.materialOpCount, 1);

  const summary = cm.execute(
    new ApplyBuildPlanCommand({
      expandedPlan: matPlan,
      prompt: 'Brick tower with mossy walls',
      mode: 'new_zone',
    })
  );
  assert.equal(summary.createdMaterialIds.length, 1);
  assert.equal(summary.assignedMaterialCount, 4);
  const newMatId = summary.createdMaterialIds[0];
  const wallObjs = ws.getObjects().filter((o) => o.assetId === 'asset_brick_wall_01');
  assert.ok(wallObjs.every((o) => o.materialRef === newMatId));
  const roofObjs = ws.getObjects().filter((o) => o.assetId === 'asset_rock_001');
  assert.ok(roofObjs.every((o) => o.materialRef === null));
  assert.equal(validateWorld(ws.serializeWorld()).valid, true);

  cm.undo();
  assert.equal(ws.hasMaterial(newMatId), false);
});

test('404 triggers live free-model discovery fallback and masks AQ. keys without falling back to paid models', async () => {
  const storage = createMemoryStorage();
  const calledModels = [];
  const fakeAqKey = 'AQ.TestSecretToken_1234567890_PMFw';
  assert.equal(sanitizeSecretText(`Err ${fakeAqKey}`), 'Err AQ.T****…PMFw');

  const client = new AIWorldBuilderClient({
    storage,
    sleepFn: async () => {},
    fetchImpl: async (url) => {
      if (url.includes('/models?')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-2.5-pro', displayName: 'Pro Paid', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-flash-latest', displayName: 'Gemini Flash Latest', supportedGenerationMethods: ['generateContent'] },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-2.5-pro', displayName: 'Pro Paid', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-flash-latest', displayName: 'Gemini Flash Latest', supportedGenerationMethods: ['generateContent'] },
            ],
          }),
          { status: 200 }
        );
      }
      const match = url.match(/\/models\/([^:]+):generateContent/);
      const modelId = decodeURIComponent(match?.[1] || '');
      calledModels.push(modelId);
      if (modelId === 'gemini-flash-latest') {
        return makeGeminiOkResponse(
          '{"planId":"p_live_disc","summary":"Live fallback OK","seed":12,"target":{"mode":"new_zone"},"ops":[{"op":"place","assetId":"asset_tree_001","position":[0,0,0]}]}'
        );
      }
      return new Response(JSON.stringify({ error: { message: `Model ${modelId} not found` } }), { status: 404 });
    },
  });
  client.setApiKey(fakeAqKey, { remember: false });

  const res = await client.generatePlan({
    prompt: 'discover live free model after 404',
    assetCatalog: [{ assetId: 'asset_tree_001' }],
    maxRetries: 0,
  });

  assert.equal(res.model, 'gemini-flash-latest');
  assert.equal(res.plan.planId, 'p_live_disc');
  assert.deepEqual(calledModels, [HYDROGEN_MODEL_ID, 'gemini-flash-latest']);
  assert.equal(calledModels.includes('gemini-2.5-pro'), false);
});


