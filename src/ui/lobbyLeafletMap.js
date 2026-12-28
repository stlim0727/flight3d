// Lazy-loaded Leaflet map controller for the lobby Location Picker modal.
// Ported from hajun3d's location_picker.js: keyless OpenStreetMap tiles with
// dark filter + Esri World Imagery satellite toggle, viewport-culled canvas
// markers, translucent screen-space clustering circles, tap-to-snap, and a
// draggable heading pin. Pure helpers are exported for Node unit tests.

export const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
export const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';

export const BASEMAPS = Object.freeze({
  dark: Object.freeze({
    id: 'dark',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '&copy; OpenStreetMap contributors',
    darkFilter: true,
  }),
  sat: Object.freeze({
    id: 'sat',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: 'Tiles &copy; Esri',
    darkFilter: false,
  }),
});

export const DEFAULT_CENTER = Object.freeze({ latitude: 36.5, longitude: 127.8 });
export const DEFAULT_ZOOM = 5;
export const MAX_MAP_ZOOM = 18;
export const CLUSTER_MAX_ZOOM = 8;

let leafletPromise = null;

/** HTML for the draggable airplane heading pin marker. */
export function pinIconHtml(headingDeg = 0) {
  const h = Number.isFinite(headingDeg) ? Math.round(((headingDeg % 360) + 360) % 360) : 0;
  return `<div class="lp-pin-wrap" style="transform:rotate(${h}deg)"><div class="lp-pin-arrow"></div><div class="lp-pin-core">✈</div></div>`;
}

/** Screen-space diameter (px) for translucent airport clustering circles. */
export function clusterSizePx(count) {
  const safeCount = Math.max(2, Number(count) || 2);
  return Math.min(34, Math.max(20, 15 + Math.round(Math.log2(safeCount) * 3.2)));
}

/** Screen-space clustering cell size (px) matching hajun3d's tuning. */
export function clusterCellPx(zoom) {
  if (zoom <= 4) return 38;
  if (zoom <= 6) return 34;
  return 30;
}

/**
 * Group projected screen-space items into cell buckets.
 * Pure helper so clustering logic can be tested without Leaflet or DOM.
 */
export function clusterViewportPoints(items, zoom, cellOverride = null) {
  const cellPx = Number.isFinite(cellOverride) && cellOverride > 0 ? cellOverride : clusterCellPx(zoom);
  const buckets = new Map();
  for (let i = 0; i < items.length; i += 1) {
    const entry = items[i];
    if (!entry || !Number.isFinite(entry.x) || !Number.isFinite(entry.y)) continue;
    const key = `${Math.floor(entry.x / cellPx)}_${Math.floor(entry.y / cellPx)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { count: 0, latSum: 0, lonSum: 0, places: [] };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    bucket.latSum += entry.latitude;
    bucket.lonSum += entry.longitude;
    bucket.places.push(entry.place);
  }
  return [...buckets.values()].map(bucket => ({
    count: bucket.count,
    latitude: bucket.latSum / bucket.count,
    longitude: bucket.lonSum / bucket.count,
    places: bucket.places,
  }));
}

/**
 * Choose the best place within `snapPx` screen distance of a map tap.
 * Full-scenery airports, points, and landable runways receive priority bonuses.
 */
export function findSnapCandidate(candidates, snapPx) {
  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (!c || !Number.isFinite(c.distancePx) || c.distancePx > snapPx) continue;
    const bonus = c.tier === 'full' && c.landable
      ? 3
      : (c.kind === 'point' ? 2 : (c.landable ? 1 : 0));
    const score = c.distancePx - bonus;
    if (score < bestScore) {
      bestScore = score;
      best = c.place;
    }
  }
  return best;
}

/** Lazy-load Leaflet CSS/JS once from CDN on first map open. */
export function ensureLeaflet(root = globalThis) {
  if (root.L && typeof root.L.map === 'function') return Promise.resolve(root.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    const doc = root.document;
    if (!doc) {
      reject(new Error('document unavailable'));
      return;
    }
    if (!doc.querySelector?.('link[data-lp-leaflet]')) {
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = LEAFLET_CSS;
      link.dataset.lpLeaflet = '1';
      doc.head.appendChild(link);
    }
    const existing = doc.querySelector?.('script[data-lp-leaflet]');
    if (existing) {
      existing.addEventListener('load', () => {
        if (root.L && typeof root.L.map === 'function') resolve(root.L);
        else {
          leafletPromise = null;
          existing.remove?.();
          reject(new Error('Leaflet failed to initialize'));
        }
      }, { once: true });
      existing.addEventListener('error', () => {
        leafletPromise = null;
        existing.remove?.();
        reject(new Error('Leaflet CDN unavailable'));
      }, { once: true });
      return;
    }
    const script = doc.createElement('script');
    script.src = LEAFLET_JS;
    script.async = true;
    script.dataset.lpLeaflet = '1';
    script.onload = () => {
      if (root.L && typeof root.L.map === 'function') resolve(root.L);
      else {
        leafletPromise = null;
        script.remove?.();
        reject(new Error('Leaflet failed to initialize'));
      }
    };
    script.onerror = () => {
      leafletPromise = null;
      script.remove?.();
      reject(new Error('Leaflet CDN unavailable'));
    };
    doc.head.appendChild(script);
  });
  return leafletPromise;
}

/**
 * Create a Leaflet map controller bound to `#lobby-map-canvas`.
 * All callbacks are injected by LobbyScreen so this module stays decoupled
 * from aircraft profiles, search indexes, bookmarks, and i18n dictionaries.
 */
export function createLobbyLeafletMap({
  container,
  fallbackEl = null,
  basemapBtn = null,
  getPlaces = () => [],
  getPlaceProfile = () => ({ landable: false, tier: 'cruise' }),
  getPlaceLabel = place => place?.label ?? place?.name ?? place?.id ?? '',
  getTierLabel = () => '',
  getClusterTitle = count => `${count} places`,
  getBasemapLabel = mode => (mode === 'dark' ? '🛰️ Satellite' : '🗺️ Map'),
  onSelectPlace = () => {},
  onDropPin = () => {},
  onClusterOverflow = () => {},
  onUnhydratedTiles = () => {},
  loadLeaflet = () => ensureLeaflet(globalThis),
  root = globalThis,
} = {}) {
  let map = null;
  let baseLayer = null;
  let markerLayer = null;
  let pinMarker = null;
  let currentBasemap = 'dark';
  let activePlace = null;
  let pendingView = null;
  let initPromise = null;
  let disposed = false;

  const setFallbackVisible = visible => {
    if (!fallbackEl) return;
    fallbackEl.hidden = !visible;
    fallbackEl.classList?.toggle?.('hidden', !visible);
  };

  const syncBasemapButton = () => {
    if (!basemapBtn) return;
    basemapBtn.textContent = getBasemapLabel(currentBasemap);
    basemapBtn.setAttribute?.('aria-pressed', String(currentBasemap === 'sat'));
  };

  const markerStyleFor = (place, profile, isActive) => {
    if (profile.tier === 'full' && profile.landable) {
      return {
        radius: isActive ? 7.5 : 6,
        color: '#38bdf8',
        fillColor: '#fbbf24',
        fillOpacity: 0.95,
        weight: isActive ? 2.5 : 1.75,
      };
    }
    if (profile.landable) {
      return {
        radius: isActive ? 6 : 4.5,
        color: '#e0f2fe',
        fillColor: '#38bdf8',
        fillOpacity: 0.9,
        weight: isActive ? 2 : 1.25,
      };
    }
    if (place.kind === 'point') {
      return {
        radius: isActive ? 6 : 4.8,
        color: '#f59e0b',
        fillColor: '#fbbf24',
        fillOpacity: 0.9,
        weight: 1.5,
      };
    }
    return {
      radius: isActive ? 5 : 3.4,
      color: '#cbd5e1',
      fillColor: '#64748b',
      fillOpacity: 0.72,
      weight: 1,
    };
  };

  function updatePinMarker() {
    const L = root.L;
    if (!map || !L) return;
    if (!activePlace) {
      if (pinMarker) {
        map.removeLayer(pinMarker);
        pinMarker = null;
      }
      return;
    }
    const lat = Number(activePlace.latitude);
    const lon = Number(activePlace.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      if (pinMarker) {
        map.removeLayer(pinMarker);
        pinMarker = null;
      }
      return;
    }
    const heading = Number.isFinite(activePlace.headingDeg) ? activePlace.headingDeg : 0;
    const icon = L.divIcon({
      className: 'lp-pin-div',
      html: pinIconHtml(heading),
      iconSize: [44, 44],
      iconAnchor: [22, 22],
    });
    if (!pinMarker) {
      pinMarker = L.marker([lat, lon], { icon, draggable: true }).addTo(map);
      pinMarker.on('dragend', () => {
        const ll = pinMarker.getLatLng();
        if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) {
          onDropPin(ll.lat, ll.lng);
        }
      });
    } else {
      pinMarker.setLatLng([lat, lon]);
      pinMarker.setIcon(icon);
    }
  }

  function renderMarkers(activeKey = null) {
    const L = root.L;
    if (!map || !L || !markerLayer) return;
    markerLayer.clearLayers();
    const bounds = map.getBounds();
    const zoom = map.getZoom();
    const useClusters = zoom <= CLUSTER_MAX_ZOOM;
    const places = getPlaces() ?? [];
    const showAllSmall = zoom >= 5;
    const unhydratedTileIds = new Set();
    const clusterable = [];

    const drawSingle = place => {
      const profile = getPlaceProfile(place);
      const placeKey = place.kind === 'airport' ? `airport:${place.id}` : `point:${place.id}`;
      const isActive = Boolean(activeKey && placeKey === activeKey);
      const style = markerStyleFor(place, profile, isActive);
      const label = getPlaceLabel(place);
      const tierLabel = getTierLabel(place, profile);
      const tooltip = tierLabel ? `${label} · ${tierLabel}` : label;
      L.circleMarker([place.latitude, place.longitude], style)
        .on('click', event => {
          L.DomEvent?.stopPropagation?.(event);
          onSelectPlace(place);
        })
        .bindTooltip(tooltip)
        .addTo(markerLayer);
      if (place.source === 'global' && !Array.isArray(place.runways) && place.tileId) {
        unhydratedTileIds.add(place.tileId);
      }
    };

    for (let i = 0; i < places.length; i += 1) {
      const place = places[i];
      if (!place || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) continue;
      if (!bounds.contains([place.latitude, place.longitude])) continue;
      const profile = getPlaceProfile(place);
      if (profile.tier === 'full' && profile.landable) {
        drawSingle(place);
        continue;
      }
      if (place.kind === 'point') {
        drawSingle(place);
        continue;
      }
      if (!useClusters) {
        if (showAllSmall || profile.landable) drawSingle(place);
        continue;
      }
      const pt = map.latLngToContainerPoint([place.latitude, place.longitude]);
      clusterable.push({
        x: pt.x,
        y: pt.y,
        latitude: place.latitude,
        longitude: place.longitude,
        place,
      });
    }

    if (useClusters && clusterable.length) {
      const clusters = clusterViewportPoints(clusterable, zoom);
      for (let i = 0; i < clusters.length; i += 1) {
        const bucket = clusters[i];
        if (bucket.count === 1) {
          drawSingle(bucket.places[0]);
          continue;
        }
        const size = clusterSizePx(bucket.count);
        const icon = L.divIcon({
          className: 'lp-cluster-div',
          html: `<div class="lp-cluster-circle" style="width:${size}px;height:${size}px">${bucket.count}</div>`,
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2],
        });
        L.marker([bucket.latitude, bucket.longitude], { icon })
          .on('click', event => {
            L.DomEvent?.stopPropagation?.(event);
            const nextZoom = Math.min(10, zoom + 2);
            if (nextZoom <= zoom) {
              onClusterOverflow(bucket.places);
            } else {
              map.setView([bucket.latitude, bucket.longitude], nextZoom, { animate: true });
            }
          })
          .bindTooltip(getClusterTitle(bucket.count))
          .addTo(markerLayer);
      }
    }

    if (zoom >= 4 && unhydratedTileIds.size) {
      onUnhydratedTiles(unhydratedTileIds);
    }
  }

  let tileLoadedCount = 0;
  let tileErrorCount = 0;
  function applyBasemap(mode) {
    const L = root.L;
    currentBasemap = BASEMAPS[mode] ? mode : 'dark';
    const def = BASEMAPS[currentBasemap];
    tileLoadedCount = 0;
    tileErrorCount = 0;
    if (map && L) {
      if (baseLayer) map.removeLayer(baseLayer);
      baseLayer = L.tileLayer(def.url, {
        attribution: def.attr,
        maxZoom: MAX_MAP_ZOOM,
      });
      const layer = baseLayer;
      layer.on?.('tileload', () => {
        if (layer !== baseLayer) return;
        tileLoadedCount += 1;
        setFallbackVisible(false);
      });
      layer.on?.('tileerror', () => {
        if (layer !== baseLayer) return;
        tileErrorCount += 1;
        if (tileLoadedCount === 0 && tileErrorCount >= 1) {
          setFallbackVisible(true);
        }
      });
      baseLayer.addTo(map);
    }
    container?.classList?.toggle?.('lp-dark-tiles', Boolean(def.darkFilter));
    syncBasemapButton();
  }

  function toggleBasemap() {
    applyBasemap(currentBasemap === 'dark' ? 'sat' : 'dark');
  }

  function setView(focus, zoom = DEFAULT_ZOOM, { animate = false } = {}) {
    const lat = Number.isFinite(focus?.latitude) ? focus.latitude : DEFAULT_CENTER.latitude;
    const lon = Number.isFinite(focus?.longitude) ? focus.longitude : DEFAULT_CENTER.longitude;
    const z = Number.isFinite(zoom) ? Math.max(2, Math.min(MAX_MAP_ZOOM, Math.round(zoom))) : DEFAULT_ZOOM;
    pendingView = { latitude: lat, longitude: lon, zoom: z };
    if (map) {
      map.setView([lat, lon], z, { animate });
    }
  }

  function setActivePlace(place, { pan = false, zoom = null } = {}) {
    activePlace = place && Number.isFinite(place.latitude) && Number.isFinite(place.longitude) ? place : null;
    if (activePlace && pan) {
      const targetZoom = Number.isFinite(zoom)
        ? zoom
        : (activePlace.kind === 'airport' ? 9 : 8);
      setView(activePlace, Math.max(map?.getZoom?.() ?? targetZoom, Math.min(targetZoom, 10)), { animate: Boolean(map) });
    }
    updatePinMarker();
  }

  function resetView() {
    const center = activePlace ?? DEFAULT_CENTER;
    setView(center, 2, { animate: true });
  }

  function zoomIn() {
    if (map) map.zoomIn();
  }

  function zoomOut() {
    if (map) map.zoomOut();
  }

  function invalidateSize() {
    if (!map) return;
    setTimeout(() => {
      if (!disposed && map) {
        map.invalidateSize();
        renderMarkers();
      }
    }, 60);
  }

  async function ensureInitialized() {
    if (disposed || !container) return null;
    if (map) {
      invalidateSize();
      return map;
    }
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const L = await loadLeaflet();
        if (disposed) return null;
        setFallbackVisible(false);
        const start = pendingView ?? {
          latitude: activePlace?.latitude ?? DEFAULT_CENTER.latitude,
          longitude: activePlace?.longitude ?? DEFAULT_CENTER.longitude,
          zoom: DEFAULT_ZOOM,
        };
        map = L.map(container, {
          zoomControl: true,
          worldCopyJump: true,
          preferCanvas: true,
          minZoom: 2,
          maxZoom: MAX_MAP_ZOOM,
        }).setView([start.latitude, start.longitude], start.zoom);

        applyBasemap(currentBasemap);
        markerLayer = L.layerGroup().addTo(map);
        renderMarkers();
        updatePinMarker();

        map.on('moveend zoomend', () => renderMarkers());
        map.on('click', event => {
          const places = getPlaces() ?? [];
          if (event?.containerPoint && places.length) {
            const snapPx = L.Browser?.mobile ? 15 : 12;
            const showSmall = map.getZoom() >= 5;
            const candidates = [];
            for (let i = 0; i < places.length; i += 1) {
              const p = places[i];
              if (!p || !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)) continue;
              const profile = getPlaceProfile(p);
              if (p.kind === 'airport' && !profile.landable && !showSmall) continue;
              const distancePx = map.latLngToContainerPoint([p.latitude, p.longitude]).distanceTo(event.containerPoint);
              candidates.push({
                place: p,
                distancePx,
                kind: p.kind,
                landable: profile.landable,
                tier: profile.tier,
              });
            }
            const snapped = findSnapCandidate(candidates, snapPx);
            if (snapped) {
              onSelectPlace(snapped);
              return;
            }
          }
          const ll = event?.latlng;
          if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) {
            onDropPin(ll.lat, ll.lng);
          }
        });

        setTimeout(() => {
          if (!disposed && map) map.invalidateSize();
        }, 120);
        return map;
      } catch {
        setFallbackVisible(true);
        return null;
      } finally {
        initPromise = null;
      }
    })();
    return initPromise;
  }

  basemapBtn?.addEventListener?.('click', toggleBasemap);
  syncBasemapButton();

  return {
    ensureInitialized,
    renderMarkers,
    setView,
    setActivePlace,
    resetView,
    zoomIn,
    zoomOut,
    toggleBasemap,
    invalidateSize,
    isReady: () => Boolean(map),
    getBasemap: () => currentBasemap,
    dispose: () => {
      disposed = true;
      basemapBtn?.removeEventListener?.('click', toggleBasemap);
      if (map) {
        map.remove();
        map = null;
        baseLayer = null;
        markerLayer = null;
        pinMarker = null;
      }
    },
  };
}
