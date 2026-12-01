import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from 'three';
import { createApproachLightBehavior, loadApproachLightBehavior } from '../src/arena/ApproachLightBehavior.js';
import { createCarrierLightPlayback } from '../src/replay/CarrierLightPlayback.js';

const descriptor = { kind: 'carrier-approach-light', vesselId: 'carrier' };
const module = {
  create: () => ({ state: 'off' }),
  step(handle, _tick, { weightOnWheels }) {
    if (weightOnWheels) return null;
    handle.state = handle.state === 'off' ? 'green' : 'amber';
    return { state: handle.state };
  },
  snapshot: handle => ({ ...handle }),
  restore: (handle, state) => Object.assign(handle, state),
  event: () => null,
  dispose() {},
};

function setup() {
  const record = { events: [], checkpoints: [] };
  const view = { setState() {}, dispose() {} };
  return { record, runtime: createApproachLightBehavior(module, descriptor, 7, view, record) };
}

test('behavior restores a plain checkpoint and produces the same next command', async () => {
  const first = setup();
  await first.runtime.step(24, { weightOnWheels: false });
  const resumed = setup();
  await resumed.runtime.restore(structuredClone(first.record.checkpoints[0]));
  await first.runtime.step(48, { weightOnWheels: false });
  await resumed.runtime.step(48, { weightOnWheels: false });
  assert.deepEqual(resumed.record.events, first.record.events.slice(1));
  assert.deepEqual(resumed.record.checkpoints, first.record.checkpoints.slice(1));
});

test('isolated behaviors still require a reviewed digest', async () => {
  await assert.rejects(loadApproachLightBehavior({ sha256: 'a'.repeat(64) }), /unreviewed-module/);
});

test('playback seeks through accepted state and failure without running guest code', () => {
  const scene = new Scene();
  const playback = createCarrierLightPlayback(scene, {
    startSec: 1, position: { x: 0, y: 0, z: 0 }, velocity: { x: 10, z: 0 },
    headingDeg: 90, widthM: 30, lengthM: 200, heightM: 10,
    events: [{ tick: 24, type: 'state', state: 'green' }, { tick: 48, type: 'failed' }],
  });
  const [root] = scene.children;
  const [light] = root.children;
  playback.seek(0.9);
  assert.equal(root.visible, false);
  playback.seek(1.25);
  assert.equal(root.position.x, 2.5);
  assert.equal(light.material.color.getHex(), 0x40ff87);
  playback.seek(1.4);
  assert.equal(light.visible, false);
  playback.seek(1.2);
  assert.equal(light.visible, true);
  playback.dispose();
  assert.equal(scene.children.length, 0);
});
