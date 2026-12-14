import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { AFTERMATH_LIMITS, CrashAftermath, SNOW_COVER_MIN, aftermathSeed, classifyImpactSurface } from '../src/effects/CrashAftermath.js';
import { AircraftBreakup, DEBRIS_CONTACT_COOLDOWN, DEBRIS_CONTACT_MIN_CLOSING } from '../src/effects/AircraftBreakup.js';
import { valleySnowCover } from '../src/environment/GeneratedValleyTerrain.js';
import { ExplosionSystem } from '../src/effects/ExplosionSystem.js';
import { SIM_CONFIG } from '../src/config/simConfig.js';
import { RenderPose } from '../src/core/RenderPose.js';
import { stepPhysics } from '../src/core/physicsTiming.js';
import { PhysicsIntegratorMethods } from '../src/core/PhysicsIntegrator.js';

const DT = SIM_CONFIG.physics.fixedDt;

function airframe(scene, position) {
  const group = new THREE.Group();
  const exterior = new THREE.Group();
  exterior.add(new THREE.Mesh(new THREE.BoxGeometry(11, 2, 8, 4, 1, 8), new THREE.MeshStandardMaterial()));
  group.add(exterior);
  scene.add(group);
  group.position.copy(position);
  return { group, gltfGroup: exterior, setCockpitMode() {} };
}

/**
 * The fixed-step path the simulator uses: debris and aftermath advance only
 * on ticks after the impact tick.
 */
function crashedSimulation({ type, point, velocity, terrain, waterLevel = null, isOnRunway = null }) {
  const scene = new THREE.Scene();
  const aircraft = airframe(scene, point);
  const breakup = new AircraftBreakup(scene);
  breakup.spawn(aircraft, velocity);
  const aftermath = new CrashAftermath(scene);
  aftermath.begin({ type, point: point.clone() }, velocity, {
    time: 12, waterLevel, scale: breakup.radius / 10, isOnRunway, terrain,
  });
  const simulation = {
    physicsDt: DT,
    physicsAccumulator: 0,
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    isCrashed: true,
    integratePhysics() {},
    currentTerrain: terrain,
    water: { mesh: { visible: Number.isFinite(waterLevel) }, waterLevel: waterLevel ?? 0 },
    aircraftBreakup: breakup,
    crashAftermath: aftermath,
    presented: [],
    presentDebrisContacts(cues) { this.presented.push(...cues); },
  };
  simulation.renderPose = new RenderPose(simulation.position, simulation.quaternion);
  return { simulation, aftermath, breakup, scene };
}

function stepSeconds(simulation, seconds) {
  const ticks = Math.max(1, Math.round(seconds / DT));
  for (let i = 0; i < ticks; i++) stepPhysics(simulation);
}

const flat = { getHeight: () => 0 };
const sea = { getHeight: () => -40 };

test('impact surface classes follow the collision type and the runway under a terrain strike', () => {
  const at = new THREE.Vector3(5, 0, 5);
  assert.equal(classifyImpactSurface({ type: 'WATER', point: at }), 'water');
  assert.equal(classifyImpactSurface({ type: 'BUILDING', point: at }), 'structure');
  assert.equal(classifyImpactSurface({ type: 'TOWER', point: at }), 'structure');
  assert.equal(classifyImpactSurface({ type: 'TERRAIN', point: at }), 'terrain');
  assert.equal(classifyImpactSurface({ type: 'TERRAIN', point: at }, () => true), 'runway');
  assert.equal(classifyImpactSurface({ type: 'TREE', point: at }), 'terrain');
  assert.equal(classifyImpactSurface({ type: 'AIR', point: at }), null);
  const aftermath = new CrashAftermath(new THREE.Scene());
  aftermath.begin({ type: 'AIR', point: at }, new THREE.Vector3(100, 0, 0));
  aftermath.update(1, [], flat, null);
  assert.equal(aftermath.active, false, 'an air burst leaves nothing on the ground');
  assert.deepEqual(aftermath.snapshot().foam, []);
});

test('a ditching leaves white water that is still visible 20 s later and grows as it spreads', () => {
  const { simulation, aftermath } = crashedSimulation({
    type: 'WATER', point: new THREE.Vector3(0, 0.5, 0), velocity: new THREE.Vector3(55, -8, 0),
    terrain: sea, waterLevel: 0,
  });
  stepSeconds(simulation, 1);
  const early = aftermath.snapshot().foam;
  assert.ok(early.length >= 2, 'impact foam and the slide-on patch');
  stepSeconds(simulation, 19);
  const late = aftermath.snapshot().foam;
  assert.ok(aftermath.visibleCount(0.5).foam >= 2, `foam still bright at 20 s: ${JSON.stringify(late.map(f => f.alpha))}`);
  assert.ok(late[0].radius > early[0].radius, 'patches spread');
  assert.ok(late.length > 2, 'pieces going in add their own patches');
  assert.equal(aftermath.foamMesh.visible, true);
  assert.equal(aftermath.foamMesh.geometry.drawRange.count, aftermath.visibleCount(1e-9).foam * 6);
  stepSeconds(simulation, 140);
  assert.equal(aftermath.snapshot().foam.length, 0, 'foam ends after its lifetime');
  assert.equal(aftermath.foamMesh.visible, false);
});

test('wreckage sliding on the ground leaves a trail that outlasts the burst, scraped on a runway', () => {
  const { simulation, aftermath } = crashedSimulation({
    type: 'TERRAIN', point: new THREE.Vector3(0, 1.2, 0), velocity: new THREE.Vector3(60, -3, 0),
    terrain: flat, isOnRunway: (x) => x < 12,
  });
  stepSeconds(simulation, 20);
  const { trail } = aftermath.snapshot();
  assert.ok(trail.length >= 3, `trail segments: ${trail.length}`);
  assert.ok(aftermath.visibleCount(0.5).trail >= 3, 'trail still visible at 20 s');
  assert.ok(trail.every(t => Math.hypot(t.bx - t.ax, t.bz - t.az) >= 4), 'segments every ~4 m + piece size');
  assert.ok(trail.some(t => t.surface === 'runway') && trail.some(t => t.surface === 'terrain'),
    'runway scrape and terrain gouge follow the ground under each segment');
  const position = aftermath.trailMesh.geometry.attributes.position;
  for (let i = 0; i < aftermath.trailMesh.geometry.drawRange.count / 6 * 4; i++) {
    assert.ok(Math.abs(position.getY(i) - 0.08) < 1e-6, 'trail is draped just above the ground');
  }
  stepSeconds(simulation, 180);
  assert.equal(aftermath.snapshot().trail.length, 0, 'trail fades out and is released');
});

test('one 10 s deterministic step leaves the same aftermath as ten 1 s steps', () => {
  for (const setup of [
    { type: 'TERRAIN', point: new THREE.Vector3(0, 1.2, 0), velocity: new THREE.Vector3(48, -4, 9), terrain: flat },
    { type: 'WATER', point: new THREE.Vector3(0, 0.5, 0), velocity: new THREE.Vector3(55, -8, 4), terrain: sea, waterLevel: 0 },
    // Pieces thrown up off a ridge fall and strike the ground again (#1381).
    { type: 'TERRAIN', point: new THREE.Vector3(0, 25, 0), velocity: new THREE.Vector3(30, -12, 0), terrain: flat },
  ]) {
    const whole = crashedSimulation(setup), grouped = crashedSimulation(setup);
    stepSeconds(whole.simulation, 10);
    for (let i = 0; i < 10; i++) stepSeconds(grouped.simulation, 1);
    const a = whole.aftermath.snapshot(), b = grouped.aftermath.snapshot();
    assert.ok(a.foam.length + a.trail.length > 0, `${setup.type} leaves marks`);
    assert.deepEqual(a, b, `${setup.type} aftermath does not depend on how the request is split`);
    if (setup.point.y > 10) assert.ok(a.contacts.length > 0, 'secondary contacts are part of the compared state');
    assert.deepEqual(whole.simulation.presented.map(c => c.time), grouped.simulation.presented.map(c => c.time));
  }
});

test('the same impact seeds the same marks and paused physics holds them', () => {
  const setup = { type: 'WATER', point: new THREE.Vector3(3, 0.5, -2), velocity: new THREE.Vector3(40, -6, 0), terrain: sea, waterLevel: 0 };
  const a = crashedSimulation(setup), b = crashedSimulation(setup);
  stepSeconds(a.simulation, 2);
  stepSeconds(b.simulation, 2);
  assert.deepEqual(a.aftermath.foam.map(f => f.angle), b.aftermath.foam.map(f => f.angle));
  const held = a.aftermath.snapshot();
  a.simulation.devRunner = { blocksPhysics: true };
  stepSeconds(a.simulation, 5);
  assert.deepEqual(a.aftermath.snapshot(), held);
});

test('foam and trail counts stay within their caps', () => {
  const aftermath = new CrashAftermath(new THREE.Scene());
  aftermath.begin({ type: 'TERRAIN', point: new THREE.Vector3() }, new THREE.Vector3(50, 0, 0));
  for (let i = 0; i < 200; i++) {
    aftermath.addFoam(new THREE.Vector3(i, 0, 0), 3, 0.5, 60 + i);
    aftermath.addTrail(new THREE.Vector3(i * 5, 0, 0), new THREE.Vector3(i * 5 + 5, 0, 0), 2, 'terrain');
  }
  aftermath.update(1, [], flat, null);
  assert.equal(aftermath.foam.length, AFTERMATH_LIMITS.foam);
  assert.equal(aftermath.trail.length, AFTERMATH_LIMITS.trail);
  assert.equal(aftermath.trail[0].ax, (200 - AFTERMATH_LIMITS.trail) * 5, 'oldest trail segments give way');
  assert.ok(aftermath.foamMesh.geometry.drawRange.count <= AFTERMATH_LIMITS.foam * 6);
  assert.ok(aftermath.trailMesh.geometry.drawRange.count <= AFTERMATH_LIMITS.trail * 6);
});

test('crash reset leaves no aftermath objects; a new crash starts clean', () => {
  const { simulation, aftermath } = crashedSimulation({
    type: 'TERRAIN', point: new THREE.Vector3(0, 1.2, 0), velocity: new THREE.Vector3(60, -3, 0), terrain: flat,
  });
  stepSeconds(simulation, 10);
  assert.ok(aftermath.trail.length > 0);
  const sim = Object.create(PhysicsIntegratorMethods.prototype);
  sim.crashAftermath = aftermath;
  sim.clearCrashState();
  const snapshot = aftermath.snapshot();
  assert.equal(snapshot.active, false);
  assert.equal(snapshot.foam.length + snapshot.trail.length, 0);
  assert.equal(aftermath.pieceState.size, 0);
  for (const mesh of [aftermath.foamMesh, aftermath.trailMesh]) {
    assert.equal(mesh.visible, false);
    assert.equal(mesh.geometry.drawRange.count, 0);
  }
  aftermath.update(5, [], flat, null);
  assert.equal(aftermath.time, 0, 'nothing advances after reset');
  aftermath.dispose();
  assert.equal(aftermath.group.parent, null);
});

test('a local crash hands its white water to the aftermath; other callers keep the 30 s emitter', () => {
  const original = ExplosionSystem.prototype.createSparkTexture;
  ExplosionSystem.prototype.createSparkTexture = () => new THREE.Texture();
  try {
    const system = new ExplosionSystem(new THREE.Scene());
    const water = { type: 'WATER', point: new THREE.Vector3(0, 0, 0) };
    system.spawnExplosion(water, new THREE.Vector3(50, -5, 0), { persistentFoam: false });
    assert.equal(system.persistentWaterWreckages.length, 0);
    assert.ok(system.waterPlumes.length > 0, 'the splash itself is unchanged');
    system.spawnExplosion(water, new THREE.Vector3(50, -5, 0));
    assert.equal(system.persistentWaterWreckages.length, 1, 'remote and replay crashes keep the 30 s emitter');
    const warm = system.createShaderWarmupRoot().getObjectByName('CrashAftermathWarmup');
    assert.ok(warm?.material.vertexColors && warm.material.transparent && warm.material.polygonOffset,
      'startup warmup links the aftermath decal program');
    assert.equal(warm.geometry.attributes.color.itemSize, 4, 'with vertex alpha, as drawn');
    system.dispose();
  } finally {
    ExplosionSystem.prototype.createSparkTexture = original;
  }
});

test('triggerCrash starts the aftermath at the impact with the visible sea and runway query', () => {
  const sim = Object.create(PhysicsIntegratorMethods.prototype);
  const calls = [];
  Object.assign(sim, {
    isCrashed: false,
    totalSimTime: 42,
    linearVelocity: new THREE.Vector3(50, -5, 0),
    flightWarnings: { reset() {} },
    telemetry: {},
    explosionSystem: { spawnExplosion: (...args) => calls.push(['explosion', ...args]) },
    audio: { playExplosion() {} },
    aircraft: { triggerCrashVisuals() {}, group: new THREE.Group() },
    aircraftBreakup: { radius: 25, spawn() {} },
    cameraSystem: { beginCrashView() {}, addTrauma() {} },
    autopilot: { disengage() {} },
    engines: { setThrottle() {} },
    controls: {},
    water: { mesh: { visible: true }, waterLevel: 0.4 },
    currentAirport: { isOnRunway: x => x > 0 },
    crashAftermath: { begin: (...args) => calls.push(['aftermath', ...args]) },
  });
  const result = { type: 'WATER', point: new THREE.Vector3(1, 0, 2) };
  sim.triggerCrash(result, new THREE.Vector3(50, -5, 0));
  const explosion = calls.find(c => c[0] === 'explosion');
  assert.deepEqual(explosion[3], { persistentFoam: false, snow: false, ignited: false, fuel: 0, fireDuration: 70, fireSize: 1 });
  assert.equal(result.ignited, false, 'a ditching never burns');
  assert.equal(result.fuel, 0);
  const [, crash, , options] = calls.find(c => c[0] === 'aftermath');
  assert.equal(crash, result);
  assert.equal(options.seed, aftermathSeed(result.point, 42), 'seeded from the impact point and time');
  assert.equal(result.seed, options.seed, 'the crash record keeps the seed for replay');
  assert.equal(options.waterLevel, 0.4);
  assert.equal(options.scale, 2.5);
  assert.equal(options.isOnRunway(5, 0), true);
  assert.equal(options.isOnRunway(-5, 0), false);
});

// ---- Phase 2 (#1381): secondary debris contacts and snow ----

test('falling wreckage reports secondary ground contacts after the impact, rate-limited per piece', () => {
  const { simulation, aftermath, breakup } = crashedSimulation({
    type: 'TERRAIN', point: new THREE.Vector3(0, 25, 0), velocity: new THREE.Vector3(30, -12, 0), terrain: flat,
  });
  stepSeconds(simulation, 8);
  const { contacts } = aftermath.snapshot();
  assert.ok(contacts.length >= 4, `contacts: ${contacts.length}`);
  assert.ok(contacts.every(c => c.surface === 'terrain' && c.closing >= DEBRIS_CONTACT_MIN_CLOSING && c.y === 0));
  assert.ok(contacts[0].time >= DEBRIS_CONTACT_COOLDOWN, 'the impact itself is left to the explosion');
  for (const piece of breakup.pieces) assert.ok(Number.isFinite(piece.lastContactAt));
  assert.equal(simulation.presented.length, contacts.length, 'every recorded cue is presented once');
  assert.ok(breakup.firstContact, 'the first-contact record is unchanged');
  // Per-piece cooldown: the same piece never reports twice within it.
  const events = [];
  const probe = crashedSimulation({
    type: 'TERRAIN', point: new THREE.Vector3(0, 25, 0), velocity: new THREE.Vector3(30, -12, 0), terrain: flat,
  });
  const take = probe.breakup.takeContactEvents.bind(probe.breakup);
  probe.breakup.takeContactEvents = () => { const e = take(); events.push(...e); return e; };
  stepSeconds(probe.simulation, 8);
  for (const piece of probe.breakup.pieces) {
    const times = events.filter(e => e.piece === piece).map(e => e.time);
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= DEBRIS_CONTACT_COOLDOWN - 1e-9);
  }
});

test('pieces entering the sea report water contacts and a splash cue', () => {
  const { simulation, aftermath } = crashedSimulation({
    type: 'WATER', point: new THREE.Vector3(0, 20, 0), velocity: new THREE.Vector3(30, -10, 0), terrain: sea, waterLevel: 0,
  });
  stepSeconds(simulation, 6);
  const water = aftermath.snapshot().contacts.filter(c => c.surface === 'water');
  assert.ok(water.length > 0);
  assert.ok(water.every(c => c.y === 0), 'splashes sit on the sea surface');
});

test('coastal terrain snow cover follows the shader snow band and spares the airport mesa', async () => {
  const { Terrain } = await import('../src/environment/Terrain.js');
  const terrain = new Terrain(20000, 16);
  let snowy = null, bare = null;
  for (let z = -9000; z <= 0 && !(snowy && bare); z += 100) {
    for (let x = -9000; x <= 9000; x += 100) {
      const y = terrain.getHeight(x, z);
      if (!snowy && y > 430 && terrain.getNormal(x, z).y > 0.8) snowy = { x, z };
      if (!bare && y > 200 && y < 320) bare = { x, z };
    }
  }
  assert.ok(snowy && bare, 'fixture points exist');
  assert.ok(terrain.getSnowCover(snowy.x, snowy.z) >= SNOW_COVER_MIN, 'gentle ground above 420 m is snow');
  assert.equal(terrain.getSnowCover(bare.x, bare.z), 0, 'below the snow band there is none');
  assert.equal(terrain.getSnowCover(terrain.airportCenter.x, terrain.airportCenter.y), 0);
  terrain.quality = 'low';
  assert.equal(terrain.getSnowCover(snowy.x, snowy.z), 0, 'the low-quality material draws no snow');
  terrain.quality = 'high';
  assert.equal(classifyImpactSurface({ type: 'TERRAIN', point: new THREE.Vector3(snowy.x, 0, snowy.z) }, null, terrain), 'snow');
  assert.equal(classifyImpactSurface({ type: 'TERRAIN', point: new THREE.Vector3(bare.x, 0, bare.z) }, null, terrain), 'terrain');
});

test('valley snow cover matches its vertex snow band', () => {
  assert.equal(valleySnowCover(2100 + 300, 1), 0);
  assert.equal(valleySnowCover(2100 + 620, 1), 1);
  assert.ok(Math.abs(valleySnowCover(2100 + 470, 1) - 0.5) < 1e-9);
  assert.ok(valleySnowCover(2100 + 620, 0.4) < 0.5, 'cliffs shed snow');
});

test('on snow, contacts throw snow mist and sliding wreckage leaves pale furrows', () => {
  const snowField = { getHeight: () => 0, getSnowCover: x => (x > 8 ? 1 : 0) };
  const slide = crashedSimulation({
    type: 'TERRAIN', point: new THREE.Vector3(0, 1.2, 0), velocity: new THREE.Vector3(60, -3, 0), terrain: snowField,
  });
  stepSeconds(slide.simulation, 20);
  const trail = slide.aftermath.snapshot().trail;
  assert.ok(trail.some(t => t.surface === 'snow') && trail.some(t => t.surface === 'terrain'));
  const drop = crashedSimulation({
    type: 'TERRAIN', point: new THREE.Vector3(20, 25, 0), velocity: new THREE.Vector3(10, -12, 0), terrain: snowField,
  });
  assert.equal(drop.aftermath.surface, 'snow', 'the impact itself is classed snow');
  stepSeconds(drop.simulation, 8);
  assert.ok(drop.aftermath.snapshot().contacts.some(c => c.surface === 'snow'));
});

test('contact cues and pending breakup contacts stay within their caps; reset leaves none', () => {
  const aftermath = new CrashAftermath(new THREE.Scene());
  aftermath.begin({ type: 'TERRAIN', point: new THREE.Vector3() }, new THREE.Vector3(30, 0, 0));
  const contact = { surface: 'ground', point: new THREE.Vector3(), velocity: new THREE.Vector3(), closing: 5, piece: { radius: 1 } };
  aftermath.update(DT, [], flat, null, Array.from({ length: 200 }, () => contact));
  assert.equal(aftermath.contacts.length, AFTERMATH_LIMITS.contacts);
  assert.equal(aftermath.takeCues().length, AFTERMATH_LIMITS.contacts);
  assert.equal(aftermath.takeCues().length, 0, 'cues are taken once');

  const scene = new THREE.Scene();
  const breakup = new AircraftBreakup(scene);
  breakup.spawn(airframe(scene, new THREE.Vector3(0, 1, 0)), new THREE.Vector3(10, 0, 0));
  breakup.time = 5;
  for (let i = 0; i < 100; i++) breakup.recordDebrisContact({ object: { position: new THREE.Vector3() }, velocity: new THREE.Vector3() }, 'ground', 0, 9);
  assert.equal(breakup.contactEvents.length, 32);
  breakup.clear();
  assert.equal(breakup.contactEvents.length, 0);

  const sim = Object.create(PhysicsIntegratorMethods.prototype);
  sim.crashAftermath = aftermath;
  sim.clearCrashState();
  assert.equal(aftermath.contacts.length + aftermath.cues.length, 0);
});

test('presenting cues spawns surface effects for each and one knock for the hardest', () => {
  const spawned = [], sounds = [];
  const sim = Object.create(PhysicsIntegratorMethods.prototype);
  sim.explosionSystem = { spawnDebrisContact: cue => spawned.push(cue.surface) };
  sim.audio = { playDebrisContact: (severity, surface) => sounds.push([severity, surface]) };
  sim.presentDebrisContacts([
    { surface: 'snow', closing: 3, point: new THREE.Vector3() },
    { surface: 'water', closing: 9, point: new THREE.Vector3() },
  ]);
  assert.deepEqual(spawned, ['snow', 'water']);
  assert.equal(sounds.length, 1);
  assert.equal(sounds[0][1], 'water');
  assert.equal(sounds[0][0], 2, 'severity from the closing speed, as a body-contact knock');

  const original = ExplosionSystem.prototype.createSparkTexture;
  ExplosionSystem.prototype.createSparkTexture = () => new THREE.Texture();
  try {
    const system = new ExplosionSystem(new THREE.Scene());
    const at = new THREE.Vector3(5, 400, 5);
    system.spawnDebrisContact({ surface: 'snow', closing: 6, size: 3, point: at, velocity: new THREE.Vector3(10, -6, 0) });
    assert.ok(system.smokePuffs.length > 0 && system.smokePuffs.every(p => p.sprite.material.color.getHex() === 0xeef3f8), 'white snow mist');
    assert.ok(system.smokePuffs.every(p => p.sprite.position.distanceTo(at) < 4), 'a low puff at the strike');
    assert.equal(system.fireballs.length, 0, 'no fire');
    const plumes = system.waterPlumes.length;
    system.spawnDebrisContact({ surface: 'water', closing: 6, size: 3, point: new THREE.Vector3(), velocity: new THREE.Vector3() });
    assert.ok(system.waterPlumes.length > plumes);
    for (let i = 0; i < 200; i++) system.spawnDebrisContact({ surface: 'runway', closing: 20, size: 8, point: new THREE.Vector3(), velocity: new THREE.Vector3() });
    assert.ok(system.smokePuffs.length <= 120 && system.debrisParticles.length <= 70, 'particle budgets hold');
    system.dispose();
  } finally {
    ExplosionSystem.prototype.createSparkTexture = original;
  }
});

test('debris contact audio suppresses ground knocks after the crash while keeping water slaps', async () => {
  const { FlightAudio } = await import('../src/audio/FlightAudio.js');
  const played = [];
  const audio = Object.create(FlightAudio.prototype);
  Object.assign(audio, {
    ctx: { currentTime: 10 },
    crashed: true,
    isMuted: false,
    isPaused: false,
    volume: 1,
    masterGain: {},
    _lastImpactCue: { snap: -Infinity, knock: -Infinity, debris: -Infinity },
    impacts: { playKnock: (s, out) => played.push(['knock', s, out]), playWaterImpact: (s, out) => played.push(['water', s, out]) },
  });
  audio.playDebrisContact(1.2, 'snow');
  audio.playDebrisContact(1.2, 'terrain');
  audio.playDebrisContact(1.2, 'ground');
  audio.ctx.currentTime = 10.5;
  audio.playDebrisContact(2, 'water');
  audio.playDebrisContact(2, 'water');
  audio.ctx.currentTime = 11;
  audio.isMuted = true;
  audio.playDebrisContact(2, 'water');
  assert.deepEqual(played.map(p => p[0]), ['water']);
  assert.equal(played[0][2], audio.masterGain, 'heard outside, like the crash');
  assert.equal(played[0][1], 0.5);
});

test('the unified world forwards snow cover from the surface under the point', async () => {
  const { UnifiedWorld } = await import('../src/world/UnifiedWorld.js');
  const region = { terrain: { getSnowCover: (x, z) => (x === 7 && z === 9 ? 0.9 : 0) } };
  const world = Object.create(UnifiedWorld.prototype);
  world.regionAt = x => (x > 1000 ? { x: 7, z: 9, region } : null);
  const anchor = { getSnowCover: () => 0.6 };
  Object.defineProperty(world, 'anchorTerrain', { value: anchor });
  assert.equal(world.getSnowCover(2000, 0), 0.9, 'region terrain in its local frame');
  assert.equal(world.getSnowCover(0, 0), 0.6, 'anchor terrain outside regions');
  anchor.openWorld = { sample: () => ({ height: 3000 }) };
  assert.equal(world.getSnowCover(0, 0), 0, 'streamed DEM ground has no snow query');
});

test('a crash into snow tints the impact dust white; terrain dust stays earth-coloured', () => {
  const original = ExplosionSystem.prototype.createSparkTexture;
  ExplosionSystem.prototype.createSparkTexture = () => new THREE.Texture();
  try {
    const system = new ExplosionSystem(new THREE.Scene());
    const crash = { type: 'TERRAIN', point: new THREE.Vector3(0, 450, 0) };
    system.spawnExplosion(crash, new THREE.Vector3(60, -10, 0), { snow: true });
    assert.ok(system.smokePuffs.length > 0 && system.smokePuffs.every(p => p.sprite.material.color.getHex() === 0xeef3f8));
    system.clear();
    system.spawnExplosion(crash, new THREE.Vector3(60, -10, 0));
    assert.ok(system.smokePuffs.every(p => p.sprite.material.color.getHex() === 0xa28b6c));
    system.dispose();
  } finally {
    ExplosionSystem.prototype.createSparkTexture = original;
  }
});

test('ground contacts measure closing along the slope normal', () => {
  const scene = new THREE.Scene();
  const breakup = new AircraftBreakup(scene);
  breakup.spawn(airframe(scene, new THREE.Vector3(0, 1, 0)), new THREE.Vector3());
  breakup.time = 5;
  // A 30° slope descending toward +x; the piece slides down it, barely pressing in.
  const tan = Math.tan(Math.PI / 6);
  const slope = { getHeight: x => -x * tan, getNormal: () => new THREE.Vector3(Math.sin(Math.PI / 6), Math.cos(Math.PI / 6), 0) };
  const object = new THREE.Object3D();
  object.position.set(0, 0.99, 0);
  const piece = { object, velocity: new THREE.Vector3(20 * Math.cos(Math.PI / 6), -20 * Math.sin(Math.PI / 6), 0), spin: new THREE.Vector3(), radius: 1 };
  breakup.integratePieces([piece], 1 / 120, slope, null, true);
  assert.equal(breakup.contactEvents.length, 0, 'a slide down the slope reports nothing despite 10 m/s of descent');
  piece.object.position.set(0, 0.99, 0);
  piece.velocity.set(0, -6, 0);
  piece.lastContactAt = 0;
  breakup.integratePieces([piece], 1 / 120, slope, null, true);
  assert.equal(breakup.contactEvents.length, 1);
  assert.ok(Math.abs(breakup.contactEvents[0].closing - 6.08 * Math.cos(Math.PI / 6)) < 0.05);
});
