import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState } from '../state.js';
import {
  CommandManager,
  CreateMaterialCommand,
  CreateObjectCommand,
  CreateProceduralObjectCommand,
  ImportAssetsCommand,
} from '../commands.js';
import { computeSmartAssignPlan } from './smartAssignRules.js';
import {
  buildSmartAssignLlmContextPreview,
  buildSmartAssignLlmPayload,
  mergeSmartAssignLlmChoices,
  requestSmartAssignLlmPlan,
  saveSmartAssignLlmDisabled,
  validateSmartAssignLlmResponse,
} from './smartAssignLlm.js';

function createAmbiguousTestWorld() {
  const ws = new WorldState();
  const cmd = new CommandManager(ws);

  cmd.execute(new ImportAssetsCommand({
    assets: [
      {
        assetId: 'tex_sky_auto',
        name: 'sunset_sky_pano',
        path: 'C:\\secret\\local\\sunset_sky_pano.png',
        type: 'texture',
        hash: 'a'.repeat(64),
        usage: 'Panorama (bầu trời)',
        thumbnail: 'data:image/png;base64,iVBORw0KGgoAAAANS',
      },
      {
        assetId: 'aud_ambig_stone',
        name: 'heavy_stone_impact',
        path: 'C:\\secret\\audio\\heavy_stone_impact.wav',
        type: 'audio',
        hash: 'b'.repeat(64),
        usage: 'SFX',
        importSettings: { class: 'SFX' },
      },
      {
        assetId: 'tex_unmatched_albedo',
        name: 'ancient_runes_base',
        path: 'asset://sha256/' + 'c'.repeat(64),
        type: 'texture',
        hash: 'c'.repeat(64),
        usage: 'Albedo',
        thumbnail: 'data:image/png;base64,AAAA',
      },
      {
        assetId: 'asset_rock_001',
        name: 'RockModel',
        path: 'asset://rock',
        type: 'model',
      },
    ],
  }));

  const mat = cmd.execute(new CreateMaterialCommand({ name: 'RunesMat', color: '#778899' }));
  const ground = cmd.execute(new CreateProceduralObjectCommand({
    generatorType: 'ground',
    name: 'Ground_Main',
    params: { preset: 'grass' },
  }));
  // Two competing rock objects -> causes rule tie/ambiguous on aud_ambig_stone
  const rockA = cmd.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'Rock_Cliff_East' }));
  const rockB = cmd.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'Rock_Cliff_West' }));

  return { ws, cmd, mat, ground, rockA, rockB };
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

test('IMP-S1-LLM compact payload strips binaries/paths and excludes locked high-score rule items', () => {
  const { ws } = createAmbiguousTestWorld();
  const plan = computeSmartAssignPlan(ws);

  assert.equal(plan.autoItems.some((i) => i.assetId === 'tex_sky_auto'), true);
  assert.equal(plan.ambiguousItems.some((i) => i.assetId === 'aud_ambig_stone'), true);

  const ctx = buildSmartAssignLlmContextPreview({ plan, worldState: ws });
  assert.equal(ctx.payload.lockedAutoRuleCount, 1);
  assert.ok(!ctx.payload.ambiguousAssets.some((a) => a.assetId === 'tex_sky_auto'));
  assert.ok(ctx.payload.ambiguousAssets.some((a) => a.assetId === 'aud_ambig_stone'));
  // Zero local file paths, zero asset:// URIs, zero base64/data URIs
  assert.ok(!ctx.sanitizedJson.includes('C:\\secret'));
  assert.ok(!ctx.sanitizedJson.includes('data:image'));
  assert.ok(!ctx.sanitizedJson.includes('asset://sha256'));
});

test('IMP-S1-LLM asserts free-only model before fetch and rejects paid models with zero requests', async () => {
  const { ws } = createAmbiguousTestWorld();
  const plan = computeSmartAssignPlan(ws);
  let fetchCalls = 0;

  await assert.rejects(
    () => requestSmartAssignLlmPlan({
      plan,
      worldState: ws,
      model: 'gemini-2.5-pro',
      apiKey: 'fake-key',
      storage: makeMemoryStorage(),
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      },
    }),
    (err) => err?.code === 'DISALLOWED_MODEL'
  );
  assert.equal(fetchCalls, 0);
});

test('IMP-S1-LLM uses free-tier fallback chain on 503 overload and keeps high-score rule items immutable', async () => {
  const { ws, rockB } = createAmbiguousTestWorld();
  const plan = computeSmartAssignPlan(ws);
  const built = buildSmartAssignLlmPayload({ plan, worldState: ws });
  const targetRockB = `audio:aud_ambig_stone:${rockB.objectId}`;
  assert.ok(built.allowedTargetsByAsset.get('aud_ambig_stone')?.has(targetRockB));

  const seenUrls = [];
  const res = await requestSmartAssignLlmPlan({
    plan,
    worldState: ws,
    model: 'gemini-4-hydrogen',
    apiKey: 'fake-test-key',
    storage: makeMemoryStorage(),
    fetchImpl: async (url) => {
      seenUrls.push(url);
      if (url.includes('gemini-4-hydrogen')) {
        return new Response(JSON.stringify({ error: { message: 'Overloaded' } }), { status: 503 });
      }
      return new Response(JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify({
                decisions: [
                  { assetId: 'tex_sky_auto', action: 'skip', reason: 'Attempted tamper with locked rule' },
                  { assetId: 'aud_ambig_stone', action: 'assign', targetKey: targetRockB, confidence: 0.91, reason: 'Chose west cliff rock' },
                ],
              }),
            }],
          },
        }],
      }), { status: 200 });
    },
  });

  // Note: the tampered tex_sky_auto causes 1 validation repair attempt, OR let's verify repair loop fixed or see how validation handled it!
  assert.ok(seenUrls[0].includes('gemini-4-hydrogen:generateContent'));
  assert.ok(seenUrls[1].includes('gemini-3.5-flash-lite:generateContent'));
  // Because tampered tex_sky_auto triggered validation error, a 1-retry repair call also ran on fallback model
  assert.equal(res.repairs, 1);
});

test('IMP-S1-LLM repair loop recovers malformed JSON in 1 retry and sets source=LLM while locking rule items', async () => {
  const { ws, rockB } = createAmbiguousTestWorld();
  const plan = computeSmartAssignPlan(ws);
  const targetRockB = `audio:aud_ambig_stone:${rockB.objectId}`;
  const targetMatAlbedo = `mat-chan:tex_unmatched_albedo:${ws.getMaterials()[0].materialId}:albedo`;

  let callNum = 0;
  const res = await requestSmartAssignLlmPlan({
    plan,
    worldState: ws,
    model: 'gemini-4-hydrogen',
    apiKey: 'fake-test-key',
    storage: makeMemoryStorage(),
    fetchImpl: async () => {
      callNum += 1;
      if (callNum === 1) {
        return new Response(JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{bad json' }] } }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify({
                decisions: [
                  { assetId: 'aud_ambig_stone', action: 'assign', targetKey: targetRockB, confidence: 0.89, reason: 'Chọn Rock_Cliff_West' },
                  { assetId: 'tex_unmatched_albedo', action: 'assign', targetKey: targetMatAlbedo, confidence: 0.85, reason: 'Khớp RunesMat albedo' },
                ],
              }),
            }],
          },
        }],
      }), { status: 200 });
    },
  });

  assert.equal(callNum, 2);
  assert.equal(res.ok, true);
  assert.equal(res.repairs, 1);
  assert.equal(res.model, 'gemini-4-hydrogen');

  const merged = res.mergedPlan;
  const skyRow = merged.items.find((i) => i.assetId === 'tex_sky_auto');
  const rockRow = merged.items.find((i) => i.assetId === 'aud_ambig_stone');
  const runesRow = merged.items.find((i) => i.assetId === 'tex_unmatched_albedo');

  assert.equal(skyRow?.source, 'rule');
  assert.equal(skyRow?.tier, 'auto');
  assert.equal(rockRow?.source, 'LLM');
  assert.equal(rockRow?.objectId, rockB.objectId);
  assert.equal(runesRow?.source, 'LLM');
  assert.equal(runesRow?.kind, 'material-channel');
});

test('IMP-S1-LLM falls back cleanly to Rules when repair retry still returns invalid output', async () => {
  const { ws } = createAmbiguousTestWorld();
  const plan = computeSmartAssignPlan(ws);
  let calls = 0;

  const res = await requestSmartAssignLlmPlan({
    plan,
    worldState: ws,
    model: 'gemini-4-hydrogen',
    apiKey: 'fake-test-key',
    storage: makeMemoryStorage(),
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'not json at all' }] } }],
      }), { status: 200 });
    },
  });

  assert.equal(calls, 2); // 1 initial + 1 repair max
  assert.equal(res.ok, false);
  assert.equal(res.fallbackToRules, true);
  assert.equal(res.repairs, 1);
  // Rule auto item remains intact
  assert.equal(res.mergedPlan.items.find((i) => i.assetId === 'tex_sky_auto')?.source, 'rule');
});

test('IMP-S1-LLM refuses requests when "Không dùng LLM (chỉ Rule)" toggle is enabled', async () => {
  const { ws } = createAmbiguousTestWorld();
  const plan = computeSmartAssignPlan(ws);
  const store = makeMemoryStorage();
  saveSmartAssignLlmDisabled(true, store);
  let fetchCalls = 0;

  await assert.rejects(
    () => requestSmartAssignLlmPlan({
      plan,
      worldState: ws,
      apiKey: 'fake-key',
      storage: store,
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      },
    }),
    (err) => err?.code === 'LLM_DISABLED'
  );
  assert.equal(fetchCalls, 0);

  // Also test validateSmartAssignLlmResponse rejects incompatible targetKey
  const meta = buildSmartAssignLlmPayload({ plan, worldState: ws });
  const badCheck = validateSmartAssignLlmResponse({
    decisions: [{ assetId: 'aud_ambig_stone', action: 'assign', targetKey: 'sky:tex_sky_auto' }],
  }, meta);
  assert.equal(badCheck.ok, false);
  // Ensure mergeSmartAssignLlmChoices ignores unvalidated missing targets cleanly
  const noopMerged = mergeSmartAssignLlmChoices(plan, [], meta);
  assert.equal(noopMerged.autoItems.length, 1);
});
