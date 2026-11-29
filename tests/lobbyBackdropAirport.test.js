import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOBBY_BACKDROP_AIRPORTS, loadSavedFlightSelection, pickLobbyBackdropAirport,
} from '../src/config/flightSelection.js';
import { resolveBootFlightSelection } from '../src/config/flightUrls.js';
import { defaultScenarioForRegion, isScenarioAvailable, requiredAircraft } from '../src/config/scenarioRegistry.js';

const never = () => { throw new Error('random must not be consulted'); };
// Picks the candidate at `index` from a list of `count` (mid-bucket, so float error cannot slip).
const at = (index, count = LOBBY_BACKDROP_AIRPORTS.length) => () => (index + 0.5) / count;
const emptyStorage = { getItem: () => null };

test('backdrop candidates are the airports with a cinematic and no forced aircraft', () => {
  assert.deepEqual([...LOBBY_BACKDROP_AIRPORTS], ['coastal', 'lukla', 'incheon', 'neon']);
  for (const airport of LOBBY_BACKDROP_AIRPORTS) {
    assert.ok(isScenarioAvailable(airport, 'demo'), airport);
    assert.equal(requiredAircraft(defaultScenarioForRegion(airport)), undefined, airport);
  }
  // Valley flies only the F-16 mission; Jeju and Patagonia have no cinematic flyby.
  for (const airport of ['valley', 'jeju', 'patagonia']) assert.ok(!LOBBY_BACKDROP_AIRPORTS.includes(airport));
});

test('the injected random number spreads the pick over every candidate', () => {
  const picks = LOBBY_BACKDROP_AIRPORTS.map((_, index) => pickLobbyBackdropAirport(at(index)));
  assert.deepEqual(picks, [...LOBBY_BACKDROP_AIRPORTS]);
  assert.equal(pickLobbyBackdropAirport(() => 0), 'coastal');
  assert.equal(pickLobbyBackdropAirport(() => 0.999999), 'neon');
  // Out-of-contract generators still land on a candidate.
  assert.equal(pickLobbyBackdropAirport(() => 1), 'neon');
  assert.equal(pickLobbyBackdropAirport(() => -0.5), 'coastal');
  assert.equal(pickLobbyBackdropAirport(() => Number.NaN), 'coastal');
  assert.equal(pickLobbyBackdropAirport(at(1, 2), ['jeju', 'lukla']), 'lukla');
});

test('with nothing saved the boot scene is a random backdrop airport', () => {
  const saved = loadSavedFlightSelection(emptyStorage);
  assert.deepEqual(resolveBootFlightSelection('', saved, at(1)), {
    selection: { airport: 'lukla', aircraft: 'B738', scenario: 'runway' }, randomAirport: true,
  });
  assert.equal(resolveBootFlightSelection('', saved, at(3)).selection.airport, 'neon');
});

test('a saved airport is replaced by the random one while aircraft and scenario carry over', () => {
  const saved = { airport: 'jeju', aircraft: 'C172', scenario: 'cruise' };
  assert.deepEqual(resolveBootFlightSelection('', saved, at(0)), {
    selection: { airport: 'coastal', aircraft: 'C172', scenario: 'cruise' }, randomAirport: true,
  });
  // A saved scenario the random airport lacks falls back to that airport's default.
  const cliff = { airport: 'lukla', aircraft: 'B738', scenario: 'cliff' };
  assert.deepEqual(resolveBootFlightSelection('', cliff, at(2)).selection,
    { airport: 'incheon', aircraft: 'B738', scenario: 'runway' });
  assert.equal(resolveBootFlightSelection('', cliff, at(1)).selection.scenario, 'cliff');
});

test('an aircraft-only URL keeps the random airport and flies the linked aircraft', () => {
  const saved = { airport: 'incheon', aircraft: 'B738', scenario: 'runway' };
  assert.deepEqual(resolveBootFlightSelection('?aircraft=C172', saved, at(3)), {
    selection: { airport: 'neon', aircraft: 'C172', scenario: 'runway' }, randomAirport: true,
  });
});

test('a URL that names the flight, launches it or joins a room keeps the linked or saved airport', () => {
  const saved = { airport: 'jeju', aircraft: 'B738', scenario: 'challenge' };
  assert.deepEqual(resolveBootFlightSelection('?terrain=lukla&scenario=cliff', saved, never), {
    selection: { airport: 'lukla', aircraft: 'B738', scenario: 'cliff' }, randomAirport: false,
  });
  // Scenario alone pins the saved airport so the link is not turned into another airport's fallback.
  assert.deepEqual(resolveBootFlightSelection('?scenario=cruise', saved, never).selection,
    { airport: 'jeju', aircraft: 'B738', scenario: 'cruise' });
  for (const search of ['?fly=1', '?instant=1', '?pilotArena=1', '?lat=37.46&lon=126.44', '?x=0&z=0', '?r=abc', '?room=abc']) {
    const boot = resolveBootFlightSelection(search, saved, never);
    assert.equal(boot.randomAirport, false, search);
    assert.equal(boot.selection.airport, 'jeju', search);
  }
});

test('constrained airports stay reachable through links but never come up at random', () => {
  const saved = { airport: 'incheon', aircraft: 'B738', scenario: 'runway' };
  assert.deepEqual(resolveBootFlightSelection('?terrain=valley', saved, never).selection,
    { airport: 'valley', aircraft: 'F16', scenario: 'valley' });
  assert.deepEqual(resolveBootFlightSelection('?terrain=hangang', saved, never).selection,
    { airport: 'neon', aircraft: 'C172', scenario: 'bridge' });
  // A saved Valley mission (F-16 forced) relocates to a backdrop airport with a flyable scenario.
  const valley = { airport: 'valley', aircraft: 'F16', scenario: 'valley' };
  for (let index = 0; index < LOBBY_BACKDROP_AIRPORTS.length; index += 1) {
    const { selection } = resolveBootFlightSelection('', valley, at(index));
    assert.notEqual(selection.airport, 'valley');
    assert.ok(isScenarioAvailable(selection.airport, selection.scenario), JSON.stringify(selection));
  }
  // The saved Neon bridge flight forces the C172; elsewhere the scenario drops to the default.
  const bridge = { airport: 'neon', aircraft: 'C172', scenario: 'bridge' };
  assert.deepEqual(resolveBootFlightSelection('', bridge, at(3)).selection, bridge);
  assert.deepEqual(resolveBootFlightSelection('', bridge, at(0)).selection,
    { airport: 'coastal', aircraft: 'C172', scenario: 'runway' });
});
