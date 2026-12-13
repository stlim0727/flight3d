import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CloudLight, cloudLightUniforms as air } from '../src/environment/CloudLight.js';
import { CloudLayer } from '../src/environment/CloudLayer.js';

test('sun-plane opacity tracks the real deck and is cached across camera motion', () => {
  const light = new CloudLight();
  const group = new THREE.Group();
  const layer = new CloudLayer();
  group.add(layer);
  const sun = new THREE.Vector3(1, 0.25, -1).normalize();
  light.update(layer, sun, 'high', 1);
  const map = air.uCloudOpacity.value;
  const bytes = map.image.data.slice();
  assert.ok(bytes.some(b => b > 240));
  assert.ok(bytes.some(b => b === 0));
  assert.ok(bytes.some(b => b > 10 && b < 240));
  for (const axis of [air.uCloudU.value, air.uCloudV.value]) {
    assert.ok(Math.abs(axis.dot(sun)) < 1e-10);
    assert.ok(Math.abs(axis.length() * 48000 - 1) < 1e-8);
  }
  const version = map.version;
  light.update(layer, sun, 'high', 0.5);
  assert.equal(map.version, version);
  assert.equal(air.uShaftStrength.value, 0.5);
  group.position.y = 3400;
  light.update(layer, sun, 'high', 1);
  assert.equal(map.version, version + 1);
  assert.notDeepEqual(map.image.data, bytes);
  assert.equal(air.uCloudFloor.value, 5200);
  light.update(layer, new THREE.Vector3(0, 1, 0), 'high', 1);
  assert.equal(map.version, version + 2);
  assert.ok(air.uCloudU.value.length() > 0);
  light.dispose();
  layer.dispose();
});

test('night, hidden clouds and quality switches cannot leave stale light shafts', () => {
  const light = new CloudLight();
  const group = new THREE.Group();
  const layer = new CloudLayer();
  group.add(layer);
  const sun = new THREE.Vector3(0, 1, 0);
  light.update(layer, sun, 'high', 1);
  let disposed = 0;
  light.texture.addEventListener('dispose', () => disposed++);
  layer.visible = false;
  light.update(layer, sun, 'high', 1);
  assert.equal(air.uShaftStrength.value, 0);
  layer.visible = true;
  light.update(layer, sun.clone().negate(), 'high', 1);
  assert.equal(air.uAirSun.value.w, 0);
  assert.equal(air.uCloudOpacity.value, null);
  for (const quality of ['balanced', 'performance', 'ultraLow']) {
    light.update(layer, sun, quality, 1);
    assert.equal(air.uAirSun.value.w, quality === 'balanced' ? 1 : 0);
    assert.equal(air.uShaftStrength.value, 0);
    assert.equal(air.uCloudOpacity.value, null);
  }
  assert.equal(disposed, 1);
  layer.dispose();
});
