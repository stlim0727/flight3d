import test from 'node:test';
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { validateAddonManifest } from '../src/addons/addonContract.js';
import { registerAddonAircraft, unregisterAddonAircraft } from '../src/config/aircraftConfigs.js';
import { legacyFormationPilotProfile } from '../src/content/compatibility/legacyFormationPilots.js';
import { VesselInstance } from '../src/environment/AddonVessels.js';
import { AirToAirMissileSystem, BanditTarget } from '../src/weapons/AirToAirMissileSystem.js';
import { SpectatorCadView } from '../src/cameras/SpectatorCadView.js';
import { configureAntiAirBatteries, stepAntiAirDefense } from '../src/weapons/AntiAirDefense.js';

const SHA = 'b'.repeat(64);
const antiAir = {
  faction: 'friendly', offset: [0, 16.5, -45], rangeM: 3000,
  burstIntervalSec: 0.6, roundsPerBurst: 4, hitChance: 1, damagePerHit: 0.05,
};

function manifest() {
  return {
    schemaVersion: 1, id: 'test/vessel/carrier', publisher: 'test', version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' }, dependencies: [],
    license: 'CC0-1.0', attribution: 'test',
    vessel: {
      id: 'carrier', name: 'Carrier', lengthM: 240, beamM: 30, heightM: 40,
      model: { url: 'https://packs.example/carrier.glb', sha256: SHA }, antiAir,
    },
  };
}

function fixture({ position = new Vector3(0, 500, -1200), velocity = new Vector3() } = {}) {
  const descriptor = manifest().vessel;
  const vessel = new VesselInstance({ id: 'carrier', descriptor, faction: 'friendly' });
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  const target = new BanditTarget({
    callsign: 'BOMBER', position, velocity,
    allowRespawn: false,
  });
  combat.addTarget(target);
  combat.pilotSeed = 72;
  combat.setAntiAirVessels([vessel]);
  return { combat, target, vessel };
}

test('vessel manifests validate bounded anti-air declarations', () => {
  assert.equal(validateAddonManifest(manifest()).ok, true);
  const bad = structuredClone(manifest());
  bad.vessel.antiAir.hitChance = 2;
  assert.ok(validateAddonManifest(bad).errors.some(error => error.includes('hitChance')));
});

test('twin and quadruple mounts create one ballistic port per barrel', () => {
  const descriptor = structuredClone(manifest().vessel);
  descriptor.antiAir = {
    ...antiAir,
    mounts: [
      { offset: [0, 16.5, -40], barrels: 2, roundsPerSecond: 8 },
      { offset: [0, 16.5, 40], barrels: 4, roundsPerSecond: 12 },
    ],
  };
  const combat = new AirToAirMissileSystem({ banditCount: 0 });
  combat.setAntiAirVessels([new VesselInstance({ id: 'carrier', descriptor, faction: 'friendly' })]);
  const [twin, quadruple] = combat.antiAirVessels[0].antiAir;
  assert.equal(twin.barrels, 2);
  assert.equal(twin.gunSpec.muzzleOffsets.length, 2);
  assert.equal(quadruple.barrels, 4);
  assert.equal(quadruple.gunSpec.muzzleOffsets.length, 4);
  assert.ok(Math.abs(quadruple.gunSpec.roundsPerSecond - 12) < 1e-9);
});

test('AA applies ballistic burst damage through the shared damage path', () => {
  const { combat, target } = fixture();
  const world = { active: true, spectators: true, formationsActive: true, position: new Vector3(), velocity: new Vector3(),
    quaternion: new Quaternion(), terrainHeight: () => 0 };
  const events = [];
  for (let tick = 0; tick < 360; tick++) events.push(...combat.update(1 / 120, world));
  assert.ok(events.some(event => event.type === 'aaBurst'));
  assert.ok(events.some(event => event.type === 'aaHit'));
  assert.ok(events.some(event => event.type === 'damage' && event.source === 'antiAir'));
  assert.ok(target.damage > 0);
  assert.equal(target.lastHitZone, events.filter(event => event.type === 'aaHit').at(-1).hitZone);
  assert.ok(target.damageZones[target.lastHitZone] > 0);
  assert.ok(combat.antiAirVessels[0].antiAir[0].roundsFired >= 4);
});

test('AA rounds travel before they hit and the gunner leads a moving target', () => {
  const { combat, target } = fixture();
  const world = { active: true, spectators: true, formationsActive: true, position: new Vector3(), velocity: new Vector3(),
    quaternion: new Quaternion(), terrainHeight: () => 0 };
  const events = [];
  for (let tick = 0; tick < 100; tick++) events.push(...combat.update(1 / 120, world));
  assert.ok(events.some(event => event.type === 'aaBurst'));
  assert.ok(!events.some(event => event.type === 'aaHit'), 'no instant hit at the firing instant');
  const battery = combat.antiAirVessels[0].antiAir[0];
  assert.ok(battery.gun.bullets.length > 0, 'rounds remain in flight');
  assert.ok(battery.aim.rangeM > 1000);
  assert.ok(battery.operator.timeOfFlightSec > 1);
});

test('AA gunner hits a crossing target after computing projectile lead', () => {
  const { combat, target } = fixture({
    position: new Vector3(-300, 500, -1200), velocity: new Vector3(120, 0, 0),
  });
  const world = { active: true, spectators: true, formationsActive: true, position: new Vector3(), velocity: new Vector3(),
    quaternion: new Quaternion(), terrainHeight: () => 0 };
  const events = [];
  for (let tick = 0; tick < 480; tick++) events.push(...combat.update(1 / 120, world));
  assert.ok(events.some(event => event.type === 'aaHit'));
  assert.ok(target.damage > 0);
});

test('AA gunner prefers an approaching threat over a nearer receding aircraft', () => {
  const descriptor = structuredClone(manifest().vessel);
  descriptor.antiAir = {
    ...antiAir,
    rangeM: 6000,
    reactionSec: 0,
    slewDegPerSec: 360,
    aimErrorDeg: 0,
    acceptanceDeg: 15,
    mounts: [{ offset: [0, 16.5, 0] }],
  };
  const vessel = new VesselInstance({ id: 'carrier', descriptor, faction: 'friendly' });
  configureAntiAirBatteries([vessel]);
  const receding = {
    id: 'receding', faction: 'hostile', alive: true, damage: 0,
    position: new Vector3(0, 500, -800), velocity: new Vector3(0, 0, -200),
  };
  const approaching = {
    id: 'approaching', faction: 'hostile', alive: true, damage: 0,
    position: new Vector3(0, 500, -4000), velocity: new Vector3(0, 0, 300),
  };
  stepAntiAirDefense([vessel], [receding, approaching], { elapsed: 0, dt: 1 / 120, events: [] });
  assert.equal(vessel.antiAir[0].operator.targetId, 'approaching');
});

test('AA gunner drops a current target once it recedes and a new threat closes', () => {
  const descriptor = structuredClone(manifest().vessel);
  descriptor.antiAir = {
    ...antiAir,
    rangeM: 6000,
    reactionSec: 0,
    slewDegPerSec: 360,
    aimErrorDeg: 0,
    acceptanceDeg: 15,
    mounts: [{ offset: [0, 16.5, 0] }],
  };
  const vessel = new VesselInstance({ id: 'carrier', descriptor, faction: 'friendly' });
  configureAntiAirBatteries([vessel]);
  const passing = {
    id: 'passing', faction: 'hostile', alive: true, damage: 0,
    position: new Vector3(0, 500, -800), velocity: new Vector3(0, 0, 300),
  };
  const incoming = {
    id: 'incoming', faction: 'hostile', alive: true, damage: 0,
    position: new Vector3(0, 500, -4000), velocity: new Vector3(0, 0, 100),
  };
  stepAntiAirDefense([vessel], [passing, incoming], { elapsed: 0, dt: 1 / 120, events: [] });
  assert.equal(vessel.antiAir[0].operator.targetId, 'passing');

  passing.position.set(0, 500, 600);
  incoming.position.set(0, 500, -2500);
  incoming.velocity.set(0, 0, 300);
  stepAntiAirDefense([vessel], [passing, incoming], { elapsed: 0.1, dt: 1 / 120, events: [] });
  assert.equal(vessel.antiAir[0].operator.targetId, 'incoming');
});

test('AA batteries spread fire across multiple approaching threats', () => {
  const descriptor = structuredClone(manifest().vessel);
  descriptor.antiAir = {
    ...antiAir,
    rangeM: 6000,
    burstIntervalSec: 0.2,
    roundsPerBurst: 1,
    damagePerHit: 0.0001,
    reactionSec: 0,
    slewDegPerSec: 360,
    aimErrorDeg: 0,
    acceptanceDeg: 15,
    mounts: Array.from({ length: 8 }, (_, index) => ({ offset: [index % 2 ? 3 : -3, 16.5, 0] })),
  };
  const vessel = new VesselInstance({ id: 'carrier', descriptor, faction: 'friendly' });
  configureAntiAirBatteries([vessel]);
  const targets = Array.from({ length: 6 }, (_, index) => ({
    id: `bandit-${index}`, faction: 'hostile', alive: true, damage: 0,
    position: new Vector3((index - 2.5) * 120, 500, -1200 - index * 120),
    velocity: new Vector3(0, 0, 150),
  }));
  const events = [];
  for (let tick = 0; tick < 600; tick++) {
    stepAntiAirDefense([vessel], targets, { elapsed: tick / 120, dt: 1 / 120, events });
  }
  const assigned = new Set(events.filter(event => event.type === 'aaBurst').map(event => event.target.id));
  const firstWave = new Set(events.filter(event => event.type === 'aaBurst' && event.timeSec < 0.5)
    .map(event => event.target.id));
  assert.ok(firstWave.size >= 4, `expected the first volley to cover at least four targets, got ${firstWave.size}`);
  assert.ok(assigned.size >= 4, `expected spread across at least four targets, got ${assigned.size}`);
});

test('AA ignores same-faction and out-of-range aircraft', () => {
  const { combat, target } = fixture();
  const world = { active: true, spectators: true, formationsActive: true, position: new Vector3(), velocity: new Vector3(),
    quaternion: new Quaternion(), terrainHeight: () => 0 };
  target.faction = 'friendly';
  for (let tick = 0; tick < 72; tick++) combat.update(1 / 120, world);
  assert.equal(target.damage, 0);
  target.faction = 'hostile';
  target.position.set(0, 500, -10000);
  for (let tick = 0; tick < 72; tick++) combat.update(1 / 120, world);
  assert.equal(target.damage, 0);
});

test('CAD draws a moving AA tracer and fades it after arrival', () => {
  const { combat, vessel } = fixture();
  const events = [];
  for (let tick = 0; tick < 60; tick++) {
    events.push(...combat.update(1 / 120, {
      spectator: true, formationsActive: true, terrainHeight: () => 0,
    }));
  }
  const burst = vessel.antiAir[0].bursts[0];
  assert.ok(burst);
  const points = [];
  const cad = {
    ctx: {
      beginPath() {}, stroke() {},
      moveTo: (...point) => points.push(point),
      lineTo: (...point) => points.push(point),
    },
    project: (x, y) => [x, y],
  };
  const draw = SpectatorCadView.prototype.drawAntiAirPaths;
  draw.call(cad, [vessel], burst.launchedSec - 0.1);
  assert.deepEqual(points, []);
  draw.call(cad, [vessel], (burst.launchedSec + burst.arrivalSec) / 2);
  assert.equal(points.length, 2);
  assert.notDeepEqual(points[0], [burst.from.x, burst.from.y]);
  assert.notDeepEqual(points[1], [burst.to.x, burst.to.y]);
  draw.call(cad, [vessel], burst.arrivalSec + 0.1);
  assert.deepEqual(points.at(-1), [burst.to.x, burst.to.y]);
  draw.call(cad, [vessel], burst.arrivalSec + 1);
  assert.equal(points.length, 4);
  assert.equal(cad.ctx.globalAlpha, 1);
});



test('AA skips AI at the withdrawal threshold and excludes the player from its target roster', () => {
  const { combat, target } = fixture();
  target.damage = 0.8;
  const world = { active: true, playerFaction: 'hostile', playerDamage: 0,
    position: target.position.clone(), velocity: new Vector3(),
    quaternion: new Quaternion(), terrainHeight: () => 0 };
  const events = combat.update(1 / 120, world);
  assert.equal(target.damage, 0.8);
  assert.ok(!events.some(event => event.type === 'aaBurst'));
});

test('AA projectiles integrate on the combat fixed step, not the render frame', () => {
  const { combat } = fixture();
  const world = { active: true, spectators: true, formationsActive: true, position: new Vector3(), velocity: new Vector3(),
    quaternion: new Quaternion(), terrainHeight: () => 0 };
  const step = combat._stepAntiAir.bind(combat);
  const steps = [];
  combat._stepAntiAir = (dt, events) => {
    steps.push(dt);
    step(dt, events);
  };
  combat.update(0.1, world);
  assert.ok(steps.length >= 10);
  assert.ok(steps.every(dt => dt === combat.fixedDt));
});

test('a finished spectator replay stops AA fire and projectile damage', () => {
  const { combat, target } = fixture();
  const events = [];
  for (let tick = 0; tick < 240; tick++) {
    events.push(...combat.update(1 / 120, {
      active: false, spectator: true, spectatorFinished: true, formationsActive: true,
      terrainHeight: () => 0,
    }));
  }
  assert.equal(target.damage, 0);
  assert.ok(!events.some(event => event.type === 'aaBurst' || event.type === 'aaHit'));
});
