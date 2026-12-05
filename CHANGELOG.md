# Changelog

## 2026-12-05 — Phase 9, Phase 0: migration safety foundation

- Added explicit Zone schema v1 metadata while keeping the app's existing
  `version: 4` separate and preserving legacy v1 manifest checksums.
- Added read only Zone migration dry-run reporting projected Cells, Objects
  outside all Zones, overlapping Zones, oversized terrain, and invalid
  references. The report does not mutate its source.
- Added a user-confirmation gate for migration backups. Confirmed backups are
  saved to a dedicated IndexedDB project slot, checksum verified, readable,
  deletable, and available as a `.json` download.
- Added a representative Zone project fixture, Node migration tests, and a
  browser Self-Test for dry-run immutability and backup round-trip.
- Created `world-editor-project-context.md` from the checked-in code because
  the Project Context file referenced by the request was not present in the
  workspace.
- No project world data was migrated or overwritten. Zone → Region/Cell
  conversion and its UI are not part of this phase.

Verification:

- `npm test`: 35 passed, 0 failed.
- `npm run lint`: passed.
- `npm run build`: passed.
- `npm run test:selftest`: 138/138 passed; viewport asset smoke test passed.

## 2026-12-05 — Phase 9, Phase 1: Regions, Cells, Layers, and Target Areas

- Added v2 Region and Layer state, derived Region membership and Cell keys,
  Cell-size-aware spatial indexing, and v2 world validation.
- Added incremental spatial hash queries and text search. The Outliner can group
  by Layer, Region, Cell, or flat list and virtualizes its rendered rows.
- Added Layer creation, visibility toggles, and edit locks; locked Layers block
  object edits and cannot be selected for transform gizmos.
- Added viewport polygon Region drawing, Region overlap priority, and Region
  deletion that preserves world Objects.
- Added AI Builder Add/Replace Area modes for selected-object bounds, Regions,
  camera radius, and world extent. Generated content is clipped to the target;
  Replace Area removes only AI generated Objects in that area.
- Added v1 import migration and legacy-open choice after a verified backup.
- Added Phase 1 Node and browser Self-Tests, including 100,000 Outliner rows.

Verification:

- `npm test`: 48 passed, 0 failed.
- `npm run lint`: passed.
- `npm run build`: passed.
- `npm run test:selftest`: 142/142 passed; viewport asset smoke test passed.
- The 100,000-object browser check rendered no more than 200 Outliner rows and
  found the requested name in under 100 ms.

## 2026-12-05 — Phase 9, Phase 2: Cell streaming and persistence

- Added confirmed 4 km x 4 km world settings, 256 m Cells, a 2-Cell load
  radius, 4 ms streaming budget, 2 million foliage-instance limit, and 20,000
  manual-Object cap.
- Added distance-prioritized Cell scheduling with unload hysteresis, selection
  pins, one-Cell compatibility mode, a configurable memory cap, camera-plane
  adaptation, and floating-origin helpers.
- Integrated viewport Cell visibility and world/render coordinate conversion
  for camera movement, ray picking, selection, and the World Map fly-to action.
- Added the World Map canvas with Cell load/dirty state, Regions, object points,
  camera marker, FPS, and estimated memory display.
- Upgraded IndexedDB to schema version 2 with immutable checksummed per-Cell
  payloads. Save, autosave, and checkpoints reuse unchanged Cells; archive
  import/export validates Cell checksums.
- Added per-Cell stored ZIP export/import and incremental save, streaming,
  floating-origin, World Map, single-Cell, and cross-Cell undo Self-Tests.

Verification:

- `npm test`: 56 passed, 0 failed.
- `npm run lint`: passed.
- `npm run build`: passed (one advisory for the 677.72 kB application chunk).
- `npm run test:selftest`: 148/148 passed; both browser tests passed, including
  the viewport asset smoke test.

## 2026-12-05 — Phase 9, Phase 3: World-space tiled terrain

- Added deterministic world-space Terrain Tile height and normal sampling,
  257-vertex-per-tile mesh data, distance-based LOD levels, and edge skirts.
- Added a cross-Tile brush command. A single stroke updates shared boundary
  samples once and Undo/Redo restores the edited height field.
- Added global terrain height queries for Open World placement and terrain
  snapping while retaining the legacy Terrain path.
- Added a backed-up Convert Terrain to Tiles action with a preview. The source
  Terrain remains available to Undo and no user project is converted on load.
- Added per-Cell terrain edit persistence, ZIP archive entries, validation,
  and browser Self-Tests for seams, brush, save/import, and conversion.
- Fixed empty Cell payload initialization for foliage group records and
  updated the Outliner footer regression assertion for its group counts.

Verification:

- `npm test`: 65 passed, 0 failed.
- `npm run lint`: passed.
- `npm run build`: passed with one bundle-size advisory.
- Browser Self-Test: 152/152 passed; mock AI path used and no live LLM request.

## 2026-12-05 — Phase 9, Phase 4: foliage Instance Groups

- Added viewport InstancedMesh rendering and picking for foliage groups, with
  Cell, Layer, and draw-distance culling, world-space placement, tint, and wind.
- Added a Web Worker for instance-matrix generation. Main-thread mesh setup and
  worker dispatch are spread across frames to keep the configured streaming
  frame budget under load.
- Connected brush paint/erase, AI scatter provenance, Outliner selection,
  instance details, and Promote/Demote commands to packed group data with
  transactional Undo/Redo.
- Made the cross-Cell Undo Self-Test deselect its object before expecting an
  unload, since selected objects intentionally pin their Cell.
- Added a 200,000-instance streaming stress case covering two 100,000-instance
  groups in separate Layers.

Verification:

- `npm test`: 71 passed, 0 failed.
- `npm run lint`: passed.
- `npm run build`: passed with the existing large-bundle advisory.
- `npm run test:selftest`: 154/154 Self-Test cases passed; both Playwright
  browser tests passed. The mock AI path was used; no live LLM request.
- The first stress run measured a 4.90 ms setup peak and failed the 4 ms
  budget. After spreading setup and dispatch across frames, the full stress
  case passed for all 200,000 instances.

## 2026-12-05 — Phase 9, Phase 5: WorldBlueprint and Cell generation queue

- Added bounded WorldBlueprint validation and an offline sample, including a
  macro biome grid, named settlements, road and river routes, and semantic
  Regions. The viewport and World Map show the macro features.
- Applying a blueprint stores it transactionally, derives Regions, and creates
  shared world-space terrain tiles when the world has no terrain yet.
- Added deterministic per-Cell Build Plan context with clipped local routes,
  neighbor biomes, and stable operation seeds. Generation commits no more than
  four Cells or 2,000 Objects in a single Undo/Redo transaction; cancellation
  does not partially apply a batch.
- Added OW-10 browser coverage for offline planning, preview/apply, bounded
  generation, validation, and batch Undo/Redo.
- Follow-up performance fix: worker matrix conversion now receives transferable
  1,024-instance chunks, and completed foliage groups stay hidden until the
  current build queue drains. This prevents a 100,000-instance render from
  stalling the other Cell group during the 200,000-instance stress case.

Verification:

- `npm test`: 80 passed, 0 failed.
- `npm run lint`: passed.
- `npm run build`: passed with the existing large-bundle advisory.
- `npm run test:selftest`: 155/155 Self-Test cases passed; both Playwright
  browser tests passed. The offline blueprint generated 4 Cells / 364 Objects
  in one batch, and the foliage stress completed 200,000 instances within the
  configured 4 ms build-frame budget.

## 2026-12-05 — Phase 9, Phase 6: performance and regression

- Added OW-18 coverage that dry-runs and migrates the checked-in v1 Zone
  fixture, verifies the reported Zone/Object/risk counts, and confirms every
  Object ID, asset ID, and transform survives unchanged. The fixture itself is
  immutable; the migrated world validates and supports Cell rehoming with
  Undo/Redo.
- Updated the Playwright Self-Test harness to await the UI runner directly and
  fail if it sends a request to Gemini or AI Studio. The run uses Mock/offline
  generation and performs no live LLM calls.
- Final regression: all 156 browser Self-Test cases and both Playwright tests
  pass. Unit tests, lint, production build, and whitespace checks pass.
- Confirmed no user project was migrated or overwritten. The migration check
  used only the repository fixture; the original source fixture remains
  byte-for-byte unchanged in memory during the test.

Verification:

- `npm test`: 80 passed, 0 failed.
- `npm run lint`: passed.
- `npm run build`: passed with the existing large-bundle advisory.
- `npm run test:selftest`: 156/156 Self-Test cases and 2/2 browser tests passed;
  zero live Gemini/AI Studio requests.
- `git diff --check`: passed.

## 2026-12-05 — AI Builder: persistent Three.js art direction

- Added a runtime art-direction prompt adapter based on the installed Three.js
  skills for scenes, geometry, materials, lights, objects, loaders, textures,
  and renderers. The rules are tailored to the app's Build Plan and
  WorldBlueprint schemas.
- Apply the guidance to regular and per-Cell Build Plans, macro WorldBlueprint
  generation, refinement, and repair. The default look is stylized storybook
  fantasy; styles explicitly requested by the user override that default.
- Added an AI Builder hint so users can see the active default art direction.
- The generated plan still uses only assets, operations, and procedural
  generators supported by the project. The offline Mock provider remains a
  deterministic sample implementation and does not invoke the language model.
