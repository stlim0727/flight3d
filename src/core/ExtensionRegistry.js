/**
 * Deterministic, typed host registries for both built-in components and
 * external addon packs.
 *
 * Guarantees:
 * - Canonical sorted iteration order (sorted by string `id`) for determinism.
 * - Explicit capability queries (`hasCapability`) to avoid hardcoded ID checks.
 * - Scoped ownership (`owner`) so an addon can unregister cleanly in one call.
 */

export const EXTENSION_DOMAINS = Object.freeze([
  'aircraft',
  'scenarios',
  'worlds',
  'vessels',
  'uiSlots',
  'commands',
]);

function assertDomain(domain) {
  if (!EXTENSION_DOMAINS.includes(domain)) {
    throw new Error(`Unknown extension domain "${domain}"`);
  }
}

function assertId(id, domain) {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error(`Extension id for domain "${domain}" must be a non-empty string`);
  }
}

function normalizeCapabilities(capabilities) {
  if (!capabilities) return Object.freeze([]);
  const unique = new Set();
  for (const item of capabilities) {
    if (typeof item === 'string' && item.trim().length > 0) {
      unique.add(item.trim());
    }
  }
  return Object.freeze([...unique].sort());
}

export function createExtensionRegistry() {
  const stores = Object.fromEntries(EXTENSION_DOMAINS.map(domain => [domain, new Map()]));

  function register(domain, entry, { owner = 'core', replace = false } = {}) {
    assertDomain(domain);
    if (!entry || typeof entry !== 'object') {
      throw new Error(`Extension entry for domain "${domain}" must be an object`);
    }
    assertId(entry.id, domain);
    const store = stores[domain];
    if (store.has(entry.id) && !replace) {
      throw new Error(`Duplicate extension "${entry.id}" in domain "${domain}"`);
    }
    const record = Object.freeze({
      ...entry,
      owner,
      capabilities: normalizeCapabilities(entry.capabilities),
      scope: entry.scope ?? (domain === 'uiSlots' ? 'ui' : 'simulation'),
    });
    store.set(entry.id, record);
    return record;
  }

  function unregister(domain, id) {
    assertDomain(domain);
    return stores[domain].delete(id);
  }

  function unregisterByOwner(owner) {
    let removed = 0;
    for (const domain of EXTENSION_DOMAINS) {
      const store = stores[domain];
      for (const [id, record] of store) {
        if (record.owner === owner) {
          store.delete(id);
          removed += 1;
        }
      }
    }
    return removed;
  }

  function get(domain, id) {
    assertDomain(domain);
    return stores[domain].get(id) ?? null;
  }

  function has(domain, id) {
    assertDomain(domain);
    return stores[domain].has(id);
  }

  /** Returns all entries in canonical sorted ID order for deterministic behavior. */
  function list(domain, predicate = null) {
    assertDomain(domain);
    const entries = [...stores[domain].values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return predicate ? entries.filter(predicate) : entries;
  }

  function hasCapability(domain, id, capability) {
    const record = get(domain, id);
    return Boolean(record && record.capabilities.includes(capability));
  }

  function findByCapability(domain, capability) {
    return list(domain, entry => entry.capabilities.includes(capability));
  }

  function simulationEntries({ includeCore = true } = {}) {
    const result = [];
    for (const domain of EXTENSION_DOMAINS) {
      for (const entry of list(domain)) {
        if (entry.scope === 'simulation' && (includeCore || entry.owner !== 'core')) {
          result.push({
            domain,
            id: entry.id,
            version: entry.version ?? '1.0.0',
            sha256: entry.sha256 ?? null,
            owner: entry.owner,
          });
        }
      }
    }
    return result;
  }

  return Object.freeze({
    register,
    unregister,
    unregisterByOwner,
    get,
    has,
    list,
    hasCapability,
    findByCapability,
    simulationEntries,
  });
}
