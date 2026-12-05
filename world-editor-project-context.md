# World Editor Project Context

## Current project

WorldStories is a browser based Three.js world editor. `WorldState` in
`world-editor/state.js` is the data source for the editor, viewport, commands,
undo/redo, and project serialization. AI Builder proposes plans; the app
validates and applies them.

## Existing world format

- The application payload currently uses `version: 4` for its application
  model. Phase 9 adds an independent `schemaVersion` field.
- Zone worlds use `schemaVersion: 1`. Files without `schemaVersion` are treated
  as Zone schema v1 for migration inspection.
- A Zone is an axis aligned `bounds` box. Objects, lights, spawn points,
  triggers, and legacy terrain records refer to a `zoneId`.
- Object transforms are stored as JavaScript numbers in world units. The
  current validator requires parent and child objects to use the same Zone.
- Procedural terrain may be stored as generated Objects; legacy heightmap
  terrain is stored in the `terrains` collection.

## Existing persistence

- `world-editor/storage.js` exports a portable `world.json` manifest and stores
  project snapshots, autosaves, checkpoints, crash recovery data, and v2 Cell
  payloads in IndexedDB database `world-editor-project-db`.
- The project database uses `projects`, `projectCells`, `checkpoints`, and
  `sessionMeta` stores. V2 manifest records point to immutable, checksummed
  Cell payloads; saves reuse unchanged Cells and prune unreferenced payloads.
  Atomic Save stages a temporary project record before committing the main
  slot.
- Existing manifest checksums for Zone schema v1 retain their prior canonical
  shape; adding the explicit v1 schema marker does not invalidate old files.

## Phase 9 target

Move from Zone ownership to continuous world coordinates partitioned into
Cells, with overlapping semantic Regions, Layers, spatial indexes, streaming,
floating origin, tiled terrain, instance groups, per Cell persistence, and
world scale AI planning. Small worlds must keep their current one Cell
workflow. Migration must preserve source projects and user data.

The target schema is `schemaVersion: 2`. Migration starts from a confirmed
backup and read only dry-run; imported v1 files offer migration or opening in
legacy Zone mode. Migration creates a separate v2 payload and never edits the
source file.

## Current Phase 9 implementation status

- `world-editor/migration.js` reports Zone/Object counts, projected Cell keys,
  Objects outside Zones, overlapping Zone pairs, oversized terrain, and broken
  references without mutating input data. It converts v1 data into a distinct
  v2 snapshot with `legacyZones`, Regions, Layers, derived `cellKey`, and a
  Cell index while preserving object IDs and transforms.
- `world-editor/storage.js` can save a confirmed migration backup in its own
  IndexedDB project slot, verify its checksum, read/delete it, and provide a
  `.json` download helper. Backup creation fails closed if IndexedDB is absent
  or the caller has not explicitly confirmed.
- `world-editor/fixtures/zone-world-v1.json` is the representative legacy
  fixture used by dry-run tests.
- Schema v2 is active in `WorldState`: Region membership is derived by spatial
  queries, Layer visibility and lock state are persisted, Cell keys follow
  object position, and an incremental spatial hash supports AABB/radius/ray/
  nearest queries and indexed text search.
- The v2 Outliner groups by Layer, Region, Cell, or flat list and virtualizes
  rows. The AI Builder supports Add/Replace Area targets for selected objects,
  Regions, camera radius, and world bounds. Replace Area deletes only AI
  generated content in that area. Region polygon drawing, overlap priority,
  and safe deletion are available in the editor.
- Phase 2 defaults confirmed by the user: 4 km x 4 km world, 256 m Cells,
  2-Cell load radius, 2 million foliage instances, 20,000 manual Objects, and a
  4 ms/frame streaming budget.
- `world-editor/streaming.js` provides Cell scheduling with hysteresis,
  selection pins, a one-Cell compatibility mode, a memory cap, and floating
  origin calculations. The viewport shifts render roots and maps camera,
  picking, and edits between render and world coordinates. The World Map shows
  loaded/dirty Cells, Regions, object points, camera position, FPS, and an
  estimated memory use.
- `world-editor/storage.js` saves v2 Objects by Cell, verifies Cell checksums,
  reuses clean Cell records for save/autosave/checkpoint, and exports/imports a
  checksummed stored ZIP archive.
- Tiled terrain is available in Open World projects. Height sampling is
  world-space and deterministic, adjacent tiles share edge heights/normals,
  LOD uses a skirt, and brush edits spanning Tiles share one Undo command.
  Legacy heightmap Terrain stays in place until the backed-up
  Convert Terrain to Tiles action is run.
- Foliage Instance Groups now have packed transforms and IDs, per-Cell storage,
  layer-aware Outliner rows, InstancedMesh rendering and picking, Cell/layer/
  draw-distance culling, tint and wind support, and a world-space brush. Paint,
  erase, AI scatter, Promote/Demote, provenance, and undo/redo use group-aware
  commands. Matrix generation runs in a Web Worker using transferable
  1,024-instance chunks. Newly built foliage stays hidden until its render batch
  finishes, avoiding a render stall while other groups are still streaming.
- Phase 5 adds `WorldBlueprint` macro biome grids, bounded settlements, clipped
  road/river polylines, derived Regions, and a shared world terrain tile set.
  The offline sample and structured AI blueprint path share validation. A
  deterministic per-Cell queue sends only local biome, neighbor, route, and
  seed context to each Build Plan; apply commits at most four Cells and 2,000
  Objects in one undoable transaction. Cancel leaves uncommitted work unapplied.
- Phase 6 regression is complete. The browser Self-Test now migrates the
  representative v1 fixture, checks exact Object count/IDs/assets/transforms,
  exercises Cell rehoming with Undo/Redo, and verifies no live Gemini/AI Studio
  request was sent. The Self-Test harness awaits the same UI runner Promise so
  completion is deterministic instead of relying on browser polling.
- AI Builder's Gemini path now includes a runtime Art Direction skill adapted
  from the installed Three.js scene, geometry, material, lighting, object,
  loader, texture, and renderer skills. It covers WorldBlueprint, per-Cell and
  regular Build Plans, refinements, and repairs. The default is stylized
  storybook fantasy; a style explicitly named by the user takes precedence.
  The runtime guidance is curated for the app's JSON operations rather than
  copying the coding-oriented skill files verbatim.

## Verification

Final Phase 9 verification: `npm test` (83/83), `npm run lint`,
`npm run build`, `npm run test:selftest` (156/156 Self-Test cases; both
Playwright browser tests passed), and `git diff --check`. The browser test
asserted zero Gemini/AI Studio requests. The migrated fixture retained all 3
Object IDs, asset IDs, and transforms; its source snapshot remained unchanged,
and the migrated world passed validation and Cell edit Undo/Redo. The P5
offline blueprint applied four Cells / 364 Objects in one undoable batch. The
200,000-instance stress case stayed within the configured 4 ms build-frame
budget. The production build passes with the existing large-bundle advisory.
No user project was migrated or overwritten; only the checked-in v1 fixture
was used for migration verification.
