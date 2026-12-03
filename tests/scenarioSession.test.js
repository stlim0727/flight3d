import assert from 'node:assert/strict';
import test from 'node:test';
import { createAddonScenarioDriver } from '../src/addons/addonScenarioDriver.js';
import { PilotMissionAdapter } from '../src/arena/PilotMissionAdapter.js';
import { ScenarioSession } from '../src/core/ScenarioSession.js';
import { FLOW } from '../src/ui/GameFlowController.js';
import { SimulatorClass } from './helpers/simulatorClass.js';

test('demo and add-on drivers exchange ownership and update on their own clocks', () => {
  const sim = Object.create(SimulatorClass.prototype);
  const log = [];
  sim.scenarioSession = new ScenarioSession();
  sim.currentAircraftId = 'C172';
  sim.gameFlow = { state: FLOW.FLIGHT };
  sim.demoDirector = {};
  sim.flightUi = { setPanels: (owner, panels) => log.push([owner, Boolean(panels)]) };
  sim.addonScenarioDriver = createAddonScenarioDriver(sim);

  let demoSession;
  const demo = {
    phase: 'before-physics',
    start: session => { demoSession = session; },
    update: dt => log.push(['demo-tick', dt]),
    stop: () => log.push(['demo-stop']),
  };
  const scenario = {
    id: 'test-scenario', title: 'Test flight', flightUi: [],
    objectives: [{ id: 'survive', type: 'survive', durationSec: 2 }],
  };

  sim.scenarioSession.start(demo);
  sim.updateAddonScenario(1);
  sim.scenarioSession.update('before-physics', 1 / 120);
  sim.startAddonScenario(scenario);
  assert.equal(sim.scenarioSession.isCurrent(demoSession), false);
  assert.equal(sim.scenarioSession.stop(demo), false);
  sim.scenarioSession.update('before-physics', 1 / 120);
  sim.updateAddonScenario(1);
  assert.equal(sim.addonScenarioRunner.active, true);
  sim.updateAddonScenario(1);
  assert.equal(sim.addonScenarioRunner.status, 'completed');

  sim.scenarioSession.start(demo);
  assert.equal(sim.addonScenarioRunner.scenario, null);
  assert.deepEqual(log.filter(([event]) => event !== 'mission-banner'), [
    ['demo-tick', 1 / 120], ['demo-stop'], ['addon-scenario', true], ['addon-scenario', false],
  ]);
});

test('a failed scenario start releases its resources and leaves the session reusable', () => {
  const session = new ScenarioSession();
  const calls = [];
  const failing = {
    phase: 'before-physics',
    start() { throw new Error('start failed'); },
    update() { assert.fail('failed scenario was updated'); },
    stop() { calls.push('released'); },
  };
  assert.throws(() => session.start(failing), /start failed/);
  assert.equal(session.stop(failing), false);
  session.update('before-physics', 1);
  assert.deepEqual(calls, ['released']);
  assert.equal(session.start({ ...failing, start: () => 'started' }), 'started');
});

test('a scored built-in mission stops pending scenario scripts and blocks new ones', async () => {
  const sim = Object.create(SimulatorClass.prototype);
  sim.scenarioSession = new ScenarioSession();
  sim.demoDirector = { stop() {} };
  const airportPreparation = new Error('airport preparation reached');
  sim.setAirport = () => { throw airportPreparation; };
  sim.pilotArena = { active: true };
  sim.pilotMissionAdapter = new PilotMissionAdapter(sim);
  const loads = [];
  let opened = 0;
  sim.addonScenarioDriver = createAddonScenarioDriver(sim, {
    async loadScript(_descriptor, { signal }) {
      loads.push(signal);
      return { create() { opened++; } };
    },
  });
  const scenario = {
    id: 'test-scenario',
    scripts: [{ id: 'test-script', capabilities: [] }],
    objectives: [{ id: 'survive', type: 'survive', durationSec: 2 }],
  };

  sim.startAddonScenario(scenario);
  assert.equal(loads.length, 1);
  await assert.rejects(sim.pilotMissionAdapter.prepare({ missionId: 'takeoff-basic-v1' }), airportPreparation);
  assert.equal(loads[0].aborted, true);
  assert.equal(opened, 0);
  assert.equal(sim.rankedMode, true);
  sim.startAddonScenario(scenario);
  assert.equal(loads.length, 1);
  sim.pilotArena.active = false;
  assert.equal(sim.rankedMode, false);
  sim.startAddonScenario(scenario);
  assert.equal(loads.length, 2);
  sim.stopAddonScenario();
});
