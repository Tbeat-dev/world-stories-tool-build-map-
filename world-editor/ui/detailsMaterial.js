/**
 * Details Panel -> "Material" Section Controller & Pure State Helpers.
 * Supports single objects, multi-selection, and Terrain / TerrainTileSet entities.
 */

import { ApplyDetailsMaterialCommand } from '../commands.js';
import { ICONS } from '../strings.js';

export function isTerrainMaterialTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.kind === 'terrain' || target.kind === 'terrainSet') return true;
  if (target.terrainId || target.terrainSetId) return true;
  if (target.type === 'terrain') return true;
  return /^terrain/i.test(String(target.name || ''));
}

function defaultColorForTarget(target, kind) {
  if (kind === 'terrain') return '#264438';
  if (kind === 'terrainSet') {
    if (target.palette === 'desert') return '#9a7544';
    if (target.palette === 'snow') return '#c7d6df';
    return '#496d45';
  }
  if (target.type === 'terrain') return '#4b8041';
  if (target.type === 'primitive') {
    const c = target.generator?.params?.color;
    if (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)) return c.toLowerCase();
    return '#cccccc';
  }
  return '#ffffff';
}

function defaultRoughnessForTarget(target, kind) {
  if (kind === 'terrain') return 0.88;
  if (kind === 'terrainSet' || target.type === 'terrain' || target.type === 'ground') return 0.9;
  if (target.type === 'primitive') return 0.55;
  return 0.6;
}

export function resolveMaterialTargetsState(worldState, {
  objectIds = [],
  terrainId = null,
  terrainSetId = null,
} = {}) {
  const entries = [];
  for (const id of objectIds || []) {
    const obj = worldState?.getObject?.(id);
    if (!obj) continue;
    entries.push({ kind: 'object', record: obj });
  }
  if (terrainId) {
    const tr = worldState?.getTerrain?.(terrainId);
    if (tr) entries.push({ kind: 'terrain', record: tr });
  }
  if (terrainSetId) {
    const ts = worldState?.getTerrainTileSet?.(terrainSetId);
    if (ts) entries.push({ kind: 'terrainSet', record: ts });
  }

  const perTarget = entries.map(({ kind, record }) => {
    const isTerrain = kind !== 'object' || isTerrainMaterialTarget(record);
    const defRepeat = isTerrain ? [20, 20] : [1, 1];
    const matRef = kind === 'object'
      ? (record.materialRef || (record.type === 'ground' ? record.generator?.params?.materialId : null) || null)
      : (record.materialRef || null);
    const mat = matRef ? worldState?.getMaterial?.(matRef) : null;
    const color = (typeof mat?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(mat.color)
      ? mat.color.toLowerCase()
      : defaultColorForTarget(record, kind));
    const roughness = Number.isFinite(Number(mat?.roughness))
      ? Math.max(0, Math.min(1, Number(mat.roughness)))
      : defaultRoughnessForTarget(record, kind);
    const repeatX = Array.isArray(mat?.uvTile) && Number.isFinite(Number(mat.uvTile[0])) && Number(mat.uvTile[0]) > 0
      ? Number(mat.uvTile[0])
      : defRepeat[0];
    const repeatY = Array.isArray(mat?.uvTile) && Number.isFinite(Number(mat.uvTile[1])) && Number(mat.uvTile[1]) > 0
      ? Number(mat.uvTile[1])
      : defRepeat[1];
    const textureAssetId = mat?.maps?.albedo?.textureAssetId || null;

    return {
      isTerrain,
      defaultRepeat: defRepeat,
      defaultColor: defaultColorForTarget(record, kind),
      defaultRoughness: defaultRoughnessForTarget(record, kind),
      materialId: mat?.materialId || null,
      color,
      roughness,
      repeatX,
      repeatY,
      textureAssetId,
    };
  });

  if (perTarget.length === 0) {
    return {
      isTerrainTarget: false,
      defaultRepeat: [1, 1],
      defaultColor: '#ffffff',
      defaultRoughness: 0.6,
      color: '#ffffff',
      colorMixed: false,
      roughness: 0.6,
      roughnessMixed: false,
      repeatX: 1,
      repeatY: 1,
      repeatXMixed: false,
      repeatYMixed: false,
      textureAssetId: null,
      textureMixed: false,
      hasAnyTexture: false,
    };
  }

  const first = perTarget[0];
  const isTerrainTarget = perTarget.some((s) => s.isTerrain);
  return {
    isTerrainTarget,
    defaultRepeat: isTerrainTarget ? [20, 20] : [1, 1],
    defaultColor: first.defaultColor,
    defaultRoughness: first.defaultRoughness,
    color: first.color,
    colorMixed: perTarget.some((s) => s.color !== first.color),
    roughness: first.roughness,
    roughnessMixed: perTarget.some((s) => Math.abs(s.roughness - first.roughness) > 1e-4),
    repeatX: first.repeatX,
    repeatY: first.repeatY,
    repeatXMixed: perTarget.some((s) => Math.abs(s.repeatX - first.repeatX) > 1e-4),
    repeatYMixed: perTarget.some((s) => Math.abs(s.repeatY - first.repeatY) > 1e-4),
    textureAssetId: first.textureAssetId,
    textureMixed: perTarget.some((s) => s.textureAssetId !== first.textureAssetId),
    hasAnyTexture: perTarget.some((s) => Boolean(s.textureAssetId)),
  };
}

export function renderMaterialSectionBody({
  container,
  ui,
  ws,
  objectIds = [],
  terrainId = null,
  terrainSetId = null,
}) {
  const state = resolveMaterialTargetsState(ws, { objectIds, terrainId, terrainSetId });
  const textureAssets = ws.getAssets().filter((a) => a.type === 'texture');
  const assignedTex = !state.textureMixed && state.textureAssetId
    ? ws.getAsset(state.textureAssetId)
    : null;

  const commit = (patch, label = 'Edit Material') => {
    try {
      ui.commandManager.execute(
        new ApplyDetailsMaterialCommand({
          objectIds,
          terrainId,
          terrainSetId,
          patch,
          defaultRepeat: state.defaultRepeat,
          defaultColor: state.defaultColor,
          defaultRoughness: state.defaultRoughness,
          label,
        })
      );
    } catch (err) {
      ui.showToast(err.message, true);
    }
  };

  // 1. Base Color
  const colorRow = document.createElement('div');
  colorRow.className = 'field-row';
  colorRow.dataset.searchTerms = 'material base color tint albedo';
  colorRow.innerHTML = `
    <div class="details-mat-color-row">
      <label class="tf-row-title" for="details-mat-color">Base Color</label>
      <div class="details-mat-color-controls">
        <span id="details-mat-color-hex" class="details-mat-hex">${ui._escape(state.colorMixed ? 'Mixed' : state.color)}</span>
        <input id="details-mat-color" type="color" value="${ui._escape(state.color)}" aria-label="Base Color" />
      </div>
    </div>
  `;
  const colorInput = colorRow.querySelector('#details-mat-color');
  const colorHexEl = colorRow.querySelector('#details-mat-color-hex');
  colorInput?.addEventListener('input', () => {
    if (colorHexEl) colorHexEl.textContent = colorInput.value.toLowerCase();
  });
  colorInput?.addEventListener('change', () => {
    commit({ color: colorInput.value }, 'Change Base Color');
  });
  container.appendChild(colorRow);

  // 2. Map (Drop / Click-to-pick Texture + X Clear button)
  const mapRow = document.createElement('div');
  mapRow.className = 'field-row';
  mapRow.dataset.searchTerms = 'material map texture albedo dropzone';

  const mapHead = document.createElement('div');
  mapHead.className = 'tf-row-head';
  mapHead.innerHTML = `<span class="tf-row-title">Map</span>`;
  mapRow.appendChild(mapHead);

  const mapControls = document.createElement('div');
  mapControls.className = 'details-mat-map-row';

  const dropBtn = document.createElement('button');
  dropBtn.type = 'button';
  dropBtn.id = 'details-mat-map-drop';
  dropBtn.className = 'details-mat-map-slot';
  dropBtn.setAttribute('aria-haspopup', 'listbox');
  dropBtn.setAttribute('aria-expanded', 'false');
  dropBtn.dataset.tooltip = 'Kéo thả texture từ Assets hoặc bấm để chọn';

  const thumbWrap = document.createElement('span');
  thumbWrap.className = 'details-mat-map-thumb';
  const cachedThumb = assignedTex ? ui.thumbnailManager?.getMemoryCached?.(assignedTex) : null;
  if (cachedThumb) {
    const img = document.createElement('img');
    img.src = cachedThumb;
    img.alt = assignedTex.name;
    thumbWrap.appendChild(img);
  } else {
    thumbWrap.innerHTML = ICONS.image || ICONS.cube || '';
  }

  const mapLabel = document.createElement('span');
  mapLabel.className = `details-mat-map-name${!assignedTex && !state.textureMixed ? ' is-empty' : ''}`;
  mapLabel.textContent = state.textureMixed
    ? 'Mixed Textures'
    : assignedTex
    ? assignedTex.name
    : 'Drop or click to choose texture';

  dropBtn.append(thumbWrap, mapLabel);

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.id = 'details-mat-map-clear';
  clearBtn.className = 'details-mat-clear-btn';
  clearBtn.textContent = 'X';
  clearBtn.setAttribute('aria-label', 'Clear Texture');
  clearBtn.dataset.tooltip = 'Gỡ texture';
  clearBtn.disabled = !state.hasAnyTexture;
  clearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    commit({ textureAssetId: null }, 'Clear Material Map');
  });

  mapControls.append(dropBtn, clearBtn);
  mapRow.appendChild(mapControls);

  const mapList = document.createElement('div');
  mapList.id = 'details-mat-map-list';
  mapList.className = 'details-mat-map-list';
  mapList.setAttribute('role', 'listbox');
  mapList.hidden = true;

  const populateMapList = () => {
    mapList.innerHTML = '';
    if (textureAssets.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'details-mat-map-empty';
      emptyEl.textContent = 'Chưa có texture trong Assets';
      mapList.appendChild(emptyEl);
      return;
    }
    for (const texAsset of textureAssets) {
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = `details-mat-map-opt${state.textureAssetId === texAsset.assetId && !state.textureMixed ? ' active' : ''}`;
      opt.setAttribute('role', 'option');
      opt.setAttribute('aria-selected', state.textureAssetId === texAsset.assetId && !state.textureMixed ? 'true' : 'false');
      opt.dataset.texId = texAsset.assetId;

      const optThumb = document.createElement('span');
      optThumb.className = 'details-mat-map-thumb';
      const thumbUrl = ui.thumbnailManager?.getMemoryCached?.(texAsset);
      if (thumbUrl) {
        const img = document.createElement('img');
        img.src = thumbUrl;
        img.alt = texAsset.name;
        optThumb.appendChild(img);
      } else {
        optThumb.innerHTML = ICONS.image || ICONS.cube || '';
      }

      const optInfo = document.createElement('span');
      optInfo.className = 'details-mat-map-opt-name';
      optInfo.textContent = texAsset.name;

      opt.append(optThumb, optInfo);
      opt.addEventListener('click', () => {
        mapList.hidden = true;
        dropBtn.setAttribute('aria-expanded', 'false');
        commit({ textureAssetId: texAsset.assetId }, 'Assign Material Map');
      });
      mapList.appendChild(opt);
    }
  };

  dropBtn.addEventListener('click', () => {
    const nextOpen = mapList.hidden;
    if (nextOpen) populateMapList();
    mapList.hidden = !nextOpen;
    dropBtn.setAttribute('aria-expanded', String(nextOpen));
  });

  const handleDragOver = (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    dropBtn.classList.add('drag-over');
  };
  dropBtn.addEventListener('dragenter', handleDragOver);
  dropBtn.addEventListener('dragover', handleDragOver);
  dropBtn.addEventListener('dragleave', (e) => {
    if (!dropBtn.contains(e.relatedTarget)) {
      dropBtn.classList.remove('drag-over');
    }
  });
  dropBtn.addEventListener('drop', (e) => {
    e.preventDefault();
    dropBtn.classList.remove('drag-over');
    const assetId =
      ui._draggedAssetId ||
      e.dataTransfer?.getData('application/x-tbeat-asset') ||
      e.dataTransfer?.getData('text/plain') ||
      '';
    const droppedAsset = assetId ? ws.getAsset(assetId.trim()) : null;
    if (!droppedAsset || droppedAsset.type !== 'texture') {
      ui.showToast('Chỉ có thể kéo thả Texture asset vào Map.', true);
      return;
    }
    commit({ textureAssetId: droppedAsset.assetId }, 'Assign Material Map');
  });

  mapRow.appendChild(mapList);
  container.appendChild(mapRow);

  // 3. Repeat X / Y
  const repeatRow = document.createElement('div');
  repeatRow.className = 'field-row';
  repeatRow.dataset.searchTerms = 'material repeat uv tiling x y scale';
  repeatRow.innerHTML = `
    <div class="tf-row-head"><span class="tf-row-title">Repeat X / Y</span></div>
    <div class="proc-vec2-grid">
      <div class="vec3-cell">
        <span class="axis-tag axis-x">X</span>
        <input id="details-mat-repeat-x" type="number" min="0.01" max="256" step="1"
          value="${state.repeatXMixed ? '' : state.repeatX}"
          placeholder="${state.repeatXMixed ? 'Mixed' : String(state.defaultRepeat[0])}"
          aria-label="Repeat X" />
      </div>
      <div class="vec3-cell">
        <span class="axis-tag axis-z">Y</span>
        <input id="details-mat-repeat-y" type="number" min="0.01" max="256" step="1"
          value="${state.repeatYMixed ? '' : state.repeatY}"
          placeholder="${state.repeatYMixed ? 'Mixed' : String(state.defaultRepeat[1])}"
          aria-label="Repeat Y" />
      </div>
    </div>
  `;
  const repXInput = repeatRow.querySelector('#details-mat-repeat-x');
  const repYInput = repeatRow.querySelector('#details-mat-repeat-y');
  const commitRepeat = () => {
    const rawX = repXInput?.value?.trim();
    const rawY = repYInput?.value?.trim();
    const nx = rawX ? Number(rawX) : state.repeatX;
    const ny = rawY ? Number(rawY) : state.repeatY;
    if (!Number.isFinite(nx) || nx <= 0 || !Number.isFinite(ny) || ny <= 0) {
      ui.showToast('Repeat X / Y phải là số dương.', true);
      return;
    }
    commit({ uvTile: [nx, ny] }, 'Change Material Repeat');
  };
  repXInput?.addEventListener('change', commitRepeat);
  repYInput?.addEventListener('change', commitRepeat);
  container.appendChild(repeatRow);

  // 4. Roughness (0–1)
  const roughRow = document.createElement('div');
  roughRow.className = 'field-row';
  roughRow.dataset.searchTerms = 'material roughness pbr shiny matte';
  roughRow.innerHTML = `
    <div class="tf-row-head"><span class="tf-row-title">Roughness</span></div>
    <div class="proc-range-row">
      <input id="details-mat-roughness-range" type="range" min="0" max="1" step="0.05"
        value="${state.roughness}" aria-label="Roughness slider" />
      <input id="details-mat-roughness" type="number" min="0" max="1" step="0.05"
        value="${state.roughnessMixed ? '' : state.roughness}"
        placeholder="${state.roughnessMixed ? 'Mixed' : '0.6'}"
        aria-label="Roughness" />
    </div>
  `;
  const roughRange = roughRow.querySelector('#details-mat-roughness-range');
  const roughNum = roughRow.querySelector('#details-mat-roughness');
  roughRange?.addEventListener('input', () => {
    if (roughNum) roughNum.value = roughRange.value;
  });
  roughRange?.addEventListener('change', () => {
    const val = Number(roughRange.value);
    if (Number.isFinite(val)) commit({ roughness: val }, 'Change Material Roughness');
  });
  roughNum?.addEventListener('change', () => {
    const val = Number(roughNum.value);
    if (!Number.isFinite(val) || val < 0 || val > 1) {
      ui.showToast('Roughness phải nằm trong [0, 1].', true);
      return;
    }
    if (roughRange) roughRange.value = String(val);
    commit({ roughness: val }, 'Change Material Roughness');
  });
  container.appendChild(roughRow);
}
