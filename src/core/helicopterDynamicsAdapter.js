import * as THREE from 'three';
import {
  applyGrazingTailRotorStrike,
  classifyHelicopterImpactStage,
  createHelicopterRealismState,
  evaluateHelicopterHardLanding,
} from '@stlim0727/flightsim-core';
import { resolveAircraftConfig } from '../config/aircraftConfigs.js';
import { HelicopterPhysics } from '../physics/HelicopterPhysics.js';
import { detectRotorStrike } from '../physics/md500RotorStrike.js';
import { applyMD500SpawnState } from '../physics/md500Spawn.js';

const RAD_TO_DEG = 180 / Math.PI;
const MPS_TO_KNOTS = 1.94384;
const MPS_TO_FPM = 196.8504;
const M_TO_FT = 3.28084;
const GRAVITY_MPS2 = 9.80665;

const STRIKE_MESSAGES = Object.freeze({
  'tail-rotor-strike': 'Tail rotor ground strike',
  rollover: 'Dynamic rollover',
  'main-rotor-strike': 'Main rotor ground strike',
  'hard-landing': 'Hard landing / skid collapse',
});

/**
 * Capability-based rotorcraft predicate (OCP/DIP).
 * Avoids hardcoding specific aircraft IDs such as 'MD500' inside core physics or spawn loops.
 */
export function isHelicopterAircraft(aircraftId, config = null) {
  const resolved = config ?? resolveAircraftConfig(aircraftId);
  if (!resolved) return false;
  return Boolean(
    resolved.isHelicopter
    || resolved.controls?.type === 'helicopter'
    || resolved.specs?.type === 'helicopter'
    || resolved.audio?.engineType === 'turboshaft',
  );
}

function createGroundSurfaceSampler(sim, deps = {}) {
  const isOnRunway = deps.isOnRunway
    ?? (sim.currentAirport?.isOnRunway ? (x, z) => sim.currentAirport.isOnRunway(x, z) : null);
  if (typeof isOnRunway !== 'function') return null;
  return (x, z) => Boolean(isOnRunway(x, z));
}

function createGroundHeightSampler(sim, groundSurface = null) {
  if (groundSurface?.getGroundHeight) {
    return (x, z) => groundSurface.getGroundHeight(x, z) ?? 0;
  }
  return (x, z) =>
    sim.ensureGroundSurfaceQueries?.()?.getGroundHeight?.(x, z)
    ?? sim.getWorldProvider?.()?.getTerrainHeight?.(x, z)
    ?? sim.currentTerrain?.getHeight?.(x, z)
    ?? 0;
}

export function syncHelicopterSpawn(sim, options = {}, deps = {}) {
  if (!sim?.helicopterPhysics) return false;
  if (!isHelicopterAircraft(sim.currentAircraftId, sim.currentAircraftConfig)) return false;
  const applySpawnState = deps.applySpawnState ?? applyMD500SpawnState;
  const groundHeightAt = deps.groundHeightAt ?? createGroundHeightSampler(sim);
  applySpawnState(sim, groundHeightAt, options);
  return true;
}

function copyHelicopterPose(sim, t) {
  sim.position.set(t.position[0], t.position[1], t.position[2]);
  sim.linearVelocity.set(t.velocity[0], t.velocity[1], t.velocity[2]);
  sim.quaternion.set(t.quaternion[0], t.quaternion[1], t.quaternion[2], t.quaternion[3]);
  sim.angularVelocity.set(t.angularVelocity[0], t.angularVelocity[1], t.angularVelocity[2]);
  sim.aircraft.group.position.copy(sim.position);
  sim.aircraft.group.quaternion.copy(sim.quaternion);
}

function computeHelicopterAttitude(sim, t) {
  const euler = sim._heliEuler ??= new THREE.Euler(0, 0, 0, 'YXZ');
  euler.setFromQuaternion(sim.quaternion, 'YXZ');
  const headingDeg = ((-euler.y * RAD_TO_DEG) % 360 + 360) % 360;
  const groundSpeed = Math.hypot(t.velocity[0], t.velocity[2]);
  const vsiFpm = t.vsi * MPS_TO_FPM;
  return {
    pitchDeg: euler.x * RAD_TO_DEG,
    rollDeg: -euler.z * RAD_TO_DEG,
    headingDeg,
    groundSpeedKnots: groundSpeed * MPS_TO_KNOTS,
    vsiFpm,
  };
}

function buildActiveTelemetryExtras(sim, t, heli) {
  const rpmPct = t.rotorRpmPct ?? 0;
  return {
    massKg: heli.specs.massKg,
    mainRotorAngle: t.mainRotorAngle,
    tailRotorAngle: t.tailRotorAngle,
    rotorRpmPct: t.rotorRpmPct,
    torquePct: t.torquePct,
    groundEffect: t.groundEffect,
    hoverCollectiveEst: t.hoverCollectiveEst,
    engineOn: t.engineOn,
    tailRotorFailed: Boolean(t.tailRotorFailed ?? heli.tailRotorFailed),
    throttle: sim.controls.throttle,
    elevator: sim.controls.elevator,
    aileron: sim.controls.aileron,
    rudder: sim.controls.rudder,
    // Reset fixed-wing fields so stale values from a prior aircraft never leak into rotorcraft replays.
    pitchTrim: 0,
    flapDegree: 0,
    flapIndex: 0,
    spoilers: 0,
    gearState: 1,
    mach: 0,
    parkBrake: false,
    reverserActive: false,
    apEngaged: false,
    isStalled: false,
    isPreStall: false,
    isStallWarning: false,
    compressions: { nose: 0, mainLeft: 0, mainRight: 0 },
    engine1: { n1: rpmPct, n2: rpmPct, egt: 0, ff: 0, failed: !t.engineOn },
    engine2: { n1: 0, n2: 0, egt: 0, ff: 0, failed: false },
  };
}

function applyHelicopterTelemetry(sim, t, heli, options = {}) {
  const crashed = Boolean(options.crashed);
  const attitude = computeHelicopterAttitude(sim, t);
  const baseGForce = t.onGround ? 1.0 : 0;
  const gForce = Number.isFinite(t.specificForceG)
    ? t.specificForceG
    : (crashed ? baseGForce : Math.max(baseGForce, t.thrustN / (heli.specs.massKg * GRAVITY_MPS2)));

  Object.assign(sim.telemetry, {
    x: t.position[0],
    z: t.position[2],
    ias: t.ias,
    iasKnots: t.ias * MPS_TO_KNOTS,
    tas: t.ias,
    tasKnots: t.ias * MPS_TO_KNOTS,
    groundSpeedKnots: attitude.groundSpeedKnots,
    vsi: t.vsi,
    vsiFpm: attitude.vsiFpm,
    verticalSpeedFpm: attitude.vsiFpm,
    altitude: t.position[1],
    altitudeFt: t.position[1] * M_TO_FT,
    agl: t.agl,
    radioAltFt: t.agl * M_TO_FT,
    pitchDeg: attitude.pitchDeg,
    rollDeg: attitude.rollDeg,
    headingDeg: attitude.headingDeg,
    gForce,
    onGround: t.onGround,
    touchdownSinkRate: Number.isFinite(t.touchdownSinkRate) ? t.touchdownSinkRate : null,
    groundLoadG: Number.isFinite(t.groundLoadG) ? t.groundLoadG : 0,
    skidSnagIntensity: Number.isFinite(t.skidSnagIntensity) ? t.skidSnagIntensity : 0,
    surfaceOnRunway: t.surfaceOnRunway !== false,
  });

  if (crashed) {
    Object.assign(sim.telemetry, { rotorRpmPct: 0, torquePct: 0, engineOn: false });
    return;
  }
  Object.assign(sim.telemetry, buildActiveTelemetryExtras(sim, t, heli));
}

function stepCrashedHelicopter(sim, dt, groundHeightAt, surfaceAt) {
  // Keep stepping unpowered gravity/ground-contact physics after impact so the airframe
  // falls and settles instead of freezing mid-air, without falling through to fixed-wing core.
  const heli = sim.helicopterPhysics;
  if (!heli) return;
  heli.engineOn = false;
  heli.rotorOmega = 0;
  heli.torquePct = 0;
  const t = heli.step(dt, { collective: 0, elevator: 0, aileron: 0, rudder: 0 }, groundHeightAt, surfaceAt);
  copyHelicopterPose(sim, t);
  applyHelicopterTelemetry(sim, t, heli, { crashed: true });
}

function syncHelicopterGroundAndSpawn(sim, heli, groundHeightAt, applySpawnState) {
  // Keep HelicopterPhysics synchronized whenever a scenario spawn, resetPosition,
  // or custom-origin teleport moves sim.position externally.
  const dx = sim.position.x - heli.position[0];
  const dy = sim.position.y - heli.position[1];
  const dz = sim.position.z - heli.position[2];
  const curGroundY = groundHeightAt(sim.position.x, sim.position.z);
  let terrainTileSnapped = false;

  if (dx * dx + dy * dy + dz * dz > 4.0) {
    applySpawnState(sim, groundHeightAt);
    terrainTileSnapped = true;
  } else if (typeof sim._prevHeliGroundY === 'number' && curGroundY - sim._prevHeliGroundY > 3.0) {
    // Streamed DEM tile just arrived beneath the helicopter (e.g. Jamsil 0 -> 22.5 m).
    const liftY = curGroundY - sim._prevHeliGroundY;
    heli.position[1] = Math.max(heli.position[1] + liftY, curGroundY - heli.specs.skidBottomY + 0.05);
    sim.position.y = heli.position[1];
    terrainTileSnapped = true;
  }

  sim._prevHeliGroundY = curGroundY;
  return terrainTileSnapped;
}

function buildHelicopterProbes(sim, heli) {
  const specs = heli.specs ?? {};
  const label = sim.currentAircraftId || 'Helicopter';
  const rotorR = specs.rotorRadiusM ?? 4.025;
  const mastY = specs.rotorMastHeightM ?? 1.15;
  const tailZ = specs.tailRotorArmM ?? 4.73;
  return [
    { pos: sim.position.clone(), radius: 1.6, desc: `${label} fuselage` },
    { pos: new THREE.Vector3(0, mastY, 0).applyQuaternion(sim.quaternion).add(sim.position), radius: rotorR * 0.9, desc: `${label} main rotor` },
    { pos: new THREE.Vector3(0, 0.35, tailZ).applyQuaternion(sim.quaternion).add(sim.position), radius: 0.9, desc: `${label} tail rotor` },
  ];
}

function detectHelicopterBuildingHit(sim, heli) {
  const detector = sim.collisionDetector;
  if (!detector) return null;
  const heliProbes = buildHelicopterProbes(sim, heli);
  return detector.terrain?.geographicBuildingLayer?.checkCollision(heliProbes)
    ?? detector.checkAirportBuildings?.(sim.position, heliProbes)
    ?? detector.checkCityBuildings?.(sim.position, heliProbes, sim.linearVelocity)
    ?? null;
}

function resolveStrikePayload(sim, rotorStrike, buildingHit) {
  if (rotorStrike) {
    return {
      reason: rotorStrike.reason,
      type: rotorStrike.type,
      message: STRIKE_MESSAGES[rotorStrike.reason] ?? 'Main rotor ground strike',
      point: new THREE.Vector3(rotorStrike.point.x, rotorStrike.point.y, rotorStrike.point.z),
      normal: new THREE.Vector3(rotorStrike.normal.x, rotorStrike.normal.y, rotorStrike.normal.z),
    };
  }
  return {
    reason: 'building',
    type: 'BUILDING',
    message: 'Building collision',
    point: buildingHit.point?.clone?.() ?? sim.position.clone(),
    normal: buildingHit.normal?.clone?.() ?? new THREE.Vector3(0, 1, 0),
  };
}

function dispatchHelicopterCrash(sim, heli, t, payload) {
  const speedMps = sim.linearVelocity.length();
  const sinkRateMps = Math.max(0, -(t.vsi ?? sim.linearVelocity.y ?? 0));
  const impactStage = classifyHelicopterImpactStage({
    reason: payload.reason,
    sinkRateMps,
    speedMps,
    tiltDeg: payload.tiltDeg ?? Math.hypot(sim.telemetry?.pitchDeg ?? 0, sim.telemetry?.rollDeg ?? 0),
  });

  // Immediate mechanical disintegration: rotor stops driving on impact.
  heli.engineOn = false;
  heli.rotorOmega = 0;
  heli.torquePct = 0;
  sim.telemetry.rotorRpmPct = 0;
  sim.telemetry.torquePct = 0;
  sim.telemetry.engineOn = false;
  sim.telemetry.mainRotorAngle = t.mainRotorAngle;

  sim.aircraft.triggerCrashVisuals?.({
    mainRotorAngle: t.mainRotorAngle,
    rotorRpmPct: t.rotorRpmPct,
    groundY: payload.point.y,
    stage: impactStage.stage,
    severity: impactStage.severity,
  });
  sim.triggerCrash({
    reason: payload.reason,
    type: payload.type,
    message: payload.message,
    speedKnots: speedMps * MPS_TO_KNOTS,
    stage: impactStage.stage,
    severity: impactStage.severity,
    allowIgnition: impactStage.allowIgnition,
    breakupScale: impactStage.breakupScale,
    cameraTrauma: impactStage.cameraTrauma,
    point: payload.point,
    normal: payload.normal,
  }, sim.linearVelocity);

  // Sync HelicopterPhysics velocity to the damped post-impact velocity so
  // subsequent unpowered settling starts smoothly from the impact response.
  heli.velocity[0] = sim.linearVelocity.x;
  heli.velocity[1] = sim.linearVelocity.y;
  heli.velocity[2] = sim.linearVelocity.z;
}

function handleGrazingTailStrike(sim, heli, t, tailStrike) {
  copyHelicopterPose(sim, t);
  sim.telemetry.tailRotorFailed = true;
  if (tailStrike.firstFailure) {
    sim.aircraft.triggerTailRotorDamage?.(tailStrike);
    sim.onHelicopterDamage?.(tailStrike);
  }
}

function handleHardLanding(sim, heli, t, hardLanding, groundHeightAt) {
  if (!hardLanding) return false;
  if (hardLanding.severity === 'crash') {
    dispatchHelicopterCrash(sim, heli, t, {
      reason: 'hard-landing',
      type: 'terrain',
      message: STRIKE_MESSAGES['hard-landing'],
      point: new THREE.Vector3(t.position[0], groundHeightAt(t.position[0], t.position[2]), t.position[2]),
      normal: new THREE.Vector3(0, 1, 0),
    });
    return true;
  }
  if (hardLanding.severity === 'hard') {
    sim.onHelicopterDamage?.({
      reason: 'hard-landing',
      severity: hardLanding.severity,
      sinkRate: hardLanding.sinkRate,
      point: sim.position.clone(),
    });
  }
  return false;
}

function evaluateHelicopterContact(sim, heli, t, groundHeightAt, deps) {
  const detectStrike = deps.detectRotorStrike ?? detectRotorStrike;
  const applyGrazing = deps.applyGrazingTailRotorStrike ?? applyGrazingTailRotorStrike;
  const evalHardLanding = deps.evaluateHelicopterHardLanding ?? evaluateHelicopterHardLanding;
  const realismState = sim.helicopterRealismState ??= createHelicopterRealismState(sim.controls?.throttle ?? 0);
  const hardLanding = evalHardLanding(realismState, heli, t, false);
  const rotorStrike = detectStrike(t, groundHeightAt, heli.specs);
  if (rotorStrike) {
    const tailStrike = applyGrazing(heli, realismState, rotorStrike, t, false);
    if (tailStrike) {
      handleGrazingTailStrike(sim, heli, t, tailStrike);
      return;
    }
  } else if (handleHardLanding(sim, heli, t, hardLanding, groundHeightAt)) {
    return;
  }
  const buildingHit = rotorStrike ? null : detectHelicopterBuildingHit(sim, heli);
  if (rotorStrike || buildingHit) {
    dispatchHelicopterCrash(sim, heli, t, resolveStrikePayload(sim, rotorStrike, buildingHit));
  }
}

export function stepHelicopterDynamics(sim, dt, groundSurface, deps = {}) {
  const groundHeightAt = createGroundHeightSampler(sim, groundSurface);
  const surfaceAt = createGroundSurfaceSampler(sim, deps);
  if (sim.isCrashed) {
    stepCrashedHelicopter(sim, dt, groundHeightAt, surfaceAt);
    return;
  }

  const HelicopterPhysicsCtor = deps.HelicopterPhysics ?? HelicopterPhysics;
  const applySpawnState = deps.applySpawnState ?? applyMD500SpawnState;

  if (!sim.helicopterPhysics) {
    sim.helicopterPhysics = new HelicopterPhysicsCtor();
    sim.helicopterPhysics.yawAssist = true;
  }
  const heli = sim.helicopterPhysics;
  const terrainTileSnapped = syncHelicopterGroundAndSpawn(sim, heli, groundHeightAt, applySpawnState);

  sim.controls.update(dt, sim.telemetry.iasKnots, sim.currentAircraftId);
  const t = heli.step(dt, {
    collective: sim.controls.throttle,
    elevator: sim.controls.elevator,
    aileron: sim.controls.aileron,
    rudder: sim.controls.rudder,
  }, groundHeightAt, surfaceAt);

  copyHelicopterPose(sim, t);
  applyHelicopterTelemetry(sim, t, heli, { crashed: false });
  sim.touchControls?.setHoverReferenceMark?.(t.hoverCollectiveEst);

  if (terrainTileSnapped) return;
  evaluateHelicopterContact(sim, heli, t, groundHeightAt, deps);
}
