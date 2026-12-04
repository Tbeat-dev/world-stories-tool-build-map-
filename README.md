<img width="512" height="512" alt="image" src="https://github.com/user-attachments/assets/c26c8baa-83ef-429c-94ed-a4aded851ff8" /><div align="center">

# 🌍 T-BEAT STUDIO · World Editor (`WorldStories`)

**Trình dựng thế giới 3D trên trình duyệt cho game Three.js** — lấy cảm hứng từ **Unreal Engine 5**, ưu tiên **toàn vẹn dữ liệu**, tích hợp **AI World Builder (Gemini Free-Only Guard)** và hệ thống cửa sổ **Dock / Floating / Popout (`dockview-core`)**.

[![Three.js](https://img.shields.io/badge/Three.js-0.170.0-049EF4?style=for-the-badge&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Dockview](https://img.shields.io/badge/Dockview-8.11.1-6366F1?style=for-the-badge)](https://dockview.dev/)
[![Vite](https://img.shields.io/badge/Vite-8.3-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vitejs.dev/)
[![Gemini API](https://img.shields.io/badge/Gemini_API-Free--Only_Guard-10B981?style=for-the-badge&logo=googlegemini&logoColor=white)](https://ai.google.dev/)
[![Tests](https://img.shields.io/badge/Tests-13%20Node%20%2B%20120%20Browser%20PASS-22C55E?style=for-the-badge)](#-kiểm-thử--chất-lượng)

</div>

---

##  Tính năng nổi bật

| Nhóm | Tính năng đã hoàn thiện |
|---|---|
| **🎮 Viewport & Gizmo 3D** | Select / Move / Rotate / Scale (`TransformControls`), Grid / Angle / Scale Snap, World & Local space, Camera Speed, View modes (`Perspective`, `Lit`, `Show`), Collisions & Terrain Sculpt/Paint |
| **🧱 Quản lý World & Zone** | Tạo/Sửa/Nhân bản/Xóa **Zone**, cây phân cấp **World Outliner** (`Parent ↔ Child` đồng nhất Zone), **Material Library**, **Lighting** (`directional`/`point`/`ambient`), **Spawn Point**, **Trigger Volume**, **Prefab** |
| **📦 Content Browser & Asset Intel** | Nhập `.glb` hoặc nguyên thư mục `.gltf + .bin + texture` (`.gltf` / `FileSystemDirectoryHandle`), tự tạo thumbnail (`IndexedDB`), tự động phân tích **Role** (`wall`, `corner`, `door`, `window`, `floor`, `roof`, `tree`, `rock`...), **Style**, kích thước **Module**, **Pivot**, **Facing**, danh sách **Materials** |
| **🤖 AI World Builder** | Tạo JSON **Build Plan** qua Gemini REST API (`x-goog-api-key`) hoặc chế độ **Mock offline**; **Ghost Preview** trước khi Apply; áp dụng vào World trong **1 Transaction (1-step Undo)**; ghi **Provenance** truy vết từng object do AI tạo; hỗ trợ `place`, `scatter`, `line`, `grid`, `ring`, `modular_building`, `set_material`, `add_light`, `add_spawn`, `add_trigger` |
| **🛡️ Validator khoan dung & Free-Only Guard** | Chuẩn hóa alias hình học (`box → rect`, `sphere/disk → circle`), bỏ qua op lỗi lẻ kèm cảnh báo + vòng **Auto-Repair**; khóa cứng chỉ gọi model miễn phí (`assertAllowedModel`), tự fallback sang các model Flash/Hydrogen khả dụng khi gặp `429`/`503`/`404` và giới hạn quota theo ngày/project |
| **💾 An toàn dữ liệu** | **Command Pattern** (`execute`/`undo`/`redo`), **Atomic Save**, **Auto Save** định kỳ, **Crash Recovery**, tối đa 10 **Checkpoint**, **Manifest checksum** phát hiện sai lệch, Export/Import `world.json` |
| **🪟 Giao diện Dockable UE5** | Tích hợp `dockview-core`: chia tab, kéo thả bố cục, **Floating** cửa sổ nổi ngay trong trang, **Popout** ra cửa sổ trình duyệt riêng (giữ Viewport WebGL an toàn), lưu/khôi phục `tbeat_dockview_layout_v1` |

---

## Kiến trúc bất biến

Mọi thay đổi dữ liệu trong ứng dụng đều tuân theo luồng một chiều qua `CommandManager` để đảm bảo **không bao giờ rò rỉ tham chiếu mồ côi (orphan)** và hỗ trợ **Undo/Redo** toàn phần:

```mermaid
flowchart LR
    AI["ai/* (LLM / Mock)"] -->|Đề xuất JSON Build Plan| VAL["validateBuildPlan + Repair"]
    VAL --> PRE["Ghost Preview (Viewport)"]
    PRE -->|Người dùng bấm Apply| CMD["Transaction (ApplyBuildPlanCommand)"]
    CMD --> STATE["WorldState (Nguồn dữ liệu duy nhất)"]
    STATE -->|Đọc| UI["UI Panels & Dockview<br/>Outliner / Details / Content Browser / Logs"]
    STATE -->|Đọc| VP["Viewport (Three.js)"]
    STATE --> STORE["Validation & Storage<br/>IndexedDB / localStorage / world.json"]
```

**5 nguyên tắc cốt lõi:**
1. **`WorldState` là nguồn dữ liệu duy nhất** — UI và Viewport chỉ đọc; mọi ghi đều đi qua `Command`.
2. **AI đề xuất, ứng dụng thực thi** — LLM chỉ sinh JSON, hiển thị **Ghost Preview** cho người dùng duyệt trước khi Apply trong 1 Transaction.
3. **Tách biệt UI và Data** — Kéo thả Dockview / Floating / Popout không làm biến đổi `WorldState`.
4. **Định danh duy nhất tự sinh** — Mọi Zone, Object, Asset, Material, Light đều dùng ID riêng (`obj_0001`, `zone_0001`...), không dùng tên hiển thị làm khóa.
5. **Bảo mật API key tuyệt đối** — Key không bao giờ được ghi vào `world.json`, Manifest, Checkpoint, Output Log hay query URL (`?key=`), chỉ truyền qua header `x-goog-api-key`.

---

## Cài đặt & Chạy nhanh

### Yêu cầu
- **Node.js** `>= 20` (khuyến nghị `22+` hoặc `24`)
- Trình duyệt hiện đại (**Chrome** / **Edge**) hỗ trợ WebGL2 và File System Access API

### Khởi động môi trường dev

```bash
# 1. Cài đặt thư viện
npm install

# 2. Chạy server Express + Vite ở http://localhost:3000
npm run dev
```

Mở trình duyệt tại **`http://localhost:3000`**.

### Các script khác

| Lệnh | Mô tả |
|---|---|
| `npm run dev` | Chạy server phát triển (`tsx server.ts`) với Vite HMR |
| `npm start` | Chạy server Node production (`node server.ts`) |
| `npm run build` | Build production vào thư mục `dist/` (`vite build`) |
| `npm run lint` | Kiểm tra kiểu TypeScript (`tsc --noEmit`) |
| `node --test world-editor/ai/aiBuilder.test.mjs` | Chạy unit test cho AI Builder, Validator, Modular Building & Model Policy |

---

## 🤖 Hướng dẫn dùng AI World Builder nhanh

1. Nhấn **Nạp Pack GLB mẫu** (hoặc **+ Import**) ở **Content Browser** để có sẵn thư viện asset 3D (nhà, cây, đá, hàng rào, bụi cây...).
2. Nhấn **AI Builder** trên thanh công cụ (hoặc menu **Window**) để mở bảng điều khiển AI bên cạnh Viewport & Details.
3. Nhấn **AI Settings** để chọn:
   - **Mock (Offline):** Dùng thử miễn phí không cần mạng hay API key.
   - **Gemini API:** Dán Gemini API key (lấy từ Google AI Studio) — mặc định chỉ lưu trong bộ nhớ phiên hiện tại trừ khi bạn bật tùy chọn ghi nhớ.
   - Hệ thống mặc định bắt đầu với `gemini-4-hydrogen` (Free-Only Guard) và **tự động chuyển dự phòng** sang các model Flash miễn phí đang khả dụng (`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-flash-lite-latest`...) nếu gặp quá tải `429`/`503` hoặc endpoint cũ `404`.
4. Nhập mô tả bằng tiếng Việt (ví dụ: *"xây dựng 1 zone hoàn chỉnh từ assets đã nạp"*) → bấm **Generate** → xem **Ghost Preview** trên Viewport → bấm **Apply** để áp dụng (có thể **Undo** 1 bước bằng `Ctrl+Z`).

---

## 📁 Cấu trúc thư mục chính

```text
.
├── index.html                        # Shell giao diện chính của World Editor
├── server.ts                         # Express + Vite server & endpoint proxy tùy chọn
├── public/world-editor/styles/       # CSS giao diện T-BEAT (tokens, layout, components, dockview)
└── world-editor/
    ├── state.js                      # WorldState (nguồn dữ liệu duy nhất)
    ├── commands.js                   # CommandManager & toàn bộ Undoable Commands / Transactions
    ├── validation.js                 # validateWorld() kiểm tra orphan, bounds, Zone, Material
    ├── storage.js                    # Atomic Save, Auto Save, Checkpoint, Manifest, Crash Recovery
    ├── viewport.js                   # Three.js Renderer, TransformControls, Terrain & Ghost Preview
    ├── folderImport.js               # Nạp thư mục .gltf + .bin + texture an toàn
    ├── thumbnails.js                 # Tạo & cache thumbnail 3D trong IndexedDB
    ├── selftest.js                   # Bộ Self-Test tự động trong trình duyệt (120 test cases)
    ├── ui.js                         # Điều phối giao diện chính & thao tác người dùng
    ├── ai/
    │   ├── modelPolicy.js            # Free-Only Guard (assertAllowedModel), Fallback Chain & Quota
    │   ├── llmClient.js              # Gemini REST client, schema adaptive (Mode A/B/Plain), Repair
    │   ├── buildPlan.js              # Tolerant Build Plan Validator & chuẩn hóa region/avoid
    │   ├── scatter.js                # Expand Build Plan deterministic theo seed & modular_building
    │   ├── assetAnalyzer.js          # Trích xuất Role, Style, Module Size, Pivot, Facing & Materials
    │   ├── catalog.js                # Chuẩn hóa Asset Catalog gửi LLM (ẩn path file nội bộ)
    │   ├── schemas.js                # JSON Schemas cho Build Plan & Asset Classification
    │   ├── preview.js                # Quản lý trạng thái Ghost Preview
    │   ├── provenance.js             # Truy vết nguồn gốc AI & Prompt History
    │   └── aiBuilder.test.mjs        # Unit test chạy bằng Node
    └── ui/
        ├── dockManager.js            # Điều khiển Dockview (Dock / Floating / Popout / Persist Layout)
        ├── layout.js                 # Quản lý kích thước, maximize & responsive workbench
        ├── menus.js                  # Thanh Menu (File, Edit, Window, Build, Help)
        ├── outliner.js               # World Outliner & lọc theo Zone
        ├── details.js                # Details Inspector (Transform, Material, Provenance)
        ├── contentBrowser.js         # Thư viện Asset 3D & nút Phân tích Role
        ├── aiSettings.js             # Cấu hình kết nối Gemini & thống kê token/quota
        └── viewportUI.js             # HUD & thanh công cụ trên Viewport
```

---

## Kiểm thử & Chất lượng

Dự án đi kèm 2 tầng kiểm thử độc lập:

1. **Unit Test (Node.js):**
   ```bash
   node --test world-editor/ai/aiBuilder.test.mjs
   ```
   Kiểm tra Asset Catalog (ẩn đường dẫn file), `validateBuildPlan`, deterministic scatter & terrain snapping, `modular_building`, `assetAnalyzer` & `set_material`, bảo mật API key, schema fallback và Free-Only Guard.

2. **Browser Self-Test (chạy trực tiếp trên WebGL + IndexedDB + Dockview):**
   - Trong ứng dụng mở menu **Help → Run Self-Test**, hoặc mở DevTools Console chạy:
     ```js
     await window.__WORLD_EDITOR__.runSelfTests();
     ```
   - Bao phủ **120 bài kiểm tra** qua tất cả giai đoạn (`P1`–`P4`, `UX-1..3`, `GEM-1..10`, `GEM2-1..4`, `P5F-1..3`, `AIM-1..3`, `DOCK-1..2`, `POP-1`).

---

<div align="center">

**T-BEAT STUDIO · World Editor** — *Ưu tiên toàn vẹn dữ liệu, xây dựng thế giới 3D trực quan trên web.*

</div>
