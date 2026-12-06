import { ImportAssetsCommand } from '../commands.js';
import { saveContentBlobToIDB, getContentBlobFromIDB, deleteContentBlobFromIDB } from '../storage.js';
import { detectImporter, groupDetectedFiles, sha256Hex, IMPORT_PRESETS, sniffMimeType } from './registry.js';

export const DEFAULT_IMPORT_LIMIT = 100 * 1024 * 1024;
export const DEFAULT_AUDIO_IMPORT_LIMIT = 50 * 1024 * 1024;

export async function estimateImportStorage(files) {
  if (!globalThis.navigator?.storage) return { estimate: null, persistent: null, warning: 'Storage estimate/persist không được trình duyệt hỗ trợ.' };
  let estimate = null;
  try { estimate = await navigator.storage.estimate(); } catch { /* unavailable */ }
  let persistent = null;
  try { persistent = await navigator.storage.persist(); } catch { /* optional capability */ }
  const required = files.reduce((sum, file) => sum + (file?.size || 0), 0);
  const quota = estimate?.quota || 0;
  const used = estimate?.usage || 0;
  const warning = quota > 0 && (used + required) / quota >= 0.85
    ? 'Kho trình duyệt gần đầy; hãy giải phóng dung lượng trước khi nhập nhiều Asset.'
    : null;
  return { estimate, persistent, required, warning };
}

export async function importNonModelFiles(files, {
  worldState,
  commandManager,
  settingsByType = {},
  onProgress = null,
  shouldCancel = () => false,
} = {}) {
  const fileList = [...(files || [])];
  const report = { imported: [], skipped: [], warnings: [], errors: [], deduplicated: [], canceled: false, storage: null };
  if (!fileList.length) return report;
  report.storage = await estimateImportStorage(fileList);
  if (report.storage.warning) report.warnings.push(report.storage.warning);
  const detections = [];
  for (let index = 0; index < fileList.length; index += 1) {
    if (shouldCancel()) { report.canceled = true; break; }
    const file = fileList[index];
    const detection = await detectImporter(file);
    detections.push({ ...detection, file });
    onProgress?.({ phase: 'detect', current: index + 1, total: fileList.length, file: file.name });
  }
  const existingHash = new Map(worldState.getAssets().filter((asset) => asset.hash).map((asset) => [asset.hash, asset]));
  const seenHashes = new Map();
  const pendingAssets = [];
  const stagedHashes = new Set();

  try {
    const groups = groupDetectedFiles(detections);
    for (let index = 0; index < groups.length; index += 1) {
      if (shouldCancel()) { report.canceled = true; break; }
      const group = groups[index];
      const file = group.files[0];
      if (group.type === 'unsupported' || !group.importerId) {
        report.skipped.push({ file: file.name, reason: group.warnings.join(' ') || 'Định dạng chưa hỗ trợ.' });
        continue;
      }
      const limit = group.type === 'audio' ? DEFAULT_AUDIO_IMPORT_LIMIT : DEFAULT_IMPORT_LIMIT;
      if (file.size > limit) {
        report.skipped.push({ file: file.name, reason: `Vượt giới hạn ${Math.round(limit / 1024 / 1024)} MB.` });
        continue;
      }
      const detection = detections.find((item) => item.file === file);
      const importer = detection?.importer;
      if (!importer) {
        report.skipped.push({ file: file.name, reason: 'Định dạng mesh nhận dạng được nhưng importer này chưa được triển khai trong pipeline tổng quát.' });
        continue;
      }
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const mimeType = sniffMimeType(file, detection.head);
      const presetSettings = settingsByType[group.type] || {};
      const preset = presetSettings.preset ? (IMPORT_PRESETS[presetSettings.preset] || {}) : {};
      const settings = { ...importer.defaultSettings({ name: file.name }), ...preset, ...presetSettings, preset: undefined };
      let imported;
      try {
        imported = await importer.import(file, settings, { mimeType, head: detection.head });
        const validation = importer.validate(imported);
        if (validation.length) throw new Error(validation.join(' '));
      } catch (error) {
        report.errors.push({ file: file.name, reason: error.message });
        continue;
      }
      const buffer = await file.arrayBuffer();
      const hash = await sha256Hex(buffer);
      const duplicate = existingHash.get(hash) || seenHashes.get(hash);
      if (duplicate) {
        report.deduplicated.push({ file: file.name, assetId: duplicate.assetId, hash });
        continue;
      }
      const assetId = worldState.generateAssetId();
      const name = file.name.replace(/\.[^.]+$/, '') || file.name;
      const asset = {
        assetId,
        name,
        path: `asset://sha256/${hash}`,
        type: imported.type,
        hash,
        mimeType: imported.mimeType || mimeType,
        byteLength: buffer.byteLength,
        tags: [imported.type, ...(imported.usage ? [imported.usage.toLowerCase()] : []), ...(imported.class ? [imported.class.toLowerCase()] : [])],
        size: [1, 1, 1],
        usage: imported.usage,
        importSettings: imported.settings || settings,
        source: { name: file.name, hash, mimeType },
        importMetadata: { ...importer.analyze(imported), ...Object.fromEntries(['duration', 'sampleRate', 'channels', 'class', 'width', 'height', 'sourceWidth', 'sourceHeight', 'colorSpace', 'format', 'executable', 'preview'].filter((key) => imported[key] !== undefined).map((key) => [key, imported[key]])) },
      };
      try {
        await saveContentBlobToIDB({ hash, buffer, mimeType, name: file.name });
        stagedHashes.add(hash);
      } catch (error) {
        report.errors.push({ file: file.name, reason: `Không lưu được blob: ${error.message}` });
        continue;
      }
      pendingAssets.push(asset);
      seenHashes.set(hash, asset);
      report.warnings.push(...group.warnings.map((warning) => `${file.name}: ${warning}`), ...(imported.warnings || []));
      report.imported.push({ assetId, name, type: imported.type, hash, metadata: asset.importMetadata });
      onProgress?.({ phase: 'decode', current: index + 1, total: groups.length, file: file.name });
    }
    if (report.canceled) {
      for (const hash of stagedHashes) await deleteContentBlobFromIDB(hash);
      report.imported = [];
      return report;
    }
    if (pendingAssets.length) {
      try {
        commandManager.execute(new ImportAssetsCommand({ assets: pendingAssets }));
      } catch (error) {
        for (const hash of stagedHashes) await deleteContentBlobFromIDB(hash);
        report.errors.push({ file: '(lô import)', reason: error.message });
        report.imported = [];
      }
    }
    return report;
  } catch (error) {
    for (const hash of stagedHashes) await deleteContentBlobFromIDB(hash).catch(() => {});
    report.errors.push({ file: '(lô import)', reason: error.message });
    report.imported = [];
    return report;
  }
}

export async function readAssetBlob(asset) {
  if (!asset?.hash) return null;
  return getContentBlobFromIDB(asset.hash);
}
