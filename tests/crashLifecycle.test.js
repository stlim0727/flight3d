import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CrashAftermath } from '../src/effects/CrashAftermath.js';
import { AircraftBreakup } from '../src/effects/AircraftBreakup.js';
import { ExplosionSystem } from '../src/effects/ExplosionSystem.js';
import { PhysicsIntegratorMethods } from '../src/core/PhysicsIntegrator.js';
import { advanceCrashScene } from '../src/core/physicsTiming.js';
import { ReplayRecorder } from '../src/core/ReplayRecorder.js';
import { ReplayDirector } from '../src/director/ReplayDirector.js';
import { SIM_CONFIG } from '../src/config/simConfig.js';

const DT = SIM_CONFIG.physics.fixedDt;
const flat = { getHeight: () => 0, getNormal: () => new THREE.Vector3(0, 1, 0) };
const IMPACT = new THREE.Vector3(0, 3, 0);
const VELOCITY = new THREE.Vector3(70, -40, 8);

function withSparkTexture(fn) {
  const original = ExplosionSystem.prototype.createSparkTexture;
  ExplosionSystem.prototype.createSparkTexture = () => new THREE.Texture();
  try {
    return fn();
  } finally {
    ExplosionSystem.prototype.createSparkTexture = original;
  }
}

function airframe(scene) {
  const group = new THREE.Group();
  const exterior = new THREE.Group();
  exterior.add(new THREE.Mesh(new THREE.BoxGeometry(11, 2, 8, 4, 1, 8), new THREE.MeshStandardMaterial()));
  group.add(exterior);
  scene.add(group);
  return {
    group, gltfGroup: exterior, setCockpitMode() {},
    crashed: [], triggerCrashVisuals(type) { this.crashed.push(type); }, resetCrashVisuals() {},
  };
}

/** The crash-scene parts of a simulator, with real effects on a flat field. */
function crashScene() {
  const scene = new THREE.Scene();
  const aircraft = airframe(scene);
  aircraft.group.position.copy(IMPACT);
  aircraft.group.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
  aircraft.group.updateMatrixWorld(true);
  return {
    scene,
    aircraft,
    position: IMPACT.clone(),
    quaternion: aircraft.group.quaternion.clone(),
    physicsDt: DT,
    currentTerrain: flat,
    water: { mesh: { visible: false }, waterLevel: 0 },
    aero: { wingspan: 35.8 },
    explosionSystem: new ExplosionSystem(scene, flat),
    aircraftBreakup: new AircraftBreakup(scene),
    crashAftermath: new CrashAftermath(scene),
  };
}

/** A local simulator around `crashScene` that can crash and reset. */
function liveSim() {
  const sim = Object.assign(Object.create(PhysicsIntegratorMethods.prototype), crashScene(), {
    isCrashed: false,
    totalSimTime: 37.25,
    linearVelocity: new THREE.Vector3(),
    flightWarnings: { reset() {} },
    telemetry: {},
    audio: { playExplosion() {}, reset() {} },
    cameraSystem: { beginCrashView() {}, addTrauma() {}, endCrashView() {} },
    autopilot: { disengage() {} },
    engines: { setThrottle() {}, fuelKg: 18000, fuelCapacityKg: 20000 },
    controls: {},
    presentDebrisContacts() {},
  });
  return sim;
}

function sceneState(sim) {
  const explosions = sim.explosionSystem;
  return {
    aftermath: sim.crashAftermath.snapshot(),
    pieces: sim.aircraftBreakup.pieces.map(p => [...p.object.position.toArray(), ...p.object.quaternion.toArray()]),
    wrecks: explosions.persistentWreckages.map(w => ({ fire: w.fire, duration: w.duration, timer: w.timer, size: w.size })),
  };
}

function visibleEffects(sim) {
  const explosions = sim.explosionSystem;
  const aftermath = sim.crashAftermath.snapshot();
  return {
    particles: explosions.fireballs.length + explosions.smokePuffs.length + explosions.debrisParticles.length
      + explosions.cometDebris.length + explosions.waterPlumes.length + explosions.shockwaves.length
      + explosions.contactFlashes.length + explosions.impactMarks.length,
    wrecks: explosions.persistentWreckages.length + explosions.persistentWaterWreckages.length,
    pieces: sim.aircraftBreakup.pieces.length + sim.aircraftBreakup.persistentPieces.length,
    marks: aftermath.foam.length + aftermath.trail.length + aftermath.contacts.length,
    sprites: explosions.group.children.filter(child => !child.isLight).length,
  };
}

test('a local reset clears the whole crash scene at once; a remote wreck smokes on', () => withSparkTexture(() => {
  const sim = liveSim();
  sim.triggerCrash({ type: 'TERRAIN', point: IMPACT.clone() }, VELOCITY.clone());
  for (let i = 0; i < 3 / DT; i++) advanceCrashScene(sim);
  for (let i = 0; i < 20; i++) sim.explosionSystem.update(0.05);
  // A remote pilot's crash in the same scene (the shared explosion system).
  sim.explosionSystem.spawnExplosion({ type: 'TERRAIN', point: new THREE.Vector3(500, 0, 0), speedKnots: 120 },
    new THREE.Vector3(60, -10, 0), { remote: true });
  const before = visibleEffects(sim);
  assert.ok(before.particles > 0 && before.wrecks === 2 && before.pieces > 0 && before.marks > 0, JSON.stringify(before));

  sim.clearCrashState();
  const after = visibleEffects(sim);
  assert.deepEqual({ ...after, wrecks: undefined, sprites: undefined },
    { particles: 0, wrecks: undefined, pieces: 0, marks: 0, sprites: undefined }, JSON.stringify(after));
  assert.equal(sim.explosionSystem.persistentWreckages.length, 1, 'only the remote wreck remains');
  assert.equal(sim.explosionSystem.persistentWreckages[0].remote, true);
  assert.equal(after.sprites, 0, 'no sprite or decal is left in the scene');
  assert.equal(sim.aircraftBreakup.persistentPieces.length, 0, 'no cloned wreckage outlives a local reset');
  assert.equal(sim.crashAftermath.active, false);
  // The scene holds no crash geometry: only the effect groups and the airframe.
  const loose = sim.scene.children.filter(child =>
    child !== sim.aircraft.group && child !== sim.explosionSystem.group && child !== sim.crashAftermath.group);
  assert.deepEqual(loose.map(child => child.name), []);
  // Nothing comes back on later frames.
  for (let i = 0; i < 40; i++) sim.explosionSystem.update(0.05);
  assert.equal(sim.explosionSystem.fireballs.length, 0, 'the local fire does not relight');
  assert.ok(sim.explosionSystem.smokePuffs.length > 0, 'the remote wreck still smokes');
}));

function recordedMarker(crashResult) {
  const recorder = new ReplayRecorder();
  recorder.start({});
  recorder.elapsed = 37.25;
  recorder.markCrash(crashResult);
  return recorder.metadata.crash;
}

/** A replay director over a fresh crash scene, staged from `marker`. */
function replay(marker, samples = []) {
  const sim = crashScene();
  // Playback holds the track's last pose, a little off the impact pose.
  sim.position.set(-3, 9, 2);
  sim.audio = { playRemoteExplosion() {} };
  const director = new ReplayDirector(sim);
  director.track = { metadata: { crash: marker }, samples };
  director.progressSec = marker.timeSec;
  director._syncCrash();
  return { sim, director };
}

function playFrames(director, seconds, frame) {
  for (let t = 0; t < seconds - 1e-9; t += frame) director.advanceCrash(Math.min(frame, seconds - t));
}

test('a replay stages the live crash scene from its marker and matches it on the physics step', () => withSparkTexture(() => {
  const live = liveSim();
  const crashResult = { type: 'TERRAIN', point: IMPACT.clone(), speedKnots: 160 };
  live.triggerCrash(crashResult, VELOCITY.clone());
  const marker = recordedMarker(crashResult);
  assert.equal(marker.seed, crashResult.seed);
  assert.equal(marker.ignited, crashResult.ignited);
  assert.equal(marker.fuel, 0.9);
  assert.deepEqual(marker.velocity, VELOCITY.toArray());
  assert.deepEqual(marker.wreckPose.position, IMPACT.toArray());
  // Back through JSON, as a saved replay.
  const saved = JSON.parse(JSON.stringify(marker));

  const seconds = 6;
  for (let i = 0; i < Math.round(seconds / DT); i++) advanceCrashScene(live);
  const expected = sceneState(live);
  assert.ok(expected.aftermath.trail.length > 0 && expected.aftermath.contacts.length > 0,
    'the live crash left trails and contacts to compare');
  assert.equal(expected.wrecks[0]?.fire, crashResult.ignited ? true : undefined);

  // Played at an uneven frame rate, the replay ends where live physics did.
  const { director, sim } = replay(saved);
  assert.deepEqual(sim.aircraft.crashed, ['TERRAIN']);
  playFrames(director, seconds, 1 / 47);
  assert.deepEqual(sceneState(sim), expected);
}));

test('scrubbing back across the impact and forward again rebuilds the same scene', () => withSparkTexture(() => {
  const live = liveSim();
  const crashResult = { type: 'TERRAIN', point: IMPACT.clone(), speedKnots: 160 };
  live.triggerCrash(crashResult, VELOCITY.clone());
  const marker = recordedMarker(crashResult);
  const { director, sim } = replay(marker);
  playFrames(director, 4, 1 / 60);
  const first = sceneState(sim);

  // Seek before the impact: the scene clears completely.
  director.progressSec = marker.timeSec - 1;
  director._syncCrash();
  assert.equal(sim.aircraftBreakup.pieces.length, 0);
  assert.equal(sim.crashAftermath.snapshot().trail.length, 0);
  assert.equal(sim.explosionSystem.persistentWreckages.length, 0);
  // Back to the impact and on at another frame rate: the same foam, marks and fire.
  director.progressSec = marker.timeSec;
  director._syncCrash();
  playFrames(director, 4, 1 / 23);
  assert.deepEqual(sceneState(sim), first);
}));

test('an unignited crash replays without a fire; one with fuel replays its fire', () => withSparkTexture(() => {
  for (const fuelKg of [0, 20000]) {
    const live = liveSim();
    live.engines.fuelKg = fuelKg;
    const crashResult = { type: 'TERRAIN', point: IMPACT.clone(), speedKnots: 160 };
    live.triggerCrash(crashResult, new THREE.Vector3(10, -80, 0));
    const { sim } = replay(recordedMarker(crashResult));
    const wrecks = sim.explosionSystem.persistentWreckages;
    if (fuelKg === 0) {
      assert.equal(crashResult.ignited, false);
      assert.equal(wrecks.length, 0, 'no fire and no smoke column');
      assert.equal(sim.explosionSystem.fireballs.length, 0);
    } else {
      assert.equal(crashResult.ignited, true);
      assert.deepEqual(wrecks.map(w => [w.fire, w.duration]), [[true, 85]]);
      assert.equal(wrecks[0].anchor, sim.aircraftBreakup.mainPiece?.object ?? null);
    }
  }
}));

test('a marker recorded before #1383 still replays, with the legacy burst and a seed from the marker', () => withSparkTexture(() => {
  const legacy = { type: 'TERRAIN', timeSec: 12.5, speedKnots: 150, point: [0, 3, 0] };
  // The impact velocity comes from the track's last two samples, its size from the marker.
  const samples = [{ timeSec: 12.3, x: -12, y: 12, z: 2 }, { timeSec: 12.5, x: -3, y: 9, z: 2 }];
  const { director, sim } = replay(legacy, samples);
  assert.deepEqual(sim.aircraft.crashed, ['TERRAIN']);
  assert.deepEqual(sim.explosionSystem.persistentWreckages.map(w => [w.fire, w.duration]), [[false, 30]],
    'no ignition outcome: the 30 s smoke of older tracks');
  assert.ok(sim.aircraftBreakup.pieces.length > 0);
  assert.equal(sim.aircraft.group.position.y, 9, 'the breakup starts from the track\'s last pose');
  playFrames(director, 2, 1 / 30);
  const first = sceneState(sim);
  const again = replay(legacy, samples);
  playFrames(again.director, 2, 1 / 50);
  assert.deepEqual(sceneState(again.sim), first, 'the same legacy marker always replays the same');
}));
