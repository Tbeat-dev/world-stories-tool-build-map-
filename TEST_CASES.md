# BỘ TEST CASE & BÁO CÁO KIỂM THỬ BÀN GIAO — T-BEAT STUDIO

Tài liệu tổng hợp bộ **Test Case kiểm thử tự động & trực quan** cho **T-BEAT STUDIO (World Editor & AI World Builder)** trước khi bàn giao. Toàn bộ bài test chạy **100% offline** (không gọi mạng Gemini/AI Studio thật).

---

## 1. Ma trận Test Case End-to-End trên trình duyệt (`tests/browser/handoff-e2e.spec.js`)

| Mã TC | Nhóm chức năng | Kịch bản kiểm thử | Kết quả mong đợi |
| :--- | :--- | :--- | :--- |
| **E2E-UI-01** | Giao diện tối giản & Tooltip | Kiểm tra các nút toolbar icon-only (`#btn-save`, `#btn-undo`, `#btn-redo`, `#btn-add-object`, `#btn-open-ai-builder`), hover vào `#btn-mode-translate` (~200ms), click chọn công cụ, chuyển tab Dock dưới (`Problems` ↔ `Assets`). | Nút vuông gọn 24–40px không chữ thừa; tooltip `#tbeat-tooltip` hiện `Move Tool` + phím `W` sau ~200ms và ẩn khi click; tab chuyển đúng, badge `#problems-badge = 0`, không lỗi console/HTTP. |
| **E2E-AI-01** | AI Builder & Smart Generate (Mock) | Bật Smart Generate (`Water` + `Paths`), đổi provider sang `Mock (Offline)`, nhập prompt tiếng Việt, bấm `Sample`, kiểm tra Ghost Preview 3D, bấm `Apply`, thử `Undo` / `Redo`, rồi xóa qua `Delete Plan Objects`. | Trạng thái hiển thị đủ 5 generator (`ground, terrain, water, path, environment`); Viewport sinh `aiPreviewRoot` ghost; Apply thêm toàn bộ object trong 1 transaction (`Saved` → `Unsaved ●`); 1 lần Undo thu hồi toàn bộ; Redo khôi phục nguyên trạng; Delete Plan xóa sạch object thuộc plan. |
| **E2E-AI-02** | Open World & WorldBlueprint | Chuyển World sang Open World Schema v2 (`migrateZoneWorldToV2`), bấm `Sample World`, bấm `Apply World Blueprint`, chạy `Generate Next Batch (up to 4 Cells)`, kiểm tra Undo/Redo và `validateWorld`. | Blueprint canvas hiển thị; `Apply World Blueprint` ghi dữ liệu vào state; batch Cell sinh object thành công; Undo/Redo theo batch nguyên tử; dữ liệu World hợp lệ (`valid === true`). |
| **E2E-OUT-01 & E2E-ENV-01** | Outliner, Details & Environment Look-Dev | Đặt `rock_001` từ Content Browser, sửa `Position X = 12.5`, Undo, đổi tên thành `Hero_Boulder`, ẩn/hiện bằng icon mắt, lọc tìm kiếm, Duplicate/Delete/Undo; sau đó tạo Environment, đổi Look preset `golden_hour`, bật `Clouds`, Apply/Reset/Undo. | Lưới 3D cập nhật đúng tọa độ X = 12.5; tên đồng bộ sang Hierarchy; ẩn/hiện đồng bộ `object3d.visible`; bộ lọc tìm kiếm hoạt động đúng; Look-Dev preset áp dụng và Undo/Reset chính xác. |
| **E2E-IO-01** | Bảo mật API Key, lỗi Import & Atomic Save | Nhập API key giả vào AI Settings, kiểm tra masking và JSON `serializeWorld()`; tải lên file `.glb` hỏng; tạo object mới và bấm `Save`. | Key bị che trong UI (`AIza...`) và không lọt vào `world.json`; file `.glb` hỏng bật modal thông báo lỗi an toàn, không làm hỏng Asset/WorldState; `Save` chuyển badge về `Saved`. |
| **E2E-RESP-01** | Bố cục Responsive Desktop & Mobile | Kiểm tra ở khung hình Desktop (`1440x900`) và Mobile (`390x844`) khi mở AI Builder. | Không tràn ngang (`scrollWidth <= innerWidth`), topbar không đè chữ, status bar không chồng chéo, canvas Viewport render đủ kích thước. |

---

## 2. Ma trận Test Case Hồi quy Logic, Bảo mật & Dữ liệu (`world-editor/handoff-regression.test.mjs`)

| Mã TC | Phạm vi | Nội dung kiểm tra |
| :--- | :--- | :--- |
| **HANDOFF-UNIT-01** | `WorldState`, `Commands`, `Validation` | Từ chối `assetId` không tồn tại, chặn `ReparentObjectCommand` tạo vòng lặp cha-con, chặn `scale <= 0` hoặc `NaN`, bảo toàn dữ liệu khi lỗi. |
| **HANDOFF-UNIT-02** | Giao dịch & Undo/Redo Stack | `runWorldTransaction` rollback toàn bộ thay đổi dở dang nếu phát sinh exception; nhánh mới sau Undo cắt đúng `redoStack`. |
| **HANDOFF-UNIT-03** | Bảo mật AI Client (`llmClient.js`) | Chỉ cho phép model trong allowlist miễn phí, chặn model trả phí (`gemini-2.5-pro`, `gpt-4o`), mask/scrub API key khỏi chuỗi lỗi và badge trạng thái, parse JSON nằm trong markdown fence an toàn. |
| **HANDOFF-UNIT-04** | Procedural Environment & Look-Dev | Generator `environment` clamp các giá trị vượt ngưỡng (`sunIntensity`, `ambient`, `fog.density`), `sunDirection()` luôn trả về vector đơn vị, Undo/Redo khôi phục `null` / state chính xác. |
| **HANDOFF-UNIT-05** | Lưu trữ ZIP & Open World Package | Kiểm tra `exportWorldProjectZip` báo lỗi sạch khi thiếu binary trong môi trường Node, kiểm tra round-trip `exportWorldCellsZip` / `importWorldCellsZip` kèm checksum manifest, từ chối file ZIP hỏng qua `readStoredZipEntries`. |

---

## 3. Bộ kiểm thử nền tảng có sẵn trong dự án

- **Self-Test nội bộ trên trình duyệt (`tests/browser/selftest.spec.js`)**: Kiểm thử toàn diện Core State, Commands, AI Plan/Smart Generate, Open World Streaming, Terrain Tiles, Floating Origin, Foliage 200k Stress (frame budget & GPU instancing) và Audio/Media Importers.
- **Asset & Viewport Tests (`tests/browser/viewport-assets.spec.js`, `tests/browser/importers-phase10.spec.js`)**: Kiểm tra nạp GLB/GLTF, Texture PBR, Audio, Heightmap/HDRI và đồng bộ Content Browser.
- **Unit & Module Tests (`npm test`)**: Bao gồm các suite cho `ai/*`, `ai/generators/*`, `migration`, `terrainTiles`, `streaming`, `spatialIndex`, `render/environment`, `openWorld`, v.v.
- **Nhóm tính năng Phase 10 dự phòng (`world-editor/phase10-unavailable.test.mjs`)**: Có **19 test case được đánh dấu `skip` có chủ đích** cho các phần mở rộng chưa phát hành (Material Preset Builder UI nâng cao, Prefab asset type, v.v.) và được tách riêng để theo dõi minh bạch.

---

## 4. Hướng dẫn chạy lại toàn bộ kiểm thử

```bash
# 1. Chạy toàn bộ Unit & Regression Tests (Node.js)
npm test

# 2. Chạy toàn bộ Playwright Browser Tests (Self-Test + E2E + Asset/Importer)
npm run test:selftest

# 3. Kiểm tra TypeScript & Build Production
npm run lint
npm run build
```
