import { buildManifest, verifyManifest } from './storage.js';
import { validateWorld } from './validation.js';
import { getTerrainTileBounds, getTerrainTileKeys } from './terrainTiles.js';

function fnv1aHex(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createStoredZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(text);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, data.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length;
  }
  const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, files.length, true);
  view.setUint16(10, files.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, offset, true);
  const output = new Uint8Array(offset + centralSize + end.length);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, end]) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

function readStoredZip(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const files = new Map();
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    if (offset + 30 > bytes.length) throw new Error('ZIP bị cắt ở Local File Header.');
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    if (flags & 0x0008) throw new Error('ZIP dùng data descriptor không được hỗ trợ.');
    if (method !== 0) throw new Error('ZIP phải dùng kiểu Store (không nén) để import an toàn.');
    const expectedCrc = view.getUint32(offset + 14, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const size = view.getUint32(offset + 22, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length || compressedSize !== size) throw new Error('Kích thước entry ZIP không hợp lệ.');
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    if (name.startsWith('/') || name.split('/').includes('..')) throw new Error('Đường dẫn entry ZIP không an toàn.');
    const data = bytes.slice(dataStart, dataEnd);
    if (crc32(data) !== expectedCrc) throw new Error(`CRC32 không khớp cho ${name}.`);
    files.set(name, decoder.decode(data));
    offset = dataEnd;
  }
  if (!files.size) throw new Error('ZIP không có file Cell hợp lệ.');
  return files;
}

export async function exportWorldCellsZip(worldStateOrData) {
  const worldData = typeof worldStateOrData?.serializeWorld === 'function'
    ? worldStateOrData.serializeWorld()
    : worldStateOrData;
  if (worldData?.schemaVersion !== 2 || !Array.isArray(worldData.objects)) {
    return { ok: false, errors: ['Export ZIP theo Cell yêu cầu World schema v2.'] };
  }
  const cells = new Map();
  for (const object of worldData.objects) {
    if (typeof object.cellKey !== 'string') return { ok: false, errors: [`Object ${object.objectId} thiếu cellKey.`] };
    if (!cells.has(object.cellKey)) cells.set(object.cellKey, []);
    cells.get(object.cellKey).push(object);
  }
  const fileList = [];
  const descriptors = [];
  for (const [cellKey, objects] of [...cells].sort(([a], [b]) => a.localeCompare(b))) {
    objects.sort((a, b) => a.objectId.localeCompare(b.objectId));
    const path = `cells/${cellKey}.json`;
    fileList.push([path, JSON.stringify({ cellKey, objects })]);
    descriptors.push({ cellKey, path, checksum: fnv1aHex(JSON.stringify(objects)) });
  }
  const terrainTiles = [];
  const terrainTileSets = (worldData.terrainTileSets || []).map((set) => {
    const tileSet = { ...set, heightOverrides: {} };
    for (const tileKey of getTerrainTileKeys(set.worldBounds || set.legacySource?.bounds, set.tileSize, set.origin)) {
      const tileBounds = getTerrainTileBounds(set, tileKey);
      if (!tileBounds) continue;
      const heightOverrides = Object.fromEntries(Object.entries(set.heightOverrides || {})
        .filter(([gridKey]) => {
          const [x, z] = gridKey.split(',').map(Number);
          return x >= tileBounds.minX && x <= tileBounds.maxX && z >= tileBounds.minZ && z <= tileBounds.maxZ;
        })
        .sort(([a], [b]) => a.localeCompare(b)));
      if (!Object.keys(heightOverrides).length) continue;
      const path = `terrain/${encodeURIComponent(set.terrainSetId)}/${tileKey}.json`;
      const payload = { terrainSetId: set.terrainSetId, tileKey, heightOverrides };
      const text = JSON.stringify(payload);
      fileList.push([path, text]);
      terrainTiles.push({ terrainSetId: set.terrainSetId, tileKey, path, checksum: fnv1aHex(text) });
    }
    return tileSet;
  });
  const instanceGroups = new Map();
  for (const group of worldData.instanceGroups || []) {
    if (!instanceGroups.has(group.cellKey)) instanceGroups.set(group.cellKey, []);
    instanceGroups.get(group.cellKey).push(group);
  }
  const instanceGroupCells = [];
  for (const [cellKey, groups] of [...instanceGroups].sort(([a], [b]) => a.localeCompare(b))) {
    groups.sort((a, b) => a.groupId.localeCompare(b.groupId));
    const path = `groups/${cellKey}.json`;
    const text = JSON.stringify({ cellKey, groups });
    fileList.push([path, text]);
    instanceGroupCells.push({ cellKey, path, checksum: fnv1aHex(JSON.stringify(groups)) });
  }
  const instanceGroupHeaders = (worldData.instanceGroups || []).map(({ transforms, instanceIds, provenance, ...header }) => ({
    ...header,
    transforms: [],
    instanceIds: [],
    provenance: [],
  }));
  const projectManifest = await buildManifest(worldData);
  fileList.unshift(['manifest.json', JSON.stringify({
    format: 'world-editor-open-world',
    archiveVersion: 1,
    worldData: { ...worldData, objects: [], terrainTileSets, terrainTileIndex: {}, instanceGroups: instanceGroupHeaders },
    cells: descriptors,
    terrainTiles,
    instanceGroupCells,
    projectManifest,
  }, null, 2)]);
  return { ok: true, bytes: createStoredZip(fileList), cellCount: cells.size, manifest: projectManifest };
}

export async function importWorldCellsZip(input) {
  try {
    const files = readStoredZip(input);
    const archive = JSON.parse(files.get('manifest.json') || 'null');
    if (archive?.format !== 'world-editor-open-world' || archive.archiveVersion !== 1 || archive.worldData?.schemaVersion !== 2) {
      throw new Error('Manifest ZIP thiếu hoặc không đúng định dạng World v2.');
    }
    const objects = [];
    for (const cell of archive.cells || []) {
      if (typeof cell.path !== 'string' || !cell.path.startsWith('cells/')) throw new Error('Path Cell trong manifest không hợp lệ.');
      const text = files.get(cell.path);
      if (!text) throw new Error(`Thiếu dữ liệu ${cell.path}.`);
      const payload = JSON.parse(text);
      if (payload.cellKey !== cell.cellKey || !Array.isArray(payload.objects) || fnv1aHex(JSON.stringify(payload.objects)) !== cell.checksum) {
        throw new Error(`Checksum hoặc cellKey không khớp cho ${cell.cellKey}.`);
      }
      objects.push(...payload.objects);
    }
    const terrainTileSets = (archive.worldData.terrainTileSets || []).map((set) => ({
      ...set,
      heightOverrides: { ...(set.heightOverrides || {}) },
    }));
    for (const tile of archive.terrainTiles || []) {
      const text = files.get(tile.path);
      if (!text) throw new Error(`Missing terrain tile data ${tile.path}.`);
      if (fnv1aHex(text) !== tile.checksum) throw new Error(`Terrain tile checksum mismatch for ${tile.terrainSetId}:${tile.tileKey}.`);
      const payload = JSON.parse(text);
      if (payload.terrainSetId !== tile.terrainSetId || payload.tileKey !== tile.tileKey || !payload.heightOverrides || typeof payload.heightOverrides !== 'object') {
        throw new Error(`Terrain tile identity is invalid for ${tile.terrainSetId}:${tile.tileKey}.`);
      }
      const set = terrainTileSets.find((entry) => entry.terrainSetId === tile.terrainSetId);
      if (!set) throw new Error(`Terrain tile references unknown Terrain Set ${tile.terrainSetId}.`);
      Object.assign(set.heightOverrides, payload.heightOverrides);
    }
    const hydratedGroups = [];
    for (const cell of archive.instanceGroupCells || []) {
      const text = files.get(cell.path);
      if (!text) throw new Error(`Missing instance group data ${cell.path}.`);
      const payload = JSON.parse(text);
      if (payload.cellKey !== cell.cellKey || !Array.isArray(payload.groups) || fnv1aHex(JSON.stringify(payload.groups)) !== cell.checksum) {
        throw new Error(`Instance group checksum mismatch for Cell ${cell.cellKey}.`);
      }
      hydratedGroups.push(...payload.groups);
    }
    const data = { ...archive.worldData, objects, terrainTileSets, instanceGroups: hydratedGroups };
    const validation = validateWorld(data);
    if (!validation.valid) throw new Error(validation.errors.join('\n'));
    const manifestCheck = await verifyManifest(data, archive.projectManifest);
    if (!manifestCheck.valid) throw new Error(manifestCheck.errors.join('\n'));
    return { ok: true, data, cellCount: archive.cells.length, objectCount: objects.length };
  } catch (error) {
    return { ok: false, errors: [error.message] };
  }
}

export async function downloadWorldCellsZip(worldState, filename = 'world-open-world.zip') {
  const result = await exportWorldCellsZip(worldState);
  if (!result.ok) return result;
  if (typeof document === 'undefined' || typeof globalThis.URL?.createObjectURL !== 'function') {
    return { ok: false, errors: ['Tải ZIP chỉ khả dụng trong trình duyệt.'] };
  }
  const url = globalThis.URL.createObjectURL(new Blob([result.bytes], { type: 'application/zip' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => globalThis.URL.revokeObjectURL(url), 1000);
  return { ok: true, filename, cellCount: result.cellCount, manifest: result.manifest };
}
