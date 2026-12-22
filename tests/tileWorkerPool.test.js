import assert from 'node:assert/strict';
import test from 'node:test';
import { createTileWorkerPool, defaultTilePoolSize } from '../src/environment/tileWorkerPool.js';

function createFakeWorker() {
  const listeners = new Map();
  const posted = [];
  let terminated = false;
  return {
    posted,
    get terminated() { return terminated; },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    postMessage(msg, transfer) {
      posted.push({ msg, transfer });
    },
    emit(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    terminate() {
      terminated = true;
    },
  };
}

test('defaultTilePoolSize bounds pool size sensibly across core counts', () => {
  assert.equal(defaultTilePoolSize(3, 1), 1);
  assert.equal(defaultTilePoolSize(3, 2), 1);
  assert.equal(defaultTilePoolSize(3, 4), 1);
  assert.equal(defaultTilePoolSize(3, 6), 2);
  assert.equal(defaultTilePoolSize(3, 10), 3);
  assert.equal(defaultTilePoolSize(2, 10), 2);
});

test('createTileWorkerPool dispatches least-loaded workers and forwards transferables', async () => {
  const spawned = [];
  const pool = createTileWorkerPool({
    name: 'testPool',
    size: 2,
    createWorker: () => {
      const w = createFakeWorker();
      spawned.push(w);
      return w;
    },
  });

  const buf = new ArrayBuffer(16);
  const p1 = pool.run({ job: 1 }, [buf]);
  const p2 = pool.run({ job: 2 });
  assert.equal(spawned.length, 2, 'should grow lazily to 2 workers when first is busy');
  assert.equal(spawned[0].posted.length, 1);
  assert.deepEqual(spawned[0].posted[0].transfer, [buf]);
  assert.equal(spawned[1].posted.length, 1);

  // Resolve out of order
  const id2 = spawned[1].posted[0].msg.id;
  const id1 = spawned[0].posted[0].msg.id;
  spawned[1].emit('message', { data: { id: id2, ok: true, result: 'second' } });
  spawned[0].emit('message', { data: { id: id1, ok: true, result: 'first' } });
  assert.equal(await p2, 'second');
  assert.equal(await p1, 'first');
  assert.equal(pool.stats().pending, 0);

  pool.terminate();
  assert.ok(spawned.every(w => w.terminated));
});

test('createTileWorkerPool isolates a single worker crash while keeping sibling healthy', async () => {
  const spawned = [];
  const pool = createTileWorkerPool({
    name: 'testPool',
    size: 2,
    createWorker: () => {
      const w = createFakeWorker();
      spawned.push(w);
      return w;
    },
  });

  const p1 = pool.run({ job: 1 });
  const p2 = pool.run({ job: 2 });
  spawned[0].emit('error', { message: 'boom' });
  await assert.rejects(p1, /boom/);
  assert.equal(spawned[0].terminated, true);
  assert.equal(pool.stats().failed, false, 'pool stays healthy with surviving worker');

  const id2 = spawned[1].posted[0].msg.id;
  spawned[1].emit('message', { data: { id: id2, ok: true, result: 'ok' } });
  assert.equal(await p2, 'ok');
  pool.terminate();
});
