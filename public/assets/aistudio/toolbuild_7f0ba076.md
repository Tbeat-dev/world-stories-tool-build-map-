# WORLD EDITOR — FULL PHASES PROMPT (PHASE 1 → 4)

## CÁCH DÙNG
- Mỗi Phase là **một prompt độc lập**. Dán từng Phase, đợi AI làm xong và qua hết Self-Test rồi mới dán Phase kế tiếp.
- Luôn dán kèm **PHẦN CHUNG** bên dưới ở đầu mỗi Phase.
- Sau Phase 2, 3, 4: yêu cầu AI chạy lại toàn bộ test của các Phase trước (Regression Test).
- Nếu AI làm hỏng thứ đã chạy tốt, yêu cầu sửa đúng chỗ lỗi, không viết lại toàn bộ.

---

# PHẦN CHUNG (dán đầu mỗi Phase)

## Bối cảnh
- Nền tảng: Web, Three.js (ES module), chạy trong 1 file HTML, không cần backend.
- Asset Library khởi đầu: `tree_001.glb` (load bằng URL tương đối hoặc nút "Import GLB").
- Ngôn ngữ giao diện: Tiếng Việt hoặc Anh đều được, nhưng nhất quán.

## Kiến trúc bắt buộc
**Một nguồn dữ liệu duy nhất: `WorldState`.**
- Viewport, Hierarchy, Inspector, Asset Browser chỉ ĐỌC từ WorldState.
- Mọi thay đổi đi qua **Command** (có `execute()` và `undo()`).
- Không lưu dữ liệu riêng trong UI hoặc trong Three.js object.
- Code tách module: `state`, `commands`, `validation`, `storage`, `ui`, `viewport`.

## Quy tắc ID
- Mọi thành phần có ID duy nhất, tự sinh, không dùng tên làm ID.
- Tên mặc định tự sinh: `Object_001`, `Zone_001`...
- Không cho tồn tại tham chiếu mồ côi (orphan reference).

## Quy tắc làm việc
- Không thêm tính năng ngoài Phase đang làm.
- Không sửa phần đã chạy tốt trừ khi bắt buộc; nếu sửa phải nói rõ lý do.
- Khi xong, liệt kê từng test PASS/FAIL, không tự nhận hoàn thành.
- **FINAL RULE: DATA INTEGRITY FIRST.**

---

# PHASE 1 — CORE CRUD (Object + Asset + Undo/Redo + Save/Load)

## Phạm vi
Chỉ làm: Object, Asset, Hierarchy, Inspector, Viewport, Undo/Redo, Save/Load JSON, Self-Test.
KHÔNG làm: Zone, Terrain, Lighting, Trigger, Prefab, Auto Save.

## Schema
Object:
```json
{
  "objectId": "obj_0001",
  "name": "Object_001",
  "assetId": "asset_tree_001",
  "parentId": null,
  "transform": { "position": [0,0,0], "rotation": [0,0,0], "scale": [1,1,1] },
  "visible": true,
  "metadata": {}
}
```
Asset:
```json
{ "assetId": "asset_tree_001", "name": "tree_001", "path": "tree_001.glb" }
```
`parentId = null` nghĩa là Root.

## Tính năng
**Create:** thêm Instance từ Asset (kiểm tra asset tồn tại) → WorldState → hiện ở Hierarchy, Inspector, Viewport.

**Read:** click Viewport hoặc Hierarchy đều chọn được và highlight đồng bộ. Inspector hiện objectId, assetId, parent/children, transform. Có ô search theo tên.

**Update:** sửa name, position, rotation, scale, visible, parent (kéo thả trong Hierarchy). Kiểm tra hợp lệ (số hữu hạn, scale > 0). Inspector ⇄ Viewport đồng bộ 2 chiều. Có gizmo Move/Rotate/Scale (TransformControls). Sửa Instance không bao giờ sửa file GLB gốc.

**Delete Object:** nếu có Children, hộp thoại 3 lựa chọn: Xóa cả Children / Giữ Children chuyển lên Root / Hủy. Xóa khỏi Scene, Hierarchy, WorldState; giải phóng geometry/material nếu không còn Instance nào dùng.

**Remove Asset khỏi Library:** nếu còn Instance đang dùng thì chặn, hiện số lượng, cho chọn: Remove All Instances / Cancel. Không xóa file vật lý.

**Duplicate:** ID mới cho cả cây, giữ assetId, tên tự sinh.

## Undo/Redo
- Command pattern, chỉ lưu dữ liệu nhỏ (ID, transform/parent trước và sau), không lưu GLB hay mesh.
- Áp dụng: Create, Delete, Move/Rotate/Scale, Rename, Duplicate, Change Parent.
- Tối đa 50 bước. Ctrl+Z / Ctrl+Y. Kéo gizmo chỉ tạo 1 Command khi thả chuột.

## Save/Load
- Save xuất `world.json` (WorldState + Asset list + `version`). Load nhập lại.
- Trước khi Save gọi `validateWorld()`: ID duy nhất, parent hợp lệ, không vòng lặp parent, asset tồn tại, transform hợp lệ. Lỗi nghiêm trọng thì chặn và hiện danh sách lỗi.
- Dirty State (dấu `*` trên tiêu đề) khi chưa Save.

## UI
3 panel: Hierarchy (trái), Viewport (giữa), Inspector (phải). Thanh trên: Add Object, Undo, Redo, Duplicate, Delete, Save, Load, **Run Self-Test**.

## Self-Test (PASS/FAIL ra console và UI)
1. Create Object → có trong WorldState, Hierarchy, Viewport.
2. Sửa Transform qua Inspector → Viewport đổi; kéo gizmo → Inspector đổi.
3. Rename → Save → Load → tên đúng.
4. Duplicate → objectId mới, assetId giống.
5. Delete Object → không còn trong WorldState/Hierarchy/Scene.
6. Delete Parent → Children xử lý đúng theo từng lựa chọn.
7. Remove Asset đang dùng → bị chặn; sau Remove All Instances → gỡ được, không orphan.
8. Undo Delete → khôi phục đúng; Redo → xóa lại đúng.
9. Save → Load → JSON WorldState trước và sau giống hệt nhau.
10. `validateWorld()` bắt được parent không tồn tại.

**Điều kiện qua Phase:** 10/10 PASS.

---

# PHASE 2 — ZONE, GROUP, MULTI-SELECT, SEARCH/FILTER

## Phạm vi
Thêm vào Phase 1 (giữ nguyên mọi thứ đã chạy): Zone, Group, chọn nhiều Object, Search/Filter nâng cao, Duplicate/Array Placement.
KHÔNG làm: Auto Save, Terrain, Lighting, Trigger, Prefab.

## Thay đổi schema
Object thêm: `"zoneId": "zone_0001"` (bắt buộc, mỗi Object thuộc đúng 1 Zone).
Zone:
```json
{
  "zoneId": "zone_0001",
  "name": "Zone_001",
  "bounds": { "min": [-50,0,-50], "max": [50,50,50] },
  "metadata": {}
}
```
Group = Object đặc biệt không có asset: `"type": "group"`, `assetId: null`, dùng `parentId` để chứa Children.
- Zone là container cấp trên: Object thuộc Zone. `parentId` chỉ biểu diễn quan hệ Hierarchy **bên trong cùng một Zone**. Parent và Child phải cùng `zoneId`.
- World luôn có Zone mặc định `Zone_001`; không được xóa Zone cuối cùng.
- Phiên bản file Save tăng `version` và Load được file Phase 1 (tự gán Object vào `Zone_001`).

## Tính năng
**Zone CRUD:**
- Create/Rename/Update bounds, hiển thị khung Zone trong Viewport (wireframe box).
- Đổi Zone của Object (Command, Undo được); Child đi theo Parent.
- Delete Zone: hiện danh sách Object bên trong; cho chọn Chuyển Object sang Zone khác / Xóa Object cùng Zone / Hủy. Yêu cầu xác nhận. Không để lại Object với `zoneId` không tồn tại.

**Group/Ungroup:** chọn nhiều Object → Group (tạo Group mới ở vị trí tâm, giữ nguyên world position của các Object). Ungroup trả Children lên cấp của Group, giữ world position. Undo được.

**Multi-select:** Ctrl/Shift+click ở Viewport và Hierarchy. Move/Rotate/Scale/Delete/Duplicate áp dụng cho cả nhóm chọn dưới dạng **một Command**.

**Duplicate nâng cao:**
- Duplicate Group/Zone: ID mới cho toàn bộ cây, giữ `assetId`.
- Copy/Paste giữa các Zone.
- Array Placement: nhập số lượng + khoảng cách theo trục X/Z, tạo N Instance trong một Command.

**Search/Filter:** theo tên, theo type (object/group), theo Zone, theo assetId, theo objectId. Kết quả click được để chọn.

**Read Dependencies:** Inspector hiện "Used by" (asset được dùng bởi bao nhiêu Instance) và "Children count".

## Validation bổ sung
`validateWorld()` thêm: zoneId tồn tại, Parent và Child cùng Zone, không Zone trống tên, không ID trùng giữa Object/Group/Zone.

## Self-Test (chạy lại 10 test Phase 1, thêm các test sau)
11. Create Zone → hiện khung trong Viewport và trong danh sách Zone.
12. Đổi Zone của Parent → Child đổi theo, `validateWorld()` vẫn sạch.
13. Delete Zone có Object → hiện danh sách, từng lựa chọn xử lý đúng, không orphan.
14. Group 3 Object → world position không đổi; Ungroup → world position không đổi.
15. Multi-select 5 Object, Move → Undo một lần đưa cả 5 về vị trí cũ.
16. Array Placement 10 Instance → 10 ID khác nhau, Undo một lần xóa cả 10.
17. Duplicate Zone → ID mới toàn bộ, Object bản sao thuộc Zone mới.
18. Load file Phase 1 → Object tự vào `Zone_001`, không lỗi.
19. Filter theo Zone + assetId → kết quả đúng.
20. Cố tình tạo Child khác Zone với Parent → `validateWorld()` báo lỗi.

**Điều kiện qua Phase:** 20/20 PASS (gồm Regression 1–10).

---

# PHASE 3 — LƯU AN TOÀN: AUTO SAVE, CHECKPOINT, CRASH RECOVERY, MANIFEST, TRANSACTION

## Phạm vi
Thêm vào Phase 2 (giữ nguyên mọi thứ đã chạy): lưu trữ trong trình duyệt, khôi phục, Manifest, Transaction.
KHÔNG làm: Terrain, Lighting, Trigger, Prefab.

## Lưu trữ
- Dùng **IndexedDB** làm nơi lưu phiên làm việc (project hiện tại, checkpoints, autosave).
- `world.json` vẫn là định dạng Export/Import thủ công.
- Giới hạn: tối đa 10 Checkpoint, tự xóa cái cũ nhất khi vượt quá.

## Manifest
Mỗi lần Save/Export sinh `manifest` kèm theo:
```json
{
  "projectVersion": 3,
  "savedAt": "ISO-8601",
  "counts": { "objects": 0, "groups": 0, "zones": 0, "assets": 0 },
  "assets": [{ "assetId": "...", "path": "..." }],
  "checksum": "hash của WorldState đã chuẩn hóa"
}
```
Khi Load: kiểm tra `projectVersion`, `counts` và `checksum`; lệch thì cảnh báo và không load im lặng.

## Tính năng
**Atomic Save:** ghi vào bản tạm trước, `validateWorld()` + kiểm tra checksum thành công mới thay bản chính trong một IndexedDB transaction. Thất bại thì giữ nguyên bản cũ, hiện nguyên nhân, cho thử lại.

**Auto Save:** mỗi 30 giây và khi có thay đổi (debounce), chỉ khi Dirty. Ghi vào slot `autosave` riêng, không ghi đè bản Save chính. Hiện trạng thái "Đã lưu lúc HH:MM".

**Save Checkpoint / Restore Previous Version:** đặt tên checkpoint, danh sách checkpoint có thời gian và số Object; Restore là một Command có thể Undo (đưa về trạng thái trước khi Restore).

**Crash Recovery:** khi mở app, nếu autosave mới hơn bản Save chính và phiên trước không đóng bình thường, hỏi "Khôi phục phiên gần nhất?" (Khôi phục / Bỏ qua). Đặt cờ `cleanExit` khi đóng đúng cách.

**Transaction:** cho các thao tác ảnh hưởng nhiều dữ liệu: Delete Zone, Remove All Instances của Asset, Import nhiều Asset, Array Placement lớn, Restore Checkpoint. Cơ chế: snapshot WorldState trước thao tác, lỗi giữa chừng thì rollback toàn bộ, không để lại orphan, hiện nguyên nhân.

**Export chặn lỗi:** không Export khi `validateWorld()` còn lỗi nghiêm trọng; hiện danh sách lỗi để sửa.

**Asset Deletion 3 mức (độc lập nhau):**
- A. Remove from World: gỡ các Instance khỏi World hiện tại.
- B. Remove from Asset Library: gỡ Asset khỏi thư viện Project (chặn nếu còn Instance).
- C. Delete Physical File (TÙY CHỌN): chỉ khả dụng nếu trình duyệt hỗ trợ File System Access API và người dùng đã cấp quyền thư mục. Trước khi xóa phải hiện số Instance và danh sách tham chiếu, cảnh báo rõ, **xác nhận 2 lần**. Nếu không hỗ trợ thì ẩn hoàn toàn mức C.
- Xóa một Object Instance không bao giờ tự động xóa Asset hay file.

## Self-Test (chạy lại 1–20, thêm các test sau)
21. Save → Load → JSON trước và sau giống hệt, `checksum` khớp.
22. Mô phỏng lỗi giữa lúc Save (ném lỗi giả) → bản cũ còn nguyên, không hỏng.
23. Sửa `counts` trong Manifest rồi Load → app cảnh báo lệch.
24. Auto Save chạy → slot `autosave` có dữ liệu, bản Save chính không bị ghi đè.
25. Tắt tab không `cleanExit` rồi mở lại → hiện hộp thoại khôi phục, khôi phục đúng.
26. Tạo 12 Checkpoint → chỉ còn 10, cái cũ nhất bị xóa.
27. Restore Checkpoint → đúng trạng thái; Undo → quay lại trước khi Restore.
28. Delete Zone với lỗi giả giữa chừng → Rollback hoàn toàn, không orphan.
29. Remove All Instances của Asset đang dùng → xong thì Asset gỡ được, Manifest đúng.
30. Delete Physical File (nếu hỗ trợ): chưa xác nhận 2 lần thì file vẫn còn; Object Instance bị xóa thì file gốc vẫn còn.

**Điều kiện qua Phase:** 30/30 PASS (hoặc 29/29 nếu mức C không được hỗ trợ và đã ẩn).

---

# PHASE 4 — THÀNH PHẦN MỞ RỘNG: MATERIAL, LIGHTING, SPAWN POINT, COLLISION, TRIGGER, PREFAB, TERRAIN, BUILDING

## Phạm vi
Thêm vào Phase 3 (giữ nguyên mọi thứ đã chạy). Làm theo **thứ tự 4A → 4B → 4C**, mỗi bước qua test rồi mới sang bước sau. Mọi thành phần mới dùng chung cơ chế Phase 1–3: ID duy nhất, WorldState, Command/Undo, Manifest, `validateWorld()`, Transaction.

## 4A — Material, Lighting, Spawn Point, Collision
**Material:** Object có `materialRef` tùy chọn (ghi đè màu/roughness/metalness cho Instance, không đổi Asset gốc). Material có thể dùng chung, có ID riêng; xóa Material đang dùng phải chọn Replace / Cancel. Thay đổi Material là Command Undo được.

**Lighting:** loại `directional`, `point`, `ambient`. Mỗi đèn là một thành phần có ID, `zoneId`, màu, cường độ, vị trí, hiển thị helper trong Viewport, sửa trong Inspector.

**Spawn Point:** thành phần có ID, `zoneId`, position, rotation, `tag` (ví dụ `player`, `npc`). Hiển thị marker trong Viewport. Delete Zone phải liệt kê Spawn Point bên trong.

**Collision:** Object có `collision: { "type": "box|none", "size": [x,y,z] }`; mặc định box tự tính từ Bounding Box. Cập nhật tự động khi đổi scale/rotation, có nút bật hiển thị wireframe collision.

Test 4A (tiếp 31…):
31. Đổi Material của 1 Instance → các Instance khác và Asset gốc không đổi.
32. Xóa Material đang dùng → bị chặn/Replace đúng, không orphan.
33. Thêm đèn → Viewport đổi, Save → Load giữ nguyên thuộc tính đèn.
34. Spawn Point nằm trong Zone → Delete Zone liệt kê đúng Spawn Point đó.
35. Đổi scale Object → Bounding Box và Collision box cập nhật theo.

## 4B — Trigger, Prefab, Building
**Trigger:** vùng hình hộp có ID, `zoneId`, `onEnter`/`onExit` là chuỗi `eventName` (chỉ lưu dữ liệu, chưa chạy logic game). Hiển thị volume trong Viewport. Xóa Trigger không ảnh hưởng Object khác.

**Prefab:** tạo Prefab từ một Group/cây Object đang chọn (lưu cấu trúc + `assetId`, không lưu GLB). Đặt Prefab vào World tạo Instance mới với ID mới toàn bộ. Sửa Prefab gốc phải là thao tác riêng, cho chọn "Cập nhật tất cả Instance" hoặc "Chỉ Prefab". Xóa Prefab đang có Instance → chặn/Unpack/Cancel (Unpack = biến Instance thành Object thường).

**Building:** Building = Group có `type: "building"` kèm metadata (`floors`, `tag`). Dùng chung toàn bộ logic Group/Zone/Prefab, không viết hệ thống riêng.

Test 4B:
36. Trigger Save → Load giữ nguyên bounds và tên sự kiện.
37. Tạo Prefab từ Group 3 Object → đặt 2 lần → 2 Instance, 6 ID mới, `assetId` đúng.
38. Sửa Prefab gốc → "Cập nhật tất cả" cập nhật đúng; "Chỉ Prefab" không đổi Instance.
39. Xóa Prefab có Instance → Unpack đúng, không orphan.
40. Building Save → Load giữ nguyên cấu trúc; Undo/Redo Delete Building đúng.

## 4C — Terrain
**Terrain (tối giản):** mặt phẳng lưới (kích thước, độ phân giải), sửa độ cao bằng brush đơn giản (nâng/hạ/làm phẳng), lưu heightmap dạng mảng số nén trong WorldState (không nhúng ảnh/GLB lớn). Terrain thuộc một Zone; mỗi brush stroke là **một Command** (lưu chênh lệch độ cao của vùng bị ảnh hưởng, không lưu toàn bộ heightmap). Object đặt lên Terrain có nút "Snap to Terrain".

Test 4C:
41. Brush nâng địa hình → Undo một lần hoàn lại đúng stroke.
42. Save → Load → heightmap giống hệt (checksum khớp).
43. Snap to Terrain → Object nằm đúng độ cao tại vị trí đó.
44. Delete Terrain → không để lại tham chiếu, Manifest đúng.

## Regression cuối (bắt buộc)
45. **Full Regression:** chạy lại toàn bộ test 1–44 liên tiếp trong một lần bấm Self-Test.
46. **Export/Import vòng tròn:** Export World đầy đủ (mọi loại thành phần) → xóa sạch → Import → so sánh JSON và checksum: giống hệt.
47. **Stress nhỏ:** tạo 500 Instance bằng Array Placement → Save, Load, Undo, Redo không lỗi, không rò RAM rõ rệt (ghi nhận số liệu).

**Điều kiện hoàn thành toàn dự án:** 47/47 PASS.

---

# PHỤ LỤC: DANH SÁCH THÀNH PHẦN THEO PHASE

| Thành phần | Phase |
|---|---|
| Object, Asset Reference, Hierarchy | 1 |
| Zone, Group, Multi-select, Array Placement | 2 |
| Manifest, Checkpoint, Auto Save, Transaction | 3 |
| Material, Lighting, Spawn Point, Collision | 4A |
| Trigger, Prefab, Building | 4B |
| Terrain | 4C |