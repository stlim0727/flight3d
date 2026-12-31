import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { HelicopterPhysics } from '../src/physics/HelicopterPhysics.js';
import { detectRotorStrike } from '../src/physics/md500RotorStrike.js';
import { applyMD500SpawnState } from '../src/physics/md500Spawn.js';
import { MD500 } from '../src/aircraft/MD500.js';
import { PhysicsIntegratorMethods } from '../src/core/PhysicsIntegrator.js';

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
    // When rolled 90 deg, local [x, y, z] maps to [y, -x, z], so tail rotor hub sits at
    // y = pos.y + 0.32 and lies flat in world XZ (vertical radius drop = 0).
    // With the old world-Y subtraction, tailY would drop by tailRotorRadiusM (0.7) to -0.13
    // and falsely strike ground at y = 0.50; with the rotated drop, tailY = 0.57 clears it.
    const testSpecs = {
      rotorMastHeightM: 1.15,
      rotorRadiusM: 0.1,
      rotorBlades: 5,
      tailRotorArmM: 5.0,
      tailRotorRadiusM: 0.7,
    };
    const hit = detectRotorStrike({
      position: [0, 0.25, 0],
      quaternion: rolled90,
      mainRotorAngle: 0,
      rotorRpmPct: 100,
      agl: 2.5,
    }, (_x, z) => (z > 4.0 ? 0.50 : -10), testSpecs);
    assert.equal(hit, null);
  });

  it('continues unpowered gravity and skid-contact settling after MD 500 crash instead of freezing mid-air', () => {
    const heli = new HelicopterPhysics();
    heli.position = [0, 9.0, 0];
    heli.velocity = [0, 0, 0];
    heli.engineOn = false;
    heli.rotorOmega = 0;

    const sim = Object.assign(Object.create(PhysicsIntegratorMethods.prototype), {
      currentAircraftId: 'MD500',
      isCrashed: true,
      helicopterPhysics: heli,
      position: new THREE.Vector3(0, 9.0, 0),
      linearVelocity: new THREE.Vector3(0, 0, 0),
      quaternion: new THREE.Quaternion(),
      angularVelocity: new THREE.Vector3(),
      aircraft: { group: new THREE.Group() },
      gear: {},
      telemetry: {},
      activePoseDriver: () => null,
      ensurePhysicsCore: () => ({}),
      ensureGroundSurfaceQueries: () => ({ getGroundHeight: () => 7.0, getGroundNormal: () => new THREE.Vector3(0, 1, 0) }),
      createPhysicsEnvironment: () => ({}),
    });
    const startY = sim.position.y;
    for (let i = 0; i < 60; i++) sim.integratePhysics(1 / 60);
    assert.ok(sim.position.y < startY - 0.5, `expected MD500 to fall under gravity after crash, got y=${sim.position.y}`);
    assert.equal(sim.telemetry.engineOn, false);
    assert.equal(sim.telemetry.rotorRpmPct, 0);
    assert.equal(sim.telemetry.onGround, true);
  });

  it('hides only tail rotor on partial damage and restores it on reset', () => {
    const md500 = new MD500({ loader: { loadAsync: () => new Promise(() => {}) } });
    md500.mainRotor = new THREE.Group();
    md500.tailRotor = new THREE.Group();

    md500.update(0.016, { tailRotorFailed: true });
    assert.equal(md500.tailRotorDamaged, true);
    assert.equal(md500.tailRotor.visible, false);
    assert.equal(md500.mainRotor.visible, true);

    md500.resetCrashVisuals();
    assert.equal(md500.tailRotorDamaged, false);
    assert.equal(md500.tailRotor.visible, true);

    const heli = new HelicopterPhysics();
    heli.tailRotorFailed = true;
    heli.yawAssist = false;
    const sim = {
      helicopterPhysics: heli,
      position: new THREE.Vector3(0, 1.378, 0),
      linearVelocity: new THREE.Vector3(),
      quaternion: new THREE.Quaternion(),
      angularVelocity: new THREE.Vector3(),
      controls: { throttle: 0.1, elevator: 0, aileron: 0, rudder: 0 },
      telemetry: { tailRotorFailed: true },
    };
    applyMD500SpawnState(sim, () => 0, { isGroundHint: true });
    assert.equal(heli.tailRotorFailed, false);
    assert.equal(heli.yawAssist, true);
    assert.equal(sim.telemetry.tailRotorFailed, false);
  });
});
