import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { SYSTEM_PROMPT, parsePlanResponse } from './world-editor/ai/llmClient.js';
import { buildGeneratorCatalogForLLM } from './world-editor/ai/generators/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const GEMINI_MODEL = 'gemini-4-hydrogen';

function buildUserContent({
  prompt,
  mode,
  targetZone,
  worldSummary,
  assetCatalog,
  seed,
  currentPlan,
  refineInstruction,
  smartGenerate,
}: {
  prompt: string;
  mode: string;
  targetZone: unknown;
  worldSummary: unknown;
  assetCatalog: unknown[];
  seed: number;
  currentPlan: unknown;
  refineInstruction: string | null;
  smartGenerate?: { enabled?: boolean; groups?: Record<string, boolean> } | null;
}): string {
  const sgCatalogText =
    smartGenerate && smartGenerate.enabled
      ? buildGeneratorCatalogForLLM(smartGenerate)
      : '';
  const payload: Record<string, unknown> = {
    requestType: currentPlan && refineInstruction ? 'refine_plan' : 'generate_plan',
    prompt,
    mode,
    seed,
    targetZone: targetZone || null,
    worldSummary: worldSummary || {},
    smartGenerateEnabled: Boolean(smartGenerate?.enabled),
    assetCatalog,
  };

  if (currentPlan && refineInstruction) {
    payload.currentPlan = currentPlan;
    payload.refineInstruction = refineInstruction;
  }

  return (
    `Hãy tạo JSON Build Plan hợp lệ dựa trên dữ liệu đầu vào sau. ` +
    `Chỉ sử dụng assetId có trong assetCatalog, không thêm markdown fence hay giải thích ngoài JSON.\n\n` +
    (sgCatalogText ? `${sgCatalogText}\n\n` : '') +
    JSON.stringify(payload, null, 2)
  );
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const hasGeminiKey = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
    res.json({ ok: true, hasGeminiKey, model: GEMINI_MODEL });
  });

  app.post('/api/ai/generate-plan', async (req, res) => {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      res.status(503).json({
        error:
          'GEMINI_API_KEY chưa được cấu hình trong Settings > Secrets. Bạn có thể bấm "Dùng Plan mẫu" để kiểm thử Preview & Apply offline.',
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const refineInstruction =
      typeof body.refineInstruction === 'string' ? body.refineInstruction.trim() : null;
    const mode = typeof body.mode === 'string' ? body.mode : 'new_zone';
    const seed = Number.isFinite(Number(body.seed)) ? Math.floor(Math.abs(Number(body.seed))) : 12345;
    const assetCatalog = Array.isArray(body.assetCatalog) ? body.assetCatalog : [];

    if (!prompt && !refineInstruction) {
      res.status(400).json({ error: 'Thiếu nội dung prompt mô tả thế giới 3D.' });
      return;
    }
    if (assetCatalog.length === 0) {
      res.status(400).json({ error: 'Asset Catalog đang trống, hãy nạp GLB vào Library trước.' });
      return;
    }

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const contents = buildUserContent({
        prompt,
        mode,
        targetZone: body.targetZone || null,
        worldSummary: body.worldSummary || {},
        assetCatalog,
        seed,
        currentPlan: body.currentPlan || null,
        refineInstruction,
        smartGenerate: body.smartGenerate || null,
      });

      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents,
        config: {
          systemInstruction: SYSTEM_PROMPT,
          responseMimeType: 'application/json',
          seed,
        },
      });

      const rawText = response.text || '';
      const plan = parsePlanResponse(rawText);
      res.json({ plan, model: GEMINI_MODEL });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Lỗi không xác định khi gọi Gemini API.';
      console.error('[AI World Builder Server Error]', message);
      res.status(502).json({ error: message });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`T-BEAT STUDIO server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
