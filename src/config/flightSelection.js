import { AIRCRAFT_REGISTRY, DEFAULT_AIRCRAFT_ID, resolveAircraftConfig } from './aircraftConfigs.js';
import { EXTERNAL_DESTINATION_CODES } from './externalDestinations.js';
import { defaultScenarioForRegion, isScenarioAvailable, requiredAircraft } from './scenarioRegistry.js';

export const AIRPORT_STORAGE_KEY = 'flight3d.airport';
export const AIRCRAFT_STORAGE_KEY = 'flight3d.aircraft';
export const PLANE_STORAGE_KEY = 'flight3d.plane';
export const SCENARIO_STORAGE_KEY = 'flight3d.scenario';
export const PRESET_STORAGE_KEY = 'flight3d.preset';
export const DESTINATION_STORAGE_KEY = 'flight3d.destination';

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

/**
 * Airports the lobby may open on at random: each has the cinematic flyby behind the
 * menu, and its default scenario flies whatever aircraft the pilot last chose.
 */
export const LOBBY_BACKDROP_AIRPORTS = Object.freeze(VALID_AIRPORTS.filter(airport =>
  isScenarioAvailable(airport, 'demo') && requiredAircraft(defaultScenarioForRegion(airport)) === undefined));

/** One backdrop airport drawn with `random` (a Math.random-like generator). */
export function pickLobbyBackdropAirport(random = Math.random, candidates = LOBBY_BACKDROP_AIRPORTS) {
  const draw = Number(random());
  const index = Number.isFinite(draw) ? Math.floor(draw * candidates.length) : 0;
  return candidates[Math.min(candidates.length - 1, Math.max(0, index))];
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

export function saveFlightSelection({ airport, aircraft, scenario } = {}, storage) {
  if (airport) saveSavedAirport(airport, storage);
  if (aircraft) saveSavedAircraft(aircraft, storage);
  if (scenario) saveSavedScenario(scenario, storage);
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
