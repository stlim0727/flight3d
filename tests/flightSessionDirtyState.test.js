import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { DemoFlightDirector } from '../src/director/DemoFlightDirector.js';
import { IncheonCrosswindDemoScenario } from '../src/director/scenarios/IncheonCrosswindDemoScenario.js';
import { JamsilHeliDemoScenario } from '../src/director/scenarios/JamsilHeliDemoScenario.js';
import { resetFlightSessionState } from '../src/core/flightSessionState.js';

function createDirtySim({ aircraftId = 'B738', airportId = 'incheon' } = {}) {
  const virtualInputs = { aileron: 0.5, elevator: -0.3, rudder: 0.4, throttle: 0.9, brakes: 1 };
  const sim = {
    currentAircraftId: aircraftId,
    activeAirport: airportId,
    position: new THREE.Vector3(120, 40, -250),
    linearVelocity: new THREE.Vector3(48, -6, 0),
    angularVelocity: new THREE.Vector3(0.4, -0.2, 0.7),
    quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0.5, -0.4)),
    wind: new THREE.Vector3(12, 0, -9),
    windField: { profile: 'incheon-crosswind-v1' },
    windTimeSeconds: 42,
    missionPhysicsFrame: { tick: 999 },
    isCrashed: true,
    crashResult: { type: 'TERRAIN', part: 'Right engine', impactSpeedKnots: 94 },
    crashDebriefRemaining: 1.5,
    playerDamage: 1.0,
    playerLocalizedDamage: { rightWing: 1 },
    aircraftDentsPending: true,
    lastOnGround: true,
    airborneTime: 65,
    hasTouchedDownThisFlight: true,
    landingIncident: true,
    landingStopped: true,
    landingRestTime: 4.2,
    excursionAnnounced: true,
    bodyContactStarted: true,
    bodyContactNotices: new Set(['right-engine']),
    slideEmitClock: 0.9,
    waterDitchingNoticed: true,
    waterSinkingNoticed: true,
    waterSubmergedNoticed: true,
    aero: {
      mass: 65000,
      Ixx: 1.9e6,
      Iyy: 3.1e6,
      wingArea: 124.6,
      wingspan: 35.8,
      meanChord: 3.9,
      qDyn: 4200,
      tas: 82,
      alpha: 0.22,
      beta: -0.18,
      separation: 0.9,
      stallSeverity: 0.7,
      pitchTrim: 1.4,
      spoilers: 1.0,
      windWorld: new THREE.Vector3(10, 0, -8),
      setFlapPosition(idx) { this.flapPosition = idx; this.currentFlapAngle = idx * 6; },
    },
    controls: {
      throttle: 0.85,
      pitchTrim: 1.4,
      brakes: 1,
      parkingBrake: true,
      mouseControl: true,
      elevator: 0.4,
      aileron: -0.3,
      rudder: 0.2,
      virtualInputs,
      setVirtualInput(k, v) { virtualInputs[k] = v; },
      clearVirtualInputs() { for (const k of Object.keys(virtualInputs)) delete virtualInputs[k]; },
      releaseAllKeys() { this.keysReleased = true; },
      setTouchStick() {},
      setTouchRudder() {},
      setTouchBrakes() {},
      setParkingBrake(v) { this.parkingBrake = v; },
    },
    engines: {
      thrust: [40000, 40000],
      setThrottle() {},
      setReverser(active) { this.reverser = active; },
    },
    gear: {
      cgGroundHeightM: 3.5,
      gearState: 1,
      brakes: 1,
      contacts: [{ isGrounded: true }, { isGrounded: true }, { isGrounded: true }],
      resetContacts() { this.contacts.forEach(c => { c.isGrounded = false; }); },
      setGearTarget() {},
      setBrakes(v) { this.brakes = v; },
    },
    autopilot: {
      reset() { this.wasReset = true; },
      disengage() { this.wasDisengaged = true; },
    },
    flightWarnings: { reset() { this.wasReset = true; } },
    tireSmokeSystem: { clear() { this.wasCleared = true; } },
    explosionSystem: { clear() { this.wasCleared = true; } },
    crashAftermath: { clear() { this.wasCleared = true; } },
    aircraftBreakup: {
      aircraft: { resetCrashVisuals() { this.wasReset = true; } },
      clear() { this.wasCleared = true; },
    },
    telemetry: {
      warnings: ['TERRAIN'],
      obstacleContact: { part: 'engine' },
      pilot: { gZ: 9, isGLOC: true },
      rollDeg: -22,
      pitchDeg: -5,
      headingDeg: 145,
      iasKnots: 94,
      onGround: true,
    },
    aircraft: {
      modelLoaded: true,
      group: {
        visible: false,
        position: new THREE.Vector3(),
        quaternion: new THREE.Quaternion(),
        updateMatrixWorld() {},
      },
      resetCrashVisuals() { this.wasReset = true; },
    },
    cameraSystem: { setMode() {}, endCrashView() { this.endedCrashView = true; } },
    currentTerrain: { getHeight: () => 0, isLoaded: true },
    helicopterPhysics: {
      specs: { skidBottomY: -1.378 },
      reset() {},
    },
    setPreset(type, isDemoInternal) {
      resetFlightSessionState(this, {
        clearCrash: true,
        clearWind: true,
        clearControls: true,
        onGround: type === 'runway',
        airborneTime: type === 'runway' ? 0 : 15,
      });
      this.presetCalls = [...(this.presetCalls ?? []), { type, isDemoInternal }];
    },
  };
  return sim;
}

function assertCleanSessionState(sim, label) {
  assert.equal(sim.isCrashed, false, `${label}: isCrashed`);
  assert.equal(sim.crashResult, null, `${label}: crashResult`);
  assert.equal(sim.crashDebriefRemaining, null, `${label}: crashDebriefRemaining`);
  assert.equal(sim.playerDamage, 0, `${label}: playerDamage`);
  assert.equal(sim.playerLocalizedDamage, null, `${label}: playerLocalizedDamage`);
  assert.equal(sim.aircraftDentsPending, false, `${label}: aircraftDentsPending`);
  assert.equal(sim.aircraft.group.visible, true, `${label}: aircraft.group.visible`);
  assert.equal(sim.telemetry.obstacleContact, null, `${label}: telemetry.obstacleContact`);
  assert.equal(sim.waterDitchingNoticed, false, `${label}: waterDitchingNoticed`);
  assert.equal(sim.waterSinkingNoticed, false, `${label}: waterSinkingNoticed`);
  assert.equal(sim.waterSubmergedNoticed, false, `${label}: waterSubmergedNoticed`);
  assert.equal(sim.hasTouchedDownThisFlight, false, `${label}: hasTouchedDownThisFlight`);
  assert.equal(sim.landingIncident, false, `${label}: landingIncident`);
  assert.equal(sim.landingStopped, false, `${label}: landingStopped`);
  assert.equal(sim.landingRestTime, 0, `${label}: landingRestTime`);
  assert.equal(sim.bodyContactStarted, false, `${label}: bodyContactStarted`);
  assert.equal(sim.bodyContactNotices.size, 0, `${label}: bodyContactNotices`);
  assert.equal(sim.aero.separation, 0, `${label}: aero.separation`);
  assert.deepEqual(sim.telemetry.warnings, [], `${label}: telemetry.warnings`);
  assert.equal(sim.flightWarnings.wasReset, true, `${label}: flightWarnings.reset`);
  assert.equal(sim.tireSmokeSystem.wasCleared, true, `${label}: tireSmokeSystem.clear`);
  assert.equal(sim.explosionSystem.wasCleared, true, `${label}: explosionSystem.clear`);
  assert.equal(sim.aircraftBreakup.wasCleared, true, `${label}: aircraftBreakup.clear`);
}

test('dirty-state contract: DemoFlightDirector.start clears all stale state for coastal demo', () => {
  const sim = createDirtySim({ aircraftId: 'B738', airportId: 'coastal' });
  const director = new DemoFlightDirector(sim);
  director.start('coastal', 'classic');
  assertCleanSessionState(sim, 'coastal-demo');
});

test('dirty-state contract: DemoFlightDirector.start clears all stale state for Incheon crosswind demo', () => {
  const sim = createDirtySim({ aircraftId: 'B738', airportId: 'incheon' });
  const director = new DemoFlightDirector(sim);
  director.start('incheon', 'crosswind-landing');
  assertCleanSessionState(sim, 'incheon-crosswind-demo');
  assert.equal(sim.controls.parkingBrake, false);
  assert.equal(sim.controls.brakes, 0);
  assert.equal(sim.gear.brakes, 0);
});

test('dirty-state contract: IncheonCrosswindDemoScenario.enterStage(INTERCEPT) clears all stale state', () => {
  const sim = createDirtySim({ aircraftId: 'B738', airportId: 'incheon' });
  const director = {
    currentStage: IncheonCrosswindDemoScenario.STAGES.INTERCEPT,
    totalTimer: 0,
    userCameraOverridden: false,
    setTimeOfDay() {},
    updateBanner() {},
    stop() {},
  };
  const scenario = new IncheonCrosswindDemoScenario(director, sim);
  scenario.enterStage(IncheonCrosswindDemoScenario.STAGES.INTERCEPT);
  assertCleanSessionState(sim, 'crosswind-intercept');
});

test('dirty-state contract: JamsilHeliDemoScenario.start clears stale crash state', () => {
  const sim = createDirtySim({ aircraftId: 'MD500', airportId: 'incheon' });
  const scenario = new JamsilHeliDemoScenario({ sim });
  scenario.start(0, 0, 0);
  assert.equal(sim.isCrashed, false);
  assert.equal(sim.crashResult, null);
  assert.equal(sim.crashDebriefRemaining, null);
  assert.equal(sim.aircraft.group.visible, true);
  assert.equal(sim.explosionSystem.wasCleared, true);
  assert.equal(sim.aircraftBreakup.wasCleared, true);
});
