import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { validateAddonManifest } from '../src/addons/addonContract.js';
import { legacyFormationPilotProfile } from '../src/content/compatibility/legacyFormationPilots.js';
import { AirToAirMissileSystem } from '../src/weapons/AirToAirMissileSystem.js';

const formation = {
  id: 'd3a-strike', faction: 'hostile', aircraftId: 'd3a1-val', count: 1, pattern: 'finger-four',
  pilotPersonaId: 'd3a1-val-bomber', role: 'cap',
  strikeTarget: { kind: 'world', x: 0, y: 0, z: -4000 },
  start: { latitude: 28, longitude: -177, altitudeM: 1800, headingDeg: 0, speedKnots: 140 },
};
const manifest = {
  schemaVersion: 1, id: 'stlim/scenario/d3a-strike', version: '1.0.0',
  publisher: 'stlim', license: 'MIT', attribution: 'Flight3d test',
  coreRange: { min: '1.0.0', maxExclusive: '2.0.0' },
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
  assert.equal(legacyFormationPilotProfile(formation).pilotKind, 'bomber');
  const bad = structuredClone(manifest);
  bad.scenario.formations[0].strikeTarget = { kind: 'vessel', id: 'not valid' };
  assert.ok(validateAddonManifest(bad).errors.some(error => error.includes('strikeTarget')));
});

test('spawnFormation selects a bomber pilot and never gives it a gun', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const profile = legacyFormationPilotProfile(formation);
  const [target] = combat.spawnFormation({ ...formation, pilotProfile: profile });
  assert.ok(target.bomber);
  assert.equal(target.dogfight, target.bomber);
  assert.equal(target.dogfightCannon, undefined);
  assert.equal(target.bomber.trigger(), false);
  assert.ok(target.bomber.target.distanceTo(new Vector3(0, 0, -4000)) < 1);
});

test('a pilot release emits an event and feeds a matching raid attacker', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const profile = legacyFormationPilotProfile(formation);
  const [target] = combat.spawnFormation({ ...formation, pilotProfile: profile });
  target.bomber.target.set(0, 0, -4000);
  target.position.set(0, 250, -3600);
  target.quaternion.set(0, 0, 0, 1);
  formation.strikeTarget.id = 'd3a-1';
  combat.raid = {
    status: 'active', turn: 0, rules: { vesselId: 'ship' }, log: [],
    attackers: [{ id: 'd3a-1', payload: true, phase: 'committed' }],
    tokens: [], record: (...args) => combat.raid.log.push(args),
  };
  const events = [];
  combat._stepBomberRelease(events);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'bombRelease');
  assert.equal(combat.raid.attackers[0].payload, false);
  assert.equal(combat.raid.attackers[0].phase, 'leaving');
  assert.equal(combat.raid.tokens[0].kind, 'payload');
  combat._stepBomberRelease(events);
  assert.equal(events.length, 1);
});

test('a mixed fighter and bomber formation updates without dogfight tracking the bomber', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const bomberProfile = legacyFormationPilotProfile(formation);
  const [bomber] = combat.spawnFormation({ ...formation, pilotProfile: bomberProfile });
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
