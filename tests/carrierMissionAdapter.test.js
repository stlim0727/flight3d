import test from 'node:test';
import assert from 'node:assert/strict';
import { createCarrierMissionManifest, validateCarrierMissionManifest } from '../src/arena/carrierMissionConfig.js';
import * as THREE from 'three';
import { CarrierLandingAdapter } from '../src/arena/CarrierLandingAdapter.js';

test('carrier mission manifest validates and accepts addon tuning', () => {
  const manifest = createCarrierMissionManifest({ carrierPilot: { rolloutBrake: 0.4 }, recommendedSpeeds: { approachKnots: 150 } });
  assert.equal(manifest.carrierPilot.rolloutBrake, 0.4);
  assert.equal(manifest.recommendedSpeeds.approachKnots, 150);
  assert.throws(() => validateCarrierMissionManifest({ ...manifest, deckHeightM: NaN }));
});

test('carrier adapter snapshot exposes pilot-visible carrier fields', () => {
  const sim = {
    physicsDt: 1 / 120,
    position: new THREE.Vector3(0, 92, -1200),
    quaternion: new THREE.Quaternion(),
    linearVelocity: new THREE.Vector3(0, -3, -70),
    aero: { windWorld: new THREE.Vector3(), flapsIndex: 2, flapAngles: [0, 10, 20] },
    gear: { contacts: [{ isGrounded: false, damage: 0 }], structuralDamage: 0 },
    controls: { elevator: 0, aileron: 0, rudder: 0, throttle: 0.5, brakes: 0,
      clearVirtualInputs() {}, releaseAllKeys() {}, setTouchStick() {}, setTouchRudder() {}, setTouchBrakes() {},
      setAircraftControlsDisabled() {} },
    autopilot: { disengage() {} },
  };
  const adapter = new CarrierLandingAdapter(sim);
  adapter.manifest = createCarrierMissionManifest();
  adapter.deck = { position: new THREE.Vector3(0, 0, 0), headingDeg: 270 };
  adapter.forward = new THREE.Vector3(0, 0, -1);
  const snapshot = adapter.snapshot(0);
  for (const key of ['rangeToRampM', 'centerlineOffsetM', 'arrestorZoneRemainingM', 'inArrestorZone', 'deckLocalZ']) {
    assert.ok(Object.hasOwn(snapshot, key), key);
  }
});
