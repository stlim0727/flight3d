import assert from 'node:assert/strict';
import test from 'node:test';
import { MathUtils, Vector3 } from 'three';
import { AntiAirOperator, headingPitchOf } from '../src/weapons/AntiAirOperator.js';

const gun = {
  muzzleVelocityMps: 900,
  gravityScale: 1,
  projectileDiameterM: 0.04,
  projectileMassKg: 0.9,
  dragCoefficient: 0.02,
  lifeSeconds: 8,
};

test('AA gunner leads a crossing target and aims above it for projectile drop', () => {
  const operator = new AntiAirOperator({ seed: 7 });
  const muzzle = new Vector3(0, 16.5, -45);
  const target = {
    id: 'bandit',
    position: new Vector3(300, 400, -1200),
    velocity: new Vector3(120, 0, 0),
  };
  const solution = operator.solution(muzzle, target, new Vector3(), gun);
  assert.ok(solution.timeOfFlight > 1);
  assert.ok(solution.point.x > target.position.x + 100, 'aim point is ahead of the target');
  assert.ok(solution.point.y > target.position.y, 'aim point compensates gravity');
});

test('AA gunner tracks through a bounded slew rate and waits out its reaction delay', () => {
  const operator = new AntiAirOperator({
    reactionSec: 0.3, slewDegPerSec: 40, aimErrorDeg: 0, acceptanceDeg: 2, seed: 3,
  });
  const muzzle = new Vector3(0, 16.5, -45);
  const target = { id: 'bandit', position: new Vector3(0, 500, -1200), velocity: new Vector3() };
  const shipVelocity = new Vector3();
  const first = operator.track(muzzle, target, shipVelocity, 0, 1 / 60, gun);
  assert.ok(first.direction.angleTo(new Vector3(0, 0, -1)) <= MathUtils.degToRad(40 / 60) + 1e-6);
  assert.equal(operator.ready(0.1, 0, first.aim.rangeM, 3000), false);
  for (let tick = 1; tick < 60; tick++) {
    operator.track(muzzle, target, shipVelocity, tick / 60, 1 / 60, gun);
  }
  assert.equal(operator.ready(1, 0, operator.rangeM, 3000), true);
  const pose = headingPitchOf(operator.forward);
  assert.ok(pose.pitchDeg > 15, 'tracks an aircraft above the mount');
  assert.ok(pose.headingDeg >= 0 && pose.headingDeg < 360);
});

test('AA gunner rejects a divergent solution without poisoning its turret aim', () => {
  const operator = new AntiAirOperator({ seed: 5 });
  const dragGun = { ...gun, dragCoefficient: 0.3, projectileDiameterM: 0.02, projectileMassKg: 0.102 };
  const muzzle = new Vector3(0, 16.5, -45);
  const shipVelocity = new Vector3();
  const runaway = {
    id: 'runaway', position: new Vector3(0, 500, -2900), velocity: new Vector3(0, 0, -300),
  };
  const invalid = operator.track(muzzle, runaway, shipVelocity, 0, 1 / 120, dragGun);
  assert.equal(invalid.aim, null);
  assert.ok(operator.forward.toArray().every(Number.isFinite));
  const valid = operator.track(muzzle, {
    id: 'near', position: new Vector3(0, 300, -800), velocity: new Vector3(),
  }, shipVelocity, 1, 1 / 120, dragGun);
  assert.ok(valid.aim);
  assert.ok(operator.forward.toArray().every(Number.isFinite));
  assert.ok(valid.direction.toArray().every(Number.isFinite));
});
