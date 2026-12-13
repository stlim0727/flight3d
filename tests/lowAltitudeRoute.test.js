import assert from 'node:assert/strict';
import test from 'node:test';
import { imageryAt, route, timing } from '../scripts/lib/lowAltitudeRoute.mjs';

test('Incheon survey keeps the sun transition points on the NE transect', () => {
  assert.equal(route.length, 13);
  assert.deepEqual(route.slice(4, 7), [[-200, 307, 500], [50, 307, 250], [300, 307, 0]]);
  for (const [x, y, z] of route) {
    assert.equal(x + z, 300);
    assert.equal(y, 307);
  }
});

test('nearest-rank percentiles retain slow frames and reject incomplete samples', () => {
  const samples = Array.from({ length: 100 }, (_, i) => 100 - i);
  assert.deepEqual(timing(samples), { count: 100, p50: 50, p95: 95, p99: 99, over50ms: 50 });
  for (const bad of [[], [NaN], [Infinity], [0], [-1]]) assert.throws(() => timing(bad));
});

test('missing imagery, parent fallback and partially blended detail stay distinct', () => {
  const world = { coordinate: (x, z) => ({ x, y: z }), tiles: new Map(), detailWanted: new Map() };
  const sample = () => imageryAt(world, 7.8, 9.2);
  assert.equal(sample().base, null);
  assert.equal(sample().ready, false);
  const entry = { baseMap: {}, baseFromParent: true };
  world.tiles.set('7/9', entry);
  assert.equal(sample().base, 10);
  assert.equal(sample().ready, false);
  entry.baseFromParent = false;
  assert.equal(sample().ready, true);
  world.detailWanted.set('7/9', 14);
  Object.assign(entry, { detailMap: {}, detailLevel: 14, detail: { blend: { value: .7 } } });
  assert.equal(sample().ready, false);
  entry.detail.blend.value = 1;
  assert.equal(sample().ready, true);
});
