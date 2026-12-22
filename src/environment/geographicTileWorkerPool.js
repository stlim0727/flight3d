import { createTileWorkerPool, defaultTilePoolSize } from './tileWorkerPool.js';

const pool = createTileWorkerPool({
  name: 'geographicTile worker',
  size: defaultTilePoolSize(3),
  createWorker: () => (typeof Worker === 'undefined'
    ? null
    : new Worker(new URL('./geographicTile.worker.js', import.meta.url), { type: 'module' })),
});

export function canUseGeographicTileWorker() {
  return pool.canUse();
}

export function decodeGeographicTileInWorker(payload, transfer = []) {
  return pool.run(payload, transfer);
}
