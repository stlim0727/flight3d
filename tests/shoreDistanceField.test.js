import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHORE_MAX_DIST_M,
  ShoreDistanceAtlas,
  computeChamferShoreDistance,
  shoreDistanceUniforms,
} from '../src/environment/shoreDistanceField.js';

test('computeChamferShoreDistance computes 0 on land and increases into water', () => {
  const size = 16;
  const mask = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      mask[y * size + x] = x >= 4 ? 1 : 0;
    }
  }
  const encoded = computeChamferShoreDistance(mask, size, 100, SHORE_MAX_DIST_M);
  assert.equal(encoded[8 * size + 3], 0);
  assert.ok(encoded[8 * size + 4] > 0);
  assert.ok(encoded[8 * size + 8] > encoded[8 * size + 4]);
  assert.equal(encoded[8 * size + 15], Math.min(255, Math.round(1200 * 255 / SHORE_MAX_DIST_M)));
});

test('ShoreDistanceAtlas publishes shared uniforms and clears on dispose', () => {
  const atlas = new ShoreDistanceAtlas(32);
  const water = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < 256 * 256; i++) {
    water[i * 4 + 3] = (i % 256) >= 128 ? 255 : 0;
  }
  const tiles = new Map([
    ['0:0', { bounds: [-20000, -20000, 20000, 20000], water }],
  ]);

  assert.equal(atlas.rebuild(tiles, 0, 0), true);
  assert.equal(shoreDistanceUniforms.uShoreFieldTex.value, atlas.texture);
  assert.equal(shoreDistanceUniforms.uShoreFieldBounds.value.w, 1);
  assert.equal(atlas.needsRebuild(100, 100), false);
  assert.equal(atlas.needsRebuild(9000, 0), true);

  atlas.dispose();
  assert.equal(shoreDistanceUniforms.uShoreFieldTex.value, null);
  assert.equal(shoreDistanceUniforms.uShoreFieldBounds.value.w, 0);
});
