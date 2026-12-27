import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFlightUrl, flightCombinations, flightUrl, shouldLaunchFlight } from '../src/config/flightUrls.js';
const saved = { airport: 'lukla', aircraft: 'F16', scenario: 'cruise' };
test('URL overrides saved selection, preserving omitted fields', () => {
  assert.deepEqual(resolveFlightUrl('', saved), saved);
  assert.deepEqual(resolveFlightUrl('?aircraft=C172&terrain=coastal&scenario=approach', saved), { airport: 'coastal', aircraft: 'C172', scenario: 'approach' });
  assert.deepEqual(resolveFlightUrl('?scenario=runway', saved), { ...saved, scenario: 'runway' });
});
test('invalid values and unsupported combinations resolve safely', () => {
  assert.deepEqual(resolveFlightUrl('?aircraft=no&terrain=no&scenario=no', saved), { airport: 'incheon', aircraft: 'B738', scenario: 'runway' });
  // The retired Hangang region links to the Neon Metropolis bridge flight (#551).
  assert.deepEqual(resolveFlightUrl('?terrain=hangang&aircraft=F16&scenario=demo', saved), { airport: 'neon', aircraft: 'C172', scenario: 'bridge' });
  assert.deepEqual(resolveFlightUrl('?terrain=neon&aircraft=B738&scenario=bridge', saved), { airport: 'neon', aircraft: 'C172', scenario: 'bridge' });
  assert.equal(resolveFlightUrl('?terrain=coastal&aircraft=F16&scenario=demo', saved).scenario, 'runway');
  assert.equal(resolveFlightUrl('?terrain=lukla&aircraft=F16&scenario=valley', saved).scenario, 'runway');
  assert.deepEqual(resolveFlightUrl('?terrain=valley&aircraft=F16&scenario=valley', saved), { airport: 'valley', aircraft: 'F16', scenario: 'valley' });
});
test('every listed combination round trips without substitution', () => {
  const rows = flightCombinations();
  // Includes the Neon B738 and C172 demos (#697), MD500 combinations, and Incheon crosswind moved to demo.
  assert.equal(rows.length, 107);
  assert.equal(new Set(rows.map(row => flightUrl(row))).size, rows.length);
  for (const row of rows) {
    const url = new URL(flightUrl(row));
    assert.equal(url.origin + url.pathname, 'https://stlim0727.github.io/flight3d/');
    assert.deepEqual(resolveFlightUrl(url.search, saved), row);
  }
});

test('inherited property names in URL scenarios fall back without throwing', () => {
  for (const scenario of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    for (const airport of ['coastal', 'lukla', 'incheon', 'neon', 'valley', 'jeju']) {
      const result = resolveFlightUrl(`?terrain=${airport}&scenario=${scenario}`, saved);
      assert.equal(result.airport, airport);
      assert.equal(result.scenario, airport === 'valley' ? 'valley' : 'runway');
    }
  }
});

test('direct launch flags work alongside a built-in scenario selection', () => {
  for (const flag of ['fly=1', 'instant=1', 'pilotArena=1']) {
    assert.equal(shouldLaunchFlight(new URLSearchParams(`scenario=cruise&${flag}`), null), true);
  }
  assert.equal(shouldLaunchFlight(new URLSearchParams('scenario=cruise'), null), false);
  assert.equal(shouldLaunchFlight(new URLSearchParams('scenario=published'), { id: 'published' }), true);
});
