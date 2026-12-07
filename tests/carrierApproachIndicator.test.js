import assert from 'node:assert/strict';
import test from 'node:test';
import { carrierApproachIndicator, drawCarrierApproachCue } from '../src/ui/carrierApproachIndicator.js';
import { VesselInstance } from '../src/environment/AddonVessels.js';

test('Akagi lamp ordering tracks optical alignment through the on-path band', () => {
  const vessel = new VesselInstance({
    descriptor: { id: 'ijn-akagi-1942', flightDeck: { heightM: 18.5, lengthM: 250 } },
  });
  const telemetry = { headingDeg: 0, onGround: false };
  for (const slope of [5, 5.5, 6]) {
    const position = { x: 0, z: 325, y: 18.5 + 200 * Math.tan(slope * Math.PI / 180) };
    const cue = carrierApproachIndicator([vessel], 'a6m2-zero', { position, telemetry });
    assert.equal(cue.state, 'roger');
    const rows = [];
    const canvas = { getContext: () => ({
      clearRect() {}, beginPath() {}, fill() {},
      arc(_x, y) { rows.push(y); },
    }) };
    drawCarrierApproachCue(canvas, cue, 0);
    const difference = rows[0] - rows[4];
    assert.equal(Math.sign(Math.round(difference * 100)), Math.sign(slope - 5.5));
  }
});
