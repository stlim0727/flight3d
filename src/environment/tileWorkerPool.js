import { recordWorkerMessage } from '../core/workerTrace.js';

/**
 * Shared least-loaded Web Worker pool for tile decoding and mesh generation.
 *
 * Replaces single-worker bottlenecks so heavy jobs (e.g. dense Tokyo building
 * geometry or Terrarium spike repair) never head-of-line-block light jobs
 * (roads, green space, overview tiles).
 */

export function defaultTilePoolSize(maxSize = 3, hardwareConcurrency = globalThis.navigator?.hardwareConcurrency) {
  if (!Number.isFinite(hardwareConcurrency) || hardwareConcurrency <= 2) return 1;
  return Math.max(1, Math.min(maxSize, Math.floor(hardwareConcurrency / 3)));
}

export function createTileWorkerPool({
  name = 'tileWorker',
  createWorker,
  size = defaultTilePoolSize(3),
}) {
  const maxWorkers = Math.max(1, Math.floor(size));
  const workers = [];
  const pending = new Map();
  let nextId = 1;
  let failed = false;

  function spawn() {
    if (failed || workers.length >= maxWorkers) return null;
    try {
      const worker = createWorker();
      if (!worker) {
        if (workers.length === 0) failed = true;
        return null;
      }
      const slot = { worker, active: 0, dead: false };
      worker.addEventListener('message', event => {
        const { id, ok, result, error } = event.data || {};
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        if (entry.slot.active > 0) entry.slot.active--;
        recordWorkerMessage(name, entry.kind);
        if (ok) entry.resolve(result);
        else entry.reject(new Error(error || `${name} task failed`));
      });
      worker.addEventListener('error', event => {
        const err = new Error(event?.message || `${name} error`);
        slot.dead = true;
        slot.active = 0;
        worker.terminate?.();
        const idx = workers.indexOf(slot);
        if (idx >= 0) workers.splice(idx, 1);
        for (const [id, entry] of pending) {
          if (entry.slot === slot) {
            pending.delete(id);
            entry.reject(err);
          }
        }
        // Only permanently disable the pool if no healthy workers remain and none could be spawned.
        if (workers.length === 0 && !failed) {
          failed = true;
        }
      });
      workers.push(slot);
      return slot;
    } catch {
      if (workers.length === 0) failed = true;
      return null;
    }
  }

  function pickSlot() {
    if (failed) return null;
    // Grow lazily up to maxWorkers when existing slots are busy.
    if (workers.length < maxWorkers && (workers.length === 0 || workers.every(s => s.active > 0))) {
      const created = spawn();
      if (created && workers.length === 1) return created;
    }
    let best = null;
    for (let i = 0; i < workers.length; i++) {
      const slot = workers[i];
      if (slot.dead) continue;
      if (!best || slot.active < best.active) best = slot;
    }
    return best;
  }

  function canUse() {
    return !failed && typeof Worker !== 'undefined';
  }

  function run(payload, transfer = []) {
    if (failed) return Promise.resolve(null);
    const slot = pickSlot();
    if (!slot) return Promise.resolve(null);
    const id = nextId++;
    slot.active++;
    return new Promise((resolve, reject) => {
      pending.set(id, { slot, kind: payload?.kind || 'default', resolve, reject });
      try {
        if (transfer?.length) slot.worker.postMessage({ id, payload }, transfer);
        else slot.worker.postMessage({ id, payload });
      } catch (error) {
        pending.delete(id);
        if (slot.active > 0) slot.active--;
        reject(error);
      }
    });
  }

  function terminate() {
    for (const slot of workers) {
      slot.dead = true;
      slot.worker.terminate?.();
    }
    workers.length = 0;
    for (const entry of pending.values()) entry.reject(new Error(`${name} terminated`));
    pending.clear();
  }

  function stats() {
    return {
      maxWorkers,
      workers: workers.length,
      pending: pending.size,
      failed,
    };
  }

  return { canUse, run, terminate, stats };
}
