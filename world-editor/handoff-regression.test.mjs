import test from 'node:test';
import assert from 'node:assert/strict';

import { WorldState } from './state.js';
import {
  CommandManager,
  CreateObjectCommand,
  ReparentObjectCommand,
  SetEnvironmentCommand,
  UpdateObjectCommand,
  runWorldTransaction,
} from './commands.js';
import { validateWorld } from './validation.js';
import { migrateZoneWorldToV2 } from './migration.js';
import { normalizeAssetCatalog, STARTER_PACK_ASSETS } from './ai/catalog.js';
import {
  AIWorldBuilderClient,
  DEFAULT_PLAN_MODEL,
  assertAllowedModel,
  maskApiKey,
  parsePlanResponse,
  sanitizeSecretText,
} from './ai/llmClient.js';
import { GENERATOR_REGISTRY } from './ai/generators/registry.js';
import { sunDirection } from './render/environment.js';
import {
  exportWorldCellsZip,
  exportWorldProjectZip,
  importWorldCellsZip,
  readStoredZipEntries,
} from './zipArchive.js';

function makeSeededEditor() {
  const ws = new WorldState();
  for (const item of STARTER_PACK_ASSETS) {
    ws._insertAsset(normalizeAssetCatalog(item));
  }
  const cm = new CommandManager(ws);
  return { ws, cm };
}

test('HANDOFF-UNIT-01: WorldState & Commands reject invalid assets, bad scales, and parenting cycles cleanly', () => {
  const { ws, cm } = makeSeededEditor();

  assert.throws(
    () => cm.execute(new CreateObjectCommand({ assetId: 'non_existent_asset_xyz' })),
    /asset/i
  );
  assert.equal(ws.getObjects().length, 0);
  assert.equal(cm.canUndo(), false);

  const parent = cm.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'ParentRock' }));
  const child = cm.execute(new CreateObjectCommand({ assetId: 'asset_grass_001', name: 'ChildGrass' }));

  cm.execute(new ReparentObjectCommand({ objectId: child.objectId, newParentId: parent.objectId }));
  assert.equal(ws.getObject(child.objectId).parentId, parent.objectId);

  // Attempting to reparent parent under its own descendant must throw and preserve existing tree
  assert.throws(
    () => cm.execute(new ReparentObjectCommand({ objectId: parent.objectId, newParentId: child.objectId })),
    /con\/cháu|vòng lặp|cycle/i
  );
  assert.equal(ws.getObject(parent.objectId).parentId, null);

  // Invalid negative/NaN scale must throw and preserve transform
  assert.throws(
    () => cm.execute(new UpdateObjectCommand({
      objectId: parent.objectId,
      patch: { transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [-1, 1, 1] } },
    })),
    /scale|lớn hơn 0/i
  );
  assert.deepEqual(ws.getObject(parent.objectId).transform.scale, [1, 1, 1]);
  assert.equal(validateWorld(ws.serializeWorld()).valid, true);
});

test('HANDOFF-UNIT-02: runWorldTransaction rolls back partial mutations on error and preserves dirty state', () => {
  const { ws, cm } = makeSeededEditor();
  cm.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'InitialRock' }));
  cm.markSaved();
  assert.equal(cm.isDirty, false);

  const beforeSnapshot = JSON.stringify(ws.serializeWorld());
  assert.throws(() => {
    runWorldTransaction(ws, () => {
      ws._insertObject({
        objectId: 'obj_tx_temp',
        name: 'TempRock',
        type: 'object',
        zoneId: ws.getActiveZoneId(),
        assetId: 'asset_rock_001',
        parentId: null,
        visible: true,
        transform: { position: [1, 0, 1], rotation: [0, 0, 0], scale: [1, 1, 1] },
        collision: { enabled: true, type: 'box' },
        materialOverride: null,
        metadata: {},
      });
      throw new Error('Simulated mid-transaction failure');
    });
  }, /Simulated mid-transaction failure/);

  assert.equal(JSON.stringify(ws.serializeWorld()), beforeSnapshot);
  assert.equal(ws.getObject('obj_tx_temp'), null);

  // Branching undo + new command truncates redo stack accurately
  cm.undo();
  assert.equal(ws.getObjects().length, 0);
  assert.equal(cm.canRedo(), true);
  cm.execute(new CreateObjectCommand({ assetId: 'asset_bush_001', name: 'BranchedBush' }));
  assert.equal(cm.canRedo(), false);
  assert.equal(ws.getObjects().length, 1);
  assert.equal(ws.getObjects()[0].name, 'BranchedBush');
});

test('HANDOFF-UNIT-03: LLM security guards reject paid models, scrub secrets, and parse fenced JSON safely', () => {
  assert.equal(assertAllowedModel(DEFAULT_PLAN_MODEL), DEFAULT_PLAN_MODEL);
  assert.throws(() => assertAllowedModel('gemini-2.5-pro'), /miễn phí|paid|allowlist/i);
  assert.throws(() => assertAllowedModel('gpt-4o'), /miễn phí|allowlist/i);

  const fakeSecret = 'AIzaSyTestSecretKey_DoNotLeak_123456';
  const masked = maskApiKey(fakeSecret);
  assert.ok(masked.startsWith('AIza') && masked.endsWith('3456') && !masked.includes('DoNotLeak'));

  const scrubbed = sanitizeSecretText(
    `Request failed for https://generativelanguage.googleapis.com/v1beta?key=${fakeSecret} with key ${fakeSecret}`,
    fakeSecret
  );
  assert.equal(scrubbed.includes(fakeSecret), false);
  assert.ok(scrubbed.includes('***'));

  const fenced = '```json\n{"planId":"p_1","ops":[{"op":"place","assetId":"asset_rock_001","position":[0,0,0]}]}\n```';
  const parsed = parsePlanResponse(fenced);
  assert.equal(parsed.planId, 'p_1');
  assert.equal(parsed.ops.length, 1);
  assert.throws(() => parsePlanResponse('not valid json {oops'), /JSON/i);

  const client = new AIWorldBuilderClient({ provider: 'mock' });
  client.setApiKey(fakeSecret, { remember: false });
  assert.equal(client.hasApiKey(), true);
  assert.equal(JSON.stringify(client.getStatusBadge()).includes(fakeSecret), false);
  client.clearApiKey();
  assert.equal(client.hasApiKey(), false);
});

test('HANDOFF-UNIT-04: Environment generator clamps extremes and sunDirection returns unit vectors', () => {
  const { params } = GENERATOR_REGISTRY.environment.validate({
    timeOfDay: 'dusk',
    sunIntensity: 999,
    ambient: -5,
    fog: { mode: 'exp2', density: 10 },
    sky: { sunElevation: 120, sunAzimuth: 500 },
  });
  assert.ok(params.sunIntensity <= 10);
  assert.ok(params.ambient >= 0);
  assert.ok(params.fog.density <= 0.05);

  for (const [elev, az] of [[0, 0], [45, 90], [90, 180], [-15, 270]]) {
    const dir = sunDirection(elev, az);
    const len = Math.hypot(dir.x, dir.y, dir.z);
    assert.ok(Math.abs(len - 1) < 1e-6, `Expected unit vector for (${elev}, ${az}), got length ${len}`);
  }

  const { ws, cm } = makeSeededEditor();
  cm.execute(new SetEnvironmentCommand({ environment: params }));
  assert.equal(ws.getEnvironment().timeOfDay, 'dusk');
  cm.undo();
  assert.equal(ws.getEnvironment(), null);
  cm.redo();
  assert.equal(ws.getEnvironment().timeOfDay, 'dusk');
});

test('HANDOFF-UNIT-05: ZIP archive round-trip, Open World ZIP export/import, and corrupted ZIP rejection', async () => {
  const { ws, cm } = makeSeededEditor();
  cm.execute(new CreateObjectCommand({ assetId: 'asset_rock_001', name: 'ZipRock' }));

  // Missing physical files in Node environment must fail gracefully with ok: false rather than throwing
  const missingPackage = await exportWorldProjectZip(ws);
  assert.equal(missingPackage.ok, false);
  assert.ok(Array.isArray(missingPackage.errors) && missingPackage.errors.length > 0);

  // Open World ZIP round-trip (deterministic manifest + Cell payloads)
  const migrated = migrateZoneWorldToV2(ws.serializeWorld(), { cellSize: 256, worldSeed: 777 });
  assert.equal(migrated.ok, true);
  ws.replaceWorldData(migrated.data);
  const owZip = await exportWorldCellsZip(ws);
  assert.equal(owZip.ok, true);
  const entries = readStoredZipEntries(owZip.bytes);
  assert.equal(entries.has('manifest.json'), true);
  const imported = await importWorldCellsZip(owZip.bytes);
  assert.equal(imported.ok, true);
  assert.equal(imported.data.objects.some((o) => o.name === 'ZipRock'), true);

  // Corrupted ZIP bytes must be rejected safely
  assert.throws(() => readStoredZipEntries(new Uint8Array([0x50, 0x4b, 0x01, 0x02, 0xff])));
});
