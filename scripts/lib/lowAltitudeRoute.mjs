export const route = Array.from({ length: 13 }, (_, index) => {
  const x = -1200 + 250 * index;
  return [x, 307, 300 - x];
});

export function timing(samples) {
  if (!samples.length || !samples.every(ms => Number.isFinite(ms) && ms > 0)) {
    throw new Error('Missing or invalid timing samples');
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = p => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(3);
  return { count: samples.length, p50: percentile(.5), p95: percentile(.95),
    p99: percentile(.99), over50ms: samples.filter(ms => ms > 50).length };
}

// Sample the tile covering a point, not a count of successful network requests.
export function imageryAt(world, x, z) {
  const tile = world.coordinate(x, z);
  const key = Math.floor(tile.x) + '/' + Math.floor(tile.y);
  const entry = world.tiles.get(key);
  const base = entry?.baseMap ? (entry.baseFromParent ? 10 : 11) : null;
  const detail = entry?.detailMap ? entry.detailLevel : null;
  const blend = detail ? entry.detail.blend.value : 0;
  const target = world.detailWanted.get(key) ?? 11;
  return { key, base, detail, blend, target,
    ready: base !== null && (base >= target || (detail >= target && blend === 1)) };
}
