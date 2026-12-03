/**
 * Phase 5 — Gemini Structured Output Schemas & GenerationConfig Builders
 * Compatible with Gemini v1beta Mode A (responseFormat.text.schema)
 * and Mode B (responseMimeType + responseJsonSchema / responseSchema).
 */

export const BUILD_PLAN_SCHEMA = {
  type: 'object',
  required: ['planId', 'summary', 'target', 'ops'],
  properties: {
    planId: { type: 'string' },
    summary: { type: 'string' },
    seed: { type: 'integer' },
    target: {
      type: 'object',
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['new_zone', 'add_to_zone', 'replace_zone'] },
        zoneId: { type: 'string' },
        zoneName: { type: 'string' },
        bounds: {
          type: 'object',
          required: ['min', 'max'],
          properties: {
            min: { type: 'array', items: { type: 'number' } },
            max: { type: 'array', items: { type: 'number' } },
          },
        },
      },
    },
    ops: {
      type: 'array',
      items: {
        type: 'object',
        required: ['op'],
        properties: {
          op: {
            type: 'string',
            enum: [
              'place',
              'scatter',
              'line',
              'grid',
              'ring',
              'add_light',
              'add_spawn',
              'add_trigger',
            ],
          },
          assetId: { type: 'string' },
          name: { type: 'string' },
          position: { type: 'array', items: { type: 'number' } },
          rotation: { type: 'array', items: { type: 'number' } },
          scale: { type: 'array', items: { type: 'number' } },
          region: {
            type: 'object',
            required: ['type', 'center'],
            properties: {
              type: { type: 'string', enum: ['rect', 'circle'] },
              center: { type: 'array', items: { type: 'number' } },
              size: { type: 'array', items: { type: 'number' } },
              radius: { type: 'number' },
            },
          },
          count: { type: 'integer' },
          minSpacing: { type: 'number' },
          scaleRange: { type: 'array', items: { type: 'number' } },
          randomYaw: { type: 'boolean' },
          avoid: {
            type: 'array',
            items: {
              type: 'object',
              required: ['type', 'center'],
              properties: {
                type: { type: 'string', enum: ['rect', 'circle'] },
                center: { type: 'array', items: { type: 'number' } },
                size: { type: 'array', items: { type: 'number' } },
                radius: { type: 'number' },
              },
            },
          },
          from: { type: 'array', items: { type: 'number' } },
          to: { type: 'array', items: { type: 'number' } },
          alignYaw: { type: 'boolean' },
          origin: { type: 'array', items: { type: 'number' } },
          rows: { type: 'integer' },
          cols: { type: 'integer' },
          center: { type: 'array', items: { type: 'number' } },
          radius: { type: 'number' },
          faceCenter: { type: 'boolean' },
          kind: { type: 'string', enum: ['directional', 'point', 'ambient'] },
          color: { type: 'string' },
          intensity: { type: 'number' },
          tag: { type: 'string' },
          bounds: {
            type: 'object',
            properties: {
              min: { type: 'array', items: { type: 'number' } },
              max: { type: 'array', items: { type: 'number' } },
            },
          },
          onEnter: { type: 'string' },
          onExit: { type: 'string' },
        },
      },
    },
    notes: {
      type: 'array',
      items: { type: 'string' },
    },
  },
};

export const SIMPLIFIED_BUILD_PLAN_SCHEMA = {
  type: 'object',
  required: ['summary', 'ops'],
  properties: {
    planId: { type: 'string' },
    summary: { type: 'string' },
    seed: { type: 'integer' },
    target: {
      type: 'object',
      properties: {
        mode: { type: 'string' },
        zoneId: { type: 'string' },
        zoneName: { type: 'string' },
      },
    },
    ops: {
      type: 'array',
      items: {
        type: 'object',
        required: ['op'],
        properties: {
          op: { type: 'string' },
          assetId: { type: 'string' },
          name: { type: 'string' },
        },
      },
    },
  },
};

export const ASSET_CLASSIFY_SCHEMA = {
  type: 'object',
  required: ['category', 'tags', 'placement'],
  properties: {
    category: {
      type: 'string',
      enum: ['tree', 'rock', 'grass', 'bush', 'building', 'fence', 'prop', 'character', 'other'],
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
    },
    placement: {
      type: 'string',
      enum: ['ground', 'surface', 'air'],
    },
    recommendedScale: { type: 'number' },
    confidence: { type: 'number' },
    description: { type: 'string' },
  },
};

export const SCHEMA_MODES = ['mode_a', 'mode_b', 'mode_b_legacy', 'plain_json'];

export function buildGenerationConfig({
  schemaMode = 'mode_a',
  schema = null,
  temperature = 0.2,
  maxOutputTokens = 8192,
} = {}) {
  const safeTemp = Number.isFinite(Number(temperature))
    ? Math.min(2, Math.max(0, Number(temperature)))
    : 0.2;
  const safeMaxTokens = Number.isFinite(Number(maxOutputTokens))
    ? Math.max(256, Math.min(65536, Math.round(Number(maxOutputTokens))))
    : 8192;

  const base = {
    temperature: safeTemp,
    maxOutputTokens: safeMaxTokens,
  };

  if (!schema || schemaMode === 'plain_json') {
    return {
      ...base,
      responseMimeType: 'application/json',
    };
  }

  if (schemaMode === 'mode_b') {
    return {
      ...base,
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
    };
  }

  if (schemaMode === 'mode_b_legacy') {
    return {
      ...base,
      responseMimeType: 'application/json',
      responseSchema: schema,
    };
  }

  // Mode A (preferred for newer Gemini models)
  return {
    ...base,
    responseFormat: {
      text: {
        mimeType: 'application/json',
        schema,
      },
    },
  };
}
