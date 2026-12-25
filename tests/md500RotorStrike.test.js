import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectRotorStrike } from '../src/physics/md500RotorStrike.js';

const upright = [0, 0, 0, 1];
// 45° right roll (around Z axis)
const s45 = Math.sin(Math.PI / 8);
const c45 = Math.cos(Math.PI / 8);
const rolled45 = [0, 0, -s45, c45];
// 90° rolled onto its side
const s90 = Math.sin(Math.PI / 4);
const c90 = Math.cos(Math.PI / 4);
const rolled90 = [0, 0, -s90, c90];

describe('detectRotorStrike (MD 500)', () => {
  it('returns null when upright on skids at flat ground', () => {
    const hit = detectRotorStrike({
      position: [0, 1.378, 0],
      quaternion: upright,
      mainRotorAngle: 0,
      rotorRpmPct: 100,
      agl: 0,
    }, () => 0);
    assert.equal(hit, null);
  });

  it('detects main rotor blade ground strike when rolled on the ground', () => {
    const hit = detectRotorStrike({
      position: [0, 1.378, 0],
      quaternion: rolled45,
      mainRotorAngle: 0.3,
      rotorRpmPct: 100,
      agl: 0.1,
    }, () => 0);
    assert.ok(hit, 'expected rotor strike at 45° roll on ground');
    assert.equal(hit.reason, 'rotor-strike');
    assert.ok(hit.tiltDeg > 40 && hit.tiltDeg < 50);
  });

  it('detects rollover / rotor strike when tipped 90 degrees', () => {
    const hit = detectRotorStrike({
      position: [0, 1.2, 0],
      quaternion: rolled90,
      mainRotorAngle: 1.2,
      rotorRpmPct: 90,
      agl: 0.2,
    }, () => 0);
    assert.ok(hit);
    assert.ok(hit.reason === 'rotor-strike' || hit.reason === 'rollover');
  });

  it('returns null when inverted high in the air away from terrain', () => {
    const hit = detectRotorStrike({
      position: [0, 120, 0],
      quaternion: rolled90,
      mainRotorAngle: 0,
      rotorRpmPct: 100,
      agl: 118,
    }, () => 0);
    assert.equal(hit, null);
  });

  it('uses rotated tail-rotor disc drop instead of subtracting full radius in world Y', () => {
    // When rolled 90 deg, tail rotor lies flat in world XZ so its vertical radius drop is 0.
    // Position high enough to avoid main-rotor strike and rollover (agl >= 2.0) while
    // tail center sits between (ground - 0.12) and (ground - 0.12 + tailRotorRadiusM).
    const hit = detectRotorStrike({
      position: [0, 0.25, 0],
      quaternion: rolled90,
      mainRotorAngle: 0,
      rotorRpmPct: 100,
      agl: 2.5,
    }, (x, z) => (z > 2 ? 0.50 : -10));
    assert.equal(hit, null);
  });
});
