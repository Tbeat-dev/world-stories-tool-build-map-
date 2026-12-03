# UI THEME — T-BEAT STUDIO (RESKIN GIAO DIỆN WORLD EDITOR)

> Dán kèm **ảnh mẫu giao diện** khi gửi prompt này cho AI. Ảnh là tham chiếu phong cách, không cần giống từng điểm ảnh.

## 0. NGUYÊN TẮC
- **Chỉ đổi giao diện (HTML/CSS/layout/icon).** KHÔNG sửa WorldState, Command, Undo/Redo, Save/Load, validateWorld, logic import, Self-Test. Mọi `id`, hàm xử lý và luồng dữ liệu hiện có giữ nguyên.
- Mọi thao tác trên giao diện mới vẫn đi qua Command như cũ.
- Không thêm tính năng ngoài danh sách. Phần nào ảnh mẫu có mà app chưa có thì làm **placeholder bị vô hiệu hóa** (xem mục 6), không tự bịa logic.
- Không phụ thuộc tài nguyên ngoài bắt buộc: icon dùng SVG inline (nét 1.75px, `currentColor`); font Inter qua Google Fonts có fallback `system-ui, "Segoe UI", sans-serif`; font mono cho ID: `"JetBrains Mono", Consolas, monospace`.
- **FINAL RULE: Đổi giao diện, không đổi dữ liệu.**

## 1. DESIGN TOKENS (đặt trong `:root`, mọi màu lấy từ biến, không hard-code)
Giá trị xấp xỉ theo ảnh mẫu, AI được tinh chỉnh nhẹ cho dễ đọc.
```css
:root {
  /* nền */
  --bg-app:        #070d1a;
  --bg-panel:      #0e1626;
  --bg-panel-2:    #121c30;
  --bg-input:      #0a1220;
  --bg-viewport:   #0b111c;
  /* viền */
  --border:        #1e2c48;
  --border-strong: #2a3d63;
  /* chữ */
  --text:          #e6edf7;
  --text-muted:    #8da0c0;
  --text-faint:    #5d708f;
  /* nhấn */
  --accent:        #2f7bff;
  --accent-hover:  #4b8dff;
  --accent-soft:   rgba(47,123,255,.16);
  --accent-glow:   0 0 14px rgba(47,123,255,.45);
  --cyan:          #3dd6ff;
  /* trạng thái */
  --success:       #35d07f;
  --warning:       #f5b83d;
  --danger:        #ff5470;
  /* trục gizmo / ô nhập vector */
  --axis-x: #ff4d5e; --axis-y: #4ddc7a; --axis-z: #4d8dff;
  /* hình khối */
  --radius-sm: 6px; --radius: 10px; --radius-lg: 14px;
  --panel-gap: 8px;
  --font-ui: "Inter", system-ui, "Segoe UI", sans-serif;
  --font-mono: "JetBrains Mono", Consolas, monospace;
}
```
Quy tắc phong cách:
- Nền tối xanh navy, panel bo góc `--radius`, viền mảnh `--border`, hơi ánh xanh. Panel đang được focus có viền `--accent` và `--accent-glow` nhẹ.
- Nút chính (Run Game) nền `--accent`, chữ trắng, glow. Nút phụ nền `--bg-panel-2`, viền `--border`; hover sáng nhẹ.
- Hàng đang chọn trong Hierarchy/Asset: nền `--accent-soft`, viền trái hoặc viền `--accent`.
- Cỡ chữ: panel title 12px, đậm 600, chữ hoa nhẹ; nội dung 13px; ID mono 11px màu `--text-faint`.
- Thanh cuộn mảnh (8px), thumb `--border-strong`, nền trong suốt.
- Chuyển động: 120–160ms cho hover/focus; tôn trọng `prefers-reduced-motion`.
- Có focus ring rõ ràng (`outline: 2px solid var(--accent)`) cho phím Tab.

## 2. BỐ CỤC (CSS Grid, toàn màn hình, `height: 100vh`, không cuộn trang)
```
┌──────────────────────── Top Bar (48px) ───────────────────────────┐
├──────────────────────── Toolbar (44px) ────────────────────────────┤
│ Hierarchy │            Viewport                    │  Inspector   │
│  (260px)  │  (co giãn, overlay chip + axis gizmo)  │   (300px)    │
│           ├────────────────────────────────────────┤              │
│           │      Asset Library (cao ~200px)        │              │
├───────────┴────────────────────────────────────────┴──────────────┤
│ Bottom Tabs: Console | Problems | Performance   (thu gọn được)     │
└───────────────────────────────────────────────────────────────────┘
```
- Khoảng cách giữa panel `--panel-gap`, panel nổi trên nền `--bg-app`.
- Tối thiểu 1280×720. Dưới 1100px chiều rộng: tự thu gọn Inspector thành tab bên phải.
- Có thể kéo thanh chia để đổi độ rộng Hierarchy/Inspector và chiều cao Asset Library (tối thiểu/tối đa hợp lý, nhớ giá trị bằng localStorage). Nếu khó thì bỏ qua, đây là tính năng tùy chọn.

## 3. TỪNG THÀNH PHẦN

### 3.1 Top Bar
- Trái: logo **T-BEAT STUDIO** (SVG/Chữ, thay logo ảnh mẫu bằng chữ và biểu tượng đơn giản, nhãn nhỏ "GAME" bên dưới).
- Giữa: các tab chính dạng pill: **World Editor** (đang hoạt động, nền `--accent-soft`, viền `--accent`, glow), Scene, Assets, Terrain, Entity, UI, Build. Chỉ World Editor có chức năng; tab còn lại xem mục 6.
- Phải: menu chọn Project (hiện tên Project hiện tại), nút **Run Game** (vô hiệu hóa, tooltip "Sắp có"), nút cửa sổ giả (thu nhỏ/phóng to/đóng) chỉ làm trang trí, không gắn hành động nguy hiểm.
- Hiển thị Dirty State: dấu chấm cam cạnh tên Project khi chưa Save, kèm chữ "Chưa lưu".

### 3.2 Toolbar
- Nhóm công cụ: **Select, Move, Rotate, Scale** (nút có icon + chữ, nút đang chọn nền `--accent`). Phím tắt Q/W/E/R hiển thị trong tooltip. Đồng bộ với gizmo hiện có.
- Nhóm tiện ích: Undo, Redo, Duplicate, Delete, Save, Load (icon, tooltip tiếng Việt kèm phím tắt). Trạng thái disabled khi không thể thực hiện (ví dụ Undo khi hết lịch sử).
- Bên phải: các icon điều khiển viewport: Focus object (F), bật/tắt Grid, bật/tắt Axis, toàn màn hình viewport. Nút Self-Test (xem mục 3.7).

### 3.3 Hierarchy (trái)
- Header: tiêu đề **Hierarchy**, số lượng Object, nút đóng/thu gọn.
- Ô tìm kiếm có icon kính lúp (giữ chức năng search hiện có).
- Cây Parent/Child hiện có, hiển thị dạng thụ lùi, mũi tên mở/đóng nhóm; icon theo loại (Object thường, Group, Zone nếu có).
- Mỗi hàng: icon, tên, biểu tượng **mắt** (bật/tắt `visible`, thực hiện qua Command như cũ), ID dạng mono mờ ở bên phải (như `obj_0001`).
- Hàng đang chọn nổi bật; hover nhẹ; kéo thả để đổi Parent như hiện tại, vùng thả "đưa lên Root" ở đầu cây giữ nguyên chức năng.
- Chuột phải: menu ngữ cảnh gọn (Duplicate, Rename, Delete) nếu đã có chức năng tương ứng.
- Không tự thêm các thư mục giả "Environment/Gameplay/Lighting" như ảnh mẫu. Những mục đó chỉ xuất hiện khi dữ liệu thật tồn tại (Zone/Group/Light ở các Phase sau).

### 3.4 Viewport (giữa)
- Nền gradient rất nhẹ (`--bg-viewport`), grid và trục như hiện tại nhưng màu dịu hơn (đường grid `rgba(120,150,210,.12)`, trục X đỏ, Z xanh dương, Y xanh lá).
- **Overlay chip** góc trên trái: `Perspective ▾` và `Lit ▾` (nền bán trong suốt `rgba(14,22,38,.75)`, blur nhẹ, viền `--border`).
  - `Perspective ▾`: Perspective / Top / Front / Right (đổi camera). Tùy chọn, nếu dễ.
  - `Lit ▾`: Lit / Wireframe (đổi `material.wireframe` trên Instance, không sửa Asset gốc). Tùy chọn, nếu dễ.
- **Axis gizmo** nhỏ góc trên phải viewport (X đỏ, Y xanh lá, Z xanh dương).
- Thanh trạng thái dưới viewport: `Objects: n | Geos: n | Textures: n | W/E/R: Gizmo` (giữ như hiện có), kiểu chữ mono nhỏ trong chip.
- Gizmo TransformControls dùng màu trục đúng theo `--axis-*` nếu cấu hình được.
- Khi chọn Object: viền outline sáng `--accent` quanh model (dùng OutlinePass/hoặc BoxHelper đơn giản; chọn cách nhẹ nhất).

### 3.5 Inspector (phải)
- Header: icon loại Object, **tên Object** (có thể sửa tại chỗ), biểu tượng khóa (chỉ trang trí hoặc khóa chỉnh sửa Transform nếu muốn, nhưng không đổi dữ liệu mặc định), nút đóng.
- Tab: **General | Transform | Material** (tab Terrain chỉ hiện khi chọn Terrain, sau Phase 4C). Tab Material chưa có chức năng thì disabled.
- Các nhóm thu gọn được (accordion), tiêu đề có icon `+`/`−`.
  - **General:** objectId (mono, nút copy), assetId, Parent, Children count, Zone (nếu có), Visible.
  - **Transform:** Position, Rotation, Scale, mỗi dòng 3 ô nhập có nhãn X (đỏ), Y (xanh lá), Z (xanh dương). Kéo chuột ngang lên nhãn để chỉnh giá trị (scrub), giữ Shift để chậm. Ô nhập kiểm tra giá trị hợp lệ như cũ; sai thì viền `--danger` và không áp dụng.
  - **Advanced** (đóng mặc định): metadata hiển thị dạng danh sách khóa/giá trị chỉ đọc.
- Khi chưa chọn gì: hiện thông báo trống căn giữa kèm icon, giữ nội dung "Chọn một Object trong Hierarchy hoặc Viewport để xem và chỉnh sửa thuộc tính."

### 3.6 Asset Library (dưới viewport)
- Header: tiêu đề **Asset Library**, nút **Import GLB**, **Import Folder** (nếu đã làm).
- Cột trái: danh mục có số lượng thật: **All Assets, Models**, (và Prefabs/Textures/Materials chỉ khi có dữ liệu). Không hiển thị VFX/Audio nếu không có.
- Hàng công cụ: ô tìm kiếm, bộ lọc `All Types ▾`, sắp xếp `Recent ▾` (Recent / Tên A–Z), nút chuyển **Grid / List**.
- **Lưới thumbnail**: mỗi thẻ có ảnh xem trước 96×96 (hoặc 112), tên Asset phía dưới (cắt chữ dài bằng dấu ba chấm, tooltip hiển thị tên đầy đủ), nút `+` hiện khi hover để thêm Instance vào World, nút xóa nhỏ ở góc (Remove khỏi Library, giữ nguyên hộp thoại chặn khi còn Instance). Số Instance đang dùng hiển thị bằng chip nhỏ.
- Thẻ đang chọn viền `--accent`. Có thể kéo thả thẻ vào Viewport để đặt Object (nếu đã có chức năng, nếu chưa thì chỉ dùng nút `+`).
- **Thumbnail tự sinh:**
  - Render ngoài màn hình (offscreen `WebGLRenderer` 128×128, nền trong suốt, camera nhìn theo Bounding Box, ánh sáng đơn giản), xuất PNG dataURL.
  - Sinh theo hàng đợi, mỗi lần một Asset, chỉ khi thẻ cuộn vào vùng nhìn (IntersectionObserver). Trước khi có ảnh hiển thị icon placeholder.
  - Lưu cache thumbnail (IndexedDB theo assetId) để không phải sinh lại; xóa cache khi Asset bị Remove.
  - Asset chưa nạp model (import hàng loạt) thì nạp khi cần sinh thumbnail rồi giải phóng nếu không dùng.
  - Lỗi sinh thumbnail thì giữ icon placeholder, không báo lỗi nghiêm trọng.
- Dạng List: hàng ngang gồm thumbnail nhỏ, tên, loại, số Instance, kích thước.

### 3.7 Bottom Tabs
- Thanh tab ở đáy: **Console**, **Problems**, **Performance**, thu gọn/mở rộng được.
- **Console:** hiển thị log ứng dụng và **kết quả Self-Test** (đúng định dạng PASS/FAIL hiện tại, PASS màu `--success`, FAIL màu `--danger`). Nút "Run Self-Test" nằm trong tab này (và có lối tắt ở Toolbar). Tiêu đề hiện dạng "SELF-TEST: n/n PASS".
- **Problems:** liệt kê kết quả `validateWorld()` (lỗi đỏ, cảnh báo vàng), bấm vào một dòng thì chọn Object liên quan.
- **Performance:** hiển thị FPS, số Object, geometry, texture, bộ nhớ ước tính (số liệu nhẹ, cập nhật mỗi giây).
- Huy hiệu số lượng lỗi trên tab Problems.

## 4. TRẠNG THÁI & TƯƠNG TÁC
- Hover, active, focus, disabled, loading (skeleton nhẹ cho thumbnail), empty state cho mọi panel.
- Tooltip tiếng Việt, hiện sau 400ms, có phím tắt.
- Thông báo (toast) góc dưới phải, tự đóng sau 4 giây: thành công (xanh), cảnh báo (vàng), lỗi (đỏ). Các thông báo đang dùng `alert()` đổi thành toast hoặc hộp thoại cùng phong cách (modal nền tối mờ, bo góc, nút chính/phụ). Hộp thoại xác nhận Delete/Remove Asset giữ nguyên luồng lựa chọn cũ, chỉ đổi giao diện.
- Trạng thái trống Asset Library: icon + dòng hướng dẫn "Kéo thả hoặc bấm Import để thêm Asset".

## 5. NGÔN NGỮ & ICON
- Nhãn tab/công cụ chính dùng tiếng Anh như ảnh mẫu (World Editor, Select, Move, Rotate, Scale, Hierarchy, Inspector, Asset Library, Console...). Tooltip, thông báo, hộp thoại dùng tiếng Việt. Tập trung chuỗi chữ vào một đối tượng `STRINGS` để đổi ngôn ngữ dễ dàng.
- Bộ icon SVG inline đồng nhất (kiểu đường nét, 16–20px): chọn, di chuyển, xoay, scale, undo, redo, nhân bản, xóa, lưu, mở, mắt, khóa, kính lúp, thư mục, khối 3D, cây, lưới, cài đặt, đóng, mũi tên.

## 6. PHẦN CÓ TRONG ẢNH MẪU NHƯNG CHƯA LÀM (PLACEHOLDER, KHÔNG BỊA LOGIC)
| Phần trong ảnh | Xử lý |
|---|---|
| Tab Scene, Assets, Terrain, Entity, UI, Build | Hiển thị nhưng disabled, tooltip "Sắp có" (Terrain bật khi có Phase 4C) |
| Nút Run Game | Disabled |
| Cây thư mục Environment/Gameplay/Lighting | Không tạo; chỉ hiện Group/Zone/Light thật khi tồn tại |
| Danh mục VFX, Audio, con số 2845... | Không hiển thị; con số luôn là số thật |
| Panel Terrain Settings, Edit Terrain | Chỉ hiện khi chọn Terrain (Phase 4C) |
| Sky Light, PlayerStart, NPCs | Không tạo trước |
| Thương hiệu/logo trong ảnh | Thay bằng chữ + biểu tượng đơn giản |

## 7. KIỂM TRA CHẤP NHẬN (thêm vào nút Self-Test, tiếp tục sau các test hiện có)
Test UI tự động (kiểm tra bằng DOM/computed style, không chỉ nhìn bằng mắt):
- **UI-1:** `:root` có đủ biến token (`--bg-app`, `--accent`, `--border`, `--axis-x/y/z`...) và các panel dùng biến, không có màu hex trực tiếp trong CSS của panel (cho phép ngoại lệ ghi chú rõ).
- **UI-2:** Bố cục có đủ vùng: Top Bar, Toolbar, Hierarchy, Viewport, Inspector, Asset Library, Bottom Tabs; không có thanh cuộn của trang (`document.body.scrollHeight <= innerHeight`) ở 1280×720 và 1920×1080.
- **UI-3:** Chọn Object ở Viewport → hàng Hierarchy nổi bật, Inspector hiện đúng objectId; chọn ở Hierarchy → Viewport có outline.
- **UI-4:** Bấm biểu tượng mắt → `visible` trong WorldState đổi (qua Command), Undo hoàn lại.
- **UI-5:** Sửa Position bằng cách kéo nhãn X → Viewport đổi, giá trị WorldState đúng, Undo một lần hoàn lại cả lần kéo.
- **UI-6:** Nhập giá trị sai (chữ, scale ≤ 0) → viền đỏ, không áp dụng.
- **UI-7:** Asset Library hiển thị thumbnail cho Asset đã import; Asset chưa nạp hiện placeholder rồi tự có ảnh khi cuộn vào vùng nhìn; tải lại trang thì thumbnail lấy từ cache.
- **UI-8:** Console hiển thị kết quả Self-Test có màu PASS/FAIL; Problems hiện kết quả `validateWorld()`.
- **UI-9:** Phím Tab di chuyển focus qua các nút/ô nhập có focus ring; phím W/E/R đổi công cụ.
- **UI-10 (Regression):** Toàn bộ Self-Test đã có trước đó (1–23 hoặc số test hiện tại) vẫn PASS sau khi đổi giao diện; không còn `alert()` mặc định của trình duyệt.

**Điều kiện hoàn thành:** tất cả UI test và Self-Test cũ đều PASS. Báo kết quả từng test, không tự nhận hoàn thành.

## 8. QUY TẮC LÀM VIỆC
- Tách CSS thành khối riêng (hoặc file riêng nếu dự án chia file): `tokens`, `layout`, `components`. Tách module UI nếu hiện chưa tách, nhưng không đổi API với `state`/`commands`.
- Nếu code hiện tại trộn logic và giao diện trong cùng một hàm, chỉ tách phần cần thiết cho giao diện, không viết lại toàn bộ.
- Khi xong, liệt kê các file/hàm đã đổi và xác nhận không đụng tới `state`, `commands`, `validation`, `storage`.

**FINAL RULE: ĐỔI GIAO DIỆN, KHÔNG ĐỔI DỮ LIỆU.**