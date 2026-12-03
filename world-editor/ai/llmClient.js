/**
 * Phase 5 — LLM Client Abstraction & Direct Gemini REST Integration
 * - Provider interface: "gemini" | "mock"
 * - API key stays in session memory by default (opt-in localStorage only)
 * - Key is sent strictly via `x-goog-api-key` header (never URL query strings)
 * - Structured JSON Schema with Mode A -> Mode B -> Simplified -> Plain JSON fallback
 * - 429/500/503 exponential backoff + Retry-After, 60s/90s AbortController timeouts
 * - Sequential Vision queue (concurrency=1, configurable delay, 3-error circuit breaker, hash cache)
 */

import {
  ASSET_CLASSIFY_SCHEMA,
  BUILD_PLAN_SCHEMA,
  SCHEMA_MODES,
  SIMPLIFIED_BUILD_PLAN_SCHEMA,
  buildGenerationConfig,
} from './schemas.js';

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_PLAN_MODEL = 'gemini-2.5-flash';
export const DEFAULT_VISION_MODEL = 'gemini-2.5-flash';

const STORAGE_SETTINGS_KEY = 'tbeat_ai_settings_v1';
const STORAGE_OPTIN_SECRET_KEY = 'tbeat_ai_optin_secret_v1';
const STORAGE_SCHEMA_MODE_KEY = 'tbeat_ai_schema_mode_v1';

export const SYSTEM_PROMPT = `Bạn là kiến trúc sư thế giới 3D cho T-BEAT STUDIO.
NHIỆM VỤ: Đọc yêu cầu của người dùng, danh sách Asset Catalog (chỉ dùng assetId có trong danh sách) và World Summary, rồi trả về DUY NHẤT một JSON Build Plan hợp lệ (KHÔNG kèm markdown fence, KHÔNG giải thích thừa).

QUY TẮC BẮT BUỘC:
1. Chỉ dùng assetId có trong Asset Catalog được cung cấp. TUYỆT ĐỐI KHÔNG tự bịa assetId.
2. Không viết code, không viết script, không sinh hàng trăm lệnh place đơn lẻ cho rừng/cỏ/đá — hãy dùng op "scatter", "line", "grid", hoặc "ring".
3. Tối đa 40 op trong mảng ops và tổng số Object sinh ra <= 500.
4. Mọi tọa độ phải nằm trong bounds của Zone đích, mọi số phải hữu hạn, scale > 0.
5. Các op được hỗ trợ:
   - "place": { "op": "place", "assetId", "position": [x,y,z], "rotation": [rx,ry,rz], "scale": [sx,sy,sz], "name" }
   - "scatter": { "op": "scatter", "assetId", "region": { "type": "rect"|"circle", "center": [x,z], "size": [w,d] | "radius": r }, "count", "minSpacing", "scaleRange": [min,max], "randomYaw": true, "avoid": [...] }
   - "line": { "op": "line", "assetId", "from": [x,y,z], "to": [x,y,z], "spacing", "alignYaw": true }
   - "grid": { "op": "grid", "assetId", "origin": [x,y,z], "rows", "cols", "spacing": [sx,sz] }
   - "ring": { "op": "ring", "assetId", "center": [x,y,z], "radius", "count", "faceCenter": true }
   - "add_light": { "op": "add_light", "kind": "directional"|"point"|"ambient", "color": "#fff7ed", "intensity": 1.0, "position": [x,y,z] }
   - "add_spawn": { "op": "add_spawn", "position": [x,y,z], "rotation": [0,0,0], "tag": "player" }
   - "add_trigger": { "op": "add_trigger", "bounds": { "min": [x,y,z], "max": [x,y,z] }, "onEnter": "...", "onExit": "..." }

CẤU TRÚC JSON TRẢ VỀ:
{
  "planId": "plan_0001",
  "summary": "Mô tả ngắn bằng tiếng Việt",
  "seed": 12345,
  "target": { "mode": "new_zone"|"add_to_zone"|"replace_zone", "zoneName": "Ten_Zone", "bounds": { "min": [-40,0,-40], "max": [40,30,40] } },
  "ops": [ ... ]
}`;

export const REPAIR_SYSTEM_PROMPT = `Bạn là trình sửa lỗi JSON Build Plan cho T-BEAT STUDIO.
NHIỆM VỤ: Nhận Build Plan bị lỗi (hoặc JSON bị hỏng/lỗi schema/sai assetId) cùng danh sách lỗi chi tiết và Asset Catalog hợp lệ.
Hãy trả về DUY NHẤT một JSON Build Plan ĐÃ SỬA HỢP LỆ (chỉ dùng assetId có trong Asset Catalog, đúng kiểu số hữu hạn, đúng bounds, <= 40 ops). Không kèm markdown fence hay giải thích.`;

export const VISION_SYSTEM_PROMPT = `Bạn là hệ thống phân loại Asset 3D cho T-BEAT STUDIO.
Quan sát các ảnh chụp model 3D được cung cấp và trả về DUY NHẤT JSON đúng schema:
{
  "category": "tree|rock|grass|bush|building|fence|prop|character|other",
  "tags": ["tag1", "tag2"],
  "placement": "ground|surface|air",
  "recommendedScale": 1.0,
  "confidence": 0.9,
  "description": "Mô tả ngắn gọn model"
}`;

export function maskApiKey(key) {
  const clean = String(key || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 4)}****…${clean.slice(-4)}`;
}

export function sanitizeSecretText(text, key = '') {
  let out = String(text ?? '');
  const cleanKey = String(key || '').trim();
  if (cleanKey) {
    out = out.split(cleanKey).join(maskApiKey(cleanKey));
  }
  // Redact any Google AI Studio key pattern (AIza...) or ?key=... query leaks
  out = out.replace(/AIza[0-9A-Za-z_-]{10,}/g, (match) => maskApiKey(match));
  out = out.replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]');
  return out;
}

function getSafeStorage(explicitStorage = null) {
  if (explicitStorage) return explicitStorage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

function readRuntimeEnvKey() {
  try {
    if (typeof globalThis !== 'undefined' && typeof globalThis.__TBEAT_GEMINI_KEY__ === 'string') {
      const k = globalThis.__TBEAT_GEMINI_KEY__.trim();
      if (k && k !== 'MY_GEMINI_API_KEY') return k;
    }
    if (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEMINI_API_KEY) {
      const k = String(import.meta.env.VITE_GEMINI_API_KEY).trim();
      if (k && k !== 'MY_GEMINI_API_KEY') return k;
    }
  } catch {
    // Ignore in plain Node
  }
  return '';
}

export function stripMarkdownFences(rawText) {
  let text = String(rawText || '').trim();
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    text = fenceMatch[1].trim();
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    text = text.slice(firstBrace, lastBrace + 1);
  }
  return text.trim();
}

export function parseJsonResponse(rawText, label = 'JSON') {
  const cleaned = stripMarkdownFences(rawText);
  if (!cleaned) {
    throw new Error(`Phản hồi từ AI rỗng, không chứa ${label}.`);
  }
  try {
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${label} phải là một object.`);
    }
    return parsed;
  } catch (err) {
    throw new Error(`Không phân tích được ${label} từ AI: ${err.message}`);
  }
}

export function parsePlanResponse(rawText) {
  return parseJsonResponse(rawText, 'JSON Build Plan');
}

export function extractTextFromGeminiResponse(data) {
  const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
  const primary = candidates[0] || null;
  const parts = Array.isArray(primary?.content?.parts) ? primary.content.parts : [];
  const textParts = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.thought === true) continue;
    if (typeof part.text === 'string' && part.text.length > 0) {
      textParts.push(part.text);
    }
  }
  return textParts.join('\n').trim();
}

const SAFETY_REASONS = new Set([
  'SAFETY',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'RECITATION',
  'SPII',
  'IMAGE_SAFETY',
]);

export function checkGeminiSafetyAndFinish(data) {
  const blockReason = data?.promptFeedback?.blockReason;
  if (blockReason) {
    const err = new Error(`Bị bộ lọc an toàn chặn (${blockReason}). Hãy điều chỉnh lại nội dung prompt.`);
    err.code = 'SAFETY_BLOCK';
    err.reason = blockReason;
    throw err;
  }

  const primary = Array.isArray(data?.candidates) ? data.candidates[0] : null;
  const finishReason = primary?.finishReason || '';
  if (SAFETY_REASONS.has(finishReason)) {
    const err = new Error(`Bị bộ lọc an toàn chặn (${finishReason}). Không thể áp dụng kết quả.`);
    err.code = 'SAFETY_BLOCK';
    err.reason = finishReason;
    throw err;
  }

  return {
    finishReason,
    truncated: finishReason === 'MAX_TOKENS',
    usage: data?.usageMetadata || {},
  };
}

export function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const raw = String(headerVal).trim();
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(60000, Math.round(secs * 1000));
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.min(60000, Math.max(0, dateMs - Date.now()));
  }
  return null;
}

export function mapGeminiHttpError({ status, apiMessage = '', rawBody = '', apiKey = '', model = '' }) {
  const msgClean = sanitizeSecretText(apiMessage || rawBody || '', apiKey);
  const lower = msgClean.toLowerCase();

  const isKeyError =
    /api[_ ]key[_ ]invalid|api key not valid|invalid api key|expired|permission_denied/i.test(lower);
  const isSchemaComplexError =
    /too many states|too complex|exceeds.*state|nesting depth|schema.*complex|constraint.*exceed/i.test(
      lower
    );
  const isSchemaFieldError =
    !isKeyError &&
    status === 400 &&
    /responseformat|responsejsonschema|responseschema|unknown name|cannot find field|invalid json payload/i.test(
      lower
    );

  if (status === 401 || status === 403 || (status === 400 && isKeyError)) {
    return {
      code: status === 400 ? 'INVALID_KEY' : 'AUTH_ERROR',
      message: 'API key không hợp lệ hoặc không có quyền truy cập Gemini API. Kiểm tra lại key trong AI Settings.',
      retryable: false,
      refreshModels: false,
      openSettings: true,
      isSchemaFieldError: false,
      isSchemaComplexError: false,
    };
  }

  if (status === 404) {
    return {
      code: 'MODEL_NOT_FOUND',
      message: `Model "${model || 'đã chọn'}" không còn khả dụng (HTTP 404). Bấm "Làm mới" để cập nhật danh sách model.`,
      retryable: false,
      refreshModels: true,
      openSettings: true,
      isSchemaFieldError: false,
      isSchemaComplexError: false,
    };
  }

  if (status === 429) {
    return {
      code: 'RATE_LIMIT',
      message: 'Vượt giới hạn tốc độ Gemini API (HTTP 429). Hệ thống đã tự chờ thử lại nhưng vẫn quá giới hạn — hãy đợi giây lát.',
      retryable: true,
      refreshModels: false,
      openSettings: false,
      isSchemaFieldError: false,
      isSchemaComplexError: false,
    };
  }

  if (status === 500 || status === 503) {
    return {
      code: 'SERVER_OVERLOADED',
      message: `Máy chủ Gemini đang quá tải tạm thời (HTTP ${status}). Vui lòng thử lại sau ít giây.`,
      retryable: true,
      refreshModels: false,
      openSettings: false,
      isSchemaFieldError: false,
      isSchemaComplexError: false,
    };
  }

  if (status === 400) {
    return {
      code: 'BAD_REQUEST',
      message: `Yêu cầu không hợp lệ (HTTP 400): ${msgClean || 'kiểm tra tham số hoặc model.'}`,
      retryable: false,
      refreshModels: false,
      openSettings: false,
      isSchemaFieldError,
      isSchemaComplexError,
    };
  }

  return {
    code: `HTTP_${status || 'ERR'}`,
    message: msgClean || `Gemini API trả về lỗi HTTP ${status}.`,
    retryable: false,
    refreshModels: false,
    openSettings: false,
    isSchemaFieldError: false,
    isSchemaComplexError: false,
  };
}

function hashStringFNV1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/**
 * Normalizes and downscales up to 4 images to <= 1024px JPEG (~0.85) for Gemini Vision.
 * Supports `{ mimeType, data, width?, height? }`, `data:image/...;base64,...` strings,
 * or browser HTMLCanvasElement / HTMLImageElement.
 */
export async function prepareVisionImages(
  images,
  { maxImages = 4, maxDim = 1024, quality = 0.85 } = {}
) {
  const list = Array.isArray(images) ? images.slice(0, maxImages) : [];
  const prepared = [];

  for (const item of list) {
    if (!item) continue;

    // 1. Data URL string
    if (typeof item === 'string') {
      const m = item.match(/^data:([^;]+);base64,(.+)$/i);
      const rawBase64 = m ? m[2] : item;
      const mimeType = m ? m[1] : 'image/jpeg';
      if (typeof document !== 'undefined' && typeof Image !== 'undefined' && m) {
        const downscaled = await downscaleDataUrlInBrowser(item, { maxDim, quality });
        prepared.push(downscaled);
      } else {
        prepared.push({ mimeType, data: rawBase64, width: maxDim, height: maxDim });
      }
      continue;
    }

    // 2. Canvas element
    if (typeof HTMLCanvasElement !== 'undefined' && item instanceof HTMLCanvasElement) {
      prepared.push(canvasToInlineData(item, { maxDim, quality }));
      continue;
    }

    // 3. Structured object { mimeType, data, width?, height? }
    if (typeof item === 'object' && typeof item.data === 'string') {
      const w = Number(item.width) || 0;
      const h = Number(item.height) || 0;
      const cleanData = item.data.replace(/^data:[^;]+;base64,/i, '');
      const mimeType = item.mimeType || 'image/jpeg';

      if (
        (w > maxDim || h > maxDim) &&
        typeof document !== 'undefined' &&
        typeof Image !== 'undefined'
      ) {
        const dataUrl = `data:${mimeType};base64,${cleanData}`;
        prepared.push(await downscaleDataUrlInBrowser(dataUrl, { maxDim, quality }));
      } else {
        prepared.push({
          mimeType,
          data: cleanData,
          width: w > 0 ? Math.min(w, maxDim) : maxDim,
          height: h > 0 ? Math.min(h, maxDim) : maxDim,
        });
      }
    }
  }

  return prepared;
}

function canvasToInlineData(canvas, { maxDim = 1024, quality = 0.85 } = {}) {
  const srcW = canvas.width || maxDim;
  const srcH = canvas.height || maxDim;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  let target = canvas;
  if (scale < 1 && typeof document !== 'undefined') {
    target = document.createElement('canvas');
    target.width = dstW;
    target.height = dstH;
    const ctx = target.getContext('2d');
    if (ctx) ctx.drawImage(canvas, 0, 0, dstW, dstH);
  }
  const url = target.toDataURL('image/jpeg', quality);
  return {
    mimeType: 'image/jpeg',
    data: url.replace(/^data:image\/jpeg;base64,/i, ''),
    width: dstW,
    height: dstH,
  };
}

function downscaleDataUrlInBrowser(dataUrl, { maxDim = 1024, quality = 0.85 } = {}) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const srcW = img.naturalWidth || img.width || maxDim;
      const srcH = img.naturalHeight || img.height || maxDim;
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      const dstW = Math.max(1, Math.round(srcW * scale));
      const dstH = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.drawImage(img, 0, 0, dstW, dstH);
      const outUrl = canvas.toDataURL('image/jpeg', quality);
      resolve({
        mimeType: 'image/jpeg',
        data: outUrl.replace(/^data:image\/jpeg;base64,/i, ''),
        width: dstW,
        height: dstH,
      });
    };
    img.onerror = () => {
      const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
      resolve({
        mimeType: m ? m[1] : 'image/jpeg',
        data: m ? m[2] : dataUrl,
        width: maxDim,
        height: maxDim,
      });
    };
    img.src = dataUrl;
  });
}

function findAssetByHints(catalog, hints, fallback) {
  for (const hint of hints) {
    const found = catalog.find(
      (a) =>
        a.assetId.toLowerCase().includes(hint) ||
        a.name.toLowerCase().includes(hint) ||
        (Array.isArray(a.tags) && a.tags.some((t) => t.toLowerCase().includes(hint)))
    );
    if (found) return found;
  }
  return fallback || null;
}

export function buildMockPlan({
  prompt = '',
  mode = 'new_zone',
  targetZone = null,
  assetCatalog = [],
  seed = 12345,
  currentPlan = null,
  refineInstruction = '',
} = {}) {
  const catalog = Array.isArray(assetCatalog) ? assetCatalog : [];
  if (catalog.length === 0) {
    throw new Error('Asset Library đang trống, không thể tạo Plan mẫu.');
  }

  const firstAsset = catalog[0];
  const tree = findAssetByHints(catalog, ['tree', 'pine', 'oak', 'forest'], firstAsset);
  const house = findAssetByHints(catalog, ['house', 'building', 'cabin', 'village'], null);
  const rock = findAssetByHints(catalog, ['rock', 'stone'], null);
  const grass = findAssetByHints(catalog, ['grass', 'fern'], null);
  const bush = findAssetByHints(catalog, ['bush', 'shrub'], null);
  const fence = findAssetByHints(catalog, ['fence', 'wall'], null);
  const crate = findAssetByHints(catalog, ['crate', 'box', 'prop'], null);

  const lower = `${prompt} ${refineInstruction}`.toLowerCase();
  const bounds = targetZone?.bounds || { min: [-40, 0, -40], max: [40, 30, 40] };
  const spanX = Math.max(20, (bounds.max[0] - bounds.min[0]) * 0.85);
  const spanZ = Math.max(20, (bounds.max[2] - bounds.min[2]) * 0.85);
  const cx = (bounds.min[0] + bounds.max[0]) * 0.5;
  const cz = (bounds.min[2] + bounds.max[2]) * 0.5;

  if (currentPlan && refineInstruction.trim()) {
    const nextPlan = JSON.parse(JSON.stringify(currentPlan));
    nextPlan.seed = Number(seed) || nextPlan.seed || 12345;
    nextPlan.planId = `plan_${nextPlan.seed}_r`;
    const refLower = refineInstruction.toLowerCase();

    if (/bỏ.*nhà|xóa.*nhà|remove.*house|no house/i.test(refLower) && house) {
      nextPlan.ops = nextPlan.ops.filter((o) => o.assetId !== house.assetId);
      nextPlan.summary = `${nextPlan.summary} (đã bỏ nhà)`;
    } else if (/nhiều cây|thêm cây|more tree/i.test(refLower) && tree) {
      nextPlan.ops.push({
        op: 'scatter',
        assetId: tree.assetId,
        region: { type: 'rect', center: [cx - spanX * 0.25, cz], size: [spanX * 0.45, spanZ * 0.8] },
        count: 35,
        minSpacing: 3.2,
        scaleRange: [0.85, 1.3],
        randomYaw: true,
      });
      nextPlan.summary = `${nextPlan.summary} (+ thêm cây)`;
    } else if (rock) {
      nextPlan.ops.push({
        op: 'scatter',
        assetId: rock.assetId,
        region: { type: 'circle', center: [cx, cz], radius: Math.min(spanX, spanZ) * 0.38 },
        count: 18,
        minSpacing: 2.2,
        scaleRange: [0.8, 1.4],
        randomYaw: true,
      });
      nextPlan.summary = `${nextPlan.summary} (+ tinh chỉnh: ${refineInstruction.slice(0, 30)})`;
    }
    return nextPlan;
  }

  const ops = [];
  const hasPath = /đường|path|trail|lối/i.test(lower);
  const wantsVillage = /làng|village|nhà|house|cắm trại|camp/i.test(lower);
  const avoid =
    hasPath || wantsVillage ? [{ type: 'rect', center: [cx, cz], size: [7, spanZ * 0.9] }] : [];

  if (tree) {
    ops.push({
      op: 'scatter',
      assetId: tree.assetId,
      region: { type: 'rect', center: [cx, cz], size: [spanX, spanZ] },
      count: wantsVillage ? 65 : 90,
      minSpacing: 3.5,
      scaleRange: [0.85, 1.28],
      randomYaw: true,
      avoid: wantsVillage
        ? [
            ...avoid,
            { type: 'circle', center: [cx + 14, cz + 6], radius: 9 },
            { type: 'circle', center: [cx - 14, cz - 8], radius: 9 },
          ]
        : avoid,
    });
  }

  if (wantsVillage && house) {
    ops.push({
      op: 'place',
      assetId: house.assetId,
      position: [cx + 14, 0, cz + 6],
      rotation: [0, -90, 0],
      scale: [1, 1, 1],
      name: 'Nha_Go_01',
    });
    ops.push({
      op: 'place',
      assetId: house.assetId,
      position: [cx - 14, 0, cz - 8],
      rotation: [0, 90, 0],
      scale: [0.95, 0.95, 0.95],
      name: 'Nha_Go_02',
    });
  }

  if (fence && (wantsVillage || /rào|fence/i.test(lower))) {
    ops.push({
      op: 'line',
      assetId: fence.assetId,
      from: [cx + 6, 0, cz - 2],
      to: [cx + 20, 0, cz - 2],
      spacing: 2.2,
      alignYaw: true,
    });
  }

  if (crate && wantsVillage) {
    ops.push({
      op: 'grid',
      assetId: crate.assetId,
      origin: [cx + 9, 0, cz + 11],
      rows: 2,
      cols: 2,
      spacing: [1.5, 1.5],
    });
  }

  if (rock) {
    ops.push({
      op: 'scatter',
      assetId: rock.assetId,
      region: { type: 'rect', center: [cx, cz], size: [spanX * 0.9, spanZ * 0.9] },
      count: 24,
      minSpacing: 2.5,
      scaleRange: [0.75, 1.4],
      randomYaw: true,
      avoid,
    });
  }

  if (bush) {
    ops.push({
      op: 'scatter',
      assetId: bush.assetId,
      region: { type: 'rect', center: [cx, cz], size: [spanX * 0.85, spanZ * 0.85] },
      count: 30,
      minSpacing: 2.0,
      scaleRange: [0.8, 1.25],
      randomYaw: true,
      avoid,
    });
  }

  if (grass) {
    ops.push({
      op: 'scatter',
      assetId: grass.assetId,
      region: { type: 'rect', center: [cx, cz], size: [spanX * 0.8, spanZ * 0.8] },
      count: 50,
      minSpacing: 1.2,
      scaleRange: [0.8, 1.3],
      randomYaw: true,
      avoid,
    });
  }

  ops.push({
    op: 'add_light',
    kind: 'directional',
    color: '#fff4d6',
    intensity: 1.2,
    position: [cx + 18, 24, cz + 14],
    name: 'Sun_Light',
  });
  ops.push({
    op: 'add_spawn',
    position: [cx, 0, Math.min(bounds.max[2] - 4, cz + spanZ * 0.4)],
    rotation: [0, 180, 0],
    tag: 'player',
    name: 'Player_Spawn',
  });

  return {
    planId: `plan_${seed}`,
    summary: prompt.trim()
      ? `Bố cục mẫu: ${prompt.trim().slice(0, 48)}`
      : 'Rừng cây nhỏ với đường mòn và điểm xuất phát',
    seed: Number(seed) || 12345,
    target: {
      mode,
      zoneId: targetZone?.zoneId || null,
      zoneName: mode === 'new_zone' ? `AI_Zone_${String(seed).slice(-3)}` : targetZone?.name || 'AI_Zone',
      bounds: {
        min: [...bounds.min],
        max: [...bounds.max],
      },
    },
    ops,
  };
}

function buildPlanUserText({
  prompt,
  mode,
  targetZone,
  worldSummary,
  assetCatalog,
  seed,
  currentPlan,
  refineInstruction,
}) {
  const payload = {
    requestType: currentPlan && refineInstruction ? 'refine_plan' : 'generate_plan',
    prompt: String(prompt || '').trim(),
    mode,
    seed: Number(seed) || 12345,
    targetZone: targetZone || null,
    worldSummary: worldSummary || {},
    assetCatalog: Array.isArray(assetCatalog) ? assetCatalog : [],
  };
  if (currentPlan && refineInstruction) {
    payload.currentPlan = currentPlan;
    payload.refineInstruction = String(refineInstruction).trim();
  }
  return (
    'Hãy lập JSON Build Plan hợp lệ theo dữ liệu sau (chỉ dùng assetId trong assetCatalog):\n\n' +
    JSON.stringify(payload, null, 2)
  );
}

function buildRepairUserText({ ctx, errors, rawResponse = '', invalidPlan = null }) {
  return (
    'Build Plan trước đó không hợp lệ. Hãy sửa tất cả các lỗi dưới đây và trả về DUY NHẤT JSON Build Plan hợp lệ:\n\n' +
    JSON.stringify(
      {
        originalPrompt: String(ctx?.prompt || '').trim(),
        mode: ctx?.mode || 'new_zone',
        seed: Number(ctx?.seed) || 12345,
        targetZone: ctx?.targetZone || null,
        worldSummary: ctx?.worldSummary || {},
        assetCatalog: Array.isArray(ctx?.assetCatalog) ? ctx.assetCatalog : [],
        validationErrors: Array.isArray(errors) ? errors : [String(errors || 'Unknown error')],
        previousPlan: invalidPlan || null,
        previousRawSnippet: rawResponse ? String(rawResponse).slice(0, 2500) : null,
      },
      null,
      2
    )
  );
}

export class AIWorldBuilderClient {
  constructor({
    fetchImpl = null,
    storage = null,
    sleepFn = null,
    randomFn = null,
    onUsage = null,
    onStateChange = null,
  } = {}) {
    this.fetchImpl = fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.storage = getSafeStorage(storage);
    this.sleepFn = sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.randomFn = randomFn || (() => Math.random());
    this.onUsage = onUsage;
    this.onStateChange = onStateChange;

    this._sessionKey = '';
    this._provider = 'gemini';
    this.modelPlan = DEFAULT_PLAN_MODEL;
    this.modelVision = DEFAULT_VISION_MODEL;
    this.temperature = 0.2;
    this.maxOutputTokens = 8192;
    this.visionDelayMs = 4000;
    this.rememberKey = false;

    this.availableModels = [];
    this.schemaModeByModel = {};
    this._activeControllers = new Set();
    this._visionCache = new Map();
    this._visionQueueChain = Promise.resolve();
    this._lastVisionCallAt = 0;
    this.visionQueuePaused = false;
    this.consecutiveVisionErrors = 0;

    this.lastStatus = 'unconfigured'; // 'unconfigured' | 'ready' | 'connected' | 'error' | 'mock'
    this.lastError = '';
    this.lastLatencyMs = null;

    this.stats = {
      requests: 0,
      promptTokens: 0,
      candidateTokens: 0,
      totalTokens: 0,
      errors: 0,
      cachedVisionHits: 0,
    };

    this._loadPersistedState();
  }

  get provider() {
    return this._provider;
  }

  set provider(val) {
    const next = val === 'mock' ? 'mock' : 'gemini';
    this._provider = next;
    this._syncStatusAfterAuthOrProviderChange();
    this._persistSettings();
    this._notifyChange();
  }

  _loadPersistedState() {
    if (!this.storage) return;
    try {
      const rawSettings = this.storage.getItem(STORAGE_SETTINGS_KEY);
      if (rawSettings) {
        const s = JSON.parse(rawSettings);
        if (s && typeof s === 'object') {
          this._provider = s.provider === 'mock' ? 'mock' : 'gemini';
          if (typeof s.modelPlan === 'string' && s.modelPlan.trim()) {
            this.modelPlan = s.modelPlan.trim();
          }
          if (typeof s.modelVision === 'string' && s.modelVision.trim()) {
            this.modelVision = s.modelVision.trim();
          }
          if (Number.isFinite(Number(s.temperature))) {
            this.temperature = Math.min(2, Math.max(0, Number(s.temperature)));
          }
          if (Number.isFinite(Number(s.maxOutputTokens))) {
            this.maxOutputTokens = Math.max(256, Math.min(65536, Number(s.maxOutputTokens)));
          }
          if (Number.isFinite(Number(s.visionDelayMs))) {
            this.visionDelayMs = Math.max(0, Math.min(60000, Number(s.visionDelayMs)));
          }
          this.rememberKey = Boolean(s.rememberKey);
        }
      }
      const rawModes = this.storage.getItem(STORAGE_SCHEMA_MODE_KEY);
      if (rawModes) {
        const parsedModes = JSON.parse(rawModes);
        if (parsedModes && typeof parsedModes === 'object') {
          this.schemaModeByModel = parsedModes;
        }
      }
      if (this.rememberKey) {
        const savedSecret = this.storage.getItem(STORAGE_OPTIN_SECRET_KEY);
        if (savedSecret && typeof savedSecret === 'string') {
          this._sessionKey = savedSecret.trim();
        }
      }
    } catch {
      // Ignore corrupt localStorage entries
    }
    this._syncStatusAfterAuthOrProviderChange();
  }

  _persistSettings() {
    if (!this.storage) return;
    try {
      const nonSecret = {
        provider: this._provider,
        modelPlan: this.modelPlan,
        modelVision: this.modelVision,
        temperature: this.temperature,
        maxOutputTokens: this.maxOutputTokens,
        visionDelayMs: this.visionDelayMs,
        rememberKey: Boolean(this.rememberKey),
      };
      this.storage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(nonSecret));
    } catch {
      // Ignore storage quota errors
    }
  }

  _persistSchemaModes() {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_SCHEMA_MODE_KEY, JSON.stringify(this.schemaModeByModel));
    } catch {
      // Ignore
    }
  }

  _syncStatusAfterAuthOrProviderChange() {
    if (this._provider === 'mock') {
      this.lastStatus = 'mock';
    } else if (!this.hasApiKey()) {
      this.lastStatus = 'unconfigured';
    } else if (this.lastStatus === 'unconfigured' || this.lastStatus === 'mock') {
      this.lastStatus = 'ready';
    }
  }

  _notifyChange() {
    if (typeof this.onStateChange === 'function') {
      try {
        this.onStateChange(this);
      } catch {
        // Never break caller
      }
    }
  }

  updateSettings(partial = {}) {
    if (!partial || typeof partial !== 'object') return;
    if (partial.provider !== undefined) {
      this._provider = partial.provider === 'mock' ? 'mock' : 'gemini';
    }
    if (typeof partial.modelPlan === 'string') {
      this.modelPlan = partial.modelPlan.trim();
    }
    if (typeof partial.modelVision === 'string') {
      this.modelVision = partial.modelVision.trim();
    }
    if (partial.temperature !== undefined && Number.isFinite(Number(partial.temperature))) {
      this.temperature = Math.min(2, Math.max(0, Number(partial.temperature)));
    }
    if (partial.maxOutputTokens !== undefined && Number.isFinite(Number(partial.maxOutputTokens))) {
      this.maxOutputTokens = Math.max(256, Math.min(65536, Math.round(Number(partial.maxOutputTokens))));
    }
    if (partial.visionDelayMs !== undefined && Number.isFinite(Number(partial.visionDelayMs))) {
      this.visionDelayMs = Math.max(0, Math.min(60000, Math.round(Number(partial.visionDelayMs))));
    }
    if (partial.rememberKey !== undefined) {
      this.rememberKey = Boolean(partial.rememberKey);
      if (this.storage) {
        try {
          if (this.rememberKey && this._sessionKey) {
            this.storage.setItem(STORAGE_OPTIN_SECRET_KEY, this._sessionKey);
          } else if (!this.rememberKey) {
            this.storage.removeItem(STORAGE_OPTIN_SECRET_KEY);
          }
        } catch {
          // Ignore
        }
      }
    }
    this._syncStatusAfterAuthOrProviderChange();
    this._persistSettings();
    this._notifyChange();
  }

  setApiKey(key, { remember = this.rememberKey } = {}) {
    const clean = String(key || '').trim();
    this._sessionKey = clean;
    this.rememberKey = Boolean(remember);

    if (this.storage) {
      try {
        if (this.rememberKey && clean) {
          this.storage.setItem(STORAGE_OPTIN_SECRET_KEY, clean);
        } else {
          this.storage.removeItem(STORAGE_OPTIN_SECRET_KEY);
        }
      } catch {
        // Ignore
      }
    }

    this.lastError = '';
    if (clean && this.lastStatus === 'error') {
      this.lastStatus = 'ready';
    }
    this._syncStatusAfterAuthOrProviderChange();
    this._persistSettings();
    this._notifyChange();
  }

  clearApiKey() {
    this._sessionKey = '';
    if (this.storage) {
      try {
        this.storage.removeItem(STORAGE_OPTIN_SECRET_KEY);
      } catch {
        // Ignore
      }
    }
    this.lastError = '';
    this.lastLatencyMs = null;
    this._syncStatusAfterAuthOrProviderChange();
    this._persistSettings();
    this._notifyChange();
  }

  getApiKey() {
    const envKey = readRuntimeEnvKey();
    if (envKey) return envKey;
    if (this._sessionKey) return this._sessionKey;
    if (this.rememberKey && this.storage) {
      try {
        const stored = this.storage.getItem(STORAGE_OPTIN_SECRET_KEY);
        if (stored) {
          this._sessionKey = stored.trim();
          return this._sessionKey;
        }
      } catch {
        // Ignore
      }
    }
    return '';
  }

  getKeySource() {
    if (readRuntimeEnvKey()) return 'env';
    if (this._sessionKey) return this.rememberKey ? 'localStorage' : 'session';
    return 'none';
  }

  hasApiKey() {
    return Boolean(this.getApiKey());
  }

  getMaskedKey() {
    return maskApiKey(this.getApiKey());
  }

  getStatusBadge() {
    if (this._provider === 'mock') {
      return { state: 'mock', label: 'Chế độ Mock' };
    }
    if (!this.hasApiKey()) {
      return { state: 'unconfigured', label: 'Chưa có key' };
    }
    if (this.lastStatus === 'error') {
      return { state: 'error', label: 'Lỗi' };
    }
    if (this.lastStatus === 'connected') {
      return { state: 'connected', label: 'Đã kết nối' };
    }
    return { state: 'ready', label: 'Đã nhập key' };
  }

  getSchemaMode(model) {
    const saved = this.schemaModeByModel[model];
    return SCHEMA_MODES.includes(saved) ? saved : 'mode_a';
  }

  setSchemaMode(model, mode) {
    if (!model || !SCHEMA_MODES.includes(mode)) return;
    this.schemaModeByModel[model] = mode;
    this._persistSchemaModes();
  }

  resetStats() {
    this.stats = {
      requests: 0,
      promptTokens: 0,
      candidateTokens: 0,
      totalTokens: 0,
      errors: 0,
      cachedVisionHits: 0,
    };
    this._notifyChange();
  }

  abortActive() {
    for (const ctrl of this._activeControllers) {
      try {
        ctrl.abort(new DOMException('Đã hủy yêu cầu AI theo thao tác người dùng.', 'AbortError'));
      } catch {
        ctrl.abort();
      }
    }
    this._activeControllers.clear();
  }

  _requireApiKey() {
    const key = this.getApiKey();
    if (!key) {
      const err = new Error(
        'Chưa cấu hình API key Google AI Studio. Hãy mở "AI Settings" để dán key hoặc chuyển sang chế độ Mock.'
      );
      err.code = 'NO_API_KEY';
      err.openSettings = true;
      throw err;
    }
    return key;
  }

  _requireFetch() {
    if (!this.fetchImpl) {
      throw new Error('Môi trường hiện tại không hỗ trợ fetch() để gọi Gemini API.');
    }
    return this.fetchImpl;
  }

  async listModels({ signal = null } = {}) {
    if (this._provider === 'mock') {
      return [];
    }
    const apiKey = this._requireApiKey();
    const fetchFn = this._requireFetch();

    const collected = [];
    let pageToken = '';
    for (let page = 0; page < 10; page += 1) {
      const url = pageToken
        ? `${GEMINI_API_BASE}/models?pageToken=${encodeURIComponent(pageToken)}`
        : `${GEMINI_API_BASE}/models`;

      const controller = new AbortController();
      this._activeControllers.add(controller);
      const timer = setTimeout(() => controller.abort(), 30000);
      const onExternalAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', onExternalAbort, { once: true });
      }

      try {
        const res = await fetchFn(url, {
          method: 'GET',
          headers: {
            'x-goog-api-key': apiKey,
          },
          signal: controller.signal,
        });
        const text = await res.text();
        let data = {};
        try {
          data = JSON.parse(text);
        } catch {
          data = {};
        }

        if (!res.ok) {
          const mapped = mapGeminiHttpError({
            status: res.status,
            apiMessage: data?.error?.message || '',
            rawBody: text,
            apiKey,
          });
          const err = new Error(mapped.message);
          Object.assign(err, mapped);
          throw err;
        }

        const models = Array.isArray(data?.models) ? data.models : [];
        for (const m of models) {
          const methods = Array.isArray(m?.supportedGenerationMethods)
            ? m.supportedGenerationMethods
            : [];
          if (!methods.includes('generateContent')) continue;
          const rawName = String(m.name || '');
          const id = rawName.replace(/^models\//, '');
          if (!id) continue;
          if (/(embed|embedding|tts|imagen|veo|aqa)/i.test(id)) continue;

          const supportsVision = !/text-only/i.test(String(m.description || ''));
          collected.push({
            id,
            name: rawName,
            displayName: m.displayName || id,
            methods,
            supportsVision,
          });
        }

        pageToken = data?.nextPageToken || '';
        if (!pageToken) break;
      } catch (err) {
        if (err?.name === 'AbortError') {
          const e = new Error('Đã hủy hoặc hết thời gian tải danh sách model.');
          e.code = 'ABORTED';
          throw e;
        }
        if (err?.code) throw err;
        const netErr = new Error(
          sanitizeSecretText(
            `Không kết nối được tới Gemini API (lỗi mạng hoặc CORS): ${err?.message || ''}`,
            apiKey
          )
        );
        netErr.code = 'NETWORK_ERROR';
        throw netErr;
      } finally {
        clearTimeout(timer);
        this._activeControllers.delete(controller);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
      }
    }

    this.availableModels = collected;
    if (collected.length > 0) {
      if (!collected.some((m) => m.id === this.modelPlan)) {
        const preferred =
          collected.find((m) => /flash/i.test(m.id)) ||
          collected.find((m) => /pro/i.test(m.id)) ||
          collected[0];
        this.modelPlan = preferred.id;
      }
      if (!collected.some((m) => m.id === this.modelVision)) {
        const preferredVision =
          collected.find((m) => m.supportsVision && /flash/i.test(m.id)) ||
          collected.find((m) => m.supportsVision) ||
          collected[0];
        this.modelVision = preferredVision.id;
      }
      this._persistSettings();
    }
    this._notifyChange();
    return collected;
  }

  async testConnection() {
    if (this._provider === 'mock') {
      this.lastStatus = 'mock';
      this.lastError = '';
      this.lastLatencyMs = 0;
      this._notifyChange();
      return { ok: true, message: 'Đang dùng chế độ Mock (offline, không gọi mạng).', latencyMs: 0, models: [] };
    }

    const started = Date.now();
    try {
      const models = await this.listModels();
      const latencyMs = Math.max(1, Date.now() - started);
      this.lastStatus = 'connected';
      this.lastError = '';
      this.lastLatencyMs = latencyMs;
      this._notifyChange();
      return {
        ok: true,
        message: `Kết nối thành công (${models.length} model khả dụng)`,
        latencyMs,
        models,
      };
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - started);
      this.lastStatus = 'error';
      this.lastError = sanitizeSecretText(err?.message || 'Kết nối thất bại', this.getApiKey());
      this.lastLatencyMs = latencyMs;
      this.stats.errors += 1;
      this._notifyChange();
      return {
        ok: false,
        message: this.lastError,
        code: err?.code || 'CONNECTION_ERROR',
        openSettings: Boolean(err?.openSettings),
        latencyMs,
      };
    }
  }

  async _callGenerateContent({
    model,
    systemInstruction,
    userParts,
    schema = null,
    simplifiedSchema = null,
    timeoutMs = 60000,
    maxRetries = 3,
    maxOutputTokensOverride = null,
    isVision = false,
  }) {
    const apiKey = this._requireApiKey();
    const fetchFn = this._requireFetch();
    const activeModel = (model || DEFAULT_PLAN_MODEL).replace(/^models\//, '');
    const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(activeModel)}:generateContent`;

    let schemaMode = this.getSchemaMode(activeModel);
    let activeSchema = schema;
    let usedSimplified = false;

    const effectiveMaxTokens = maxOutputTokensOverride || this.maxOutputTokens;
    const totalAttempts = Math.max(1, maxRetries + 1);
    let retryCount = 0;

    while (true) {
      const generationConfig = buildGenerationConfig({
        schemaMode,
        schema: activeSchema,
        temperature: this.temperature,
        maxOutputTokens: effectiveMaxTokens,
      });

      const body = {
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: 'user', parts: userParts }],
        generationConfig,
      };

      const controller = new AbortController();
      this._activeControllers.add(controller);
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      this.stats.requests += 1;
      this._notifyChange();

      try {
        const response = await fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        clearTimeout(timer);
        this._activeControllers.delete(controller);

        const rawBody = await response.text();
        let data = {};
        try {
          data = JSON.parse(rawBody);
        } catch {
          data = {};
        }

        if (!response.ok) {
          const mapped = mapGeminiHttpError({
            status: response.status,
            apiMessage: data?.error?.message || '',
            rawBody,
            apiKey,
            model: activeModel,
          });

          // Adaptive schema fallback on 400 schema/field error
          if (mapped.isSchemaComplexError && simplifiedSchema && !usedSimplified) {
            usedSimplified = true;
            activeSchema = simplifiedSchema;
            continue;
          }

          if (mapped.isSchemaFieldError || (mapped.isSchemaComplexError && usedSimplified)) {
            const idx = SCHEMA_MODES.indexOf(schemaMode);
            if (idx >= 0 && idx < SCHEMA_MODES.length - 1) {
              schemaMode = SCHEMA_MODES[idx + 1];
              if (schemaMode === 'plain_json') {
                activeSchema = null;
              }
              this.setSchemaMode(activeModel, schemaMode);
              continue;
            }
          }

          // 404 stale model -> clear & refresh model list
          if (response.status === 404) {
            if (isVision) this.modelVision = '';
            else this.modelPlan = '';
            this._persistSettings();
            try {
              await this.listModels();
            } catch {
              // Keep original 404 error message
            }
          }

          // Retry on 429 / 500 / 503 with Retry-After + exponential backoff + jitter
          if (mapped.retryable && retryCount < totalAttempts - 1) {
            retryCount += 1;
            const retryAfter = parseRetryAfterMs(response.headers?.get?.('Retry-After'));
            const baseDelay = 1000 * 2 ** (retryCount - 1);
            const jitter = Math.round(this.randomFn() * 300);
            const waitMs = retryAfter !== null ? retryAfter : baseDelay + jitter;
            await this.sleepFn(waitMs);
            continue;
          }

          this.stats.errors += 1;
          this.lastStatus = 'error';
          this.lastError = mapped.message;
          this._notifyChange();
          const err = new Error(mapped.message);
          Object.assign(err, mapped);
          throw err;
        }

        const meta = checkGeminiSafetyAndFinish(data);
        const promptTokens = Number(data?.usageMetadata?.promptTokenCount) || 0;
        const candidateTokens = Number(data?.usageMetadata?.candidatesTokenCount) || 0;
        const totalTokens =
          Number(data?.usageMetadata?.totalTokenCount) || promptTokens + candidateTokens;

        this.stats.promptTokens += promptTokens;
        this.stats.candidateTokens += candidateTokens;
        this.stats.totalTokens += totalTokens;
        this.lastStatus = 'connected';
        this.lastError = '';
        this._notifyChange();

        if (typeof this.onUsage === 'function') {
          this.onUsage({
            model: activeModel,
            schemaMode,
            promptTokens,
            candidateTokens,
            totalTokens,
            truncated: meta.truncated,
          });
        }

        const rawText = extractTextFromGeminiResponse(data);
        return {
          raw: rawText,
          model: activeModel,
          schemaMode,
          finishReason: meta.finishReason,
          truncated: meta.truncated,
          usage: {
            promptTokenCount: promptTokens,
            candidatesTokenCount: candidateTokens,
            totalTokenCount: totalTokens,
          },
        };
      } catch (err) {
        clearTimeout(timer);
        this._activeControllers.delete(controller);

        if (err?.name === 'AbortError') {
          const isUserAbort = /người dùng/i.test(String(err.message || ''));
          const abortErr = new Error(
            isUserAbort
              ? 'Đã hủy yêu cầu AI.'
              : `Hết thời gian chờ Gemini phản hồi (${Math.round(timeoutMs / 1000)} giây).`
          );
          abortErr.code = isUserAbort ? 'USER_ABORT' : 'TIMEOUT';
          throw abortErr;
        }

        if (err?.code) {
          throw err;
        }

        this.stats.errors += 1;
        this.lastStatus = 'error';
        const netMsg = sanitizeSecretText(
          `Không kết nối được tới Gemini API (lỗi mạng hoặc CORS): ${err?.message || ''}`,
          apiKey
        );
        this.lastError = netMsg;
        this._notifyChange();
        const netErr = new Error(netMsg);
        netErr.code = 'NETWORK_ERROR';
        throw netErr;
      }
    }
  }

  async generatePlan(ctx = {}) {
    if (this._provider === 'mock') {
      const plan = buildMockPlan({
        prompt: ctx.prompt,
        mode: ctx.mode,
        targetZone: ctx.targetZone,
        assetCatalog: ctx.assetCatalog,
        seed: ctx.seed,
        currentPlan: ctx.currentPlan,
        refineInstruction: ctx.refineInstruction,
      });
      const raw = JSON.stringify(plan);
      return {
        plan,
        raw,
        model: 'mock-offline',
        isMock: true,
        usage: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
      };
    }

    const userText = buildPlanUserText(ctx);
    const res = await this._callGenerateContent({
      model: ctx.model || this.modelPlan || DEFAULT_PLAN_MODEL,
      systemInstruction: SYSTEM_PROMPT,
      userParts: [{ text: userText }],
      schema: BUILD_PLAN_SCHEMA,
      simplifiedSchema: SIMPLIFIED_BUILD_PLAN_SCHEMA,
      timeoutMs: ctx.timeoutMs || 60000,
      maxRetries: ctx.maxRetries ?? 3,
      maxOutputTokensOverride: ctx.maxOutputTokens || null,
      isVision: false,
    });

    try {
      const plan = parsePlanResponse(res.raw);
      return {
        plan,
        raw: res.raw,
        model: res.model,
        schemaMode: res.schemaMode,
        truncated: res.truncated,
        usage: res.usage,
      };
    } catch (parseErr) {
      const wrapped = new Error(
        res.truncated
          ? `Phản hồi JSON bị cắt ngắn vì đạt giới hạn token (finishReason = MAX_TOKENS). Hãy tăng Max Output Tokens hoặc thử lại.`
          : parseErr.message
      );
      wrapped.code = res.truncated ? 'MAX_TOKENS_TRUNCATED' : 'INVALID_JSON';
      wrapped.rawText = res.raw;
      wrapped.truncated = res.truncated;
      wrapped.usage = res.usage;
      wrapped.model = res.model;
      throw wrapped;
    }
  }

  async repairPlan(ctx = {}, errors = []) {
    if (this._provider === 'mock') {
      const plan = buildMockPlan({
        prompt: ctx.prompt,
        mode: ctx.mode,
        targetZone: ctx.targetZone,
        assetCatalog: ctx.assetCatalog,
        seed: ctx.seed,
        currentPlan: null,
        refineInstruction: '',
      });
      return {
        plan,
        raw: JSON.stringify(plan),
        model: 'mock-offline',
        isMock: true,
        usage: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
      };
    }

    const repairText = buildRepairUserText({
      ctx,
      errors,
      rawResponse: ctx.rawText || '',
      invalidPlan: ctx.invalidPlan || null,
    });

    const bumpedMaxTokens = ctx.truncated
      ? Math.min(32768, Math.max(16384, this.maxOutputTokens * 2))
      : null;

    const res = await this._callGenerateContent({
      model: ctx.model || this.modelPlan || DEFAULT_PLAN_MODEL,
      systemInstruction: REPAIR_SYSTEM_PROMPT,
      userParts: [{ text: repairText }],
      schema: BUILD_PLAN_SCHEMA,
      simplifiedSchema: SIMPLIFIED_BUILD_PLAN_SCHEMA,
      timeoutMs: ctx.timeoutMs || 60000,
      maxRetries: ctx.maxRetries ?? 2,
      maxOutputTokensOverride: bumpedMaxTokens,
      isVision: false,
    });

    const plan = parsePlanResponse(res.raw);
    return {
      plan,
      raw: res.raw,
      model: res.model,
      usage: res.usage,
    };
  }

  resumeVisionQueue() {
    this.visionQueuePaused = false;
    this.consecutiveVisionErrors = 0;
    this._notifyChange();
  }

  clearVisionCache() {
    this._visionCache.clear();
  }

  async classifyAsset(ctx = {}) {
    const preparedImages = await prepareVisionImages(ctx.images || [], {
      maxImages: 4,
      maxDim: 1024,
      quality: 0.85,
    });

    const cacheKey = hashStringFNV1a(
      JSON.stringify({
        provider: this._provider,
        model: this._provider === 'mock' ? 'mock' : this.modelVision || DEFAULT_VISION_MODEL,
        assetId: ctx.assetId || '',
        name: ctx.name || '',
        images: preparedImages.map((img) => `${img.mimeType}:${img.data.slice(0, 128)}:${img.data.length}`),
      })
    );

    if (this._visionCache.has(cacheKey)) {
      this.stats.cachedVisionHits += 1;
      this._notifyChange();
      return this._visionCache.get(cacheKey);
    }

    if (this._provider === 'mock') {
      const lower = `${ctx.name || ''} ${ctx.assetId || ''}`.toLowerCase();
      let category = 'prop';
      if (/tree|pine|oak/.test(lower)) category = 'tree';
      else if (/rock|stone/.test(lower)) category = 'rock';
      else if (/grass|fern/.test(lower)) category = 'grass';
      else if (/bush|shrub/.test(lower)) category = 'bush';
      else if (/house|building|cabin/.test(lower)) category = 'building';
      else if (/fence|wall/.test(lower)) category = 'fence';

      const mockOut = {
        analysis: {
          category,
          tags: [category, 'mock-classified'],
          placement: 'ground',
          recommendedScale: 1.0,
          confidence: 0.95,
          description: `Mock phân loại cho ${ctx.name || ctx.assetId || 'asset'}`,
        },
        raw: '{}',
        model: 'mock-offline',
        usage: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
        imageCount: preparedImages.length,
      };
      this._visionCache.set(cacheKey, mockOut);
      return mockOut;
    }

    if (this.visionQueuePaused) {
      const pausedErr = new Error(
        'Hàng đợi phân loại ảnh đã tạm dừng sau 3 lỗi liên tiếp. Bấm "Tiếp tục" trong AI Settings để thử lại.'
      );
      pausedErr.code = 'VISION_QUEUE_PAUSED';
      throw pausedErr;
    }

    // Sequential queue with concurrency = 1 & configurable rate-limit interval
    const runTask = async () => {
      if (this.visionQueuePaused) {
        const pausedErr = new Error(
          'Hàng đợi phân loại ảnh đã tạm dừng sau 3 lỗi liên tiếp.'
        );
        pausedErr.code = 'VISION_QUEUE_PAUSED';
        throw pausedErr;
      }

      if (this._lastVisionCallAt > 0 && this.visionDelayMs > 0) {
        const elapsed = Date.now() - this._lastVisionCallAt;
        if (elapsed < this.visionDelayMs) {
          await this.sleepFn(this.visionDelayMs - elapsed);
        }
      }

      const parts = [
        {
          text:
            `Phân loại Asset 3D sau và trả về JSON:\n` +
            JSON.stringify({
              assetId: ctx.assetId || '',
              name: ctx.name || '',
              existingTags: ctx.tags || [],
              size: ctx.size || null,
            }),
        },
        ...preparedImages.map((img) => ({
          inlineData: {
            mimeType: img.mimeType,
            data: img.data,
          },
        })),
      ];

      try {
        this._lastVisionCallAt = Date.now();
        const res = await this._callGenerateContent({
          model: ctx.model || this.modelVision || DEFAULT_VISION_MODEL,
          systemInstruction: VISION_SYSTEM_PROMPT,
          userParts: parts,
          schema: ASSET_CLASSIFY_SCHEMA,
          simplifiedSchema: ASSET_CLASSIFY_SCHEMA,
          timeoutMs: ctx.timeoutMs || 90000,
          maxRetries: ctx.maxRetries ?? 3,
          isVision: true,
        });
        this._lastVisionCallAt = Date.now();
        this.consecutiveVisionErrors = 0;

        const analysis = parseJsonResponse(res.raw, 'JSON phân loại Asset');
        const out = {
          analysis,
          raw: res.raw,
          model: res.model,
          usage: res.usage,
          imageCount: preparedImages.length,
        };
        this._visionCache.set(cacheKey, out);
        return out;
      } catch (err) {
        this.consecutiveVisionErrors += 1;
        if (this.consecutiveVisionErrors >= 3) {
          this.visionQueuePaused = true;
          this._notifyChange();
        }
        throw err;
      }
    };

    const queued = this._visionQueueChain.then(runTask, runTask);
    this._visionQueueChain = queued.catch(() => {});
    return queued;
  }
}

export const llmClient = new AIWorldBuilderClient();
