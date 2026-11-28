import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { validateAddonManifest } from '../src/addons/addonContract.js';
import { buildGunSpec, VulcanCannon } from '../src/weapons/VulcanCannon.js';
import { AirToAirMissileSystem } from '../src/weapons/AirToAirMissileSystem.js';
import { BanditFlightModel } from '../src/weapons/BanditFlightModel.js';
import { CESSNA_172 } from '../src/config/aircraftConfigs.js';

const SHA = 'a'.repeat(64);

test('addonContract validates aircraft.weapons and scenario.formations', () => {
  const validAircraft = {
    schemaVersion: 1,
    id: 'pacific/aircraft/hellcat',
    publisher: 'pacific',
    version: '1.0.0',
    coreRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-NC-4.0',
    attribution: 'Test',
    aircraft: {
      id: 'f6f-hellcat',
      physics: { profile: 'flight-model-v1', massKg: 5700, wingAreaM2: 31.0, wingspanM: 13.06, lengthM: 10.24 },
      model: { url: 'https://packs.example/f6f.glb', sha256: SHA },
      controlBindings: { azimuth: 'F6F_Propellor_20', rudder: 'F6F_Rudder_13' },
      weapons: {
        missiles: false,
        guns: [{
          id: 'm2-browning-6x',
          caliberMm: 12.7,
          capacity: 2400,
          roundsPerSecond: 75,
          muzzleVelocityMps: 890,
          muzzleOffsets: [[-2.1, -0.1, -1.2], [2.1, -0.1, -1.2]],
          tracerColor: '#ffaa33',
        }],
      },
    },
    assets: [{ url: 'https://packs.example/f6f.glb', sha256: SHA }],
  };
  assert.equal(validateAddonManifest(validAircraft).ok, true);

  const badWeapons = structuredClone(validAircraft);
  badWeapons.aircraft.weapons.guns[0].tracerColor = 'red';
  badWeapons.aircraft.weapons.guns[0].muzzleOffsets = [];
  const badRes = validateAddonManifest(badWeapons);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.some(e => e.includes('tracerColor')));
  assert.ok(badRes.errors.some(e => e.includes('muzzleOffsets')));

  const validScenario = {
    schemaVersion: 1,
    id: 'pacific/scenario/midway-cap',
    publisher: 'pacific',
    version: '1.0.0',
    coreRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-4.0',
    attribution: 'Test',
    scenario: {
      id: 'midway-cap',
      kind: 'challenge',
      start: { frame: 'wgs84', latitude: 28.2, longitude: -177.3, altitudeM: 1800, headingDeg: 270 },
      objectives: [{ id: 'wp', type: 'reach-waypoint', bounds: { west: -178, south: 28, east: -177, north: 29 }, altitudeM: 1800 }],
      events: [],
      requiredAddons: [],
      formations: [
        {
          id: 'usn-cap',
          faction: 'friendly',
          aircraftId: 'f6f-hellcat',
          count: 4,
          pattern: 'finger-four',
          role: 'escort',
          start: { latitude: 28.2, longitude: -177.3, altitudeM: 1800, headingDeg: 270, speedKnots: 190 },
        },
        {
          id: 'ijn-strike',
          faction: 'hostile',
          aircraftId: 'a6m2-zero',
          count: 4,
          pattern: 'v-formation',
          role: 'intercept',
          start: { latitude: 28.25, longitude: -177.4, altitudeM: 2000, headingDeg: 90, speedKnots: 180 },
        },
      ],
    },
  };
  assert.equal(validateAddonManifest(validScenario).ok, true);
});

test('buildGunSpec + VulcanCannon cycles muzzleOffsets and ignores friendly targets', () => {
  const spec = buildGunSpec([{
    id: 'wing-guns',
    caliberMm: 12.7,
    capacity: 100,
    roundsPerSecond: 10,
    muzzleVelocityMps: 800,
    muzzleOffsets: [[-2, 0, -1], [2, 0, -1]],
    hitRadiusM: 1.5,
    damagePerHit: 0.5,
  }]);
  const gun = new VulcanCannon(spec);
  gun.setTrigger(true);
  const world = {
    active: true,
    onGround: false,
    position: new THREE.Vector3(0, 1000, 0),
    velocity: new THREE.Vector3(0, 0, -100),
    quaternion: new THREE.Quaternion(),
  };
  const friendly = { alive: true, hostile: false, position: new THREE.Vector3(-2, 1000, -10) };
  const hostile = { alive: true, hostile: true, position: new THREE.Vector3(2, 1000, -10) };

  // Shot 1 from port 0 (x = -2): passes straight through friendly without hitting
  const events1 = gun.update(0.11, world, [friendly, hostile]);
  assert.equal(events1.length, 0);
  assert.equal(gun.bullets.length, 1);
  assert.ok(gun.bullets[0].prevPosition.x < 0);

  // Shot 2 from port 1 (x = +2): hits hostile
  const events2 = gun.update(0.11, world, [friendly, hostile]);
  assert.ok(!events2.some(e => e.target === friendly), 'must never hit friendly target');
  assert.ok(events2.some(e => e.type === 'bulletHit' && e.target === hostile), 'second muzzle port hits hostile');
});

test('AirToAirMissileSystem.spawnFormation supports friendly/hostile groups and custom BanditFlightModel', () => {
  const model = new BanditFlightModel(new THREE.Vector3(0, 1500, 0), new THREE.Vector3(0, 0, -60), {
    aircraftConfig: CESSNA_172,
  });
  assert.equal(model.aircraftConfig.id, CESSNA_172.id);

  const system = new AirToAirMissileSystem();
  const origin = { latitude: 28.2, longitude: -177.3 };
  const friendlies = system.spawnFormation({
    id: 'usn-blue',
    faction: 'friendly',
    aircraftId: 'C172',
    count: 2,
    pattern: 'echelon',
    start: { latitude: 28.2, longitude: -177.3, altitudeM: 1200, headingDeg: 0, speedKnots: 110 },
  }, { origin });
  const hostiles = system.spawnFormation({
    id: 'ijn-red',
    faction: 'hostile',
    aircraftId: 'F16',
    count: 2,
    pattern: 'finger-four',
    start: { latitude: 28.22, longitude: -177.3, altitudeM: 1400, headingDeg: 180, speedKnots: 180 },
  }, { origin });

  assert.equal(friendlies.length, 2);
  assert.equal(friendlies.every(t => !t.hostile && t.faction === 'friendly' && t.groupId === 'usn-blue'), true);
  assert.equal(hostiles.length, 2);
  assert.equal(hostiles.every(t => t.hostile && t.faction === 'hostile' && t.groupId === 'ijn-red'), true);

  assert.equal(system.destroyedGroups().has('ijn-red'), false);
  hostiles.forEach(t => { t.alive = false; });
  assert.equal(system.destroyedGroups().has('ijn-red'), true);
  assert.equal(system.destroyedGroups().has('usn-blue'), false);
});
