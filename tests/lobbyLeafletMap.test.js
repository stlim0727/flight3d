import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASEMAPS,
  clusterCellPx,
  clusterSizePx,
  clusterViewportPoints,
  createLobbyLeafletMap,
  findSnapCandidate,
  pinIconHtml,
} from '../src/ui/lobbyLeafletMap.js';

test('pinIconHtml normalizes heading and renders hajun3d pin markup', () => {
  const html = pinIconHtml(450);
  assert.match(html, /lp-pin-wrap/);
  assert.match(html, /rotate\(90deg\)/);
  assert.match(html, /lp-pin-arrow/);
  assert.match(html, /lp-pin-core/);
  assert.match(pinIconHtml(-45), /rotate\(315deg\)/);
});

test('clusterSizePx and clusterCellPx match hajun3d tuning bounds', () => {
  assert.equal(clusterCellPx(3), 38);
  assert.equal(clusterCellPx(6), 34);
  assert.equal(clusterCellPx(8), 30);
  assert.ok(clusterSizePx(2) >= 20 && clusterSizePx(2) <= 34);
  assert.ok(clusterSizePx(500) <= 34);
  assert.ok(clusterSizePx(20) > clusterSizePx(2));
});

test('clusterViewportPoints groups nearby projected coordinates and separates distant ones', () => {
  const clusters = clusterViewportPoints([
    { x: 10, y: 10, latitude: 37.4, longitude: 126.4, place: { id: 'RKSI' } },
    { x: 20, y: 15, latitude: 37.6, longitude: 126.8, place: { id: 'RKSS' } },
    { x: 250, y: 200, latitude: 40.6, longitude: -73.8, place: { id: 'KJFK' } },
  ], 5);
  assert.equal(clusters.length, 2);
  const dense = clusters.find(c => c.count === 2);
  const distant = clusters.find(c => c.count === 1);
  assert.ok(dense);
  assert.ok(distant);
  assert.deepEqual(dense.places.map(p => p.id), ['RKSI', 'RKSS']);
  assert.equal(distant.places[0].id, 'KJFK');
});

test('findSnapCandidate respects snap radius and prioritizes full scenery over points and cruise-only', () => {
  const candidates = [
    { place: { id: 'cruise' }, distancePx: 5, kind: 'airport', landable: false, tier: 'cruise' },
    { place: { id: 'full' }, distancePx: 7, kind: 'airport', landable: true, tier: 'full' },
    { place: { id: 'too-far' }, distancePx: 25, kind: 'airport', landable: true, tier: 'full' },
  ];
  assert.equal(findSnapCandidate(candidates, 12)?.id, 'full');
  assert.equal(findSnapCandidate(candidates, 4), null);
});

test('BASEMAPS exposes dark OSM tiles and Esri satellite imagery', () => {
  assert.equal(BASEMAPS.dark.darkFilter, true);
  assert.match(BASEMAPS.dark.url, /tile\.openstreetmap\.org/);
  assert.equal(BASEMAPS.sat.darkFilter, false);
  assert.match(BASEMAPS.sat.url, /World_Imagery/);
});

test('createLobbyLeafletMap defers Leaflet init, toggles basemap, and shows fallback on error', async () => {
  const classes = new Set();
  const container = {
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) classes.add(name);
        else classes.delete(name);
      },
    },
  };
  const fallbackEl = { hidden: true, classList: { toggle() {} } };
  const basemapBtn = {
    textContent: '',
    attrs: new Map(),
    listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    removeEventListener() {},
    setAttribute(k, v) { this.attrs.set(k, v); },
  };

  let loadCalls = 0;
  const controller = createLobbyLeafletMap({
    container,
    fallbackEl,
    basemapBtn,
    loadLeaflet: async () => {
      loadCalls += 1;
      throw new Error('offline');
    },
  });

  assert.equal(loadCalls, 0, 'Leaflet must not load until initialized');
  assert.equal(controller.getBasemap(), 'dark');

  const result = await controller.ensureInitialized();
  assert.equal(result, null);
  assert.equal(loadCalls, 1);
  assert.equal(fallbackEl.hidden, false, 'fallback message shows when Leaflet CDN fails');

  basemapBtn.listeners.click();
  assert.equal(controller.getBasemap(), 'sat');
  assert.equal(classes.has('lp-dark-tiles'), false);
  assert.equal(basemapBtn.attrs.get('aria-pressed'), 'true');
});
