import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NEAR_IMAGERY_FADE_MS,
  NEAR_IMAGERY_RETRY_MS,
  NEAR_IMAGERY_TILE_PX,
  NearImageryAtlas,
  computeNearImageryWindow,
  projectWindowBounds,
  selectNearImageryZoom,
  tileDeltaX,
  wrapTileX,
} from '../src/environment/nearImageryAtlas.js';
import { RENDER_QUALITY } from '../src/config/renderQuality.js';
import { wgs84ToLocal } from '../src/geospatial/TileCoordinateSystem.js';

function fakeCanvas(size) {
  const draws = [];
  return {
    width: size,
    height: size,
    draws,
    getContext() {
      return {
        drawImage(img, dx, dy) {
          draws.push({ img, dx, dy });
        },
      };
    },
  };
}

function fakeTile(label = 'tile') {
  return { width: NEAR_IMAGERY_TILE_PX, height: NEAR_IMAGERY_TILE_PX, label };
}

test('selectNearImageryZoom uses altitude hysteresis and disables over Antarctica', () => {
  assert.equal(selectNearImageryZoom(70, 35.48, 0), 17);
  assert.equal(selectNearImageryZoom(450, 35.48, 0), 17);
  assert.equal(selectNearImageryZoom(550, 35.48, 17), 17);
  assert.equal(selectNearImageryZoom(550, 35.48, 16), 16);
  assert.equal(selectNearImageryZoom(700, 35.48, 17), 16);
  assert.equal(selectNearImageryZoom(2500, 35.48, 0), 16);
  assert.equal(selectNearImageryZoom(2900, 35.48, 16), 16);
  assert.equal(selectNearImageryZoom(2900, 35.48, 15), 15);
  assert.equal(selectNearImageryZoom(3300, 35.48, 16), 15);
  assert.equal(selectNearImageryZoom(5800, 35.48, 15), 15);
  assert.equal(selectNearImageryZoom(6200, 35.48, 15), 15);
  assert.equal(selectNearImageryZoom(6200, 35.48, 0), 0);
  assert.equal(selectNearImageryZoom(7000, 35.48, 15), 0);
  // Antarctica cap
  assert.equal(selectNearImageryZoom(100, -61, 17), 0);
  assert.equal(selectNearImageryZoom(100, -59.5, 0), 17);
});

test('computeNearImageryWindow and tileDeltaX handle dateline wrapping', () => {
  const n16 = 2 ** 16;
  assert.equal(wrapTileX(-1, 16), n16 - 1);
  assert.equal(tileDeltaX(0, n16 - 1, 16), 1);
  assert.equal(tileDeltaX(n16 - 1, 0, 16), -1);

  const win = computeNearImageryWindow(35.4788, 179.9999, 16, 6);
  assert.equal(win.zoom, 16);
  assert.equal(win.tileCount, 6);
  assert.ok(win.minX >= 0 && win.minX < n16);
  assert.ok(win.minY >= 0 && win.minY <= n16 - 6);
});

test('projectWindowBounds maps north<south and west<east in local metres', () => {
  const origin = { latitude: 35.4788, longitude: 134.7869 };
  const project = (lat, lon) => wgs84ToLocal(lat, lon, origin);
  const win = computeNearImageryWindow(origin.latitude, origin.longitude, 16, 6);
  const [west, north, east, south] = projectWindowBounds(win, project);
  assert.ok(east - west > 2500 && east - west < 3500, `width ${east - west}m should be ~3km`);
  assert.ok(south - north > 2500 && south - north < 3500, `height ${south - north}m should be ~3km`);
  assert.ok(west < 0 && east > 0);
  assert.ok(north < 0 && south > 0);
});

test('NearImageryAtlas fetches, fades in, recenters with hysteresis, and disposes cleanly', async () => {
  let time = 1000;
  const requested = [];
  const origin = { latitude: 35.4788, longitude: 134.7869 };
  const atlas = new NearImageryAtlas({
    project: (lat, lon) => wgs84ToLocal(lat, lon, origin),
    getImagery: async (z, x, y) => {
      requested.push(`${z}/${x}/${y}`);
      return fakeTile(`${z}/${x}/${y}`);
    },
    tileCount: 6,
    anisotropy: 8,
    now: () => time,
    createCanvas: fakeCanvas,
  });

  atlas.update(origin.latitude, origin.longitude, 70);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(requested.length, 36);
  const snap1 = atlas.snapshot();
  assert.equal(snap1.activeZoom, 17);
  assert.equal(snap1.loaded, true);
  assert.equal(snap1.blend, 0);

  time += NEAR_IMAGERY_FADE_MS / 2;
  atlas.update(origin.latitude, origin.longitude, 70);
  assert.ok(atlas.blend > 0.4 && atlas.blend < 0.6);

  // Small move inside the center tile should not refetch.
  time += NEAR_IMAGERY_FADE_MS;
  atlas.update(origin.latitude + 0.0002, origin.longitude, 70);
  assert.equal(atlas.blend, 1);
  assert.equal(requested.length, 36);

  // Climbing above cutoff fades out and clears texture.
  atlas.update(origin.latitude, origin.longitude, 8000);
  time += NEAR_IMAGERY_FADE_MS + 50;
  atlas.update(origin.latitude, origin.longitude, 8000);
  assert.equal(atlas.blend, 0);
  assert.equal(atlas.snapshot().loaded, false);

  atlas.dispose();
});

test('NearImageryAtlas retries after cooldown on incomplete tile fetches', async () => {
  let time = 100;
  let calls = 0;
  let shouldFail = true;
  const origin = { latitude: 35.4788, longitude: 134.7869 };
  const atlas = new NearImageryAtlas({
    project: (lat, lon) => wgs84ToLocal(lat, lon, origin),
    getImagery: async () => {
      calls++;
      return shouldFail ? null : fakeTile();
    },
    tileCount: 4,
    now: () => time,
    createCanvas: fakeCanvas,
  });

  atlas.update(origin.latitude, origin.longitude, 70);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 16);
  assert.equal(atlas.snapshot().loaded, false);

  // Within retry cooldown: z17 falls back to z16 once.
  time += 1000;
  const fallbackAtlas = new NearImageryAtlas({
    project: (lat, lon) => wgs84ToLocal(lat, lon, origin),
    getImagery: async z => (z === 17 ? null : fakeTile(`z${z}`)),
    tileCount: 4,
    now: () => time,
    createCanvas: fakeCanvas,
  });
  fallbackAtlas.update(origin.latitude, origin.longitude, 70);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fallbackAtlas.snapshot().loaded, false);
  fallbackAtlas.update(origin.latitude, origin.longitude, 70);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fallbackAtlas.snapshot().loaded, true);
  assert.equal(fallbackAtlas.snapshot().activeZoom, 16);
  fallbackAtlas.dispose();

  // Original atlas: past retry cooldown: re-fetch succeeds.
  shouldFail = false;
  time += NEAR_IMAGERY_RETRY_MS;
  atlas.update(origin.latitude, origin.longitude, 70);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 32);
  assert.equal(atlas.snapshot().loaded, true);

  // Disabling via config clears texture immediately.
  atlas.setConfig({ tileCount: 0 });
  assert.equal(atlas.snapshot().loaded, false);
  atlas.dispose();
});

test('renderQuality enables nearImageryTiles only on balanced and high', () => {
  assert.equal(RENDER_QUALITY.high.nearImageryTiles, 8);
  assert.equal(RENDER_QUALITY.balanced.nearImageryTiles, 6);
  assert.equal(RENDER_QUALITY.performance.nearImageryTiles, 0);
  assert.equal(RENDER_QUALITY.ultraLow.nearImageryTiles, 0);
});
