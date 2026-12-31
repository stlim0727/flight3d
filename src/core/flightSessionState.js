import { setSimulationWind } from '../physics/WindField.js';

const DEFAULT_PILOT_SNAPSHOT = () => ({
  gZ: 1.0,
  consciousness: 1.0,
  responsiveness: 1.0,
  isGLOC: false,
  blackout: 0,
  redout: 0,
  tunnelVision: 0,
  grayout: 0,
  blur: 0,
  glocIncidents: 0,
  gFatigueSeconds: 0,
});

/**
 * Clear crash, breakup, damage, ditching, audio, and pilot physiology state.
 * Safe for both browser simulators and minimal headless/mock sims.
 */
export function clearFlightCrashState(sim) {
  if (!sim) return;
  sim.crashDebriefRemaining = null;
  sim.releaseBodyScrape?.();
  sim.isCrashed = false;
  sim.crashResult = null;
  sim.playerDamage = 0;
  sim.playerLocalizedDamage = null;
  sim.obstacleContact?.reset?.();
  sim.collisionDetector?.resetProbeDeformation?.();
  sim.aircraftDents?.reset?.();
  sim.aircraftDentsPending = false;
  if (sim.telemetry) sim.telemetry.obstacleContact = null;
  if (sim.helicopterPhysics) {
    if (sim.helicopterPhysics.tailRotorFailed) sim.helicopterPhysics.yawAssist = true;
    sim.helicopterPhysics.tailRotorFailed = false;
  }
  if (sim.helicopterRealismState) {
    sim.helicopterRealismState.tailRotorFailed = false;
    sim.helicopterRealismState.overTorqueFailed = false;
    sim.helicopterRealismState.overTorqueStress = 0;
  }
  if (sim.telemetry) sim.telemetry.tailRotorFailed = false;
  // A local reset clears its whole crash scene at once (#1383); only remote
  // aircraft keep their wreck smoke for its 30 s.
  sim.explosionSystem?.clear?.({ keepRemote: true });
  sim.crashAftermath?.clear?.();
  sim.aircraftBreakup?.aircraft?.resetCrashVisuals?.();
  sim.aircraftBreakup?.clear?.();
  sim.cameraSystem?.endCrashView?.();
  if (sim.aircraft?.group) sim.aircraft.group.visible = true;
  sim.aircraft?.resetCrashVisuals?.();
  sim.audio?.reset?.();
  sim.waterDitching?.reset?.();
  sim.waterDitchingNoticed = false;
  sim.waterSinkingNoticed = false;
  sim.waterSubmergedNoticed = false;
  sim.pilotPhysiology?.reset?.();
  sim.pilotPhysiologyFx?.reset?.();
  sim.gForceFilter?.reset?.();
  if (sim.telemetry) {
    sim.telemetry.pilot = sim.pilotPhysiology
      ? sim.pilotPhysiology.getSnapshot()
      : DEFAULT_PILOT_SNAPSHOT();
  }
}

/**
 * Single source of truth for resetting per-flight mutable state on `sim`.
 * Every scenario, demo, preset, and mission entry point should go through this
 * helper instead of hand-rolling partial field resets.
 */
export function resetFlightSessionState(sim, options = {}) {
  if (!sim) return;
  const {
    clearCrash = true,
    clearWind = false,
    clearControls = false,
    resetGearContacts = true,
    resetAeroState = true,
    resetStallAndAngles = false,
    resetContactFlags = true,
    resetWarnings = true,
    resetVisuals = true,
    resetCombat = false,
    resetAvionics = false,
    resetAudio = true,
    resetMissionFrame = false,
    resetAutopilot = 'reset', // 'reset' | 'disengage' | false
    onGround,
    airborneTime,
    releaseParkingBrake = true,
    resetControlAxes = false,
  } = options;

  if (resetAudio) sim.audio?.reset?.();
  if (resetCombat) {
    // A new sortie re-arms all six rails and removes bandits, missiles and
    // smoke left by the previous one.
    sim.missileCombat?.reset?.();
    sim.missileCombatView?.clear?.();
    sim.cannonCombatView?.clear?.();
    sim.rocketPodSystem?.reset?.();
    sim.rearmSystem?.reset?.();
    sim.aircraft?.setMissileLoadout?.(sim.missileCombat?.loaded);
  }
  if (resetWarnings) {
    sim.flightWarnings?.reset?.();
    if (sim.telemetry) sim.telemetry.warnings = [];
  }
  if (resetVisuals) {
    sim.tireSmokeSystem?.clear?.();
  }
  if (resetContactFlags) {
    if (typeof onGround === 'boolean') sim.lastOnGround = onGround;
    if (typeof airborneTime === 'number') sim.airborneTime = airborneTime;
    sim.hasTouchedDownThisFlight = false;
    sim.landingIncident = false;
    sim.landingStopped = false;
    sim.waterDitching?.reset?.();
    sim.waterDitchingNoticed = false;
    sim.waterSinkingNoticed = false;
    sim.waterSubmergedNoticed = false;
    sim.bodyContactStarted = false;
    sim.bodyContactNotices = new Set();
    sim.excursionAnnounced = false;
    sim.slideEmitClock = 0;
    sim.landingRestTime = 0;
  }
  if (resetGearContacts) {
    sim.gear?.resetContacts?.();
  }
  if (resetAutopilot === 'reset') {
    sim.autopilot?.reset?.();
  } else if (resetAutopilot === 'disengage') {
    sim.autopilot?.disengage?.();
  }
  if (resetAvionics) {
    sim.cduCanvas?.reset?.();
    sim.ndCanvas?.reset?.();
  }
  if (resetAeroState && sim.aero) {
    // A reset starts with clean wings: separation must not leak into the new flight.
    sim.aero.separation = 0.0;
    if (resetStallAndAngles) {
      sim.aero.stallSeverity = 0.0;
      sim.aero.alpha = 0.0;
      sim.aero.beta = 0.0;
    }
  }
  if (clearControls && sim.controls) {
    sim.controls.clearVirtualInputs?.();
    sim.controls.releaseAllKeys?.();
    sim.controls.setTouchStick?.(0, 0);
    sim.controls.setTouchRudder?.(0);
    sim.controls.setTouchBrakes?.(0);
    sim.controls.mouseControl = false;
    if (releaseParkingBrake) sim.controls.setParkingBrake?.(false);
    if (resetControlAxes) {
      sim.controls.elevator = 0;
      sim.controls.aileron = 0;
      sim.controls.rudder = 0;
      sim.controls.brakes = 0;
    } else {
      sim.controls.brakes = 0;
    }
    sim.gear?.setBrakes?.(0);
  }
  if (clearWind) {
    if (sim.windField) setSimulationWind(sim);
    sim.windTimeSeconds = 0;
    sim.aero?.windWorld?.set?.(0, 0, 0);
  }
  if (resetMissionFrame) {
    sim.missionPhysicsFrame = null;
  }
  if (clearCrash) {
    if (typeof sim.clearCrashState === 'function') sim.clearCrashState();
    else clearFlightCrashState(sim);
  }
}
