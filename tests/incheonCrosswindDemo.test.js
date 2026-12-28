import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { DemoFlightDirector } from '../src/director/DemoFlightDirector.js';
import { IncheonCrosswindDemoScenario } from '../src/director/scenarios/IncheonCrosswindDemoScenario.js';
import { demoProfiles, resolveDemoProfile } from '../src/director/demoProfiles.js';
import { isScenarioAvailable } from '../src/config/scenarioRegistry.js';
import { INCHEON_AIRFIELD } from '../src/geospatial/IncheonFlightSurface.js';
import { createHeadlessSimulation } from '../src/core/HeadlessSimulation.js';
import { stepPhysics } from '../src/core/physicsTiming.js';
import { FlightWarnings } from '../src/systems/FlightWarnings.js';

const stages = IncheonCrosswindDemoScenario.STAGES;

function createMockAero() {
  return {
    mass: 65000,
    Ixx: 1.9e6,
    Iyy: 3.1e6,
    wingArea: 124.6,
    wingspan: 35.8,
    meanChord: 3.9,
    qDyn: 4200,
    tas: 82,
    alpha: 0.05,
    beta: 0,
    CL0_clean: 0.25,
    CLa: 5.0,
    Cl_b: -0.1,
    Cl_p: -0.45,
    Cl_da: 0.12,
    Cm0: 0.02,
    Cma: -0.8,
    Cmq: -12,
    Cm_de: -1.1,
    currentFlapAngle: 10,
    pitchTrim: 1.4,
    spoilers: 0,
    thrustPitchArmM: -0.5,
    windWorld: new THREE.Vector3(),
    setFlapPosition(idx) { this.flapPosition = idx; this.currentFlapAngle = idx * 6; },
  };
}

function createMockSim(aircraftId = 'B738') {
  const inputs = {};
  const contacts = [{ isGrounded: false }, { isGrounded: false }, { isGrounded: false }];
  const sim = {
    currentAircraftId: aircraftId,
    activeAirport: 'incheon',
    position: new THREE.Vector3(),
    linearVelocity: new THREE.Vector3(),
    angularVelocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    wind: new THREE.Vector3(),
    aero: createMockAero(),
    controls: {
      throttle: 0.35,
      pitchTrim: 1.4,
      setVirtualInput: (k, v) => { inputs[k] = v; },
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
      contacts,
      lastMomentBody: new THREE.Vector3(),
      setGearTarget() {},
      setBrakes(v) { this.brakes = v; },
    },
    telemetry: {
      rollDeg: 0,
      pitchDeg: 1,
      headingDeg: 125,
      iasKnots: 165,
      onGround: false,
    },
    aircraft: {
      modelLoaded: true,
      group: {
        position: new THREE.Vector3(),
        quaternion: new THREE.Quaternion(),
        updateMatrixWorld() {},
      },
    },
    cameraSystem: { setMode() {} },
    inputs,
  };
  return sim;
}

test('crosswind landing is registered as an Incheon demo for fixed-wing aircraft and removed from manual challenge', () => {
  assert.equal(isScenarioAvailable('incheon', 'challenge'), false);
  assert.equal(isScenarioAvailable('jeju', 'challenge'), true);

  for (const aircraftId of ['B738', 'C172', 'F16', 'ADDON_JET']) {
    assert.ok(demoProfiles(aircraftId, 'incheon').some(p => p.id === 'crosswind-landing'), aircraftId);
    assert.equal(resolveDemoProfile(aircraftId, 'incheon', 'crosswind-landing').id, 'crosswind-landing', aircraftId);
    const director = new DemoFlightDirector({ currentAircraftId: aircraftId, activeAirport: 'incheon' });
    director.profile = 'crosswind-landing';
    assert.equal(director.getActiveScenario(), director.incheonCrosswindScenario, aircraftId);
  }
  assert.equal(demoProfiles('MD500', 'incheon').some(p => p.id === 'crosswind-landing'), false);
});

test('enterStage(INTERCEPT) configures RKSI challenge pose and 19 kt crosswind gust field', () => {
  const sim = createMockSim('B738');
  const director = {
    currentStage: stages.INTERCEPT,
    totalTimer: 0,
    userCameraOverridden: false,
    setTimeOfDay() {},
    updateBanner() {},
    stop() {},
  };
  const scenario = new IncheonCrosswindDemoScenario(director, sim);
  scenario.enterStage(stages.INTERCEPT);

  assert.equal(scenario.result.status, 'running');
  assert.equal(scenario.result.airborne, true);
  assert.ok(sim.windField, 'windField must be attached');
  assert.equal(sim.windField.profile, 'incheon-crosswind-v1');
  assert.equal(sim.aero.flapPosition, 2);
});

test('crosswind demo transitions INTERCEPT -> FINAL -> ROLLOUT -> COMPLETED on real contact and stop', () => {
  const sim = createMockSim('B738');
  const director = {
    currentStage: stages.INTERCEPT,
    stageTimer: 0,
    totalTimer: 0,
    userCameraOverridden: false,
    stopped: false,
    setTimeOfDay() {},
    updateBanner() {},
    setStage(s) {
      this.currentStage = s;
      this.stageTimer = 0;
      scenario.enterStage(s);
    },
    stop() { this.stopped = true; },
  };
  const scenario = new IncheonCrosswindDemoScenario(director, sim);
  scenario.enterStage(stages.INTERCEPT);

  // Move onto extended centerline close enough to trigger FINAL.
  const a = INCHEON_AIRFIELD.approach;
  const h = (a.headingDeg * Math.PI) / 180;
  const fx = Math.sin(h);
  const fz = -Math.cos(h);
  sim.position.set(a.threshold.x - fx * 3000, a.elevationM + 160, a.threshold.z - fz * 3000);
  sim.linearVelocity.set(fx * 75, -3.5, fz * 75);
  scenario.update(0.1);
  assert.equal(director.currentStage, stages.FINAL);
  assert.equal(sim.aero.flapPosition, 5);

  // Main gear touchdown triggers ROLLOUT.
  sim.position.set(a.threshold.x + fx * 400, a.elevationM + 3.5, a.threshold.z + fz * 400);
  sim.gear.contacts[1].isGrounded = true;
  sim.gear.contacts[2].isGrounded = true;
  scenario.update(0.1);
  assert.equal(director.currentStage, stages.ROLLOUT);
  assert.equal(scenario.result.touchdown, true);

  // Nose gear down triggers spoilers, brakes, and reverser after the human reaction delay.
  sim.gear.contacts[0].isGrounded = true;
  sim.telemetry.onGround = true;
  sim.telemetry.iasKnots = 90;
  sim.linearVelocity.set(fx * 45, 0, fz * 45);
  for (let i = 0; i < 8; i++) scenario.update(0.1);
  assert.equal(sim.inputs.brakes, 1);
  assert.equal(sim.aero.spoilers, 1);
  assert.equal(sim.engines.reverser, true);

  // Stopped on runway for 2 seconds completes the demo.
  sim.linearVelocity.set(0, 0, 0);
  sim.telemetry.iasKnots = 0;
  scenario.update(1.0);
  assert.equal(director.currentStage, stages.ROLLOUT);
  scenario.update(1.1);
  assert.equal(director.currentStage, stages.COMPLETED);
  assert.equal(scenario.result.status, 'completed');
  assert.equal(sim.controls.parkingBrake, true);
  assert.equal(director.stopped, true);
});

test('human-like pilot uses noisy perception, discrete cadence, reaction delay, and coarse control steps', () => {
  const sim = createMockSim('B738');
  const director = {
    currentStage: stages.INTERCEPT,
    stageTimer: 0,
    totalTimer: 0,
    userCameraOverridden: false,
    setTimeOfDay() {},
    updateBanner() {},
    setStage(s) { this.currentStage = s; },
    stop() {},
  };
  const scenario = new IncheonCrosswindDemoScenario(director, sim);
  scenario.enterStage(stages.INTERCEPT);

  const a = INCHEON_AIRFIELD.approach;
  const h = (a.headingDeg * Math.PI) / 180;
  sim.position.set(a.threshold.x - Math.sin(h) * 4500, a.elevationM + 320, a.threshold.z + Math.cos(h) * 4500);
  sim.linearVelocity.set(Math.sin(h) * 85, -2.5, -Math.cos(h) * 85);
  sim.telemetry.headingDeg = 125;
  sim.telemetry.rollDeg = 4;
  sim.telemetry.iasKnots = 175;

  // Running 20 physics ticks at 120 Hz (~0.167 s) should only make 1 human decision.
  for (let i = 0; i < 20; i++) scenario.update(1 / 120);
  assert.equal(scenario.pilotDecisionCount, 1, 'scans at discrete human cadence, not 120 Hz');
  assert.ok(scenario.lastObservation, 'samples PilotPerception observation');
  assert.equal(scenario.commandQueue.length, 1, 'first command waits in reaction delay queue');

  // After ~0.42 s total, Decision 1 (due ~0.17 s) has been applied while Decision 2
  // (emitted ~0.22 s, due ~0.38 s) has also been applied.
  for (let i = 0; i < 30; i++) scenario.update(1 / 120);
  assert.equal(scenario.pilotDecisionCount, 2);
  assert.equal(scenario.commandQueue.length, 0);
  const isStep = (value, step) => Math.abs(Math.round(value / step) * step - value) < 1e-9;
  assert.ok(isStep(sim.inputs.aileron, 0.04), `aileron ${sim.inputs.aileron} should snap to 0.04`);
  assert.ok(isStep(sim.inputs.elevator, 0.04), `elevator ${sim.inputs.elevator} should snap to 0.04`);
  assert.ok(isStep(sim.inputs.rudder, 0.05), `rudder ${sim.inputs.rudder} should snap to 0.05`);
  assert.ok(isStep(sim.inputs.throttle, 0.06) || sim.inputs.throttle === 0.1 || sim.inputs.throttle === 0.9, `throttle ${sim.inputs.throttle} should snap to 0.06 or clamp bounds`);
});

test('B738 completes real headless physics crosswind landing cleanly without crash or incident', () => {
  const a = INCHEON_AIRFIELD.approach;
  const h = (a.headingDeg * Math.PI) / 180;
  const fx = Math.sin(h);
  const fz = -Math.cos(h);
  const rx = -fz;
  const rz = fx;
  const ground = INCHEON_AIRFIELD.elevationM;
  const coords = (x, z) => {
    const dx = x - a.threshold.x;
    const dz = z - a.threshold.z;
    return { along: dx * fx + dz * fz, cross: dx * rx + dz * rz };
  };
  const terrain = { getHeight: () => ground, getNormal: () => ({ x: 0, y: 1, z: 0 }), isLoaded: true };
  const airport = {
    elevation: ground,
    runwayLength: 3750,
    isOnRunway: (x, z) => {
      const { along, cross } = coords(x, z);
      return along >= 0 && along <= 3750 && Math.abs(cross) <= 30;
    },
    isRunwaySafetyArea: (x, z) => {
      const { along, cross } = coords(x, z);
      return along >= -60 && along <= 3810 && Math.abs(cross) <= 75;
    },
  };
  const sim = createHeadlessSimulation({ aircraftId: 'B738', airportId: 'incheon', terrain, airport });
  Object.assign(sim.cameraSystem, { setMode() {}, resetDroneOrbit() {}, resetLook() {} });
  Object.assign(sim, {
    sky: { setTimeOfDay() {}, getSunDirection: () => ({}) },
    water: { setSunDirection() {}, waterLevel: 0 },
    cockpitInteriorStatus: () => 'ready',
    flightWarnings: new FlightWarnings('B738'),
    tireSmokeSystem: { emitSmokeBurst() {}, spawnTouchdownSmoke() {}, update() {} },
  });
  sim.demoDirector = new DemoFlightDirector(sim);
  assert.notEqual(sim.demoDirector.start('incheon', 'crosswind-landing'), false);

  for (let s = 1; s <= 150; s++) {
    for (let i = 0; i < 120; i++) stepPhysics(sim);
    if (sim.isCrashed || !sim.demoDirector.isActive) break;
  }

  const sc = sim.demoDirector.getActiveScenario();
  assert.equal(Boolean(sim.isCrashed), false, `unexpected crash: ${sim.crashResult?.type}`);
  assert.equal(Boolean(sim.landingIncident), false, 'unexpected landing incident');
  assert.equal(sc.result.status, 'completed', `expected completed, got ${sc.result.status} (${sc.result.reason})`);
  assert.equal(sc.result.touchdown, true);
  assert.ok(sc.result.touchdownAlong > 0 && sc.result.touchdownAlong < 1000, `tdAlong=${sc.result.touchdownAlong}`);
  assert.ok(Math.abs(sc.result.touchdownCross) < 30, `B738 must touch down on the 60 m runway, got cross=${sc.result.touchdownCross}`);
  assert.equal(sim.gear.contacts[0].damageState, 'normal', 'nose gear must not be damaged on touchdown');
  assert.equal(sim.gear.contacts[1].damageState, 'normal', 'mainLeft must not be damaged on touchdown');
  assert.equal(sim.gear.contacts[2].damageState, 'normal', 'mainRight must not be damaged on touchdown');
});

test('B738 stays on runway across mid/light fuel loads without excursion or gear collapse', () => {
  const a = INCHEON_AIRFIELD.approach;
  const h = (a.headingDeg * Math.PI) / 180;
  const fx = Math.sin(h);
  const fz = -Math.cos(h);
  const rx = -fz;
  const rz = fx;
  const ground = INCHEON_AIRFIELD.elevationM;
  const coords = (x, z) => ({
    along: (x - a.threshold.x) * fx + (z - a.threshold.z) * fz,
    cross: (x - a.threshold.x) * rx + (z - a.threshold.z) * rz,
  });
  const terrain = { getHeight: () => ground, getNormal: () => ({ x: 0, y: 1, z: 0 }), isLoaded: true };
  const airport = {
    elevation: ground,
    runwayLength: 3750,
    isOnRunway: (x, z) => { const c = coords(x, z); return c.along >= 0 && c.along <= 3750 && Math.abs(c.cross) <= 30; },
    isRunwaySafetyArea: (x, z) => { const c = coords(x, z); return c.along >= -60 && c.along <= 3810 && Math.abs(c.cross) <= 75; },
  };
  for (const fuelKg of [1500, 5000, 10000]) {
    const sim = createHeadlessSimulation({ aircraftId: 'B738', airportId: 'incheon', terrain, airport });
    Object.assign(sim.cameraSystem, { setMode() {}, resetDroneOrbit() {}, resetLook() {} });
    Object.assign(sim, {
      sky: { setTimeOfDay() {}, getSunDirection: () => ({}) },
      water: { setSunDirection() {}, waterLevel: 0 },
      cockpitInteriorStatus: () => 'ready',
      flightWarnings: new FlightWarnings('B738'),
      tireSmokeSystem: { emitSmokeBurst() {}, spawnTouchdownSmoke() {}, update() {} },
    });
    sim.demoDirector = new DemoFlightDirector(sim);
    assert.notEqual(sim.demoDirector.start('incheon', 'crosswind-landing'), false);
    sim.engines.fuelKg = fuelKg;
    for (let s = 1; s <= 150; s++) {
      for (let i = 0; i < 120; i++) stepPhysics(sim);
      if (sim.isCrashed || !sim.demoDirector.isActive) break;
    }
    const sc = sim.demoDirector.getActiveScenario();
    const stop = coords(sim.position.x, sim.position.z);
    assert.equal(Boolean(sim.isCrashed), false, `fuel=${fuelKg} crashed: ${sim.crashResult?.type}`);
    assert.equal(Boolean(sim.landingIncident), false, `fuel=${fuelKg} landingIncident`);
    assert.equal(sc.result.status, 'completed', `fuel=${fuelKg} status=${sc.result.status}`);
    assert.ok(Math.abs(sc.result.touchdownCross) < 30, `fuel=${fuelKg} tdCross=${sc.result.touchdownCross}`);
    assert.ok(Math.abs(stop.cross) < 30, `fuel=${fuelKg} stopCross=${stop.cross}`);
    assert.deepEqual(sim.gear.contacts.map(c => c.damageState), ['normal', 'normal', 'normal'], `fuel=${fuelKg} gear`);
  }
});

test('F16 approaches without PIO or tailstrike and touches down in the touchdown zone without crashing', () => {
  const ground = INCHEON_AIRFIELD.elevationM;
  const terrain = { getHeight: () => ground, getNormal: () => ({ x: 0, y: 1, z: 0 }), isLoaded: true };
  const airport = { elevation: ground, runwayLength: 3750, isOnRunway: () => true, isRunwaySafetyArea: () => true };
  const sim = createHeadlessSimulation({ aircraftId: 'F16', airportId: 'incheon', terrain, airport });
  Object.assign(sim.cameraSystem, { setMode() {}, resetDroneOrbit() {}, resetLook() {} });
  Object.assign(sim, {
    sky: { setTimeOfDay() {}, getSunDirection: () => ({}) },
    water: { setSunDirection() {}, waterLevel: 0 },
    cockpitInteriorStatus: () => 'ready',
    flightWarnings: new FlightWarnings('F16'),
  });
  sim.demoDirector = new DemoFlightDirector(sim);
  assert.notEqual(sim.demoDirector.start('incheon', 'crosswind-landing'), false);

  for (let s = 1; s <= 120; s++) {
    for (let i = 0; i < 120; i++) stepPhysics(sim);
    if (!sim.demoDirector.isActive) break;
  }

  const sc = sim.demoDirector.getActiveScenario();
  assert.equal(Boolean(sim.isCrashed), false, `unexpected crash: ${sim.crashResult?.type}`);
  assert.equal(Boolean(sim.landingIncident), false, 'unexpected landing incident');
  assert.equal(sc.result.status, 'completed', `expected completed, got ${sc.result.status} (${sc.result.reason})`);
  assert.equal(sc.result.touchdown, true, 'F16 must reach main-gear touchdown');
  assert.ok(sc.result.touchdownAlong > 100 && sc.result.touchdownAlong < 1000, `tdAlong=${sc.result.touchdownAlong}`);
  assert.ok(Math.abs(sc.result.touchdownCross) < 30, `F16 must touch down on the 60 m runway, got cross=${sc.result.touchdownCross}`);
  assert.equal(sim.gear.contacts[0].damageState, 'normal', 'nose gear must not be damaged on touchdown');
  assert.equal(sim.gear.contacts[1].damageState, 'normal', 'mainLeft must not collapse on touchdown');
  assert.equal(sim.gear.contacts[2].damageState, 'normal', 'mainRight must not collapse on touchdown');
  assert.deepEqual(sim.telemetry.bodyContacts, [], 'F16 must not contact body on touchdown or rollout');
});

test('restarting crosswind demo after a crash clears stale crash, contact, and brake state', () => {
  const sim = createMockSim('B738');
  let clearedCrash = 0;
  let resetContacts = 0;
  let resetAutopilot = 0;
  let resetWarnings = 0;
  sim.clearCrashState = () => {
    clearedCrash += 1;
    sim.isCrashed = false;
    sim.crashResult = null;
  };
  sim.gear.resetContacts = () => { resetContacts += 1; };
  sim.autopilot = { reset() { resetAutopilot += 1; } };
  sim.flightWarnings = { reset() { resetWarnings += 1; } };
  sim.isCrashed = true;
  sim.crashResult = { type: 'TERRAIN', part: 'Right engine', impactSpeedKnots: 94 };
  sim.lastOnGround = true;
  sim.hasTouchedDownThisFlight = true;
  sim.bodyContactStarted = true;
  sim.bodyContactNotices = new Set(['right-engine']);
  sim.landingIncident = true;
  sim.landingStopped = true;
  sim.landingRestTime = 3;
  sim.aero.separation = 0.8;
  sim.controls.brakes = 1;
  sim.controls.parkingBrake = true;

  const director = new DemoFlightDirector(sim);
  director.activeDemoAircraft = 'B738';
  director.activeDemoAirport = 'incheon';
  director.profile = 'crosswind-landing';
  director.setStage(stages.INTERCEPT);

  assert.equal(clearedCrash, 1);
  assert.equal(sim.isCrashed, false);
  assert.equal(sim.crashResult, null);
  assert.equal(resetContacts, 1);
  assert.equal(resetAutopilot, 1);
  assert.equal(resetWarnings, 1);
  assert.equal(sim.lastOnGround, false);
  assert.equal(sim.hasTouchedDownThisFlight, false);
  assert.equal(sim.bodyContactStarted, false);
  assert.equal(sim.bodyContactNotices.size, 0);
  assert.equal(sim.landingIncident, false);
  assert.equal(sim.landingStopped, false);
  assert.equal(sim.landingRestTime, 0);
  assert.equal(sim.aero.separation, 0);
  assert.equal(sim.controls.parkingBrake, false);
  assert.equal(sim.controls.brakes, 0);
  assert.equal(sim.gear.brakes, 0);
});

test('starting a new demo restores canonical aircraft mass after a Lukla 43t override', () => {
  const sim = createHeadlessSimulation('B738');
  sim.activeAirport = 'incheon';
  sim.cameraSystem = { setMode() {} };
  const defaultMass = sim.aero.mass;
  assert.ok(defaultMass > 60000, `expected default B738 mass > 60t, got ${defaultMass}`);

  // Reproduce LuklaCircuitScenario's direct sim.aero.loadConfig mutation to 43t.
  const cfg = sim.currentAircraftConfig;
  sim.aero.loadConfig({
    ...cfg,
    massDistribution: { ...cfg.massDistribution, initialFuelKg: 1587, initialPayloadKg: 0 },
    massProperties: { ...cfg.massProperties, currentMassKg: 43000 },
  });
  assert.ok(Math.abs(sim.aero.mass - 43000) < 10, `expected leaked 43t mass, got ${sim.aero.mass}`);

  // refuel() alone resets to the leaked MassProperties instance (still 43t).
  sim.engines.refuel(sim.aero);
  assert.ok(Math.abs(sim.aero.mass - 43000) < 10, `expected refuel to preserve leaked 43t mass, got ${sim.aero.mass}`);

  const director = new DemoFlightDirector(sim);
  director.start('incheon', 'crosswind-landing');

  assert.ok(
    Math.abs(sim.aero.mass - defaultMass) < 10,
    `expected demo start to restore canonical mass ${defaultMass}, got ${sim.aero.mass}`,
  );
  director.stop();
});
