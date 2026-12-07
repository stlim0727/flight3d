import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { AddonVesselLayer } from '../src/environment/AddonVessels.js';
import { arrestingWires, carrierApproachSlope, landingSignal } from '../src/arena/carrierLandingGuidance.js';

const deck = {
  heightM: 18.5, lengthM: 250, widthM: 30,
  arrestorZone: { minZ: 75, maxZ: 109, wireCount: 4, decelMps2: 30 },
  landingGuidance: {
    kind: 'chakkan-shidoto', glideSlopeDeg: 5.5,
    aircraft: { 'a6m2-zero': { approachKnots: 100, hookAftM: 3.5 } },
  },
};

test('LSO signals handle corrections, cut and an occupied or unsafe deck', () => {
  const nominal = { range: 200, lateral: 0, glideError: 0, speedError: 0,
    headingError: 0, roll: 0, gearDown: true, occupied: false };
  for (const [correction, expected] of [
    [{}, 'roger'], [{ lateral: 6 }, 'left'], [{ lateral: -6 }, 'right'],
    [{ glideError: 1 }, 'high'], [{ glideError: -1 }, 'low'],
    [{ speedError: 10 }, 'fast'], [{ speedError: -10 }, 'slow'],
    [{ range: 30 }, 'cut'], [{ range: 30, gearDown: false }, 'wave-off'],
    [{ occupied: true }, 'wave-off'],
  ]) {
    assert.equal(landingSignal({ ...nominal, ...correction }), expected);
  }
  assert.equal(carrierApproachSlope(5.5, 12), 6.1);
  assert.equal(carrierApproachSlope(5.5, 50), 6.5);
});

test('an airborne approach arms the hook and a swept wire catch slows the aircraft beyond the zone', () => {
  const layer = new AddonVesselLayer();
  const ship = layer.spawnVessel({ id: 'akagi', start: { speedKnots: 24 } }, { id: 'akagi', flightDeck: deck });
  assert.equal(arrestingWires(deck).length, 4);
  const sim = {
    currentAircraftId: 'a6m2-zero', quaternion: new Quaternion(),
    gear: { gearState: 1, cgGroundHeightM: 1.3 },
    position: new Vector3(0, 19.8, 107),
    linearVelocity: new Vector3(0, 0, -50),
  };
  layer.applyArrestment(sim, 1 / 120, true);
  sim.position.z = 103;
  layer.applyArrestment(sim, 1 / 120, true);
  assert.equal(layer.wireEngaged(ship.id), false);
  assert.equal(sim.linearVelocity.z, -50);

  sim.position.set(0, 23, 130);
  layer.applyArrestment(sim, 1 / 120, false);
  sim.position.set(0, 19.8, 107);
  layer.applyArrestment(sim, 1 / 120, true);
  sim.position.z = 103;
  layer.applyArrestment(sim, 1 / 120, true);
  assert.equal(layer.wireEngaged(ship.id), true);
  assert.equal(sim.linearVelocity.z, -49.75);

  sim.position.z = 67;
  layer.applyArrestment(sim, 1 / 120, true);
  assert.equal(sim.linearVelocity.z, -49.5);
  sim.gear.gearState = 0;
  layer.applyArrestment(sim, 1 / 120, true);
  assert.equal(layer.wireEngaged(ship.id), false);
});
