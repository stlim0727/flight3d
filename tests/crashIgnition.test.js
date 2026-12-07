import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  FIRE_DURATION, IGNITION_MIN_FUEL, crashIgnitionChance, fireDuration, fireSize, fuelShare, resolveCrashIgnition,
} from '../src/effects/crashIgnition.js';
import { ExplosionSystem } from '../src/effects/ExplosionSystem.js';
import { PhysicsIntegratorMethods } from '../src/core/PhysicsIntegrator.js';

const at = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

function withExplosionSystem(fn) {
  const original = ExplosionSystem.prototype.createSparkTexture;
  ExplosionSystem.prototype.createSparkTexture = () => new THREE.Texture();
  const system = new ExplosionSystem(new THREE.Scene());
  try {
    return fn(system);
  } finally {
    system.dispose();
    ExplosionSystem.prototype.createSparkTexture = original;
  }
}

test('ignition chance matches the fableflight crash.rs table', () => {
  // The reference tests, unchanged.
  assert.equal(crashIgnitionChance(1, 0.5 * 8 * 8, 0, false), 0);
  assert.equal(crashIgnitionChance(0, 10_000, 1, true), 0);
  assert.ok(crashIgnitionChance(1, 0.5 * 70 * 70, 1, false) > 0.99);
  assert.ok(Math.abs(crashIgnitionChance(1, 10_000, 0, true) - 0.95) < 1e-6);
  // Dry tanks, at and just over the threshold.
  assert.equal(crashIgnitionChance(IGNITION_MIN_FUEL, 10_000, 1, false), 0);
  assert.ok(crashIgnitionChance(0.03, 10_000, 1, false) > 0);
  // Steep impacts burn more often than flat ones; fuller tanks more than near-empty ones.
  const e = 0.5 * 45 * 45;
  assert.ok(crashIgnitionChance(0.8, e, 1, false) > crashIgnitionChance(0.8, e, 0, false));
  assert.ok(crashIgnitionChance(0.8, e, 0.5, false) > crashIgnitionChance(0.2, e, 0.5, false));
  assert.equal(crashIgnitionChance(Number.NaN, e, 1, false), 0);
});

test('fuel share comes from the tanks; no tanks means nothing to burn', () => {
  assert.equal(fuelShare({ fuelKg: 30, fuelCapacityKg: 120 }), 0.25);
  assert.equal(fuelShare({ fuelKg: 200, fuelCapacityKg: 120 }), 1);
  assert.equal(fuelShare({ fuelKg: 30, fuelCapacityKg: 0 }), 0);
  assert.equal(fuelShare({ fuelKg: Number.NaN, fuelCapacityKg: 120 }), 0);
  assert.equal(fuelShare(null), 0);
  assert.equal(fireDuration(10), FIRE_DURATION.light);
  assert.equal(fireDuration(35.8), FIRE_DURATION.heavy);
  assert.equal(fireDuration(undefined), FIRE_DURATION.light);
  assert.equal(fireSize(10), 1);
  assert.ok(fireSize(35.8) > 2 && fireSize(35.8) <= 2.5, `airliner fire size ${fireSize(35.8)}`);
  assert.equal(fireSize(80), 2.5);
});

test('crash outcomes: empty tanks, water and slow impacts never burn; a hard, fuelled one does', () => {
  const steep = at(40, -55, 0);
  const cases = [
    { name: 'empty tanks', type: 'TERRAIN', velocity: steep, fuel: 0, ignited: false },
    { name: 'reserve only', type: 'TERRAIN', velocity: steep, fuel: IGNITION_MIN_FUEL, ignited: false },
    { name: 'ditching', type: 'WATER', velocity: steep, fuel: 1, ignited: false },
    { name: 'ditching with a burning tank', type: 'WATER', velocity: steep, fuel: 1, tankHit: true, ignited: false },
    { name: 'gear-up slide', type: 'TERRAIN', velocity: at(18, -2, 0), fuel: 1, ignited: false },
    { name: 'empty tanks into a building', type: 'BUILDING', velocity: at(60, 0, 0), fuel: 0.01, ignited: false },
    { name: 'into a building', type: 'BUILDING', velocity: at(30, 0, 0), fuel: 0.3, ignited: true },
    { name: 'into a tower', type: 'TOWER', velocity: at(30, 0, 0), fuel: 0.3, ignited: true },
  ];
  for (const c of cases) {
    const out = resolveCrashIgnition({ type: c.type, point: at(10, 0, 20) }, c.velocity, { fuel: c.fuel, tankHit: c.tankHit, time: 5 });
    assert.equal(out.ignited, c.ignited, c.name);
  }
  // Straight in at speed with full tanks: chance > 0.99, so nearly every seed burns.
  let burned = 0;
  for (let i = 0; i < 50; i++) {
    const out = resolveCrashIgnition({ type: 'TERRAIN', point: at(i * 37, 0, -i * 11) }, at(5, -75, 0), { fuel: 1, time: i });
    assert.ok(out.chance > 0.99 && out.steep > 0.99);
    if (out.ignited) burned++;
  }
  assert.ok(burned >= 48, `burned: ${burned}`);
  assert.equal(resolveCrashIgnition({ type: 'AIR', point: at() }, at(100, 0, 0), { fuel: 1 }).ignited, null,
    'an air burst is left to the caller');
});

test('a fixed impact and time give the same outcome; the draw follows the seed', () => {
  const crash = { type: 'TERRAIN', point: at(120.5, 33, -48.25) };
  const velocity = at(42, -20, 8);
  const first = resolveCrashIgnition(crash, velocity, { fuel: 0.6, time: 17.5 });
  assert.ok(first.chance > 0.1 && first.chance < 0.9, `chance: ${first.chance}`);
  for (let i = 0; i < 5; i++) assert.deepEqual(resolveCrashIgnition(crash, velocity, { fuel: 0.6, time: 17.5 }), first);
  // Across many sites the burn rate follows the chance.
  let burned = 0;
  const n = 400;
  for (let i = 0; i < n; i++) {
    if (resolveCrashIgnition({ type: 'TERRAIN', point: at(i * 13.7, 0, i * -7.1) }, velocity, { fuel: 0.6, time: i * 0.5 }).ignited) burned++;
  }
  assert.ok(Math.abs(burned / n - first.chance) < 0.1, `rate ${burned / n} vs chance ${first.chance}`);
});

test('an unignited crash has no fireball, fire or smoke column; only dust and fragments', () => {
  withExplosionSystem(system => {
    system.spawnExplosion({ type: 'TERRAIN', point: at(0, 5, 0) }, at(110, -30, 0), { ignited: false, fuel: 0.4 });
    assert.equal(system.fireballs.length, 0);
    assert.equal(system.cometDebris.length, 0);
    assert.equal(system.persistentWreckages.length, 0);
    assert.equal(system.persistentWreckage, null);
    assert.ok(system.smokePuffs.length > 0 && system.smokePuffs.every(p => p.isDust), 'brief dust only');
    assert.ok(system.debrisParticles.length > 0, 'fragments still fly');
    assert.ok(system.lightPool.every(l => l.light.intensity === 0), 'no fire flash');
    for (let t = 0; t < 10; t += 0.1) system.update(0.1);
    assert.equal(system.fireballs.length, 0);
    assert.equal(system.smokePuffs.length, 0, 'the dust settles');
  });
});

test('an ignited crash burns on for its fire duration with a smoke column, then goes out', () => {
  withExplosionSystem(system => {
    // Slow, but ignited (a building): the fuel still makes a fireball.
    system.spawnExplosion({ type: 'TERRAIN', point: at(0, 5, 0) }, at(30, -5, 0), { ignited: true, fuel: 0.8, fireDuration: 85 });
    assert.ok(system.fireballs.length > 0, 'fireball');
    assert.equal(system.persistentWreckages.length, 1);
    const wreck = system.persistentWreckage;
    assert.equal(wreck.fire, true);
    assert.equal(wreck.duration, 85);
    // The fire follows the piece it burns on, and stays put once that is gone.
    const scene = new THREE.Scene();
    const fuselage = new THREE.Object3D();
    scene.add(fuselage);
    system.followWreckage(fuselage);
    fuselage.position.set(40, 2, 0);
    let flames = 0, darkSmoke = 0;
    for (let t = 0; t < 60; t += 0.1) {
      system.update(0.1);
      flames = Math.max(flames, system.fireballs.length);
      darkSmoke = Math.max(darkSmoke, system.smokePuffs.filter(p => !p.isDust).length);
    }
    assert.equal(wreck.pos.x, 40, 'burns on the fuselage');
    scene.remove(fuselage);
    fuselage.position.set(90, 2, 0);
    system.update(0.1);
    assert.equal(wreck.pos.x, 40, 'stays where the fuselage was taken away');
    assert.ok(flames >= 3, `flames: ${flames}`);
    assert.ok(darkSmoke >= 10, `smoke column puffs: ${darkSmoke}`);
    assert.ok(system.fireballs.length <= 60 && system.smokePuffs.length <= 120, 'within the particle budgets');
    assert.equal(system.persistentWreckages.length, 1, 'still burning at 60 s');
    for (let t = 0; t < 30; t += 0.1) system.update(0.1);
    assert.equal(system.persistentWreckages.length, 0, 'out after 85 s');
    for (let t = 0; t < 6; t += 0.1) system.update(0.1);
    assert.equal(system.fireballs.length, 0);
  });
});

test('remote and replayed crashes without an outcome keep the 30 s smoke', () => {
  withExplosionSystem(system => {
    system.spawnExplosion({ type: 'TERRAIN', point: at(0, 5, 0) }, at(110, -30, 0));
    assert.ok(system.fireballs.length > 0);
    assert.equal(system.persistentWreckage.duration, 30);
    assert.equal(system.persistentWreckage.fire, false);
  });
});

test('the street scorch below a wall strike grows with the fuel aboard', () => {
  const sizes = [];
  for (const fuel of [0.05, 1]) {
    withExplosionSystem(system => {
      system.terrain = { getHeight: () => 0 };
      const crash = { type: 'BUILDING', point: at(0, 30, 0), normal: at(-1, 0, 0) };
      system.spawnExplosion(crash, at(70, 0, 0), { ignited: true, fuel });
      const scorch = system.impactMarks.find(m => m.scorch);
      sizes.push(scorch.size);
    });
  }
  assert.ok(sizes[1] > sizes[0] * 1.5, `scorch sizes ${sizes}`);
  withExplosionSystem(system => {
    system.terrain = { getHeight: () => 0 };
    system.spawnExplosion({ type: 'BUILDING', point: at(0, 30, 0), normal: at(-1, 0, 0) }, at(70, 0, 0), { ignited: false, fuel: 0.01 });
    assert.equal(system.impactMarks.filter(m => m.scorch).length, 0, 'no fuel fire, no scorch');
    assert.equal(system.impactMarks.length, 1, 'the strike still marks the wall');
  });
});

function crashSim({ fuelKg, burning = false, wingspan = 10, followed = [] }) {
  const sim = Object.create(PhysicsIntegratorMethods.prototype);
  const calls = [];
  Object.assign(sim, {
    isCrashed: false,
    totalSimTime: 30,
    linearVelocity: at(),
    flightWarnings: { reset() {} },
    telemetry: {},
    explosionSystem: {
      spawnExplosion: (...args) => calls.push(['explosion', ...args]),
      followWreckage: object => followed.push(object),
    },
    audio: { playExplosion: (...args) => calls.push(['audio', ...args]) },
    aircraft: { triggerCrashVisuals() {}, group: new THREE.Group() },
    aircraftBreakup: { radius: 25, spawn() {}, mainPiece: { object: 'fuselage' } },
    cameraSystem: { beginCrashView() {}, addTrauma() {} },
    autopilot: { disengage() {} },
    engines: { setThrottle() {}, fuelKg, fuelCapacityKg: 4000 },
    aero: { wingspan },
    controls: {},
    playerLocalizedDamage: burning ? { burning: true } : null,
  });
  return { sim, calls };
}

test('triggerCrash records the fuel share and outcome, and passes them to the effects and audio', () => {
  const steepFast = at(10, -80, 0);
  const dry = crashSim({ fuelKg: 40 });
  const dryResult = { type: 'TERRAIN', point: at(3, 0, 4) };
  dry.sim.triggerCrash(dryResult, steepFast);
  assert.equal(dryResult.fuel, 0.01);
  assert.equal(dryResult.ignited, false);
  const [, , , dryOptions] = dry.calls.find(c => c[0] === 'explosion');
  assert.equal(dryOptions.ignited, false);
  assert.equal(dry.calls.find(c => c[0] === 'audio')[2].ignited, false, 'no detonation without a fire');

  const followed = [];
  const full = crashSim({ fuelKg: 4000, wingspan: 35.8, followed });
  const fullResult = { type: 'TERRAIN', point: at(3, 0, 4) };
  full.sim.triggerCrash(fullResult, steepFast);
  assert.equal(fullResult.fuel, 1);
  // chance > 0.99 here; the seed for this point and time draws under it.
  assert.equal(fullResult.ignited, resolveCrashIgnition(fullResult, steepFast, { fuel: 1, time: 30 }).ignited);
  assert.equal(fullResult.ignited, true);
  const [, , , fullOptions] = full.calls.find(c => c[0] === 'explosion');
  assert.deepEqual({ ignited: fullOptions.ignited, fuel: fullOptions.fuel, fireDuration: fullOptions.fireDuration, fireSize: fullOptions.fireSize },
    { ignited: true, fuel: 1, fireDuration: FIRE_DURATION.heavy, fireSize: fireSize(35.8) });
  assert.deepEqual(followed, ['fuselage'], 'the fire follows the fuselage');

  // A tank already burning from a hit goes up even in a slow, flat crash.
  const hit = crashSim({ fuelKg: 3000, burning: true });
  const hitResult = { type: 'TERRAIN', point: at(-50, 0, 12) };
  hit.sim.triggerCrash(hitResult, at(20, -1, 0));
  const flat = resolveCrashIgnition(hitResult, at(20, -1, 0), { fuel: 0.75, time: 30 });
  const tank = resolveCrashIgnition(hitResult, at(20, -1, 0), { fuel: 0.75, tankHit: true, time: 30 });
  assert.equal(flat.chance, 0);
  assert.ok(Math.abs(tank.chance - 0.95 * 0.75) < 1e-9);
  assert.equal(hitResult.ignited, tank.ignited);
});

test('the crash detonation is skipped when the fuel did not catch', async () => {
  const { FlightAudio } = await import('../src/audio/FlightAudio.js');
  const played = [];
  const audio = Object.create(FlightAudio.prototype);
  Object.assign(audio, {
    ctx: null, isMuted: false, isPaused: false, volume: 1, masterGain: {},
    silenceOnCrash() {},
    combat: { playExplosion: () => played.push('boom') },
    impacts: { playSnap: () => played.push('snap') },
  });
  audio.playExplosion(false, { surface: 'ground', severity: 1, ignited: false });
  audio.playExplosion(false, { surface: 'ground', severity: 1, ignited: true });
  audio.playExplosion(false, { surface: 'ground', severity: 1 });
  assert.deepEqual(played, ['snap', 'boom', 'snap', 'boom', 'snap']);
});
