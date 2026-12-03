import test from 'node:test';
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { CarrierRaid } from '../src/addons/CarrierRaid.js';
import { AddonScenarioRunner } from '../src/addons/ScenarioRunner.js';
import { AirToAirMissileSystem, BanditTarget } from '../src/weapons/AirToAirMissileSystem.js';
import { buildScriptObservation } from '../src/addons/scenarioScripts.js';
import { VesselInstance } from '../src/environment/AddonVessels.js';

const rules = { id: 'protect', type: 'defend-vessel', attackers: 8, integrity: 4, seed: 72,
  defenderGroupId: 'blue', escortGroupId: 'red', vesselId: 'ship', launchMode: 'airborne' };
const roster = { vessel: {}, deckBusy: false, defenders: ['A','B','C','D'], escorts: ['E','F'] };
function run(seed, fps, cover, integrity = 4) {
  const raid = new CarrierRaid({ ...rules, seed, integrity }, 4);
  if (cover) assert.ok(raid.orderCover());
  for (let i = 0; i < 100 * fps && raid.status === 'active'; i++) raid.advance(1/fps, () => roster);
  assert.notEqual(raid.status, 'active');
  const runner = new AddonScenarioRunner();
  runner.start({ id: 'r', objectives: [rules] });
  const events = runner.update(1, { raid });
  assert.equal(runner.status, raid.status);
  assert.equal(events.at(-1).type, raid.status === 'completed' ? 'complete' : 'fail');
  assert.deepEqual(runner.update(3, { raid }), []);
  assert.equal(new Set(raid.tokens.map(t => t.kind + '/' + (t.kind === 'guard' ? t.target : t.source))).size,
    raid.tokens.length);
  for (const event of raid.log.filter(e => ['turned-back','intercepted'].includes(e.cause))) {
    assert.ok(!raid.tokens.some(t => t.kind === 'payload' && t.source === event.target));
  }
  return { status: raid.status, hp: raid.integrity, log: raid.log };
}

test('seeded raid turns produce reproducible hits, splashes, early aborts and terminal outcomes', () => {
  const causes = new Set(), statuses = new Set();
  for (let seed = 0; seed < 12; seed++) {
    const expected = run(seed, 30, true, 2);
    assert.deepEqual(run(seed, 144, true, 2), expected);
    statuses.add(expected.status);
    expected.log.forEach(e => causes.add(e.cause));
  }
  assert.equal(statuses.size, 2);
  for (const cause of ['released','deck-hit','splash','turned-back','intercepted']) assert.ok(causes.has(cause));
  assert.notDeepEqual(run(72, 60, true), run(72, 60, false));
});

test('staged queue reserves the lane, holds for recovery or deck damage and resumes one launch at a time', () => {
  const raid = new CarrierRaid({ ...rules, launchMode: 'staged' }, 4);
  const launches = [];
  const board = { ...roster, deckBusy: true };
  const step = dt => raid.advance(dt, () => board, (_v, index) => { launches.push([raid.turn, index]); return true; });
  step(6);
  assert.equal(raid.queue, 4);
  board.deckBusy = false;
  step(0);
  assert.deepEqual(launches, []);
  step(2);
  raid.closedUntil = 8;
  step(6);
  assert.deepEqual(launches, [[4,0]]);
  step(6);
  assert.deepEqual(launches, [[4,0],[8,1],[10,2]]);
  assert.equal(raid.queue, 1);
  const reset = new CarrierRaid({ ...rules, launchMode: 'staged' }, 4);
  assert.equal(reset.queue, 4);
  assert.equal(reset.integrity, 4);
  assert.deepEqual(reset.log, []);
});

test('real formation roster survives takeover, ignores the camera and feeds the bounded script channel', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  combat.raid = new CarrierRaid(rules, 1);
  const vessel = new VesselInstance({ id: 'ship', descriptor: { flightDeck: { widthM: 20, lengthM: 100, heightM: 15 } } });
  const pilot = combat.addTarget(new BanditTarget({ callsign: 'A', faction: 'friendly', groupId: 'blue',
    position: new Vector3(0, 100, 1000), velocity: new Vector3(0, 0, -25) }));
  const world = { active: false, spectator: true, formationsActive: true, raidVessel: vessel,
    position: new Vector3(0, 15, 0), quaternion: new Quaternion(), velocity: new Vector3() };
  combat.update(2.02, world);
  assert.equal(combat.raid.defenders, 1);
  const first = combat.raid.observation();
  combat.update(0, world);
  assert.deepEqual(combat.raid.observation(), first);
  combat.removeTarget(pilot, { playerTakeover: true });
  world.spectator = false;
  world.position.copy(pilot.position);
  combat.update(2, world);
  assert.equal(combat.raid.defenders, 1);
  const sim = { missileCombat: combat };
  assert.deepEqual(buildScriptObservation(sim, []), {});
  const obs = buildScriptObservation(sim, ['world.raid']);
  assert.equal(obs.raid.attackers.length, 8);
  obs.raid.attackers.length = 0;
  assert.equal(combat.raid.attackers.length, 8);
  combat.reset();
  assert.equal(buildScriptObservation(sim, ['world.raid']).raid, null);
});
