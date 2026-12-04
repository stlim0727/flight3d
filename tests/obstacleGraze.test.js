import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createHeadlessSimulation } from '../src/core/HeadlessSimulation.js';
import { ObstacleContactState, OBSTACLE_CONTACT, closingDamage } from '../src/physics/obstacleContact.js';
import { BODY_DAMAGE_LIMITS } from '../src/physics/bodyDamage.js';
import { buildingProbeContact } from '../src/physics/CollisionDetector.js';
import { AirframeDents } from '../src/aircraft/airframeDents.js';
import { setupGraze, GRAZE_SCENARIOS, recoveryPilot } from '../src/dev/scenarios/grazeScenarios.js';

const DT = 1 / 120;
const SPEED = 50;

/** Production C172 integrator and collision detector against stub obstacles. */
function simulator(obstacles) {
  const sim = createHeadlessSimulation({ aircraftId: 'C172' });
  sim.setPreset('runway');
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  sim.audio = new Proxy({}, { get: (_, name) => record(name) });
  sim.explosionSystem = { spawnGrazeContact: record('spawnGrazeContact') };
  sim.cameraSystem.addTrauma = record('addTrauma');
  sim.showToast = record('showToast');
  sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport,
    { treeData: obstacles.treeData ?? [], buildingData: obstacles.buildingData ?? [] });
  sim.named = name => calls.filter(call => call[0] === name);
  return sim;
}

const cruiseY = sim => sim.currentTerrain.getHeight(0, -2000) + 150;

/** Level flight toward -Z, yawed `yawInDeg` to the right (toward +X). */
function launch(sim, { x = 0, y = cruiseY(sim), z = -1850, yawInDeg = 0 } = {}) {
  const yaw = THREE.MathUtils.degToRad(-yawInDeg);
  sim.quaternion.setFromEuler(new THREE.Euler(0.03, yaw, 0, 'YXZ'));
  sim.position.set(x, y, z);
  sim.linearVelocity.set(-Math.sin(yaw), 0, -Math.cos(yaw)).multiplyScalar(SPEED);
  sim.angularVelocity.set(0, 0, 0);
  sim.lastOnGround = false;
  sim.airborneTime = 5;
  sim.controls.throttle = 0.8;
}

function fly(sim, steps, each, pilot = null) {
  const memory = {};
  for (let i = 0; i < steps && !sim.isCrashed; i++) {
    pilot?.(sim, memory);
    sim.integratePhysics(DT);
    sim.totalSimTime += DT;
    each?.(sim, i);
  }
  return sim;
}

/** A tower whose -X façade stands at x = 7: the C172's right wingtip passes 0.5 m inside it. */
const wall = sim => ({ x: 27, y: cruiseY(sim) - 60, z: -2000, width: 40, depth: 400, height: 120 });
const tree = (sim, x, z) => ({ x, y: cruiseY(sim) - 10, z, radius: 3, height: 25 });

describe('Survivable obstacle contact model', () => {
  it('scores closing speed on the ground-contact damage scale', () => {
    const wing = BODY_DAMAGE_LIMITS.wingR;
    assert.equal(closingDamage(wing.impact, wing), 0);
    assert.equal(closingDamage(wing.fatalImpact, wing), 1);
    assert.ok(closingDamage(4, wing) > closingDamage(3, wing));
  });

  it('deepens one dent for repeated nearby strikes and displaces points with a smooth falloff', () => {
    const state = new ObstacleContactState();
    const center = new THREE.Vector3(5.5, 0.9, -0.3);
    const inward = new THREE.Vector3(-1, 0, 0);
    assert.ok(state.recordDent(center, inward, 0.6, 0.05));
    assert.ok(state.recordDent(center.clone().add(new THREE.Vector3(0, 0, 0.1)), inward, 0.6, 0.05));
    assert.equal(state.dents.length, 1);
    assert.ok(Math.abs(state.dents[0].depth - 0.1) < 1e-9);
    // Never deeper than a quarter of the dent's radius.
    state.recordDent(center, inward, 0.6, 1);
    assert.ok(state.dents[0].depth <= 0.15 + 1e-9);
    const atCenter = state.offsetAt(state.dents[0].center);
    assert.ok(Math.abs(atCenter.x + state.dents[0].depth) < 1e-9);
    assert.equal(state.offsetAt(new THREE.Vector3(0, 0, 0)).length(), 0, 'the fuselage is untouched');
    const halfway = state.offsetAt(state.dents[0].center.clone().add(new THREE.Vector3(0, 0, 0.3))).length();
    assert.ok(halfway > 0 && halfway < state.dents[0].depth);
    state.reset();
    assert.equal(state.dents.length, 0);
  });

  it('keeps the deepest dents when more parts are struck than it holds', () => {
    const state = new ObstacleContactState();
    for (let i = 0; i < OBSTACLE_CONTACT.maxDents; i++) state.recordDent(new THREE.Vector3(i * 5, 0, 0), new THREE.Vector3(0, 1, 0), 0.6, 0.1);
    assert.equal(state.recordDent(new THREE.Vector3(50, 0, 0), new THREE.Vector3(0, 1, 0), 0.6, 0.02), false);
    assert.ok(state.recordDent(new THREE.Vector3(50, 0, 0), new THREE.Vector3(0, 1, 0), 0.8, 0.15));
    assert.equal(state.dents.length, OBSTACLE_CONTACT.maxDents);
  });

  it('pushes a brushing probe straight out of the façade, never through the tower', () => {
    const b = { x: 20, y: 0, z: 0, width: 20, depth: 40, height: 50 };
    const outside = buildingProbeContact(new THREE.Vector3(9.8, 10, 5), 0.5, b, new THREE.Vector3(1, 0, -50));
    assert.deepEqual(outside.normal.toArray(), [-1, 0, 0]);
    assert.ok(Math.abs(outside.penetration - 0.3) < 1e-9);
    // Drifting away from the façade still pushes outward, not to the far wall.
    const leaving = buildingProbeContact(new THREE.Vector3(9.8, 10, 5), 0.5, b, new THREE.Vector3(-0.1, 0, -50));
    assert.deepEqual(leaving.normal.toArray(), [-1, 0, 0]);
    assert.ok(buildingProbeContact(new THREE.Vector3(9.4, 10, 25), 0.5, b).penetration <= 0, 'inflated box corner');
  });
});

describe('C172 obstacle contact: graze versus direct impact', () => {
  it('survives a 1.5° wingtip graze along a tower with damage and one contact cue, and flies on', () => {
    const sim = simulator({ buildingData: [] });
    sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport, { treeData: [], buildingData: [wall(sim)] });
    launch(sim, { yawInDeg: 1.5 });
    let contact = null;
    fly(sim, 1200, s => { if (!contact && s.telemetry.obstacleContact) contact = { ...s.telemetry.obstacleContact, w: s.angularVelocity.clone() }; }, recoveryPilot);
    assert.equal(sim.isCrashed, false, 'ten seconds after the graze');
    assert.ok(sim.position.x < 0, 'the pilot turned away from the tower');
    assert.ok(contact, 'the wingtip touched the façade');
    assert.equal(contact.part, 'wingR');
    assert.ok(contact.closing > 0.5 && contact.closing < 2, `closing ${contact.closing}`);
    assert.ok(contact.impulse > 0);
    // The contact turns the aircraft: friction at the right tip yaws it right, and
    // the façade's push on the high wing rolls it left, away from the tower.
    assert.ok(contact.w.y < -0.05 && contact.w.z > 0.1, `rates ${contact.w.toArray()}`);
    const damage = sim.gear.bodyDamage.wingR;
    assert.ok(damage > 0 && damage < 1, `wing damage ${damage}`);
    assert.equal(sim.gear.bodyDamage.wingL, 0);
    assert.equal(sim.named('playBodyContactKnock').length, sim.named('spawnGrazeContact').length);
    assert.ok(sim.named('spawnGrazeContact').length <= 3, `${sim.named('spawnGrazeContact').length} contact cues for one scrape`);
    assert.ok(sim.linearVelocity.length() > 35);
  });

  it('without a pilot, the damaged wing rolls the aircraft back into the tower', () => {
    const sim = simulator({});
    sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport, { treeData: [], buildingData: [wall(sim)] });
    launch(sim, { yawInDeg: 1.5 });
    fly(sim, 1200);
    assert.equal(sim.isCrashed, true);
    assert.equal(sim.crashResult.type, 'BUILDING');
  });

  it('crashes on a direct impact into the same tower', () => {
    const sim = simulator({});
    sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport, { treeData: [], buildingData: [wall(sim)] });
    launch(sim, { x: -20, yawInDeg: 30 });
    fly(sim, 240);
    assert.equal(sim.isCrashed, true);
    assert.equal(sim.crashResult.type, 'BUILDING');
    assert.equal(sim.named('spawnGrazeContact').length, 0);
  });

  it('brushes a tree crown edge with lasting damage and a dent, and the flight continues', () => {
    const sim = simulator({});
    sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport, { treeData: [tree(sim, 8.7, -1950)], buildingData: [] });
    launch(sim);
    const before = sim.collisionDetector.probePoints.find(p => p.id === 'wingR').pos.clone();
    fly(sim, 1200, null, recoveryPilot);
    assert.equal(sim.isCrashed, false);
    const damage = sim.gear.bodyDamage.wingR;
    assert.ok(damage > 0.05 && damage < 0.5, `crown damage ${damage}`);
    assert.equal(sim.named('spawnGrazeContact').length, 1, 'one brush per crown, however many steps inside it');
    assert.equal(sim.obstacleContact.dents.length, 1);
    const after = sim.collisionDetector.probePoints.find(p => p.id === 'wingR').pos;
    assert.ok(after.distanceTo(before) > 0.01, 'the probe follows the dent drawn on the model');
  });

  it('shears the wing on a trunk and crashes nose-first through a crown', () => {
    for (const x of [5.5, 0]) {
      const sim = simulator({});
      sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport, { treeData: [tree(sim, x, -1950)], buildingData: [] });
      launch(sim);
      fly(sim, 480);
      assert.equal(sim.isCrashed, true, `tree at x=${x}`);
      assert.equal(sim.crashResult.type, 'TREE');
    }
  });

  it('does not let a resolved graze hide a fatal contact in the same step', () => {
    const sim = simulator({});
    const y = cruiseY(sim);
    // Right wingtip just touching the façade, nose already at the next tree's trunk.
    sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport, {
      buildingData: [wall(sim)], treeData: [{ x: 0, y: y - 10, z: -1852.6, radius: 3, height: 25 }],
    });
    launch(sim, { x: 1.2 });
    fly(sim, 1);
    assert.equal(sim.isCrashed, true);
    assert.equal(sim.crashResult.type, 'TREE');
  });

  it('flies differently after the graze: the damaged wing rolls the aircraft toward it', () => {
    const roll = damage => {
      const sim = simulator({});
      launch(sim);
      sim.gear.bodyDamage.wingR = damage;
      fly(sim, 240);
      return -new THREE.Euler().setFromQuaternion(sim.quaternion, 'YXZ').z;
    };
    const intact = roll(0);
    const damaged = roll(0.4);
    assert.ok(damaged > intact + THREE.MathUtils.degToRad(2), `roll ${intact} → ${damaged} rad`);
  });

  it('a preset reset repairs damage, dents and probes', () => {
    const sim = simulator({});
    sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport, { treeData: [tree(sim, 8.7, -1950)], buildingData: [] });
    launch(sim);
    fly(sim, 480);
    assert.ok(sim.obstacleContact.dents.length > 0);
    sim.setPreset('runway');
    assert.equal(sim.obstacleContact.dents.length, 0);
    assert.equal(sim.gear.bodyDamage.wingR, 0);
    for (const probe of sim.collisionDetector.probePoints) assert.ok(probe.pos.equals(probe.base));
  });
});

describe('Developer graze fixtures', () => {
  const sites = sim => ({ buildingData: [{ ...wall(sim), x: 60, z: -400, width: 40, depth: 60 }], treeData: [tree(sim, 400, 200)] });
  const run = (id, steps) => {
    const sim = simulator({});
    sim.collisionDetector.setEnvironment(sim.currentTerrain, sim.currentAirport, sites(sim));
    const o = { speed: 0, crashed: false };
    const definition = GRAZE_SCENARIOS[id];
    definition.setup(sim);
    fly(sim, steps, s => { definition.observe?.(s, o); }, definition.control);
    o.crashed = sim.isCrashed;
    o.speed = sim.linearVelocity.length();
    return { sim, o };
  };

  it('the tower graze survives and its direct counterpart crashes on the tower', () => {
    const graze = run('tower-graze', 720);
    assert.ok(GRAZE_SCENARIOS['tower-graze'].verdict(graze.o), JSON.stringify(graze.o));
    const direct = run('tower-direct', 360);
    assert.equal(direct.sim.crashResult?.type, 'BUILDING');
  });

  it('the crown graze survives and the trunk strike crashes on the tree', () => {
    const graze = run('tree-graze', 720);
    assert.ok(GRAZE_SCENARIOS['tree-graze'].verdict(graze.o), JSON.stringify(graze.o));
    const direct = run('tree-trunk', 360);
    assert.equal(direct.sim.crashResult?.type, 'TREE');
  });

  it('fails setup clearly where no fixture exists', () => {
    const sim = simulator({});
    assert.throws(() => setupGraze(sim, 'tower-graze'), /No tower fixture/);
    assert.throws(() => setupGraze(sim, 'tree-graze'), /No tree fixture/);
  });
});

describe('Airframe dents on the drawn model', () => {
  it('bends only the meshes a dent reaches, on a private copy, and restores them on reset', () => {
    const root = new THREE.Group();
    const shared = new THREE.BoxGeometry(2, 0.2, 1, 8, 1, 4);
    const tip = new THREE.Mesh(shared, new THREE.MeshBasicMaterial());
    tip.position.set(5, 0.9, -0.3);
    const other = new THREE.Mesh(shared, tip.material);
    other.position.set(-5, 0.9, -0.3);
    root.add(tip, other);
    root.position.set(100, 50, -30);
    root.rotation.y = 0.7;
    const state = new ObstacleContactState();
    state.recordDent(new THREE.Vector3(5.8, 0.9, -0.3), new THREE.Vector3(-1, 0, 0), 0.8, 0.15);
    const dents = new AirframeDents();
    dents.apply(root, (p, out) => state.offsetAt(p, out), state.dents);
    assert.notEqual(tip.geometry, shared);
    assert.equal(other.geometry, shared, 'an untouched mesh keeps the shared buffer');
    const original = shared.attributes.position;
    const bent = tip.geometry.attributes.position;
    let moved = 0;
    for (let i = 0; i < original.count; i++) {
      const dx = bent.getX(i) - original.getX(i);
      if (Math.abs(dx) > 1e-6) { moved++; assert.ok(dx < 0, 'pushed inboard along the dent'); }
    }
    assert.ok(moved > 0 && moved < original.count, `${moved}/${original.count} vertices moved`);
    dents.reset();
    assert.equal(tip.geometry, shared);
  });
});
