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

test('staged launches reserve the deck, roll for two turns and hand off at the bow', () => {
  const raid = new CarrierRaid({ ...rules, launchMode: 'staged' }, 4);
  const launches = [];
  let accept = true;
  const board = { ...roster, deckBusy: true };
  const step = dt => raid.advance(dt, () => board, (_v, index) => {
    if (!accept) return false;
    launches.push([raid.turn, index]);
    return true;
  });
  step(6);
  assert.equal(raid.queue, 4);
  assert.equal(raid.observation().launching, null);
  board.deckBusy = false;
  step(0);
  step(2);
  // The leading aircraft leaves its spot and starts its deck run.
  assert.deepEqual(raid.observation().launching, { index: 0, startTurn: 4, dueTurn: 6 });
  assert.equal(raid.observation().queued, 3);
  // A deck hit or traffic during the run does not stop an aircraft already rolling,
  // but the closure holds the next one at the start line.
  raid.closedUntil = 9;
  board.deckBusy = true;
  step(6);
  assert.deepEqual(launches, [[6, 0]]);
  assert.equal(raid.observation().launching, null);
  board.deckBusy = false;
  step(2);
  assert.equal(raid.observation().launching, null);
  step(2);
  assert.deepEqual(raid.observation().launching, { index: 1, startTurn: 9, dueTurn: 11 });
  // Back-to-back: the next run starts on the handoff turn.
  step(4);
  assert.deepEqual(launches, [[6, 0], [11, 1]]);
  assert.deepEqual(raid.observation().launching, { index: 2, startTurn: 11, dueTurn: 13 });
  accept = false;
  step(4);
  assert.deepEqual(raid.observation().launching, { index: 2, startTurn: 11, dueTurn: 13 });
  accept = true;
  step(2);
  assert.deepEqual(launches, [[6, 0], [11, 1], [14, 2]]);
  // This seed lands a deck hit on turn 13, so the last aircraft waits for turn 16.
  assert.equal(raid.closedUntil, 16);
  assert.equal(raid.observation().launching, null);
  step(4);
  assert.deepEqual(raid.observation().launching, { index: 3, startTurn: 16, dueTurn: 18 });
  assert.equal(raid.queue, 0);
  assert.deepEqual(raid.log.filter(e => e.cause === 'launch').map(e => [e.turn, e.target]),
    [[6, 'defender-1'], [11, 'defender-2'], [14, 'defender-3']]);
  assert.equal(new CarrierRaid(rules, 4).observation().launching, null);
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

test('a staged defender appears past the bow at liftoff speed when its deck run ends', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  combat.raid = new CarrierRaid({ ...rules, launchMode: 'staged' }, 2);
  combat.raid.defenderFormation = { id: 'blue', faction: 'friendly', aircraftId: 'F16', count: 2,
    pattern: 'finger-four', start: { altitudeM: 260, headingDeg: 270, speedKnots: 165 } };
  const vessel = new VesselInstance({ id: 'ship', headingDeg: 270, descriptor: {
    flightDeck: { widthM: 30, lengthM: 240, heightM: 16.5, launchSlots: [{ id: 'bow', x: -4, z: -75 }] } } });
  const world = { active: false, spectator: true, formationsActive: true, raidVessel: vessel,
    position: new Vector3(), quaternion: new Quaternion(), velocity: new Vector3() };
  for (let i = 0; i < 2; i++) combat.update(2, world);
  assert.equal(combat.targets.length, 0);
  assert.equal(combat.raid.observation().launching.dueTurn, 3);
  combat.update(2, world);
  assert.equal(combat.targets.length, 1);
  const [fighter] = combat.targets;
  const exit = vessel.bowExitWorldPose(0, 10);
  assert.ok(Math.hypot(fighter.position.x - exit.x, fighter.position.z - exit.z) < 1);
  assert.ok(Math.abs(fighter.position.y - (exit.y + 5)) < 1);
  assert.ok(Math.abs(fighter.velocity.length() / 0.514444 - 85) < 1);
  assert.equal(vessel.sampleDeckSurface(fighter.position.x, fighter.position.z), null);
});

test('carrier raid spectators keep seeing aircraft movement after the outcome', () => {
  for (const status of ['completed', 'failed']) {
    const combat = new AirToAirMissileSystem({ banditCount: 0 });
    combat.raid = new CarrierRaid(rules, 1);
    const pilot = combat.addTarget(new BanditTarget({
      faction: 'friendly', groupId: 'blue',
      position: new Vector3(0, 100, 1000), velocity: new Vector3(0, 0, -25),
    }));
    combat.raid.status = status;
    const outcome = combat.raid.observation();
    const start = pilot.position.clone();
    const world = { active: false, spectator: true, spectatorFinished: true, formationsActive: false };

    combat.update(1, world);

    assert.ok(pilot.position.distanceTo(start) > 0);
    assert.deepEqual(combat.raid.observation(), outcome);
  }
});
