import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { registerAddonAircraft, unregisterAddonAircraft } from '../src/config/aircraftConfigs.js';
import { validateAddonManifest } from '../src/addons/addonContract.js';
import { AirToAirMissileSystem } from '../src/weapons/AirToAirMissileSystem.js';
import { VulcanCannon } from '../src/weapons/VulcanCannon.js';

const bomberPilotProfile = {
  aircraftId: 'd3a1-val',
  pilotKind: 'bomber',
  stallSpeedKnots: 72,
  control: { bankLimitDeg: 50, loadLimitG: 5, pitchRateLimitDegS: 15, smoothSeconds: 0.22, vibrationRms: 0.02 },
  dive: {
    startRangeM: [700, 5200], releaseRangeM: [200, 900],
    releaseAltitudeM: [100, 450], minimumAltitudeM: [80, 300],
    diveAngleDeg: [15, 60], speedStallFactor: [1.2, 2.4],
  },
};
const escortPilotProfile = {
  aircraftId: 'a6m2-zero',
  stallSpeedKnots: 78,
  reactionSec: { nominal: 0.4, startleMaximum: 1 },
  perception: { opticalRangeM: 5500, opticalBearingErrorDeg: 2, contactTtlSec: 1.4 },
  control: { bankLimitDeg: 65, loadLimitG: 6.5, pitchRateLimitDegS: 19, smoothSeconds: 0.18, vibrationRms: 0.035 },
  guidance: { pursuitSpeedOffsetMps: -8, searchSpeedOffsetMps: -8, cruiseStallFactor: 1.65, closingStallFactor: 1.65 },
};

const formation = {
  id: 'd3a-strike', faction: 'hostile', aircraftId: 'd3a1-val', count: 1, pattern: 'finger-four',
  pilotKind: 'bomber', pilotProfile: bomberPilotProfile, role: 'cap',
  strikeTarget: { kind: 'world', x: 0, y: 0, z: -4000 },
  start: { latitude: 28, longitude: -177, altitudeM: 1800, headingDeg: 0, speedKnots: 140 },
};
const manifest = {
  schemaVersion: 1, id: 'stlim/scenario/d3a-strike', version: '1.0.0',
  publisher: 'stlim', license: 'MIT', attribution: 'Flight3d test',
  addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
  dependencies: [],
  scenario: {
    id: 'd3a-strike', kind: 'preset', title: 'D3A strike',
    start: { frame: 'wgs84', latitude: 28, longitude: -177, altitudeM: 0, headingDeg: 0 },
    formations: [formation], objectives: [{ id: 'wp', type: 'reach-waypoint',
      bounds: { west: -178, south: 28, east: -177, north: 29 }, altitudeM: 1800 }],
    events: [], requiredAddons: [],
  },
};

test('a D3A bomber formation validates with a bounded strike reference', () => {
  assert.equal(validateAddonManifest(manifest).ok, true);
  assert.equal(formation.pilotProfile.pilotKind, 'bomber');
  const bad = structuredClone(manifest);
  bad.scenario.formations[0].strikeTarget = { kind: 'vessel', id: 'not valid' };
  assert.ok(validateAddonManifest(bad).errors.some(error => error.includes('strikeTarget')));
});

test('spawnFormation selects a bomber pilot and never gives it a gun', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const [target] = combat.spawnFormation({ ...formation, pilotProfile: bomberPilotProfile });
  assert.ok(target.bomber);
  assert.equal(target.dogfight, target.bomber);
  assert.equal(target.dogfightCannon, undefined);
  assert.equal(target.bomber.trigger(), false);
  assert.ok(target.bomber.target.distanceTo(new Vector3(0, 0, -4000)) < 1);
});

test('a pilot release emits an event and feeds a matching raid attacker', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const [target] = combat.spawnFormation({ ...formation, pilotProfile: bomberPilotProfile });
  target.bomber.target.set(0, 0, -4000);
  target.position.set(0, 250, -3600);
  target.quaternion.set(0, 0, 0, 1);
  target.bomber.strike = { ...target.bomber.strike, id: 'd3a-1' };
  combat.raid = {
    status: 'active', turn: 0, rules: { vesselId: 'ship' }, log: [],
    attackers: [{ id: 'd3a-1', payload: true, phase: 'committed' }],
    tokens: [], record: (...args) => combat.raid.log.push(args),
  };
  const events = [];
  combat._stepBomberRelease(events);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'bombRelease');
  assert.equal(combat.bombs.length, 1);
  assert.deepEqual(combat.bombs[0].velocity, target.velocity);
  assert.equal(combat.raid.attackers[0].payload, false);
  assert.equal(combat.raid.attackers[0].phase, 'leaving');
  assert.equal(combat.raid.tokens[0].kind, 'payload');
  combat._stepBomberRelease(events);
  assert.equal(events.length, 1);
  assert.equal(combat.removeTarget(target, { playerTakeover: true }), true);
  assert.equal(combat.playerBombReleased, true);
  assert.equal(combat.bombs.length, 1);
});

test('a mixed fighter and bomber formation updates without dogfight tracking the bomber', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const [bomber] = combat.spawnFormation({ ...formation, pilotProfile: bomberPilotProfile });
  const [fighter] = combat.spawnFormation({
    id: 'fighter', faction: 'friendly', aircraftId: 'F16', count: 1, pattern: 'finger-four',
    start: { latitude: 28, longitude: -177, altitudeM: 1800, headingDeg: 0, speedKnots: 140 },
  });
  const world = { active: false, spectator: true, formationsActive: true, terrainHeight: () => 0 };
  combat.update(1 / 120, world);
  assert.equal(bomber.bomber.mode, 'ingress');
  assert.equal(bomber.bomber.contact, null);
  assert.equal(bomber.bomber.fresh, false);
  assert.ok(fighter.alive);
});

test('an escort screens a pending strike, engages a visible defender and resumes cover', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const [bomber] = combat.spawnFormation({ ...formation, pilotProfile: bomberPilotProfile });
  const escortFormation = {
    ...formation, id: 'escort', aircraftId: 'a6m2-zero', pilotKind: 'dogfight', pilotProfile: escortPilotProfile, role: 'escort',
  };
  const [escort] = combat.spawnFormation(escortFormation);
  escort.position.z = -1800;
  escort.dogfightCannon = new VulcanCannon();
  const world = { active: false, spectator: true, formationsActive: true, terrainHeight: () => 0 };
  combat.update(1 / 120, world);
  assert.equal(escort.dogfight.mode, 'escort');
  assert.ok(Math.abs(escort.dogfight.guidance({
    position: escort.position, iasKnots: 195,
  }, null, 0, null, bomber).heading) > 3, 'turns back when ahead of the screen');

  const defender = {
    key: -1, faction: 'friendly', alive: true, position: new Vector3(0, 1800, -3000),
    velocity: new Vector3(0, 0, 100),
  };
  const self = { faction: 'hostile', position: escort.position, velocity: escort.velocity, heading: 0, iasKnots: 195 };
  for (let sample = 0; sample <= 6; sample++) {
    escort.dogfight.observe(self, [defender], sample * 0.2, sample);
  }
  escort.dogfight.guidance(self, null, 1.2, null, bomber);
  assert.equal(escort.dogfight.mode, 'engage');
  assert.equal(escort.dogfight.contact.key, defender.key);
  escort.dogfight.observe(self, [], 1.4, 7);
  escort.dogfight.guidance(self, null, 1.4, null, bomber);
  assert.equal(escort.dogfight.mode, 'escort');
  bomber.bomber.releasedAt = 1.4;
  combat.update(0.2, world);
  assert.notEqual(escort.dogfight.mode, 'escort');
});

test('a player with a bomb can release once per sortie and the bomb meets the terrain', t => {
  const id = 'test-bomb-aircraft';
  const mount = [0, -1.2, 0];
  registerAddonAircraft([{ id, config: { weapons: { bomb: { id: 'centerline', label: 'Bomb', mount } } } }]);
  t.after(() => unregisterAddonAircraft(id));
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const world = {
    active: false,
    playerBombsActive: true,
    playerAircraftId: id,
    position: new Vector3(2, 100, 3),
    velocity: new Vector3(25, -4, -75),
    quaternion: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 4),
    onGround: true,
    terrainHeight: (x, z) => 20 - z * 0.03,
  };
  assert.equal(combat.releasePlayerBomb(world), false);
  world.onGround = false;
  assert.equal(combat.releasePlayerBomb({ ...world, playerBombsActive: false }), false);
  assert.equal(combat.releasePlayerBomb(world), true);
  assert.equal(combat.releasePlayerBomb(world), false);

  const [bomb] = combat.bombs;
  const start = new Vector3(...mount).applyQuaternion(world.quaternion).add(world.position);
  assert.deepEqual(bomb.position, start);
  assert.deepEqual(bomb.velocity, world.velocity);
  assert.notEqual(bomb.velocity, world.velocity);
  const [release] = combat.update(0, world);
  assert.equal(release.type, 'bombRelease');
  assert.deepEqual(bomb.position, start);
  assert.deepEqual(combat.update(0.1, world), []);
  assert.ok(bomb.position.z < start.z);
  assert.ok(bomb.velocity.y < world.velocity.y);
  assert.ok(bomb.velocity.x < world.velocity.x);

  const events = [];
  for (let i = 0; i < 60; i++) events.push(...combat.update(0.1, world));
  assert.equal(combat.bombs.length, 0);
  assert.equal(events.length, 1);
  const [impact] = events;
  assert.equal(impact.type, 'bombImpact');
  assert.equal(impact.bombId, release.bombId);
  assert.ok(impact.timeSec > release.timeSec);
  assert.equal(impact.water, false);
  assert.equal(impact.position.y, world.terrainHeight(impact.position.x, impact.position.z));
  assert.ok(impact.position.z < start.z);
  assert.equal(combat.releasePlayerBomb(world), false);
  combat.reset();
  const waterWorld = { ...world, bombWaterHeight: () => 65 };
  assert.equal(combat.releasePlayerBomb(waterWorld), true);
  const waterEvents = [];
  for (let i = 0; i < 60; i++) waterEvents.push(...combat.update(0.1, waterWorld));
  const waterImpacts = waterEvents.filter(event => event.type === 'bombImpact');
  assert.equal(waterImpacts.length, 1);
  assert.equal(waterImpacts[0].water, true);
  assert.equal(waterImpacts[0].position.y, 65);
  assert.ok(waterImpacts[0].position.z > impact.position.z, 'the higher surface is reached sooner');
  combat.reset();
  assert.equal(combat.bombs.length, 0);
  assert.deepEqual(combat.update(0, world), []);
});
