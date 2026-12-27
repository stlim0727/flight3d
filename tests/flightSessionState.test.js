import test from 'node:test';
import assert from 'node:assert/strict';
import { clearFlightCrashState, resetFlightSessionState } from '../src/core/flightSessionState.js';

function createDirtySim() {
  const calls = [];
  const track = name => (...args) => { calls.push([name, ...args]); };
  const sim = {
    isCrashed: true,
    crashResult: { type: 'TERRAIN', part: 'Right engine', impactSpeedKnots: 94 },
    crashDebriefRemaining: 2.5,
    playerDamage: 0.9,
    playerLocalizedDamage: { leftWing: 1 },
    aircraftDentsPending: true,
    lastOnGround: true,
    airborneTime: 42,
    hasTouchedDownThisFlight: true,
    landingIncident: true,
    landingStopped: true,
    landingRestTime: 5,
    excursionAnnounced: true,
    bodyContactStarted: true,
    bodyContactNotices: new Set(['right-engine']),
    slideEmitClock: 1.2,
    waterDitchingNoticed: true,
    waterSinkingNoticed: true,
    waterSubmergedNoticed: true,
    windField: { profile: 'incheon-crosswind-v1' },
    windTimeSeconds: 18,
    missionPhysicsFrame: { tick: 120 },
    releaseBodyScrape: track('releaseBodyScrape'),
    obstacleContact: { reset: track('obstacleContact.reset') },
    collisionDetector: { resetProbeDeformation: track('collisionDetector.resetProbeDeformation') },
    aircraftDents: { reset: track('aircraftDents.reset') },
    explosionSystem: { clear: track('explosionSystem.clear') },
    crashAftermath: { clear: track('crashAftermath.clear') },
    aircraftBreakup: {
      aircraft: { resetCrashVisuals: track('aircraftBreakup.aircraft.resetCrashVisuals') },
      clear: track('aircraftBreakup.clear'),
    },
    cameraSystem: { endCrashView: track('cameraSystem.endCrashView') },
    aircraft: {
      group: { visible: false },
      resetCrashVisuals: track('aircraft.resetCrashVisuals'),
      setMissileLoadout: track('aircraft.setMissileLoadout'),
    },
    audio: { reset: track('audio.reset') },
    waterDitching: { reset: track('waterDitching.reset') },
    pilotPhysiology: {
      reset: track('pilotPhysiology.reset'),
      getSnapshot: () => ({ gZ: 1.0, consciousness: 1.0, isGLOC: false }),
    },
    pilotPhysiologyFx: { reset: track('pilotPhysiologyFx.reset') },
    gForceFilter: { reset: track('gForceFilter.reset') },
    flightWarnings: { reset: track('flightWarnings.reset') },
    tireSmokeSystem: { clear: track('tireSmokeSystem.clear') },
    missileCombat: { loaded: 6, reset: track('missileCombat.reset') },
    missileCombatView: { clear: track('missileCombatView.clear') },
    cannonCombatView: { clear: track('cannonCombatView.clear') },
    rearmSystem: { reset: track('rearmSystem.reset') },
    cduCanvas: { reset: track('cduCanvas.reset') },
    ndCanvas: { reset: track('ndCanvas.reset') },
    autopilot: {
      reset: track('autopilot.reset'),
      disengage: track('autopilot.disengage'),
    },
    gear: {
      resetContacts: track('gear.resetContacts'),
      setBrakes(v) { this.brakes = v; calls.push(['gear.setBrakes', v]); },
      brakes: 1,
    },
    aero: {
      separation: 0.85,
      stallSeverity: 0.6,
      alpha: 0.25,
      beta: -0.15,
      windWorld: { x: 10, y: 0, z: -5, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    },
    controls: {
      mouseControl: true,
      parkingBrake: true,
      elevator: 0.5,
      aileron: -0.4,
      rudder: 0.3,
      brakes: 1,
      clearVirtualInputs: track('controls.clearVirtualInputs'),
      releaseAllKeys: track('controls.releaseAllKeys'),
      setTouchStick: track('controls.setTouchStick'),
      setTouchRudder: track('controls.setTouchRudder'),
      setTouchBrakes: track('controls.setTouchBrakes'),
      setParkingBrake(v) { this.parkingBrake = v; calls.push(['controls.setParkingBrake', v]); },
    },
    telemetry: {
      warnings: ['STALL'],
      obstacleContact: { part: 'wing' },
      pilot: { gZ: 9, isGLOC: true },
    },
    _calls: calls,
  };
  return sim;
}

test('clearFlightCrashState clears crash, damage, ditching, visual, audio, and pilot state', () => {
  const sim = createDirtySim();
  clearFlightCrashState(sim);

  assert.equal(sim.isCrashed, false);
  assert.equal(sim.crashResult, null);
  assert.equal(sim.crashDebriefRemaining, null);
  assert.equal(sim.playerDamage, 0);
  assert.equal(sim.playerLocalizedDamage, null);
  assert.equal(sim.aircraftDentsPending, false);
  assert.equal(sim.telemetry.obstacleContact, null);
  assert.equal(sim.aircraft.group.visible, true);
  assert.equal(sim.waterDitchingNoticed, false);
  assert.equal(sim.waterSinkingNoticed, false);
  assert.equal(sim.waterSubmergedNoticed, false);
  assert.equal(sim.telemetry.pilot.isGLOC, false);
  assert.ok(sim._calls.some(([name]) => name === 'explosionSystem.clear'));
  assert.ok(sim._calls.some(([name]) => name === 'aircraftBreakup.clear'));
  assert.ok(sim._calls.some(([name]) => name === 'cameraSystem.endCrashView'));
  assert.ok(sim._calls.some(([name]) => name === 'aircraft.resetCrashVisuals'));
});

test('resetFlightSessionState clears all polluted per-flight state with full options', () => {
  const sim = createDirtySim();
  resetFlightSessionState(sim, {
    clearCrash: true,
    clearWind: true,
    clearControls: true,
    resetControlAxes: true,
    resetStallAndAngles: true,
    resetCombat: true,
    resetAvionics: true,
    resetMissionFrame: true,
    onGround: false,
    airborneTime: 0,
  });

  assert.equal(sim.isCrashed, false);
  assert.equal(sim.crashResult, null);
  assert.equal(sim.windField, null);
  assert.equal(sim.windTimeSeconds, 0);
  assert.deepEqual({ x: sim.aero.windWorld.x, y: sim.aero.windWorld.y, z: sim.aero.windWorld.z }, { x: 0, y: 0, z: 0 });
  assert.equal(sim.missionPhysicsFrame, null);
  assert.equal(sim.lastOnGround, false);
  assert.equal(sim.airborneTime, 0);
  assert.equal(sim.hasTouchedDownThisFlight, false);
  assert.equal(sim.landingIncident, false);
  assert.equal(sim.landingStopped, false);
  assert.equal(sim.landingRestTime, 0);
  assert.equal(sim.excursionAnnounced, false);
  assert.equal(sim.bodyContactStarted, false);
  assert.equal(sim.bodyContactNotices.size, 0);
  assert.equal(sim.slideEmitClock, 0);
  assert.equal(sim.aero.separation, 0);
  assert.equal(sim.aero.stallSeverity, 0);
  assert.equal(sim.aero.alpha, 0);
  assert.equal(sim.aero.beta, 0);
  assert.equal(sim.controls.mouseControl, false);
  assert.equal(sim.controls.parkingBrake, false);
  assert.equal(sim.controls.elevator, 0);
  assert.equal(sim.controls.aileron, 0);
  assert.equal(sim.controls.rudder, 0);
  assert.equal(sim.controls.brakes, 0);
  assert.equal(sim.gear.brakes, 0);
  assert.deepEqual(sim.telemetry.warnings, []);
  assert.ok(sim._calls.some(([name]) => name === 'autopilot.reset'));
  assert.ok(sim._calls.some(([name]) => name === 'gear.resetContacts'));
  assert.ok(sim._calls.some(([name]) => name === 'controls.clearVirtualInputs'));
  assert.ok(sim._calls.some(([name]) => name === 'missileCombat.reset'));
  assert.ok(sim._calls.some(([name]) => name === 'cduCanvas.reset'));
});
