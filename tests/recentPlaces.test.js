import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RECENT_PLACES_KEY,
  loadRecentPlaces,
  recordRecentPlace,
  recentPlaceKey,
  saveRecentPlaces,
} from '../src/config/recentPlaces.js';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
  };
}

test('recordRecentPlace puts latest visit first, deduplicates, and caps length', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadRecentPlaces(storage), []);

  recordRecentPlace({ kind: 'airport', id: 'RKSI', code: 'RKSI', iata: 'ICN', label: 'Incheon', latitude: 37.469, longitude: 126.451 }, storage);
  recordRecentPlace({ kind: 'point', id: 'paris-eiffel', label: 'Paris · Eiffel Tower', latitude: 48.858, longitude: 2.294 }, storage);
  recordRecentPlace({ kind: 'region', id: 'lukla', nameKey: 'lukla.vnlk', label: 'Lukla (VNLK)' }, storage);
  // Revisiting an airport moves it back to the front without duplicating it.
  const list = recordRecentPlace({ kind: 'airport', id: 'RKSI', code: 'RKSI', iata: 'ICN', label: 'Incheon', latitude: 37.469, longitude: 126.451 }, storage);

  assert.deepEqual(list.map(recentPlaceKey), ['airport:RKSI', 'region:lukla', 'point:paris-eiffel']);

  for (let i = 0; i < 15; i += 1) {
    recordRecentPlace({ kind: 'airport', id: `K${String(i).padStart(3, '0')}`, label: `Airport ${i}`, latitude: 35, longitude: -100 }, storage);
  }
  assert.equal(loadRecentPlaces(storage).length, 12);
});

test('loadRecentPlaces drops malformed entries and survives unavailable storage', () => {
  const storage = memoryStorage();
  storage.setItem(RECENT_PLACES_KEY, JSON.stringify([
    { kind: 'airport', id: 'BAD', label: 'No coords' },
    { kind: 'unknown', id: 'X', label: 'Bad kind', latitude: 0, longitude: 0 },
    { kind: 'airport', id: 'KJFK', code: 'KJFK', label: 'JFK', latitude: 40.639, longitude: -73.779 },
    { kind: 'region', id: 'neon', label: 'Neon Metropolis' },
  ]));
  const loaded = loadRecentPlaces(storage);
  assert.deepEqual(loaded.map(recentPlaceKey), ['airport:KJFK', 'region:neon']);

  const saved = saveRecentPlaces([{ kind: 'airport', id: 'RJTT', label: 'Haneda', latitude: 35.55, longitude: 139.78 }], null);
  assert.deepEqual(saved.map(recentPlaceKey), ['airport:RJTT']);
});

test('recent places preserve add-on identity and distinguish packs reusing an ID', () => {
  const storage = memoryStorage();
  recordRecentPlace({
    kind: 'point',
    id: 'scenario:shared',
    addonId: 'pack-a',
    scenarioId: 'intro',
    scenarioPackId: 'pack-a',
    label: 'Pack A Start',
    latitude: 37.5,
    longitude: 127.0,
    altitudeM: 900,
    headingDeg: 180,
  }, storage);
  const list = recordRecentPlace({
    kind: 'point',
    id: 'scenario:shared',
    addonId: 'pack-b',
    scenarioId: 'intro',
    scenarioPackId: 'pack-b',
    label: 'Pack B Start',
    latitude: 48.8,
    longitude: 2.3,
    altitudeM: 500,
    headingDeg: 270,
  }, storage);

  assert.equal(list.length, 2);
  assert.equal(list[0].addonId, 'pack-b');
  assert.equal(list[1].addonId, 'pack-a');
  assert.equal(list[1].altitudeM, 900);
  assert.equal(list[1].headingDeg, 180);
  assert.notEqual(recentPlaceKey(list[0]), recentPlaceKey(list[1]));
});
