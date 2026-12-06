import test from 'node:test';
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { registerAddonAircraft, unregisterAddonAircraft } from '../src/config/aircraftConfigs.js';
import { toBodyOffset } from '../src/physics/combatDamage.js';
import {
  advanceWingLoss, applyLocalizedHit, classifyLocalizedHit, createLocalizedDamage,
  localizedFireDamage, localizedFlightEffects, localizedRollMoment,
} from '../src/physics/localizedCombatDamage.js';
import { AirToAirMissileSystem, BanditTarget } from '../src/weapons/AirToAirMissileSystem.js';
import { shrapnelHitZone } from '../src/weapons/AntiAirDefense.js';
import { BanditFlightModel } from '../src/weapons/BanditFlightModel.js';
import { buildGunSpec, VulcanCannon } from '../src/weapons/VulcanCannon.js';
import { SimulatorClass } from './helpers/simulatorClass.js';

const aircraftId = 'TEST_PACIFIC';
function withAircraft(multiplier, run) {
  registerAddonAircraft([{ id: aircraftId, config: { id: aircraftId, damageMultiplier: multiplier, fuelFireChance: 0 } }]);
  try { return run(); }
  finally { unregisterAddonAircraft(aircraftId); }
}

test('same Hellcat ammunition requires 58 body hits against Hellcat durability and 29 against Zero durability', () => {
  for (const [multiplier, expected] of [[0.7, 58], [1.4, 29]]) {
    withAircraft(multiplier, () => {
      const system = new AirToAirMissileSystem();
      const target = new BanditTarget({ aircraftId, position: new Vector3(), velocity: new Vector3() });
      let hits = 0;
      while (target.alive && hits <= expected) {
        system._applyGunHits([{ type: 'bulletHit', target, damage: 25, integrity: 1000,
          position: target.position.clone() }], []);
        hits++;
      }
      assert.equal(hits, expected);
      assert.equal(target.alive, false);
      assert.equal(target.damageZones.fuselage, 1);
    });
  }
});

test('aircraft orientation maps world hits into each of the six zones', () => {
  const origin = new Vector3(11, 200, -80);
  const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  for (const [point, zone] of [
    [[-2, 1, -3], 'wingL'], [[2, 1, 3], 'wingR'], [[0, 0, -3], 'engine'],
    [[0, 0, 2], 'tail'], [[0, 0.4, 0], 'cockpit'], [[0, 0.29, 0], 'fuselage'],
  ]) {
    const world = new Vector3(...point).applyQuaternion(rotation).add(origin);
    assert.equal(classifyLocalizedHit(toBodyOffset(world, origin, rotation)), zone);
  }
});

test('localized damage roll moment follows the sign of actual lift', () => {
  const state = createLocalizedDamage({ damageMultiplier: 1 });
  applyLocalizedHit(state, 'wingL', 0.2, 1);
  const effects = localizedFlightEffects(state);
  assert.ok(effects.rollBias > 0);
  assert.equal(localizedRollMoment(effects, 0.8), effects.rollBias);
  assert.equal(localizedRollMoment(effects, -0.8), -effects.rollBias);

  const flight = new BanditFlightModel(new Vector3(0, 1000, 0), new Vector3(0, 0, -80));
  const positiveLift = flight.measure(1 / 120, 1000, 1000);
  assert.ok(positiveLift.cl > 0);
  flight.step(1 / 120, 0.2, 1000, null, state);
  assert.ok(flight.angularVelocity.z > 0, 'left wing damage rolls +Z under positive lift');

  const pushOver = new BanditFlightModel(new Vector3(0, 1000, 0), new Vector3(0, 45, -220));
  pushOver.quaternion.identity();
  const negativeLift = pushOver.measure(1 / 120, 1000, 1000);
  assert.ok(negativeLift.cl < 0);
  const baseline = new BanditFlightModel(new Vector3(0, 1000, 0), new Vector3(0, 45, -220));
  baseline.quaternion.identity();
  baseline.command.elevator = -0.2;
  pushOver.command.elevator = -0.2;
  baseline.step(1 / 120, 0, 1000);
  pushOver.step(1 / 120, 0, 1000, null, state);
  assert.ok(pushOver.angularVelocity.z < baseline.angularVelocity.z,
    'left wing damage reverses the roll increment under negative lift');
});

test('component hits drive roll, throttle limits, wing loss and tail authority', () => {
  const state = createLocalizedDamage({ damageMultiplier: 1 });
  const flight = new BanditFlightModel(new Vector3(0, 1000, 0), new Vector3(0, 0, -80));
  flight.command.throttle = 1;
  applyLocalizedHit(state, 'wingL', 0.2, 1);
  applyLocalizedHit(state, 'engine', 0.2, 1);
  applyLocalizedHit(state, 'tail', 0.2, 1);
  let effects = localizedFlightEffects(state);
  assert.ok(effects.rollBias > 0);
  assert.ok(effects.rollAuthority < 1);
  assert.equal(effects.pitchYawAuthority, 0.5);
  flight.step(1 / 120, 0.6, 1000, state.zones, state);
  assert.ok(flight.angularVelocity.z > 0);
  assert.equal(flight.engines.throttleCommand, 0.75);
  applyLocalizedHit(state, 'engine', 0.8, 1);
  applyLocalizedHit(state, 'tail', 0.8, 1);
  applyLocalizedHit(state, 'wingL', 0.8, 1);
  effects = localizedFlightEffects(state);
  assert.equal(effects.pitchYawAuthority, 0);
  assert.equal(effects.rollAuthority, 0);
  assert.ok(effects.noseDown < 0);
  flight.step(1 / 120, 0.6, 1000, state.zones, state);
  assert.equal(flight.engines.thrust[0], 0);
  assert.equal(advanceWingLoss(state, 0.5), false);
  assert.equal(advanceWingLoss(state, 0.2), true);
});

test('fuel ignition is target-specific and burns at 2.5% per second', () => {
  const hellcat = createLocalizedDamage({ damageMultiplier: 0.7, fuelFireChance: 0.05 });
  const zero = createLocalizedDamage({ damageMultiplier: 1.4, fuelFireChance: 0.35 });
  for (const state of [hellcat, zero]) applyLocalizedHit(state, 'fuselage', 0.025, 0.15, { source: 'gun' });
  assert.equal(hellcat.ignitionSource, null);
  applyLocalizedHit(zero, 'fuselage', 0.025, 0, { source: 'antiAir' });
  assert.equal(localizedFireDamage(hellcat, 2), 0);
  assert.equal(localizedFireDamage(zero, 2), 0.05);
  const system = new AirToAirMissileSystem();
  const target = new BanditTarget({ position: new Vector3(0, 100, 0), velocity: new Vector3() });
  target.localizedDamage = zero;
  target.damage = 0.98;
  const events = [];
  system._updateCombatAircraft(target, 1, { terrainHeight: () => 0 }, events);
  assert.equal(target.alive, false);
  const kill = events.find(event => event.type === 'kill');
  assert.equal(kill.source, 'fuelFire');
  assert.equal(kill.ignitionSource, 'gun');
});

test('AA fuselage ignition scales with damage and caps at the aircraft chance', () => {
  const hit = (amount, roll, source = 'antiAir') => {
    const state = createLocalizedDamage({ damageMultiplier: 2, fuelFireChance: 0.3 });
    applyLocalizedHit(state, 'fuselage', amount, roll, { source });
    return state.ignitionSource;
  };
  assert.equal(hit(0.001, 0.01), null);
  assert.equal(hit(0.001, 0.005), 'antiAir');
  assert.equal(hit(0.05, 0.29), 'antiAir');
  assert.equal(hit(0.2, 0.31), null);
  assert.equal(hit(0.001, 0.01, 'gun'), 'gun');
});

test('first player cockpit hit injures and buffers shootdown, second incapacitates', () => {
  withAircraft(1.4, () => {
    const player = { currentAircraftId: aircraftId, playerDamage: 0.98,
      triggerCrash() { this.isCrashed = true; } };
    const event = { source: 'gun', normalizedDamage: 0.09, localOffset: new Vector3(0, 0.4, 0) };
    const apply = SimulatorClass.prototype.applyPlayerCombatDamage;
    apply.call(player, event);
    assert.ok(player.playerDamage < 1);
    assert.equal(player.isCrashed, undefined);
    assert.equal(player.playerLocalizedDamage.cockpitHits, 1);
    const effects = localizedFlightEffects(player.playerLocalizedDamage);
    assert.ok(effects.rollAuthority < 1 && effects.gLoadScale > 1);
    apply.call(player, event);
    assert.equal(player.isCrashed, true);
  });
  const ai = createLocalizedDamage({ damageMultiplier: 1 });
  assert.equal(applyLocalizedHit(ai, 'cockpit', 0.26, 1).fatal, true);
});

test('Type 99 rounds take longer to reach the same distance and drop farther', () => {
  const world = { active: true, position: new Vector3(0, 200, 0), quaternion: new Quaternion(),
    velocity: new Vector3() };
  function drop(muzzleVelocityMps, gravityScale, caliberMm, projectileMassKg) {
    const cannon = new VulcanCannon(buildGunSpec([{ muzzleVelocityMps, gravityScale, caliberMm,
      projectileMassKg, muzzleOffset: [0, 0, 0] }]));
    cannon._spawnBullet(world);
    const [bullet] = cannon.bullets;
    while (bullet.position.z > -300) cannon.update(1 / 480, world, []);
    return { time: bullet.age, distance: 200 - bullet.position.y };
  }
  const browning = drop(880, 1, 12.7, 0.045);
  const cannon = drop(600, 1.35, 20, 0.128);
  assert.ok(cannon.time > browning.time);
  assert.ok(cannon.distance > browning.distance * 2);
});

test('AA shrapnel distribution is 50% fuselage, 15% each wing and 20% tail', () => {
  const count = {};
  for (let index = 0; index < 100; index++) {
    const zone = shrapnelHitZone((index + 0.5) / 100);
    count[zone] = (count[zone] ?? 0) + 1;
  }
  assert.deepEqual(count, { fuselage: 50, wingL: 15, wingR: 15, tail: 20 });
});

test('mixed mounts fire independently and the sight switches after primary ammo runs out', () => {
  const spec = buildGunSpec([
    { capacity: 1, roundsPerSecond: 18, muzzleVelocityMps: 600, gravityScale: 1.35 },
    { capacity: 1000, roundsPerSecond: 25, muzzleVelocityMps: 750, gravityScale: 1 },
  ]);
  const gun = new VulcanCannon(spec);
  const world = { active: true, position: new Vector3(0, 1000, 0), quaternion: new Quaternion(),
    velocity: new Vector3() };
  const target = { alive: true, position: new Vector3(0, 1000, -300), velocity: new Vector3() };
  const primary = gun.aimPoint(world, target).timeOfFlight;
  gun.setTrigger(true);
  for (let tick = 0; tick < 9; tick++) gun.update(1 / 120, world, []);
  assert.deepEqual(gun.getAmmoState().mountRounds, [0, 999]);
  assert.ok(gun.aimPoint(world, target).timeOfFlight < primary);
  assert.deepEqual(gun.bullets.map(bullet => bullet.spec.gravityScale).sort(), [1, 1.35]);
});
