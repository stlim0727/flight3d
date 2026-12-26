/**
 * Unified scenario descriptor layer over SPAWN_SCENARIOS, DEV_SCENARIOS, and
 * external addon scenarios. Preserves full compatibility with existing tables
 * while giving new consumers one canonical schema and compatibility matcher.
 */

export function normalizeSpawnScenario(id, entry) {
  const regions = Array.isArray(entry.airports) ? [...entry.airports].sort() : [];
  const aircraft = entry.aircraft ? [entry.aircraft] : null;
  return Object.freeze({
    id,
    source: 'spawn',
    kind: 'spawn',
    tags: Object.freeze(['lobby']),
    regions: Object.freeze(regions),
    aircraft: aircraft ? Object.freeze(aircraft) : null,
    requiredCapabilities: Object.freeze([]),
    labelKey: entry.labelKey ?? null,
    labelKeys: Object.freeze({ ...(entry.labelKeys ?? {}) }),
    briefingKey: entry.briefingKey ?? null,
    lobbyButtonId: entry.lobbyButtonId ?? null,
    setup: typeof entry.setup === 'function' ? entry.setup : null,
    observe: null,
    verdict: null,
  });
}

export function normalizeDevScenario(id, entry) {
  const regions = Array.isArray(entry.airports) ? [...entry.airports].sort() : [];
  const aircraft = Array.isArray(entry.aircraft) ? [...entry.aircraft].sort() : null;
  return Object.freeze({
    id,
    source: 'dev',
    kind: entry.kind ?? 'physical',
    tags: Object.freeze(['dev', entry.kind ?? 'physical']),
    regions: Object.freeze(regions),
    aircraft: aircraft ? Object.freeze(aircraft) : null,
    requiredCapabilities: Object.freeze([]),
    labelKey: entry.labelKey ?? null,
    labelKeys: Object.freeze({}),
    briefingKey: entry.descriptionKey ?? null,
    lobbyButtonId: null,
    duration: Number.isFinite(entry.duration) ? entry.duration : null,
    initial: entry.initial ?? null,
    expectedCrash: entry.expectedCrash ?? null,
    setup: typeof entry.setup === 'function' ? entry.setup : null,
    observe: typeof entry.observe === 'function' ? entry.observe : null,
    verdict: typeof entry.verdict === 'function' ? entry.verdict : null,
  });
}

export function normalizeAddonScenario(entry) {
  if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) {
    throw new Error('Addon scenario requires a non-empty string id');
  }
  const compat = entry.compatibility ?? {};
  const regions = Array.isArray(compat.regions ?? entry.airports)
    ? [...(compat.regions ?? entry.airports)].sort()
    : [];
  const rawAircraft = compat.aircraft ?? (Array.isArray(entry.aircraft) ? entry.aircraft : entry.aircraft ? [entry.aircraft] : null);
  const requiredCaps = Array.isArray(compat.requiredCapabilities)
    ? [...compat.requiredCapabilities].sort()
    : [];
  return Object.freeze({
    id: entry.id,
    source: 'addon',
    kind: entry.kind ?? 'declarative',
    tags: Object.freeze(Array.isArray(entry.tags) ? [...entry.tags].sort() : ['addon']),
    regions: Object.freeze(regions),
    aircraft: rawAircraft ? Object.freeze([...rawAircraft].sort()) : null,
    requiredCapabilities: Object.freeze(requiredCaps),
    labelKey: entry.labelKey ?? null,
    labelKeys: Object.freeze({ ...(entry.labelKeys ?? {}) }),
    briefingKey: entry.briefingKey ?? null,
    lobbyButtonId: null,
    spawn: entry.spawn ?? null,
    setup: typeof entry.setup === 'function' ? entry.setup : null,
    observe: typeof entry.observe === 'function' ? entry.observe : null,
    verdict: typeof entry.verdict === 'function' ? entry.verdict : null,
  });
}

export function buildUnifiedScenarioList({
  spawnScenarios = {},
  devScenarios = {},
  addonScenarios = [],
} = {}) {
  const map = new Map();
  for (const [id, entry] of Object.entries(spawnScenarios)) {
    map.set(id, normalizeSpawnScenario(id, entry));
  }
  for (const [id, entry] of Object.entries(devScenarios)) {
    const namespacedId = id.startsWith('dev:') ? id : `dev:${id}`;
    map.set(namespacedId, normalizeDevScenario(namespacedId, entry));
  }
  for (const entry of addonScenarios) {
    const normalized = normalizeAddonScenario(entry);
    map.set(normalized.id, normalized);
  }
  return Object.freeze(
    [...map.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  );
}

export function isScenarioCompatible(scenario, { region = null, aircraftId = null, capabilities = [] } = {}) {
  if (!scenario) return false;
  if (region && scenario.regions.length > 0 && !scenario.regions.includes(region)) {
    return false;
  }
  if (aircraftId && Array.isArray(scenario.aircraft) && !scenario.aircraft.includes(aircraftId)) {
    return false;
  }
  if (scenario.requiredCapabilities.length > 0) {
    const capSet = new Set(capabilities);
    for (const cap of scenario.requiredCapabilities) {
      if (!capSet.has(cap)) return false;
    }
  }
  return true;
}
