/**
 * Centralized UI Strings & Inline SVG Icons (1.75px stroke, currentColor)
 * Language convention per UI.md: English labels for main tools/tabs,
 * Vietnamese for tooltips, notifications, modals, and empty states.
 */

export const STRINGS = {
  brandTitle: 'T-BEAT STUDIO',
  brandSub: 'GAME',
  projectName: 'WorldStories',
  dirtyLabel: 'Chưa lưu',
  comingSoon: 'Sắp có',
  runGame: 'Run Game',

  tabs: {
    worldEditor: 'World Editor',
    scene: 'Scene',
    assets: 'Assets',
    terrain: 'Terrain',
    entity: 'Entity',
    ui: 'UI',
    build: 'Build',
  },

  tools: {
    select: 'Select',
    move: 'Move',
    rotate: 'Rotate',
    scale: 'Scale',
    addObject: 'Add Object',
    arrayPlacement: 'Array',
    group: 'Group',
    ungroup: 'Ungroup',
    aiBuilder: 'AI Builder',
    undo: 'Undo',
    redo: 'Redo',
    duplicate: 'Duplicate',
    delete: 'Delete',
    save: 'Save',
    checkpoints: 'Checkpoints',
    exportJson: 'Export',
    load: 'Load',
    selfTest: 'Run Self-Test',
  },

  tooltips: {
    select: 'Chọn Object (Q)',
    move: 'Di chuyển (W)',
    rotate: 'Xoay (E)',
    scale: 'Tỉ lệ (R)',
    addObject: 'Thêm Object từ Asset đang chọn',
    aiBuilder: 'Mở AI World Builder để đề xuất bố cục World theo prompt',
    undo: 'Hoàn tác (Ctrl+Z)',
    redo: 'Làm lại (Ctrl+Y)',
    duplicate: 'Nhân bản Object đang chọn',
    delete: 'Xóa Object đang chọn (Del)',
    save: 'Lưu an toàn vào IndexedDB (Ctrl+S)',
    load: 'Nhập world.json',
    focus: 'Căn camera vào Object đang chọn (F)',
    toggleGrid: 'Bật / tắt lưới Viewport',
    toggleAxis: 'Bật / tắt trục tọa độ',
    fullscreen: 'Toàn màn hình Viewport',
    selfTest: 'Chạy bộ kiểm thử tự động',
    importGlb: 'Import .glb hoặc nhiều file (.gltf + .bin + texture)',
    importFolder: 'Quét và import hàng loạt .gltf/.glb từ thư mục',
    toggleEye: 'Bật / tắt hiển thị Object',
    copyId: 'Sao chép ID',
    scrubAxis: 'Kéo ngang trên nhãn để chỉnh nhanh (giữ Shift để chậm)',
  },

  panels: {
    hierarchy: 'Hierarchy',
    viewport: 'Viewport',
    inspector: 'Inspector',
    aiBuilder: 'AI Builder',
    assetLibrary: 'Asset Library',
    console: 'Console',
    problems: 'Problems',
    performance: 'Performance',
  },

  empty: {
    hierarchy: 'Chưa có Object nào. Bấm Add Object hoặc dùng AI Builder để tạo.',
    inspector:
      'Chọn một Object trong Hierarchy hoặc Viewport để xem và chỉnh sửa thuộc tính.',
    assets: 'Kéo thả hoặc bấm Import để thêm Asset',
    assetsNoMatch: 'Không tìm thấy Asset phù hợp.',
    problemsClean: 'WorldState sạch: không có lỗi hay cảnh báo từ validateWorld().',
  },

  aiBuilder: {
    title: 'AI World Builder',
    promptPlaceholder:
      'Ví dụ: Dựng một ngôi làng nhỏ bên bìa rừng thông, có đường mòn ở giữa và hàng rào gỗ...',
    refinePlaceholder:
      'Ví dụ: Thêm nhiều cây hơn ở bên trái, bỏ bớt đá hoặc đổi vị trí nhà...',
    noPlanYet:
      'Nhập mô tả bên trên rồi bấm Generate (hoặc Dùng Plan mẫu) để xem Preview trong Viewport.',
    historyEmpty: 'Chưa có lần dựng AI nào được Apply trong World này.',
    samplePrompts: [
      'Rừng thông nhỏ với đường mòn ở giữa',
      'Ngôi làng gỗ ven rừng có hàng rào và thùng hàng',
      'Khu cắm trại trên đồi với đá tảng và bụi cây',
    ],
  },
};

export const ICONS = {
  logo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`,
  select: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4l7 16 2.5-6.5L20 11 4 4z"/></svg>`,
  move: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/></svg>`,
  rotate: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>`,
  scale: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>`,
  sparkle: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 10.7l-5.8 1.9L12 19l-1.9-6.4L4 10.7l6.1-1.9L12 3z"/><path d="M19 3v4M21 5h-4"/></svg>`,
  robot: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 4v4M8 13h.01M16 13h.01M9 17h6"/></svg>`,
  undo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>`,
  redo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>`,
  duplicate: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>`,
  save: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/></svg>`,
  open: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  eyeOpen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20C5 20 1 12 1 12a21.8 21.8 0 0 1 5.06-6.94M9.9 4.24A10.9 10.9 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-3.17 4.74"/><path d="M1 1l22 22"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>`,
  cube: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12"/></svg>`,
  grid: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>`,
  list: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>`,
  focus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/></svg>`,
  axis: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v10l8.5 5M12 12l-8.5 5"/></svg>`,
  maximize: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>`,
  play: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  chevronDown: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`,
};
