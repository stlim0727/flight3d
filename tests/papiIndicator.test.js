import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APPROACH_DATA } from '../src/config/approachData.js';
import { papiIndicator } from '../src/ui/papiIndicator.js';

const approach = APPROACH_DATA.coastal;
const metresPerFt = 0.3048;
const onSlope = (distanceM, extraFt = 0) => ({
  x: approach.threshold.x - Math.sin(approach.headingDeg * Math.PI / 180) * distanceM,
  z: approach.threshold.z + Math.cos(approach.headingDeg * Math.PI / 180) * distanceM,
  // Runway PAPI measures height above field elevation over distance to the
  // published threshold, not the autopilot's 15 ft eye-height offset.
  altitudeFt: approach.elevationFt
    + Math.tan(approach.gsAngleDeg * Math.PI / 180) * distanceM / metresPerFt
    + extraFt,
  headingDeg: approach.headingDeg,
  onGround: false,
});

test('PAPI indicator stays hidden outside a recognisable final approach', () => {
  assert.equal(papiIndicator(null, onSlope(2000)), null);
  assert.equal(papiIndicator(APPROACH_DATA.patagonia, {
    x: APPROACH_DATA.patagonia.threshold.x - Math.sin(APPROACH_DATA.patagonia.headingDeg * Math.PI / 180) * 2000,
    z: APPROACH_DATA.patagonia.threshold.z + Math.cos(APPROACH_DATA.patagonia.headingDeg * Math.PI / 180) * 2000,
    altitudeFt: APPROACH_DATA.patagonia.elevationFt,
    headingDeg: APPROACH_DATA.patagonia.headingDeg,
    onGround: false,
  }), null, 'unguided sightseeing entries have no runway PAPI');
  assert.equal(papiIndicator(approach, { ...onSlope(2000), onGround: true }), null);
  assert.equal(papiIndicator(approach, onSlope(200)), null, 'too close to the threshold');
  assert.equal(papiIndicator(approach, onSlope(20000)), null, 'too far for PAPI');
  assert.equal(papiIndicator(approach, { ...onSlope(2000), z: onSlope(2000).z + 500 }), null);
  assert.equal(papiIndicator(approach, { ...onSlope(2000), headingDeg: approach.headingDeg + 45 }), null);
  assert.equal(papiIndicator(approach, onSlope(2000, 1200)), null, 'far above the glidepath');
  assert.equal(papiIndicator(approach, onSlope(2000, -600)), null, 'below the published slope');
});

test('PAPI indicator reports the same four-light transitions as runway lights', () => {
  const low = papiIndicator(approach, onSlope(2000, -100));
  const slope = papiIndicator(approach, onSlope(2000));
  const high = papiIndicator(approach, onSlope(2000, 100));
  assert.deepEqual(low.lights, ['red', 'red', 'red', 'red']);
  assert.deepEqual(slope.lights, ['red', 'red', 'white', 'white']);
  assert.deepEqual(high.lights, ['white', 'white', 'white', 'white']);
  assert.equal(slope.whiteCount, 2);
  assert.ok(Math.abs(slope.distanceM - 2000) < 1e-9);
  assert.ok(Math.abs(slope.glideslopeErrorFt) < 1e-9);
  assert.ok(Math.abs(slope.crossTrackM) < 1e-9);
});

test('PAPI indicator uses each airport elevation and glideslope', () => {
  const course = APPROACH_DATA.lukla.headingDeg * Math.PI / 180;
  const position = {
    x: APPROACH_DATA.lukla.threshold.x - Math.sin(course) * 2000,
    z: APPROACH_DATA.lukla.threshold.z + Math.cos(course) * 2000,
    altitudeFt: APPROACH_DATA.lukla.elevationFt
      + Math.tan(APPROACH_DATA.lukla.gsAngleDeg * Math.PI / 180) * 2000 / metresPerFt,
    headingDeg: APPROACH_DATA.lukla.headingDeg,
    onGround: false,
  };
  assert.deepEqual(papiIndicator(APPROACH_DATA.lukla, position).lights, ['red', 'red', 'white', 'white']);
});
