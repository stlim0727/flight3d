import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { AFTERMATH_LIMITS, CrashAftermath, classifyImpactSurface } from '../src/effects/CrashAftermath.js';
import { AircraftBreakup } from '../src/effects/AircraftBreakup.js';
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
    time: 12, waterLevel, scale: breakup.radius / 10, isOnRunway,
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
  ]) {
    const whole = crashedSimulation(setup), grouped = crashedSimulation(setup);
    stepSeconds(whole.simulation, 10);
    for (let i = 0; i < 10; i++) stepSeconds(grouped.simulation, 1);
    const a = whole.aftermath.snapshot(), b = grouped.aftermath.snapshot();
    assert.ok(a.foam.length + a.trail.length > 0, `${setup.type} leaves marks`);
    assert.deepEqual(a, b, `${setup.type} aftermath does not depend on how the request is split`);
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
    aircraft: { triggerCrashVisuals() {} },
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
  assert.deepEqual(explosion[3], { persistentFoam: false });
  const [, crash, , options] = calls.find(c => c[0] === 'aftermath');
  assert.equal(crash, result);
  assert.equal(options.time, 42);
  assert.equal(options.waterLevel, 0.4);
  assert.equal(options.scale, 2.5);
  assert.equal(options.isOnRunway(5, 0), true);
  assert.equal(options.isOnRunway(-5, 0), false);
});
