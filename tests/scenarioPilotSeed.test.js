import test from 'node:test';
import assert from 'node:assert/strict';
import { createAddonScenarioDriver } from '../src/addons/addonScenarioDriver.js';
import { AirToAirMissileSystem } from '../src/weapons/AirToAirMissileSystem.js';
import { FLOW } from '../src/ui/GameFlowController.js';

const pilotProfile = {
  aircraftId: 'C172',
  stallSpeedKnots: 90,
  reactionSec: { nominal: 0.8, startleMaximum: 1.4 },
  perception: { opticalRangeM: 4500, opticalBearingErrorDeg: 3, contactTtlSec: 2 },
  control: { bankLimitDeg: 55, loadLimitG: 6, pitchRateLimitDegS: 20, smoothSeconds: 0.2, vibrationRms: 0.03 },
  guidance: { pursuitSpeedOffsetMps: 15, searchSpeedOffsetMps: 0, cruiseStallFactor: 1.5, closingStallFactor: 1.8 },
};
const formations = [
  { id: 'blue', faction: 'friendly', aircraftId: 'C172', count: 2, pattern: 'finger-four', pilotProfile,
    start: { x: 0, z: 1500, altitudeM: 900, headingDeg: 0, speedKnots: 110 } },
  { id: 'red', faction: 'hostile', aircraftId: 'C172', count: 2, pattern: 'finger-four', pilotProfile,
    start: { x: 0, z: -1500, altitudeM: 900, headingDeg: 180, speedKnots: 110 } },
];

function spawn(pilotSeed) {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  combat.pilotSeed = pilotSeed;
  for (const formation of formations) combat.spawnFormation(formation);
  return combat;
}

const seedsOf = combat => combat.targets.map(t => [t.dogfight.seed, t.pilotPerception.seed]);

function fly(pilotSeed, fps, seconds = 20) {
  const combat = spawn(pilotSeed);
  const world = { active: false, spectator: true, formationsActive: true, terrainHeight: () => 0 };
  for (let frame = 0; frame < seconds * fps; frame++) combat.update(1 / fps, world);
  return combat.targets.map(t => t.position.toArray().map(v => Math.round(v * 1000) / 1000));
}

test('an unseeded formation keeps the slot-derived pilot noise seed', () => {
  assert.deepEqual(seedsOf(spawn(null)), [[37, 37], [74, 74], [111, 111], [148, 148]]);
});

test('a scenario seed gives every pilot a distinct, reproducible noise seed', () => {
  const first = seedsOf(spawn(72));
  assert.deepEqual(seedsOf(spawn(72)), first);
  for (const [dogfight, perception] of first) assert.equal(perception, dogfight);
  assert.equal(new Set(first.map(([seed]) => seed)).size, first.length);
  assert.notDeepEqual(first, seedsOf(spawn(null)));
  assert.notDeepEqual(seedsOf(spawn(73)), first);
});

test('seeded fighters repeat across render rates and differ between scenario seeds', () => {
  const seeded = fly(72, 30);
  assert.deepEqual(fly(72, 60), seeded);
  assert.notDeepEqual(fly(73, 30), seeded);
});

test('the scenario driver hands the objective seed to the formations it spawns and reset clears it', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const sim = { missileCombat: combat, gameFlow: { state: FLOW.FLIGHT }, aircraft: { group: {} },
    cameraSystem: { setMode() {} }, inputCoordinator: { updateInputBlocked() {} }, demoDirector: {}, rankedMode: true };
  const driver = createAddonScenarioDriver(sim);
  const scenario = { id: 'seeded', title: 'Seeded', formations,
    objectives: [{ id: 'survive', type: 'survive', durationSec: 60, seed: 72 }] };

  driver.start(null, scenario);
  assert.equal(combat.pilotSeed, 72);
  assert.deepEqual(seedsOf(combat), seedsOf(spawn(72)));
  driver.stop();

  driver.start(null, { ...scenario, objectives: [{ id: 'survive', type: 'survive', durationSec: 60 }] });
  assert.equal(combat.pilotSeed, null);
  assert.deepEqual(seedsOf(combat), seedsOf(spawn(null)));
  driver.stop();

  combat.pilotSeed = 72;
  combat.reset();
  assert.equal(combat.pilotSeed, null);
});
