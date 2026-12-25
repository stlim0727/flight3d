import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3, Quaternion, Object3D, Scene } from 'three';
import { ReplayDirector } from '../src/director/ReplayDirector.js';
import { RenderPose } from '../src/core/RenderPose.js';
import { sampleTrack, sampleRemote, trackDuration } from '../src/replay/TrackSampler.js';
import { FLOW } from '../src/ui/GameFlowController.js';
import { SIM_CONFIG } from '../src/config/simConfig.js';

test('invalid remote aircraft is rejected before preparing the replay scene', async () => {
  const source = track(); source.remotes = [{ aircraft: 'unknown', samples: source.samples }];
  const sim = fakeSim();
  assert.equal(await new ReplayDirector(sim).load(source), false);
  assert.equal(sim.calls.fly, 0);
});

test('carrier replay reconstructs every registered vessel from the track', async () => {
  const sim = fakeSim();
  const source = track();
  source.metadata.vessels = [
    { id: 'cv6', faction: 'friendly', x: 10, y: 0, z: -100, velocity: { x: 2, z: -4 },
      headingDeg: 270, startSec: 0,
      descriptor: { id: 'cv6', model: { url: 'https://example.test/cv6.glb', sha256: 'a'.repeat(64) } } },
    { id: 'escort-1', faction: 'friendly', x: 40, y: 0, z: -80, velocity: { x: 0, z: 0 },
      headingDeg: 90, startSec: 0,
      descriptor: { id: 'escort-1', model: { url: 'https://example.test/ship.glb', sha256: 'b'.repeat(64) } } },
  ];
  let requestedUrl = null;
  sim.addonVessels = {
    group: new Object3D(), vessels: [], views: new Map(),
    _disposeObjectTree(object) { object?.removeFromParent?.(); },
    _loader: { load(url, onLoad) { requestedUrl = url; onLoad({ scene: new Object3D() }); } },
  };
  const director = new ReplayDirector(sim);
  assert.equal(await director.load(source), true);
  assert.deepEqual(requestedUrl, 'https://example.test/ship.glb');
  assert.equal(sim.addonVessels.vessels.length, 2);
  assert.deepEqual(director._hulls.map(hull => hull.instance.id), ['cv6', 'escort-1']);
  director.seek(1);
  assert.equal(director._hulls[0].root.position.x, 12);
  director.stop();
  assert.equal(sim.addonVessels.vessels.length, 0);
  assert.deepEqual(director._hulls, []);
});

test('replay host preparation preserves the pre-demo snapshot and staged pack hour', async () => {
  const sim = fakeSim();
  const snapshot = { hours: 12, device: true };
  sim.demoDirector = { resolvedTime: snapshot, stop() {} };
  sim.pendingPackTimeOfDay = 0.5;
  const fly = sim.fly;
  sim.fly = async function () {
    await fly.call(this);
    this.demoDirector.resolvedTime = null; // a real new sortie consumes the snapshot
    this.pendingPackTimeOfDay = null; // ...and the staged hour
  };

  assert.equal(await new ReplayDirector(sim).load(track()), true);
  assert.deepEqual(sim.demoDirector.resolvedTime, snapshot);
  assert.equal(sim.pendingPackTimeOfDay, 0.5);
});

test('replay clears stale live rotor angles so rotorcraft animate during playback', async () => {
  const sim = fakeSim();
  sim.telemetry = {
    ...sim.telemetry,
    mainRotorAngle: 1.23,
    tailRotorAngle: 4.56,
    rotorRpmPct: 0,
    torquePct: 0,
    engineOn: false,
  };
  const director = new ReplayDirector(sim);
  assert.equal(await director.load(track()), true);
  assert.equal(sim.telemetry.mainRotorAngle, undefined);
  assert.equal(sim.telemetry.tailRotorAngle, undefined);
  assert.equal(sim.telemetry.rotorRpmPct, undefined);
  assert.equal(sim.telemetry.torquePct, undefined);
  assert.equal(sim.telemetry.engineOn, undefined);
});

function track(sampleCount = 25, intervalSec = 0.2) {
  const samples = [];
  for (let index = 0; index < sampleCount; index++) {
    samples.push({
      timeSec: index * intervalSec,
      x: index * 10, y: 100 + index, z: -index * 5,
      quat: [0, Math.sin(index * 0.02), 0, Math.cos(index * 0.02)],
      iasKnots: 120 + index, altitudeFt: 3000 + index * 10, headingDeg: (index * 2) % 360,
      pitchDeg: 1, rollDeg: 0, gForce: 1, throttle: 0.6, gearState: 1, flapIndex: 1, flapDegree: 10,
      elevator: 0.1, aileron: 0, rudder: 0, pitchTrim: 0.05, spoilers: 0, tasKnots: 130,
      groundSpeedKnots: 125, vsiFpm: 0, radioAltFt: 100, mach: 0.4, selectedHeading: 180,
      selectedAltitude: 3000, selectedSpeed: 120, onGround: false, touchdown: false, isTransit: false,
      isStalled: false, isPreStall: false, isStallWarning: false, reverserActive: false,
      apEngaged: true, parkBrake: false, compressions: { nose: 0, mainLeft: 0, mainRight: 0 },
      gearDamage: { nose: 'normal' }, bodyDamage: { belly: 0 },
      engine1: { n1: 60, n2: 70, egt: 400, ff: 900, failed: false },
      engine2: { n1: 60, n2: 70, egt: 400, ff: 900, failed: false },
    });
  }
  return { intervalSec, durationSec: (sampleCount - 1) * intervalSec, overflow: false,
    metadata: { airport: 'lukla', aircraft: 'B738', scenario: 'approach', demoProfile: 'standard',
      timeOfDay: 17.5 }, samples };
}

function fakeSim(options = {}) {
  const calls = { snap: 0, setTime: [], fly: 0, disabled: [], displays: 0 };
  const sim = {
    calls,
    lobby: { airport: 'coastal', aircraft: 'C172', preset: 'runway' },
    activeAirport: 'coastal',
    currentAircraftId: 'C172',
    lastPresetType: 'runway',
    gameFlow: { state: FLOW.FLIGHT },
    scene: new Scene(),
    flightRecorder: { active: true, finish() { return null; } },
    replayRecorder: { active: true },
    debriefReport: { reason: 'landed' },
    debriefReplay: { samples: [] },
    analytics: {},
    position: new Vector3(1, 2, 3),
    quaternion: new Quaternion(0, 0, 0, 1),
    renderPose: null,
    physicsAccumulator: 0.0041,
    aircraft: { group: new Object3D() },
    currentTerrain: { isLoaded: options.terrainLoaded !== false },
    telemetry: { iasKnots: 0, altitudeFt: 0, massKg: 66000, cgBody: { x: 0 }, warnings: ['STALL'] },
    controls: { aircraftControlsDisabled: false,
      setAircraftControlsDisabled(value) {
        this.aircraftControlsDisabled = Boolean(value);
        calls.disabled.push(this.aircraftControlsDisabled);
      } },
    cameraSystem: {
      mode: 1, userModeSelected: false, userLookOverridden: true, photoCockpit: true,
      lookYaw: 0.4, lookPitch: -0.1,
      snapToTarget() { calls.snap++; },
      setMode(mode) { this.mode = mode; },
    },
    sky: { timeOfDay: 12, cloudCover: 0.5,
      setTimeOfDay(hours) { this.timeOfDay = hours; },
      setCloudCover(value) { this.cloudCover = value; } },
    foliage: { setTimeOfDay() {} },
    water: { syncWithAtmosphere() {} },
    setTimeOfDay(hours, choices) { calls.setTime.push([hours, choices]); this.sky.setTimeOfDay(hours); },
    async fly() {
      calls.fly++;
      // fly() spawns a fresh sortie, which normally starts recording one.
      this.flightRecorder.active = true;
      this.replayRecorder.active = true;
      this.debriefReport = { reason: 'manual' };
      this.debriefReplay = { samples: [1, 2] };
      if (options.flyStaysInLobby) this.gameFlow.state = FLOW.LOBBY;
    },
    updateFlightDisplays() { calls.displays++; },
  };
  sim.renderPose = new RenderPose(sim.position, sim.quaternion);
  sim.shadowDemo = { active: false };
  sim.poseDrivers = [sim.shadowDemo];
  return sim;
}

function poseOf(sim) {
  return { x: sim.position.x, y: sim.position.y, z: sim.position.z,
    qx: sim.quaternion.x, qw: sim.quaternion.w,
    group: [sim.aircraft.group.position.x, sim.aircraft.group.position.y, sim.aircraft.group.position.z] };
}

function roomFixture() {
  const sim = fakeSim(), source = track(15, 1), visuals = [], effects = [];
  const state = (segment = 0, crashed = false, visible = true) => ({ segment, crashed, visible, held: false, stale: false });
  source.metadata.room = { timeline: [
    { timeSec: 0, states: [state(), state()] },
    { timeSec: 2, states: [state(), state(0, true)] },
    { timeSec: 3, states: [state(), state(0, true, false)] },
    { timeSec: 4, states: [state(), state(1)] },
    { timeSec: 5, states: [{ ...state(0, true), crash: { type: 'WATER' } }, state(1)] },
    { timeSec: 7, states: [state(1), state(1)] },
    { timeSec: 8, states: [{ ...state(1, true), crash: { type: 'SHIP' } }, state(1)] },
    { timeSec: 10, states: [state(1, true, false), state(1, false, false)] },
    { timeSec: 11, states: [state(2), state(1)] },
  ] };
  source.remotes = [{ aircraft: 'F16', name: 'Wing', samples: source.samples.map(s => ({ ...s,
    x: s.x + 60, visible: true, crashed: s.timeSec >= 2 && s.timeSec < 4, segment: s.timeSec < 4 ? 0 : 1 })) }];
  const director = new ReplayDirector(sim, () => {}, {
    createRemote() {
      const visual = { group: new Object3D(), model: { group: new Object3D() }, ready: Promise.resolve(),
        indicator: { hide() {} }, animate(value) { this.configuration = value; }, dispose() { this.disposed = true; } };
      visual.group.add(visual.model.group); visuals.push(visual); return visual;
    },
    createEffects() {
      const effect = { apply(event, time, options) { Object.assign(this, { event, time, options }); },
        dispose() { this.disposed = true; } };
      effects.push(effect); return effect;
    },
  });
  return { sim, source, director, visuals, effects };
}

test('room playback renders remote poses, hides gaps/crashes and restores repeated respawns on seek', async () => {
  const f = roomFixture();
  assert.equal(await f.director.load(f.source), true);
  assert.equal(f.visuals.length, 1);
  f.director.seek(1);
  assert.equal(f.visuals[0].group.visible, true);
  assert.equal(f.visuals[0].group.position.x, 70);
  f.director.seek(2.5);
  assert.equal(f.visuals[0].group.visible, false);
  assert.equal(f.effects[0].event.timeSec, 2);
  f.director.seek(3.5); assert.equal(f.effects[0].options.visible, false);
  f.director.seek(4.5); assert.equal(f.visuals[0].group.visible, true);
  f.director.seek(5.5); assert.equal(f.sim.aircraft.group.visible, false);
  assert.equal(f.effects[1].event.type, 'WATER');
  f.director.seek(7.5); assert.equal(f.sim.aircraft.group.visible, true);
  f.director.seek(8.5); assert.equal(f.effects[1].event.type, 'SHIP');
  f.director.seek(10.5);
  assert.equal(f.visuals[0].group.visible, false); assert.equal(f.sim.aircraft.group.visible, false);
  f.director.seek(1); assert.equal(f.sim.aircraft.group.visible, true); assert.equal(f.effects[1].event, null);
  f.director.stop();
  assert.ok(f.visuals.every(v => v.disposed)); assert.ok(f.effects.every(e => e.disposed));
  assert.equal(f.director.remotes.length, 0); assert.equal(f.director.roomEffects, null);
  assert.equal(f.sim.aircraft.group.visible, true);
});

test('room playback advances pose and effect clocks together at 3x and freezes both on pause', async () => {
  const f = roomFixture(); await f.director.load(f.source);
  f.director.play(); f.director.setSpeed(3); f.director.update(0.5);
  assert.equal(f.director.progressSec, 1.5);
  assert.equal(f.effects[0].time, 1.5);
  f.director.pause(); f.director.update(20);
  assert.equal(f.effects[0].time, 1.5);
  assert.equal(f.visuals[0].group.position.x, sampleRemote(f.source, 0, 1.5).x);
  f.director.stop();
});

test('failed remote loading disposes partially created models and permits a later solo load', async () => {
  const f = roomFixture();
  f.director.createRemote = () => {
    const visual = { ready: Promise.reject(new Error('asset failed')), dispose() { this.disposed = true; } };
    f.visuals.push(visual); return visual;
  };
  await assert.rejects(f.director.load(f.source), /asset failed/);
  assert.equal(f.visuals[0].disposed, true); assert.equal(f.director.loading, false);
  assert.equal(f.director.remotes.length, 0);
  assert.equal(await f.director.load(track()), true);
});

test('load rebuilds the recorded scenario and arms the first sample without flying a new sortie', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  const source = track();
  assert.equal(await director.load(source, { entryId: 'entry-1' }), true);

  assert.equal(sim.calls.fly, 1);
  assert.deepEqual(sim.lobby, { airport: 'lukla', aircraft: 'B738', preset: 'approach',
    demoProfile: 'standard' });
  assert.deepEqual(sim.calls.setTime, [[17.5, { persist: false, userChoice: false }]],
    'the recorded sky is replayed, not chosen or saved');
  assert.equal(sim.flightRecorder.active, false, 'the synthetic sortie must never reach the debrief');
  assert.equal(sim.replayRecorder.active, false);
  assert.equal(sim.debriefReport, null);
  assert.equal(sim.debriefReplay, null);
  assert.equal(sim.controls.aircraftControlsDisabled, true, 'only the yoke goes dead; camera keys stay live');

  assert.equal(director.active, true);
  assert.equal(director.paused, true, 'a load never starts rolling on its own');
  assert.equal(director.entryId, 'entry-1');
  assert.equal(director.durationSec, trackDuration(source));
  assert.equal(director.progressSec, 0);
  assert.equal(sim.calls.snap, 1);
  assert.equal(sim.physicsAccumulator, 0, 'stale render interpolation must not smear a seek');

  const first = source.samples[0];
  assert.equal(sim.position.x, first.x);
  assert.equal(sim.position.y, first.y);
  assert.equal(sim.aircraft.group.position.x, first.x);
  assert.equal(sim.telemetry.iasKnots, first.iasKnots);
  assert.equal(sim.telemetry.massKg, 66000, 'unrecorded instrument fields keep their spawned values');
  assert.deepEqual(sim.telemetry.warnings, []);
  assert.equal(sim.cameraSystem.userModeSelected, true, 'shot logic cannot argue with a scrubbed pose');
});

test('a load that never reaches flight leaves the viewer alone', async () => {
  const sim = fakeSim({ flyStaysInLobby: true });
  const director = new ReplayDirector(sim);
  assert.equal(await director.load(track()), false);
  assert.equal(director.active, false);
  assert.equal(sim.controls.aircraftControlsDisabled, false);
  assert.equal(sim.calls.snap, 0);
});

test('unplayable tracks are refused before the scene is touched', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  assert.equal(await director.load(null), false);
  assert.equal(await director.load({ samples: [{ timeSec: 0 }] }), false);
  assert.equal(await director.load({ samples: [] }), false);
  assert.equal(sim.calls.fly, 0);
  assert.equal(director.active, false);
});

test('mandated sequence: play, seek backwards, 3x, pause, step back, resume, run out, stop', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  const source = track();
  const seen = [];
  director.onChange = () => seen.push(director.paused);
  assert.equal(await director.load(source), true);

  assert.equal(director.play(), true);
  director.update(0.4);
  assert.ok(Math.abs(director.progressSec - 0.4) < 1e-9, 'playback is in simulation seconds at 1x');

  const snapsAtStart = sim.calls.snap;
  director.seek(0.2);
  assert.equal(sim.calls.snap, snapsAtStart + 1, 'every seek re-seeds the camera');
  const expected = sampleTrack(source, 0.2, {}, {});
  assert.ok(Math.abs(sim.position.x - expected.x) < 1e-3);
  assert.ok(Math.abs(sim.quaternion.y - expected.quat[1]) < 1e-6);

  director.seek(1.6);
  director.setSpeed(3);
  director.update(0.1);
  assert.ok(Math.abs(director.progressSec - 1.9) < 1e-9, '3x costs nothing but a clock multiplier');
  assert.equal(director.setSpeed(1.5), false, 'only the published presets exist');

  director.pause();
  const pausedAt = director.progressSec;
  director.update(1);
  assert.equal(director.progressSec, pausedAt, 'a paused track cannot drift');

  director.stepFrame(-1);
  assert.equal(director.paused, true, 'frame stepping is a scrub, not a resume');
  const stepped = source.samples.findIndex(sample => Math.abs(sample.timeSec - director.progressSec) < 1e-9);
  assert.ok(stepped >= 0, 'a step lands on a recorded sample, not between them');
  assert.equal(sim.calls.snap, snapsAtStart + 3, 'step, seek and seek each re-seed');

  director.play();
  director.update(60);
  assert.equal(director.progressSec, director.durationSec, 'playback stops at the last sample');
  assert.equal(director.paused, true, 'running out parks the track');
  assert.equal(director.active, true, 'the viewer stays open after the end');

  director.stop();
  assert.equal(director.active, false);
  assert.equal(sim.controls.aircraftControlsDisabled, false);
  assert.equal(director.track, null);
  assert.equal(director.progressSec, 0);
  assert.equal(sim.cameraSystem.userModeSelected, false, 'the pre-replay camera choices come back');
  assert.equal(sim.cameraSystem.userLookOverridden, true);
  assert.equal(sim.cameraSystem.photoCockpit, true);
  assert.equal(sim.cameraSystem.lookYaw, 0.4);
  assert.equal(sim.cameraSystem.lookPitch, -0.1);
  assert.equal(sim.sky.timeOfDay, 12, 'the pre-replay sky comes back');
  assert.equal(sim.sky.cloudCover, 0.5);
  assert.ok(seen.length >= 6);
  assert.equal(director.playbackHeld, false, 'leaving a replay releases the parked effects');
});

test('replay exposes the recorded host velocity for spatial Doppler (#862 review)', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  assert.equal(await director.load(track()), true);
  director.seek(0.2);
  assert.ok(Math.abs(director.hostVelocity.x - 50) < 1e-6);
  assert.ok(Math.abs(director.hostVelocity.y - 5) < 1e-6);
  assert.ok(Math.abs(director.hostVelocity.z + 25) < 1e-6,
    'the frozen physics velocity is not reused as the host speed');
  director.stop();
  assert.deepEqual(director.hostVelocity, { x: 0, y: 0, z: 0 });
});

test('replay holds host velocity across a respawn boundary (#862 review)', async () => {
  const source = track();
  for (let index = 0; index < source.samples.length; index++) {
    source.samples[index].segment = index < 6 ? 0 : 1;
    if (index >= 6) source.samples[index].x = 5000 + (index - 6) * 10;
  }
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  assert.equal(await director.load(source), true);
  director.seek(1.1);
  assert.deepEqual(director.hostVelocity, { x: 0, y: 0, z: 0 },
    'the teleport from 50 m to 5000 m is a respawn, not a 24 km/s pass');
  director.seek(1.3);
  assert.ok(Math.abs(director.hostVelocity.x - 50) < 1e-6,
    'normal recorded motion resumes inside the new segment');
  director.stop();
});

test('parking playback stops the engine mix and cockpit motion until playback resumes', async () => {
  const sim = fakeSim();
  const audio = [], motion = [];
  sim.audio = { setReplayPaused(value) { audio.push(value); } };
  sim.cameraSystem.setMotionFrozen = value => motion.push(value);
  const director = new ReplayDirector(sim);
  const source = track();

  assert.equal(await director.load(source), true);
  assert.deepEqual(audio, [true], 'an armed replay is parked before it starts rolling');
  assert.deepEqual(motion, [true]);
  assert.equal(director.playbackHeld, true);

  director.play();
  assert.deepEqual(audio.at(-1), false, 'playback restarts the recorded engine mix');
  assert.deepEqual(motion.at(-1), false);

  director.pause();
  assert.deepEqual(audio.at(-1), true, 'a manual pause is silent too');
  assert.deepEqual(motion.at(-1), true);

  director.play();
  director.update(60);
  assert.equal(director.progressSec, director.durationSec);
  assert.equal(director.paused, true);
  assert.equal(director.active, true, 'the viewer stays open after the end');
  assert.equal(director.playbackHeld, true, 'the parked end frame is not still flying');
  assert.deepEqual(audio.at(-1), true, 'the engine cannot drone over the final frame');
  assert.deepEqual(motion.at(-1), true);

  director.seek(0);
  assert.equal(director.playbackHeld, true, 'scrubbing a parked track keeps the effects stopped');
  assert.equal(audio.length, 5, 'no redundant mute writes while parked');

  director.play();
  assert.equal(director.playbackHeld, false);
  assert.deepEqual(audio.at(-1), false);
  assert.deepEqual(motion.at(-1), false);
  director.stop();
  assert.equal(director.playbackHeld, false);
  assert.deepEqual(audio.at(-1), false, 'leaving while playing releases the held state without a mute blip');
});

test('backwards and forwards seeks are reproducible, so scrubbing never loses a pose', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  const source = track(40);
  await director.load(source);
  const times = source.samples.map(sample => sample.timeSec);
  const forward = times.map(time => { director.seek(time); return poseOf(sim); });
  const backward = [...times].reverse()
    .map(time => { director.seek(time); return poseOf(sim); }).reverse();
  assert.deepEqual(forward, backward, 'a scrubbed pose must not depend on the direction it came from');
});

test('the track waits for terrain instead of rendering into a hole', async () => {
  const sim = fakeSim({ terrainLoaded: false });
  const director = new ReplayDirector(sim);
  await director.load(track());
  director.play();
  director.update(1);
  assert.equal(director.waitingTerrain, true);
  assert.equal(director.progressSec, 0, 'no clock advances while the region is missing');
  sim.currentTerrain.isLoaded = true;
  director.update(0.5);
  assert.equal(director.waitingTerrain, false);
  assert.ok(Math.abs(director.progressSec - 0.5) < 1e-9, 'the next frame after terrain is playable');
});

test('a replay takes the frame from nothing and physics stays out while it holds it', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  sim.poseDrivers = [sim.shadowDemo, director];
  const active = () => sim.poseDrivers.find(driver => driver.active) ?? null;
  assert.equal(active(), null);
  await director.load(track());
  assert.equal(active(), director);
  sim.shadowDemo.active = true;
  assert.equal(active(), sim.shadowDemo, 'the developer rig wins when both claim the frame');
  sim.shadowDemo.active = false;
  director.stop();
  assert.equal(active(), null);
});

test('stop is idempotent and a second load replaces the first track', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  director.stop();
  assert.equal(director.active, false);
  await director.load(track(20));
  assert.ok(Math.abs(director.durationSec - 3.8) < 1e-9, director.durationSec);
  await director.load(track(60));
  assert.ok(Math.abs(director.durationSec - 11.8) < 1e-9, director.durationSec);
  assert.equal(sim.calls.fly, 2);
  assert.equal(director.active, true);
  director.stop();
  director.stop();
  assert.equal(sim.controls.aircraftControlsDisabled, false);
});

test('moving playback renders the current pose even with a zero physics accumulator', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  await director.load(track());
  director.play();
  for (let i = 0; i < 10; i++) {
    director.update(0.1);
    sim.renderPose.apply(sim.aircraft.group, sim.position, sim.quaternion, 0);
    assert.deepEqual(sim.aircraft.group.position.toArray(), sim.position.toArray());
  }
  assert.ok(sim.position.x > 0);
});

test('stepping backwards at the last sample visits its immediate predecessor', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  const source = track();
  await director.load(source);
  director.seek(director.durationSec);
  assert.equal(director.stepFrame(-1), source.samples.at(-2).timeSec);
  assert.equal(director.stepFrame(1), source.samples.at(-1).timeSec);
  director.play(); director.update(NaN);
  assert.ok(Number.isFinite(director.progressSec));
});

test('replay cannot interrupt an active multiplayer room or a scene swap', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  sim.multiplayer = { active: true };
  assert.equal(await director.load(track()), false);
  sim.multiplayer.active = false;
  sim.startingFlight = true;
  assert.equal(await director.load(track()), false);
  assert.equal(sim.calls.fly, 0);
});

test('all speed presets advance simulation time and invalid metadata never changes the scene', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  const source = track(100);
  for (const metadata of [{}, { airport: 'elsewhere', aircraft: 'B738', scenario: 'cruise' },
    { airport: 'valley', aircraft: 'F16', scenario: 'valley', seed: NaN }]) {
    assert.equal(await director.load({ ...source, metadata }), false);
  }
  assert.equal(sim.calls.fly, 0);
  await director.load(source);
  for (const speed of [.3, .5, 1, 2, 3]) {
    director.seek(0); director.setSpeed(speed); director.play(); director.update(1);
    assert.equal(director.progressSec, speed);
  }
});

test('replay load and stop reset stale pilot physiological telemetry to nominal', async () => {
  const sim = fakeSim();
  // Simulate ending the sortie in G-LOC blackout
  sim.telemetry.pilot = {
    isGLOC: true,
    consciousness: 0.0,
    blackout: 1.0,
    redout: 0.0,
    gZ: 7.5,
  };
  const director = new ReplayDirector(sim);
  await director.load(track());

  assert.equal(sim.telemetry.pilot.isGLOC, false, 'Replay must clear prior G-LOC state');
  assert.equal(sim.telemetry.pilot.consciousness, 1.0, 'Replay must reset consciousness to 1.0');
  assert.equal(sim.telemetry.pilot.blackout, 0, 'Replay must clear blackout');

  // Stop replay should also leave pilot physiology reset
  sim.telemetry.pilot = { isGLOC: true, consciousness: 0.0 };
  director.stop();
  assert.equal(sim.telemetry.pilot.isGLOC, false, 'Stopping replay must leave pilot state nominal');
});

function crashStage(sim) {
  const log = [];
  sim.explosionSystem = {
    spawnExplosion(result, velocity) { log.push(['explode', result.type, result.point.toArray(), velocity.clone()]); },
    clear() { log.push(['clear-explosion']); },
  };
  sim.aircraft.triggerCrashVisuals = type => log.push(['crash-visuals', type]);
  sim.aircraft.resetCrashVisuals = () => log.push(['reset-visuals']);
  sim.aircraftBreakup = {
    spawn(aircraft, velocity) { log.push(['breakup', aircraft.group.position.toArray(), velocity.clone()]); },
    update(dt) { log.push(['debris', dt]); },
    clear() { log.push(['clear-debris']); },
  };
  sim.water = { ...sim.water, mesh: { visible: true }, waterLevel: 0 };
  return log;
}

test('a crashed sortie stages its impact at the marker and undoes it on a seek back (#648)', async () => {
  const sim = fakeSim();
  const log = crashStage(sim);
  const director = new ReplayDirector(sim);
  const source = track();
  const end = trackDuration(source);
  source.metadata.crash = { type: 'WATER', timeSec: end, speedKnots: 300 };
  await director.load(source);
  assert.deepEqual(log, [], 'nothing explodes before the impact');

  director.seek(end);
  const last = source.samples.at(-1);
  const [explode, visuals, breakup] = log;
  assert.deepEqual(explode.slice(0, 3), ['explode', 'WATER', [last.x, last.y, last.z]]);
  assert.deepEqual(visuals, ['crash-visuals', 'WATER']);
  assert.deepEqual(breakup[1], [last.x, last.y, last.z], 'debris leaves from the recorded impact pose');
  // The final two samples move (+10, +1, -5) every 0.2 s; the impact speed sets the magnitude.
  const velocity = breakup[2];
  assert.ok(Math.abs(velocity.length() - 300 / 1.94384) < 1e-6);
  assert.ok(velocity.x > 0 && velocity.y > 0 && velocity.z < 0);
  assert.ok(Math.abs(velocity.x / velocity.z + 2) < 1e-9);

  log.length = 0;
  director.update(0.05);
  const step = SIM_CONFIG.physics.fixedDt;
  assert.deepEqual(log, Array.from({ length: 6 }, () => ['debris', step]),
    'debris keeps flying while playback rests at the end, on the live physics step');

  log.length = 0;
  director.seek(1);
  assert.deepEqual(log, [['clear-explosion'], ['reset-visuals'], ['clear-debris']]);
  log.length = 0;
  director.update(0.05);
  assert.deepEqual(log, [], 'an intact airframe has no debris to advance');

  director.seek(end);
  log.length = 0;
  director.stop();
  assert.deepEqual(log, [['clear-explosion'], ['reset-visuals'], ['clear-debris']],
    'leaving playback never strands replay wreckage in the scene');
});

test('a recorded surface contact anchors the replayed impact effects (#1295)', async () => {
  const sim = fakeSim();
  crashStage(sim);
  const staged = [];
  sim.explosionSystem.spawnExplosion = result => staged.push(result);
  const director = new ReplayDirector(sim);
  const source = track();
  const end = trackDuration(source);
  source.metadata.crash = { type: 'BUILDING', timeSec: end, speedKnots: 110,
    point: [12.5, 40, -7.25], normal: [-1, 0, 0] };
  await director.load(source);
  director.seek(end);
  assert.equal(staged.length, 1);
  assert.deepEqual(staged[0].point.toArray(), [12.5, 40, -7.25], 'effects start at the contact, not the airframe origin');
  assert.deepEqual(staged[0].normal.toArray(), [-1, 0, 0]);
  director.stop();
});

test('the final crash impact is staged after the playback parks, so its burst is audible', async () => {
  const sim = fakeSim();
  const log = crashStage(sim);
  const audio = [];
  sim.audio = {
    setReplayPaused(paused) { audio.push(['park', paused]); },
    playRemoteExplosion(distance, isWater) { audio.push(['impact', isWater]); },
  };
  const director = new ReplayDirector(sim);
  const source = track();
  source.metadata.crash = { type: 'WATER', timeSec: trackDuration(source), speedKnots: 300 };
  await director.load(source);
  director.play();
  director.update(60);

  assert.equal(director.paused, true);
  assert.ok(log.some(entry => entry[0] === 'explode'), 'the impact still stages');
  assert.deepEqual(audio, [['park', true], ['park', false], ['park', true], ['impact', true]],
    'parking silences the bed before the impact burst, not the burst itself');
});

test('a track without a crash marker never stages one', async () => {
  const sim = fakeSim();
  const log = crashStage(sim);
  const director = new ReplayDirector(sim);
  const source = track();
  await director.load(source);
  director.seek(trackDuration(source));
  director.update(0.1);
  director.stop();
  assert.deepEqual(log, []);
});

test('a combat track opens in the director so the bandit shot plays without hunting for a camera', async () => {
  const sim = fakeSim();
  const director = new ReplayDirector(sim);
  const source = track();
  source.combat = {
    targets: [{ id: 1, callsign: 'BANDIT 1' }],
    banditSamples: [], missileSamples: [], events: [],
  };
  assert.equal(await director.load(source), true);
  assert.equal(sim.cameraSystem.mode, 9, 'recorded combat starts on the cinematic director');
  director.stop();
});

test('a replayed crash plays one distance-scaled burst per impact crossing', async () => {
  const sim = fakeSim();
  const log = crashStage(sim);
  sim.camera = { position: new Vector3(0, 0, 0) };
  const sounds = [];
  sim.audio = {
    playRemoteExplosion(distance, isWater) { sounds.push({ distance, isWater }); },
  };
  const director = new ReplayDirector(sim);
  const source = track();
  source.metadata.crash = { type: 'WATER', timeSec: 2.0, speedKnots: 200 };
  await director.load(source);
  assert.equal(sounds.length, 0, 'nothing is heard before the impact');

  director.seek(2.0);
  assert.equal(sounds.length, 1, 'reaching the marker plays the impact');
  assert.equal(sounds[0].isWater, true, 'water impacts use the water timbre');
  const expected = sim.camera.position.distanceTo(sim.position);
  assert.ok(Math.abs(sounds[0].distance - expected) < 1e-6, 'the mix uses the replay camera distance');

  director.update(0.1);
  assert.equal(sounds.length, 1, 'a resting playhead does not repeat the burst');

  director.seek(1);
  log.length = 0;
  director.seek(2.0);
  assert.equal(sounds.length, 2, 'scrubbing back and across the impact stages it again');
  director.stop();
});

test('a legacy crash marker rounded past the last sample still stages at the end (#724)', async () => {
  const sim = fakeSim();
  const log = crashStage(sim);
  const director = new ReplayDirector(sim);
  const source = track();
  source.metadata.crash = { type: 'TERRAIN', timeSec: trackDuration(source) + 0.0005, speedKnots: 250 };
  await director.load(source);
  director.seek(trackDuration(source));
  assert.ok(log.some(entry => entry[0] === 'explode'), 'the impact still stages at the end of playback');
  director.stop();
});

test('room replay crashes sound once per impact crossing, not once per seek (#724)', async () => {
  const f = roomFixture();
  const sounds = [];
  f.sim.camera = { position: new Vector3(0, 0, 0) };
  f.sim.audio = { playRemoteExplosion(distance, isWater) { sounds.push({ distance, isWater }); } };
  await f.director.load(f.source);
  f.director.seek(5.5);
  assert.equal(sounds.length, 1, 'reaching the crash plays one burst');
  assert.equal(sounds[0].isWater, true, 'water impacts use the water timbre');
  const event = f.effects[1].event;
  const expected = f.sim.camera.position.distanceTo(event.position);
  assert.ok(Math.abs(sounds[0].distance - expected) < 1e-6, 'the mix uses the replay camera distance');
  f.director.seek(5.7);
  f.director.seek(5.2);
  assert.equal(sounds.length, 1, 'seeks inside the wreckage rebuild visuals without replaying audio');
  f.director.seek(1);
  f.director.seek(5.5);
  assert.equal(sounds.length, 2, 'leaving the impact and crossing it again stages it again');
  f.director.stop();
});

test('replay load restores customOrigin and placeLabel metadata for distant map flights', async () => {
  const sim = fakeSim();
  const originCalls = [];
  sim.setCustomWorldOrigin = origin => { originCalls.push(origin); };
  sim.syncUnifiedWorld = () => {};
  const director = new ReplayDirector(sim);
  const chadOrigin = { latitude: 21.77655, longitude: 19.20233 };
  const source = track(20);
  source.metadata.airport = 'incheon';
  source.metadata.scenario = 'cruise';
  source.metadata.customOrigin = chadOrigin;
  source.metadata.placeLabel = '21.78°N, 19.20°E';
  assert.equal(await director.load(source), true);
  assert.deepEqual(originCalls.at(-1), chadOrigin);
  assert.deepEqual(sim.activeMapPlace, { label: '21.78°N, 19.20°E', code: null });
  director.stop();

  const regional = track(20);
  regional.metadata.airport = 'incheon';
  regional.metadata.scenario = 'runway';
  assert.equal(await director.load(regional), true);
  assert.equal(originCalls.at(-1), null);
  assert.equal(sim.activeMapPlace, null);
  director.stop();
});

test('replay load reloads and holds recorded external airport after restoring customOrigin', async () => {
  const sim = fakeSim();
  const events = [];
  let loaded = false;
  let loadingDuringEnsure = false;
  const director = new ReplayDirector(sim);
  sim.airportStreamer = {
    resetForOriginChange() { events.push('reset'); loaded = false; },
    setHome(code) { events.push(['setHome', code]); },
    holdDestination(code) { events.push(['hold', code]); },
    releaseDestinationHold() { events.push('releaseHold'); },
    releaseGroundHold() { events.push('releaseGround'); },
    ensure(code, opts) {
      events.push(['ensure', code, opts?.tileId ?? null]);
      return Promise.resolve().then(() => {
        loadingDuringEnsure = director.loading === true;
        loaded = true;
        return true;
      });
    },
  };
  sim.setCustomWorldOrigin = origin => {
    events.push(['origin', origin]);
    sim.airportStreamer.resetForOriginChange();
  };
  sim.syncUnifiedWorld = () => { events.push('syncWorld'); };

  const jfkOrigin = { latitude: 40.6398, longitude: -73.7789 };
  const source = track(20);
  source.metadata.airport = 'incheon';
  source.metadata.scenario = 'runway';
  source.metadata.customOrigin = jfkOrigin;
  source.metadata.airportCode = 'KJFK';
  source.metadata.airportTileId = '12-34';
  source.metadata.placeLabel = 'KJFK · John F. Kennedy Intl';

  assert.equal(await director.load(source), true);
  assert.equal(loadingDuringEnsure, true, 'director.loading stays true while awaiting recorded airport load');
  assert.equal(director.loading, false, 'director.loading clears once replay is armed');
  assert.equal(loaded, true, 'recorded external airport finishes loading before replay starts');
  assert.deepEqual(sim.activeMapPlace, {
    label: 'KJFK · John F. Kennedy Intl',
    code: 'KJFK',
    tileId: '12-34',
  });
  const resetIdx = events.indexOf('reset');
  const setHomeIdx = events.findIndex(e => Array.isArray(e) && e[0] === 'setHome' && e[1] === 'KJFK');
  const holdIdx = events.findIndex(e => Array.isArray(e) && e[0] === 'hold' && e[1] === 'KJFK');
  const ensureIdx = events.findIndex(e => Array.isArray(e) && e[0] === 'ensure' && e[1] === 'KJFK' && e[2] === '12-34');
  assert.ok(resetIdx >= 0 && setHomeIdx > resetIdx, 'setHome runs after origin reset clears previous home');
  assert.ok(holdIdx > resetIdx && ensureIdx > holdIdx, 'airport is held and ensured with tileId after reset');

  director.stop();
  assert.ok(events.includes('releaseHold'), 'stopping replay releases destination hold');
});

test('starting another flight during slow replay airport load cancels the pending replay load', async () => {
  const sim = fakeSim();
  let resolveEnsure;
  let holdsReleased = 0;
  sim.airportStreamer = {
    resetForOriginChange() {},
    setHome() {},
    holdDestination() {},
    releaseDestinationHold() { holdsReleased++; },
    releaseGroundHold() {},
    ensure() {
      return new Promise(resolve => { resolveEnsure = resolve; });
    },
  };
  sim.setCustomWorldOrigin = () => {};
  sim.syncUnifiedWorld = () => {};

  const director = new ReplayDirector(sim);
  const source = track(20);
  source.metadata.airport = 'incheon';
  source.metadata.scenario = 'runway';
  source.metadata.customOrigin = { latitude: 40.6398, longitude: -73.7789 };
  source.metadata.airportCode = 'KJFK';
  source.metadata.airportTileId = '12-34';

  const loadPromise = director.load(source);
  // Let sim.fly() finish so load() reaches _prepareReplayAirport().
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(director.loading, true, 'replay is awaiting recorded airport');

  // Simulate user returning to lobby and starting a new live sortie before ensure() resolves.
  director.stop();
  sim.flightRecorder.active = true;
  sim.replayRecorder.active = true;
  sim.controls.setAircraftControlsDisabled(false);

  const ok = await loadPromise;
  resolveEnsure?.(true);
  assert.equal(ok, false, 'cancelled replay load resolves to false immediately');
  assert.equal(director.active, false, 'cancelled replay never activates');
  assert.equal(director.loading, false, 'cancelled replay clears loading immediately');
  assert.ok(holdsReleased >= 1, 'cancelled replay releases airport destination hold');
  assert.equal(sim.flightRecorder.active, true, 'new live sortie recorder remains active');
  assert.equal(sim.controls.aircraftControlsDisabled, false, 'new live sortie keeps aircraft controls enabled');
});
