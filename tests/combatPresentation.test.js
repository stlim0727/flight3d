import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { presentCombatEvent, syncCombatAudio } from '../src/weapons/combatPresentation.js';
import { CombatReplayPlayback } from '../src/replay/CombatReplayPlayback.js';
import { AirToAirMissileSystem } from '../src/weapons/AirToAirMissileSystem.js';
import { ReplayRecorder } from '../src/core/ReplayRecorder.js';
import { decodeTrack, encodeTrack } from '../src/replay/ReplayCodec.js';

test('presentCombatEvent handles live and replay event shapes uniformly', () => {
  const calls = [];
  const view = {
    spawnExplosion(sys, payload) {
      calls.push(['explosion', sys, payload.position.toArray(), payload.velocity.toArray(), payload.target?.id ?? null]);
    },
  };
  const audio = {
    playMissileLaunch() { calls.push(['launch']); },
    playLockTone() { calls.push(['lock']); },
    playRemoteExplosion(distance, isWater) { calls.push(['remoteExplosion', Math.round(distance), isWater]); },
  };
  const camera = { position: new THREE.Vector3(0, 0, 0) };
  const explosionSystem = { tag: 'fx' };

  assert.equal(presentCombatEvent({ type: 'launch' }, { audio }), 'launch');
  assert.equal(presentCombatEvent({ kind: 'launch' }, { audio }), 'launch');
  assert.equal(presentCombatEvent({ type: 'lock' }, { audio }), 'lock');
  assert.equal(presentCombatEvent({
    kind: 'detonation',
    x: 3, y: 4, z: 0,
    vx: 10, vy: 20, vz: 30,
    surface: false,
  }, { view, explosionSystem, audio, camera }), 'detonation');
  assert.equal(presentCombatEvent({
    type: 'detonation',
    target: { id: 7 },
    position: new THREE.Vector3(0, 0, 10),
    velocity: new THREE.Vector3(1, 2, 3),
    surface: true,
  }, { view, explosionSystem, audio, camera }), 'detonation');

  assert.deepEqual(calls, [
    ['launch'],
    ['launch'],
    ['lock'],
    ['explosion', explosionSystem, [3, 4, 0], [10, 20, 30], null],
    ['remoteExplosion', 5, false],
    ['explosion', explosionSystem, [0, 0, 10], [1, 2, 3], 7],
    ['remoteExplosion', 10, true],
  ]);
});

test('CombatReplayPlayback plays launch and detonation audio once per pass', () => {
  const launches = [];
  const explosions = [];
  const audio = {
    playMissileLaunch() { launches.push(true); },
    playRemoteExplosion(distance, isWater) { explosions.push({ distance, isWater }); },
  };
  const scene = { add() {}, remove() {} };
  const playback = new CombatReplayPlayback({
    scene,
    camera: { position: new THREE.Vector3(0, 0, 0) },
    explosionSystem: { spawnExplosion() {} },
    audio,
  });

  playback.load({
    targets: [{ callsign: 'BANDIT 1' }],
    banditSamples: [{ timeSec: 0, rails: 0x3f, targets: [{ x: 100, y: 1000, z: 0, headingRad: 0, alive: true }] }],
    missileSamples: [{ timeSec: 1, id: 1, typeId: 'AIM9X', x: 0, y: 1000, z: 0, quat: [0, 0, 0, 1], powered: true }],
    events: [
      { timeSec: 1.0, kind: 'launch', missileId: 1, x: 0, y: 1000, z: 0, vx: 0, vy: 0, vz: 0 },
      { timeSec: 2.0, kind: 'detonation', missileId: 1, surface: false, x: 30, y: 40, z: 0, vx: 0, vy: 0, vz: 0 },
    ],
  });

  playback.update(0.1, 1.1);
  playback.update(0.1, 1.5);
  assert.equal(launches.length, 1);
  assert.equal(explosions.length, 0);

  playback.update(0.1, 2.1);
  assert.equal(launches.length, 1);
  assert.equal(explosions.length, 1);
  assert.equal(Math.round(explosions[0].distance), 50);
  assert.equal(explosions[0].isWater, false);
});

test('AirToAirMissileSystem.reset() resets elapsed to zero', () => {
  const sys = new AirToAirMissileSystem();
  sys.update(1.5, { position: new THREE.Vector3(), velocity: new THREE.Vector3(), quaternion: new THREE.Quaternion(), onGround: false });
  assert.ok(sys.elapsed > 1.0);
  sys.reset();
  assert.equal(sys.elapsed, 0);
});

test('ReplayRecorder and ReplayCodec round-trip targetId on kill events', () => {
  const recorder = new ReplayRecorder();
  recorder.start({ airport: 'coastal', aircraft: 'F16', scenario: 'cruise' });
  recorder.elapsed = 12.5;
  recorder.recordCombatEvent({
    type: 'kill',
    missile: { id: 2 },
    target: { id: 2 },
    hitZone: 'fuselage',
    position: new THREE.Vector3(100, 1000, -200),
    velocity: new THREE.Vector3(0, 0, -100),
  });
  const baseSample = {
    timeSec: 0, x: 0, y: 1000, z: 0, quat: [0, 0, 0, 1],
    airspeedKnots: 300, verticalSpeedFpm: 0, headingDeg: 0, pitchDeg: 0, rollDeg: 0,
    throttle: 0.8, flaps: 0, gearState: 0, speedbrake: 0, onGround: false,
    compressions: { nose: 0, mainLeft: 0, mainRight: 0 },
    gearDamage: {}, bodyDamage: {}, engine1: { n1: 0.8, egt: 500, fuelFlow: 1 }, engine2: { n1: 0, egt: 0, fuelFlow: 0 },
  };
  const track = {
    intervalSec: 0.2,
    durationSec: 15,
    metadata: { airport: 'coastal', aircraft: 'F16', scenario: 'cruise', gearIds: [], bodyIds: [] },
    samples: [baseSample, { ...baseSample, timeSec: 15 }],
    gearIds: [],
    bodyIds: [],
    combat: recorder.combat,
  };
  const decoded = decodeTrack(encodeTrack(track));
  const killEvent = decoded.combat.events.find(e => e.kind === 'kill');
  assert.ok(killEvent);
  assert.equal(killEvent.targetId, 2);
});

test('live and recorded countermeasure dispensers play distance-scaled flare and chaff audio', () => {
  const calls = [];
  const audio = {
    playFlareDispense(distance) { calls.push(['flare', Math.round(distance)]); },
    playChaffDispense(distance) { calls.push(['chaff', Math.round(distance)]); },
  };
  const camera = { position: new THREE.Vector3(0, 0, 0) };
  // Live events carry the decoy object; nothing in the cockpit is silent about it.
  const flare = { type: 'flare', position: new THREE.Vector3(0, 0, -300) };
  assert.equal(presentCombatEvent({ type: 'flare_dispense', flare, target: { id: 1 } }, { audio, camera }),
    'flare_dispense');
  const chaff = { type: 'chaff', position: new THREE.Vector3(0, 0, -400) };
  assert.equal(presentCombatEvent({ type: 'chaff_dispense', chaff }, { audio, camera }), 'chaff_dispense');
  // Recorded events are scalars with a decoy type.
  assert.equal(presentCombatEvent({ kind: 'decoy_dispense', decoyType: 'flare', x: 0, y: 0, z: -500 }, { audio, camera }),
    'decoy_dispense');
  assert.equal(presentCombatEvent({ kind: 'decoy_dispense', decoyType: 'chaff', x: 0, y: 0, z: -1200 }, { audio, camera }),
    'decoy_dispense');
  assert.deepEqual(calls, [['flare', 300], ['chaff', 400], ['flare', 500], ['chaff', 1200]]);
});

test('syncCombatAudio forwards missiles only when unpaused and launch passes camera distance (#784)', () => {
  const flightCalls = [];
  const launchDists = [];
  const audio = {
    syncMissileFlight(missiles, pos) { flightCalls.push({ count: missiles.length, pos }); },
    playMissileLaunch(dist) { launchDists.push(dist); },
  };
  const camera = { position: new THREE.Vector3(0, 0, 0) };
  presentCombatEvent({ kind: 'launch', x: 300, y: 400, z: 0 }, { audio, camera });
  presentCombatEvent({ type: 'launch', missile: { position: new THREE.Vector3(0, 600, 800) } }, { audio, camera });
  assert.deepEqual(launchDists, [500, 1000]);

  syncCombatAudio({ missiles: [{ alive: true }] }, { audio, camera, paused: false });
  syncCombatAudio({ missiles: [{ alive: true }] }, { audio, camera, paused: true });
  assert.deepEqual(flightCalls.map(c => c.count), [1, 0]);
});

test('syncCombatAudio feeds bandit engines to the spatial layer and stops them when paused (#862)', () => {
  const calls = [];
  const audio = {
    syncMissileFlight() {},
    syncRemoteEngines(targets, camera) {
      calls.push({ count: targets.length, sameCamera: camera?.tag === 'cam' });
    },
  };
  const camera = { tag: 'cam', position: new THREE.Vector3(0, 1000, 0) };
  const targets = [{ alive: true }, { alive: true }];
  syncCombatAudio({ missiles: [], targets }, { audio, camera, paused: false });
  syncCombatAudio({ missiles: [], targets }, { audio, camera, paused: true });
  assert.deepEqual(calls, [{ count: 2, sameCamera: true }, { count: 0, sameCamera: true }]);
});

test('presentCombatEvent routes aaBurst to spatial AA burst audio', () => {
  const calls = [];
  const audio = {
    playAntiAirBurst(distance, options) { calls.push([Math.round(distance), options]); },
  };
  const camera = { position: new THREE.Vector3(0, 0, 0) };
  assert.equal(presentCombatEvent({
    type: 'aaBurst',
    position: new THREE.Vector3(0, 0, 500),
    heavy: true,
    rounds: 1,
  }, { audio, camera }), 'aaBurst');
  assert.deepEqual(calls, [[500, { heavy: true, rounds: 1 }]]);
});

test('syncCombatAudio forwards antiAirVessels to syncAntiAirWhiz and syncCarrierAlert unless paused', () => {
  const whizCalls = [];
  const alertCalls = [];
  const audio = {
    syncMissileFlight() {},
    syncRemoteEngines() {},
    syncAntiAirWhiz(vessels, camPos) {
      whizCalls.push({ count: vessels.length, samePos: camPos?.z === 42 });
    },
    syncCarrierAlert(vessels, camPos) {
      alertCalls.push({ count: vessels.length, samePos: camPos?.z === 42 });
    },
  };
  const camera = { position: new THREE.Vector3(0, 0, 42) };
  const antiAirVessels = [{ id: 'cv6', antiAir: [] }];
  syncCombatAudio({ missiles: [], targets: [], antiAirVessels }, { audio, camera, paused: false });
  syncCombatAudio({ missiles: [], targets: [], antiAirVessels }, { audio, camera, paused: true });
  assert.deepEqual(whizCalls, [{ count: 1, samePos: true }, { count: 0, samePos: true }]);
  assert.deepEqual(alertCalls, [{ count: 1, samePos: true }, { count: 0, samePos: true }]);
});

test('CombatSoundEffects.syncAntiAirWhiz triggers once per passing bullet and resets on pooled reuse', async () => {
  const { CombatSoundEffects } = await import('../src/audio/nodes/CombatSoundEffects.js');
  const ctx = { currentTime: 1 };
  const fx = new CombatSoundEffects(ctx, {}, {}, () => {});
  const whizzes = [];
  fx.playAntiAirWhiz = (dist, options) => whizzes.push({ dist: Math.round(dist), heavy: options.heavy });

  const cam = new THREE.Vector3(0, 100, 0);
  const bullet = {
    alive: true,
    age: 0.2,
    position: new THREE.Vector3(0, 100, 20),
    velocity: new THREE.Vector3(0, 0, -800),
    spec: { projectileDiameterM: 0.02 },
  };
  const vessels = [{ antiAir: [{ gun: { bullets: [bullet] } }] }];

  // Approaching: dot > 0, no whiz yet.
  fx.syncAntiAirWhiz(vessels, cam, false, 1);
  assert.equal(whizzes.length, 0);

  // Just passed camera by 12m laterally and 8m past: triggers once.
  ctx.currentTime = 1.03;
  bullet.age = 0.23;
  bullet.position.set(12, 100, -8);
  fx.syncAntiAirWhiz(vessels, cam, false, 1);
  assert.deepEqual(whizzes, [{ dist: 12, heavy: false }]);

  // Next frame of same flight: does not re-trigger.
  ctx.currentTime = 1.04;
  bullet.age = 0.24;
  bullet.position.set(12, 100, -16);
  fx.syncAntiAirWhiz(vessels, cam, false, 1);
  assert.equal(whizzes.length, 1);

  // Pooled reuse observed early (age=0.05 < 0.24), then passes at a GREATER age (0.30 > 0.23) across 100ms frame.
  ctx.currentTime = 1.06;
  bullet.age = 0.05;
  bullet.position.set(0, 140, 200);
  bullet.spec.projectileDiameterM = 0.127;
  fx.syncAntiAirWhiz(vessels, cam, false, 1);
  assert.equal(whizzes.length, 1);

  ctx.currentTime = 1.16;
  bullet.age = 0.30;
  bullet.position.set(0, 140, -80); // 100ms past closest approach at 800 m/s
  fx.syncAntiAirWhiz(vessels, cam, false, 1);
  assert.deepEqual(whizzes, [{ dist: 12, heavy: false }, { dist: 40, heavy: true }]);
});

test('CombatSoundEffects.playAntiAirWhiz synthesizes noise sweep and snap without error', async () => {
  const { CombatSoundEffects } = await import('../src/audio/nodes/CombatSoundEffects.js');
  const param = () => ({ setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  let started = 0;
  const ctx = {
    currentTime: 2,
    sampleRate: 44100,
    createBuffer: (ch, len) => ({ getChannelData: () => new Float32Array(len) }),
    createBufferSource: () => ({ buffer: null, loop: false, connect() {}, start() { started += 1; }, stop() {} }),
    createBiquadFilter: () => ({ type: '', Q: param(), frequency: param(), connect() {} }),
    createGain: () => ({ gain: param(), connect() {} }),
  };
  const fx = new CombatSoundEffects(ctx, {}, {}, () => {});
  fx.playAntiAirWhiz(10, { heavy: false }, false, 1);
  assert.equal(started, 2); // sweep + supersonic snap
});

test('CombatSoundEffects.syncCarrierAlert fires General Quarters once per engagement within 2500m', async () => {
  const { CombatSoundEffects } = await import('../src/audio/nodes/CombatSoundEffects.js');
  const ctx = { currentTime: 100 };
  const fx = new CombatSoundEffects(ctx, {}, {}, () => {});
  const alerts = [];
  fx.playCarrierGeneralQuarters = distance => alerts.push(Math.round(distance));

  const cam = new THREE.Vector3(0, 50, 300);
  const vessels = [{
    id: 'usn-carrier',
    position: new THREE.Vector3(0, 0, 0),
    antiAir: [{ aim: { targetId: null } }],
  }];

  // No target tracked: no alert.
  fx.syncCarrierAlert(vessels, cam, false, 1);
  assert.equal(alerts.length, 0);

  // Target acquired within 2500m: triggers once.
  vessels[0].antiAir[0].aim.targetId = 'val-1';
  fx.syncCarrierAlert(vessels, cam, false, 1);
  assert.deepEqual(alerts, [304]);

  // Still engaged next frame: does not re-trigger.
  ctx.currentTime = 101;
  fx.syncCarrierAlert(vessels, cam, false, 1);
  assert.equal(alerts.length, 1);

  // Drops target, re-acquires within 25s cooldown: still suppressed.
  vessels[0].antiAir[0].aim.targetId = null;
  fx.syncCarrierAlert(vessels, cam, false, 1);
  ctx.currentTime = 110;
  vessels[0].antiAir[0].aim.targetId = 'val-2';
  fx.syncCarrierAlert(vessels, cam, false, 1);
  assert.equal(alerts.length, 1);

  // Drops target, re-acquires after 25s cooldown: triggers again.
  vessels[0].antiAir[0].aim.targetId = null;
  fx.syncCarrierAlert(vessels, cam, false, 1);
  ctx.currentTime = 130;
  vessels[0].antiAir[0].aim.targetId = 'val-3';
  fx.syncCarrierAlert(vessels, cam, false, 1);
  assert.deepEqual(alerts, [304, 304]);
});

test('presentCombatEvent routes aaHit, playerGunHit, and gun damage to playBulletHit', () => {
  const hits = [];
  const audio = {
    playBulletHit(distance, options) { hits.push({ distance: Math.round(distance), options }); },
  };
  const camera = { position: new THREE.Vector3(0, 0, 0) };
  assert.equal(presentCombatEvent({
    type: 'aaHit',
    position: new THREE.Vector3(0, 0, 200),
    amount: 0.012,
    target: { isPlayer: false },
  }, { audio, camera }), 'aaHit');
  assert.equal(presentCombatEvent({
    type: 'playerGunHit',
    position: new THREE.Vector3(0, 0, 2),
  }, { audio, camera }), 'playerGunHit');
  assert.equal(presentCombatEvent({
    type: 'damage',
    source: 'gun',
    position: new THREE.Vector3(0, 0, 100),
  }, { audio, camera }), 'damage');
  assert.deepEqual(hits, [
    { distance: 200, options: { isPlayer: false, heavy: true } },
    { distance: 2, options: { isPlayer: true, heavy: false } },
    { distance: 100, options: { isPlayer: false, heavy: false } },
  ]);
});

test('CombatSoundEffects.playBulletHit synthesizes impact thud, crack, and metallic ping with cooldown', async () => {
  const { CombatSoundEffects } = await import('../src/audio/nodes/CombatSoundEffects.js');
  const param = () => ({ setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  let started = 0;
  const ctx = {
    currentTime: 5,
    sampleRate: 44100,
    createBuffer: (ch, len) => ({ getChannelData: () => new Float32Array(len) }),
    createBufferSource: () => ({ buffer: null, connect() {}, start() { started += 1; }, stop() {} }),
    createOscillator: () => ({ type: '', frequency: param(), connect() {}, start() { started += 1; }, stop() {} }),
    createBiquadFilter: () => ({ type: '', Q: param(), frequency: param(), connect() {} }),
    createGain: () => ({ gain: param(), connect() {} }),
  };
  const fx = new CombatSoundEffects(ctx, {}, {}, () => {});
  fx.playBulletHit(1500, { heavy: false }, false, 1); // beyond 1200m cutoff
  assert.equal(started, 0);

  fx.playBulletHit(10, { isPlayer: true, heavy: false }, false, 1);
  assert.equal(started, 3); // thud + crack + metallic ping

  ctx.currentTime = 5.02; // within 45ms cooldown
  fx.playBulletHit(10, { isPlayer: true, heavy: false }, false, 1);
  assert.equal(started, 3);
});

test('presentCombatEvent routes lethal gun/AA kills through playBulletHit and onKill', () => {
  const hits = [];
  const kills = [];
  const audio = {
    playBulletHit(distance, options) { hits.push({ distance: Math.round(distance), options }); },
  };
  const camera = { position: new THREE.Vector3(0, 0, 0) };
  presentCombatEvent({
    type: 'kill',
    source: 'gun',
    position: new THREE.Vector3(0, 0, 150),
  }, { audio, camera, onKill: e => kills.push(e.type) });
  presentCombatEvent({
    type: 'kill',
    source: 'antiAir',
    amount: 0.012,
    position: new THREE.Vector3(0, 0, 300),
  }, { audio, camera, onKill: e => kills.push(e.type) });
  assert.deepEqual(kills, ['kill', 'kill']);
  assert.deepEqual(hits, [
    { distance: 150, options: { isPlayer: false, heavy: false } },
    { distance: 300, options: { isPlayer: false, heavy: true } },
  ]);
});

test('ReplayRecorder and ReplayCodec preserve hit source on damage and kill events', async () => {
  const { ReplayRecorder } = await import('../src/core/ReplayRecorder.js');
  const { encodeTrack, decodeTrack } = await import('../src/replay/ReplayCodec.js');
  const recorder = new ReplayRecorder();
  recorder.start({ airport: 'coastal', aircraft: 'F16', scenario: 'cruise', gearIds: [], bodyIds: [] });
  recorder.recordCombatEvent({
    type: 'damage',
    source: 'antiAir',
    target: { id: 3, damage: 0.25 },
    hitZone: 'wingL',
    amount: 0.012,
    position: { x: 10, y: 200, z: -50 },
  });
  recorder.recordCombatEvent({
    type: 'kill',
    source: 'gun',
    target: { id: 4, damage: 1 },
    hitZone: 'fuselage',
    amount: 0.2,
    position: { x: 20, y: 250, z: -80 },
  });
  const baseSample = {
    timeSec: 0, x: 0, y: 100, z: 0, qx: 0, qy: 0, qz: 0, qw: 1,
    vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0,
    airspeedKt: 250, aoaDeg: 2, throttle: 0.8, flaps: 0, gear: 0,
    compressions: {}, gearDamage: {}, bodyDamage: {},
    engine1: { n1: 0.8, egt: 500, fuelFlow: 1 }, engine2: { n1: 0, egt: 0, fuelFlow: 0 },
  };
  const decoded = decodeTrack(encodeTrack({
    intervalSec: 0.2,
    durationSec: 1,
    metadata: { airport: 'coastal', aircraft: 'F16', scenario: 'cruise', gearIds: [], bodyIds: [] },
    samples: [baseSample, { ...baseSample, timeSec: 1 }],
    gearIds: [],
    bodyIds: [],
    combat: recorder.combat,
  }));
  assert.equal(decoded.combat.events[0].source, 'antiAir');
  assert.equal(decoded.combat.events[0].hitZone, 'wingL');
  assert.equal(decoded.combat.events[1].source, 'gun');
  assert.equal(decoded.combat.events[1].hitZone, 'fuselage');
});
