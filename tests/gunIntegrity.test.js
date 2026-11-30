import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildGunSpec } from '../src/weapons/VulcanCannon.js';
import { AirToAirMissileSystem, BanditTarget } from '../src/weapons/AirToAirMissileSystem.js';

function fixedRangeKillTime(gunOverrides, seconds = 8) {
  const system = new AirToAirMissileSystem();
  system.setGunSpec(buildGunSpec([{
    id: 'test-gun',
    caliberMm: 12.7,
    capacity: 2400,
    roundsPerSecond: 75,
    muzzleVelocityMps: 890,
    projectileMassKg: 0.045,
    muzzleOffsets: [[0, 0, -1.3]],
    ...gunOverrides,
  }]));
  const target = new BanditTarget({
    callsign: 'BANDIT 1',
    position: new THREE.Vector3(0, 3000, -220),
    velocity: new THREE.Vector3(),
  });
  system.addTarget(target);
  const world = {
    active: true,
    onGround: false,
    position: new THREE.Vector3(0, 3000, 0),
    velocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    terrainHeight: () => 0,
  };
  system.setGunTrigger(true);
  const dt = 1 / 120;
  for (let frame = 0; frame < Math.round(seconds / dt); frame++) {
    system.update(dt, world);
    if (!target.alive) return (frame + 1) * dt;
  }
  return null;
}

test('gun integrity scales damage to target integrity without changing legacy guns', () => {
  const legacy = fixedRangeKillTime({ damagePerHit: 0.16 });
  const explicitIntegrity = fixedRangeKillTime({ damagePerHit: 160, integrity: 1000 });
  assert.ok(legacy > 0 && legacy < 1);
  assert.equal(explicitIntegrity, legacy,
    'integrity-scaled gun should match legacy');

  const weaker = fixedRangeKillTime({ damagePerHit: 25, integrity: 1000 });
  assert.ok(weaker > legacy * 2, `weaker gun must take longer: ${weaker} vs ${legacy}`);
});

test('each bullet uses its own mount integrity when mixed gun specs are installed', () => {
  const system = new AirToAirMissileSystem();
  system.setGunSpec(buildGunSpec([
    { id: 'heavy', caliberMm: 20, capacity: 100, roundsPerSecond: 10, muzzleVelocityMps: 800,
      projectileMassKg: 0.1, damagePerHit: 160, integrity: 1000, muzzleOffsets: [[-1, 0, -1]] },
    { id: 'legacy', caliberMm: 12.7, capacity: 100, roundsPerSecond: 10, muzzleVelocityMps: 800,
      projectileMassKg: 0.045, damagePerHit: 0.16, muzzleOffsets: [[1, 0, -1]] },
  ]));
  const target = new BanditTarget({
    callsign: 'BANDIT 1',
    position: new THREE.Vector3(0, 3000, -20),
    velocity: new THREE.Vector3(),
  });
  system.addTarget(target);
  const world = {
    active: true, onGround: false,
    position: new THREE.Vector3(0, 3000, 0),
    velocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    terrainHeight: () => 0,
  };
  system.setGunTrigger(true);
  const events = [];
  for (let frame = 0; frame < 30; frame++) events.push(...system.update(1 / 120, world));
  const damages = events.filter(event => event.type === 'damage').map(event => event.amount);
  assert.ok(damages.includes(0.16), `legacy mount damage must remain 0.16: ${damages}`);
});
