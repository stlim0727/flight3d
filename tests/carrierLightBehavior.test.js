import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from 'three';
import { createCarrierVisualBehavior, loadCarrierVisualBehavior } from '../src/arena/CarrierVisualBehavior.js';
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
  return { record, runtime: createCarrierVisualBehavior(module, descriptor, 7, view, record) };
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
  await assert.rejects(loadCarrierVisualBehavior({ kind: 'carrier-approach-light', sha256: 'a'.repeat(64) }), /unreviewed-module/);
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


test('deck status board playback shows recorded phases and cleans up on exit', () => {
  const scene = new Scene();
  const playback = createCarrierLightPlayback(scene, {
    kind: 'carrier-deck-status-board', startSec: 0,
    position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, z: 0 },
    headingDeg: 270, widthM: 30, lengthM: 200, heightM: 10,
    events: [{ tick: 0, type: 'state', state: 'approach' },
      { tick: 24, type: 'state', state: 'arrested' }, { tick: 48, type: 'ended' }],
  });
  const board = scene.getObjectByName('CarrierDeckStatusBoard');
  playback.seek(0);
  assert.equal(board.material.color.getHex(), 0x81daff);
  playback.seek(0.25);
  assert.equal(board.material.color.getHex(), 0x83f7ac);
  playback.seek(0.5);
  assert.equal(board.visible, false);
  playback.dispose();
  assert.equal(scene.children.length, 0);
});
