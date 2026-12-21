import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDumpVisible, dumpFileName, installLoadDumpButton, STALL_SHOW_MS, AFTER_READY_MS } from '../src/ui/LoadDumpButton.js';

test('hidden during a normal load, shown once the load stalls', () => {
  assert.equal(loadDumpVisible({ nowMs: 5_000, readyMs: null }), false);
  assert.equal(loadDumpVisible({ nowMs: STALL_SHOW_MS, readyMs: null }), true);
});

test('shown right after ready, hidden after the window, pinned always shown', () => {
  assert.equal(loadDumpVisible({ nowMs: 10_000, readyMs: 9_000 }), true);
  assert.equal(loadDumpVisible({ nowMs: 9_000 + AFTER_READY_MS, readyMs: 9_000 }), true);
  assert.equal(loadDumpVisible({ nowMs: 9_001 + AFTER_READY_MS, readyMs: 9_000 }), false);
  assert.equal(loadDumpVisible({ nowMs: 99_999, readyMs: 9_000, pinned: true }), true);
});

test('file name is filesystem safe', () => {
  assert.equal(dumpFileName({ capturedAt: '2026-12-20T13:06:49.123Z' }), 'flight3d-load-2026-12-20T13-06-49-123Z.json');
});

test('installer is a no-op without a monitor dump() or fallbackDump', () => {
  assert.equal(installLoadDumpButton(null, {}), null);
  assert.equal(installLoadDumpButton({}, { document: { body: {} } }), null);
});

test('fallbackDump keeps the button and __dumpLoad working without a monitor', () => {
  const classes = new Set(['booting']);
  const appended = [];
  let nowMs = 1_000;
  let capturedReadyMs = undefined;
  const g = {
    location: { search: '?telemetry=0' },
    performance: { now: () => nowMs },
    Blob: class FakeBlob { constructor(parts) { this.parts = parts; } },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} },
    document: {
      body: {
        classList: { contains: name => classes.has(name) },
        appendChild: el => appended.push(el),
      },
      createElement: tag => ({
        tag,
        style: {},
        hidden: false,
        listeners: {},
        addEventListener(ev, fn) { this.listeners[ev] = fn; },
        click() {},
        remove() {},
      }),
    },
  };
  const fallbackDump = readyMs => {
    capturedReadyMs = readyMs;
    return { kind: 'flight3d-load-dump', capturedAt: '2026-12-20T13:06:49.123Z', readyMs };
  };
  const handle = installLoadDumpButton(null, g, { fallbackDump });
  try {
    assert.ok(handle);
    assert.equal(handle.button.hidden, true);
    nowMs = STALL_SHOW_MS;
    handle.refresh();
    assert.equal(handle.button.hidden, false);
    assert.equal(typeof g.__dumpLoad, 'function');
    g.__dumpLoad();
    assert.equal(capturedReadyMs, null);

    classes.delete('booting');
    nowMs = STALL_SHOW_MS + 1_000;
    handle.refresh();
    assert.equal(handle.button.hidden, false);
    g.__dumpLoad();
    assert.equal(capturedReadyMs, STALL_SHOW_MS + 1_000);

    nowMs = STALL_SHOW_MS + 1_000 + AFTER_READY_MS + 1;
    handle.refresh();
    assert.equal(handle.button.hidden, true);
  } finally {
    handle?.dispose();
  }
  assert.equal(g.__dumpLoad, undefined);
});
