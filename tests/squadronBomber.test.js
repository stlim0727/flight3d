import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import {
  SquadronBomberPilot, isBomberPilotProfile, isBomberStrike,
} from '../src/persona/SquadronBomber.js';

const profile = {
  aircraftId: 'd3a1-val',
  stallSpeedKnots: 75,
  control: { bankLimitDeg: 55, loadLimitG: 5, pitchRateLimitDegS: 18, smoothSeconds: 0.2, vibrationRms: 0.02 },
  dive: {
    startRangeM: [800, 5000], releaseRangeM: [200, 900], releaseAltitudeM: [100, 450],
    minimumAltitudeM: [80, 300], diveAngleDeg: [15, 60], speedStallFactor: [1.2, 2.4],
  },
};
const strike = { kind: 'world', x: 0, y: 0, z: -4000, egressSeconds: 12 };
const makePilot = (declaration = strike) =>
  new SquadronBomberPilot(profile, 0, 37, 0, 1800, 110, new Vector3(), declaration);
const makePlane = (z = 0, altitude = 1800) => ({
  key: 1, position: new Vector3(0, altitude, z), velocity: new Vector3(0, 0, -110),
  heading: 0, iasKnots: 210, canFight: true,
});

test('bounded bomber profiles and strike declarations reject malformed contracts', () => {
  assert.equal(isBomberPilotProfile(profile), true);
  assert.equal(isBomberPilotProfile({ ...profile, control: { ...profile.control, bankLimitDeg: 90 } }), false);
  assert.equal(isBomberPilotProfile({ ...profile, dive: { ...profile.dive, startRangeM: [600, 100] } }), false);
  assert.equal(isBomberStrike(strike), true);
  assert.equal(isBomberStrike({ kind: 'world', x: 0, y: 0 }), false);
  assert.equal(isBomberStrike({ kind: 'vessel', id: 'bad id' }), false);
  assert.equal(isBomberStrike({ kind: 'group', id: 'raid', offset: [0, 0, 6000] }), false);
});

test('a bomber follows ingress guidance, transitions to a bounded dive, and never tracks fighters', () => {
  const pilot = makePilot();
  const self = makePlane();
  const fighter = { ...makePlane(-1000), key: 2, faction: 'hostile' };
  pilot.setTarget();
  const ingress = pilot.guidance(self, null, 0);
  assert.equal(pilot.mode, 'ingress');
  assert.ok(Math.abs(ingress.heading) < 1e-9);
  assert.equal(ingress.aim, undefined);
  assert.equal(pilot.trigger(self, [self, fighter], new Vector3(0, 0, -400), 1), false);

  self.position.z = -3900;
  const dive = pilot.guidance(self, null, 2);
  assert.equal(pilot.mode, 'dive');
  assert.ok(dive.altitude < self.position.y);
  assert.ok(dive.altitude >= 80);
  assert.ok(dive.speed >= profile.stallSpeedKnots * 0.514444 * 1.2);
  assert.equal(pilot.releaseDecision(self, 2), false);
  assert.equal(pilot.releaseStatus, 'outside-release-envelope');
});

test('release comes from target geometry once and egress returns toward the initial approach', () => {
  const pilot = makePilot();
  const self = makePlane(-3600, 250);
  pilot.setTarget();
  assert.equal(pilot.releaseDecision(self, 4), true);
  assert.equal(pilot.releaseDecision(self, 4.2), false);
  assert.equal(pilot.mode, 'egress');

  const egress = pilot.guidance(self, null, 5);
  assert.equal(egress.heading, 0, 'the immediate egress clears the target before turning away');
  assert.ok(egress.altitude >= self.position.y);
  assert.equal(pilot.guidance(self, null, 20).heading, Math.PI);
});

test('vessel strike offsets rotate with the vessel and resolve from the world roster', () => {
  const pilot = makePilot({ kind: 'vessel', id: 'carrier', offset: [0, 15, -55] });
  const world = { vessels: [{ id: 'carrier', position: { x: 100, y: 0, z: 200 }, headingDeg: 90 }] };
  pilot.setTarget(world);
  assert.ok(Math.abs(pilot.target.x - 45) < 1e-9);
  assert.ok(Math.abs(pilot.target.z - 200) < 1e-9);
  assert.equal(pilot.target.y, 15);
});

test('a bomber without a resolved reference holds formation and still refuses guns', () => {
  const pilot = makePilot({ kind: 'vessel', id: 'missing' });
  const self = makePlane();
  assert.equal(pilot.setTarget({ vessels: [] }), null);
  const guidance = pilot.guidance(self, null, 0);
  assert.equal(pilot.mode, 'formation');
  assert.equal(guidance.heading, 0);
  assert.equal(pilot.trigger(self, [self], new Vector3(0, 0, -400), 1), false);
});
