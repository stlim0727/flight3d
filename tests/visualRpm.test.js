import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fanRpmFromN1,
  pistonRpmFromN1,
  rpmToDegPerSec,
  rpmToRadPerSec,
} from '../src/physics/visualRpm.js';

test('piston RPM follows the idle-to-redline envelope', () => {
  assert.equal(pistonRpmFromN1(0), 0);
  assert.equal(pistonRpmFromN1(12.5), 350);
  assert.equal(pistonRpmFromN1(25), 700);
  assert.equal(pistonRpmFromN1(62.5), 1700);
  assert.equal(pistonRpmFromN1(100), 2700);
  assert.equal(pistonRpmFromN1(130), 2700);
  assert.equal(pistonRpmFromN1(undefined), 700);
});

test('piston RPM uses an aircraft-specific envelope when supplied', () => {
  const profile = { idleN1: 60, maxN1: 100, idleRpm: 900, maxRpm: 3000 };
  assert.equal(pistonRpmFromN1(60, profile), 900);
  assert.equal(pistonRpmFromN1(80, profile), 1950);
  assert.equal(pistonRpmFromN1(100, profile), 3000);
});

test('turbofan fan RPM is linear in N1 and zero at shutdown', () => {
  assert.equal(fanRpmFromN1(0), 0);
  assert.ok(Math.abs(fanRpmFromN1(22) - 5380 * 0.22) < 1e-9);
  assert.equal(fanRpmFromN1(100), 5380);
  assert.equal(fanRpmFromN1(undefined), 0);
});

test('RPM conversions preserve physical angular speed', () => {
  assert.ok(Math.abs(rpmToRadPerSec(2700) - 2700 * 2 * Math.PI / 60) < 1e-9);
  assert.equal(rpmToDegPerSec(2700), 16200);
  assert.equal(rpmToDegPerSec(700), 4200);
});
