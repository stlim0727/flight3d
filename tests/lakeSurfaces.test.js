import assert from 'node:assert/strict';
import test from 'node:test';
import { LakeRegistry, isLakeFeature, readLakeFeatures } from '../src/environment/lakeSurfaces.js';
import { OpenWorldTerrain } from '../src/environment/OpenWorldTerrain.js';
import { tileToWgs84, wgs84ToLocal } from '../src/geospatial/TileCoordinateSystem.js';

// The z11 tile holding Gwanggyo Lake Park.
const x = 1746, y = 795, zoom = 11;
const origin = tileToWgs84(x + 0.5, y + 0.5, zoom);
const project = (latitude, longitude) => wgs84ToLocal(latitude, longitude, origin);
const local = (fx, fy, tx = x, ty = y) => {
  const { latitude, longitude } = tileToWgs84(tx + fx, ty + fy, zoom);
  return project(latitude, longitude);
};
const square = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
// A DEM rising 0.2 m per sample eastwards: about 10 m across a 0.2-tile lake.
const sloped = () => Float32Array.from({ length: 256 ** 2 }, (_, i) => 30 + (i % 256) * 0.2);

function layerOf(features) {
  const extent = 4096;
  return {
    length: features.length,
    feature: i => ({
      type: 3,
      extent,
      properties: features[i].properties,
      loadGeometry: () => features[i].rings.map(ring => ring.map(([fx, fy]) => ({ x: fx * extent, y: fy * extent }))),
    }),
  };
}

test('only standing water is a lake', () => {
  assert.equal(isLakeFeature({ subtype: 'reservoir', class: 'reservoir' }), true);
  assert.equal(isLakeFeature({ subtype: 'reservoir', class: 'basin' }), true);
  assert.equal(isLakeFeature({ subtype: 'pond', class: 'pond' }), true);
  assert.equal(isLakeFeature({ subtype: 'river', class: 'river' }), false);
  assert.equal(isLakeFeature({ subtype: 'water', class: 'wastewater' }), false);
});

test('reads lake rings, ids and names in tile fractions', () => {
  const lakes = readLakeFeatures(layerOf([
    { properties: { id: 'w1', '@name': '원천저수지', subtype: 'reservoir', class: 'reservoir' },
      rings: [square(0.4, 0.4, 0.6, 0.6), square(0.45, 0.45, 0.5, 0.5)] },
    { properties: { id: 'r1', subtype: 'river', class: 'river' }, rings: [square(0, 0, 0.1, 0.1)] },
  ]));
  assert.equal(lakes.length, 1);
  assert.equal(lakes[0].id, 'w1');
  assert.equal(lakes[0].name, '원천저수지');
  assert.equal(lakes[0].rings.length, 2);
  assert.deepEqual(lakes[0].rings[0][1], [0.6, 0.4]);
});

test('a lake has one level from its shoreline, and its islands stay dry', () => {
  const lakes = new LakeRegistry({ project, zoom });
  lakes.addTile(`${x}/${y}`, x, y, [{ id: 'w1', rings: [square(0.4, 0.4, 0.6, 0.6), square(0.48, 0.48, 0.52, 0.52)] }], sloped());
  const levels = [[0.42, 0.42], [0.58, 0.45], [0.45, 0.58], [0.58, 0.58]]
    .map(([fx, fy]) => lakes.levelAt(...local(fx, fy)));
  assert.ok(levels.every(level => level === levels[0]), `one level: ${levels}`);
  // The shoreline spans 30 + 0.2 × (102..154) m; its low tail is the water.
  assert.ok(levels[0] > 50 && levels[0] < 55, `level ${levels[0]}`);
  assert.equal(lakes.levelAt(...local(0.5, 0.5)), undefined, 'island');
  assert.equal(lakes.levelAt(...local(0.3, 0.5)), undefined, 'outside the lake');
});

test('a lake split across tiles keeps one level and reports when it moves', () => {
  const lakes = new LakeRegistry({ project, zoom });
  // Tile edges: the clipped edge sits in the buffer outside 0..1 and is not shoreline.
  const west = lakes.addTile(`${x}/${y}`, x, y, [{ id: 'split', rings: [square(0.9, 0.4, 1.05, 0.6)] }], sloped());
  assert.deepEqual(west, []);
  const before = lakes.levelAt(...local(0.95, 0.5));
  const lower = new Float32Array(256 ** 2).fill(20);
  const east = lakes.addTile(`${x + 1}/${y}`, x + 1, y, [{ id: 'split', rings: [square(-0.05, 0.4, 0.1, 0.6)] }], lower);
  assert.deepEqual(east.map(lake => lake.id), ['split']);
  const after = lakes.levelAt(...local(0.95, 0.5));
  assert.ok(after < before);
  assert.equal(lakes.levelAt(...local(0.05, 0.5, x + 1, y)), after);
  assert.deepEqual([...east[0].pieces.keys()], [`${x}/${y}`, `${x + 1}/${y}`]);
});

test('streamed terrain levels the lake bed and reports one water level', async () => {
  const world = new OpenWorldTerrain({ origin });
  const raster = sloped();
  const mask = new Uint8Array(256 * 256 * 4);
  mask.lakes = [{ id: 'w1', name: '원천저수지', rings: [square(0.4, 0.4, 0.6, 0.6)] }];
  world.raster = () => Promise.resolve(raster);
  world.fetchWater = () => Promise.resolve(mask);
  await world.load({ x, y, key: `${x}/${y}` });
  // Water masks stream independently of elevation; apply the mask and let the
  // levelled lake rebuild finish.
  await world.retryWater({ x, y, key: `${x}/${y}` }, world.tiles.get(`${x}/${y}`));
  await new Promise(resolve => setTimeout(resolve, 20));
  const level = world.lakes.levelAt(...local(0.5, 0.5));
  assert.ok(Number.isFinite(level));
  for (const [fx, fy] of [[0.42, 0.45], [0.5, 0.5], [0.58, 0.55]]) {
    const [px, pz] = local(fx, fy);
    assert.deepEqual(world.sample(px, pz), { height: level, water: true });
    assert.equal(world.waterMaskAt(px, pz), true);
    assert.ok(Math.abs(world.sampleContact(px, pz).height - level) < 1e-3, 'contact is the water surface, not the bed under it');
  }
  const [dryX, dryZ] = local(0.8, 0.5);
  assert.equal(world.sample(dryX, dryZ).water, false);
  assert.ok(Math.abs(world.sample(dryX, dryZ).height - (30 + 0.8 * 256 * 0.2)) < 1);
  world.dispose();
});

test('the lookup grid agrees with the exact polygon test everywhere', () => {
  const lakes = new LakeRegistry({ project, zoom });
  // A jagged ring with a hole, like a reservoir with an island.
  const outer = Array.from({ length: 41 }, (_, i) => {
    const angle = (i % 40) / 40 * 2 * Math.PI;
    const radius = 0.05 * (1 + 0.35 * Math.sin(angle * 7));
    return [0.5 + radius * Math.cos(angle), 0.5 + radius * Math.sin(angle)];
  });
  lakes.addTile(`${x}/${y}`, x, y, [{ id: 'jagged', rings: [outer, square(0.49, 0.49, 0.51, 0.51)] }], sloped());
  const [piece] = lakes.lakes.get('jagged').pieces.values();
  const exact = (px, pz) => {
    let inside = false;
    for (const ring of piece.rings) {
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        if ((ring[i + 1] > pz) !== (ring[j + 1] > pz)
          && px < (ring[j] - ring[i]) * (pz - ring[i + 1]) / (ring[j + 1] - ring[i + 1]) + ring[i]) inside = !inside;
      }
    }
    return inside;
  };
  const [minX, minZ, maxX, maxZ] = piece.bbox;
  let seed = 7, checked = 0;
  const random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 20000; i++) {
    const px = minX - 50 + random() * (maxX - minX + 100);
    const pz = minZ - 50 + random() * (maxZ - minZ + 100);
    assert.equal(lakes.levelAt(px, pz) !== undefined, exact(px, pz), `${px}, ${pz}`);
    checked++;
  }
  assert.equal(checked, 20000);
});
