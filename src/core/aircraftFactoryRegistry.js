import { createExtensionRegistry } from './ExtensionRegistry.js';

/**
 * Built-in aircraft capability metadata.
 * Systems query these capabilities instead of hardcoding `id === 'F16'` or `id === 'MD500'`.
 */
export const BUILTIN_AIRCRAFT_DESCRIPTORS = Object.freeze([
  Object.freeze({
    id: 'B738',
    version: '1.0.0',
    capabilities: ['airliner', 'reversers', 'autothrottle', 'gpws', 'efis', 'custom-livery'],
  }),
  Object.freeze({
    id: 'C172',
    version: '1.0.0',
    capabilities: ['general-aviation', 'piston', 'fixed-gear', 'efis'],
  }),
  Object.freeze({
    id: 'F16',
    version: '1.0.0',
    capabilities: ['fighter', 'afterburner', 'guns', 'missiles', 'rwr', 'countermeasures', 'light-budget'],
  }),
  Object.freeze({
    id: 'MD500',
    version: '1.0.0',
    capabilities: ['rotorcraft', 'helicopter', 'sas', 'hover'],
  }),
]);

/**
 * Create an ExtensionRegistry pre-populated with built-in aircraft descriptors
 * and optional visual factory overrides.
 */
export function createAircraftFactoryRegistry({
  registry = createExtensionRegistry(),
  factories = {},
} = {}) {
  for (const descriptor of BUILTIN_AIRCRAFT_DESCRIPTORS) {
    registry.register('aircraft', {
      ...descriptor,
      createModel: factories[descriptor.id] ?? null,
    }, { owner: 'core', replace: true });
  }

  function registerAircraft(descriptor, { owner = 'addon', replace = true } = {}) {
    return registry.register('aircraft', descriptor, { owner, replace });
  }

  function hasCapability(aircraftId, capability) {
    return registry.hasCapability('aircraft', aircraftId, capability);
  }

  function createModel(aircraftId, context = {}, fallbackId = 'B738') {
    const entry = registry.get('aircraft', aircraftId);
    if (typeof entry?.createModel === 'function') {
      return entry.createModel(context);
    }
    const fallback = registry.get('aircraft', fallbackId);
    if (typeof fallback?.createModel === 'function') {
      return fallback.createModel(context);
    }
    throw new Error(`No aircraft factory registered for "${aircraftId}" (fallback "${fallbackId}")`);
  }

  return Object.freeze({
    registry,
    registerAircraft,
    hasCapability,
    createModel,
    list: () => registry.list('aircraft'),
    get: id => registry.get('aircraft', id),
  });
}
