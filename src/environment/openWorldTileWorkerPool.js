import { createTileWorkerPool, defaultTilePoolSize } from './tileWorkerPool.js';

const pool = createTileWorkerPool({
  name: 'openWorldTile worker',
  size: defaultTilePoolSize(2),
  createWorker: () => (typeof Worker === 'undefined'
    ? null
    : new Worker(new URL('./openWorldTile.worker.js', import.meta.url), { type: 'module' })),
});

export function canUseOpenWorldTileWorker() {
  return pool.canUse();
}

export function buildOpenWorldTileInWorker(payload, transfer = []) {
  return pool.run(payload, transfer);
}
