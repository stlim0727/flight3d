import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HelicopterPhysics, MD500_SPECS } from '../src/physics/HelicopterPhysics.js';
import { JamsilHeliJHookScenario } from '../src/director/scenarios/JamsilHeliJHookScenario.js';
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

describe('JamsilHeliJHookScenario (unassisted skilled human-like MD 500 pilot)', () => {
  it('registers jamsil-jhook demo profile and definition for MD500', () => {
    const profiles = demoProfiles('MD500', 'incheon');
    assert.ok(profiles.some(p => p.id === 'jamsil-jhook'));
    const def = bundledDemoDefinition('MD500', 'incheon', 'jamsil-jhook');
    assert.ok(def, 'expected bundled demo definition for jamsil-jhook');
    assert.equal(def.Scenario, JamsilHeliJHookScenario);
  });

  it('flies compact J-hook sequence with yawAssist=false and lands softly under 60s', () => {
    const heli = new HelicopterPhysics();
    heli.yawAssist = false; // Zero omniscient pedal trim assist
    heli.reset({ x: 0, y: -MD500_SPECS.skidBottomY + 0.05, z: 0, headingRad: 0, engineOn: true });

    const scenario = new JamsilHeliJHookScenario();
    scenario.start(0, 0, 0);

    const seenStages = new Set();
    let maxDashSpeed = 0;
    let maxJHookBankDeg = 0;
    let maxFlarePitchDeg = 0;
    let touchdownVsi = 0;
    let touchdownDist = Infinity;
    let wasAirborne = false;
    let durationS = 0;
    const dt = 0.02;

    for (let step = 0; step < 3500; step++) {
      const tel = heli.getTelemetry();
      const ctrl = scenario.update(tel, dt);
      const prevOnGround = tel.onGround;
      const prevVsi = tel.vsi;
      heli.step(dt, ctrl, () => 0);
      const post = heli.getTelemetry();
      const { pitch, roll } = quatToEulerYXZ(post.quaternion);
      const deg = 180 / Math.PI;

      seenStages.add(scenario.stage);
      if (post.agl > 4) wasAirborne = true;
      if (scenario.stage === 'DASH') {
        maxDashSpeed = Math.max(maxDashSpeed, post.ias);
      }
      if (scenario.stage === 'JHOOK_TURN') {
        maxJHookBankDeg = Math.max(maxJHookBankDeg, Math.abs(roll * deg));
        maxFlarePitchDeg = Math.max(maxFlarePitchDeg, pitch * deg);
      }
      if (wasAirborne && !prevOnGround && post.onGround && scenario.stage === 'LANDING') {
        touchdownVsi = prevVsi;
        touchdownDist = Math.hypot(post.position[0], post.position[2]);
      }
      durationS = (step + 1) * dt;
      if (scenario.completed) break;
    }

    assert.ok(seenStages.has('LIFTOFF'), 'expected LIFTOFF stage');
    assert.ok(seenStages.has('PEDAL_TURN'), 'expected PEDAL_TURN stage');
    assert.ok(seenStages.has('DASH'), 'expected DASH stage');
    assert.ok(seenStages.has('JHOOK_TURN'), 'expected JHOOK_TURN stage');
    assert.ok(seenStages.has('LANDING'), 'expected LANDING stage');

    assert.equal(
      scenario.completed,
      true,
      `expected compact J-hook demo to complete, ended at stage=${scenario.stage} (wp ${scenario.index}/${scenario.waypoints.length - 1}) at t=${durationS.toFixed(1)}s`,
    );
    assert.ok(durationS < 60, `expected brief demo (<60 s), got ${durationS.toFixed(1)} s`);
    assert.ok(maxDashSpeed > 20, `expected fast ETL dash (>20 m/s), got ${maxDashSpeed.toFixed(1)} m/s`);
    assert.ok(maxJHookBankDeg > 20, `expected banked J-hook turn (>20 deg), got ${maxJHookBankDeg.toFixed(1)} deg`);
    assert.ok(maxFlarePitchDeg > 8, `expected nose-up flare (>8 deg), got ${maxFlarePitchDeg.toFixed(1)} deg`);
    assert.ok(touchdownDist < 15, `expected landing near pad (<15 m), got ${touchdownDist.toFixed(1)} m`);
    assert.ok(touchdownVsi > -3.5, `expected soft skid touchdown (>-3.5 m/s), got ${touchdownVsi.toFixed(2)} m/s`);
  });

  it('does not ping-pong sideways when surrounded by low-rise urban buildings', () => {
    const buildings = [];
    for (let angle = 0; angle < Math.PI * 2; angle += Math.PI / 6) {
      buildings.push({
        x: Math.cos(angle) * 55,
        z: Math.sin(angle) * 55,
        width: 18,
        depth: 18,
        height: 11,
        baseY: 0,
      });
    }
    const heli = new HelicopterPhysics();
    heli.yawAssist = false;
    heli.reset({ x: 0, y: -MD500_SPECS.skidBottomY + 0.05, z: 0, headingRad: 0, engineOn: true });
    const scenario = new JamsilHeliJHookScenario({
      sim: { foliage: { buildingData: buildings }, helicopterPhysics: heli },
      updateBanner() {},
    });
    scenario.start(0, 0, 0);
    const dt = 0.02;
    for (let step = 0; step < 3500; step++) {
      const tel = heli.getTelemetry();
      const ctrl = scenario.update(tel, dt);
      heli.step(dt, ctrl, () => 0);
      if (scenario.completed) break;
    }
    assert.equal(scenario.completed, true, `expected completion around low-rise buildings, ended at stage=${scenario.stage}`);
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

  it('implements enterStage(LIFTOFF) and disables yawAssist on director startup', () => {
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
    scenario.enterStage(JamsilHeliJHookScenario.STAGES.LIFTOFF);
    assert.equal(scenario.stage, 'LIFTOFF');
    assert.equal(sim.helicopterPhysics.yawAssist, false);
    assert.ok(scenario.waypoints.length > 0);
  });
});
