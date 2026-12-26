export const MD500_GROUND_IDLE_COLLECTIVE = 0.10;
export const MD500_SKID_CLEARANCE_M = 0.02;
export const MD500_GROUND_SPAWN_AGL_M = 6.0;

/**
 * Pure spawn-state calculation for the MD 500 helicopter.
 *
 * Fixed-wing runway presets place aircraft at airliner gear height (~3.5 m AGL)
 * with throttle=0. When mapped directly onto HelicopterPhysics, that causes an
 * immediate freefall / negative-collective slam into the runway and triggers a
 * false terrain/tail-rotor strike within <1 s of start.
 */
export function computeMD500SpawnState({
  positionY = 0,
  groundY = 0,
  skidBottomY = -1.378,
  throttle = 0,
  velocity = [0, 0, 0],
  isGroundHint = false,
} = {}) {
  const safeGroundY = Number.isFinite(groundY) ? groundY : 0;
  const safePosY = Number.isFinite(positionY) ? positionY : safeGroundY - skidBottomY;
  const minGroundY = safeGroundY - skidBottomY + MD500_SKID_CLEARANCE_M;
  const rawAgl = safePosY - minGroundY;
  const isGroundSpawn = Boolean(isGroundHint) || rawAgl < MD500_GROUND_SPAWN_AGL_M;
  const y = isGroundSpawn ? minGroundY : safePosY;
  const agl = Math.max(0, y + skidBottomY - safeGroundY);
  const onGround = isGroundSpawn || agl < 0.25;
  const nextVelocity = isGroundSpawn
    ? [0, 0, 0]
    : [velocity[0] ?? 0, velocity[1] ?? 0, velocity[2] ?? 0];
  const nextThrottle = isGroundSpawn && throttle < 0.05
    ? MD500_GROUND_IDLE_COLLECTIVE
    : throttle;

  return {
    isGroundSpawn,
    y,
    agl,
    onGround,
    velocity: nextVelocity,
    throttle: nextThrottle,
  };
}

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
  heli.rotorOmega = heli.omegaNominal;
  heli.agl = state.agl;
  heli.onGround = state.onGround;
  heli.clearForceTrim?.();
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
