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
        mode: {
          type: 'string',
          enum: ['whole_zone', 'new_zone', 'add_to_zone', 'replace_zone', 'selection_bounds', 'around_camera', 'add_to_area', 'replace_area'],
        },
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
              'modular_building',
              'set_material',
              'add_light',
              'add_spawn',
              'add_trigger',
              'generate',
            ],
          },
          generator: {
            type: 'string',
            enum: ['ground', 'terrain', 'water', 'path', 'primitive', 'environment'],
          },
          seed: { type: 'integer' },
          params: {
            type: 'object',
            properties: {
              relative: { type: 'boolean' },
              coverZone: { type: 'boolean' },
              size: { type: 'array', items: { type: 'number' } },
              center: { type: 'array', items: { type: 'number' } },
              preset: { type: 'string' },
              tile: { type: 'number' },
              edgeFade: { type: 'number' },
              resolution: { type: 'integer' },
              maxHeight: { type: 'number' },
              noise: {
                type: 'object',
                properties: {
                  octaves: { type: 'integer' },
                  frequency: { type: 'number' },
                  persistence: { type: 'number' },
                  lacunarity: { type: 'number' },
                },
              },
              flatAreas: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    type: { type: 'string', enum: ['circle', 'rect'] },
                    center: { type: 'array', items: { type: 'number' } },
                    radius: { type: 'number' },
                    size: { type: 'array', items: { type: 'number' } },
                    height: { type: 'number' },
                    blend: { type: 'number' },
                  },
                },
              },
              palette: { type: 'string' },
              waterLevel: { type: 'number' },
              level: { type: 'number' },
              opacity: { type: 'number' },
              animated: { type: 'boolean' },
              points: {
                type: 'array',
                items: { type: 'array', items: { type: 'number' } },
              },
              width: { type: 'number' },
              conform: { type: 'boolean' },
              carveDepth: { type: 'number' },
              edgeNoise: { type: 'number' },
              shape: { type: 'string' },
              position: { type: 'array', items: { type: 'number' } },
              rotation: { type: 'array', items: { type: 'number' } },
              materialPreset: { type: 'string' },
              color: { type: 'string' },
              timeOfDay: { type: 'string' },
              fog: {
                type: 'object',
                properties: {
                  color: { type: 'string' },
                  density: { type: 'number' },
                },
              },
              sunIntensity: { type: 'number' },
              sunDirection: { type: 'array', items: { type: 'number' } },
              ambient: { type: 'number' },
              time: {
                type: 'object',
                properties: {
                  mode: { type: 'string', enum: ['astronomical', 'artistic', 'manual'] },
                  timeOfDay: { type: 'number' },
                  dayOfYear: { type: 'integer' },
                  latitude: { type: 'number' },
                  dayLengthSec: { type: 'number' },
                  playing: { type: 'boolean' },
                  speed: { type: 'number' },
                },
              },
              tod: {
                type: 'object',
                properties: {
                  profile: { type: 'string' },
                  interp: { type: 'string' },
                },
              },
              weather: {
                type: 'object',
                properties: {
                  cloudCoverage: { type: 'number' },
                  sunOcclusion: { type: 'number' },
                  fogBoost: { type: 'number' },
                },
              },
              sky: {
                type: 'object',
                properties: {
                  style: { type: 'string', enum: ['stylized', 'physical', 'panorama'] },
                },
              },
            },
          },
          relative: { type: 'boolean' },
          snapTo: { type: 'string', enum: ['ground', 'none'] },
          maxSlope: { type: 'number' },
          alignToSlope: { type: 'boolean' },
          avoidWater: { type: 'boolean' },
          avoidWaterBelow: { type: 'number' },
          avoidPaths: { type: 'boolean' },
          assetId: { type: 'string' },
          name: { type: 'string' },
          position: { type: 'array', items: { type: 'number' } },
          rotation: { type: 'array', items: { type: 'number' } },
          scale: { type: 'array', items: { type: 'number' } },
          region: {
            type: 'object',
            required: ['type'],
            properties: {
              type: { type: 'string', enum: ['rect', 'circle'] },
              relative: { type: 'boolean' },
              center: { type: 'array', items: { type: 'number' } },
              size: { type: 'array', items: { type: 'number' } },
              radius: { type: 'number' },
            },
          },
          count: { type: 'integer' },
          density: { type: 'number' },
          densityUnit: { type: 'string', enum: ['per_ha', 'per_m2'] },
          coverage: { type: 'number' },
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
                relative: { type: 'boolean' },
                center: { type: 'array', items: { type: 'number' } },
                size: { type: 'array', items: { type: 'number' } },
                radius: { type: 'number' },
              },
            },
          },
          from: { type: 'array', items: { type: 'number' } },
          to: { type: 'array', items: { type: 'number' } },
          spacing: { type: 'number' },
          alignYaw: { type: 'boolean' },
          origin: { type: 'array', items: { type: 'number' } },
          rows: { type: 'integer' },
          cols: { type: 'integer' },
          depthCols: { type: 'integer' },
          floors: { type: 'integer' },
          rotationY: { type: 'number' },
          moduleSize: { type: 'array', items: { type: 'number' } },
          parts: {
            type: 'object',
            properties: {
              wall: { type: 'string' },
              corner: { type: 'string' },
              door: { type: 'string' },
              window: { type: 'string' },
              floor: { type: 'string' },
              roof: { type: 'string' },
            },
          },
          center: { type: 'array', items: { type: 'number' } },
          radius: { type: 'number' },
          faceCenter: { type: 'boolean' },
          kind: { type: 'string', enum: ['directional', 'point', 'ambient'] },
          color: { type: 'string' },
          intensity: { type: 'number' },
          materialId: { type: 'string' },
          roughness: { type: 'number' },
          metalness: { type: 'number' },
          role: { type: 'string' },
          targetName: { type: 'string' },
          targets: { type: 'array', items: { type: 'string' } },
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
    missing: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          what: { type: 'string' },
          suggestion: { type: 'string' },
        },
      },
    },
    notes: {
      type: 'array',
      items: { type: 'string' },
    },
  },
};

export const WORLD_BLUEPRINT_SCHEMA = {
  type: 'object',
  required: ['blueprintId', 'name', 'summary', 'worldSeed', 'grid', 'settlements', 'roads', 'rivers', 'regions'],
  properties: {
    blueprintId: { type: 'string' },
    name: { type: 'string' },
    summary: { type: 'string' },
    worldSeed: { type: 'integer' },
    grid: {
      type: 'object',
      required: ['cols', 'rows', 'cells'],
      properties: {
        cols: { type: 'integer' },
        rows: { type: 'integer' },
        cells: { type: 'array', items: { type: 'string', enum: ['ocean', 'plains', 'forest', 'hills', 'mountains', 'desert', 'wetlands', 'snow', 'urban'] } },
      },
    },
    settlements: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'pos', 'size'],
        properties: {
          name: { type: 'string' },
          pos: { type: 'array', items: { type: 'number' } },
          size: { type: 'string', enum: ['small', 'medium', 'large'] },
        },
      },
    },
    roads: {
      type: 'array',
      items: {
        type: 'object',
        required: ['from', 'to', 'type'],
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
          type: { type: 'string', enum: ['dirt', 'stone', 'paved'] },
        },
      },
    },
    rivers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'points', 'width'],
        properties: {
          name: { type: 'string' },
          points: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
          width: { type: 'number' },
        },
      },
    },
    regions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'biome', 'polygon'],
        properties: {
          name: { type: 'string' },
          biome: { type: 'string', enum: ['ocean', 'plains', 'forest', 'hills', 'mountains', 'desert', 'wetlands', 'snow', 'urban'] },
          polygon: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
          priority: { type: 'number' },
          blend: { type: 'number' },
        },
      },
    },
  },
};

export const SIMPLIFIED_WORLD_BLUEPRINT_SCHEMA = {
  type: 'object',
  required: ['worldSeed', 'grid'],
  properties: {
    blueprintId: { type: 'string' },
    name: { type: 'string' },
    summary: { type: 'string' },
    worldSeed: { type: 'integer' },
    grid: {
      type: 'object',
      required: ['cols', 'rows', 'cells'],
      properties: {
        cols: { type: 'integer' },
        rows: { type: 'integer' },
        cells: { type: 'array', items: { type: 'string' } },
      },
    },
    settlements: { type: 'array', items: { type: 'object' } },
    roads: { type: 'array', items: { type: 'object' } },
    rivers: { type: 'array', items: { type: 'object' } },
    regions: { type: 'array', items: { type: 'object' } },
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
    role: {
      type: 'string',
      enum: ['wall', 'corner', 'door', 'window', 'floor', 'roof', 'pillar', 'stairs', 'tree', 'rock', 'grass', 'bush', 'fence', 'building', 'prop', 'character', 'other'],
    },
    style: { type: 'string' },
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
} = {}) {
  if (!schema || schemaMode === 'plain_json') {
    return {
      responseMimeType: 'application/json',
    };
  }

  if (schemaMode === 'mode_b') {
    return {
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
    };
  }

  if (schemaMode === 'mode_b_legacy') {
    return {
      responseMimeType: 'application/json',
      responseSchema: schema,
    };
  }

  // Mode A (preferred for newer Gemini models; omits temperature & maxOutputTokens for Hydrogen compatibility)
  return {
    responseFormat: {
      text: {
        mimeType: 'application/json',
        schema,
      },
    },
  };
}
