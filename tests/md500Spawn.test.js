import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MD500_GROUND_IDLE_COLLECTIVE,
  MD500_SKID_CLEARANCE_M,
  applyMD500SpawnState,
  computeMD500SpawnState,
} from '../src/physics/md500Spawn.js';
import { detectRotorStrike } from '../src/physics/md500RotorStrike.js';

describe('md500Spawn contract', () => {
  it('seats airliner-height runway spawn directly on skids with idle collective', () => {
    // Matches the RJTT report: groundY ~6.0 m, spawn at ~10.26 m (33.68 ft), throttle=0
    const groundY = 6.0;
    const skidBottomY = -1.378;
    const state = computeMD500SpawnState({
      positionY: 10.26,
      groundY,
      skidBottomY,
      throttle: 0,
      velocity: [0, -0.1, 0],
    });

    assert.equal(state.isGroundSpawn, true);
    assert.ok(Math.abs(state.y - (groundY - skidBottomY + MD500_SKID_CLEARANCE_M)) < 1e-6);
    assert.equal(state.onGround, true);
    assert.equal(state.throttle, MD500_GROUND_IDLE_COLLECTIVE);
    assert.deepEqual(state.velocity, [0, 0, 0]);
    assert.ok(state.agl < 0.05);
  });

  it('preserves airborne spawn height, velocity, and throttle', () => {
    const state = computeMD500SpawnState({
      positionY: 120,
      groundY: 6.0,
      skidBottomY: -1.378,
      throttle: 0.65,
      velocity: [0, 0, -35],
    });

    assert.equal(state.isGroundSpawn, false);
    assert.equal(state.y, 120);
    assert.equal(state.onGround, false);
    assert.equal(state.throttle, 0.65);
    assert.deepEqual(state.velocity, [0, 0, -35]);
  });

  it('synchronizes helicopterPhysics and controls immediately even when dx=dy=dz=0', () => {
    const groundY = 6.0;
    const skidBottomY = -1.378;
    const sim = {
      position: { x: -2271.4, y: 10.26, z: -8.59 },
      linearVelocity: { x: 0, y: 0, z: 0 },
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
      angularVelocity: { x: 0.2, y: -0.1, z: 0.05 },
      controls: {
        throttle: 0,
        elevator: 0.35,
        aileron: -0.25,
        rudder: 0.5,
        virtualElevator: 0.4,
        virtualAileron: -0.2,
        virtualRudder: 0.1,
      },
      helicopterPhysics: {
        specs: { skidBottomY },
        omegaNominal: 50,
        position: [-2271.4, 10.26, -8.59],
        velocity: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        angularVelocity: [0, 0, 0],
        engineOn: false,
        rotorOmega: 0,
        agl: 4.26,
        onGround: false,
        clearForceTrim() { this.trimCleared = true; },
      },
    };

    const applied = applyMD500SpawnState(sim, () => groundY);
    assert.equal(applied.isGroundSpawn, true);
    assert.equal(sim.position.y, sim.helicopterPhysics.position[1]);
    assert.ok(Math.abs(sim.position.y - (groundY - skidBottomY + MD500_SKID_CLEARANCE_M)) < 1e-6);
    assert.equal(sim.helicopterPhysics.onGround, true);
    assert.equal(sim.helicopterPhysics.engineOn, true);
    assert.equal(sim.helicopterPhysics.rotorOmega, 50);
    assert.equal(sim.helicopterPhysics.trimCleared, true);
    assert.equal(sim.controls.throttle, MD500_GROUND_IDLE_COLLECTIVE);
    assert.equal(sim.controls.elevator, 0);
    assert.equal(sim.controls.aileron, 0);
    assert.equal(sim.controls.rudder, 0);
    assert.equal(sim.controls.virtualElevator, null);
    assert.equal(sim.controls.virtualAileron, null);
    assert.equal(sim.controls.virtualRudder, null);
    assert.equal(sim._prevHeliGroundY, groundY);

    const strike = detectRotorStrike({
      position: sim.helicopterPhysics.position,
      quaternion: sim.helicopterPhysics.quaternion,
      mainRotorAngle: 0,
      rotorRpmPct: 100,
      agl: sim.helicopterPhysics.agl,
    }, () => groundY);
    assert.equal(strike, null);
  });

  it('respects explicit isGroundHint even if raw position is slightly above threshold', () => {
    const state = computeMD500SpawnState({
      positionY: 20,
      groundY: 6.0,
      skidBottomY: -1.378,
      throttle: 0,
      isGroundHint: true,
    });
    assert.equal(state.isGroundSpawn, true);
    assert.equal(state.onGround, true);
    assert.equal(state.throttle, MD500_GROUND_IDLE_COLLECTIVE);
  });
});
