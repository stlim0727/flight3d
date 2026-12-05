import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Mesh, BufferGeometry, MeshBasicMaterial } from 'three';
import { AddonVesselLayer } from '../src/environment/AddonVessels.js';
import { createCarrierHullPlayback } from '../src/replay/CarrierHullPlayback.js';

const descriptor = {
  id: 'cv6', model: { url: 'https://example.test/cv6.glb', sha256: 'a'.repeat(64) },
  flightDeck: { widthM: 30, lengthM: 200, heightM: 12 },
};
const track = {
  descriptor,
  placement: { id: 'cv6', faction: 'friendly', x: 100, y: 0, z: -200 },
  velocity: { x: 4, z: -8 }, headingDeg: 270, startSec: 2,
};

test('replay spawns the recorded hull and moves it with the replay clock', () => {
  const scene = new AddonVesselLayer();
  let requestedUrl = null;
  const playback = createCarrierHullPlayback(scene, track, { createLoader: () => ({
    load(url, onLoad) { requestedUrl = url; onLoad({ scene: new Group() }); },
  }) });
  assert.equal(requestedUrl, descriptor.model.url);
  assert.equal(scene.vessels.length, 1);
  assert.equal(scene.views.has('cv6'), true);
  playback.seek(1);
  assert.equal(playback.root.visible, false);
  playback.seek(9);
  assert.equal(playback.root.visible, true);
  assert.equal(playback.root.position.x, 128);
  assert.equal(playback.root.position.z, -256);
  assert.equal(playback.instance.headingDeg, 270);
  playback.dispose();
  assert.equal(scene.vessels.length, 0);
  assert.equal(scene.views.size, 0);
  assert.equal(scene.group.children.length, 0);
});

test('replay hull rejects malformed or unapproved descriptors', () => {
  const scene = new AddonVesselLayer();
  assert.equal(createCarrierHullPlayback(scene, null), null);
  assert.equal(createCarrierHullPlayback(scene, { ...track, descriptor: { model: { url: '/local.glb' } } }), null);
  assert.equal(createCarrierHullPlayback(scene, { ...track, velocity: { x: Number.NaN, z: 0 } }), null);
  assert.equal(scene.vessels.length, 0);
});

test('hull disposal disposes the loaded GLB tree', () => {
  const scene = new AddonVesselLayer();
  const mesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial());
  const playback = createCarrierHullPlayback(scene, track, { createLoader: () => ({
    load(_url, onLoad) { onLoad({ scene: mesh }); },
  }) });
  let disposed = 0;
  mesh.geometry.dispose = () => { disposed++; };
  mesh.material.dispose = () => { disposed++; };
  playback.dispose();
  assert.equal(disposed, 2);
});
