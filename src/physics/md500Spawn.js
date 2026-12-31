// Pure spawn-state logic lives in the independently versioned flightsim-core package.
import {
  MD500_GROUND_IDLE_COLLECTIVE,
  MD500_SKID_CLEARANCE_M,
  MD500_GROUND_SPAWN_AGL_M,
  computeMD500SpawnState,
} from '@stlim0727/flightsim-core';

export {
  MD500_GROUND_IDLE_COLLECTIVE,
  MD500_SKID_CLEARANCE_M,
  MD500_GROUND_SPAWN_AGL_M,
  computeMD500SpawnState,
};

/**
 * Synchronizes HelicopterPhysics and simulator pose/controls to a single
 * authoritative MD 500 spawn state. Safe to call from syncHelicopterMode,
 * PresetSpawner, applyMapSpawn, and PhysicsIntegrator external-teleport sync.
 */
export function applyMD500SpawnState(sim, groundHeightAt = () => 0, { isGroundHint = false } = {}) {
  const heli = sim?.helicopterPhysics;
  if (!heli) return null;

  const x = sim.position?.x ?? 0;
  const z = sim.position?.z ?? 0;
  const positionY = sim.position?.y ?? 0;
  const groundY = groundHeightAt(x, z);
  const skidBottomY = heli.specs?.skidBottomY ?? -1.378;
  const throttle = sim.controls?.throttle ?? 0;
  const velocity = [
    sim.linearVelocity?.x ?? 0,
    sim.linearVelocity?.y ?? 0,
    sim.linearVelocity?.z ?? 0,
  ];

  const state = computeMD500SpawnState({
    positionY,
    groundY,
    skidBottomY,
    throttle,
    velocity,
    isGroundHint,
  });

  if (sim.position) {
    if (typeof sim.position.set === 'function') sim.position.set(x, state.y, z);
    else {
      sim.position.x = x;
      sim.position.y = state.y;
      sim.position.z = z;
    }
  }
  if (state.isGroundSpawn && sim.linearVelocity) {
    if (typeof sim.linearVelocity.set === 'function') sim.linearVelocity.set(0, 0, 0);
    else {
      sim.linearVelocity.x = 0;
      sim.linearVelocity.y = 0;
      sim.linearVelocity.z = 0;
    }
  }
  if (sim.angularVelocity) {
    if (typeof sim.angularVelocity.set === 'function') sim.angularVelocity.set(0, 0, 0);
    else {
      sim.angularVelocity.x = 0;
      sim.angularVelocity.y = 0;
      sim.angularVelocity.z = 0;
    }
  }

  heli.position = [x, state.y, z];
  heli.velocity = state.velocity;
  heli.quaternion = sim.quaternion
    ? [sim.quaternion.x ?? 0, sim.quaternion.y ?? 0, sim.quaternion.z ?? 0, sim.quaternion.w ?? 1]
    : [0, 0, 0, 1];
  heli.angularVelocity = [0, 0, 0];
  heli.engineOn = true;
  if (heli.tailRotorFailed) heli.yawAssist = true;
  heli.tailRotorFailed = false;
  heli.rotorOmega = heli.omegaNominal;
  heli.agl = state.agl;
  heli.onGround = state.onGround;
  heli.clearForceTrim?.();
  if (sim.telemetry) sim.telemetry.tailRotorFailed = false;
  sim._prevHeliGroundY = Number.isFinite(groundY) ? groundY : 0;

  if (sim.controls) {
    sim.controls.virtualElevator = null;
    sim.controls.virtualAileron = null;
    sim.controls.virtualRudder = null;
    if (state.isGroundSpawn) {
      sim.controls.elevator = 0;
      sim.controls.aileron = 0;
      sim.controls.rudder = 0;
    }
    sim.controls.throttle = state.throttle;
  }

  return state;
}
