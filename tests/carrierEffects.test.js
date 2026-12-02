import test from 'node:test';
import assert from 'node:assert/strict';
import { Group } from 'three';
import {
  createCarrierEffects, isCarrierEffectCommand, loadCarrierEffects, mountCarrierEffects,
} from '../src/arena/CarrierEffects.js';

const descriptor = { kind: 'carrier-effects', vesselId: 'carrier' };
const steam = {
  type: 'steam-puff', localPosition: [0, 15, 80], radius: 2, opacity: 0.3,
  lifeSec: 2, drift: [0, 2, 5],
};

function module(command = { state: 'emitting', effects: [steam] }) {
  return {
    create: () => ({}),
    step: async () => command,
    snapshot: () => ({ state: 'emitting', tick: 0 }),
    restore() {},
    event: () => ({ state: 'off', effects: [] }),
    dispose() {},
  };
}

function setup(guest = module()) {
  const record = { events: [], checkpoints: [] };
  const root = new Group();
  const view = mountCarrierEffects(root, { widthM: 30, lengthM: 240, heightM: 12 });
  return { record, view, root, runtime: createCarrierEffects(guest, descriptor, 7, view, record) };
}

test('effects commands reject unbounded guest data', () => {
  assert.equal(isCarrierEffectCommand({ state: 'emitting', effects: [steam] }), true);
  assert.equal(isCarrierEffectCommand({ state: 'emitting', effects: new Array(5).fill(steam) }), false);
  assert.equal(isCarrierEffectCommand({ state: 'emitting', effects: [{ ...steam, radius: 1e9 }] }), false);
  assert.equal(isCarrierEffectCommand({ state: 'emitting', effects: [{ ...steam, lifeSec: 100 }] }), false);
  assert.equal(isCarrierEffectCommand({ state: 'emitting', effects: [{ type: 'orbit' }] }), false);
});

test('accepted puffs render, age, and are disposed with the behavior', async () => {
  const { record, view, root, runtime } = setup();
  await runtime.step(0, { speedMps: 12, phase: 'approach' });
  assert.equal(view.count, 1);
  assert.equal(root.getObjectByName('CarrierEffects').children.length, 1);
  assert.deepEqual(record.events[0], { tick: 0, type: 'emit', count: 1, effects: [steam] });
  view.update(1);
  const mesh = root.getObjectByName('CarrierEffects').children[0];
  assert.equal(mesh.position.y, 17);
  assert.ok(mesh.material.opacity < 0.3);
  view.update(3);
  assert.equal(view.count, 0);
  await runtime.end(1);
  assert.deepEqual(record.events.at(-1), { tick: 1, type: 'ended' });
  assert.equal(root.children.length, 0);
});

test('later emissions use their real tick time instead of expiring immediately', async () => {
  const { record, view, runtime } = setup();
  await runtime.step(360, { speedMps: 12, phase: 'approach' });
  assert.equal(view.count, 1);
  assert.equal(record.checkpoints[0].elapsed, 3);
  view.update(3.1);
  assert.equal(view.count, 1);
});

test('successive carrier wakes refresh one stern-anchored foam trail and expire after the last emission', () => {
  const { root, view } = setup();
  const trail = {
    type: 'wake-trail', localPosition: [0, 1.5, 112], drift: [0, 0, 17],
    width: 28, length: 174, opacity: 0.42, lifeSec: 9.7,
  };
  const emit = (effect, time) => view.emit({ state: 'emitting', effects: [effect] }, time);
  emit(trail, 0);
  const mesh = root.getObjectByName('CarrierEffects').children[0];
  const texture = mesh.material.map;
  let disposed = 0;
  texture.addEventListener('dispose', () => disposed++);
  for (let tick = 72; tick <= 1200; tick += 72) {
    emit(trail, tick / 120);
    view.update(tick / 120);
  }
  view.update(10);
  assert.equal(view.count, 1);
  assert.deepEqual(root.getObjectByName('CarrierEffects').children, [mesh]);
  assert.deepEqual(mesh.position.toArray(), trail.localPosition);
  const { uv, position } = mesh.geometry.attributes;
  for (let i = 0; i < uv.count; i++) {
    assert.ok(Math.abs(uv.getY(i) - position.getZ(i)) < 1e-6);
  }
  emit({ ...trail, width: 32, length: 150, drift: [17, 0, 0] }, 10);
  assert.deepEqual(mesh.scale.toArray(), [32, 1, 150]);
  assert.equal(mesh.rotation.y, Math.PI / 2);
  view.update(15);
  assert.ok(mesh.material.opacity > 0 && mesh.material.opacity < trail.opacity);
  view.update(20);
  assert.equal(view.count, 0);
  assert.equal(disposed, 1);
  emit(trail, 21);
  assert.equal(view.count, 1);
  const nextTexture = root.getObjectByName('CarrierEffects').children[0].material.map;
  nextTexture.addEventListener('dispose', () => disposed++);
  view.dispose();
  assert.equal(disposed, 2);
});

test('a failed guest removes its effects and records the failure', async () => {
  const bad = module({ state: 'emitting', effects: [{ ...steam, opacity: 9 }] });
  const { record, view, runtime } = setup(bad);
  await runtime.step(0, { speedMps: 12, phase: 'approach' });
  assert.equal(view.count, 0);
  assert.deepEqual(record.events, [{ tick: 1, type: 'failed' }]);
});

test('effects restore a checkpoint and reject an unreviewed module', async () => {
  const first = setup();
  await first.runtime.step(0, { speedMps: 12, phase: 'approach' });
  const resumed = setup();
  await resumed.runtime.restore(structuredClone(first.record.checkpoints[0]));
  await first.runtime.step(24, { speedMps: 12, phase: 'approach' });
  await resumed.runtime.step(24, { speedMps: 12, phase: 'approach' });
  assert.deepEqual(resumed.record.events, first.record.events.slice(1));
  await assert.rejects(loadCarrierEffects({ kind: descriptor.kind, sha256: 'a'.repeat(64) }), /unreviewed-module/);
});

test('published CV-6 effects digests reach source verification', async t => {
  const url = 'https://addons.example/carrierSteamTrail.js';
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('modified source'));
  for (const sha256 of [
    '533821bc0b2fe2ba05643357a6e3b96afc592d50a42f1bbceb89cd6ae0b54ce8',
    '0af704d6a15b9716ea58e65190ecdf4e3d479c5268f8f69047cd8c0293e26b13',
  ]) {
    await assert.rejects(loadCarrierEffects({ ...descriptor, url, sha256 }), /mission-adapter-checksum-mismatch/);
  }
  assert.equal(fetch.mock.callCount(), 2);
});
