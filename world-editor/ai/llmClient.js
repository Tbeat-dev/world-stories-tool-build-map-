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
  SIMPLIFIED_WORLD_BLUEPRINT_SCHEMA,
  WORLD_BLUEPRINT_SCHEMA,
  buildGenerationConfig,
} from './schemas.js';
import {
  ALLOWED_FREE_MODELS,
  DEFAULT_FREE_DAILY_LIMIT,
  FALLBACK_MODEL_CHAIN,
  HYDROGEN_MODEL_ID,
  assertAllowedModel,
  filterAllowedFreeModels,
  getFallbackModels,
  incrementFreeQuotaUsage,
  isAllowedFreeModel,
  readFreeQuotaUsage,
} from './modelPolicy.js';
import {
  buildGeneratorCatalogForLLM,
  normalizeSmartGenerateConfig,
} from './generators/registry.js';
import { createMockWorldBlueprint } from './worldBlueprint.js';
import {
  AI_BUILDER_ART_DIRECTION_PROFILE,
  AI_BUILDER_ART_DIRECTION_SKILL,
} from './artDirectionSkill.js';

export {
  ALLOWED_FREE_MODELS,
  DEFAULT_FREE_DAILY_LIMIT,
  FALLBACK_MODEL_CHAIN,
  HYDROGEN_MODEL_ID,
  assertAllowedModel,
  isAllowedFreeModel,
};

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_PLAN_MODEL = HYDROGEN_MODEL_ID;
export const DEFAULT_VISION_MODEL = HYDROGEN_MODEL_ID;

const STORAGE_SETTINGS_KEY = 'tbeat_ai_settings_v1';
const STORAGE_OPTIN_SECRET_KEY = 'tbeat_ai_optin_secret_v1';
const STORAGE_SCHEMA_MODE_KEY = 'tbeat_ai_schema_mode_v1';

const BUILD_PLAN_SYSTEM_PROMPT = `Bạn là kiến trúc sư thế giới 3D cho T-BEAT STUDIO.
NHIỆM VỤ: Đọc yêu cầu của người dùng, kích thước ZONE hiện tại, danh sách Asset Catalog (chỉ dùng assetId có trong danh sách) và World Summary, rồi trả về DUY NHẤT một JSON Build Plan hợp lệ (KHÔNG kèm markdown fence, KHÔNG giải thích thừa).

QUY TẮC BẮT BUỘC:
1. Chỉ dùng assetId có trong Asset Catalog được cung cấp. TUYỆT ĐỐI KHÔNG tự bịa assetId.
2. Không viết code, không viết script, không sinh hàng trăm lệnh place đơn lẻ cho rừng/cỏ/đá — hãy dùng op "scatter", "line", "grid", hoặc "ring".
3. Tối đa 40 op trong mảng ops. Mọi số phải hữu hạn, scale > 0.
4. PHỦ TOÀN BỘ ZONE (BẮT BUỘC khi mode là whole_zone / replace_zone / add_to_zone):
   - Khi người dùng không khoanh vùng hẹp, phải phủ TOÀN BỘ ZONE trong trường ZONE.bounds (W × D mét, diện tích area_ha).
   - Luôn ưu tiên hệ tọa độ chuẩn hóa relative: true (u, v ∈ [0, 1], với [0.5, 0.5] là tâm Zone) HOẶC đúng tọa độ mét trong ZONE.bounds. KHÔNG mặc định chỉ rải trong [-40, 40].
   - Với generate "ground" hoặc "terrain", đặt "coverZone": true (app tự tính kích thước = 100% Zone).
   - Với "scatter", ưu tiên dùng "density" (mật độ trên ha, ví dụ 80–160 cây/ha) và "coverage" (0..1) cùng "region": { "type": "rect", "relative": true, "center": [0.5, 0.5], "size": [0.92, 0.92] }; app sẽ tự tính count = density * area.
5. Các op được hỗ trợ:
   - "place": { "op": "place", "assetId", "relative": true|false, "position": [u_or_x, y, v_or_z], "rotation": [rx,ry,rz], "scale": [sx,sy,sz], "name" }
   - "scatter": { "op": "scatter", "assetId", "region": { "type": "rect"|"circle", "relative": true|false, "center": [u_or_x, v_or_z], "size": [wu_or_w, du_or_d] | "radius": r }, "density": 90, "densityUnit": "per_ha", "coverage": 0.9, "count": 90, "minSpacing": 3.5, "scaleRange": [min,max], "randomYaw": true, "avoid": [...] }
   - "line": { "op": "line", "assetId", "relative": true|false, "from": [x,y,z], "to": [x,y,z], "spacing", "alignYaw": true }
   - "grid": { "op": "grid", "assetId", "relative": true|false, "origin": [x,y,z], "rows", "cols", "spacing": [sx,sz] }
   - "ring": { "op": "ring", "assetId", "relative": true|false, "center": [x,y,z], "radius", "count", "faceCenter": true }
   - "modular_building": { "op": "modular_building", "name": "Ten_Nha", "relative": true|false, "origin": [x,y,z], "cols": 2, "depthCols": 2, "floors": 1, "rotationY": 0, "parts": { "wall": "assetId", "door": "assetId", "window": "assetId", "corner": "assetId", "floor": "assetId", "roof": "assetId" } }
   - "set_material": { "op": "set_material", "materialId": "mat_id", "name": "Ten_Vat_Lieu", "color": "#b45309", "roughness": 0.7, "metalness": 0.1, "role": "wall|roof|...", "assetId": "...", "targetName": "..." }
   - "add_light": { "op": "add_light", "kind": "directional"|"point"|"ambient", "color": "#fff7ed", "intensity": 1.0, "position": [x,y,z] }
   - "add_spawn": { "op": "add_spawn", "relative": true|false, "position": [x,y,z], "rotation": [0,0,0], "tag": "player" }
   - "add_trigger": { "op": "add_trigger", "bounds": { "min": [x,y,z], "max": [x,y,z] }, "onEnter": "...", "onExit": "..." }
   - "generate" (CHỈ dùng khi Smart Generate được bật trong ngữ cảnh): { "op": "generate", "generator": "ground|terrain|water|path|primitive|environment", "params": { "coverZone": true, ... } }. Với "environment", có thể thêm "time": { "mode": "astronomical", "timeOfDay": 0..24, "dayLengthSec": 600, "playing": false, "latitude": 21 }, "tod": { "profile": "stylized_fantasy|realistic_day|noir_twilight|arctic_aurora" }, "weather": { "cloudCoverage": 0..1, "fogBoost": 0..1 }, "sky": { "style": "stylized|physical" }.
6. Nếu người dùng yêu cầu loại đối tượng không có trong Asset Catalog và cũng không có bộ sinh phù hợp đang bật, liệt kê vào mảng "missing": [{"what":"...", "suggestion":"..."}]. Luôn ưu tiên Asset trong Asset Catalog trước bộ sinh Smart Generate.

CẤU TRÚC JSON TRẢ VỀ:
{
  "planId": "plan_0001",
  "summary": "Mô tả ngắn bằng tiếng Việt",
  "seed": 12345,
  "target": { "mode": "whole_zone"|"new_zone"|"add_to_zone"|"replace_zone", "zoneId": "...", "zoneName": "Ten_Zone", "bounds": { "min": [-50,0,-50], "max": [50,50,50] } },
  "ops": [ ... ],
  "missing": []
}`;

export const SYSTEM_PROMPT = `${BUILD_PLAN_SYSTEM_PROMPT}\n\n${AI_BUILDER_ART_DIRECTION_SKILL}`;

const REPAIR_BUILD_PLAN_SYSTEM_PROMPT = `Bạn là trình sửa lỗi JSON Build Plan cho T-BEAT STUDIO.
NHIỆM VỤ: Nhận Build Plan bị lỗi (hoặc JSON bị hỏng/lỗi schema/sai assetId/op không hợp lệ) cùng danh sách lỗi chi tiết và Asset Catalog hợp lệ.
Lưu ý: region.type trong scatter/avoid chỉ dùng "rect" (center [x,z], size [w,d]) hoặc "circle" (center [x,z], radius). Với nhà lắp ghép nhiều mảnh hãy dùng op "modular_building".
Hãy trả về DUY NHẤT một JSON Build Plan ĐÃ SỬA HỢP LỆ (chỉ dùng assetId có trong Asset Catalog, đúng kiểu số hữu hạn, đúng bounds, <= 40 ops). Không kèm markdown fence hay giải thích.`;

export const REPAIR_SYSTEM_PROMPT = `${REPAIR_BUILD_PLAN_SYSTEM_PROMPT}\n\n${AI_BUILDER_ART_DIRECTION_SKILL}`;

export const VISION_SYSTEM_PROMPT = `Bạn là hệ thống phân loại Asset 3D cho T-BEAT STUDIO.
Quan sát các ảnh chụp model 3D được cung cấp và trả về DUY NHẤT JSON đúng schema:
{
  "category": "tree|rock|grass|bush|building|fence|prop|character|other",
  "role": "wall|corner|door|window|floor|roof|pillar|stairs|tree|rock|grass|bush|fence|building|prop|character|other",
  "style": "brick|stone|wood|metal|medieval|modern|nature|standard",
  "tags": ["tag1", "tag2"],
  "placement": "ground|surface|air",
  "recommendedScale": 1.0,
  "confidence": 0.9,
  "description": "Mô tả ngắn gọn model"
}`;

const WORLD_BLUEPRINT_BASE_SYSTEM_PROMPT = `You are the macro world planner for a continuous 3D world.
Return only one valid JSON WorldBlueprint, with no markdown or extra explanation.
The biome grid rows run north to south. Use only biome names in the schema. Settlements use in-world X/Z coordinates; roads connect two settlement names; rivers use an in-world X/Z polyline; Regions use simple polygons that do not self-intersect.
Keep every coordinate inside the supplied worldBounds. Do not emit detailed Object placements here. The app will divide this macro plan into Cells and ask for a separate local Build Plan using neighboring biome labels, clipped road/river segments, and a stable per-Cell seed.
Keep the grid at or below 32x32, with at most 64 settlements, 256 roads, 128 rivers, and 64 Regions.`;

export const WORLD_BLUEPRINT_SYSTEM_PROMPT = `${WORLD_BLUEPRINT_BASE_SYSTEM_PROMPT}\n\n${AI_BUILDER_ART_DIRECTION_SKILL}`;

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
  // Redact Google AI Studio / Vertex key patterns (AIza..., AQ....) or ?key=... query leaks
  out = out.replace(/AIza[0-9A-Za-z_-]{10,}/g, (match) => maskApiKey(match));
  out = out.replace(/\bAQ\.[0-9A-Za-z._-]{12,}/g, (match) => maskApiKey(match));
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
  smartGenerate = null,
} = {}) {
  const catalog = Array.isArray(assetCatalog) ? assetCatalog : [];
  const sg = smartGenerate ? normalizeSmartGenerateConfig(smartGenerate) : null;
  if (catalog.length === 0 && sg?.enabled && sg.groups.terrain_ground) {
    const bounds = targetZone?.bounds || { min: [-40, 0, -40], max: [40, 30, 40] };
    const lower = `${prompt} ${refineInstruction}`.toLowerCase();
    const hills = /hill|mountain|hills|mountains|đồi|núi/i.test(lower);
    const size = [Math.max(1, bounds.max[0] - bounds.min[0]), Math.max(1, bounds.max[2] - bounds.min[2])];
    const center = [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[2] + bounds.max[2]) / 2];
    return {
      planId: `plan_${Number(seed) || 12345}`,
      summary: `Biome foundation: ${String(prompt).slice(0, 72)}`,
      seed: Number(seed) || 12345,
      target: { mode, zoneId: targetZone?.zoneId || null, zoneName: targetZone?.name || 'World Cell', bounds: { min: [...bounds.min], max: [...bounds.max] } },
      ops: [{
        op: 'generate',
        generator: hills ? 'terrain' : 'ground',
        params: hills
          ? { size, center, resolution: 65, maxHeight: 24, palette: 'meadow', waterLevel: null }
          : { size, center, preset: 'grass', tile: 4, edgeFade: 4 },
      }],
      missing: [],
    };
  }
  if (catalog.length === 0) {
    throw new Error('Asset Library đang trống, không thể tạo Plan mẫu.');
  }

  const firstAsset = catalog[0];
  const tree = findAssetByHints(catalog, ['tree', 'pine', 'oak', 'forest'], firstAsset);
  const house = findAssetByHints(catalog, ['house', 'building', 'cabin', 'village'], null);
  const rock = findAssetByHints(catalog, ['rock', 'stone'], null);
  const grass = findAssetByHints(catalog, ['grass', 'fern'], null);
  const bush = findAssetByHints(catalog, ['bush', 'shrub'], null);
  const fence = findAssetByHints(catalog, ['fence', 'railing'], null);
  const wallMod = findAssetByHints(catalog, ['wall', 'modular', 'brick', 'exterior'], null);
  const doorMod = findAssetByHints(catalog, ['door', 'entrance'], null);
  const windowMod = findAssetByHints(catalog, ['window'], null);
  const floorMod = findAssetByHints(catalog, ['floor', 'slab'], null);
  const roofMod = findAssetByHints(catalog, ['roof'], null);
  const crate = findAssetByHints(catalog, ['crate', 'box', 'prop'], null);

  const lower = `${prompt} ${refineInstruction}`.toLowerCase();
  const bounds = targetZone?.bounds || { min: [-50, 0, -50], max: [50, 50, 50] };
  const zoneW = Math.max(20, bounds.max[0] - bounds.min[0]);
  const zoneD = Math.max(20, bounds.max[2] - bounds.min[2]);
  const areaHa = Math.max(0.1, (zoneW * zoneD) / 10000);
  const spanX = Math.max(20, zoneW * 0.92);
  const spanZ = Math.max(20, zoneD * 0.92);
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
        region: { type: 'rect', relative: true, center: [0.35, 0.5], size: [0.6, 0.88] },
        density: 40,
        densityUnit: 'per_ha',
        count: Math.max(25, Math.round(40 * areaHa * 0.6 * 0.88)),
        minSpacing: 3.2,
        scaleRange: [0.85, 1.3],
        randomYaw: true,
      });
      nextPlan.summary = `${nextPlan.summary} (+ thêm cây)`;
    } else if (rock) {
      nextPlan.ops.push({
        op: 'scatter',
        assetId: rock.assetId,
        region: { type: 'circle', relative: true, center: [0.5, 0.5], radius: 0.44 },
        density: 24,
        densityUnit: 'per_ha',
        count: Math.max(18, Math.round(24 * areaHa)),
        minSpacing: 2.2,
        scaleRange: [0.8, 1.4],
        randomYaw: true,
      });
      nextPlan.summary = `${nextPlan.summary} (+ tinh chỉnh: ${refineInstruction.slice(0, 30)})`;
    }
    return nextPlan;
  }

  const ops = [];
  const missing = [];
  const hasPathWord = /đường|path|trail|lối/i.test(lower);
  const wantsModular = /modular|lắp ghép|ghép khối/i.test(lower);
  const wantsVillage = /làng|village|nhà|house|cắm trại|camp|building/i.test(lower);
  const wantsHill = /đồi|núi|địa hình|thung lũng|terrain|hill|mountain|valley|dốc/i.test(lower);
  const wantsWater = /hồ|biển|sông|suối|đầm|nước|lake|sea|river|swamp|water/i.test(lower);
  const wantsBridgeOrTower = /cầu|tháp|tượng|bridge|tower|statue/i.test(lower);

  if (sg && sg.enabled) {
    if (sg.groups.terrain_ground) {
      if (wantsHill) {
        const flatAreas = [];
        if (wantsVillage) {
          flatAreas.push({ type: 'circle', center: [cx, cz], radius: 14, height: 4.5, blend: 6 });
        }
        if (wantsWater && sg.groups.water) {
          flatAreas.push({
            type: 'circle',
            center: [cx - spanX * 0.24, cz + spanZ * 0.22],
            radius: Math.max(12, Math.min(spanX, spanZ) * 0.16),
            height: 0.4,
            blend: 5,
          });
        }
        const palette = /sa mạc|cát|desert|sand/i.test(lower)
          ? 'desert'
          : /tuyết|băng|snow/i.test(lower)
          ? 'snow'
          : /núi đá|đá|rocky/i.test(lower)
          ? 'rocky'
          : /núi lửa|volcanic|dung nham/i.test(lower)
          ? 'volcanic'
          : 'meadow';
        ops.push({
          op: 'generate',
          generator: 'terrain',
          params: {
            coverZone: true,
            size: [Math.round(zoneW), Math.round(zoneD)],
            center: [cx, cz],
            resolution: 65,
            maxHeight: 16,
            palette,
            flatAreas,
            waterLevel: wantsWater && sg.groups.water ? 1.8 : null,
          },
        });
      } else {
        const preset = /cát|sa mạc|sand|desert/i.test(lower)
          ? 'sand'
          : /tuyết|snow/i.test(lower)
          ? 'snow'
          : /đá|stone/i.test(lower)
          ? 'stone'
          : /nhựa|đô thị|asphalt|city/i.test(lower)
          ? 'asphalt'
          : /bùn|đầm|mud/i.test(lower)
          ? 'mud'
          : 'grass';
        ops.push({
          op: 'generate',
          generator: 'ground',
          params: {
            coverZone: true,
            size: [Math.round(zoneW), Math.round(zoneD)],
            center: [cx, cz],
            preset,
            tile: 4,
            edgeFade: 4,
          },
        });
      }
    }

    if (sg.groups.environment) {
      const timeOfDay = /hoàng hôn|chiều|dusk|sunset|golden/i.test(lower)
        ? 'dusk'
        : /đêm|tối|night|sao|trăng|moon|star|twilight/i.test(lower)
        ? 'night'
        : /bình minh|sáng sớm|dawn|sunrise/i.test(lower)
        ? 'dawn'
        : /u ám|mây|sương|overcast|fog/i.test(lower)
        ? 'overcast'
        : 'day';
      const wantsCycle = /chu kỳ|ngày đêm|day.?night|cycle|trăng|sao|twilight|hoàng hôn|bình minh|arctic|cực quang|stylized/i.test(lower);
      const envParams = { timeOfDay };
      if (wantsCycle) {
        const hoursByTod = { dawn: 5.75, day: 10.5, dusk: 18.0, night: 22.0, overcast: 13.0 };
        const profile = /arctic|tuyết|cực|aurora|băng/i.test(lower)
          ? 'arctic_aurora'
          : /noir|twilight|ma quái|u ám|kinh dị/i.test(lower)
          ? 'noir_twilight'
          : /tả thực|realistic|chân thực/i.test(lower)
          ? 'realistic_day'
          : 'stylized_fantasy';
        envParams.sky = { style: profile === 'realistic_day' ? 'physical' : 'stylized' };
        envParams.time = {
          mode: 'astronomical',
          timeOfDay: hoursByTod[timeOfDay] ?? 10.5,
          latitude: /arctic|tuyết|băng|cực/i.test(lower) ? 68 : 21,
          dayLengthSec: 600,
          playing: /chu kỳ|cycle|chạy ngày đêm/i.test(lower),
        };
        envParams.tod = { profile, interp: 'smoothstep', curves: {} };
        envParams.weather = {
          cloudCoverage: /u ám|overcast|bão|mưa/i.test(lower) ? 0.78 : 0.38,
          sunOcclusion: /u ám|overcast/i.test(lower) ? 0.55 : 0,
          fogBoost: /sương|fog|mist/i.test(lower) ? 0.5 : 0,
        };
        envParams.celestial = {
          moon: { phaseMode: 'manual', phase: /trăng tròn|full moon/i.test(lower) ? 0.5 : 0.25 },
          stars: { enabled: true, density: 1.0, brightness: 1.0 },
        };
      }
      ops.push({
        op: 'generate',
        generator: 'environment',
        params: envParams,
      });
    }

    if (sg.groups.water && wantsWater) {
      const waterPreset = /biển|sea|ocean/i.test(lower)
        ? 'sea'
        : /đầm|swamp/i.test(lower)
        ? 'swamp'
        : 'lake';
      ops.push({
        op: 'generate',
        generator: 'water',
        params: {
          level: wantsHill ? 1.8 : 0.25,
          size: [Math.round(spanX * 0.42), Math.round(spanZ * 0.4)],
          center: [cx - spanX * 0.24, cz + spanZ * 0.22],
          preset: waterPreset,
          opacity: 0.72,
        },
      });
    } else if (wantsWater && !sg.groups.water) {
      missing.push({
        what: 'Mặt nước (Hồ / Biển)',
        suggestion: 'Bật nhóm "Nước" trong Smart Generate hoặc import asset nước.',
      });
    }

    if (sg.groups.path && hasPathWord) {
      ops.push({
        op: 'generate',
        generator: 'path',
        params: {
          points: [
            [cx - spanX * 0.42, cz - spanZ * 0.35],
            [cx - spanX * 0.08, cz - spanZ * 0.08],
            [cx + spanX * 0.14, cz - spanZ * 0.02],
            [cx + spanX * 0.42, cz - spanZ * 0.18],
          ],
          width: 3.5,
          preset: /đá|stone|cobble/i.test(lower) ? 'cobble' : 'dirt',
          conform: true,
          carveDepth: 0.25,
          edgeNoise: 0.2,
        },
      });
    }

    if (wantsBridgeOrTower) {
      if (sg.groups.primitive) {
        ops.push({
          op: 'generate',
          generator: 'primitive',
          name: 'Generated_Tower',
          params: {
            shape: 'cylinder',
            size: [3, 8, 3],
            position: [cx - 8, 0, cz + 8],
            materialPreset: 'stone',
          },
        });
        missing.push({
          what: 'Asset tháp/cầu chi tiết',
          suggestion: 'Đã tạm dựng bằng khối cơ bản; hãy import model GLB chuyên dụng để thay thế.',
        });
      } else {
        missing.push({
          what: 'Asset cầu hoặc tháp',
          suggestion: 'Bật "Khối cơ bản" trong Smart Generate hoặc import thêm GLB.',
        });
      }
    }
  } else if (wantsVillage && !house) {
    missing.push({
      what: 'Asset nhà (House)',
      suggestion: 'Import model nhà GLB hoặc bật Khối cơ bản trong Smart Generate.',
    });
  }

  const avoid =
    hasPathWord || wantsVillage || wantsModular
      ? [{ type: 'rect', center: [cx, cz], size: [7, spanZ * 0.9] }]
      : [];

  if (wantsModular || (wantsVillage && wallMod && !house)) {
    const parts = {};
    if (wallMod || house || fence || firstAsset) parts.wall = (wallMod || house || fence || firstAsset).assetId;
    if (doorMod) parts.door = doorMod.assetId;
    if (windowMod) parts.window = windowMod.assetId;
    if (floorMod) parts.floor = floorMod.assetId;
    if (roofMod) parts.roof = roofMod.assetId;
    ops.push({
      op: 'modular_building',
      name: 'Nha_Modular_01',
      origin: [cx, 0, cz],
      cols: 2,
      depthCols: 2,
      floors: /2 tầng|2 floor/i.test(lower) ? 2 : 1,
      rotationY: 0,
      parts,
    });
  }

  if (tree) {
    const treeDensity = wantsVillage ? 70 : 95;
    ops.push({
      op: 'scatter',
      assetId: tree.assetId,
      region: { type: 'rect', relative: true, center: [0.5, 0.5], size: [0.94, 0.94] },
      density: treeDensity,
      densityUnit: 'per_ha',
      coverage: 0.9,
      count: Math.max(wantsVillage ? 65 : 90, Math.round(treeDensity * areaHa * 0.9)),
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
      region: { type: 'rect', relative: true, center: [0.5, 0.5], size: [0.92, 0.92] },
      density: 28,
      densityUnit: 'per_ha',
      coverage: 0.85,
      count: Math.max(24, Math.round(28 * areaHa * 0.85)),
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
      region: { type: 'rect', relative: true, center: [0.5, 0.5], size: [0.9, 0.9] },
      density: 36,
      densityUnit: 'per_ha',
      coverage: 0.85,
      count: Math.max(30, Math.round(36 * areaHa * 0.85)),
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
      region: { type: 'rect', relative: true, center: [0.5, 0.5], size: [0.88, 0.88] },
      density: 55,
      densityUnit: 'per_ha',
      coverage: 0.9,
      count: Math.max(50, Math.round(55 * areaHa * 0.9)),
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
    missing,
  };
}

export function computeZoneContextMetrics(targetZone = null, targetBounds = null, tileSize = 256) {
  const b = targetBounds || targetZone?.bounds || { min: [-50, 0, -50], max: [50, 50, 50] };
  const widthM = Math.max(1, Math.round((b.max[0] - b.min[0]) * 100) / 100);
  const depthM = Math.max(1, Math.round((b.max[2] - b.min[2]) * 100) / 100);
  const heightM = Math.max(1, Math.round((b.max[1] - b.min[1]) * 100) / 100);
  const areaM2 = Math.round(widthM * depthM * 100) / 100;
  const areaHa = Math.round((areaM2 / 10000) * 1000) / 1000;
  const tilesX = Math.max(1, Math.ceil(widthM / Math.max(64, tileSize)));
  const tilesZ = Math.max(1, Math.ceil(depthM / Math.max(64, tileSize)));
  const totalTiles = tilesX * tilesZ;
  return {
    zoneId: targetZone?.zoneId || null,
    name: targetZone?.name || 'Zone',
    widthM,
    depthM,
    heightM,
    areaM2,
    areaHa,
    size: [widthM, depthM],
    center: [
      Math.round(((b.min[0] + b.max[0]) * 0.5) * 100) / 100,
      Math.round(((b.min[2] + b.max[2]) * 0.5) * 100) / 100,
    ],
    bounds: { min: [...b.min], max: [...b.max] },
    tilesX,
    tilesZ,
    totalTiles,
    estimatedObjectsRange: [
      Math.max(40, Math.round(areaHa * 85)),
      Math.max(80, Math.round(areaHa * 180)),
    ],
  };
}

export function buildPlanUserText({
  prompt,
  mode,
  targetZone,
  targetArea,
  targetBounds,
  worldSummary,
  assetCatalog,
  seed,
  currentPlan,
  refineInstruction,
  smartGenerate = null,
  blueprintCell = null,
}) {
  const sgCatalogText =
    smartGenerate && smartGenerate.enabled
      ? buildGeneratorCatalogForLLM(smartGenerate)
      : '';
  const zoneMetrics = computeZoneContextMetrics(targetZone, targetBounds || targetZone?.bounds);
  const payload = {
    requestType: blueprintCell ? 'generate_blueprint_cell' : currentPlan && refineInstruction ? 'refine_plan' : 'generate_plan',
    prompt: String(prompt || '').trim(),
    artDirectionProfile: AI_BUILDER_ART_DIRECTION_PROFILE,
    userStyleOverridesDefault: true,
    mode,
    seed: Number(seed) || 12345,
    ZONE: zoneMetrics,
    targetZone: targetZone || null,
    targetArea: targetArea || null,
    targetBounds: targetBounds || zoneMetrics.bounds,
    wholeZoneRules: {
      mustCoverFullZoneBounds: mode !== 'selection_bounds' && mode !== 'around_camera',
      preferRelativeUV: true,
      useDensityPerHaForScatter: true,
      groundCoverZone: true,
    },
    worldSummary: worldSummary || {},
    smartGenerateEnabled: Boolean(smartGenerate?.enabled),
    assetCatalog: Array.isArray(assetCatalog) ? assetCatalog : [],
    ...(blueprintCell ? { blueprintCell } : {}),
  };
  if (currentPlan && refineInstruction) {
    payload.currentPlan = currentPlan;
    payload.refineInstruction = String(refineInstruction).trim();
  }
  return (
    `Hãy lập JSON Build Plan hợp lệ cho ZONE ${zoneMetrics.name} (${zoneMetrics.widthM}×${zoneMetrics.depthM}m = ${zoneMetrics.areaHa} ha, bounds ${JSON.stringify(zoneMetrics.bounds.min)}..${JSON.stringify(zoneMetrics.bounds.max)}), chỉ dùng assetId trong assetCatalog:\n\n` +
    (sgCatalogText ? `${sgCatalogText}\n\n` : '') +
    JSON.stringify(payload, null, 2)
  );
}

export function buildPlanContextPreview(ctx = {}) {
  return {
    systemPrompt: SYSTEM_PROMPT,
    userText: buildPlanUserText(ctx),
    zoneMetrics: computeZoneContextMetrics(ctx.targetZone, ctx.targetBounds || ctx.targetZone?.bounds),
  };
}

function buildWorldBlueprintUserText({ prompt, seed, worldSettings, worldSummary }) {
  const origin = worldSettings?.worldOrigin || [0, 0];
  const size = worldSettings?.worldSize || [4096, 4096];
  const payload = {
    requestType: 'world_blueprint',
    prompt: String(prompt || '').trim(),
    artDirectionProfile: AI_BUILDER_ART_DIRECTION_PROFILE,
    userStyleOverridesDefault: true,
    worldSeed: Number(seed) >>> 0,
    worldBounds: {
      min: [origin[0] - size[0] / 2, origin[1] - size[1] / 2],
      max: [origin[0] + size[0] / 2, origin[1] + size[1] / 2],
    },
    worldSummary: worldSummary || {},
    outputRules: {
      maxGrid: [32, 32],
      gridRows: 'north-to-south',
      roadEndpoints: 'settlement names',
      riverCoordinates: 'world-space X/Z',
      regionPolygons: 'simple, non-self-intersecting, in-world X/Z',
      noDetailedObjects: true,
    },
  };
  return `Create a coarse WorldBlueprint from this request. Return one JSON object only.\n\n${JSON.stringify(payload, null, 2)}`;
}

function buildRepairUserText({
  ctx,
  errors,
  warnings = [],
  skippedOps = [],
  rawResponse = '',
  invalidPlan = null,
}) {
  return (
    'Build Plan trước đó không hợp lệ. Hãy sửa tất cả các lỗi dưới đây và trả về DUY NHẤT JSON Build Plan hợp lệ:\n\n' +
    JSON.stringify(
      {
        originalPrompt: String(ctx?.prompt || '').trim(),
        mode: ctx?.mode || 'new_zone',
        seed: Number(ctx?.seed) || 12345,
        targetZone: ctx?.targetZone || null,
        targetArea: ctx?.targetArea || null,
        targetBounds: ctx?.targetBounds || null,
        worldSummary: ctx?.worldSummary || {},
        assetCatalog: Array.isArray(ctx?.assetCatalog) ? ctx.assetCatalog : [],
        validationErrors: Array.isArray(errors) ? errors : [String(errors || 'Unknown error')],
        validationWarnings: Array.isArray(warnings) ? warnings : [],
        skippedOps: Array.isArray(skippedOps) ? skippedOps : [],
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
    this.visionDelayMs = 4000;
    this.rememberKey = false;
    this.projectId = 'WorldStories';
    this.dailyLimit = DEFAULT_FREE_DAILY_LIMIT;
    this.enableFallbackChain = true;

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
            const candidate = s.modelPlan.trim();
            this.modelPlan = isAllowedFreeModel(candidate) ? candidate : DEFAULT_PLAN_MODEL;
          }
          if (typeof s.modelVision === 'string' && s.modelVision.trim()) {
            const candidate = s.modelVision.trim();
            this.modelVision = isAllowedFreeModel(candidate) ? candidate : DEFAULT_VISION_MODEL;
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
      const candidate = partial.modelPlan.trim();
      this.modelPlan = assertAllowedModel(candidate);
    }
    if (typeof partial.modelVision === 'string') {
      const candidate = partial.modelVision.trim();
      this.modelVision = assertAllowedModel(candidate);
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

    const freeOnlyModels = filterAllowedFreeModels(collected);
    this.availableModels = freeOnlyModels;
    if (freeOnlyModels.length > 0) {
      if (!freeOnlyModels.some((m) => m.id === this.modelPlan)) {
        this.modelPlan = freeOnlyModels[0].id;
      }
      if (!freeOnlyModels.some((m) => m.id === this.modelVision)) {
        const preferredVision =
          freeOnlyModels.find((m) => m.supportsVision) || freeOnlyModels[0];
        this.modelVision = preferredVision.id;
      }
      this._persistSettings();
    }
    this._notifyChange();
    return freeOnlyModels;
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

  getDailyQuotaInfo() {
    const usage = readFreeQuotaUsage(this.storage, this.projectId);
    return {
      ...usage,
      limit: this.dailyLimit,
      remaining: Math.max(0, this.dailyLimit - usage.count),
    };
  }

  async _callGenerateContent({
    model,
    systemInstruction,
    userParts,
    schema = null,
    simplifiedSchema = null,
    timeoutMs = 60000,
    maxRetries = 3,
    isVision = false,
  }) {
    const apiKey = this._requireApiKey();
    const fetchFn = this._requireFetch();
    const primaryModel = assertAllowedModel(model || DEFAULT_PLAN_MODEL);

    const quota = this.getDailyQuotaInfo();
    if (this.dailyLimit > 0 && quota.count >= this.dailyLimit) {
      const qErr = new Error(
        `Đã chạm hạn mức an toàn miễn phí hôm nay (${quota.count}/${this.dailyLimit} request cho project ${this.projectId}).`
      );
      qErr.code = 'FREE_QUOTA_REACHED';
      throw qErr;
    }

    const queue = this.enableFallbackChain
      ? [primaryModel, ...getFallbackModels(primaryModel, this.availableModels)]
      : [primaryModel];
    const tried = new Set();

    let lastError = null;
    let firstOverloadOrQuotaError = null;

    while (queue.length > 0) {
      const candidate = queue.shift();
      if (!candidate || tried.has(candidate)) continue;
      tried.add(candidate);
      const activeModel = assertAllowedModel(candidate);

      try {
        const hasFallbackRemaining = this.enableFallbackChain && queue.length > 0;
        return await this._callSingleModel({
          activeModel,
          apiKey,
          fetchFn,
          systemInstruction,
          userParts,
          schema,
          simplifiedSchema,
          timeoutMs,
          maxRetries: hasFallbackRemaining ? 0 : maxRetries,
          isVision,
        });
      } catch (err) {
        lastError = err;
        if (err?.code === 'SERVER_OVERLOADED' || err?.code === 'RATE_LIMIT') {
          if (!firstOverloadOrQuotaError) firstOverloadOrQuotaError = err;
        }

        const isFallbackable =
          err?.code === 'SERVER_OVERLOADED' ||
          err?.code === 'RATE_LIMIT' ||
          err?.code === 'MODEL_NOT_FOUND';

        if (!this.enableFallbackChain || !isFallbackable) {
          throw err;
        }

        // On 404, _callSingleModel refreshes this.availableModels via listModels().
        // Dynamically steer remaining fallback candidates toward live free models.
        if (
          err?.code === 'MODEL_NOT_FOUND' &&
          Array.isArray(this.availableModels) &&
          this.availableModels.length > 0
        ) {
          const liveSet = new Set(this.availableModels.map((m) => m.id));
          const liveFallback = getFallbackModels(activeModel, this.availableModels).filter(
            (id) => !tried.has(id)
          );
          const remainingLive = queue.filter((id) => liveSet.has(id) && !tried.has(id));
          queue.length = 0;
          for (const id of [...liveFallback, ...remainingLive]) {
            if (!tried.has(id) && !queue.includes(id)) {
              queue.push(id);
            }
          }
        }
      }
    }
    throw lastError?.code === 'MODEL_NOT_FOUND' && firstOverloadOrQuotaError
      ? firstOverloadOrQuotaError
      : lastError;
  }

  async _callSingleModel({
    activeModel,
    apiKey,
    fetchFn,
    systemInstruction,
    userParts,
    schema = null,
    simplifiedSchema = null,
    timeoutMs = 60000,
    maxRetries = 3,
    isVision = false,
  }) {
    assertAllowedModel(activeModel);
    const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(activeModel)}:generateContent`;

    let schemaMode = this.getSchemaMode(activeModel);
    let activeSchema = schema;
    let usedSimplified = false;

    const totalAttempts = Math.max(1, maxRetries + 1);
    let retryCount = 0;

    while (true) {
      const generationConfig = buildGenerationConfig({
        schemaMode,
        schema: activeSchema,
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
      incrementFreeQuotaUsage(this.storage, this.projectId);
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
            if (isVision) this.modelVision = DEFAULT_VISION_MODEL;
            else this.modelPlan = DEFAULT_PLAN_MODEL;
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
        smartGenerate: ctx.smartGenerate || null,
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
          ? `Phản hồi JSON bị cắt ngắn vì đạt giới hạn token (finishReason = MAX_TOKENS). Hãy thu gọn yêu cầu hoặc thử lại.`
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

  async generateWorldBlueprint(ctx = {}) {
    if (this._provider === 'mock') {
      const blueprint = createMockWorldBlueprint({
        prompt: ctx.prompt,
        worldSettings: ctx.worldSettings,
        seed: ctx.seed,
      });
      return {
        blueprint,
        raw: JSON.stringify(blueprint),
        model: 'mock-offline',
        isMock: true,
        usage: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
      };
    }

    const result = await this._callGenerateContent({
      model: ctx.model || this.modelPlan || DEFAULT_PLAN_MODEL,
      systemInstruction: WORLD_BLUEPRINT_SYSTEM_PROMPT,
      userParts: [{ text: buildWorldBlueprintUserText(ctx) }],
      schema: WORLD_BLUEPRINT_SCHEMA,
      simplifiedSchema: SIMPLIFIED_WORLD_BLUEPRINT_SCHEMA,
      timeoutMs: ctx.timeoutMs || 60000,
      maxRetries: ctx.maxRetries ?? 3,
      isVision: false,
    });
    try {
      return {
        blueprint: parsePlanResponse(result.raw),
        raw: result.raw,
        model: result.model,
        schemaMode: result.schemaMode,
        truncated: result.truncated,
        usage: result.usage,
      };
    } catch (parseError) {
      const error = new Error(parseError.message || 'Invalid WorldBlueprint JSON.');
      error.code = result.truncated ? 'MAX_TOKENS_TRUNCATED' : 'INVALID_JSON';
      error.rawText = result.raw;
      error.truncated = result.truncated;
      error.usage = result.usage;
      error.model = result.model;
      throw error;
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
        smartGenerate: ctx.smartGenerate || null,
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
      warnings: ctx.warnings || [],
      skippedOps: ctx.skippedOps || [],
      rawResponse: ctx.rawText || '',
      invalidPlan: ctx.invalidPlan || null,
    });

    const res = await this._callGenerateContent({
      model: ctx.model || this.modelPlan || DEFAULT_PLAN_MODEL,
      systemInstruction: REPAIR_SYSTEM_PROMPT,
      userParts: [{ text: repairText }],
      schema: BUILD_PLAN_SCHEMA,
      simplifiedSchema: SIMPLIFIED_BUILD_PLAN_SCHEMA,
      timeoutMs: ctx.timeoutMs || 60000,
      maxRetries: ctx.maxRetries ?? 2,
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
