import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HelicopterPhysics } from '../src/physics/HelicopterPhysics.js';
import { JamsilHeliJHookScenario, JHOOK_GEOMETRY } from '../src/director/scenarios/JamsilHeliJHookScenario.js';
import {
  HelicopterManeuverPilot,
  DEFAULT_SKILLED_HELI_LIMITS,
} from '../src/pilot/HelicopterManeuverPilot.js';
import { demoProfiles } from '../src/director/demoProfiles.js';
import { bundledDemoDefinition } from '../src/director/scenarios/bundledDemoDefinitions.js';

function quatToEulerYXZ(q) {
  const [x, y, z, w] = q;
  const sinp = Math.max(-1, Math.min(1, 2 * (w * x - y * z)));
  return {
    pitch: Math.asin(sinp),
    yaw: Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y)),
    roll: Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z)),
  };
}

describe('JamsilHeliJHookScenario (true continuous MD 500 J-hook landing)', () => {
  it('registers jamsil-jhook demo profile and definition for MD500', () => {
    const profiles = demoProfiles('MD500', 'incheon');
    assert.ok(profiles.some(p => p.id === 'jamsil-jhook'));
    const def = bundledDemoDefinition('MD500', 'incheon', 'jamsil-jhook');
    assert.ok(def, 'expected bundled demo definition for jamsil-jhook');
    assert.equal(def.Scenario, JamsilHeliJHookScenario);
    assert.equal(def.opening, 'INBOUND');
  });

  it('flies a single continuous banked J-hook into a soft level touchdown in under 32s', () => {
    const heli = new HelicopterPhysics();
    heli.yawAssist = false; // Zero omniscient pedal trim assist
    const r = JHOOK_GEOMETRY.radiusM;
    heli.reset({
      x: 2 * r,
      y: JHOOK_GEOMETRY.inboundStartAglM,
      z: JHOOK_GEOMETRY.inboundStartOffsetZM,
      headingRad: 0,
      engineOn: true,
    });
    heli.velocity = [0, 0, -JHOOK_GEOMETRY.inboundSpeedMps];

    const scenario = new JamsilHeliJHookScenario();
    scenario.start(0, 0, 0);

    const seenStages = new Set();
    let maxInboundSpeed = 0;
    let maxLeftBankDeg = 0;
    let maxFlarePitchDeg = 0;
    let touchdownVsi = 0;
    let touchdownDist = Infinity;
    let durationS = 0;
    const dt = 0.02;

    for (let step = 0; step < 2500; step++) {
      const tel = heli.getTelemetry();
      const ctrl = scenario.update(tel, dt);
      const prevOnGround = tel.onGround;
      const prevVsi = tel.vsi;
      heli.step(dt, ctrl, () => 0);
      const post = heli.getTelemetry();
      const { pitch, roll } = quatToEulerYXZ(post.quaternion);
      const deg = 180 / Math.PI;

      seenStages.add(scenario.stage);
      if (scenario.stage === 'INBOUND') {
        maxInboundSpeed = Math.max(maxInboundSpeed, post.ias);
      }
      if (scenario.stage === 'JHOOK_TURN') {
        maxLeftBankDeg = Math.max(maxLeftBankDeg, roll * deg);
        maxFlarePitchDeg = Math.max(maxFlarePitchDeg, pitch * deg);
      }
      if (!prevOnGround && post.onGround && scenario.stage === 'LANDING') {
        touchdownVsi = prevVsi;
        touchdownDist = Math.hypot(post.position[0], post.position[2]);
      }
      durationS = (step + 1) * dt;
      if (scenario.completed) break;
    }

    assert.ok(seenStages.has('INBOUND'), 'expected INBOUND stage');
    assert.ok(seenStages.has('JHOOK_TURN'), 'expected JHOOK_TURN stage');
    assert.ok(seenStages.has('LANDING'), 'expected LANDING stage');

    assert.equal(scenario.completed, true, `expected completion, ended at stage=${scenario.stage} t=${durationS.toFixed(1)}s`);
    assert.ok(durationS < 32, `expected brief J-hook (<32 s), got ${durationS.toFixed(1)} s`);
    assert.ok(maxInboundSpeed > 24, `expected fast inbound run (>24 m/s), got ${maxInboundSpeed.toFixed(1)} m/s`);
    assert.ok(maxLeftBankDeg > 30, `expected steep left J-hook bank (>30 deg), got ${maxLeftBankDeg.toFixed(1)} deg`);
    assert.ok(maxFlarePitchDeg > 12, `expected aggressive nose-up flare (>12 deg), got ${maxFlarePitchDeg.toFixed(1)} deg`);
    assert.ok(touchdownDist < 10, `expected landing on pad (<10 m), got ${touchdownDist.toFixed(1)} m`);
    assert.ok(touchdownVsi > -3.0, `expected soft skid touchdown (>-3.0 m/s), got ${touchdownVsi.toFixed(2)} m/s`);
  });

  it('enforces HumanPilotLoop reaction latency and physical slew limits without oracle hoverCollectiveEst', () => {
    const pilot = new HelicopterManeuverPilot();
    const obsA = {
      position: [0, 20, 0],
      velocity: [0, 0, 0],
      quaternion: [0, 0, 0, 1],
      angularVelocity: [0, 0, 0],
      agl: 20,
      onGround: false,
      torquePct: 50,
      visibleObstacles: [],
    };
    const obsB = { ...obsA, position: [0, 20, 100] };
    const target = { x: 0, z: 0, altM: 20, speedMps: 20, maxTiltDeg: 30 };
    const dt = 0.02;

    const c0 = pilot.computeControls(obsA, target, dt);
    assert.ok(Math.abs(c0.elevator) <= DEFAULT_SKILLED_HELI_LIMITS.maxCyclicRate * dt + 1e-9);
    assert.ok(Math.abs(c0.collective - 0.1) <= DEFAULT_SKILLED_HELI_LIMITS.maxCollectiveRate * dt + 1e-9);

    const cDelayed = pilot.computeControls(obsB, target, dt);
    assert.ok(Math.abs(cDelayed.elevator) <= DEFAULT_SKILLED_HELI_LIMITS.maxCyclicRate * dt * 2 + 1e-9);

    let cLate = cDelayed;
    for (let i = 0; i < 12; i++) {
      cLate = pilot.computeControls(obsB, target, dt);
    }
    assert.ok(cLate.elevator < -0.05, `expected delayed forward cyclic after reaction lag, got ${cLate.elevator}`);
  });

  it('implements enterStage(INBOUND) and disables yawAssist on director startup', () => {
    const sim = {
      position: { x: 10, y: 1.4, z: -20, set() {} },
      linearVelocity: { set() {} },
      quaternion: { set() {} },
      angularVelocity: { set() {} },
      telemetry: { agl: 0 },
      helicopterPhysics: new HelicopterPhysics(),
    };
    sim.helicopterPhysics.yawAssist = true;
    const scenario = new JamsilHeliJHookScenario({ sim, updateBanner() {} });
    scenario.enterStage(JamsilHeliJHookScenario.STAGES.INBOUND);
    assert.equal(scenario.stage, 'INBOUND');
    assert.equal(sim.helicopterPhysics.yawAssist, false);
  });
});
