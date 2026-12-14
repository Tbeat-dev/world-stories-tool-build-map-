/**
 * Map Package Adapter Registry & Unified Central-Directory ZIP Detector
 * - Inspects ZIP Central Directory WITHOUT full decompression on open/drop.
 * - Routes Sylvan/external map packages through modular adapters (e.g. sylvan_map_v1).
 */

import { openZipArchiveReader, TBEAT_PACKAGE_FORMAT } from '../packageArchive.js';

const mapPackageAdapters = new Map();

export function registerMapPackageAdapter(adapter) {
  const required = ['id', 'label', 'matchArchive', 'dryRun'];
  const missing = required.filter((key) => adapter?.[key] === undefined);
  if (missing.length) {
    throw new Error(`Map Package Adapter thiếu hợp đồng: ${missing.join(', ')}.`);
  }
  mapPackageAdapters.set(adapter.id, adapter);
  return adapter;
}

export function getMapPackageAdapter(id) {
  return mapPackageAdapters.get(id) || null;
}

export function listMapPackageAdapters() {
  return [...mapPackageAdapters.values()];
}

/**
 * Normalizes a single top-level wrapper folder if all non-empty entries sit inside `<folder>/`.
 */
export function detectZipRootPrefix(entriesMap) {
  const names = [...(entriesMap?.keys?.() || [])];
  if (names.length === 0) return '';
  if (
    entriesMap.has('map_manifest.json') ||
    entriesMap.has('manifest.json') ||
    entriesMap.has('package-manifest.json')
  ) {
    return '';
  }
  const firstSlash = names[0].indexOf('/');
  if (firstSlash <= 0) return '';
  const candidate = names[0].slice(0, firstSlash + 1);
  if (names.every((n) => n.startsWith(candidate))) {
    return candidate;
  }
  return '';
}

/**
 * Unified ZIP classification using ONLY EOCD + Central Directory (zero entry decompression).
 */
export async function detectZipPackageKind(fileOrSource) {
  const reader = await openZipArchiveReader(fileOrSource);
  const rootPrefix = detectZipRootPrefix(reader.entries);
  const hasRel = (relPath) => reader.has(`${rootPrefix}${relPath}`);

  let totalUncompressedBytes = 0;
  let totalCompressedBytes = 0;
  for (const entry of reader.entries.values()) {
    totalUncompressedBytes += entry.uncompressedSize || 0;
    totalCompressedBytes += entry.compressedSize || 0;
  }

  // 1. Check registered external Map Package adapters first
  for (const adapter of mapPackageAdapters.values()) {
    const match = adapter.matchArchive(reader, { rootPrefix, hasRel });
    if (match) {
      return {
        kind: 'map_package',
        adapterId: adapter.id,
        adapterLabel: adapter.label,
        rootPrefix,
        entryCount: reader.entries.size,
        totalUncompressedBytes,
        totalCompressedBytes,
        reader,
      };
    }
  }

  // 2. Check T-BEAT Project Package (.tbeat / legacy project zip)
  if ((hasRel('manifest.json') && hasRel('world.json')) || (hasRel('package-manifest.json') && hasRel('world.json'))) {
    return {
      kind: 'tbeat_project',
      adapterId: TBEAT_PACKAGE_FORMAT,
      adapterLabel: 'T-BEAT Project Package',
      rootPrefix,
      entryCount: reader.entries.size,
      totalUncompressedBytes,
      totalCompressedBytes,
      reader,
    };
  }

  // 3. Check Open World Cell Archive (.zip)
  if (hasRel('manifest.json')) {
    const hasCellJson = [...reader.entries.keys()].some((k) => /(^|\/)cells\/.+\.json$/i.test(k));
    if (hasCellJson) {
      return {
        kind: 'open_world_cells',
        adapterId: 'world-editor-open-world',
        adapterLabel: 'Open World Cell Archive',
        rootPrefix,
        entryCount: reader.entries.size,
        totalUncompressedBytes,
        totalCompressedBytes,
        reader,
      };
    }
  }

  return {
    kind: 'unknown_zip',
    adapterId: null,
    adapterLabel: 'ZIP không xác định định dạng',
    rootPrefix,
    entryCount: reader.entries.size,
    totalUncompressedBytes,
    totalCompressedBytes,
    reader,
  };
}

/**
 * Runs non-mutating Dry-Run inspection on a Map Package ZIP.
 */
export async function dryRunMapPackage(fileOrSource, worldState = null, options = {}) {
  try {
    const detected = options._detected || await detectZipPackageKind(fileOrSource);
    if (detected.kind !== 'map_package' || !detected.adapterId) {
      if (detected.kind === 'tbeat_project') {
        return {
          ok: false,
          redirectKind: 'tbeat_project',
          errors: ['Đây là gói dự án .tbeat (dùng Import Project Package).'],
        };
      }
      if (detected.kind === 'open_world_cells') {
        return {
          ok: false,
          redirectKind: 'open_world_cells',
          errors: ['Đây là gói Open World Cell .zip (dùng Load Open World .zip).'],
        };
      }
      return {
        ok: false,
        errors: ['Không tìm thấy map_manifest.json hoặc adapter phù hợp trong gói ZIP.'],
      };
    }
    const adapter = getMapPackageAdapter(detected.adapterId);
    if (!adapter) {
      return { ok: false, errors: [`Adapter "${detected.adapterId}" chưa được đăng ký.`] };
    }
    return await adapter.dryRun(detected.reader, worldState, {
      ...options,
      rootPrefix: detected.rootPrefix,
      totalUncompressedBytes: detected.totalUncompressedBytes,
      totalCompressedBytes: detected.totalCompressedBytes,
    });
  } catch (error) {
    if (error?.name === 'AbortError' || options?.signal?.aborted) {
      return { ok: false, canceled: true, errors: ['Đã hủy kiểm tra gói map.'] };
    }
    return { ok: false, errors: [error?.message || 'Lỗi đọc gói map ZIP.'] };
  }
}
