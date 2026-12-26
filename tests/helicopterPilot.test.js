import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HelicopterPhysics, MD500_SPECS } from '../src/physics/HelicopterPhysics.js';
import { JamsilHeliDemoScenario } from '../src/director/scenarios/JamsilHeliDemoScenario.js';
import { HelicopterPilot, DEFAULT_HELI_PILOT_LIMITS } from '../src/pilot/HelicopterPilot.js';

describe('JamsilHeliDemoScenario flown purely by HelicopterPilot', () => {
  it('takes off from flat ground, weaves acrobatics, and lands using only 4-axis controls', () => {
    const heli = new HelicopterPhysics();
    heli.reset({ x: 0, y: -MD500_SPECS.skidBottomY, z: 0, engineOn: true });
    const scenario = new JamsilHeliDemoScenario();
    scenario.start(0, 0, 0);

    const seenStages = new Set();
    let maxAlt = 0;
    let maxSpeed = 0;
    const dt = 0.02; // 50 Hz closed-loop simulation

    for (let step = 0; step < 6500; step++) {
      const tel = heli.getTelemetry();
      const ctrl = scenario.update(tel, dt);
      heli.step(dt, ctrl, () => 0);

      seenStages.add(scenario.stage);
      maxAlt = Math.max(maxAlt, tel.agl);
      maxSpeed = Math.max(maxSpeed, tel.ias);

      if (scenario.completed) break;
    }

    assert.ok(seenStages.has('LIFTOFF'), 'expected LIFTOFF stage');
    assert.ok(seenStages.has('DEPARTURE'), 'expected DEPARTURE stage');
    assert.ok(seenStages.has('WEAVE'), 'expected acrobatic WEAVE stage');
    assert.ok(maxAlt > 40 && maxAlt < 75, `expected ultra-low weave altitude (40–75 m AGL), got ${maxAlt.toFixed(1)} m`);
    assert.ok(maxSpeed > 18, `expected fast acrobatic weave (>18 m/s), got ${maxSpeed.toFixed(1)} m/s`);
    assert.equal(scenario.completed, true, `expected demo to land and complete, ended at stage=${scenario.stage} (wp ${scenario.index}/${scenario.waypoints.length - 1})`);
  });

  it('weaves around 14 high-rise towers including a 555 m spire with zero rotor collisions', () => {
    const buildings = [
      { x: -160, z: -70, width: 32, depth: 32, height: 110, baseY: 0 },
      { x: -360, z: -60, width: 36, depth: 36, height: 150, baseY: 0 },
      { x: -610, z: -100, width: 48, depth: 48, height: 555, baseY: 0 },
      { x: -860, z: -110, width: 34, depth: 34, height: 130, baseY: 0 },
      { x: -240, z: -200, width: 40, depth: 40, height: 120, baseY: 0 },
      { x: -240, z: 10, width: 40, depth: 40, height: 100, baseY: 0 },
      { x: -480, z: -130, width: 42, depth: 42, height: 160, baseY: 0 },
      { x: -480, z: 90, width: 38, depth: 38, height: 130, baseY: 0 },
      { x: -740, z: -300, width: 45, depth: 45, height: 180, baseY: 0 },
      { x: -740, z: -70, width: 36, depth: 36, height: 140, baseY: 0 },
      { x: -980, z: -150, width: 42, depth: 42, height: 170, baseY: 0 },
      { x: -980, z: 90, width: 38, depth: 38, height: 110, baseY: 0 },
      { x: -520, z: 140, width: 36, depth: 36, height: 120, baseY: 0 },
      { x: -340, z: 120, width: 36, depth: 36, height: 105, baseY: 0 },
    ];
    const heli = new HelicopterPhysics();
    heli.yawAssist = true;
    heli.reset({ x: 0, y: -MD500_SPECS.skidBottomY, z: 0, engineOn: true });
    const scenario = new JamsilHeliDemoScenario({
      sim: { foliage: { buildingData: buildings }, helicopterPhysics: heli },
      updateBanner() {},
    });
    scenario.start(0, 0, 0);

    let hits = 0;
    const dt = 0.02;
    for (let i = 0; i < 15000; i++) {
      const tel = heli.getTelemetry();
      const ctrl = scenario.update(tel, dt);
      heli.step(dt, ctrl, () => 0);
      const [px, py, pz] = tel.position;
      for (const b of buildings) {
        if (py > b.height + 2) continue;
        const dx = Math.max(0, Math.abs(px - b.x) - b.width * 0.5);
        const dz = Math.max(0, Math.abs(pz - b.z) - b.depth * 0.5);
        if (Math.hypot(dx, dz) - MD500_SPECS.rotorRadiusM <= 0) hits++;
      }
      if (scenario.completed) break;
    }
    assert.equal(hits, 0, `expected zero rotor collisions, got ${hits}`);
    assert.equal(scenario.completed, true);
  });

  it('implements enterStage(LIFTOFF) required by DemoFlightDirector startup', () => {
    const scenario = new JamsilHeliDemoScenario({
      sim: { position: { x: 10, y: 1.4, z: -20 }, telemetry: { agl: 0 } },
      updateBanner() {},
    });
    scenario.enterStage(JamsilHeliDemoScenario.STAGES.LIFTOFF);
    assert.equal(scenario.stage, 'LIFTOFF');
    assert.ok(scenario.waypoints.length > 0);
  });

  it('enforces human reaction latency and stick slew-rate limits without hoverCollectiveEst', () => {
    const pilot = new HelicopterPilot();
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
    const obsB = { ...obsA, position: [0, 20, 120] };
    const target = { x: 0, z: 0, altM: 20, speedMps: 20, maxTiltDeg: 30 };
    const dt = 0.02;

    // First step: output is slew-limited from initial neutral/idle state
    const c0 = pilot.computeControls(obsA, target, dt);
    assert.ok(Math.abs(c0.elevator) <= DEFAULT_HELI_PILOT_LIMITS.maxCyclicRate * dt + 1e-9);
    assert.ok(Math.abs(c0.collective - 0.1) <= DEFAULT_HELI_PILOT_LIMITS.maxCollectiveRate * dt + 1e-9);

    // Feed obsB while inside latency window; pilot must still react to obsA
    const cDelayed = pilot.computeControls(obsB, target, dt);
    assert.ok(Math.abs(cDelayed.elevator) <= DEFAULT_HELI_PILOT_LIMITS.maxCyclicRate * dt * 2 + 1e-9);

    // Advance past latencySec so obsB takes effect
    let cLate = cDelayed;
    for (let i = 0; i < 12; i++) {
      cLate = pilot.computeControls(obsB, target, dt);
    }
    assert.ok(cLate.elevator < -0.05, `expected delayed forward cyclic after latency, got ${cLate.elevator}`);
  });

  it('climbs over low-rise rooftops when rising terrain sits below a fixed-MSL waypoint', () => {
    const pilot = new HelicopterPilot({ latencySec: 0 });
    // Mirror the real Jamsil crash geometry: ground rose to 44 m MSL, low-rise roofs sit at 53 m,
    // helicopter is at 54.4 m (10.4 m AGL) chasing a fixed 49 m MSL waypoint.
    const obs = {
      position: [-569.9, 54.4, -21.3],
      velocity: [-14.7, 0.2, 9.2],
      quaternion: [0, 0, 0, 1],
      angularVelocity: [0, 0, 0],
      agl: 10.4,
      onGround: false,
      torquePct: 55,
      visibleObstacles: [
        { x: -577, z: -14, width: 4, depth: 5, baseY: 44, height: 9 },
        { x: -587, z: -23, width: 16, depth: 17, baseY: 44, height: 9 },
      ],
    };
    const target = { x: -740, z: -190, altM: 49, speedMps: 28, maxTiltDeg: 38 };
    let cmd = null;
    for (let i = 0; i < 30; i++) {
      cmd = pilot.computeControls(obs, target, 0.02);
    }
    assert.ok(
      cmd.collective > pilot.hoverPrior + 0.08,
      `expected strong climb collective above low-rise roofs, got ${cmd.collective.toFixed(3)}`,
    );
  });
});
