import { AIRCRAFT_REGISTRY, DEFAULT_AIRCRAFT_ID, resolveAircraftConfig } from './aircraftConfigs.js';
import { EXTERNAL_DESTINATION_CODES } from './externalDestinations.js';
import { defaultScenarioForRegion, isScenarioAvailable, requiredAircraft } from './scenarioRegistry.js';

export const AIRPORT_STORAGE_KEY = 'flight3d.airport';
export const AIRCRAFT_STORAGE_KEY = 'flight3d.aircraft';
export const PLANE_STORAGE_KEY = 'flight3d.plane';
export const SCENARIO_STORAGE_KEY = 'flight3d.scenario';
export const PRESET_STORAGE_KEY = 'flight3d.preset';
export const DESTINATION_STORAGE_KEY = 'flight3d.destination';
export const MAP_PLAN_STORAGE_KEY = 'flight3d.mapPlan.v1';

const VALID_MAP_PLAN_STATES = new Set(['runway', 'cruise', 'approach']);
const MAX_MAP_TEXT_LENGTH = 120;
const TILE_ID_PATTERN = /^\d{1,2}-\d{1,2}$/;

export const VALID_AIRPORTS = Object.freeze(['coastal', 'lukla', 'incheon', 'neon', 'valley', 'jeju', 'patagonia']);
export const DESTINATION_CHOICES = Object.freeze(['none', ...VALID_AIRPORTS, ...EXTERNAL_DESTINATION_CODES]);
// Retired regions and the flight that replaced them: the Han River region became the
// Neon Metropolis bridge flight (#551), so saved choices and old links keep working.
const LEGACY_REGIONS = Object.freeze({ hangang: { airport: 'neon', scenario: 'bridge' } });
export const DEFAULT_AIRPORT = 'incheon';
export const DEFAULT_AIRCRAFT = DEFAULT_AIRCRAFT_ID || 'B738';

export function resolveAirport(airport) {
  if (Object.hasOwn(LEGACY_REGIONS, airport)) return LEGACY_REGIONS[airport].airport;
  return VALID_AIRPORTS.includes(airport) ? airport : DEFAULT_AIRPORT;
}

/** The scenario a retired region now stands for, or undefined. */
export function legacyRegionScenario(airport) {
  return Object.hasOwn(LEGACY_REGIONS, airport) ? LEGACY_REGIONS[airport].scenario : undefined;
}

/**
 * Airport, aircraft and scenario wishes resolved together: a region or scenario that
 * always flies one aircraft overrides the aircraft wish.
 */
export function resolveFlightSelection({ airport: airportWish, aircraft: aircraftWish, scenario: scenarioWish } = {}) {
  const airport = resolveAirport(airportWish);
  let aircraft = airport === 'valley' ? 'F16' : resolveAircraft(aircraftWish);
  const scenario = resolveScenario(legacyRegionScenario(airportWish) ?? scenarioWish, airport, aircraft);
  aircraft = requiredAircraft(scenario) ?? aircraft;
  return { airport, aircraft, scenario };
}

export function resolveAircraft(aircraft) {
  return resolveAircraftConfig(aircraft) ? aircraft : DEFAULT_AIRCRAFT;
}

export function resolveScenario(scenario, airport = DEFAULT_AIRPORT, aircraft = DEFAULT_AIRCRAFT) {
  const fallback = defaultScenarioForRegion(airport);
  if (airport === 'valley') return fallback;
  if (!scenario || typeof scenario !== 'string') return fallback;
  if (!isScenarioAvailable(airport, scenario)) return fallback;
  if (scenario === 'valley' && aircraft !== 'F16') return fallback;
  if (scenario === 'demo') {
    if (aircraft === 'F16' && !['lukla', 'incheon', 'jeju'].includes(airport)) return fallback;
    if (['incheon', 'jeju'].includes(airport) && !['B738', 'C172', 'F16'].includes(aircraft)) return fallback;
  }
  return scenario;
}

function getSafeStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadSavedFlightSelection(storage) {
  const s = getSafeStorage(storage);
  let savedAirport = null;
  let savedAircraft = null;
  let savedScenario = null;
  try {
    savedAirport = s?.getItem(AIRPORT_STORAGE_KEY);
    savedAircraft = s?.getItem(AIRCRAFT_STORAGE_KEY) || s?.getItem(PLANE_STORAGE_KEY);
    savedScenario = s?.getItem(SCENARIO_STORAGE_KEY) || s?.getItem(PRESET_STORAGE_KEY);
  } catch {
    /* Storage unavailable or throws */
  }
  return resolveFlightSelection({ airport: savedAirport, aircraft: savedAircraft, scenario: savedScenario });
}

export function saveSavedAirport(airport, storage) {
  if (!airport) return;
  const s = getSafeStorage(storage);
  try {
    s?.setItem(AIRPORT_STORAGE_KEY, airport);
  } catch {
    /* Storage unavailable */
  }
}

export function saveSavedAircraft(aircraft, storage) {
  if (!aircraft) return;
  const s = getSafeStorage(storage);
  try {
    s?.setItem(AIRCRAFT_STORAGE_KEY, aircraft);
    s?.setItem(PLANE_STORAGE_KEY, aircraft);
  } catch {
    /* Storage unavailable */
  }
}

export function saveSavedScenario(scenario, storage) {
  if (!scenario) return;
  const s = getSafeStorage(storage);
  try {
    s?.setItem(SCENARIO_STORAGE_KEY, scenario);
    s?.setItem(PRESET_STORAGE_KEY, scenario);
  } catch {
    /* Storage unavailable */
  }
}

export function resolveDestination(value) {
  return DESTINATION_CHOICES.includes(value) ? value : 'none';
}

export function loadSavedDestination(storage) {
  const s = getSafeStorage(storage);
  try {
    return resolveDestination(s?.getItem(DESTINATION_STORAGE_KEY));
  } catch {
    return 'none';
  }
}

export function saveSavedDestination(destination, storage) {
  const s = getSafeStorage(storage);
  try {
    s?.setItem(DESTINATION_STORAGE_KEY, resolveDestination(destination));
  } catch {
    /* Storage unavailable */
  }
}

function sanitizeMapPoint(point) {
  if (!point || typeof point !== 'object' || Array.isArray(point)) return null;
  const id = typeof point.id === 'string' && point.id.trim().length > 0 && point.id.length <= MAX_MAP_TEXT_LENGTH ? point.id : null;
  const label = typeof point.label === 'string' && point.label.trim().length > 0 && point.label.length <= MAX_MAP_TEXT_LENGTH ? point.label : id;
  if (!id || !label) return null;
  if (typeof point.latitude !== 'number' || !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90) return null;
  if (typeof point.longitude !== 'number' || !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180) return null;
  const entry = {
    kind: 'point',
    id,
    label,
    latitude: point.latitude,
    longitude: point.longitude,
  };
  for (const field of ['code', 'iata', 'addonId', 'scenarioId', 'scenarioPackId']) {
    if (typeof point[field] === 'string' && point[field].length > 0 && point[field].length <= MAX_MAP_TEXT_LENGTH) {
      entry[field] = point[field];
    }
  }
  for (const field of ['altitudeM', 'headingDeg', 'elevationM']) {
    if (typeof point[field] === 'number' && Number.isFinite(point[field])) entry[field] = point[field];
  }
  if (typeof point.tileId === 'string' && TILE_ID_PATTERN.test(point.tileId)) entry.tileId = point.tileId;
  return entry;
}

function sanitizeMapAirport(airport) {
  if (!airport || typeof airport !== 'object' || Array.isArray(airport)) return null;
  const code = typeof airport.code === 'string' && airport.code.trim().length > 0 && airport.code.length <= 32 ? airport.code : null;
  if (!code) return null;
  if (typeof airport.latitude !== 'number' || !Number.isFinite(airport.latitude) || airport.latitude < -90 || airport.latitude > 90) return null;
  if (typeof airport.longitude !== 'number' || !Number.isFinite(airport.longitude) || airport.longitude < -180 || airport.longitude > 180) return null;
  const entry = {
    code,
    name: typeof airport.name === 'string' && airport.name.length <= MAX_MAP_TEXT_LENGTH ? airport.name : code,
    latitude: airport.latitude,
    longitude: airport.longitude,
  };
  for (const field of ['iata', 'nameKo', 'nameEn']) {
    if (typeof airport[field] === 'string' && airport[field].length > 0 && airport[field].length <= MAX_MAP_TEXT_LENGTH) {
      entry[field] = airport[field];
    }
  }
  if (typeof airport.elevationM === 'number' && Number.isFinite(airport.elevationM)) entry.elevationM = airport.elevationM;
  if (typeof airport.tileId === 'string' && TILE_ID_PATTERN.test(airport.tileId)) entry.tileId = airport.tileId;
  if (Array.isArray(airport.runways)) {
    entry.runways = airport.runways.slice(0, 12).filter(r => r && typeof r === 'object' && !Array.isArray(r));
  }
  return entry;
}

export function sanitizeSavedMapPlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null;
  if (!VALID_MAP_PLAN_STATES.has(plan.state)) return null;
  const airportCode = typeof plan.airportCode === 'string' && plan.airportCode.trim().length > 0 && plan.airportCode.length <= 32
    ? plan.airportCode.trim()
    : '';
  const pointId = typeof plan.pointId === 'string' && plan.pointId.trim().length > 0 && plan.pointId.length <= MAX_MAP_TEXT_LENGTH
    ? plan.pointId.trim()
    : '';
  if (!airportCode && !pointId) return null;
  const sanitized = {
    state: plan.state,
    airportCode,
    runwayKey: typeof plan.runwayKey === 'string' && plan.runwayKey.length <= 64 ? plan.runwayKey : '',
    pointId,
  };
  if (typeof plan.tileId === 'string' && TILE_ID_PATTERN.test(plan.tileId)) sanitized.tileId = plan.tileId;
  if (pointId && plan.point) {
    const cleanPoint = sanitizeMapPoint(plan.point);
    if (cleanPoint) sanitized.point = cleanPoint;
  }
  if (airportCode && plan.airport) {
    const cleanAirport = sanitizeMapAirport(plan.airport);
    if (cleanAirport) sanitized.airport = cleanAirport;
  }
  return sanitized;
}

export function loadSavedMapPlan(storage) {
  const s = getSafeStorage(storage);
  try {
    const raw = s?.getItem(MAP_PLAN_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeSavedMapPlan(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveSavedMapPlan(plan, storage) {
  const s = getSafeStorage(storage);
  try {
    const sanitized = sanitizeSavedMapPlan(plan);
    if (!sanitized) {
      s?.removeItem?.(MAP_PLAN_STORAGE_KEY);
      return null;
    }
    s?.setItem(MAP_PLAN_STORAGE_KEY, JSON.stringify(sanitized));
    return sanitized;
  } catch {
    return null;
  }
}

export function saveFlightSelection({ airport, aircraft, scenario, mapPlan } = {}, storage) {
  if (airport) saveSavedAirport(airport, storage);
  if (aircraft) saveSavedAircraft(aircraft, storage);
  if (scenario) saveSavedScenario(scenario, storage);
  if (mapPlan !== undefined) saveSavedMapPlan(mapPlan, storage);
}

/**
 * The menu holds what the pilot wants, the scene holds what was last flown. A start only
 * rebuilds the world when the two disagree; an unchanged menu releases the held flight.
 */
export function hasPendingFlightSelection(pending, live) {
  return pending.airport !== live.airport
    || pending.aircraft !== live.aircraft
    || pending.scenario !== live.scenario;
}
