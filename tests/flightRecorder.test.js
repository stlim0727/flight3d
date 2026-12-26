import test from 'node:test';
import assert from 'node:assert/strict';
import { FlightRecorder, flightDuration } from '../src/core/FlightRecorder.js';
import { ReplayRecorder } from '../src/core/ReplayRecorder.js';
import { ReplayStore, AUTO_SAVE_LABEL, createMemoryIndexedDB } from '../src/replay/ReplayStore.js';
import { reportText } from '../src/ui/DebriefOverlay.js';
import { setLanguage } from '../src/i18n/index.js';
import { SimulatorClass } from './helpers/simulatorClass.js';
import { GameFlowController, FLOW } from '../src/ui/GameFlowController.js';

const metadata = { aircraft: 'C172', airport: 'coastal', scenario: 'approach' };
const telemetry = { x: 0, z: 0, altitudeFt: 6000, iasKnots: 120, gForce: 1,
  pitchDeg: 0, rollDeg: 0, headingDeg: 90, onGround: false, touchdownSinkRate: 0, groundSpeedKnots: 120 };
function record(seconds, recorder, data = telemetry) {
  for (let i = 0; i < Math.round(seconds * 120); i++) recorder.update(1 / 120, data);
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
  };
}

// The production simulator owns both recorders and the replay library, so every fake sortie has to as well.
const attitude = { x: 0, y: 0, z: 0, w: 1 };
const recorders = () => ({ flightRecorder: new FlightRecorder(), replayRecorder: new ReplayRecorder(),
  replayStore: new ReplayStore(memoryStorage(), { indexedDB: createMemoryIndexedDB() }) });

test('fixed-step sampling retains peaks between samples and owns immutable sortie data', () => {
  const recorder = new FlightRecorder(); recorder.start(metadata);
  record(5, recorder);
  recorder.update(1 / 120, { ...telemetry, altitudeFt: 6100, iasKnots: 121, gForce: 2 });
  recorder.update(1 / 120, telemetry);
  const report = recorder.finish();
  assert.ok(Math.abs(report.durationSec - 5 - 2 / 120) < 1e-9);
  assert.ok(report.samples.length >= 25 && report.samples.length <= 27);
  assert.equal(report.peaks.gForce.gForce, 2);
  assert.equal(report.samples.at(-1).timeSec, report.durationSec);
  assert.equal(report.sufficient, true);
  assert.deepEqual(recorder.finish('crash'), report);
  recorder.start({ ...metadata, aircraft: 'F16' }); record(10, recorder);
  assert.equal(report.metadata.aircraft, 'C172');
  assert.equal(report.peaks.altitudeFt.altitudeFt, 6100);
});

test('no-data, malformed and short recordings cannot enable sharing', () => {
  const r = new FlightRecorder(); r.start(metadata);
  r.update(NaN, telemetry); r.update(-1, telemetry);
  record(10, r, { ...telemetry, altitudeFt: NaN });
  assert.equal(r.finish().sufficient, false);
  r.start(metadata); record(3, r);
  assert.equal(r.finish().sufficient, false);
  r.start(metadata); record(10, r, { ...telemetry, iasKnots: Infinity }); record(0.2, r);
  assert.equal(r.finish().sufficient, false);
});

test('ground spawns do not count as landings, sustained flight and bounces do', () => {
  const r = new FlightRecorder(); r.start(metadata);
  const ground = { ...telemetry, onGround: true, groundSpeedKnots: 0, touchdownSinkRate: 2 };
  record(3, r, ground); assert.equal(r.touchdowns.length, 0); assert.equal(r.stopped, 0);
  record(2, r); r.update(1 / 120, ground);
  assert.equal(r.touchdowns.length, 1);
  assert.ok(Math.abs(r.touchdowns[0].sinkRateFpm - 393.7007874) < 1e-6);
  record(0.3, r); r.update(1 / 120, ground);
  assert.equal(r.touchdowns.length, 1, 'short bounce does not create another landing');
  record(3, r, ground); assert.ok(r.stopped >= 3);
  record(2, r); r.update(1 / 120, ground);
  assert.equal(r.touchdowns.length, 2, 'touch and go creates a new landing');
});

test('long flights bound trajectory memory while preserving all-tick maxima and endpoints', () => {
  const r = new FlightRecorder({ maxSamples: 10 }); r.start(metadata);
  record(30, r); r.update(1 / 120, { ...telemetry, gForce: 3 }); record(1, r);
  const report = r.finish();
  assert.ok(report.samples.length <= 10);
  assert.equal(report.samples[0].timeSec, 1 / 120);
  assert.equal(report.samples.at(-1).timeSec, report.durationSec);
  assert.equal(report.peaks.gForce.gForce, 3);
});

test('localized share report contains actual metrics, end reason and touchdown', () => {
  const r = new FlightRecorder(); r.start(metadata); record(5, r);
  const report = r.finish('crash');
  setLanguage('en');
  assert.match(reportText(report), /6,000 FT/); assert.match(reportText(report), /Aircraft accident/);
  setLanguage('ko');
  assert.match(reportText(report), /기체 사고/);
  assert.equal(flightDuration(522), '08:42'); assert.equal(flightDuration(3600), '60:00');
});

test('crash reports snapshot the collision once and include it in shared text', () => {
  let language = 'ko';
  const crash = { type: 'TERRAIN', speedKnots: 177.6, point: { x: 1 },
    get name() { return language === 'ko' ? '지형 충돌' : 'Terrain collision'; },
    get description() { return language === 'ko' ? '기체가 지면과 충돌했습니다.' : 'The aircraft hit the ground.'; } };
  const r = new FlightRecorder(); r.start(metadata); record(5, r);
  const report = r.finish('crash', crash);
  assert.equal(report.version, 2);
  assert.deepEqual(report.crash, { type: 'TERRAIN', name: '지형 충돌', description: '기체가 지면과 충돌했습니다.',
    speedKnots: 177.6, timeSec: report.durationSec });
  language = 'en'; crash.speedKnots = 0;
  assert.equal(report.crash.name, '지형 충돌', 'exported reports own their collision data');
  assert.equal(report.crash.speedKnots, 177.6);
  const time = flightDuration(report.durationSec);
  setLanguage('ko');
  assert.ok(reportText(report).includes(`충돌: 지형 충돌 · 178 KT · ${time}`));
  assert.ok(reportText(report).includes('충돌 대상: 지형'), 'the collision target replaces the removed crash card field');
  setLanguage('en');
  assert.ok(reportText(report).includes(`Impact: 지형 충돌 · 178 KT · ${time}`));
  assert.ok(reportText(report).includes('Collision target: Terrain'));

  const manual = new FlightRecorder(); manual.start(metadata); record(5, manual);
  assert.equal(manual.finish('manual').crash, null);
  assert.doesNotMatch(reportText(manual.report), /Impact:|Collision target:/);
  const unknown = new FlightRecorder(); unknown.start(metadata); record(5, unknown);
  assert.equal(unknown.finish('crash', { type: 'WATER', speedKnots: NaN }).crash.speedKnots, null);
  const unlisted = new FlightRecorder(); unlisted.start(metadata); record(5, unlisted);
  assert.ok(reportText(unlisted.finish('crash', { type: 'BRIDGE', speedKnots: 90 })).includes('Collision target: BRIDGE'));
  const untyped = new FlightRecorder(); untyped.start(metadata); record(5, untyped);
  assert.doesNotMatch(reportText(untyped.finish('crash', { speedKnots: 90 })), /Collision target:/);
});

test('flow sequence excludes pause/menu time, freezes completed reports, retry starts fresh', () => {
  const sim = { gameFlow: new GameFlowController(), ...recorders(), devRunner: {},
    telemetry, quaternion: attitude, isCrashed: false,
    debriefOverlay: { show(report) { this.report = report; } } };
  sim.endFlight = reason => SimulatorClass.prototype.endFlight.call(sim, reason);
  const tick = () => SimulatorClass.prototype.updateFlightRecording.call(sim, 1 / 120);
  sim.gameFlow.enterFlight(); sim.flightRecorder.start(metadata); sim.replayRecorder.start(metadata);
  for (let i = 0; i < 240; i++) tick();
  sim.gameFlow.pause(); for (let i = 0; i < 1200; i++) tick();
  sim.gameFlow.resume(); for (let i = 0; i < 360; i++) tick();
  sim.gameFlow.returnToLobby(true); for (let i = 0; i < 1200; i++) tick();
  sim.endFlight();
  assert.equal(sim.gameFlow.state, FLOW.DEBRIEF);
  assert.ok(Math.abs(sim.debriefReport.durationSec - 5) < 1e-9);
  assert.ok(sim.debriefReplay, 'the pose track rides the same sortie');
  assert.ok(Math.abs(sim.debriefReplay.durationSec - 5) < 1e-9, 'pause and menu time stay out of the track too');
  assert.equal(sim.debriefReplay.metadata.aircraft, 'C172');
  assert.ok(sim.debriefReplay.samples.length >= 25 && sim.debriefReplay.samples.length <= 27);
  assert.ok(sim.debriefReplay.samples.every(s => Number.isFinite(s.y) && s.quat.length === 4),
    'a replay needs world height and attitude, which the chart report omits');
  const autoSaved = sim.replayStore.list().filter(entry => entry.auto === true);
  assert.equal(autoSaved.length, 1, 'a finished sortie lands in the single auto-save slot');
  assert.equal(autoSaved[0].label, AUTO_SAVE_LABEL);
  assert.equal(sim.gameFlow.isPhysicsFrozen(), true);
  assert.equal(sim.gameFlow.resume(), false);
  tick(); assert.equal(sim.debriefReport.samples.length, sim.debriefOverlay.report.samples.length);
  sim.gameFlow.enterFlight(); sim.flightRecorder.start(metadata); sim.replayRecorder.start(metadata); tick();
  assert.equal(sim.flightRecorder.elapsed, 1 / 120);
  sim.isCrashed = true; tick();
  assert.equal(sim.debriefReport.reason, 'crash');
  assert.equal(sim.debriefReplay, null, 'a one-tick sortie has no track worth saving');
  assert.equal(sim.replayStore.list().filter(entry => entry.auto === true).length, 1,
    'a sortie with no track leaves the kept auto save in place');
  assert.equal(sim.gameFlow.state, FLOW.FLIGHT, 'impact must leave the crash scene visible');
  SimulatorClass.prototype.updateCrashDebrief.call(sim, 3);
  assert.equal(sim.gameFlow.state, FLOW.DEBRIEF);
  sim.gameFlow.returnToLobby();
  assert.equal(sim.gameFlow.canResumeFromLobby(), false);
});

function crashSortie() {
  const sim = { gameFlow: new GameFlowController(), ...recorders(), devRunner: {},
    telemetry: { ...telemetry }, quaternion: attitude, isCrashed: false, shown: 0,
    debriefOverlay: { show() { sim.shown++; } } };
  for (const method of ['endFlight', 'updateFlightRecording', 'updateCrashDebrief', 'beginFlightRecording']) {
    sim[method] = (...args) => SimulatorClass.prototype[method].call(sim, ...args);
  }
  sim.gameFlow.enterFlight(); sim.flightRecorder.start(metadata); sim.replayRecorder.start(metadata);
  for (let i = 0; i < 120; i++) sim.updateFlightRecording(1 / 120);
  sim.isCrashed = true; sim.telemetry.gForce = 4;
  sim.crashResult = { type: 'TOWER', reason: 'building', name: 'Tower', description: 'Hit the tower.', speedKnots: 140 };
  sim.updateFlightRecording(1 / 120);
  return sim;
}

test('crash scene waits for three rendered seconds with an immutable impact report', () => {
  const sim = crashSortie();
  const report = structuredClone(sim.debriefReport);
  assert.equal(report.peaks.gForce.gForce, 4, 'include impact telemetry');
  assert.equal(report.crash.type, 'TOWER', 'include the collision that ended the sortie');
  assert.equal(report.crash.reason, 'building', 'preserve the collision reason');
  assert.equal(report.crash.timeSec, report.durationSec);
  assert.equal(report.sufficient, false);
  sim.telemetry.gForce = 100;
  for (let i = 0; i < 1200; i++) sim.updateFlightRecording(1 / 120);
  assert.equal(sim.gameFlow.state, FLOW.FLIGHT, 'physics stepping cannot consume the visible delay');
  assert.equal(sim.shown, 0);
  for (let i = 0; i < 179; i++) sim.updateCrashDebrief(1 / 60);
  assert.equal(sim.gameFlow.state, FLOW.FLIGHT);
  sim.updateCrashDebrief(1 / 60);
  assert.equal(sim.gameFlow.state, FLOW.DEBRIEF);
  const { aftermathSamples, ...coreReport } = sim.debriefReport;
  assert.deepEqual(coreReport, report, 'wreckage time cannot inflate metrics or enable sharing');
  assert.ok(Array.isArray(aftermathSamples) && aftermathSamples.length > 0, 'record post-impact aftermath samples');
  assert.ok(aftermathSamples[0].timeSec >= report.durationSec, 'aftermath timestamps follow impact');
  sim.updateCrashDebrief(10); sim.updateFlightRecording(1);
  assert.equal(sim.shown, 1);
});

test('crash observation excludes pause/background and menu cancels automatic presentation', () => {
  const sim = crashSortie();
  sim.updateCrashDebrief(1);
  sim.gameFlow.pause(); sim.updateCrashDebrief(10);
  sim.gameFlow.resume(); sim.browserBackgrounded = true; sim.updateCrashDebrief(10);
  sim.browserBackgrounded = false;
  for (const dt of [NaN, Infinity, -1, 0]) sim.updateCrashDebrief(dt);
  assert.equal(sim.crashDebriefRemaining, 2);
  sim.gameFlow.returnToLobby(true); sim.updateCrashDebrief(10);
  assert.equal(sim.crashDebriefRemaining, null);
  assert.equal(sim.shown, 0);
  sim.endFlight();
  assert.equal(sim.gameFlow.state, FLOW.DEBRIEF, 'explicit end can show the finalized crash report from menu');
  assert.equal(sim.debriefReport.reason, 'crash');
});

test('reset, fresh recordings and developer crashes cannot open an old accident report', () => {
  const sim = crashSortie();
  sim.isCrashed = false; sim.updateCrashDebrief(10);
  assert.equal(sim.crashDebriefRemaining, null);
  sim.lobby = {}; sim.sky = { timeOfDay: 10 };
  sim.beginFlightRecording();
  assert.equal(sim.debriefReport, null);
  sim.updateCrashDebrief(10); sim.updateFlightRecording(1 / 120);
  assert.equal(sim.shown, 0);
  assert.equal(sim.flightRecorder.elapsed, 1 / 120);
  sim.devRunner.active = true; sim.isCrashed = true; sim.updateFlightRecording(1 / 120);
  assert.equal(sim.crashDebriefRemaining, null);
  assert.equal(sim.gameFlow.state, FLOW.FLIGHT);
  sim.devRunner.active = false; sim.updateFlightRecording(1 / 120);
  sim.endFlight(); sim.updateCrashDebrief(10);
  assert.equal(sim.shown, 1, 'manual end of a pending crash must disarm later presentation');
});

test('landing completion needs a recorded airborne touchdown and a sustained stop', () => {
  const sim = { gameFlow: new GameFlowController(), ...recorders(), devRunner: {},
    telemetry: { ...telemetry }, quaternion: attitude, debriefOverlay: { show() {} } };
  sim.endFlight = reason => SimulatorClass.prototype.endFlight.call(sim, reason);
  sim.gameFlow.enterFlight(); sim.flightRecorder.start(metadata); sim.replayRecorder.start(metadata);
  for (let i = 0; i < 240; i++) SimulatorClass.prototype.updateFlightRecording.call(sim, 1 / 120);
  Object.assign(sim.telemetry, { onGround: true, groundSpeedKnots: 0, touchdownSinkRate: 1 });
  for (let i = 0; i < 240; i++) SimulatorClass.prototype.updateFlightRecording.call(sim, 1 / 120);
  assert.equal(sim.gameFlow.state, FLOW.FLIGHT);
  for (let i = 0; i < 121; i++) SimulatorClass.prototype.updateFlightRecording.call(sim, 1 / 120);
  assert.equal(sim.gameFlow.state, FLOW.DEBRIEF);
  assert.equal(sim.debriefReport.reason, 'landed');
});

test('retry restores the completed sortie instead of applying staged menu choices', () => {
  const sim = { gameFlow: new GameFlowController(),
    debriefReport: { metadata: { ...metadata, timeOfDay: 10, demoProfile: 'standard' } },
    lobby: { aircraft: 'F16', airport: 'lukla', preset: 'runway' },
    demoDirector: { resolvedTime: { hours: 12, device: true } },
    setTimeOfDay(hours, options) { this.hours = hours; this.timeOptions = options; },
    startFlight(options) { this.started = { ...this.lobby }; this.startOptions = options; this.gameFlow.enterFlight(); } };
  sim.gameFlow.enterFlight(); sim.gameFlow.endFlight();
  SimulatorClass.prototype.retryDebrief.call(sim);
  assert.deepEqual(sim.started, { aircraft: 'C172', airport: 'coastal', preset: 'approach', demoProfile: 'standard' });
  assert.equal(sim.hours, 10);
  assert.deepEqual(sim.timeOptions, { persist: false, userChoice: false }, 'A retry must not save or claim the time choice');
  assert.deepEqual(sim.startOptions, {}, 'A retry must not reset the replayed sky on flight start');
  assert.equal(sim.gameFlow.state, FLOW.FLIGHT);
  assert.equal(sim.demoDirector.resolvedTime, null, 'replay sky must not be overwritten by a stale demo snapshot');
});

test('a repeated valley start preserves mission-owned recording and its prepared seed', async () => {
  const sim = Object.assign(Object.create(SimulatorClass.prototype), recorders(), {
    gameFlow: new GameFlowController(),
    lobby: { preset: 'valley', airport: 'valley', aircraft: 'F16' },
    activeAirport: 'valley', currentAircraftId: 'F16', sky: { timeOfDay: 12 },
    devRunner: { stop() {} }, shadowDemo: { stop() {} }, replayDirector: { stop() {} },
    demoDirector: { userTimeOfDayOverridden: true },
    startValleyMission() {
      // PilotMissionAdapter owns recording before SlalomMissionAdapter prepares.
      this.beginFlightRecording();
      this.activeAirport = 'generated-valley';
      this.replayRecorder.start({ ...this.replayRecorder.metadata, airport: 'valley', scenario: 'valley', seed: 42 });
    },
  });
  for (let i = 0; i < 2; i++) {
    await sim.startFlight();
    assert.equal(sim.replayRecorder.metadata.airport, 'valley');
    assert.equal(sim.replayRecorder.metadata.seed, 42);
    assert.equal(sim.replayRecorder.metadata.aircraft, 'F16');
  }
});

test('an active arena run leaves flight_ended to its runner instead of reporting twice', () => {
  const ended = [];
  for (const active of [true, false]) {
    const sim = { gameFlow: new GameFlowController(), ...recorders(), devRunner: {},
      telemetry, quaternion: attitude, isCrashed: false, pilotArena: { active },
      analytics: { trackFlightEnd: event => ended.push(event) }, debriefOverlay: { show() {} } };
    sim.gameFlow.enterFlight(); sim.flightRecorder.start(metadata); sim.replayRecorder.start(metadata);
    for (let i = 0; i < 240; i++) SimulatorClass.prototype.updateFlightRecording.call(sim, 1 / 120);
    SimulatorClass.prototype.endFlight.call(sim, 'manual');
    assert.equal(sim.gameFlow.state, FLOW.DEBRIEF, 'the debrief still opens for an arena run');
  }
  assert.equal(ended.length, 1);
  assert.equal(ended[0].reason, 'manual');
});

test('room recording suppresses sortie auto-save but preserves the manual debrief track', () => {
  for (const active of [true, false]) {
    let saves = 0;
    const sim = { gameFlow: new GameFlowController(), ...recorders(), devRunner: {},
      telemetry, quaternion: attitude, isCrashed: false,
      multiplayer: { roomReplay: { active } }, replayStore: { saveAuto() { saves++; } },
      debriefOverlay: { show() {} } };
    sim.gameFlow.enterFlight(); sim.flightRecorder.start(metadata); sim.replayRecorder.start(metadata);
    for (let i = 0; i < 720; i++) SimulatorClass.prototype.updateFlightRecording.call(sim, 1 / 120);
    SimulatorClass.prototype.endFlight.call(sim, 'manual');
    assert.equal(saves, active ? 0 : 1);
    assert.ok(sim.debriefReplay, 'manual save still receives the completed solo track');
  }
});

test('each sortie counts pilot G-LOC on entry and reports it with the peak load', () => {
  const recorder = new FlightRecorder();
  recorder.start(metadata);
  const blackout = { ...telemetry, gForce: 8.4, pilot: { isGLOC: true } };
  const awake = { ...telemetry, gForce: 6, pilot: { isGLOC: false } };
  record(1, recorder, awake);
  record(3, recorder, blackout); // one long blackout is still one incident
  record(2, recorder, awake);
  record(1, recorder, blackout);
  record(1, recorder, telemetry); // no pilot snapshot, as in a demo
  const report = recorder.finish('manual');
  assert.equal(report.glocIncidents, 2);
  assert.equal(report.peaks.gForce.gForce, 8.4);
  recorder.start(metadata); record(1, recorder, blackout);
  assert.equal(recorder.finish('manual').glocIncidents, 1, 'a new sortie starts its own count');
});

test('flight_ended carries the sortie duration, G-LOC count and peak load', () => {
  const ended = [];
  const sim = { gameFlow: new GameFlowController(), ...recorders(), devRunner: {},
    telemetry: { ...telemetry }, quaternion: attitude, isCrashed: false,
    analytics: { trackFlightEnd: event => ended.push(event) }, debriefOverlay: { show() {} } };
  sim.gameFlow.enterFlight(); sim.flightRecorder.start(metadata); sim.replayRecorder.start(metadata);
  for (let i = 0; i < 360; i++) {
    sim.telemetry.pilot = { isGLOC: i >= 120 && i < 240 };
    sim.telemetry.gForce = i === 130 ? 9.2 : 1;
    SimulatorClass.prototype.updateFlightRecording.call(sim, 1 / 120);
  }
  SimulatorClass.prototype.endFlight.call(sim, 'manual');
  assert.equal(ended.length, 1);
  assert.ok(Math.abs(ended[0].durationSeconds - 3) < 1e-9, 'duration comes from the finished report');
  assert.equal(ended[0].glocIncidents, 1);
  assert.equal(ended[0].maxG, 9.2);
});

test('beginFlightRecording and heldFlightForMenu preserve deviceTime state during active flights', () => {
  const sim = Object.assign(Object.create(SimulatorClass.prototype), recorders(), {
    activeAirport: 'coastal',
    currentAircraftId: 'B738',
    lastPresetType: 'runway',
    lobby: { demoProfile: 'standard' },
    sky: { timeOfDay: 15.5 },
    demoDirector: { isActive: false, userTimeOfDayOverridden: false },
    deviceTimeOfDay: true,
  });

  sim.beginFlightRecording();
  assert.equal(sim.flightRecorder.metadata.deviceTime, true);
  assert.equal(sim.replayRecorder.metadata.deviceTime, true);
  assert.equal(sim.heldFlightForMenu().deviceTime, true);

  sim.deviceTimeOfDay = false;
  sim.beginFlightRecording();
  assert.equal(sim.flightRecorder.metadata.deviceTime, false);
  assert.equal(sim.heldFlightForMenu().deviceTime, false);

  delete sim.flightRecorder.metadata.deviceTime;
  assert.equal(sim.heldFlightForMenu().deviceTime, false);
  sim.flightRecorder.active = false;
  sim.deviceTimeOfDay = true;
  assert.equal(sim.heldFlightForMenu().deviceTime, true);
});
