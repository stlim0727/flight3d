import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORMATION_PATTERNS,
  computeFormationOffsets,
  formationSlotWorldPositions,
} from '../src/weapons/formationLayout.js';

const SPACING = { lateralSpacingM: 45, trailSpacingM: 35, verticalStepM: 5 };
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9,
  `${message ?? 'value'}: expected ${expected}, got ${actual}`);

test('pattern registry is frozen and complete', () => {
  assert.deepEqual([...FORMATION_PATTERNS], ['finger-four', 'v-formation', 'echelon', 'line-abreast']);
  assert.ok(Object.isFrozen(FORMATION_PATTERNS));
  for (const pattern of FORMATION_PATTERNS) {
    assert.equal(computeFormationOffsets(0, pattern).length, 0);
  }
});

test('finger-four keeps the four canonical slots and extends with alternating sides', () => {
  const offsets = computeFormationOffsets(7, 'finger-four', SPACING);
  assert.deepEqual(offsets.slice(0, 4), [
    { rightM: 0, backM: 0, upM: 0 },
    { rightM: 45, backM: 35, upM: 0 },
    { rightM: -45, backM: 35, upM: 5 },
    { rightM: -90, backM: 70, upM: 5 },
  ]);
  assert.ok(offsets[4].rightM > 0 && offsets[5].rightM < 0 && offsets[6].rightM > 0);
  assert.ok(offsets[4].backM === offsets[5].backM && offsets[5].backM < offsets[6].backM);
});

test('v-formation pairs mirrored ranks, echelon climbs linearly, line-abreast stays abeam', () => {
  assert.deepEqual(computeFormationOffsets(5, 'v-formation', SPACING), [
    { rightM: 0, backM: 0, upM: 0 },
    { rightM: 45, backM: 35, upM: 0 },
    { rightM: -45, backM: 35, upM: 0 },
    { rightM: 90, backM: 70, upM: 0 },
    { rightM: -90, backM: 70, upM: 0 },
  ]);
  assert.deepEqual(computeFormationOffsets(3, 'echelon', SPACING), [
    { rightM: 0, backM: 0, upM: 0 },
    { rightM: 45, backM: 35, upM: 2.5 },
    { rightM: 90, backM: 70, upM: 5 },
  ]);
  assert.deepEqual(computeFormationOffsets(5, 'line-abreast', SPACING), [
    { rightM: 0, backM: 0, upM: 0 },
    { rightM: 45, backM: 0, upM: 0 },
    { rightM: -45, backM: 0, upM: 0 },
    { rightM: 90, backM: 0, upM: 0 },
    { rightM: -90, backM: 0, upM: 0 },
  ]);
});

test('leader sits on the center at every heading and pattern', () => {
  for (const pattern of FORMATION_PATTERNS) {
    for (const headingDeg of [0, 45, 90, 215]) {
      const [leader] = formationSlotWorldPositions({
        centerX: 100, centerZ: -200, altitudeM: 3000, headingDeg, pattern, count: 2,
      });
      assert.deepEqual(leader, {
        index: 0,
        position: { x: 100, y: 3000, z: -200 },
        velocity: { x: 110 * Math.sin(headingDeg * Math.PI / 180), y: 0, z: -110 * Math.cos(headingDeg * Math.PI / 180) },
        headingDeg,
      });
    }
  }
});

test('heading 0 puts +right in +x and +back in +z, heading 90 rotates them into -x and +z', () => {
  const base = {
    centerX: 10, centerZ: 20, altitudeM: 1000, speedMps: 110,
    count: 4, pattern: 'finger-four', spacing: SPACING,
  };
  const north = formationSlotWorldPositions({ ...base, headingDeg: 0 });
  assert.deepEqual(north.map((slot) => slot.position), [
    { x: 10, y: 1000, z: 20 },
    { x: 55, y: 1000, z: 55 },
    { x: -35, y: 1005, z: 55 },
    { x: -80, y: 1005, z: 90 },
  ]);
  assert.deepEqual(north[0].velocity, { x: 0, y: 0, z: -110 });

  const east = formationSlotWorldPositions({ ...base, headingDeg: 90 });
  assert.deepEqual(east.map((slot) => slot.index), [0, 1, 2, 3]);
  near(east[0].position.x, 10, 'east leader x');
  near(east[0].position.z, 20, 'east leader z');
  near(east[1].position.x, -25, 'east wing x');
  near(east[1].position.z, 65, 'east wing z');
  near(east[2].position.x, -25, 'east element lead x');
  near(east[2].position.z, -25, 'east element lead z');
  near(east[3].position.x, -60, 'east tail x');
  near(east[3].position.z, -70, 'east tail z');
  near(east[1].velocity.x, 110, 'east velocity x');
  near(east[1].velocity.z, 0, 'east velocity z');
  assert.ok(east.every((slot) => slot.headingDeg === 90));
});

test('each slot velocity points along the heading with magnitude speedMps', () => {
  for (const headingDeg of [0, 45, 90, 150, -120]) {
    for (const pattern of FORMATION_PATTERNS) {
      const slots = formationSlotWorldPositions({ headingDeg, speedMps: 125, count: 6, pattern });
      assert.equal(slots.length, 6);
      for (const { velocity } of slots) {
        near(Math.hypot(velocity.x, velocity.y, velocity.z), 125, `speed at ${headingDeg}`);
        assert.equal(velocity.y, 0);
      }
    }
  }
  const defaults = formationSlotWorldPositions();
  assert.equal(defaults.length, 4);
  assert.deepEqual(defaults[0], {
    index: 0,
    position: { x: 0, y: 1000, z: 0 },
    velocity: { x: 0, y: 0, z: -110 },
    headingDeg: 0,
  });
});
