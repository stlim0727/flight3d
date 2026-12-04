import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3, Euler } from 'three';
import { AirToAirMissileSystem, BanditTarget } from '../src/weapons/AirToAirMissileSystem.js';
import { BanditFlightModel } from '../src/weapons/BanditFlightModel.js';
import { F16_FALCON } from '../src/config/aircraftConfigs.js';

function patrol(speed = 180, radius = 780, altitude = 3460) {
  return new BanditTarget({ callsign: 'TEST', position: new Vector3(radius, altitude, 0),
    orbit: { center: new Vector3(), radius, angle: 0, altitudeM: altitude, omega: speed / radius } });
}

test('Bandit sustains three minutes of flight on delayed instrument-based commands', () => {
  for (const [speed, radius] of [[180, 780], [195, 940]]) {
    const target = patrol(speed, radius);
    const fuel = target.flight.engines.fuelKg;
    let maxLoad = 0, maxAlpha = 0, maxRate = 0;
    for (let i = 0; i < 180 * 120; i++) {
      target.update(1 / 120);
      maxLoad = Math.max(maxLoad, target.flight.aero.gForce);
      maxAlpha = Math.max(maxAlpha, target.flight.aero.alpha * 180 / Math.PI);
      maxRate = Math.max(maxRate, target.flight.angularVelocity.length());
      assert.ok(target.alive);
      assert.ok(target.position.y > 500, 'maintains terrain clearance');
    }
    assert.ok(maxLoad > 1 && maxLoad < 9, `normal load ${maxLoad}`);
    assert.ok(maxAlpha < 15, `alpha ${maxAlpha}`);
    assert.ok(maxRate < 1, 'finite angular response');
    const bank = new Euler().setFromQuaternion(target.quaternion, 'YXZ').z;
    assert.ok(Math.abs(bank) > 0.3, 'turning airframe banks');
    assert.ok(target.flight.aero.ias > 80, 'retains airspeed for continued flight');
    assert.ok(target.flight.engines.fuelKg < fuel, 'engine consumes fuel');
    assert.equal(target.flight.aero.wingArea, F16_FALCON.aerodynamics.wingAreaM2);
    assert.equal(target.flight.engines.maxStaticThrustPerEngine, F16_FALCON.propulsion.maxStaticThrustPerEngineN);
  }
});

test('the first instrument-based pilot command is held for one decision period', () => {
  const target = patrol();
  const initial = target.flight.command;
  for (let i = 0; i < 24; i++) target.update(1 / 120);
  assert.equal(target.flight.command, initial);
  target.update(1 / 120);
  assert.notEqual(target.flight.command, initial);
});

test('damage changes forces without teleporting or instantly removing speed', () => {
  const target = patrol();
  for (let i = 0; i < 2400; i++) target.update(1 / 120);
  const position = target.position.clone(), velocity = target.velocity.clone();
  target.damage = 0.7;
  target.update(1 / 120);
  assert.ok(target.position.distanceTo(position) < 3);
  assert.ok(target.velocity.distanceTo(velocity) < 1);
  assert.ok(target.flight.aero.CD0 > F16_FALCON.aerodynamics.cd0Clean);
  const damaged = target.flight.engines.contactDamage[0];
  assert.equal(damaged, 0.7);
  target.respawn(new Vector3(780, 3460, 0), { ...target.orbit, angle: 0 });
  assert.equal(target.damage, 0);
  assert.equal(target.flight.engines.contactDamage[0], 0);
  assert.equal(target.flight.angularVelocity.length(), 0);
  assert.equal(target.quaternion, target.flight.quaternion);
});

test('unpowered aircraft loses mechanical energy instead of preserving scripted speed', () => {
  const f = new BanditFlightModel(new Vector3(0, 3000, 0), new Vector3(0, 0, -200));
  const energy = () => 0.5 * f.linearVelocity.lengthSq() + 9.80665 * f.position.y;
  const before = energy();
  f.engines.failed[0] = true;
  f.engines.n1.fill(0);
  for (let i = 0; i < 1200; i++) { f.guide(0, 3000, 200); f.step(1 / 120); }
  assert.ok(energy() < before - 100, 'drag dissipates specific energy');
});

test('low airspeed reduces commanded bank and cannot produce the high-speed turn', () => {
  const slow = patrol(90), fast = patrol(220);
  for (let i = 0; i < 600; i++) { slow.update(1 / 120); fast.update(1 / 120); }
  const bank = t => Math.abs(new Euler().setFromQuaternion(t.quaternion, 'YXZ').z);
  assert.ok(bank(slow) < bank(fast) * 0.7);
});

test('terrain collision kills the target and respawn restores a fresh F16', () => {
  const target = patrol();
  target.update(1 / 120, () => 4000);
  assert.equal(target.alive, false);
  assert.equal(target.respawnTimer, 20);
  const position = target.position.clone();
  target.update(1);
  assert.deepEqual(target.position, position);
});

test('formation flight emits one terrain contact without awarding a combat kill', () => {
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const target = patrol(180, 780, 1);
  combat.addTarget(target);
  const world = { formationsActive: true, spectator: true, terrainHeight: () => 0 };
  const first = combat.update(1 / 120, world);
  assert.equal(target.alive, false);
  assert.deepEqual(first.map(event => event.type), ['aircraftTerrainContact']);
  assert.equal(first[0].target, target);
  assert.equal(first[0].source, 'terrain');
  assert.equal(first[0].surfaceY, 0);
  assert.ok(first[0].position.y <= 2);
  assert.equal(combat.splashCount, 0);
  assert.deepEqual(combat.update(1 / 120, world), []);
});

test('Bandit validates pilot commands and blocks new surface deflection during G-LOC', () => {
  const flight = patrol().flight;
  const command = { elevator: 0.5, aileron: 0, rudder: 0, throttle: 0.5, brakes: 0 };
  assert.equal(flight.applyCommand(command), true);
  assert.equal(flight.applyCommand({ ...command, elevator: 2 }), false);
  flight.step(1 / 120);
  assert.equal(flight.aero.elevator, 0.5);

  const dt = 1 / 120;
  for (let tick = 0; tick < 7 * 120; tick++) {
    flight.gForce = 9;
    flight.step(dt);
  }
  assert.equal(flight.pilotPhysiology.isGLOC, true);
  const before = Math.abs(flight.aero.elevator);
  assert.equal(flight.applyCommand({ ...command, elevator: -1 }), true);
  flight.step(dt);
  assert.ok(Math.abs(flight.aero.elevator) <= before);
  assert.notEqual(flight.aero.elevator, -1);
});

test('forward terrain cues affect Bandit commands only after the pilot delay', () => {
  const clear = patrol();
  const ridge = patrol();
  // The ridge is ahead of the aircraft, while both radio altimeters see flat ground.
  const terrain = (x, z) => z > 650 && z < 950 ? 3700 : 0;
  for (let i = 0; i < 24; i++) {
    clear.update(1 / 120);
    ridge.update(1 / 120, terrain);
    assert.deepEqual(ridge.flight.command, clear.flight.command);
  }
  clear.update(1 / 120);
  ridge.update(1 / 120, terrain);
  assert.ok(ridge.flight.command.elevator > clear.flight.command.elevator);
});

test('Bandit drops queued commands during G-LOC and waits for a fresh decision', () => {
  const target = patrol();
  const dt = 1 / 120;
  target.update(dt);
  const initial = target.flight.command;
  const physiology = target.flight.pilotPhysiology;
  physiology.isGLOC = true;
  physiology.glocTimer = 1;
  for (let i = 0; i < 24; i++) target.update(dt);
  assert.equal(target.pendingPilotCommand, null);
  assert.equal(target.flight.command, initial);
  physiology.isGLOC = false;
  for (let i = 0; i < 47; i++) target.update(dt);
  assert.equal(target.flight.command, initial);
  target.update(dt);
  assert.notEqual(target.flight.command, initial);
});

test('scenario pilot lambda receives observations and uses the same command delay', () => {
  const command = { elevator: 0.08, aileron: 0, rudder: 0, throttle: 0.4, brakes: 0 };
  const target = new BanditTarget({
    position: new Vector3(780, 3460, 0),
    orbit: { center: new Vector3(), radius: 780, angle: 0, altitudeM: 3460, omega: 180 / 780 },
    pilot: observation => {
      assert.equal(observation.instruments.iasKnots.status, 'available');
      assert.equal(observation.warning, null);
      return { controls: command, equipment: null };
    },
  });
  for (let i = 0; i < 24; i++) target.update(1 / 120);
  assert.notDeepEqual(target.flight.command, command);
  target.update(1 / 120);
  assert.deepEqual(target.flight.command, command);
});
