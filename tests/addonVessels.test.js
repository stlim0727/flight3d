import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { validateAddonManifest } from '../src/addons/addonContract.js';
import { vesselPackFromProfile, pinnedAddonVesselList } from '../src/addons/vesselPackBinding.js';
import { buildAddonPackFromProfile } from '../src/addons/baseAddonRegistry.js';
import { VesselInstance, AddonVesselLayer } from '../src/environment/AddonVessels.js';
import { CollisionDetector } from '../src/physics/CollisionDetector.js';

const SHA = 'b'.repeat(64);

function makeCarrierManifest() {
  return {
    schemaVersion: 1,
    id: 'pacific/vessel/akagi-1942',
    publisher: 'pacific',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-NC-SA-4.0',
    attribution: 'Akagi 1942',
    vessel: {
      id: 'akagi-1942',
      name: 'IJN Akagi (1942)',
      lengthM: 260.7,
      beamM: 31.3,
      heightM: 32.0,
      model: { url: 'https://packs.example/akagi/1.0.0/akagi.glb', sha256: SHA },
      flightDeck: {
        heightM: 18.5,
        lengthM: 249.2,
        widthM: 30.5,
        offsetX: 0,
        offsetZ: 0,
        arrestorZone: { minZ: 40, maxZ: 105, decelMps2: 20 },
        launchSlots: [{ id: 'aft-1', x: 0, z: 90, headingOffsetDeg: 0 }],
      },
    },
  };
}

test('vessel addon manifest validates and binds through profile', () => {
  const manifest = makeCarrierManifest();
  assert.equal(validateAddonManifest(manifest).ok, true);

  const badSlots = structuredClone(manifest);
  badSlots.vessel.flightDeck.launchSlots = [null];
  const badRes = validateAddonManifest(badSlots);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.some(e => e.includes('launchSlots[0]')));

  const profile = {
    schemaVersion: 1,
    coreVersion: '1.5.0',
    pins: [{ id: manifest.id, version: '1.0.0', url: 'https://packs.example/v.json', sha256: SHA, manifest }],
  };
  const descriptor = vesselPackFromProfile(profile, manifest.id, { coreVersion: '1.5.0' });
  assert.equal(descriptor.id, 'akagi-1942');
  assert.equal(descriptor.flightDeck.heightM, 18.5);

  const pack = buildAddonPackFromProfile(profile, { coreVersion: '1.5.0' });
  assert.equal(pinnedAddonVesselList(pack).length, 1);
  assert.equal(pack.vessel.id, 'akagi-1942');
});

test('VesselInstance advances along heading and samples moving flightDeck + arrestor zone', () => {
  const manifest = makeCarrierManifest();
  const profile = {
    schemaVersion: 1,
    coreVersion: '1.5.0',
    pins: [{ id: manifest.id, version: '1.0.0', url: 'https://packs.example/v.json', sha256: SHA, manifest }],
  };
  const descriptor = vesselPackFromProfile(profile, manifest.id, { coreVersion: '1.5.0' });
  const carrier = new VesselInstance({
    id: 'akagi-1',
    descriptor,
    faction: 'hostile',
    x: 0,
    z: 0,
    headingDeg: 0,
    speedKnots: 20,
  });

  // Sail north (-z) for 10 seconds at 20 knots (~10.289 m/s)
  carrier.update(10, () => 0.5);
  assert.ok(carrier.position.z < -100 && carrier.position.z > -105);
  assert.equal(carrier.position.y, 0.5);

  // Sample center of moved deck
  const centerDeck = carrier.sampleDeckSurface(0, carrier.position.z);
  assert.ok(centerDeck?.onDeck);
  assert.equal(centerDeck.heightM, 19.0);
  assert.equal(centerDeck.inArrestorZone, false);

  // Sample aft arrestor zone (local z = +70 -> world z = position.z + 70 when heading 0)
  const wireDeck = carrier.sampleDeckSurface(0, carrier.position.z + 70);
  assert.ok(wireDeck?.onDeck);
  assert.equal(wireDeck.inArrestorZone, true);
  assert.equal(wireDeck.arrestorDecelMps2, 20);

  // Outside beam -> null
  assert.equal(carrier.sampleDeckSurface(50, carrier.position.z), null);

  // Launch slot pose matches heading and deck height
  const slot = carrier.launchSlotWorldPose(0);
  assert.equal(slot.y, 19.0);
  assert.equal(slot.headingDeg, 0);
  assert.ok(Math.abs(slot.z - (carrier.position.z + 90)) < 1e-6);

  // A deck run leaves past the bow on the launch slot's line, clear of the deck.
  const exit = carrier.bowExitWorldPose(0, 10);
  assert.equal(exit.y, 19.0);
  assert.equal(exit.headingDeg, 0);
  const { lx, lz } = carrier.worldToLocalXZ(exit.x, exit.z);
  assert.ok(Math.abs(lx - slot.x + carrier.position.x) < 1e-6);
  assert.ok(Math.abs(lz + carrier.descriptor.flightDeck.lengthM / 2 + 10) < 1e-6);
  assert.equal(carrier.sampleDeckSurface(exit.x, exit.z), null);
});

test('AddonVesselLayer wraps terrain height with moving carrier deck surface', () => {
  const manifest = makeCarrierManifest();
  const profile = {
    schemaVersion: 1,
    coreVersion: '1.5.0',
    pins: [{ id: manifest.id, version: '1.0.0', url: 'https://packs.example/v.json', sha256: SHA, manifest }],
  };
  const descriptor = vesselPackFromProfile(profile, manifest.id, { coreVersion: '1.5.0' });
  const layer = new AddonVesselLayer(null);
  layer.spawnVessel({ id: 'cv-1', start: { x: 100, z: -200, headingDeg: 90, speedKnots: 0 } }, descriptor);

  const getHeight = layer.wrapTerrainHeight(() => 0);
  assert.equal(getHeight(100, -200), 18.5);
  assert.equal(getHeight(100, -250), 0); // outside 30.5m beam when heading east
  assert.equal(getHeight(200, -200), 18.5); // along 249.2m length (east-west)
});

test('carrier superstructure collides as it moves and leaves the deck lane clear', () => {
  const manifest = makeCarrierManifest();
  manifest.vessel.collisionBoxes = [{ min: [8, 18.5, -30], max: [17, 30, 10] }];
  const profile = { pins: [{ id: manifest.id, version: manifest.version, sha256: SHA, manifest }] };
  const descriptor = vesselPackFromProfile(profile, manifest.id);
  const layer = new AddonVesselLayer();
  const vessel = layer.spawnVessel({ start: { x: 100, z: -200, headingDeg: 90, speedKnots: 20 } }, descriptor);
  vessel.update(10, () => 0.5);

  const detector = new CollisionDetector(null, null, null, null, null, layer);
  detector.probePoints = [{ pos: new THREE.Vector3(), radius: 0.5, desc: 'wingtip' }];
  const collisionAt = (lx, y, lz) => {
    const { x, z } = vessel.localToWorldXZ(lx, lz);
    return detector.checkCollision(new THREE.Vector3(x, y, z), new THREE.Quaternion(),
      new THREE.Vector3(20, 0, 0), 1, 0, 0);
  };
  assert.equal(collisionAt(7.6, 24, 0)?.type, 'SHIP', 'a grazing wingtip hits the rotated island');
  assert.equal(collisionAt(8.2, 30.9, 0)?.type, 'SHIP', 'a grazing wingtip hits the top');
  assert.equal(collisionAt(7, 24, 0), null);
  assert.equal(collisionAt(0, 19.5, 0), null);
});
