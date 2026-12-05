/**
 * Runtime AI Builder guidance adapted from the installed Three.js skills for
 * scenes, geometries, materials, lights, objects, loaders, renderers, and
 * textures. Codex skill files are authoring references; only generation-safe
 * art direction belongs in the Build Plan prompt.
 */

export const AI_BUILDER_ART_DIRECTION_PROFILE = 'stylized storybook fantasy adventure';

export const AI_BUILDER_ART_DIRECTION_SKILL = `ART DIRECTION SKILL — apply to every Build Plan, WorldBlueprint, Cell plan, refinement, and repair.

Priority: obey the user's requested visual style and named details first. If no style is specified, use a polished stylized storybook fantasy adventure: readable silhouettes, warm natural colors, restrained material variation, and a clear focal landmark. Keep the same style across neighboring Cells.

Design the space like a deliberate playable scene, not a random asset dump:
- Establish one clear focal point, supporting clusters, a readable route through the space, and open negative space. Use foreground, middle distance, and background only when the target bounds allow it.
- Build organic density gradients: trees and rocks form varied clusters and clearings; leave paths, water edges, entrances, and gathering areas unobstructed. Avoid uniform grids, evenly spaced rows, repeated rings, and identical scatter counts unless the user requests an orderly layout.
- Give settlements a legible structure: a main route, a small shared open space, and a few buildings/props placed as related groups. Keep landmarks visible from the approach. Do not invent buildings or asset IDs that are not supplied.
- Use Asset Catalog metadata (role, style, dimensions, materials, placement, and tags) to choose and scale assets. Prefer assets whose role and look match the request; reuse compatible materials and avoid mixing conflicting styles. Use modular_building only when the catalog contains appropriate parts.
- Respect three.js scene composition principles: coherent environment/background and fog, a consistent light direction and time of day, readable material response, and simple scene hierarchy. Use environment or light operations sparingly and only when enabled/supported by the current schema.
- Ground objects plausibly, respect terrain slope and water, keep routes clear, avoid overlaps/floating, and stay inside target bounds. Vary scale and yaw subtly within plausible limits; randomness must add natural variation without visual noise.
- Use only the supplied Build Plan operations, known asset IDs, and enabled procedural generators. Prefer terrain/ground/path generators where they fit; use scatter for repeated nature assets rather than many individual place operations. If a requested visual element cannot be produced with available assets or enabled generators, report it in missing instead of faking it with unrelated assets.

For macro worlds, make adjacent biome transitions and water/road networks geographically coherent. Keep settlements connected by continuous routes and avoid checkerboard biome layouts. For Cell plans, honor clipped shared features and neighboring biome context, keep density and style continuous at Cell edges, and use the supplied deterministic seed. Never sacrifice schema validity, bounds, or user-requested content for decoration.`;
