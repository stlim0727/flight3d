/**
 * Interface-segregated WorldProvider contract for built-in regions and external
 * region packs. Guarantees symmetric mount/dispose lifecycle and explicit
 * optional spatial/visual providers.
 */

const REQUIRED_METHODS = Object.freeze([
  'getTerrainHeight',
  'getWaterLevel',
  'getRunways',
  'getSpawnAnchors',
  'mount',
  'dispose',
]);

const OPTIONAL_PROVIDERS = Object.freeze([
  'windField',
  'obstacles',
  'navigation',
  'atmosphere',
  'traffic',
]);

export function validateWorldProvider(provider) {
  const errors = [];
  if (!provider || typeof provider !== 'object') {
    return { ok: false, errors: ['WorldProvider must be an object'] };
  }
  if (typeof provider.id !== 'string' || provider.id.trim().length === 0) {
    errors.push('WorldProvider requires a non-empty string id');
  }
  for (const method of REQUIRED_METHODS) {
    if (typeof provider[method] !== 'function') {
      errors.push(`WorldProvider "${provider.id ?? '?'}" missing required method "${method}"`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Wrap any partial region/airport object into a validated WorldProvider with
 * safe defaults for unimplemented optional providers.
 */
export function createWorldProvider(spec) {
  const provider = {
    id: spec?.id ?? '',
    version: spec?.version ?? '1.0.0',
    scope: 'simulation',
    getTerrainHeight: spec?.getTerrainHeight ?? (() => 0),
    getWaterLevel: spec?.getWaterLevel ?? (() => 0),
    getRunways: spec?.getRunways ?? (() => []),
    getSpawnAnchors: spec?.getSpawnAnchors ?? (() => []),
    mount: spec?.mount ?? (() => undefined),
    dispose: spec?.dispose ?? (() => undefined),
  };
  for (const key of OPTIONAL_PROVIDERS) {
    provider[key] = spec?.[key] ?? null;
  }
  const result = validateWorldProvider(provider);
  if (!result.ok) {
    throw new Error(result.errors.join('; '));
  }
  return Object.freeze(provider);
}

/**
 * Build a WorldProvider adapter around an existing Flight3d terrain + airport pair.
 */
export function adaptLegacyWorld({ id, terrain = null, airport = null, mount, dispose, ...optional }) {
  return createWorldProvider({
    id,
    getTerrainHeight: (x, z) => terrain?.getHeight?.(x, z) ?? 0,
    getWaterLevel: (x, z) => terrain?.getWaterLevel?.(x, z) ?? 0,
    getRunways: () => (Array.isArray(airport?.runways) ? airport.runways : []),
    getSpawnAnchors: () => (Array.isArray(airport?.spawnAnchors) ? airport.spawnAnchors : []),
    mount: mount ?? (() => undefined),
    dispose: dispose ?? (() => {
      airport?.dispose?.();
      terrain?.dispose?.();
    }),
    ...optional,
  });
}
