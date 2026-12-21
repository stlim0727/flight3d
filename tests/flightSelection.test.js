import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AIRPORT_STORAGE_KEY,
  AIRCRAFT_STORAGE_KEY,
  PLANE_STORAGE_KEY,
  SCENARIO_STORAGE_KEY,
  PRESET_STORAGE_KEY,
  VALID_AIRPORTS,
  DEFAULT_AIRPORT,
  DEFAULT_AIRCRAFT,
  resolveAirport,
  resolveAircraft,
  resolveScenario,
  loadSavedFlightSelection,
  saveSavedAirport,
  saveSavedAircraft,
  saveSavedScenario,
  saveFlightSelection,
  hasPendingFlightSelection,
  DESTINATION_STORAGE_KEY,
  MAP_PLAN_STORAGE_KEY,
  resolveDestination,
  loadSavedDestination,
  saveSavedDestination,
  sanitizeSavedMapPlan,
  loadSavedMapPlan,
  saveSavedMapPlan,
} from '../src/config/flightSelection.js';
import { DEFAULT_SCENARIO, defaultScenarioForRegion } from '../src/config/scenarioRegistry.js';

function createMockStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    get store() {
      return Object.fromEntries(store.entries());
    },
  };
}

test('storage keys follow repository convention', () => {
  assert.equal(AIRPORT_STORAGE_KEY, 'flight3d.airport');
  assert.equal(AIRCRAFT_STORAGE_KEY, 'flight3d.aircraft');
  assert.equal(PLANE_STORAGE_KEY, 'flight3d.plane');
  assert.equal(SCENARIO_STORAGE_KEY, 'flight3d.scenario');
  assert.equal(PRESET_STORAGE_KEY, 'flight3d.preset');
});

test('default selection constants are valid', () => {
  assert.equal(DEFAULT_AIRPORT, 'incheon');
  assert.equal(DEFAULT_AIRCRAFT, 'B738');
  assert.equal(DEFAULT_SCENARIO, 'runway');
  assert.deepEqual([...VALID_AIRPORTS], ['coastal', 'lukla', 'incheon', 'neon', 'valley', 'jeju', 'patagonia']);
});

test('resolveAirport accepts known airports and degrades unknown ones', () => {
  for (const airport of VALID_AIRPORTS) {
    assert.equal(resolveAirport(airport), airport);
  }
  for (const invalid of [null, undefined, '', 'unknown', 'mars', 123]) {
    assert.equal(resolveAirport(invalid), DEFAULT_AIRPORT);
  }
});

test('resolveAircraft accepts known aircraft and degrades unknown ones', () => {
  for (const aircraft of ['B738', 'C172', 'F16']) {
    assert.equal(resolveAircraft(aircraft), aircraft);
  }
  for (const invalid of [null, undefined, '', 'A320', 'Concorde', 747]) {
    assert.equal(resolveAircraft(invalid), DEFAULT_AIRCRAFT);
  }
});

test('resolveScenario validates scenario availability and demo constraints', () => {
  // Common scenarios
  assert.equal(resolveScenario('runway', 'coastal', 'B738'), 'runway');
  assert.equal(resolveScenario('approach', 'lukla', 'C172'), 'approach');
  assert.equal(resolveScenario('cruise', 'incheon', 'B738'), 'cruise');
  assert.equal(resolveScenario('cliff', 'lukla', 'B738'), 'cliff');

  // Incompatible scenario for airport
  assert.equal(resolveScenario('cliff', 'coastal', 'B738'), DEFAULT_SCENARIO);
  assert.equal(resolveScenario('cliff', 'incheon', 'C172'), DEFAULT_SCENARIO);
  assert.equal(resolveScenario('invalid_preset', 'lukla', 'B738'), DEFAULT_SCENARIO);

  // Demo constraints
  assert.equal(resolveScenario('demo', 'lukla', 'F16'), 'demo');
  assert.equal(resolveScenario('demo', 'coastal', 'F16'), DEFAULT_SCENARIO);
  assert.equal(resolveScenario('demo', 'incheon', 'B738'), 'demo');
  assert.equal(resolveScenario('demo', 'incheon', 'C172'), 'demo');
  assert.equal(resolveScenario('demo', 'incheon', 'F16'), 'demo');

  // Missing or non-string
  assert.equal(resolveScenario(null), DEFAULT_SCENARIO);
  assert.equal(resolveScenario(undefined), DEFAULT_SCENARIO);
  assert.equal(resolveScenario(123), DEFAULT_SCENARIO);
});

test('loadSavedFlightSelection restores defaults when storage is empty', () => {
  const storage = createMockStorage();
  const selection = loadSavedFlightSelection(storage);
  assert.deepEqual(selection, {
    airport: 'incheon',
    aircraft: 'B738',
    scenario: 'runway',
  });
});

test('loadSavedFlightSelection restores saved airport, aircraft, and scenario', () => {
  const storage = createMockStorage({
    'flight3d.airport': 'lukla',
    'flight3d.aircraft': 'C172',
    'flight3d.scenario': 'approach',
  });
  const selection = loadSavedFlightSelection(storage);
  assert.deepEqual(selection, {
    airport: 'lukla',
    aircraft: 'C172',
    scenario: 'approach',
  });
});

test('loadSavedFlightSelection supports alternate plane and preset storage keys', () => {
  const storage = createMockStorage({
    'flight3d.airport': 'neon',
    'flight3d.plane': 'F16',
    'flight3d.preset': 'cruise',
  });
  const selection = loadSavedFlightSelection(storage);
  assert.deepEqual(selection, {
    airport: 'neon',
    aircraft: 'F16',
    scenario: 'cruise',
  });
});

test('loadSavedFlightSelection degrades invalid or incompatible stored values', () => {
  const storage = createMockStorage({
    'flight3d.airport': 'coastal',
    'flight3d.aircraft': 'SpaceShuttle',
    'flight3d.scenario': 'cliff', // Cliff is only at Lukla
  });
  const selection = loadSavedFlightSelection(storage);
  assert.deepEqual(selection, {
    airport: 'coastal',
    aircraft: 'B738',
    scenario: 'runway',
  });
});

test('loadSavedFlightSelection safely handles unavailable or throwing storage', () => {
  const throwingStorage = {
    getItem() {
      throw new Error('Access denied (e.g. private browsing)');
    },
  };
  const selection = loadSavedFlightSelection(throwingStorage);
  assert.deepEqual(selection, {
    airport: 'incheon',
    aircraft: 'B738',
    scenario: 'runway',
  });
  assert.deepEqual(loadSavedFlightSelection(null), {
    airport: 'incheon',
    aircraft: 'B738',
    scenario: 'runway',
  });
});

test('saveSavedAirport, saveSavedAircraft, saveSavedScenario write to storage', () => {
  const storage = createMockStorage();

  saveSavedAirport('lukla', storage);
  assert.equal(storage.getItem('flight3d.airport'), 'lukla');

  saveSavedAircraft('C172', storage);
  assert.equal(storage.getItem('flight3d.aircraft'), 'C172');
  assert.equal(storage.getItem('flight3d.plane'), 'C172');

  saveSavedScenario('approach', storage);
  assert.equal(storage.getItem('flight3d.scenario'), 'approach');
  assert.equal(storage.getItem('flight3d.preset'), 'approach');
});

test('saveFlightSelection writes all properties', () => {
  const storage = createMockStorage();
  saveFlightSelection({ airport: 'neon', aircraft: 'F16', scenario: 'cruise' }, storage);

  assert.equal(storage.getItem('flight3d.airport'), 'neon');
  assert.equal(storage.getItem('flight3d.aircraft'), 'F16');
  assert.equal(storage.getItem('flight3d.plane'), 'F16');
  assert.equal(storage.getItem('flight3d.scenario'), 'cruise');
  assert.equal(storage.getItem('flight3d.preset'), 'cruise');
});

test('saving safely ignores throwing or missing storage', () => {
  const throwingStorage = {
    setItem() {
      throw new Error('Storage full');
    },
  };
  assert.doesNotThrow(() => saveSavedAirport('lukla', throwingStorage));
  assert.doesNotThrow(() => saveSavedAircraft('C172', throwingStorage));
  assert.doesNotThrow(() => saveSavedScenario('approach', throwingStorage));
  assert.doesNotThrow(() => saveFlightSelection({ airport: 'lukla' }, null));
  assert.doesNotThrow(() => saveSavedAirport(null, createMockStorage()));
  assert.doesNotThrow(() => saveSavedAircraft('', createMockStorage()));
  assert.doesNotThrow(() => saveSavedScenario(undefined, createMockStorage()));
});

test('roundtrip saving and restoring matches selection across page reloads', () => {
  const storage = createMockStorage();

  saveFlightSelection({
    airport: 'lukla',
    aircraft: 'F16',
    scenario: 'cliff',
  }, storage);

  const restored = loadSavedFlightSelection(storage);
  assert.deepEqual(restored, {
    airport: 'lukla',
    aircraft: 'F16',
    scenario: 'cliff',
  });
});


test('the retired Hangang region restores as the Neon Metropolis bridge flight in a C172 (#551)', () => {
  const storage = createMockStorage();
  saveFlightSelection({airport:'hangang', aircraft:'B738', scenario:'runway'}, storage);
  assert.deepEqual(loadSavedFlightSelection(storage), {airport:'neon', aircraft:'C172', scenario:'bridge'});
  assert.equal(resolveAirport('hangang'), 'neon');
  for (const airport of ['coastal','incheon','lukla','neon','valley']) assert.notEqual(resolveScenario('hangang', airport), 'hangang');
});

test('the bridge flight is a Neon Metropolis scenario that always flies the C172', () => {
  const storage = createMockStorage();
  saveFlightSelection({airport:'neon', aircraft:'F16', scenario:'bridge'}, storage);
  assert.deepEqual(loadSavedFlightSelection(storage), {airport:'neon', aircraft:'C172', scenario:'bridge'});
  for (const airport of ['coastal','incheon','lukla']) assert.equal(resolveScenario('bridge', airport), 'runway');
  assert.equal(resolveScenario('bridge', 'valley'), 'valley');
});

test('hasPendingFlightSelection reports only real differences from the flown scene', () => {
  const live = { airport: 'coastal', aircraft: 'B738', scenario: 'runway' };
  assert.equal(hasPendingFlightSelection({ ...live }, live), false);
  assert.equal(hasPendingFlightSelection({ ...live, airport: 'lukla' }, live), true);
  assert.equal(hasPendingFlightSelection({ ...live, aircraft: 'C172' }, live), true);
  assert.equal(hasPendingFlightSelection({ ...live, scenario: 'demo' }, live), true);
});

test('a menu choice that was never flown stays a pending difference', () => {
  // localStorage is written at start, so a reloaded menu that was never flown still
  // differs from the scene that booted from the last flown selection.
  const storage = createMockStorage();
  saveFlightSelection({ airport: 'lukla', aircraft: 'C172', scenario: 'cliff' }, storage);
  const flown = loadSavedFlightSelection(storage);
  assert.equal(hasPendingFlightSelection({ ...flown }, flown), false);
  assert.equal(hasPendingFlightSelection({ ...flown, airport: 'incheon' }, flown), true);
});

test('destination selection persists and rejects unknown airports', () => {
  const storage = createMockStorage();
  assert.equal(loadSavedDestination(storage), 'none');
  saveSavedDestination('jeju', storage);
  assert.equal(storage.store[DESTINATION_STORAGE_KEY], 'jeju');
  assert.equal(loadSavedDestination(storage), 'jeju');
  saveSavedDestination('atlantis', storage);
  assert.equal(loadSavedDestination(storage), 'none');
  assert.equal(resolveDestination('neon'), 'neon');
  assert.equal(resolveDestination('RKSS'), 'RKSS');
});

test('patagonia defaults to cruise and resolves unavailable runway scenarios to cruise', () => {
  assert.equal(defaultScenarioForRegion('patagonia'), 'cruise');
  assert.equal(resolveScenario(undefined, 'patagonia'), 'cruise');
  assert.equal(resolveScenario('runway', 'patagonia'), 'cruise');

  const storage = createMockStorage({
    'flight3d.airport': 'patagonia',
    'flight3d.scenario': 'runway',
  });
  assert.deepEqual(loadSavedFlightSelection(storage), {
    airport: 'patagonia',
    aircraft: 'B738',
    scenario: 'cruise',
  });
});

test('saved map plan roundtrips global airports and custom cruise points, and clears on null', () => {
  const storage = createMockStorage();
  assert.equal(MAP_PLAN_STORAGE_KEY, 'flight3d.mapPlan.v1');
  assert.equal(loadSavedMapPlan(storage), null);

  const airportPlan = {
    state: 'approach',
    airportCode: 'KJFK',
    runwayKey: '04L:04L',
    pointId: '',
    tileId: '10-12',
    airport: {
      code: 'KJFK',
      iata: 'JFK',
      name: 'John F. Kennedy International',
      latitude: 40.6413,
      longitude: -73.7781,
      elevationM: 4,
      tileId: '10-12',
      runways: [{ id: '04L/22R', lengthM: 3682 }],
    },
  };
  saveSavedMapPlan(airportPlan, storage);
  assert.deepEqual(loadSavedMapPlan(storage), airportPlan);

  const pointPlan = {
    state: 'cruise',
    airportCode: '',
    runwayKey: '',
    pointId: 'custom-mount-everest',
    point: {
      kind: 'point',
      id: 'custom-mount-everest',
      label: 'Mount Everest',
      latitude: 27.9881,
      longitude: 86.925,
      altitudeM: 9200,
    },
  };
  saveFlightSelection({ airport: 'incheon', aircraft: 'F16', scenario: 'cruise', mapPlan: pointPlan }, storage);
  assert.deepEqual(loadSavedMapPlan(storage), pointPlan);

  // Omitting mapPlan in saveFlightSelection must not erase the saved map plan.
  saveFlightSelection({ airport: 'incheon', aircraft: 'C172', scenario: 'cruise' }, storage);
  assert.deepEqual(loadSavedMapPlan(storage), pointPlan);

  // Saving null or state 'none' clears the saved map plan.
  saveSavedMapPlan(null, storage);
  assert.equal(loadSavedMapPlan(storage), null);
  assert.equal(storage.getItem(MAP_PLAN_STORAGE_KEY), null);

  saveSavedMapPlan(airportPlan, storage);
  saveSavedMapPlan({ state: 'none', airportCode: 'KJFK' }, storage);
  assert.equal(loadSavedMapPlan(storage), null);
});

test('sanitizeSavedMapPlan rejects invalid states, missing targets, and corrupt storage', () => {
  assert.equal(sanitizeSavedMapPlan(null), null);
  assert.equal(sanitizeSavedMapPlan({ state: 'valley', airportCode: 'KJFK' }), null);
  assert.equal(sanitizeSavedMapPlan({ state: 'runway', airportCode: '', pointId: '' }), null);
  assert.equal(sanitizeSavedMapPlan({ state: 'cruise', airportCode: 'RJTT', tileId: 'bad' }).tileId, undefined);
  assert.equal(loadSavedMapPlan(createMockStorage({ [MAP_PLAN_STORAGE_KEY]: '{not json' })), null);
});
