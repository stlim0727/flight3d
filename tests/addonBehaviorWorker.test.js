import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker as NodeWorker } from 'node:worker_threads';
import { createAddonBehaviorWorker } from '../src/addons/runtime/addonBehaviorWorker.js';
import { createAddonBehaviorVm } from '../src/addons/runtime/addonBehaviorVm.js';

const guest = action => `
  export function create(_, seed) { return { count: seed }; }
  export function event() { return null; }
  export function step(handle) { ${action} }
  export function snapshot(handle) { return { count: handle.count }; }
  export function restore(handle, state) { handle.count = state.count; }
  export function dispose() {}
`;

function createNodeWorker() {
  const url = new URL('../src/addons/runtime/addonBehavior.worker.js', import.meta.url).href;
  const node = new NodeWorker(`
    const { parentPort } = require('node:worker_threads');
    global.self = { postMessage: data => parentPort.postMessage(data) };
    import(${JSON.stringify(url)}).then(() => {
      parentPort.on('message', data => self.onmessage({ data }));
    });
  `, { eval: true });
  const worker = {
    postMessage: message => node.postMessage(message),
    terminate: () => node.terminate(),
  };
  node.on('message', data => worker.onmessage?.({ data }));
  node.on('error', error => worker.onerror?.(error));
  return worker;
}

test('a real Worker runs the guest in QuickJS and restores a checkpoint', async () => {
  const module = createAddonBehaviorWorker(guest(`
    if ([typeof fetch, typeof document, typeof self, typeof Date, typeof Math.random]
      .some(value => value !== "undefined")) throw new Error("ambient authority");
    handle.count += 1;
    return { state: handle.count % 2 ? "green" : "amber" };
  `), { createWorker: createNodeWorker });
  const handle = module.create({ kind: 'test-behavior' }, 7);
  try {
    assert.deepEqual(await module.step(handle, 0, {}), { state: 'amber' });
    const checkpoint = module.snapshot(handle);
    assert.deepEqual(await module.step(handle, 24, {}), { state: 'green' });
    await module.restore(handle, checkpoint);
    assert.deepEqual(await module.step(handle, 24, {}), { state: 'green' });
  } finally {
    module.dispose(handle);
  }
});

test('guest execution is interrupted and oversized output is rejected', async () => {
  const endless = await createAddonBehaviorVm(guest('while (true) {}'), {}, 1);
  try {
    assert.throws(() => endless.step(0, {}), /behavior-guest-error/);
  } finally {
    endless.dispose();
  }

  const oversized = await createAddonBehaviorVm(guest('return "x".repeat(4096);'), {}, 1);
  try {
    assert.throws(() => oversized.step(0, {}), /behavior-output-size/);
  } finally {
    oversized.dispose();
  }
});

test('disposal terminates an outstanding Worker request immediately', async () => {
  let terminated = false;
  const module = createAddonBehaviorWorker('', { createWorker: () => ({
    postMessage() {},
    terminate() { terminated = true; },
  }) });
  const handle = module.create({}, 0);
  const step = module.step(handle, 0, {});
  module.dispose(handle);
  await assert.rejects(step, /behavior-worker-disposed/);
  assert.equal(terminated, true);
});

test('the Worker is terminated if a tick misses its wall-clock deadline', async () => {
  let terminated = false;
  const createWorker = () => {
    const worker = {
      postMessage({ id, action }) {
        if (action === 'create') queueMicrotask(() => worker.onmessage({ data: { id, ok: true } }));
      },
      terminate() { terminated = true; },
    };
    return worker;
  };
  const module = createAddonBehaviorWorker('', { createWorker });
  const handle = module.create({}, 0);
  await assert.rejects(module.step(handle, 0, {}), /behavior-worker-timeout/);
  assert.equal(terminated, true);
});

test('the guest heap cannot allocate beyond its configured budget', async () => {
  const vm = await createAddonBehaviorVm(guest('return "x".repeat(16 * 1024 * 1024);'), {}, 1);
  try {
    assert.throws(() => vm.step(0, {}), /behavior-guest-error/);
  } finally {
    vm.dispose();
  }
});

test('an end event waits for an in-flight tick and disposal sends no extra event', async () => {
  const source = guest('return { count: ++handle.count };')
    .replace('event() { return null; }', `event(handle, event) {
      if (event.type !== 'mission-ended') throw new Error('unexpected event');
      return { count: ++handle.count };
    }`);
  const requests = [];
  const createWorker = () => {
    const worker = createNodeWorker();
    const postMessage = worker.postMessage;
    worker.postMessage = message => {
      requests.push(message);
      postMessage(message);
    };
    return worker;
  };
  const module = createAddonBehaviorWorker(source, { createWorker });
  const handle = module.create({}, 1);
  try {
    await handle.ready;
    const step = module.step(handle, 0, {});
    const event = module.event(handle, { type: 'mission-ended' });
    assert.deepEqual(await Promise.all([step, event]), [{ count: 2 }, { count: 3 }]);
  } finally {
    module.dispose(handle);
  }
  assert.deepEqual(requests.find(request => request.action === 'event').event, { type: 'mission-ended' });
  assert.equal(requests.find(request => request.action === 'dispose').event, undefined);
});
