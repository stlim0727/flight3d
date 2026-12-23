const CAPACITY = 32;
const events = [];

/** Record a worker message dispatch timestamp for correlating LoAF `Worker.onmessage` stalls. */
export function recordWorkerMessage(pool, kind, atMs = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
  if (!Number.isFinite(atMs)) return;
  events.push({
    pool: String(pool || 'worker'),
    kind: String(kind || 'default'),
    atMs: Math.round(atMs),
  });
  if (events.length > CAPACITY) events.shift();
}

export function getWorkerMessagesInWindow(fromMs, toMs) {
  if (!events.length) return [];
  return events.filter(e => e.atMs >= fromMs - 10 && e.atMs <= toMs + 10);
}
