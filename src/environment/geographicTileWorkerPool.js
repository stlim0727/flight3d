let worker = null;
let workerFailed = false;
let nextId = 1;
const pending = new Map();

function ensureWorker() {
  if (worker || workerFailed || typeof Worker === 'undefined') return worker;
  try {
    worker = new Worker(new URL('./geographicTile.worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', event => {
      const { id, ok, result, error } = event.data || {};
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'geographicTile worker task failed'));
    });
    worker.addEventListener('error', event => {
      const err = new Error(event?.message || 'geographicTile worker error');
      workerFailed = true;
      worker?.terminate();
      worker = null;
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
    });
  } catch {
    workerFailed = true;
    worker = null;
  }
  return worker;
}

export function canUseGeographicTileWorker() {
  return !workerFailed && typeof Worker !== 'undefined';
}

export function decodeGeographicTileInWorker(payload) {
  const active = ensureWorker();
  if (!active) return Promise.resolve(null);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      active.postMessage({ id, payload });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}
