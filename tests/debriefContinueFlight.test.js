import test from 'node:test';
import assert from 'node:assert/strict';
import { SimulatorClass } from './helpers/simulatorClass.js';
import { GameFlowController, FLOW } from '../src/ui/GameFlowController.js';

function debriefedSimulator() {
  const sim = Object.create(SimulatorClass.prototype);
  const flow = new GameFlowController({ isDemoActive: () => false, isDemoWaiting: () => false });
  flow.enterFlight();
  assert.equal(flow.endFlight(), true);
  Object.assign(sim, {
    gameFlow: flow,
    isCrashed: false,
    waterDitching: { submerged: false },
    demoDirector: { isActive: false, stops: 0, args: null, stop(...args) { this.stops += 1; this.args = args; } },
    flightRecorder: { active: false, metadata: null, start(metadata) { this.active = true; this.metadata = metadata; } },
    replayRecorder: { active: false, metadata: null, start(metadata) { this.active = true; this.metadata = metadata; } },
    debriefReport: { reason: 'manual' },
    debriefReplay: { durationSec: 3 },
    crashDebriefRemaining: 2,
    activeAirport: 'coastal',
    currentAircraftId: 'C172',
    lastPresetType: 'runway',
    lobby: { demoProfile: 'classic' },
    sky: { timeOfDay: 9 },
    deviceTimeOfDay: false,
    activeMapPlace: null,
  });
  return sim;
}

test('continuing from a debrief resumes live flight and starts a fresh sortie record', () => {
  const sim = debriefedSimulator();
  assert.equal(sim.continueDebriefFlight(), true);
  assert.equal(sim.gameFlow.state, FLOW.FLIGHT);
  assert.equal(sim.gameFlow.blocksFlightInput(), false);
  assert.equal(sim.gameFlow.isPhysicsFrozen(), false);
  assert.deepEqual(sim.demoDirector.args, [null, false, { preserveThrottle: true }]);
  assert.equal(sim.flightRecorder.active, true);
  assert.deepEqual(sim.flightRecorder.metadata, {
    airport: 'coastal', aircraft: 'C172', scenario: 'runway', demoProfile: 'classic',
    timeOfDay: 9, deviceTime: false,
  });
  assert.equal(sim.replayRecorder.active, true);
  assert.equal(sim.debriefReport, null);
  assert.equal(sim.debriefReplay, null);
  assert.equal(sim.crashDebriefRemaining, null);
  assert.equal(sim.continueDebriefFlight(), false, 'a live flight has no debrief to continue from');
});

test('continuing a carrier trap keeps the deck surface supporting the aircraft', () => {
  const sim = debriefedSimulator();
  const provider = { kind: 'addon-flight-deck', dispose() { provider.disposed = true; } };
  sim._carrierTrapResult = { status: 'succeeded' };
  sim._scenarioDeckProvider = provider;
  sim.terrainProviderOverride = provider;
  sim.addonVessels = { clear() { throw new Error('vessels must remain on a trapped deck'); } };
  assert.equal(sim.continueDebriefFlight(), true);
  assert.equal(provider.disposed, undefined);
  assert.equal(sim.terrainProviderOverride, provider);
  assert.equal(sim._scenarioDeckProvider, provider);
});

test('continuing is refused for a wreck, a ditched aircraft and a non-debrief state', () => {
  for (const alter of [
    sim => { sim.isCrashed = true; },
    sim => { sim.waterDitching.submerged = true; },
  ]) {
    const sim = debriefedSimulator();
    alter(sim);
    assert.equal(sim.continueDebriefFlight(), false);
    assert.equal(sim.gameFlow.state, FLOW.DEBRIEF);
    assert.equal(sim.flightRecorder.active, false);
    assert.equal(sim.replayRecorder.active, false);
    assert.equal(sim.demoDirector.stops, 0);
  }
});

test('a debrief restored from replay cannot resume the replay host flight', () => {
  const sim = debriefedSimulator();
  sim._debriefCanContinue = false;
  assert.equal(sim.continueDebriefFlight(), false);
  assert.equal(sim.gameFlow.state, FLOW.DEBRIEF);
  assert.equal(sim.flightRecorder.active, false);
  assert.equal(sim.demoDirector.stops, 0);
});

test('returning from a replay marks the restored debrief as non-continuable', () => {
  const sim = debriefedSimulator();
  sim.gameFlow.enterFlight();
  const shown = [];
  sim.replayDirector = { stopped: false, stop() { this.stopped = true; } };
  sim.debriefOverlay = { show(...args) { shown.push(args); } };
  const report = { reason: 'manual' };
  const replay = { durationSec: 3 };
  assert.equal(sim.returnToDebrief(report, replay), true);
  assert.equal(sim.replayDirector.stopped, true);
  assert.equal(sim._debriefCanContinue, false);
  assert.deepEqual(shown, [[report, replay, { canContinue: false }]]);
  assert.equal(sim.continueDebriefFlight(), false);
});

test('ending a flight manually marks the debrief as non-continuable', () => {
  const sim = Object.create(SimulatorClass.prototype);
  const flow = new GameFlowController({ isDemoActive: () => false, isDemoWaiting: () => false });
  flow.enterFlight();
  const shown = [];
  Object.assign(sim, {
    gameFlow: flow,
    isCrashed: false,
    waterDitching: { submerged: false },
    flightRecorder: { active: true, finish: (reason) => ({ reason }) },
    replayRecorder: { active: true, finish: () => null },
    replayStore: { saveAuto() {} },
    debriefOverlay: { show(...args) { shown.push(args); } },
  });
  sim.endFlight('manual');
  assert.equal(sim._debriefCanContinue, false);
  assert.deepEqual(shown, [[{ reason: 'manual' }, null, { canContinue: false }]]);
  assert.equal(sim.continueDebriefFlight(), false);
});
