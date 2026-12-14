# BỘ TEST CASE MASTER — KIỂM THỬ TOÀN BỘ CHỨC NĂNG T-BEAT STUDIO

Tài liệu tổng hợp toàn bộ **Test Case kiểm thử hồi quy tự động (Full-Feature Regression)** cho **T-BEAT STUDIO (World Editor, Open World, Importers/PBR, AI World Builder & Phase 7B Day/Night Cycle)**. Toàn bộ suite chạy **100% offline** (không gọi mạng Gemini/AI Studio thật).

---

## 1. Bộ Test Case Full-Feature Regression (`tests/browser/full-feature-regression.spec.js`)

| Mã TC | Suite | Nhóm chức năng | Kịch bản kiểm thử | Kết quả mong đợi |
| :--- | :--- | :--- | :--- | :--- |
| **FULL-01** | Suite A | **Zone Lifecycle** | Tạo Zone (`#btn-add-zone`), Sửa tên/Bounds (`#btn-edit-zone` → `Forest_North`), Nhân bản (`#btn-dup-zone`), Xóa (`#btn-del-zone`), rồi `Undo` / `Redo`. | Số Zone tăng/giảm đúng qua từng bước; `#status-zone-name` cập nhật; Undo/Redo khôi phục nguyên trạng Zone; 0 lỗi console/HTTP. |
| **FULL-02** | Suite A | **Quick Add & Terrain Sculpt Brush** | Dùng `#btn-quick-add` tạo `Ground`, `Terrain (Procedural)`, `Building`, `Point Light`, `Player Spawn`, `Trigger Volume`, `Terrain Heightmap`; bật `Modes -> Landscape (Terrain Sculpt)`, đổi brush sang `lower`, rồi chuyển về `Select & Transform`. | Tất cả procedural object & World Entity được tạo đúng; `#terrain-brush-bar` hiện khi bật sculpt, cập nhật mode `lower`, và ẩn sạch khi trở về `Select & Transform`. |
| **FULL-03** | Suite A | **Viewport Controls & Transform Lock** | Đặt object, chuyển `Q/W/E/R`, đổi Gizmo Space, bật Grid/Rot/Scale Snap + step, đổi Camera `Top (Ortho)` ↔ `Perspective`, đổi Shading `Wireframe`/`Unlit`/`Lit`, bật Collision Wireframes, Game View, Focus, và `#btn-inspector-lock`. | Trạng thái snap/camera/shading/collision/gameView cập nhật chính xác xuống Three.js Viewport; Transform Lock vô hiệu hóa ô nhập Position và mở lại khi unlock. |
| **FULL-04** | Suite B | **Menus, Material/Prefab/Array Modals** | `Select -> Select All / Invert Selection`; `Object -> Group / Ungroup / Snap to Floor`; `Tools -> Material Manager` (tạo material, lưu PBR, gán); `Tools -> Prefab Manager` (tạo từ selection & đặt instance); `Tools -> Array Placement` (tạo 4 object & Undo). | Hierarchy đếm đúng sau Group/Ungroup/Prefab/Array; `Snap to Floor` đưa `Y = 0`; `materialRef` gắn vào object; 1 lần Undo thu hồi toàn bộ Array. |
| **FULL-05** | Suite B | **Content Browser & Drawer** | Tìm kiếm `#asset-search`, lọc `#asset-type-filter` (`glb`/`all`), sắp xếp `A–Z`, đổi Tile ↔ List View, chỉnh `#cb-thumb-size-slider = 120px`, mở `#btn-content-drawer` rồi neo lại Dock (`#btn-drawer-dock`). | Danh sách Asset lọc đúng; `#asset-list` chuyển class `list-mode`; `#cb-thumb-size-label = 120px`; `#panel-assets` di chuyển mượt giữa Bottom Dock và Drawer. |
| **FULL-06** | Suite B | **Console CLI, Logs, Validation & Stats** | Gửi lệnh `help`, `stat fps`, lệnh sai qua `#cmd-form`; lọc log theo `Err` và chuỗi `'Viewport Stats'`; bấm Clear Log; chạy Validate World (`#btn-run-game`); mở tab Performance Stats. | Output Log ghi/lọc/xóa đúng; `stat fps` bật `#viewport-hud`; `#problems-badge = 0`; `#perf-stats` hiển thị số liệu render. |
| **FULL-07** | Suite B | **Checkpoints & `world.json` Save** | Mở `File -> Checkpoints...`, tạo Checkpoint `Before_Modify`, thêm 2 object mới, khôi phục Checkpoint, bấm `#btn-save` và kiểm tra `serializeWorld()` + `validateWorld()`. | Số object quay về đúng lúc lưu Checkpoint; `#toolbar-save-badge = Saved`; schema `world.json` hợp lệ. |
| **FULL-08** | Suite C | **Open World v2, Map, Layer, Region, Tiles & Floating Origin** | Chuyển World sang Schema v2 (`migrateZoneWorldToV2`), tạo Layer qua `#btn-add-layer`, tạo `Region` (`mountains`), bật `Create World Terrain Tiles`, mở `#btn-world-map`, dời camera `[3200, 120, -2400]` gọi `_updateFloatingOrigin()`. | Layer/Region/TerrainTileset hoạt động đúng; `#world-map-canvas` & `#world-map-status` hiển thị; `renderOrigin` rebase > 500m nhưng giữ nguyên tọa độ thế giới của camera. |
| **FULL-09** | Suite D | **AI Builder & Smart Generate (Mock)** | Mở AI Builder, chuyển `Mock (Offline)`, bật `Water` + `Paths` + `Shapes`, chạy `Sample` → `Apply` → `Undo` → `Redo` → `Delete Plan Objects`. | Sinh object & AI Plan history; 1 lần Undo/Redo đảo ngược hoặc khôi phục nguyên batch; `Delete Plan Objects` xóa sạch. |
| **FULL-10** | Suite D | **Phase 7B Day/Night Cycle & Scene/Night Lights** | Mở `#btn-open-lighting-time`, nâng cấp Stylized Day/Night, nhảy `18:00`, bấm `Save Hour` + `Undo`, bật Lock, duyệt tab `Curves/Variables/Bindings`, tạo 3 Point Light bật `Cast Shadow` và bật `Night Light` binding. | Preview không làm bẩn Undo; `Save Hour` Undo được; cảnh báo `#we-light-shadow-warn` hiện khi >2 đèn shadow; badge `Night` gắn đúng. |

---

## 2. Các bộ kiểm thử trình duyệt chuyên sâu khác (`tests/browser/*.spec.js`)

| Tệp kiểm thử | Mã TC chính | Nội dung bao phủ |
| :--- | :--- | :--- |
| `tests/browser/header-menus.spec.js` | **TC-HDR-01 .. TC-HDR-06** | 7 menu Header (`File`, `Edit`, `Window`, `Tools`, `Select`, `Object`, `Help`), đóng bằng Esc/Outside Click, Hover switching, Keyboard Nav (`Alt+F/H`, Arrow, Enter), Viewport compact `1024×720` & mobile `390×844` không bị cắt popup. |
| `tests/browser/handoff-e2e.spec.js` | **E2E-UI-01, E2E-AI-01/02, E2E-OUT-01, E2E-ENV-01, E2E-IO-01, E2E-RESP-01** | Icon-only toolbar & tooltip ~200ms, AI Builder Mock + WorldBlueprint Batch (4 Cells), Outliner/Details/Look-Dev presets, API Key masking & từ chối `.glb` hỏng, Responsive Desktop/Mobile. |
| `tests/browser/fixpack-e2e.spec.js` | **SEL-12, ZF-13** | Multi-select (`Click`, `Shift+Click`, `Ctrl+Click`, `Ctrl+A` theo filter), Multi-Drag/Drop giữ nguyên World Transform, Details Multi-Edit Offset Δ, Whole-Zone Tiling 2×2 (128m tiles), Coverage Grid + Auto-Complete, Expansion Banner Fill New Area. |
| `tests/browser/importers-phase10.spec.js` | **IMP-T2-GPU, IMP-M1-EXTRACT, IMP-E1, IMP-S1-GENERAL, IMP-S1-LLM, SKY-8-ARCHIVE** | Áp thiết lập Texture xuống GPU `THREE.Texture`, tách Texture/Material từ `.glb`, PBR Material Editor (Ground/Terrain/Slot), Smart Assign Rule & LLM Mock Plan, Export/Import `.tbeat` / `.zip` kèm binary & Relink Missing Assets. |
| `tests/browser/phase7b-lighting.spec.js` | **Phase 7B E2E** | Mở Lighting & Time từ menu `Window`, nâng cấp scene, Preview Sunset/Night & Play/Pause không dirty, Kelvin preset, Night Binding & Undo/Redo. |
| `tests/browser/viewport-assets.spec.js` | **Viewport Smoke** | Khởi tạo Three.js WebGL Viewport & nạp mô hình Starter GLB mặc định không lỗi. |
| `tests/browser/selftest.spec.js` | **In-App Self-Test (176 cases)** | Chạy toàn bộ 176 test nội bộ: Core State, Commands, Schema/Validation, AI Plan/Smart Generate, Open World Streaming, Terrain Tiles, Floating Origin, Foliage 200k Stress, Audio/Media Importers, Phase 7B `LTD-1..19`. |

---

## 3. Bộ kiểm thử Unit & Regression Node.js (`npm test` — 168 tests: 155 pass, 13 skipped có chủ đích)

- **Core & Bảo mật (`world-editor/handoff-regression.test.mjs`)**: `HANDOFF-UNIT-01..05` (Validation, Transactions, Free-only AI allowlist & key scrubbing, Procedural Environment, ZIP Archive).
- **Phase 7B Lighting (`world-editor/environment/environment7b.test.mjs`)**: `LTD-1..19` (WorldClock, Solar/Moon azimuth/elevation/phase, Curves/LUT, Sky/Sun/ShadowRig, Region blending, Archive & AI Mock).
- **Importers, PBR & Packaging (`world-editor/importers*.test.mjs`, `importers/glbExtract.test.mjs`, `render/*.test.mjs`, `packageArchive.test.mjs`)**: Tách GLB, GPU texture settings, PBR slot mapping, Terrain splat blend, SHA-256 blob dedupe & `.tbeat` archive.
- **AI & Generators (`world-editor/ai/*.test.mjs`)**: `aiBuilder`, `smartGenerate`, `zoneFill`, `smartAssignRules`, `smartAssignLlm`, `worldBlueprint`.
- **Open World & Hierarchy (`world-editor/openWorld.test.mjs`, `streaming.test.mjs`, `spatialIndex.test.mjs`, `terrainTiles.test.mjs`, `regions.test.mjs`, `instanceGroups.test.mjs`, `selectionAndDnd.test.mjs`, `migration.test.mjs`)**: Spatial hash 10k, Cell streaming/hysteresis, Terrain Tile LOD & brush corner, Multi-select/DnD, Migration v1→v2.
- **Nhóm tính năng dự phòng (`world-editor/phase10-unavailable.test.mjs`)**: **13 test case đánh dấu `skip` có chủ đích** cho phần mở rộng chưa phát hành.

---

## 4. Hướng dẫn chạy lại toàn bộ kiểm thử

```bash
# 1. Chạy toàn bộ Unit & Module Tests (Node.js)
npm test

# 2. Chạy toàn bộ Playwright Browser Tests (Full Regression + Self-Test 176 cases + E2E + Menus + Importers + Phase 7B)
npm run test:selftest

# Hoặc chạy riêng bộ Full-Feature Regression:
npx playwright test tests/browser/full-feature-regression.spec.js --reporter=list

# 3. Kiểm tra TypeScript & Build Production
npm run lint
npm run build
```
