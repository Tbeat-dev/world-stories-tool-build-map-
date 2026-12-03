/**
 * Folder Import Scanner & URI Resolver
 * - Treats only .gltf / .glb (outside FBX/OBJ folders) as Asset candidates.
 * - Ignores .fbx and .obj files completely.
 * - Resolves relative URIs (./, ../) against the .gltf file's directory,
 *   with case-insensitive matching and closest-path basename fallback.
 * - Parses only JSON during scan (no Three.js geometry/texture loading).
 */

const MODEL_EXTS = new Set(['.gltf', '.glb']);
const IGNORED_MODEL_EXTS = new Set(['.fbx', '.obj']);
const RESOURCE_EXTS = new Set([
  '.bin',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ktx2',
]);

export function normalizePath(rawPath) {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

export function getExtension(fileName) {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : '';
}

export function getDirName(filePath) {
  const norm = normalizePath(filePath);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(0, idx) : '';
}

export function getBaseName(filePath) {
  const norm = normalizePath(filePath);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function stripExtension(fileName) {
  const base = getBaseName(fileName);
  const idx = base.lastIndexOf('.');
  return idx >= 0 ? base.slice(0, idx) : base;
}

export function isInsideIgnoredModelFolder(filePath) {
  const segments = normalizePath(filePath)
    .toLowerCase()
    .split('/')
    .slice(0, -1);
  return segments.includes('fbx') || segments.includes('obj');
}

/**
 * Resolves a relative URI against gltfDir, handling decodeURIComponent,
 * backslashes, ".", and "..".
 */
export function resolveRelativePath(baseDir, rawUri) {
  let clean = String(rawUri || '').trim();
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Keep raw if malformed % sequence
  }
  clean = clean.split('?')[0].split('#')[0].replace(/\\/g, '/');

  const combined =
    baseDir && !clean.startsWith('/') ? `${baseDir}/${clean}` : clean;
  const parts = combined.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function pathSegmentDistance(dirA, dirB) {
  const segA = dirA ? dirA.toLowerCase().split('/') : [];
  const segB = dirB ? dirB.toLowerCase().split('/') : [];
  let common = 0;
  const maxCommon = Math.min(segA.length, segB.length);
  while (common < maxCommon && segA[common] === segB[common]) {
    common += 1;
  }
  return segA.length - common + (segB.length - common);
}

export function buildFolderFileIndex(files) {
  const byLowerPath = new Map();
  const byLowerBasename = new Map();
  const modelFiles = [];
  const ignoredFiles = [];

  for (const file of Array.from(files || [])) {
    const relPath = normalizePath(file.webkitRelativePath || file.name);
    const ext = getExtension(relPath);
    const entry = {
      file,
      path: relPath,
      lowerPath: relPath.toLowerCase(),
      dir: getDirName(relPath),
      baseName: getBaseName(relPath),
      ext,
    };

    if (IGNORED_MODEL_EXTS.has(ext) || isInsideIgnoredModelFolder(relPath)) {
      if (IGNORED_MODEL_EXTS.has(ext) || MODEL_EXTS.has(ext)) {
        ignoredFiles.push(entry);
      }
      continue;
    }

    if (MODEL_EXTS.has(ext)) {
      modelFiles.push(entry);
      byLowerPath.set(entry.lowerPath, entry);
      continue;
    }

    if (RESOURCE_EXTS.has(ext)) {
      byLowerPath.set(entry.lowerPath, entry);
      const lowerBase = entry.baseName.toLowerCase();
      if (!byLowerBasename.has(lowerBase)) {
        byLowerBasename.set(lowerBase, []);
      }
      byLowerBasename.get(lowerBase).push(entry);
    }
  }

  return {
    byLowerPath,
    byLowerBasename,
    modelFiles,
    ignoredFiles,
  };
}

export function resolveGltfResource(gltfDir, rawUri, index) {
  if (!rawUri || typeof rawUri !== 'string') {
    return { skipped: true };
  }
  if (/^(data:|blob:|https?:)/i.test(rawUri.trim())) {
    return { skipped: true };
  }

  const resolvedPath = resolveRelativePath(gltfDir, rawUri);
  const lowerResolved = resolvedPath.toLowerCase();

  // 1. Exact (case-insensitive) relative path match
  if (!resolvedPath.startsWith('..') && index.byLowerPath.has(lowerResolved)) {
    return {
      skipped: false,
      entry: index.byLowerPath.get(lowerResolved),
      resolvedPath,
      warning: null,
    };
  }

  // 2. Fallback: search by basename across the entire scanned folder
  const base = getBaseName(resolvedPath).toLowerCase();
  const candidates = index.byLowerBasename.get(base) || [];
  if (candidates.length === 1) {
    return {
      skipped: false,
      entry: candidates[0],
      resolvedPath: candidates[0].path,
      warning: `Không thấy "${resolvedPath}", khớp theo tên file: "${candidates[0].path}".`,
    };
  }
  if (candidates.length > 1) {
    let best = candidates[0];
    let bestDist = pathSegmentDistance(gltfDir, best.dir);
    for (let i = 1; i < candidates.length; i += 1) {
      const dist = pathSegmentDistance(gltfDir, candidates[i].dir);
      if (dist < bestDist) {
        best = candidates[i];
        bestDist = dist;
      }
    }
    return {
      skipped: false,
      entry: best,
      resolvedPath: best.path,
      warning: `Có ${candidates.length} file trùng tên "${getBaseName(resolvedPath)}", đã chọn file gần nhất: "${best.path}".`,
    };
  }

  return {
    skipped: false,
    entry: null,
    resolvedPath,
    warning: null,
  };
}

export function generateUniqueAssetName(baseName, existingNamesSet) {
  const clean = (baseName || 'Asset').trim() || 'Asset';
  if (!existingNamesSet.has(clean)) {
    existingNamesSet.add(clean);
    return clean;
  }
  let suffix = 2;
  while (true) {
    const candidate = `${clean}_${String(suffix).padStart(2, '0')}`;
    if (!existingNamesSet.has(candidate)) {
      existingNamesSet.add(candidate);
      return candidate;
    }
    suffix += 1;
  }
}

/**
 * Scans a folder's FileList without loading Three.js geometries or textures.
 * Only parses .gltf JSON to extract and validate buffer/image URIs.
 */
export async function scanFolderForAssets(
  files,
  { existingAssetNames = [], onProgress = null, chunkSize = 10 } = {}
) {
  const index = buildFolderFileIndex(files);
  const totalModels = index.modelFiles.length;
  const okAssets = [];
  const missingAssets = [];
  const nameRegistry = new Set(existingAssetNames);

  for (let i = 0; i < totalModels; i += 1) {
    const modelEntry = index.modelFiles[i];
    if (onProgress) {
      onProgress(i + 1, totalModels, modelEntry.baseName);
    }

    const baseName = stripExtension(modelEntry.baseName);

    if (modelEntry.ext === '.glb') {
      // Quick binary header check without parsing geometry
      let validGlb = modelEntry.file.size >= 12;
      let errMsg = null;
      if (validGlb) {
        try {
          const headerBuf = await modelEntry.file.slice(0, 4).arrayBuffer();
          const magic = new DataView(headerBuf).getUint32(0, true);
          if (magic !== 0x46546c67) {
            validGlb = false;
            errMsg = 'Header GLB không hợp lệ';
          }
        } catch (err) {
          validGlb = false;
          errMsg = err.message;
        }
      } else {
        errMsg = 'File GLB quá nhỏ hoặc rỗng';
      }

      if (validGlb) {
        okAssets.push({
          kind: 'glb',
          name: generateUniqueAssetName(baseName, nameRegistry),
          path: modelEntry.path,
          mainEntry: modelEntry,
          dependencies: [],
          warnings: [],
        });
      } else {
        missingAssets.push({
          name: modelEntry.baseName,
          path: modelEntry.path,
          missingItems: [errMsg],
        });
      }
    } else {
      // .gltf — parse JSON only (no geometry/texture loading)
      try {
        const text = await modelEntry.file.text();
        const json = JSON.parse(text);
        const refs = [];
        if (Array.isArray(json.buffers)) {
          for (const buf of json.buffers) {
            if (buf && typeof buf.uri === 'string') {
              refs.push({ kind: 'buffer', uri: buf.uri });
            }
          }
        }
        if (Array.isArray(json.images)) {
          for (const img of json.images) {
            if (img && typeof img.uri === 'string') {
              refs.push({ kind: 'texture', uri: img.uri });
            }
          }
        }

        const dependencies = [];
        const missingItems = [];
        const warnings = [];
        const seenDepKeys = new Set();

        for (const ref of refs) {
          const res = resolveGltfResource(modelEntry.dir, ref.uri, index);
          if (res.skipped) continue;
          if (!res.entry) {
            const kindLabel = ref.kind === 'texture' ? 'texture' : 'buffer';
            missingItems.push(`thiếu ${kindLabel} ${ref.uri}`);
          } else {
            if (res.warning) warnings.push(res.warning);
            const resourceKey = res.entry.lowerPath;
            if (!seenDepKeys.has(resourceKey)) {
              seenDepKeys.add(resourceKey);
              dependencies.push({
                uri: ref.uri,
                kind: ref.kind,
                resourceKey,
                entry: res.entry,
              });
            }
          }
        }

        if (missingItems.length > 0) {
          missingAssets.push({
            name: modelEntry.baseName,
            path: modelEntry.path,
            missingItems,
          });
        } else {
          okAssets.push({
            kind: 'gltf',
            name: generateUniqueAssetName(baseName, nameRegistry),
            path: modelEntry.path,
            mainEntry: modelEntry,
            dependencies,
            warnings,
          });
        }
      } catch (err) {
        missingAssets.push({
          name: modelEntry.baseName,
          path: modelEntry.path,
          missingItems: [`JSON .gltf không hợp lệ (${err.message})`],
        });
      }
    }

    if ((i + 1) % chunkSize === 0 && i + 1 < totalModels) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  return {
    totalModels,
    okAssets,
    missingAssets,
    ignoredFiles: index.ignoredFiles.map((f) => f.path),
    ignoredCount: index.ignoredFiles.length,
  };
}
