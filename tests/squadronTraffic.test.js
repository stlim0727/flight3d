import test from 'node:test';
import assert from 'node:assert/strict';
import { Euler, Quaternion, Vector3 } from 'three';
import { separationGuidance, sweptAircraftContact, trafficShape } from '../src/physics/squadronTraffic.js';
import { AirToAirMissileSystem, BanditTarget } from '../src/weapons/AirToAirMissileSystem.js';

const shape = trafficShape({ id: 'C172' });
const tick = 1 / 120;
const pose = (start, end, yaw = 0) => ({
  shape, prevPosition: new Vector3(...start), position: new Vector3(...end),
  quaternion: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw),
});

test('sweeps oriented airframes through head-on, overtake and grazing passes', () => {
  const a = pose([0, 0, -40], [0, 0, 40], Math.PI);
  const headOn = pose([0, 0, 40], [0, 0, -40]);
  const hit = sweptAircraftContact(a, headOn);
  assert.ok(hit.time > 0.4 && hit.time < 0.5);
  assert.ok(hit.position.length() < 2);
  assert.equal(sweptAircraftContact(a, pose([0, 4, 40], [0, 4, -40])), null);
  assert.ok(sweptAircraftContact(a, pose([0, 0, 0], [0, 0, 10], Math.PI)));
  // Two C172 wings extend 11 m from centre to centre plus two 0.6 m tips.
  assert.ok(sweptAircraftContact(a, pose([12.19, 0, 40], [12.19, 0, -40])));
  assert.equal(sweptAircraftContact(a, pose([12.21, 0, 40], [12.21, 0, -40])), null);
  const longWing = trafficShape({ id: 'addon', lengthM: 8, wingspanM: 36 });
  const parked = pose([0, 0, 0], [0, 0, 0]);
  const taxi = { ...pose([21, 0, 5], [21, 0, -5]), shape: longWing };
  assert.ok(sweptAircraftContact(parked, taxi));
  taxi.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  assert.equal(sweptAircraftContact(parked, taxi), null);
});

const add = (system, faction, x, z, vz) => system.addTarget(new BanditTarget({
  groupId: faction, faction, aircraftId: 'C172', position: new Vector3(x, 100, z),
  velocity: new Vector3(0, 0, vz), allowRespawn: false,
}));

function encounter(faction, fps, offset) {
  const system = new AirToAirMissileSystem();
  const a = add(system, 'friendly', 0, -25, 135);
  const b = add(system, faction, offset, 25, -135);
  const world = { spectator: true, formationsActive: true, position: a.position };
  assert.deepEqual(system.update(0, world), []);
  const events = [];
  for (let frame = 0; frame < fps; frame++) events.push(...system.update(1 / fps, world));
  const hits = events.filter(e => e.type === 'aircraftContact');
  assert.ok(hits.every(e => e.aircraftIds.includes(a.id) && e.aircraftIds.includes(b.id)));
  assert.equal(a.alive, b.alive);
  return { alive: a.alive, points: hits.map(h => h.position.toArray()),
    losses: events.filter(e => e.type === 'kill' && e.source === 'collision').length, score: system.splashCount };
}

test('same-side and opposite-side contacts resolve once across seeds and render rates', () => {
  for (let seed = 1; seed <= 6; seed++) {
    // Repeatable lateral jitter with alternating clear and overlapping paths.
    const offset = (seed % 2 ? 13 : 0) + Math.sin(seed * 37) * 0.5;
    const expected = encounter('friendly', 120, offset);
    assert.equal(expected.alive, seed % 2 === 1);
    assert.equal(expected.losses, expected.alive ? 0 : 2);
    assert.equal(expected.points.length, expected.alive ? 0 : 1);
    assert.equal(expected.score, 0);
    for (const fps of [30, 60, 144]) assert.deepEqual(encounter('hostile', fps, offset), expected);
  }
});

test('spectator camera, paused frames and removed takeover track never create contacts', () => {
  const system = new AirToAirMissileSystem();
  const followed = add(system, 'friendly', 0, 0, 0);
  const world = { active: false, spectator: true, formationsActive: true, playerAircraftId: 'C172',
    position: followed.position.clone(), velocity: new Vector3(), quaternion: new Quaternion(), onGround: true };
  assert.deepEqual(system.update(tick, world), []);
  system.removeTarget(followed, { playerTakeover: true });
  world.spectator = false;
  assert.deepEqual(system.update(tick, world), []);
  const taxi = add(system, 'friendly', 0, -12, 8);
  assert.deepEqual(system.update(0, world), []);
  assert.equal(taxi.position.z, -12);
  const events = system.update(1, world);
  const hits = events.filter(e => e.type === 'aircraftContact');
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].aircraftIds, [taxi.id, followed.id]);
  assert.ok(hits[0].playerInvolved);
  assert.equal(taxi.alive, true);
  assert.equal(taxi.damage, hits[0].normalizedDamage);
  assert.ok(taxi.damage > 0 && taxi.damage < 1);
  taxi.velocity.set(0, 0, 0);
  assert.equal(system.update(0.25, world).filter(e => e.type === 'aircraftContact').length, 0);
  taxi.position.z = -30;
  system.update(tick, world);
  taxi.position.z = 0;
  assert.equal(system.update(tick, world).filter(e => e.type === 'aircraftContact').length, 1);
  system.reset();
  assert.deepEqual(system.update(tick, world), []);
});

test('taking control during a scrape preserves pair identity and damage until separation', () => {
  const system = new AirToAirMissileSystem();
  const followed = add(system, 'friendly', 0, 0, 0);
  const wingman = add(system, 'friendly', 9, 0, 0);
  const world = { spectator: true, formationsActive: true, playerAircraftId: 'C172',
    position: followed.position, velocity: followed.velocity, quaternion: new Quaternion() };
  assert.equal(system.update(tick, world).filter(e => e.type === 'aircraftContact').length, 1);
  const damage = wingman.damage;
  system.removeTarget(followed, { playerTakeover: true });
  world.spectator = false;
  assert.ok(damage > 0);
  assert.deepEqual(system.update(3 * tick, world), []);
  assert.equal(wingman.damage, damage);
});

test('airborne player sweep matches a moving AI at different render rates', () => {
  function run(fps) {
    const system = new AirToAirMissileSystem({ banditCount: 0 });
    add(system, 'hostile', 0, 50, -25);
    const world = { active: true, formationsActive: true, playerAircraftId: 'C172', playerFaction: 'friendly',
      position: new Vector3(0, 100, -50), velocity: new Vector3(0, 0, 175), quaternion: new Quaternion() };
    for (let frame = 0; frame < fps; frame++) {
      world.position.addScaledVector(world.velocity, 1 / fps);
      const hit = system.update(1 / fps, world).find(event => event.type === 'aircraftContact');
      if (hit) return hit.position;
    }
    assert.fail('expected player contact');
  }
  assert.ok(run(30).distanceTo(run(144)) < 1e-6);
});

test('separation gives both pilots a compatible turn and permits clear or opening passes', () => {
  const track = (key, z, vz, heading) => ({ key, alive: true, trafficRadius: 7, heading,
    position: new Vector3(0, 100, z), velocity: new Vector3(0, 0, vz) });
  const a = track(10, 50, -50, 0), b = track(20, -50, 50, Math.PI);
  const traffic = [a, b];
  assert.ok(separationGuidance(a, traffic).heading > a.heading);
  assert.ok(separationGuidance(b, traffic).heading > b.heading);
  b.position.x = 24;
  assert.equal(separationGuidance(a, traffic), null);
  b.position.x = 0;
  b.position.z = 51;
  assert.equal(separationGuidance(a, traffic), null);
  b.position.z = -50;
  b.velocity.z = -20;
  b.heading = 0;
  assert.ok(separationGuidance(a, traffic).heading < 0);
  assert.ok(separationGuidance(b, traffic).heading > 0);
});

test('separation turns away from where slowly converging traffic is now, not toward its predicted miss', () => {
  // The Enterprise raid contact: a wingman 18 m to the left and slightly behind
  // drifts right and would pass a few metres off the right wing. Turning away
  // from the predicted miss would send both aircraft into each other.
  const a = { key: 1, alive: true, trafficRadius: 7, heading: 0,
    position: new Vector3(0, 100, 0), velocity: new Vector3(0, 0, -150) };
  const b = { key: 3, alive: true, trafficRadius: 7, heading: Math.atan2(5.5, 152),
    position: new Vector3(-18, 100, 12), velocity: new Vector3(5.5, 0, -152) };
  const traffic = [a, b];
  const forA = separationGuidance(a, traffic), forB = separationGuidance(b, traffic);
  assert.equal(forA.direction, 1);
  assert.ok(forA.heading > a.heading);
  assert.equal(forB.direction, -1);
  assert.ok(forB.heading < b.heading);
});

test('separation keeps its turn while the same aircraft stays the threat unless the other side is clearly safer', () => {
  // Exactly opposing traffic: either turn clears equally, so a held turn stays.
  const a = { key: 1, alive: true, trafficRadius: 7, heading: 0,
    position: new Vector3(0, 100, 0), velocity: new Vector3(0, 0, -150) };
  const b = { key: 3, alive: true, trafficRadius: 7, heading: Math.PI,
    position: new Vector3(0, 100, -600), velocity: new Vector3(0, 0, 150) };
  assert.equal(separationGuidance(a, [a, b]).direction, 1);
  const held = separationGuidance(a, [a, b], { otherKey: 3, direction: -1 });
  assert.equal(held.direction, -1);
  assert.ok(held.heading < a.heading);
  // A held turn toward opposing traffic 12 m to the right is reversed, and a
  // turn held for a different aircraft is chosen afresh.
  b.position.x = 12;
  assert.equal(separationGuidance(a, [a, b]).direction, -1);
  assert.equal(separationGuidance(a, [a, b], { otherKey: 3, direction: 1 }).direction, -1);
  assert.equal(separationGuidance(a, [a, b], { otherKey: 7, direction: 1 }).direction, -1);
});

// Wings level at heading 0; positive roll puts the right wing down.
const banked = rollDeg => new Quaternion().setFromEuler(new Euler(0, 0, -rollDeg * Math.PI / 180, 'YXZ'));

test('separation predicts converging turns that pass clear on straight lines', () => {
  // Parallel wingmen 60 m apart, each banked 45 degrees toward the other.
  const a = { key: 1, alive: true, trafficRadius: 7, heading: 0, quaternion: banked(45),
    position: new Vector3(0, 100, 0), velocity: new Vector3(0, 0, -150) };
  const b = { key: 2, alive: true, trafficRadius: 7, heading: 0, quaternion: banked(-45),
    position: new Vector3(60, 100, 0), velocity: new Vector3(0, 0, -150) };
  const forA = separationGuidance(a, [a, b]), forB = separationGuidance(b, [a, b]);
  assert.equal(forA?.direction, -1);
  assert.equal(forB?.direction, 1);
  assert.equal(forA.rollRateLimit, 60);
  // Wings level, the same pair holds its separation.
  a.quaternion = banked(0);
  b.quaternion = banked(0);
  assert.equal(separationGuidance(a, [a, b]), null);
});

test('separation picks the escape that also clears other nearby aircraft', () => {
  const a = { key: 1, alive: true, trafficRadius: 7, heading: 0,
    position: new Vector3(0, 100, 0), velocity: new Vector3(0, 0, -150) };
  const threat = { key: 5, alive: true, trafficRadius: 7, heading: Math.PI,
    position: new Vector3(12, 100, -600), velocity: new Vector3(0, 0, 150) };
  assert.equal(separationGuidance(a, [a, threat]).direction, -1);
  const neighbour = { key: 2, alive: true, trafficRadius: 7, heading: 0,
    position: new Vector3(-25, 100, 0), velocity: new Vector3(0, 0, -150) };
  assert.equal(separationGuidance(a, [a, threat, neighbour]).direction, 1);
});

test('separation climbs away from traffic below and descends away from traffic above', () => {
  const a = { key: 1, alive: true, trafficRadius: 7, heading: 0,
    position: new Vector3(0, 1000, 0), velocity: new Vector3(0, 0, -150) };
  const b = { key: 2, alive: true, trafficRadius: 7, heading: Math.PI,
    position: new Vector3(0, 1012, -600), velocity: new Vector3(0, 0, 150) };
  const forA = separationGuidance(a, [a, b]), forB = separationGuidance(b, [a, b]);
  assert.equal(forA.vertical, -1);
  assert.ok(forA.altitude < a.position.y);
  assert.equal(forB.vertical, 1);
  assert.ok(forB.altitude > b.position.y);
  // Level traffic splits by identity, and a held sense is kept.
  b.position.y = 1000;
  assert.equal(separationGuidance(a, [a, b]).vertical, -1);
  assert.equal(separationGuidance(b, [a, b]).vertical, 1);
  assert.equal(separationGuidance(a, [a, b], { otherKey: 2, direction: 1, vertical: 1 }).vertical, 1);
});

test('separation sees a fast pass that enters clearance before closest approach reaches the horizon', () => {
  const a = { key: 1, alive: true, trafficRadius: 7, heading: 0,
    position: new Vector3(0, 100, 0), velocity: new Vector3(0, 0, -50) };
  const b = { key: 2, alive: true, trafficRadius: 7, heading: Math.PI,
    position: new Vector3(0, 100, -415), velocity: new Vector3(0, 0, 50) };
  // The pass enters the 22 m clearance at 3.93 s but reaches its closest point at 4.15 s.
  assert.equal(separationGuidance(a, [a, b])?.otherKey, b.key);
});

test('separation ranks conflicts by clearance entry regardless of traffic order', () => {
  const a = { key: 1, alive: true, trafficRadius: 7, heading: 0,
    position: new Vector3(0, 100, 0), velocity: new Vector3(0, 0, -50) };
  const b = { key: 2, alive: true, trafficRadius: 7, heading: Math.PI,
    position: new Vector3(0, 100, -200), velocity: new Vector3(0, 0, 50) };
  const c = { ...b, key: 3, trafficRadius: 57, position: new Vector3(0, 100, -220) };
  // The larger aircraft enters clearance first, although its closest approach is later.
  assert.equal(separationGuidance(a, [a, b, c])?.otherKey, c.key);
  assert.equal(separationGuidance(a, [a, c, b])?.otherKey, c.key);
});
