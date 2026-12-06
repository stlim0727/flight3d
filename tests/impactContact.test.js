import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CollisionDetector, buildingSurfaceContact } from '../src/physics/CollisionDetector.js';
import { ExplosionSystem } from '../src/effects/ExplosionSystem.js';

const near = (actual, expected, label, eps = 1e-6) =>
  assert.ok(actual.distanceTo(expected) < eps, `${label}: ${actual.toArray()} vs ${expected.toArray()}`);

function explosionSystem() {
  const original = ExplosionSystem.prototype.createSparkTexture;
  ExplosionSystem.prototype.createSparkTexture = () => new THREE.Texture();
  try { return new ExplosionSystem(new THREE.Scene()); }
  finally { ExplosionSystem.prototype.createSparkTexture = original; }
}

test('a building strike reports the struck façade point and its outward normal (#1295)', () => {
  // Neon towers are oriented boxes: local extents plus a yaw.
  const rot = Math.PI / 6, c = Math.cos(rot), s = Math.sin(rot);
  const tower = { x: 40, y: 0, z: -20, width: 45, depth: 45, height: 100,
    localWidth: 20, localDepth: 40, rotationY: rot };
  const toWorld = (lx, y, lz) => new THREE.Vector3(tower.x + c * lx + s * lz, y, tower.z - s * lx + c * lz);
  // A probe 0.3 m past the local -X façade, flying along local +X.
  const contact = buildingSurfaceContact(toWorld(-9.7, 50, 5), tower, new THREE.Vector3(c, 0, -s).multiplyScalar(60));
  near(contact.point, toWorld(-10, 50, 5), 'point lies on the façade under the probe');
  near(contact.normal, new THREE.Vector3(-c, 0, s), 'normal faces back out of the façade');

  // A probe nearer the roof than the side, but entering through the side, stays on the side.
  const box = { x: 0, y: 0, z: 0, width: 30, depth: 30, height: 60 };
  const side = buildingSurfaceContact(new THREE.Vector3(-13, 59.5, 0), box, new THREE.Vector3(70, 0, 0));
  near(side.normal, new THREE.Vector3(-1, 0, 0), 'level flight strikes the side wall');
  near(side.point, new THREE.Vector3(-15, 59.5, 0), 'side contact point');
  const roof = buildingSurfaceContact(new THREE.Vector3(-13, 59.5, 0), box, new THREE.Vector3(10, -30, 0));
  near(roof.normal, new THREE.Vector3(0, 1, 0), 'a descent onto the edge strikes the roof');
  near(roof.point, new THREE.Vector3(-13, 60, 0), 'roof contact point');
});

test('the detector passes the city-building contact on to the crash result', () => {
  const terrain = { getHeight: () => 0 };
  const foliage = { treeData: [], buildingData: [{ x: 2800, y: 0, z: 1400, width: 30, height: 95, depth: 30 }] };
  const detector = new CollisionDetector(terrain, null, foliage, null, null);
  const result = detector.checkCollision(new THREE.Vector3(2800, 50, 1400), new THREE.Quaternion(),
    new THREE.Vector3(100, 0, 0), 0, 0, 0);
  assert.equal(result.type, 'BUILDING');
  assert.equal(result.point.x, 2785, 'contact is on the west façade, not inside the building');
  near(result.normal, new THREE.Vector3(-1, 0, 0), 'west façade normal');
});

test('a façade strike flashes, ejects dust and fragments outward and leaves a short-lived mark', () => {
  const system = explosionSystem();
  const point = new THREE.Vector3(0, 50, 0), normal = new THREE.Vector3(-1, 0, 0);
  // A C172-class strike: below the fuel-fire threshold, still a visible contact.
  system.spawnExplosion({ type: 'BUILDING', point, normal }, new THREE.Vector3(60, -2, 3));

  assert.equal(system.contactFlashes.length, 1);
  const flare = system.contactFlashes[0];
  near(flare.sprite.position, new THREE.Vector3(-2, 50, 0), 'flare starts 2 m off the face');
  // A light single's strike: power is speed / 65 m/s, flare 10 m per unit of power.
  assert.ok(Math.abs(flare.scale - 10 * Math.hypot(60, -2, 3) / 65) < 1e-6);
  const flash = system.lightPool[0].light;
  assert.ok(flash.intensity > 0, 'a slow strike still flashes');
  assert.ok(flash.position.x < 0 && flash.distance <= 60, 'flash light is off the façade and bounded');
  const particles = [...system.smokePuffs, ...system.debrisParticles];
  assert.ok(particles.length > 0);
  assert.ok(particles.every(p => p.sprite.position.x < 0), 'emission starts outside the struck face');
  assert.ok(system.debrisParticles.every(p => p.vel.x < 0), 'fragments leave along the normal');
  assert.ok(system.smokePuffs.every(p => p.vel.x <= 1e-9), 'dust never carries momentum into the façade');
  assert.ok(system.persistentWreckage.pos.x < 0, 'wreck smoke rises off the façade');

  assert.equal(system.impactMarks.length, 1);
  const mark = system.impactMarks[0].mesh;
  near(mark.position, new THREE.Vector3(-0.05, 50, 0), 'mark sits on the contact point');
  near(new THREE.Vector3(0, 0, 1).applyQuaternion(mark.quaternion), normal, 'mark faces out of the façade', 1e-5);
  assert.equal(mark.material.map, system.markTexture);
  assert.deepEqual(point.toArray(), [0, 50, 0], 'inputs are not mutated');
  assert.deepEqual(normal.toArray(), [-1, 0, 0]);

  const ember = mark.material.color.clone();
  system.update(0.2);
  assert.ok(flare.sprite.scale.x > flare.scale * 2.6, 'the flare swells about threefold');
  system.update(0.1);
  assert.equal(system.contactFlashes.length, 0, 'the flash is brief');
  for (let t = 0; t < 5; t += 0.1) system.update(0.1);
  assert.ok(mark.material.color.r < ember.r * 0.2, 'the glowing mark cools to soot');
  for (let t = 0; t < 4; t += 0.1) system.update(0.1);
  assert.ok(system.impactMarks.length === 1 && mark.material.opacity < 0.9, 'the mark fades before it expires');
  for (let t = 0; t < 3.5; t += 0.1) system.update(0.1);
  assert.equal(system.impactMarks.length, 0, 'the mark is short-lived');

  for (let i = 0; i < 6; i++) system.spawnExplosion({ type: 'BUILDING', point, normal }, new THREE.Vector3(60, 0, 0));
  assert.equal(system.impactMarks.length, 4, 'marks are bounded');
  system.clear();
  assert.equal(system.impactMarks.length + system.contactFlashes.length, 0);
  assert.equal(system.group.children.length, system.lightPool.length);
  system.dispose();
});

test('a strike up a wall scorches the street below, but a roof or low strike does not', () => {
  const system = explosionSystem();
  system.terrain = { getHeight: () => 2 };
  const normal = new THREE.Vector3(-1, 0, 0);
  system.spawnExplosion({ type: 'BUILDING', point: new THREE.Vector3(0, 50, 0), normal }, new THREE.Vector3(60, 0, 0));
  assert.equal(system.impactMarks.length, 2);
  const scorch = system.impactMarks.find(m => m.scorch);
  const radius = 12 * (60 / 65) * (0.35 + 0.65 * 0.5);
  near(scorch.mesh.position, new THREE.Vector3(-radius / 2, 2.05, 0), 'scorch lies in the street, out from the wall foot', 1e-6);
  near(new THREE.Vector3(0, 0, 1).applyQuaternion(scorch.mesh.quaternion), new THREE.Vector3(0, 1, 0), 'scorch faces up', 1e-5);
  assert.ok(Math.abs(scorch.mesh.scale.x - 0.3 * radius * 2) < 1e-6, 'scorch starts small');
  assert.ok(scorch.mesh.material.color.r < 0.05, 'a scorch is soot, not a glowing mark');
  system.update(1.3);
  assert.ok(Math.abs(scorch.mesh.scale.x - radius * 2) < 1e-6, 'scorch spreads within 1.2 s');
  for (let t = 0; t < 20; t += 0.5) system.update(0.5);
  assert.ok(system.impactMarks.includes(scorch) && system.impactMarks.length === 1, 'the scorch outlasts the wall mark');
  for (let t = 0; t < 10; t += 0.5) system.update(0.5);
  assert.equal(system.impactMarks.length, 0, 'the scorch is bounded in time');

  system.spawnExplosion({ type: 'BUILDING', point: new THREE.Vector3(0, 6, 0), normal }, new THREE.Vector3(60, 0, 0));
  system.spawnExplosion({ type: 'BUILDING', point: new THREE.Vector3(0, 60, 0), normal: new THREE.Vector3(0, 1, 0) },
    new THREE.Vector3(30, -40, 0));
  assert.equal(system.impactMarks.filter(m => m.scorch).length, 0);
  system.dispose();
});

test('contacts without a surface normal keep the previous emission and add no mark', () => {
  const system = explosionSystem();
  system.spawnExplosion({ type: 'TERRAIN', point: new THREE.Vector3(0, 0, 0) }, new THREE.Vector3(60, 0, 0));
  assert.equal(system.impactMarks.length, 0);
  assert.equal(system.contactFlashes.length, 0);
  assert.ok(system.smokePuffs.every(p => p.vel.y >= 1));
  system.spawnExplosion({ type: 'AIR', point: new THREE.Vector3(0, 900, 0), normal: new THREE.Vector3(1, 0, 0) },
    new THREE.Vector3(200, 0, 0));
  assert.equal(system.impactMarks.length, 0, 'an air burst has no surface');
  system.dispose();
});

test('the shader warmup root links the impact mark program', () => {
  const system = explosionSystem();
  const root = system.createShaderWarmupRoot();
  const marks = root.children.filter(node => node.isMesh && node.material.map === system.markTexture);
  assert.equal(marks.length, 1);
  assert.ok(marks[0].material.polygonOffset && marks[0].material.transparent);
  // Crash aftermath foam and skid trails (#1380) use one vertex-faded decal program.
  assert.ok(root.getObjectByName('CrashAftermathWarmup')?.material.vertexColors);
  system.dispose();
});

test('a slow bomb impact still produces a detonation and water effects use the contact height', () => {
  const system = explosionSystem();
  const velocity = new THREE.Vector3(2, -5, 0);
  system.spawnExplosion({ type: 'TERRAIN', point: new THREE.Vector3(0, 2, 0) }, velocity);
  assert.equal(system.fireballs.length, 0);
  system.spawnExplosion({ type: 'TERRAIN', point: new THREE.Vector3(0, 2, 0) }, velocity,
    { detonation: true });
  assert.ok(system.fireballs.length > 0);

  system.spawnExplosion({ type: 'WATER', point: new THREE.Vector3(0, 12, 0) }, velocity,
    { detonation: true });
  assert.ok(system.waterPlumes.length > 0);
  assert.ok(system.shockwaves.at(-1).mesh.position.y > 12);
  assert.equal(system.persistentWaterWreckages?.length ?? 0, 0);
});
