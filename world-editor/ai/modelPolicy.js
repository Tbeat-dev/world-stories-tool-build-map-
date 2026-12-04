/**
 * Phase 5 — Free-Only Model Policy & Gemini 4 Hydrogen Guard
 * - Only free-tier allowlisted models (led by Gemini 4 Hydrogen) may be called.
 * - Every Gemini fetch MUST pass assertAllowedModel(model) beforehand.
 * - Provides deterministic fallback chain on 503/429 overload and per-project daily quota tracking.
 */

export const HYDROGEN_MODEL_ID = 'gemini-4-hydrogen';

export const ALLOWED_FREE_MODELS = [
  {
    id: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen (Free)',
    supportsVision: true,
    isHydrogen: true,
  },
  {
    id: 'gemini-3.5-flash-lite',
    displayName: 'Gemini 3.5 Flash-Lite (Free)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-3.1-flash-lite',
    displayName: 'Gemini 3.1 Flash-Lite (Free)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-flash-lite-latest',
    displayName: 'Gemini Flash-Lite Latest (Free)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-3-flash-preview',
    displayName: 'Gemini 3 Flash Preview (Free)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-3.5-flash',
    displayName: 'Gemini 3.5 Flash (Free)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-3.8-flash',
    displayName: 'Gemini 3.8 Flash (Free)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-flash-latest',
    displayName: 'Gemini Flash Latest (Free)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-2.5-flash',
    displayName: 'Gemini 2.5 Flash (Legacy)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-2.5-flash-lite',
    displayName: 'Gemini 2.5 Flash-Lite (Legacy)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-2.0-flash',
    displayName: 'Gemini 2.0 Flash (Legacy)',
    supportsVision: true,
    isHydrogen: false,
  },
  {
    id: 'gemini-2.0-flash-lite',
    displayName: 'Gemini 2.0 Flash-Lite (Legacy)',
    supportsVision: true,
    isHydrogen: false,
  },
];

const ALLOWED_FREE_SET = new Set(ALLOWED_FREE_MODELS.map((m) => m.id));
const DISCOVERED_FREE_SET = new Set();

export const FALLBACK_MODEL_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3-flash-preview',
  'gemini-3.5-flash',
  'gemini-3.8-flash',
  'gemini-flash-latest',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
];

const SAFE_DYNAMIC_FREE_RE = /^(?:gemini-[0-9.]*-(?:hydrogen|flash(?:-lite)?(?:-[a-z0-9.-]+)?)|gemini-flash(?:-lite)?-latest)$/i;
const DISALLOWED_PAID_OR_NONTEXT_RE = /(pro|ultra|imagen|image|nano-banana|veo|embed|tts|audio|live|aqa|robotics|computer-use)/i;

export const DEFAULT_FREE_DAILY_LIMIT = 250;
const QUOTA_STORAGE_KEY = 'tbeat_ai_free_quota_v1';

export function normalizeModelId(modelId) {
  return String(modelId || '')
    .trim()
    .replace(/^models\//i, '');
}

export function isHydrogenModel(modelId) {
  return normalizeModelId(modelId) === HYDROGEN_MODEL_ID;
}

export function isAllowedFreeModel(modelId) {
  const clean = normalizeModelId(modelId);
  if (!clean) return false;
  return ALLOWED_FREE_SET.has(clean) || DISCOVERED_FREE_SET.has(clean);
}

export function isEligibleDynamicFreeModel(modelId) {
  const clean = normalizeModelId(modelId);
  if (!clean) return false;
  if (ALLOWED_FREE_SET.has(clean)) return true;
  if (DISALLOWED_PAID_OR_NONTEXT_RE.test(clean)) return false;
  return SAFE_DYNAMIC_FREE_RE.test(clean);
}

export function assertAllowedModel(modelId) {
  const clean = normalizeModelId(modelId);
  if (!isAllowedFreeModel(clean)) {
    const err = new Error(
      `Model "${clean || '(rỗng)'}" không nằm trong danh sách model miễn phí được phép (${FALLBACK_MODEL_CHAIN.join(', ')}). Đã chặn gọi API để tránh phát sinh chi phí.`
    );
    err.code = 'DISALLOWED_MODEL';
    err.model = clean;
    throw err;
  }
  return clean;
}

export function filterAllowedFreeModels(models = []) {
  const out = [];
  const seen = new Set();
  for (const m of models) {
    const id = normalizeModelId(m?.id || m?.name || '');
    if (!isEligibleDynamicFreeModel(id) || seen.has(id)) continue;
    DISCOVERED_FREE_SET.add(id);
    seen.add(id);
    const meta = ALLOWED_FREE_MODELS.find((x) => x.id === id);
    out.push({
      ...m,
      id,
      displayName: m?.displayName || meta?.displayName || id,
      supportsVision: m?.supportsVision !== false,
      isHydrogen: id === HYDROGEN_MODEL_ID,
      freeOnly: true,
    });
  }
  out.sort((a, b) => {
    const ia = FALLBACK_MODEL_CHAIN.indexOf(a.id);
    const ib = FALLBACK_MODEL_CHAIN.indexOf(b.id);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return out;
}

export function getFallbackModels(primaryModel, availableModels = null) {
  const primary = normalizeModelId(primaryModel);
  const availList = Array.isArray(availableModels)
    ? availableModels.map((m) => normalizeModelId(m.id || m)).filter(isAllowedFreeModel)
    : [];
  const availIds = availList.length > 0 ? new Set(availList) : null;

  const base = FALLBACK_MODEL_CHAIN.filter((id) => {
    if (id === primary) return false;
    if (availIds && availIds.size > 0 && !availIds.has(id)) return false;
    return true;
  });

  if (availIds && availIds.size > 0) {
    for (const id of availList) {
      if (id !== primary && !base.includes(id)) base.push(id);
    }
  }
  return base;
}

function getTodayKey() {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function readFreeQuotaUsage(storage = null, projectId = 'default') {
  const today = getTodayKey();
  if (!storage) return { date: today, projectId, count: 0 };
  try {
    const raw = storage.getItem(QUOTA_STORAGE_KEY);
    if (!raw) return { date: today, projectId, count: 0 };
    const parsed = JSON.parse(raw);
    if (parsed?.date !== today) {
      return { date: today, projectId, count: 0 };
    }
    const count = Number(parsed?.projects?.[projectId]) || 0;
    return { date: today, projectId, count };
  } catch {
    return { date: today, projectId, count: 0 };
  }
}

export function incrementFreeQuotaUsage(storage = null, projectId = 'default') {
  const today = getTodayKey();
  const current = readFreeQuotaUsage(storage, projectId);
  const nextCount = current.count + 1;
  if (storage) {
    try {
      const raw = storage.getItem(QUOTA_STORAGE_KEY);
      const prev = raw ? JSON.parse(raw) : {};
      const projects = prev?.date === today && prev.projects ? { ...prev.projects } : {};
      projects[projectId] = nextCount;
      storage.setItem(QUOTA_STORAGE_KEY, JSON.stringify({ date: today, projects }));
    } catch {
      // Ignore storage quota errors
    }
  }
  return { date: today, projectId, count: nextCount };
}
