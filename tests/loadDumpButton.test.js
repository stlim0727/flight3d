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

test('installer is a no-op without a monitor dump()', () => {
  assert.equal(installLoadDumpButton(null, {}), null);
  assert.equal(installLoadDumpButton({}, { document: { body: {} } }), null);
});
