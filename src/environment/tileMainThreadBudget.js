/**
 * Shared per-frame main-thread budget for time-sliced tile post-processing.
 *
 * OpenWorldTerrain, NearImageryAtlas, GeographicBuildings, and GeographicRoads
 * each slice their own main-thread work. Without a shared budget, multiple layers
 * resuming in the same frame stack their slices (e.g. 4 x 5 ms = 20 ms stall).
 * All layers report elapsed slice time here and yield in FIFO order once the
 * shared window budget is spent.
 */

export const DEFAULT_TILE_BUDGET_MS = 3.5;

export function createTileMainThreadBudget({
  budgetMs = DEFAULT_TILE_BUDGET_MS,
  now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  schedule = fn => setTimeout(fn, 0),
} = {}) {
  let windowStart = now();
  let spentMs = 0;
  let scheduled = false;
  const waiters = [];

  function resetIfNewWindow(currentNow) {
    // Any gap >= 8 ms indicates a new event-loop turn / animation frame.
    if (currentNow - windowStart >= 8) {
      windowStart = currentNow;
      spentMs = 0;
    }
  }

  function flush() {
    scheduled = false;
    windowStart = now();
    spentMs = 0;
    // Wake one non-cancelled waiter per turn in strict FIFO order so multiple
    // layers never stack their resumed slices in the same frame.
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      if (!waiter || waiter.cancelled) continue;
      waiter.resolve();
      break;
    }
    if (waiters.length > 0 && !scheduled) {
      scheduled = true;
      schedule(flush);
    }
  }

  function ensureFlush() {
    if (scheduled) return;
    scheduled = true;
    schedule(flush);
  }

  /** Record elapsed slice time and return true if the shared budget is exhausted. */
  function shouldYield(elapsedMs) {
    const currentNow = now();
    resetIfNewWindow(currentNow);
    if (Number.isFinite(elapsedMs) && elapsedMs > 0) {
      spentMs += elapsedMs;
    }
    return spentMs >= budgetMs;
  }

  /** Wait until the next budgeted main-thread turn (abort-aware). */
  function yieldTurn(signal = null) {
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const waiter = { resolve, cancelled: false };
      if (signal) {
        const onAbort = () => {
          waiter.cancelled = true;
          resolve();
        };
        signal.addEventListener('abort', onAbort, { once: true });
        waiter.resolve = () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
      }
      waiters.push(waiter);
      ensureFlush();
    });
  }

  function stats() {
    return { budgetMs, spentMs, waiters: waiters.length };
  }

  return { shouldYield, yieldTurn, stats };
}

export const sharedTileBudget = createTileMainThreadBudget();
