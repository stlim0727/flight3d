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

test('createLobbyLeafletMap removes pin when cleared, stops marker click propagation, and surfaces tile errors', async () => {
  const removedLayers = [];
  const stoppedEvents = [];
  const tileHandlers = new Map();
  let mapClickHandler = null;
  let markerClickHandler = null;
  let pinInstance = null;

  const mockMap = {
    setView() { return this; },
    on(type, fn) {
      if (type === 'click') mapClickHandler = fn;
    },
    removeLayer(layer) { removedLayers.push(layer); },
    getBounds() { return { contains: () => true }; },
    getZoom() { return 10; },
    latLngToContainerPoint: () => ({ x: 100, y: 100, distanceTo: () => 0 }),
    invalidateSize() {},
    remove() {},
  };
  const mockL = {
    Browser: { mobile: false },
    DomEvent: { stopPropagation(ev) { stoppedEvents.push(ev); } },
    map: () => mockMap,
    tileLayer: () => {
      const layer = {
        on(type, fn) { tileHandlers.set(type, fn); return this; },
        addTo() { return this; },
      };
      return layer;
    },
    layerGroup: () => ({ clearLayers() {}, addTo() { return this; } }),
    divIcon: opts => opts,
    marker: () => {
      const m = {
        on() { return this; },
        addTo() { return this; },
        setLatLng() {},
        setIcon() {},
        getLatLng: () => ({ lat: 37.5, lng: 126.5 }),
      };
      pinInstance = m;
      return m;
    },
    circleMarker: () => ({
      on(type, fn) {
        if (type === 'click') markerClickHandler = fn;
        return this;
      },
      bindTooltip() { return this; },
      addTo() { return this; },
    }),
  };

  const fallbackEl = { hidden: true, classList: { toggle() {} } };
  const selected = [];
  const controller = createLobbyLeafletMap({
    container: { classList: { toggle() {} } },
    fallbackEl,
    getPlaces: () => [{ id: 'RKSI', kind: 'airport', latitude: 37.4691, longitude: 126.451 }],
    getPlaceProfile: () => ({ landable: true, tier: 'full' }),
    onSelectPlace: place => selected.push(place.id),
    loadLeaflet: async () => mockL,
    root: { L: mockL },
  });

  await controller.ensureInitialized();
  controller.setActivePlace({ id: 'RKSI', kind: 'airport', latitude: 37.4691, longitude: 126.451 });
  assert.ok(pinInstance, 'pin marker should be created for active place');

  controller.setActivePlace(null);
  assert.ok(removedLayers.includes(pinInstance), 'pin marker must be removed when active place is cleared');

  const markerEvent = { tag: 'marker-click' };
  assert.ok(markerClickHandler, 'circle marker click handler should be registered');
  markerClickHandler(markerEvent);
  assert.deepEqual(stoppedEvents, [markerEvent], 'marker click must stop propagation before map snap handler');
  assert.deepEqual(selected, ['RKSI']);
  assert.equal(typeof mapClickHandler, 'function');

  tileHandlers.get('tileerror')?.();
  assert.equal(fallbackEl.hidden, false, 'tile errors with zero loaded tiles should show fallback');
  tileHandlers.get('tileload')?.();
  assert.equal(fallbackEl.hidden, true, 'subsequent tile load should hide fallback');

  controller.dispose();
});
