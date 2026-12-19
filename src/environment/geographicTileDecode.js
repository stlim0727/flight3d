import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import polygonClipping from 'polygon-clipping';
import { tileToWgs84 } from '../geospatial/TileCoordinateSystem.js';
import { extractBuildingLandmarks } from '../geospatial/overtureLandmarks.js';
import { resolveBuildingStyle } from '../geospatial/regionalBuildingStyle.js';
import overviewProperties from '../config/regionalOverviewProperties.json' with { type: 'json' };

const MAJOR_ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const DEFAULT_ROAD_WIDTHS = {
  motorway: 36, trunk: 30, primary: 22, secondary: 16, tertiary: 12,
  residential: 8, living_street: 6, service: 5, unclassified: 7,
};
const ROAD_SURFACE_COLORS = {
  motorway: 0x4b4e51, trunk: 0x525559, primary: 0x585b5f, secondary: 0x5f6266, tertiary: 0x66696d,
};

function ringArea(ring) {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    const [nextX, nextY] = ring[(i + 1) % ring.length];
    area += x * nextY - nextX * y;
  }
  return area;
}

function tilePolygons(feature) {
  const polygons = [];
  for (const ring of feature.loadGeometry()) {
    const points = ring.map(({ x, y }) => [x, y]);
    const area = ringArea(points);
    if (area > 0) polygons.push([points]);
    else if (area < 0 && polygons.length) polygons.at(-1).push(points);
  }
  const extent = feature.extent;
  const tile = [[[0, 0], [extent, 0], [extent, extent], [0, extent], [0, 0]]];
  return polygons.flatMap(polygon => polygon.every(ring =>
    ring.every(([x, y]) => x >= 0 && x <= extent && y >= 0 && y <= extent))
    ? [polygon] : polygonClipping.intersection(polygon, tile));
}

function parsedJson(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

export function decodeBridgeSpan(properties) {
  const flags = [];
  const levels = [];
  const rawFlags = parsedJson(properties.road_flags);
  for (const flag of Array.isArray(rawFlags) ? rawFlags : rawFlags ? [rawFlags] : []) {
    for (const value of flag?.values ?? (flag?.value ? [flag.value] : [])) {
      flags.push({ value, between: flag?.between });
    }
  }
  const rawLevels = parsedJson(properties.level_rules);
  for (const level of Array.isArray(rawLevels) ? rawLevels : rawLevels ? [rawLevels] : []) levels.push(level);
  const flagValues = flags.map(flag => flag.value);
  const levelValues = levels.map(level => level?.value);
  const mixed = [...flags, ...levels].some(rule => rule?.between);
  const bridge = flagValues.includes('is_bridge') || levelValues.some(value => value > 0);
  const tunnel = flagValues.some(value => ['is_tunnel', 'is_covered', 'is_indoor'].includes(value))
    || levelValues.some(value => value < 0);
  const height = Number(properties.height);
  return {
    deck: bridge && !tunnel && !mixed,
    skip: tunnel || mixed || (!bridge && levelValues.some(value => value !== 0)),
    evidenced: Number.isFinite(height) && height > 0,
    height: Number.isFinite(height) && height > 0 ? height : null,
  };
}

export function decodeRoadWidth(properties) {
  const rules = parsedJson(properties.width_rules);
  const first = Array.isArray(rules) ? rules[0] : rules;
  const value = Number(first?.value ?? first?.values?.[0]);
  if (Number.isFinite(value) && value >= 2 && value <= 100) return value;
  return DEFAULT_ROAD_WIDTHS[properties.class] ?? 12;
}

/**
 * Parse a building vector tile into plain structured-cloneable feature records
 * and extracted landmarks. Runs identically in a Web Worker or on the main thread.
 */
export function decodeGeographicBuildingTile({ data, tile, zoom = 14 }) {
  const layer = data ? new VectorTile(new PbfReader(data)).layers.building : null;
  if (!layer?.length) return { features: [], landmarks: [] };
  const features = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3 || feature.properties.is_underground) continue;
    const [west, north, east, south] = feature.bbox();
    const extent = feature.extent;
    const location = tileToWgs84(tile.x + (west + east) / (2 * extent),
      tile.y + (north + south) / (2 * extent), zoom);
    const complete = west > 0 && north > 0 && east < extent && south < extent;
    const polygons = tilePolygons(feature);
    if (!polygons.length) continue;
    features.push({
      id: feature.id,
      properties: feature.properties,
      extent,
      location,
      complete,
      polygons,
    });
  }
  const landmarks = extractBuildingLandmarks(data, tile, zoom, layer);
  return { features, landmarks };
}

/**
 * Parse an overview building vector tile into cell-ranked candidates.
 * Terrain height/land/exclusion checks stay on the main thread.
 */
export function decodeGeographicOverviewTile({ data, tile, overviewZoom = 12, detailZoom = 14 }) {
  const layer = data ? new VectorTile(new PbfReader(data)).layers.building : null;
  if (!layer?.length) return { candidates: [] };
  const detailScale = 2 ** (detailZoom - overviewZoom);
  const candidates = [];
  const cellOrder = new Map();
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3 || feature.properties.is_underground) continue;
    const bbox = feature.bbox();
    const [west, north, east, south] = bbox;
    const extent = feature.extent;
    const x = (west + east) / (2 * extent);
    const y = (north + south) / (2 * extent);
    if (x < 0 || x >= 1 || y < 0 || y >= 1) continue;
    const cell = `${Math.floor(x * 96)}/${Math.floor(y * 96)}`;
    if (!cellOrder.has(cell)) cellOrder.set(cell, cellOrder.size);
    const { latitude, longitude } = tileToWgs84(tile.x + x, tile.y + y, overviewZoom);
    const properties = overviewProperties[feature.id];
    const style = resolveBuildingStyle({
      latitude,
      longitude,
      id: feature.id,
      properties: properties ? { ...properties, ...feature.properties } : feature.properties,
    });
    candidates.push({
      west,
      north,
      east,
      south,
      extent,
      x,
      y,
      cell,
      order: cellOrder.get(cell),
      latitude,
      longitude,
      style,
      detailKey: `${Math.floor((tile.x + x) * detailScale)}/${Math.floor((tile.y + y) * detailScale)}`,
    });
  }
  candidates.sort((a, b) => a.order - b.order || b.style.heightM - a.style.heightM);
  return { candidates };
}

/**
 * Parse a road vector tile into plain major-road segment records.
 * Terrain draping, exclusion, and Three.js mesh construction stay on the main thread.
 */
export function decodeGeographicRoadTile({ data, tile, zoom = 13 }) {
  const layer = data ? new VectorTile(new PbfReader(data)).layers.segment : null;
  if (!layer?.length) return { segments: [] };
  const segments = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    const properties = feature.properties;
    const span = decodeBridgeSpan(properties);
    if (!MAJOR_ROAD_CLASSES.has(properties.class) || span.skip) continue;
    const extent = feature.extent;
    const rings = [];
    for (const ring of feature.loadGeometry()) {
      if (ring.length < 2) continue;
      rings.push(ring.map(({ x, y }) => {
        const { latitude, longitude } = tileToWgs84(tile.x + x / extent, tile.y + y / extent, zoom);
        return [latitude, longitude];
      }));
    }
    if (!rings.length) continue;
    segments.push({
      roadClass: properties.class,
      span,
      width: decodeRoadWidth(properties),
      colorHex: span.deck ? 0x5a5d61 : ROAD_SURFACE_COLORS[properties.class] ?? 0x63666a,
      rings,
    });
  }
  return { segments };
}

export function decodeGeographicTile(payload) {
  switch (payload?.kind) {
    case 'building':
      return decodeGeographicBuildingTile(payload);
    case 'overview':
      return decodeGeographicOverviewTile(payload);
    case 'road':
      return decodeGeographicRoadTile(payload);
    default:
      throw new Error(`Unknown geographic tile decode kind: ${payload?.kind}`);
  }
}
