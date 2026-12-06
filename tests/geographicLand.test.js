import assert from 'node:assert/strict';
import test from 'node:test';
import { isGeographicLand } from '../src/environment/geographicLand.js';

test('a mapped water mask decides land even where the DEM reads sea level', () => {
  // Central Songdo: reclaimed after the DEM survey, so the DEM reads 0 m, but no water is mapped.
  assert.equal(isGeographicLand({ isWater: () => false }, 0, 0, 0), true);
  // Open sea off Incheon: 0 m and inside an Overture ocean polygon.
  assert.equal(isGeographicLand({ isWater: () => true }, 0, 0, 0), false);
  // Mapped water wins over a positive DEM sample, such as a reservoir surface.
  assert.equal(isGeographicLand({ isWater: () => true }, 0, 0, 12), false);
});

test('without a water mask, sea level and below stay sea', () => {
  for (const terrain of [{}, { isWater: () => undefined }, { isWater: () => null }]) {
    assert.equal(isGeographicLand(terrain, 0, 0, 0), false);
    assert.equal(isGeographicLand(terrain, 0, 0, -3), false);
    assert.equal(isGeographicLand(terrain, 0, 0, 0.5), true);
  }
});

test('a missing height is never land', () => {
  assert.equal(isGeographicLand({ isWater: () => false }, 0, 0, undefined), false);
  assert.equal(isGeographicLand({ isWater: () => false }, 0, 0, NaN), false);
});
