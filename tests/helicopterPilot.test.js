import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HelicopterPhysics, MD500_SPECS } from '../src/physics/HelicopterPhysics.js';
import { JamsilHeliDemoScenario } from '../src/director/scenarios/JamsilHeliDemoScenario.js';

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
    assert.ok(maxAlt > 60, `expected climb above 60 m AGL during weave, got ${maxAlt.toFixed(1)} m`);
    assert.ok(maxSpeed > 22, `expected fast acrobatic weave (>22 m/s), got ${maxSpeed.toFixed(1)} m/s`);
    assert.equal(scenario.completed, true, `expected demo to land and complete, ended at stage=${scenario.stage} (wp ${scenario.index}/${scenario.waypoints.length - 1})`);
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
});
