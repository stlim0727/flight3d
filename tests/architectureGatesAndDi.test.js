import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  isHelicopterAircraft,
  stepHelicopterDynamics,
  syncHelicopterSpawn,
} from '../src/core/helicopterDynamicsAdapter.js';
import {
  CINEMATIC_SHOTS,
  CINEMATIC_SHOT_HANDLERS,
  frameDualSubjectFlyby,
} from '../src/cameras/cinematicShotHandlers.js';
import { compareWithBaseline } from '../scripts/check-arch-metrics.mjs';

function createStubHeliSim(overrides = {}) {
  const crashCalls = [];
  const visualCalls = [];
  const hoverMarks = [];
  return {
    currentAircraftId: 'UH60_CUSTOM',
    currentAircraftConfig: { isHelicopter: true },
    isCrashed: false,
    position: new THREE.Vector3(0, 12, 0),
    linearVelocity: new THREE.Vector3(0, 0, -20),
    quaternion: new THREE.Quaternion(),
    angularVelocity: new THREE.Vector3(),
    aircraft: {
      group: {
        position: new THREE.Vector3(),
        quaternion: new THREE.Quaternion(),
      },
      triggerCrashVisuals(payload) {
        visualCalls.push(payload);
      },
    },
    controls: {
      throttle: 0.55,
      elevator: 0.1,
      aileron: -0.05,
      rudder: 0.02,
      update() {},
    },
    telemetry: { iasKnots: 40 },
    touchControls: {
      setHoverReferenceMark(val) {
        hoverMarks.push(val);
      },
    },
    triggerCrash(info, vel) {
      crashCalls.push({ info, vel: vel.clone() });
    },
    _crashCalls: crashCalls,
    _visualCalls: visualCalls,
    _hoverMarks: hoverMarks,
    ...overrides,
  };
}

function createFakeHeliPhysics() {
  return {
    position: [0, 12, 0],
    velocity: [0, 0, -20],
    specs: { massKg: 1360, skidBottomY: -1.35, rotorRadiusM: 4.0, rotorMastHeightM: 1.15, tailRotorArmM: 4.7 },
    engineOn: true,
    rotorOmega: 50,
    torquePct: 45,
    step(_dt, controls) {
      this.lastControls = controls;
      return {
        position: [1, 12.5, -20],
        velocity: [0, 0.5, -20],
        quaternion: [0, 0, 0, 1],
        angularVelocity: [0, 0, 0],
        ias: 20,
        vsi: 0.5,
        agl: 11.15,
        onGround: false,
        thrustN: 1360 * 9.80665,
        mainRotorAngle: 1.2,
        tailRotorAngle: 2.4,
        rotorRpmPct: 100,
        torquePct: 48,
        groundEffect: 1.02,
        hoverCollectiveEst: 0.52,
        engineOn: true,
      };
    },
  };
}

describe('helicopterDynamicsAdapter (OCP/DIP)', () => {
  it('detects built-in MD500 and arbitrary addon helicopters by capability', () => {
    assert.equal(isHelicopterAircraft('MD500'), true);
    assert.equal(isHelicopterAircraft('B738'), false);
    assert.equal(isHelicopterAircraft('F16'), false);
    assert.equal(isHelicopterAircraft('CUSTOM_CHOPPER', { controls: { type: 'helicopter' } }), true);
    assert.equal(isHelicopterAircraft('CUSTOM_TURBO', { audio: { engineType: 'turboshaft' } }), true);
    assert.equal(isHelicopterAircraft('CUSTOM_JET', { controls: { type: 'fixed-wing' } }), false);
  });

  it('steps active helicopter telemetry and clears fixed-wing stale fields via injected physics', () => {
    const heli = createFakeHeliPhysics();
    const sim = createStubHeliSim({
      helicopterPhysics: heli,
      telemetry: { iasKnots: 40, flapDegree: 30, apEngaged: true, isStalled: true },
    });

    stepHelicopterDynamics(sim, 0.016, { getGroundHeight: () => 0 }, {
      detectRotorStrike: () => null,
      applySpawnState: () => {},
    });

    assert.equal(sim.position.z, -20);
    assert.equal(sim.telemetry.rotorRpmPct, 100);
    assert.equal(sim.telemetry.flapDegree, 0);
    assert.equal(sim.telemetry.apEngaged, false);
    assert.equal(sim.telemetry.isStalled, false);
    assert.deepEqual(sim._hoverMarks, [0.52]);
    assert.equal(sim._crashCalls.length, 0);
  });

  it('handles crashed unpowered settling without calling fixed-wing or crash triggers', () => {
    const heli = createFakeHeliPhysics();
    const sim = createStubHeliSim({ isCrashed: true, helicopterPhysics: heli });

    stepHelicopterDynamics(sim, 0.016, { getGroundHeight: () => 0 });

    assert.equal(heli.engineOn, false);
    assert.equal(heli.rotorOmega, 0);
    assert.equal(sim.telemetry.rotorRpmPct, 0);
    assert.equal(sim.telemetry.engineOn, false);
    assert.deepEqual(heli.lastControls, { collective: 0, elevator: 0, aileron: 0, rudder: 0 });
  });

  it('dispatches rotor strike crash for severe tail-rotor impact', () => {
    const heli = createFakeHeliPhysics();
    const sim = createStubHeliSim({ helicopterPhysics: heli });

    stepHelicopterDynamics(sim, 0.016, { getGroundHeight: () => 0 }, {
      detectRotorStrike: () => ({
        reason: 'tail-rotor-strike',
        type: 'ROTOR_STRIKE',
        tiltDeg: 55,
        point: { x: 1, y: 0, z: -20 },
        normal: { x: 0, y: 1, z: 0 },
      }),
      applySpawnState: () => {},
    });

    assert.equal(sim._crashCalls.length, 1);
    assert.equal(sim._crashCalls[0].info.reason, 'tail-rotor-strike');
    assert.equal(sim._crashCalls[0].info.message, 'Tail rotor ground strike');
    assert.equal(sim._visualCalls.length, 1);
    assert.equal(heli.engineOn, false);
  });

  it('survives grazing tail-rotor strike, disables anti-torque, and triggers partial damage once', () => {
    const tailDamageCalls = [];
    const heli = createFakeHeliPhysics();
    heli.angularVelocity = [0, 0, 0];
    heli.yawAssist = true;
    const sim = createStubHeliSim({ helicopterPhysics: heli });
    sim.aircraft.triggerTailRotorDamage = (payload) => tailDamageCalls.push(payload);

    const grazingStrike = {
      reason: 'tail-rotor-strike',
      type: 'ROTOR_STRIKE',
      tiltDeg: 14,
      point: { x: 0, y: 0, z: -15 },
      normal: { x: 0, y: 1, z: 0 },
    };

    stepHelicopterDynamics(sim, 0.016, { getGroundHeight: () => 0 }, {
      detectRotorStrike: () => grazingStrike,
      applySpawnState: () => {},
    });
    const yAfterFirst = sim.position.y;
    const pitchRateAfterFirst = sim.angularVelocity.x;

    stepHelicopterDynamics(sim, 0.016, { getGroundHeight: () => 0 }, {
      detectRotorStrike: () => grazingStrike,
      applySpawnState: () => {},
    });

    assert.equal(sim._crashCalls.length, 0);
    assert.equal(sim._visualCalls.length, 0);
    assert.equal(heli.engineOn, true);
    assert.equal(heli.tailRotorFailed, true);
    assert.equal(heli.yawAssist, false);
    assert.equal(sim.telemetry.tailRotorFailed, true);
    assert.equal(tailDamageCalls.length, 1);
    assert.ok(heli.position[1] > 12, `expected tail-stinger bounce lift, got y=${heli.position[1]}`);
    assert.ok(pitchRateAfterFirst < 0, `expected nose-level pitch nudge, got ${pitchRateAfterFirst}`);
  });

  it('forwards specificForceG, groundLoadG, touchdownSinkRate, and surface state to telemetry', () => {
    const heli = createFakeHeliPhysics();
    let seenSurface = null;
    const origStep = heli.step.bind(heli);
    heli.step = (dt, inputs, gh, surfaceAt) => {
      seenSurface = surfaceAt ? surfaceAt(10, 20) : null;
      return {
        ...origStep(dt, inputs, gh),
        onGround: true,
        specificForceG: 3.4,
        groundLoadG: 3.8,
        touchdownSinkRate: 2.6,
        skidSnagIntensity: 0.72,
        surfaceOnRunway: false,
      };
    };
    const sim = createStubHeliSim({ helicopterPhysics: heli });

    stepHelicopterDynamics(sim, 0.016, { getGroundHeight: () => 0 }, {
      isOnRunway: () => false,
      detectRotorStrike: () => null,
      applySpawnState: () => {},
    });

    assert.equal(seenSurface, false);
    assert.equal(sim.telemetry.gForce, 3.4);
    assert.equal(sim.telemetry.groundLoadG, 3.8);
    assert.equal(sim.telemetry.touchdownSinkRate, 2.6);
    assert.equal(sim.telemetry.skidSnagIntensity, 0.72);
    assert.equal(sim.telemetry.surfaceOnRunway, false);
  });

  it('dispatches hard-landing crash when sink rate exceeds structural limit', () => {
    const heli = createFakeHeliPhysics();
    const sim = createStubHeliSim({ helicopterPhysics: heli });

    stepHelicopterDynamics(sim, 0.016, { getGroundHeight: () => 0 }, {
      detectRotorStrike: () => null,
      evaluateHelicopterHardLanding: () => ({ severity: 'crash', sinkRate: 6.4 }),
      applySpawnState: () => {},
    });

    assert.equal(sim._crashCalls.length, 1);
    assert.equal(sim._crashCalls[0].info.reason, 'hard-landing');
    assert.equal(sim._crashCalls[0].info.message, 'Hard landing / skid collapse');
    assert.equal(sim._crashCalls[0].info.stage, 2);
    assert.equal(sim._crashCalls[0].info.allowIgnition, false);
  });

  it('syncHelicopterSpawn delegates only for helicopter aircraft with active physics', () => {
    let called = 0;
    const heliSim = createStubHeliSim({ helicopterPhysics: createFakeHeliPhysics() });
    const jetSim = createStubHeliSim({
      currentAircraftId: 'F16',
      currentAircraftConfig: { controls: { type: 'fixed-wing' } },
      helicopterPhysics: createFakeHeliPhysics(),
    });

    assert.equal(syncHelicopterSpawn(heliSim, { isGroundHint: true }, { applySpawnState: () => { called += 1; } }), true);
    assert.equal(syncHelicopterSpawn(jetSim, { isGroundHint: true }, { applySpawnState: () => { called += 1; } }), false);
    assert.equal(called, 1);
  });
});

describe('cinematicShotHandlers strategy dispatch & framing', () => {
  it('registers a handler for every declared CINEMATIC_SHOTS entry', () => {
    for (const [key, shotId] of Object.entries(CINEMATIC_SHOTS)) {
      assert.equal(
        typeof CINEMATIC_SHOT_HANDLERS[shotId],
        'function',
        `Missing shot handler for CINEMATIC_SHOTS.${key} (${shotId})`,
      );
    }
  });

  it('frameDualSubjectFlyby bounds both foreground and background subjects without allocating', () => {
    const camPos = new THREE.Vector3(0, 100, 0);
    const primaryLook = new THREE.Vector3(0, 100, -100);
    const secondaryPos = new THREE.Vector3(40, 110, -250);
    const out = {
      targetLook: new THREE.Vector3(),
      targetFov: 50,
    };

    const dist = frameDualSubjectFlyby(camPos, primaryLook, secondaryPos, {
      weightNearDist: 45.0,
      maxWeight: 0.24,
      minDualFov: 42.0,
    }, out);

    assert.ok(Math.abs(dist - 100) < 1e-6);
    assert.ok(out.targetLook.x > 0, 'Target look should bias slightly toward secondary subject');
    assert.ok(out.targetFov >= 42.0 && out.targetFov <= 78.0);
  });
});

describe('check-arch-metrics baseline comparator', () => {
  it('detects regressions and improvements accurately', () => {
    const baseline = {
      thresholds: {
        fileSCCCount: 0,
        maxCyclomaticComplexity: 80,
        aircraftCmpOutsideConfig: 43,
      },
    };
    const result = compareWithBaseline({
      fileSCCCount: 1,
      maxCyclomaticComplexity: 70,
      aircraftCmpOutsideConfig: 43,
    }, baseline);

    assert.equal(result.regressions.length, 1);
    assert.equal(result.regressions[0].key, 'fileSCCCount');
    assert.equal(result.improvements.length, 1);
    assert.equal(result.improvements[0].key, 'maxCyclomaticComplexity');
  });
});
