import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { legacyFormationPilotProfile } from '../src/content/compatibility/legacyFormationPilots.js';
import { SquadronDogfightPilot } from '../src/persona/SquadronDogfight.js';

const base = legacyFormationPilotProfile({ aircraftId: 'f6f-hellcat', pilotPersonaId: 'f6f-dogfight' });

test('SOTA sight-follow settings are inert by default and bounded when enabled', () => {
  const standard = new SquadronDogfightPilot(base, 1, 37, 0, 1800, 100, new Vector3(45, 0, 35));
  const sota = new SquadronDogfightPilot({
    ...base,
    gunnery: {
      sightHeadingGain: 0.5, sightAltitudeGain: 0.5,
      sightFollowSecureSec: 0.4, maxSightCorrectionM: 10, maxSightCorrectionDeg: 3,
    },
  }, 1, 37, 0, 1800, 100, new Vector3(45, 0, 35));
  const self = {
    key: 1, faction: 'friendly', alive: true, position: new Vector3(0, 1800, 0),
    velocity: new Vector3(0, 0, -100), heading: 0, iasKnots: 190, canFight: true,
  };
  const enemy = {
    key: 2, faction: 'hostile', alive: true, position: new Vector3(0, 1800, -400),
    velocity: new Vector3(0, 0, -100),
  };
  for (const pilot of [standard, sota]) {
    for (let tick = 0; tick <= 14; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
  }
  const sight = {
    key: 2, inRange: true, rangeM: 400, point: new Vector3(0, 1800, -400),
    missM: 0, rightM: 0, upM: 0, boresightErrorRad: 0,
  };
  const plain = standard.guidance(self, null, 3, sight);
  const enabled = sota.guidance(self, null, 3, sight);
  assert.equal(enabled.heading, plain.heading);
  assert.equal(enabled.altitude, plain.altitude);
  assert.equal(sota.mode, standard.mode);
  assert.deepEqual(sota.profile.gunnery, {
    sightHeadingGain: 0.5, sightAltitudeGain: 0.5,
    sightFollowSecureSec: 0.4, maxSightCorrectionM: 10, maxSightCorrectionDeg: 3,
  });
});
