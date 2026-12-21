/**
 * Load-analysis dump button. Collection is always on (StartupLoadMonitor); this is only the
 * way to take the data out. Shown while a load is stalled and for a short window after the
 * overlay lifts. `?loaddump=1` pins it, and `window.__dumpLoad()` always works.
 */

export const STALL_SHOW_MS = 15_000;
export const AFTER_READY_MS = 15_000;

/** Pure visibility policy so the timing is testable without a DOM. */
export function loadDumpVisible({ nowMs, readyMs, pinned = false, stallMs = STALL_SHOW_MS, afterReadyMs = AFTER_READY_MS }) {
  if (pinned) return true;
  if (readyMs === null || readyMs === undefined) return nowMs >= stallMs;
  return nowMs - readyMs <= afterReadyMs;
}

export function dumpFileName(dump) {
  const stamp = String(dump?.capturedAt || 'unknown').replace(/[:.]/g, '-');
  return `flight3d-load-${stamp}.json`;
}

export function downloadDump(dump, g = globalThis) {
  const blob = new g.Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
  const url = g.URL.createObjectURL(blob);
  const a = g.document.createElement('a');
  a.href = url;
  a.download = dumpFileName(dump);
  g.document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => g.URL.revokeObjectURL(url), 10_000);
}

export function installLoadDumpButton(monitor, g = globalThis, { fallbackDump = null } = {}) {
  const hasMonitorDump = typeof monitor?.dump === 'function';
  if ((!hasMonitorDump && typeof fallbackDump !== 'function') || !g.document?.body) return null;
  const pinned = (() => {
    try { return new URLSearchParams(g.location?.search || '').get('loaddump') === '1'; } catch { return false; }
  })();
  const now = () => g.performance.now();
  let fallbackReadyMs = null;

  const currentReadyMs = () => {
    if (hasMonitorDump) return monitor.state.ready;
    if (fallbackReadyMs === null && !g.document.body.classList?.contains?.('booting')) {
      fallbackReadyMs = now();
    }
    return fallbackReadyMs;
  };

  const run = () => {
    const dump = hasMonitorDump ? monitor.dump() : fallbackDump(currentReadyMs());
    downloadDump(dump, g);
    return dump;
  };
  g.__dumpLoad = run;

  const button = g.document.createElement('button');
  button.type = 'button';
  button.id = 'load-dump-button';
  button.textContent = 'Download load report';
  button.hidden = true;
  Object.assign(button.style, {
    position: 'fixed', left: '12px', bottom: '12px', zIndex: '2147483647',
    padding: '6px 10px', font: '12px/1.2 system-ui, sans-serif', cursor: 'pointer',
    color: '#fff', background: 'rgba(0,0,0,0.75)', border: '1px solid #888', borderRadius: '4px',
  });
  button.addEventListener('click', run);
  g.document.body.appendChild(button);

  const refresh = () => {
    button.hidden = !loadDumpVisible({ nowMs: now(), readyMs: currentReadyMs(), pinned });
  };
  refresh();
  const timer = setInterval(refresh, 1000);
  return {
    button,
    run,
    refresh,
    dispose() {
      clearInterval(timer);
      button.remove();
      if (g.__dumpLoad === run) delete g.__dumpLoad;
    },
  };
}
