import * as THREE from 'three';
import { nightLightLevel } from './AirportNightLighting.js';
import { cityRoofAtlasRgb, cityWallFacadeUvShader, createCityFacadeAtlas } from './CityBuildingAssets.js';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { PMTiles } from 'pmtiles';
import polygonClipping from 'polygon-clipping';
import { localToWgs84, tileToWgs84, wgs84ToLocal, wgs84ToTile } from '../geospatial/TileCoordinateSystem.js';
import { projectToLocal, INCHEON_PATCH } from '../geospatial/incheon.js';
import { JEJU_ORIGIN } from '../geospatial/CorridorCoordinateSystem.js';
import { pointInRing, segmentDistance } from '../geospatial/incheonDressing.js';
import { extractBuildingLandmarks } from '../geospatial/overtureLandmarks.js';
import { buildingArchiveUrl } from '../geospatial/buildingArchive.js';
import { resolveBuildingStyle } from '../geospatial/regionalBuildingStyle.js';
import { buildGeographicPitchedRoof, intersectsPitchedRoof } from './geographicPitchedRoof.js';
import { isGeographicLand } from './geographicLand.js';
import overviewProperties from '../config/regionalOverviewProperties.json' with { type: 'json' };
import luklaGrid from '../config/luklaTerrainGrid.json' with { type: 'json' };
import { setMapAttributionSource } from '../ui/mapAttribution.js';

const neighbors = [[0, 0], [0, -1], [-1, 0], [1, 0], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];
const zoom = 14;
const overviewZoom = 12;
const collisionCellSize = 128;
const source = new PMTiles(buildingArchiveUrl);
const roofAtlasColor = new THREE.Color().setRGB(...cityRoofAtlasRgb.map(value => value / 255), THREE.SRGBColorSpace);
const silhouetteColor = new THREE.Color(0xa99f94);
const white = new THREE.Color(0xffffff);

// Material and map albedo multiply vertex colors in linear space. Preserve
// atlas detail while giving the plain roof membrane the selected map color.
function roofTint(roofColor, albedo) {
  const color = new THREE.Color(roofColor);
  return color.setRGB(color.r / albedo.r, color.g / albedo.g, color.b / albedo.b);
}

function lightTexture(size, sample, alphaOnly = false) {
  const bytes = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const value = Math.round(sample(x, y) * 255);
      const channel = alphaOnly ? 255 : value;
      bytes.set([channel, channel, channel, value], (y * size + x) * 4);
    }
  }
  const texture = new THREE.DataTexture(bytes, size, size);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function cityGlowTexture() {
  return lightTexture(16, (x, y) => Math.max(0, 1 - Math.hypot(x - 7.5, y - 7.5) / 7.5), true);
}

const fract = value => value - Math.floor(value);
const roofAtlasUv = (x, z) => [
  (1 + 0.02 + fract(x / 24) * 0.96) / 2,
  (1 + 0.02 + fract(z / 24) * 0.96) / 2,
];

const OVERVIEW_UPDATE_INTERVAL_S = 1 / 15;
const OVERVIEW_NEAR_DIST_SQ = 800 * 800;
const OVERVIEW_FAR_DIST_SQ = 2200 * 2200;

function groupOverviewByDetailKey(detailKeys) {
  const buckets = new Map();
  for (let i = 0; i < detailKeys.length; i++) {
    const key = detailKeys[i];
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(i);
  }
  return [...buckets.entries()].map(([key, indices]) => ({ key, indices: Int32Array.from(indices) }));
}

function buildOverviewTile(data, tile, project, terrain, exclude) {
  const layer = new VectorTile(new PbfReader(data)).layers.building;
  const occupied = new Set();
  const positions = [];
  const detailKeys = [];
  const footprintOffsets = [];
  // Proxies tall enough to be the major tier, whose detail mesh has no range limit.
  const majorProxies = [];
  const boxes = [];
  const detailScale = 2 ** (zoom - overviewZoom);
  // One proxy per cell. Offer the tallest feature first, so a tower is not
  // replaced by a low podium that happens to come first in the tile.
  const candidates = [];
  const cellOrder = new Map();
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3 || feature.properties.is_underground) continue;
    const bbox = feature.bbox();
    const [west, north, east, south] = bbox;
    const x = (west + east) / (2 * feature.extent);
    const y = (north + south) / (2 * feature.extent);
    if (x < 0 || x >= 1 || y < 0 || y >= 1) continue;
    const cell = `${Math.floor(x * 96)}/${Math.floor(y * 96)}`;
    if (!cellOrder.has(cell)) cellOrder.set(cell, cellOrder.size);
    const { latitude, longitude } = tileToWgs84(tile.x + x, tile.y + y, overviewZoom);
    const properties = overviewProperties[feature.id];
    const style = resolveBuildingStyle({ latitude, longitude, id: feature.id,
      properties: properties ? { ...properties, ...feature.properties } : feature.properties });
    candidates.push({ feature, bbox, x, y, cell, latitude, longitude, style });
  }
  candidates.sort((a, b) => cellOrder.get(a.cell) - cellOrder.get(b.cell) || b.style.heightM - a.style.heightM);
  for (const { feature, bbox: [west, north, east, south], x, y, cell, latitude, longitude, style } of candidates) {
    if (occupied.has(cell)) continue;
    const [localX, localZ] = project(latitude, longitude);
    if (Number.isFinite(terrain.size) && Math.max(Math.abs(localX), Math.abs(localZ)) > terrain.size / 2) continue;
    const height = terrain.getHeight(localX, localZ);
    // At this scale a mapped footprint still contributes light where the flight surface
    // lacks local terrain. Its source coordinates remain the anchor.
    occupied.add(cell);
    positions.push(localX, (Number.isFinite(height) ? height : 0) + 30, localZ);
    detailKeys.push(`${Math.floor((tile.x + x) * detailScale)}/${Math.floor((tile.y + y) * detailScale)}`);

    footprintOffsets.push(-1);
    majorProxies.push(0);
    if (!isGeographicLand(terrain, localX, localZ, height)) continue;
    const { latitude: nwLat, longitude: nwLon } = tileToWgs84(
      tile.x + west / feature.extent, tile.y + north / feature.extent, overviewZoom,
    );
    const { latitude: seLat, longitude: seLon } = tileToWgs84(
      tile.x + east / feature.extent, tile.y + south / feature.extent, overviewZoom,
    );
    const [x0, z0] = project(nwLat, nwLon);
    const [x1, z1] = project(seLat, seLon);
    const width = Math.min(180, Math.abs(x1 - x0) * 0.75);
    const depth = Math.min(180, Math.abs(z1 - z0) * 0.75);
    if (width * depth < 65) continue;
    const corners = [
      { x: localX - width / 2, y: localZ - depth / 2 },
      { x: localX - width / 2, y: localZ + depth / 2 },
      { x: localX + width / 2, y: localZ - depth / 2 },
      { x: localX + width / 2, y: localZ + depth / 2 },
    ];
    if (exclude(localX, localZ, corners)) continue;
    const base = Math.min(height, ...corners.map(point => terrain.getHeight(point.x, point.y)));
    if (!Number.isFinite(base)) continue;
    footprintOffsets[footprintOffsets.length - 1] = boxes.length;
    majorProxies[majorProxies.length - 1] = Number(style.heightM >= BUILDING_DETAIL_TIERS[0].minHeight);
    boxes.push({ x: localX, z: localZ, base, width, depth, top: height + style.heightM, roofColor: style.roofColor });
  }
  if (!positions.length) return null;
  const lights = new THREE.BufferGeometry();
  lights.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  lights.setAttribute('color', new THREE.BufferAttribute(new Float32Array(detailKeys.length * 4).fill(1), 4));
  lights.attributes.color.setUsage(THREE.DynamicDrawUsage);
  return {
    lights,
    silhouettes: buildSilhouettes(boxes),
    detailKeys,
    detailGroups: groupOverviewByDetailKey(detailKeys),
    footprintOffsets,
    majorProxies,
  };
}

const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
const boxVertexCount = boxGeometry.attributes.position.count;

function buildSilhouettes(boxes) {
  if (!boxes.length) return null;
  const positions = [];
  const normals = [];
  const indices = [];
  const colors = new Float32Array(boxes.length * boxVertexCount * 4).fill(1);
  const { position, normal } = boxGeometry.attributes;
  for (const [i, { x, z, base, width, depth, top, roofColor }] of boxes.entries()) {
    const mid = (base + top) / 2;
    const tint = roofColor && roofTint(roofColor, silhouetteColor);
    for (let v = 0; v < boxVertexCount; v++) {
      positions.push(x + width * position.getX(v), mid + (top - base) * position.getY(v), z + depth * position.getZ(v));
      normals.push(normal.getX(v), normal.getY(v), normal.getZ(v));
      if (tint && normal.getY(v) === 1) tint.toArray(colors, (i * boxVertexCount + v) * 4);
    }
    for (const index of boxGeometry.index.array) indices.push(i * boxVertexCount + index);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4));
  geometry.attributes.color.setUsage(THREE.DynamicDrawUsage);
  return geometry;
}

export const BUILDING_DETAIL_TIERS = Object.freeze([
  Object.freeze({
    name: 'major',
    minHeight: 25,
    minArea: 1200,
    maxAgl: 3500,
    fadeStartAgl: 3500,
    prefetchAgl: 3500,
    maxDistance: Infinity,
  }),
  Object.freeze({
    name: 'medium',
    minHeight: 12,
    minArea: 250,
    maxAgl: 1500,
    fadeStartAgl: 1200,
    prefetchAgl: 1600,
    maxDistance: 2200,
  }),
  Object.freeze({
    name: 'minor',
    minHeight: 0,
    minArea: 3,
    maxAgl: 600,
    fadeStartAgl: 450,
    prefetchAgl: 650,
    maxDistance: 900,
  }),
]);

export function classifyBuildingTier(height, area) {
  if (height >= BUILDING_DETAIL_TIERS[0].minHeight || area >= BUILDING_DETAIL_TIERS[0].minArea) return 0;
  if (height >= BUILDING_DETAIL_TIERS[1].minHeight || area >= BUILDING_DETAIL_TIERS[1].minArea) return 1;
  return 2;
}

export function maxBuildingTierForAgl(agl) {
  if (!Number.isFinite(agl)) return 2;
  if (agl >= BUILDING_DETAIL_TIERS[0].prefetchAgl) return -1;
  if (agl < BUILDING_DETAIL_TIERS[2].prefetchAgl) return 2;
  if (agl < BUILDING_DETAIL_TIERS[1].prefetchAgl) return 1;
  return 0;
}

export function geographicBuildingHeight({ height, num_floors: floors }) {
  if (Number.isFinite(height) && height > 0 && height <= 1500) return height;
  if (Number.isFinite(floors) && floors > 0 && floors <= 300) return floors * 3.2;
  return 9;
}

function matchesBuildingOverride(override, feature, latitude, longitude) {
  if (override.overtureId && override.overtureId !== String(feature.id ?? '')) return false;
  if (override.nameContains) {
    const name = String(feature.properties?.name ?? feature.properties?.name_en ?? '');
    if (!name.toLowerCase().includes(String(override.nameContains).toLowerCase())) return false;
  }
  const bounds = override.bounds;
  if (!bounds) return true;
  return Number.isFinite(bounds.west) && Number.isFinite(bounds.east)
    && Number.isFinite(bounds.south) && Number.isFinite(bounds.north)
    && longitude >= bounds.west && longitude <= bounds.east
    && latitude >= bounds.south && latitude <= bounds.north;
}

function findBuildingOverride(overrides, feature, center, tile) {
  if (!overrides?.length) return null;
  const { latitude, longitude } = tileToWgs84(tile.x + center.x / feature.extent, tile.y + center.y / feature.extent, zoom);
  return overrides.find(override => matchesBuildingOverride(override, feature, latitude, longitude)) ?? null;
}

function ringArea(ring) {
  return ring.reduce((area, [x, y], i) => {
    const [nextX, nextY] = ring[(i + 1) % ring.length];
    return area + x * nextY - nextX * y;
  }, 0);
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

function createGeometryBucket() {
  return { positions: [], facadeUvs: [], facadeMetric: [], tint: [], count: 0 };
}

// A valid floor tag sets the spacing when it gives a plausible storey; other
// buildings keep their profile's untagged floor height.
export function facadeFloorHeight({ floors, facade }, wallM) {
  const tagged = floors ? wallM / floors : NaN;
  return tagged >= 2 && tagged <= 6 ? tagged : facade.floorM;
}

function ringStarts(ring) {
  const starts = [0];
  for (let j = 1; j < ring.length; j++) starts.push(starts[j - 1] + ring[j - 1].distanceTo(ring[j]));
  return starts;
}

function finalizeGeometryBucket(bucket) {
  if (!bucket.positions.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(bucket.positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.facadeUvs, 2));
  geometry.setAttribute('cityFacadeMetric', new THREE.Float32BufferAttribute(bucket.facadeMetric, 2));
  const colors = bucket.tint.length === bucket.positions.length
    ? bucket.tint : new Array(bucket.positions.length).fill(1);
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function buildBuildingBuckets(data, tile, project, terrain, exclude = () => false, colliders = null,
  overrides = [], { minTier = 0, maxTier = 2, splitByTier = false, buildingLayer = null } = {}) {
  const layer = buildingLayer ?? new VectorTile(new PbfReader(data)).layers.building;
  if (!layer?.length) return null;
  const buckets = splitByTier
    ? BUILDING_DETAIL_TIERS.map(() => createGeometryBucket())
    : [createGeometryBucket()];
  const tileCenterLat = tileToWgs84(tile.x + 0.5, tile.y + 0.5, zoom).latitude;
  const tileMeters = (40075016.686 * Math.cos(tileCenterLat * Math.PI / 180)) / (2 ** zoom);
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3 || feature.properties.is_underground) continue;
    // Use the whole source feature before our tile clipping or multipolygon split.
    const [west, north, east, south] = feature.bbox();
    const location = tileToWgs84(tile.x + (west + east) / (2 * feature.extent),
      tile.y + (north + south) / (2 * feature.extent), zoom);
    const complete = west > 0 && north > 0 && east < feature.extent && south < feature.extent;
    for (const polygon of tilePolygons(feature)) {
      const outerTileRing = polygon[0]?.slice(0, -1) ?? [];
      if (outerTileRing.length < 3) continue;
      let tileCenterX = 0;
      let tileCenterY = 0;
      for (const [x, y] of outerTileRing) {
        tileCenterX += x;
        tileCenterY += y;
      }
      const tileCenter = { x: tileCenterX / outerTileRing.length, y: tileCenterY / outerTileRing.length };
      const rings = polygon.map(ring => ring.slice(0, -1).map(([x, y]) => {
        const { latitude, longitude } = tileToWgs84(tile.x + x / feature.extent, tile.y + y / feature.extent, zoom);
        const [localX, localZ] = project(latitude, longitude);
        return new THREE.Vector2(localX, localZ);
      }));
      const [outer, ...holes] = rings;
      const footprintAreaM2 = Math.abs(THREE.ShapeUtils.area(outer));
      if (outer.length < 3 || footprintAreaM2 < 3) continue;
      const center = outer.reduce((sum, point) => sum.add(point), new THREE.Vector2()).divideScalar(outer.length);
      const override = findBuildingOverride(overrides, feature, tileCenter, tile);
      if (override?.collision === 'suppress') continue;
      if (exclude(center.x, center.y, outer)
        || (Number.isFinite(terrain.size) && Math.max(Math.abs(center.x), Math.abs(center.y)) > terrain.size / 2)) continue;
      const samples = outer.map(point => terrain.getHeight(point.x, point.y));
      const low = Math.min(...samples);
      const high = Math.max(...samples);
      if (!Number.isFinite(low) || !isGeographicLand(terrain, center.x, center.y, high)) continue;
      const style = resolveBuildingStyle({ ...location, id: feature.id, properties: feature.properties, footprintAreaM2 });
      const tier = classifyBuildingTier(style.heightM, footprintAreaM2);
      if (tier < minTier || tier > maxTier) continue;
      const roof = high + style.heightM;
      const pitchedRoof = complete && !holes.length
        ? buildGeographicPitchedRoof(style.roofShape, outer, roof, style.heightM) : null;
      const eave = pitchedRoof?.eave ?? roof;
      const bucket = splitByTier ? buckets[tier] : buckets[0];
      bucket.count++;
      const { positions, facadeUvs, facadeMetric, tint } = bucket;
      const overrideColor = override?.material?.baseColor ? new THREE.Color(override.material.baseColor) : null;
      const wallColor = overrideColor ?? white;
      const roofColor = overrideColor ?? (style.roofColor ? roofTint(style.roofColor, roofAtlasColor) : white);
      const facadeTile = Math.floor(Math.abs(center.x) / 83 + Math.abs(center.y) / 47) % 3;
      const facadeUv = [(facadeTile % 2 + 0.5) / 2, (Math.floor(facadeTile / 2) + 0.5) / 2];
      // Window bays along each ring's perimeter, so the spacing is the same at
      // any wall heading. Floors count up from the highest ground point so they
      // stay level on a slope.
      const { bayM } = style.facade;
      const floorM = facadeFloorHeight(style, eave - high);
      const perimeters = rings.map(ringStarts);
      const facadeUnits = (ringIndex, j, x, y, z) => {
        const ring = rings[ringIndex];
        const a = ring[j];
        const b = ring[(j + 1) % ring.length];
        const length = a.distanceTo(b) || 1;
        const along = ((x - a.x) * (b.x - a.x) + (z - a.y) * (b.y - a.y)) / length;
        return [(perimeters[ringIndex][j] + along) / bayM, (y - high) / floorM];
      };
      if (pitchedRoof) {
        for (const faces of [pitchedRoof.slopes, pitchedRoof.ends]) {
          const isRoof = faces === pitchedRoof.slopes;
          const color = isRoof ? roofColor : wallColor;
          for (const [f, { a, b, c }] of faces.entries()) {
            for (const { x, y, z } of [a, b, c]) {
              positions.push(x, y, z);
              facadeUvs.push(...(isRoof ? roofAtlasUv(x, z) : facadeUv));
              facadeMetric.push(...(isRoof ? [0, 0] : facadeUnits(0, pitchedRoof.endEdges[f], x, y, z)));
              tint.push(color.r, color.g, color.b);
            }
          }
        }
      } else {
        const roofTriangles = THREE.ShapeUtils.triangulateShape(outer, holes);
        if (!roofTriangles.length) continue;
        const points = rings.flat();
        for (const triangle of roofTriangles) {
          for (const index of triangle.toReversed()) {
            const point = points[index];
            positions.push(point.x, roof, point.y);
            facadeUvs.push(...roofAtlasUv(point.x, point.y));
            facadeMetric.push(0, 0);
            tint.push(roofColor.r, roofColor.g, roofColor.b);
          }
        }
      }
      if (colliders) colliders.push({ rings: rings.map(ring => ring.map(({ x, y }) => [x, y])), low, roof, pitchedRoof });
      for (const [r, ring] of rings.entries()) {
        for (let j = 0; j < ring.length; j++) {
          const a = ring[j];
          const b = ring[(j + 1) % ring.length];
          const wall = [a.x, low, a.y, b.x, low, b.y, a.x, eave, a.y,
            b.x, low, b.y, b.x, eave, b.y, a.x, eave, a.y];
          positions.push(...wall);
          facadeUvs.push(...facadeUv, ...facadeUv, ...facadeUv,
            ...facadeUv, ...facadeUv, ...facadeUv);
          for (let v = 0; v < 18; v += 3) facadeMetric.push(...facadeUnits(r, j, wall[v], wall[v + 1], wall[v + 2]));
          for (let v = 0; v < 6; v++) tint.push(wallColor.r, wallColor.g, wallColor.b);
        }
      }
    }
  }
  return buckets;
}

export function buildGeographicBuildingTiers(data, tile, project, terrain, exclude = () => false, colliders = null,
  overrides = [], options = {}) {
  const buckets = buildBuildingBuckets(data, tile, project, terrain, exclude, colliders, overrides, {
    ...options,
    splitByTier: true,
  });
  if (!buckets) return { geometries: BUILDING_DETAIL_TIERS.map(() => null), counts: BUILDING_DETAIL_TIERS.map(() => 0) };
  return {
    geometries: buckets.map(finalizeGeometryBucket),
    counts: buckets.map(bucket => bucket.count),
  };
}

export function buildGeographicBuildingTile(data, tile, project, terrain, exclude = () => false, colliders = null,
  overrides = []) {
  const buckets = buildBuildingBuckets(data, tile, project, terrain, exclude, colliders, overrides, {
    minTier: 0,
    maxTier: BUILDING_DETAIL_TIERS.length - 1,
    splitByTier: false,
  });
  return buckets ? finalizeGeometryBucket(buckets[0]) : null;
}

function* collisionCells(minX, minZ, maxX, maxZ) {
  for (let x = Math.floor(minX / collisionCellSize); x <= Math.floor(maxX / collisionCellSize); x++) {
    for (let z = Math.floor(minZ / collisionCellSize); z <= Math.floor(maxZ / collisionCellSize); z++) {
      yield `${x}/${z}`;
    }
  }
}

function addCollidersToIndex(cells, colliders) {
  for (const collider of colliders) {
    const [outer] = collider.rings;
    const xs = outer.map(point => point[0]);
    const zs = outer.map(point => point[1]);
    for (const key of collisionCells(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs))) {
      const cell = cells.get(key) ?? [];
      if (!cells.has(key)) cells.set(key, cell);
      cell.push(collider);
    }
  }
  return cells;
}

function indexColliders(colliders) {
  return addCollidersToIndex(new Map(), colliders);
}

function hasVisibleDetail(entry) {
  if (!entry) return false;
  if (entry.tiers) return entry.tiers.some(mesh => mesh?.visible);
  return Boolean(entry.mesh?.visible);
}

function disposeTileEntry(entry) {
  if (entry.tiers) {
    for (const mesh of entry.tiers) {
      mesh?.removeFromParent();
      mesh?.geometry.dispose();
    }
  } else if (entry.mesh) {
    entry.mesh.removeFromParent();
    entry.mesh.geometry.dispose();
  }
  entry.rawData = null;
}

function intersectsBuilding(probe, { rings, low, roof, pitchedRoof }) {
  const { pos, radius } = probe;
  if (pos.y - radius > roof || pos.y + radius < low) return false;
  if (pitchedRoof && pos.y + radius >= pitchedRoof.eave && intersectsPitchedRoof(probe, pitchedRoof)) return true;
  const vertical = Math.max(low - pos.y, pos.y - (pitchedRoof?.eave ?? roof), 0);
  if (vertical > radius) return false;
  const [outer, ...holes] = rings;
  if (pointInRing(pos.x, pos.z, outer) && !holes.some(ring => pointInRing(pos.x, pos.z, ring))) return true;
  const horizontal = Math.sqrt(radius * radius - vertical * vertical);
  return rings.some(ring => ring.some((point, i) =>
    segmentDistance(pos.x, pos.z, point, ring[(i + 1) % ring.length]) <= horizontal));
}

// Keep collision-relevant buildings visible when crossing a tile border.
function nearBuildingTile(mesh, position, distance) {
  const box = mesh.geometry.boundingBox;
  const dx = Math.max(box.min.x - position.x, position.x - box.max.x, 0);
  const dz = Math.max(box.min.z - position.z, position.z - box.max.z, 0);
  return dx * dx + dz * dz <= distance * distance;
}

export class GeographicBuildings {
  constructor({ origin, project, terrain, exclude, isRunwaySafetyArea, archive = source, buildingOverrides = [] }) {
    this.origin = origin;
    this.project = project;
    this.terrain = terrain;
    this.isRunwaySafetyArea = isRunwaySafetyArea;
    this.exclude = (x, z, footprint = []) => exclude?.(x, z, footprint)
      || isRunwaySafetyArea?.(x, z)
      || footprint.some(point => isRunwaySafetyArea?.(point.x, point.y));
    this.archive = archive;
    this.buildingOverrides = buildingOverrides;
    this.group = new THREE.Group();
    this.group.name = 'Geographic buildings';
    const atlas = createCityFacadeAtlas([255, 218, 141]);
    this.atlas = atlas;
    const makeTierMaterial = alphaHash => {
      const material = new THREE.MeshLambertMaterial({
        map: atlas.map, emissiveMap: atlas.emissiveMap,
        emissive: 0xffffff, emissiveIntensity: 0, side: THREE.DoubleSide, vertexColors: true,
        ...(alphaHash ? { alphaHash: true, opacity: 1 } : {}),
      });
      material.onBeforeCompile = cityWallFacadeUvShader;
      material.customProgramCacheKey = () => (alphaHash
        ? 'geo-city-metric-facade-alphahash-v3' : 'geo-city-metric-facade-v3');
      return material;
    };
    this.material = makeTierMaterial(false);
    this.tierMaterials = [this.material, makeTierMaterial(true), makeTierMaterial(true)];
    this.lightMaterial = new THREE.PointsMaterial({
      map: cityGlowTexture(), color: 0xffc688, size: 5, sizeAttenuation: false, vertexColors: true,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false,
    });
    this.silhouetteMaterial = new THREE.MeshLambertMaterial({
      color: silhouetteColor, vertexColors: true, alphaHash: true, opacity: 0,
    });
    this.overviewTiles = new Map();
    this.pendingOverview = null;
    this.overviewRetryAt = 0;
    this._overviewElapsed = 0;
    this._overviewDirty = true;
    this.tiles = new Map();
    this.targetTier = BUILDING_DETAIL_TIERS.length - 1;
    this.landmarksVersion = 0;
    this.pending = null;
    this.retryAt = new Map();
  }

  tilesNear(position) {
    if (position.y - this.terrain.getHeight(position.x, position.z) >= BUILDING_DETAIL_TIERS[0].maxAgl) return [];
    return this.tilesAround(position, zoom);
  }

  tilesAround(position, level) {
    const worldTiles = 2 ** level;
    const { latitude, longitude } = localToWgs84(position.x, position.z, this.origin);
    const center = wgs84ToTile(latitude, longitude, level);
    return neighbors.map(([dx, dy]) => {
      const x = (center.x + dx + worldTiles) % worldTiles;
      const y = center.y + dy;
      return { key: `${x}/${y}`, x, y };
    }).filter(tile => tile.y >= 0 && tile.y < worldTiles);
  }

  hasGround(tile, level) {
    return this.terrain.openWorld?.readyForTile(tile, level) ?? true;
  }

  update(position, cameraPosition = position, sunHeight = 1, elapsed = 1 / 60, quality) {
    if (this.terrain.isLoaded === false) return;
    const night = nightLightLevel(sunHeight);
    const aircraftAgl = position.y - this.terrain.getHeight(position.x, position.z);
    const cameraAgl = cameraPosition === position
      ? aircraftAgl : cameraPosition.y - this.terrain.getHeight(cameraPosition.x, cameraPosition.z);
    const minAgl = Number.isFinite(aircraftAgl) && Number.isFinite(cameraAgl)
      ? Math.min(aircraftAgl, cameraAgl) : (Number.isFinite(aircraftAgl) ? aircraftAgl : cameraAgl);
    this.targetTier = maxBuildingTierForAgl(minAgl);
    const tierOpacities = BUILDING_DETAIL_TIERS.map((tier, index) => {
      if (index === 0 || !Number.isFinite(cameraAgl)) return 1;
      return 1 - THREE.MathUtils.smoothstep(cameraAgl, tier.fadeStartAgl, tier.maxAgl);
    });
    for (let t = 0; t < this.tierMaterials.length; t++) {
      this.tierMaterials[t].color.setScalar(1 - night * 0.9);
      this.tierMaterials[t].emissiveIntensity = night * 0.75;
      this.tierMaterials[t].opacity = tierOpacities[t];
    }
    const aircraftTiles = this.tilesNear(position);
    const cameraTiles = cameraPosition === position ? [] : this.tilesNear(cameraPosition);
    const selection = `${aircraftTiles[0]?.key ?? ''}:${cameraTiles[0]?.key ?? ''}`;
    if (selection !== this.selection) {
      this.selection = selection;
      this.aircraftTiles = new Set(aircraftTiles.map(tile => tile.key));
      this.wantedTiles = [...new Map([...aircraftTiles, ...cameraTiles].map(tile => [tile.key, tile])).values()];
      this.retainTiles(this.wantedTiles);
      if (this.pending && !this.aircraftTiles.has(this.pending.key)
        && aircraftTiles.some(({ key }) => !this.tiles.has(key))) this.pending.controller.abort();
    }
    // Upgrade at most one loaded tile per frame when descending into finer tiers.
    if (this.targetTier > 0) {
      for (const candidate of this.wantedTiles ?? []) {
        const entry = this.tiles.get(candidate.key);
        if (entry?.rawData && entry.builtMaxTier < this.targetTier) {
          this.upgradeTile(entry, this.targetTier);
          break;
        }
      }
    }
    const ultraLow = quality === 'ultraLow';
    const detailRadius = ultraLow ? 200 : quality === 'performance' ? 550 : Infinity;
    for (const [key, entry] of this.tiles) {
      if (entry.tiers) {
        const isCenter = key === cameraTiles[0]?.key || key === aircraftTiles[0]?.key;
        for (let t = 0; t < entry.tiers.length; t++) {
          const mesh = entry.tiers[t];
          if (!mesh) continue;
          if (tierOpacities[t] <= 0) {
            mesh.visible = false;
            continue;
          }
          const radius = Math.min(detailRadius, BUILDING_DETAIL_TIERS[t].maxDistance);
          mesh.visible = radius === Infinity
            || (t === 0 && isCenter)
            || nearBuildingTile(mesh, position, radius)
            || nearBuildingTile(mesh, cameraPosition, radius);
        }
      } else if (entry.mesh) {
        entry.mesh.visible = detailRadius === Infinity || key === cameraTiles[0]?.key || key === aircraftTiles[0]?.key
          || nearBuildingTile(entry.mesh, position, detailRadius)
          || nearBuildingTile(entry.mesh, cameraPosition, detailRadius);
      }
    }
    this.updateOverview(cameraPosition, night, elapsed, ultraLow);
    if (this.pending) return;
    const now = performance.now();
    const tile = this.wantedTiles.find(candidate => !this.tiles.has(candidate.key)
      && now >= (this.retryAt.get(candidate.key) ?? 0) && this.hasGround(candidate, zoom));
    if (tile) void this.load(tile);
  }

  updateOverview(cameraPosition, night, elapsed, reducedDetail = false) {
    const height = cameraPosition.y - this.terrain.getHeight(cameraPosition.x, cameraPosition.z);
    const fade = 1 - THREE.MathUtils.smoothstep(height, 12500, 15500);
    this.lightMaterial.opacity = night * fade * 0.9;
    this.silhouetteMaterial.opacity = reducedDetail ? 0 : (1 - night) * fade;
    if (reducedDetail && this.lightMaterial.opacity === 0) {
      for (const tile of this.overviewTiles.values()) {
        if (tile?.points) tile.points.visible = false;
        if (tile?.silhouettes) tile.silhouettes.visible = false;
      }
      return;
    }
    const wanted = fade > 0 ? this.tilesAround(cameraPosition, overviewZoom) : [];
    const center = wanted[0]?.key;
    if (center !== this.overviewCenter) {
      this.overviewCenter = center;
      this.retainOverviewTiles(new Set(wanted.map(tile => tile.key)));
      this._overviewDirty = true;
    }
    if (!wanted.length) return;

    this._overviewElapsed += elapsed;
    const shouldRefreshOverview = this._overviewDirty || this._overviewElapsed >= OVERVIEW_UPDATE_INTERVAL_S;
    if (shouldRefreshOverview) {
      const stepDt = Math.max(elapsed, this._overviewElapsed);
      this._overviewElapsed = 0;
      this._overviewDirty = false;
      const camX = cameraPosition.x;
      const camY = cameraPosition.y;
      const camZ = cameraPosition.z;
      const lightsVisible = this.lightMaterial.opacity > 0;
      const silhouettesVisible = this.silhouetteMaterial.opacity > 0;
      for (const tile of this.overviewTiles.values()) {
        if (!tile) continue;
        const { points, silhouettes, detailGroups, footprintOffsets, majorProxies } = tile;
        points.visible = lightsVisible;
        if (silhouettes) silhouettes.visible = silhouettesVisible;
        const { position, color } = points.geometry.attributes;
        const posArr = position.array;
        const colArr = color.array;
        const silhouetteColors = silhouettes?.geometry.attributes.color;
        let changed = false;
        let silhouettesChanged = false;
        for (let g = 0; g < detailGroups.length; g++) {
          const group = detailGroups[g];
          const detail = this.tiles.get(group.key);
          const detailVisible = hasVisibleDetail(detail);
          const majorVisible = Boolean(detail?.tiers?.[0]?.visible);
          const indices = group.indices;
          for (let j = 0; j < indices.length; j++) {
            const i = indices[j];
            const index = i * 4 + 3;
            const previous = colArr[index];
            let alpha = 1;
            if (detailVisible) {
              const p = i * 3;
              const dx = camX - posArr[p];
              const dy = camY - posArr[p + 1];
              const dz = camZ - posArr[p + 2];
              const distSq = dx * dx + dy * dy + dz * dz;
              let target;
              if (distSq <= OVERVIEW_NEAR_DIST_SQ) target = 0;
              else if (distSq >= OVERVIEW_FAR_DIST_SQ) target = 1;
              else target = THREE.MathUtils.smoothstep(Math.sqrt(distSq), 800, 2200);
              alpha = Math.abs(target - previous) < 0.002 ? target
                : THREE.MathUtils.damp(previous, target, 4, stepDt);
            }
            if (alpha !== previous) {
              colArr[index] = alpha;
              changed = true;
            }
            const footprint = footprintOffsets[i];
            if (footprint < 0) continue;
            // Medium and minor detail stops at 2.2 km and hands over to the proxy.
            // Major detail stays drawn while its tile is loaded, so a proxy over it
            // would only dither across its windows. Both change in the same update.
            const proxyAlpha = majorProxies?.[i] && majorVisible ? 0 : alpha;
            const start = footprint * boxVertexCount;
            if (silhouetteColors.getW(start) === Math.fround(proxyAlpha)) continue;
            for (let v = start; v < start + boxVertexCount; v++) silhouetteColors.setW(v, proxyAlpha);
            silhouettesChanged = true;
          }
        }
        if (changed) color.needsUpdate = true;
        if (silhouettesChanged) silhouetteColors.needsUpdate = true;
      }
    }

    if (this.pendingOverview || performance.now() < this.overviewRetryAt) return;
    const tile = wanted.find(candidate => !this.overviewTiles.has(candidate.key) && this.hasGround(candidate, overviewZoom));
    if (tile) void this.loadOverviewTile(tile);
  }

  retainOverviewTiles(wanted) {
    for (const [key, tile] of this.overviewTiles) {
      if (wanted.has(key)) continue;
      for (const object of [tile?.points, tile?.silhouettes]) {
        object?.removeFromParent();
        object?.geometry.dispose();
      }
      this.overviewTiles.delete(key);
    }
    if (this.pendingOverview && !wanted.has(this.pendingOverview.key)) this.pendingOverview.controller.abort();
  }

  async loadOverviewTile(tile) {
    const controller = new AbortController();
    this.pendingOverview = { key: tile.key, controller };
    try {
      const response = await this.archive.getZxy(overviewZoom, tile.x, tile.y, controller.signal);
      if (controller.signal.aborted) return;
      const overview = response && buildOverviewTile(response.data, tile, this.project, this.terrain, this.exclude);
      if (!overview) {
        this.overviewTiles.set(tile.key, null);
        return;
      }
      const points = new THREE.Points(overview.lights, this.lightMaterial);
      points.visible = this.lightMaterial.opacity > 0;
      this.group.add(points);
      const silhouettes = overview.silhouettes ? new THREE.Mesh(overview.silhouettes, this.silhouetteMaterial) : null;
      if (silhouettes) {
        silhouettes.visible = this.silhouetteMaterial.opacity > 0;
        this.group.add(silhouettes);
      }
      this.overviewTiles.set(tile.key, {
        points,
        silhouettes,
        detailKeys: overview.detailKeys,
        detailGroups: overview.detailGroups,
        footprintOffsets: overview.footprintOffsets,
        majorProxies: overview.majorProxies,
      });
      this._overviewDirty = true;
    } catch {
      if (!controller.signal.aborted) this.overviewRetryAt = performance.now() + 5000;
    } finally {
      this.pendingOverview = null;
    }
  }

  retainTiles(wanted) {
    const wantedKeys = new Set(wanted.map(tile => tile.key));
    let removedLandmarks = false;
    for (const [key, entry] of this.tiles) {
      if (wantedKeys.has(key)) continue;
      disposeTileEntry(entry);
      this.tiles.delete(key);
      this._overviewDirty = true;
      if (entry.landmarks?.length) removedLandmarks = true;
    }
    if (removedLandmarks) this.landmarksVersion++;
    for (const key of this.retryAt.keys()) if (!wantedKeys.has(key)) this.retryAt.delete(key);
    if (this.pending && !wantedKeys.has(this.pending.key)) this.pending.controller.abort();
  }

  upgradeTile(entry, targetTier) {
    const maxTier = Math.min(targetTier, BUILDING_DETAIL_TIERS.length - 1);
    if (!entry.rawData || entry.builtMaxTier >= maxTier) return;
    const colliders = [];
    const { geometries } = buildGeographicBuildingTiers(
      entry.rawData, entry.tile, this.project, this.terrain, this.exclude, colliders, this.buildingOverrides,
      { minTier: entry.builtMaxTier + 1, maxTier },
    );
    addCollidersToIndex(entry.collisionCells, colliders);
    for (let t = entry.builtMaxTier + 1; t <= maxTier; t++) {
      const geometry = geometries[t];
      if (!geometry) continue;
      geometry.computeBoundingBox();
      const mesh = new THREE.Mesh(geometry, this.tierMaterials[t]);
      mesh.receiveShadow = true;
      this.group.add(mesh);
      entry.tiers[t] = mesh;
    }
    entry.mesh = entry.tiers.find(Boolean) ?? null;
    entry.builtMaxTier = maxTier;
    this._overviewDirty = true;
    if (maxTier >= BUILDING_DETAIL_TIERS.length - 1) entry.rawData = null;
  }

  async load(tile) {
    const controller = new AbortController();
    this.pending = { key: tile.key, controller };
    try {
      const response = await this.archive.getZxy(zoom, tile.x, tile.y, controller.signal);
      if (controller.signal.aborted) return;
      const buildMaxTier = Math.max(0, Math.min(this.targetTier, BUILDING_DETAIL_TIERS.length - 1));
      const colliders = [];
      // Parse the protobuf building layer once and reuse it for both geometry and landmark extraction.
      const buildingLayer = response?.data ? new VectorTile(new PbfReader(response.data)).layers.building : null;
      const built = buildingLayer?.length && buildGeographicBuildingTiers(
        response.data, tile, this.project, this.terrain, this.exclude, colliders, this.buildingOverrides,
        { minTier: 0, maxTier: buildMaxTier, buildingLayer },
      );
      const collisionCells = indexColliders(colliders);
      const tiers = BUILDING_DETAIL_TIERS.map((_, t) => {
        const geometry = built?.geometries[t] ?? null;
        if (!geometry) return null;
        geometry.computeBoundingBox();
        const mesh = new THREE.Mesh(geometry, this.tierMaterials[t]);
        mesh.receiveShadow = true;
        this.group.add(mesh);
        return mesh;
      });
      const landmarks = buildingLayer?.length ? extractBuildingLandmarks(response.data, tile, zoom, buildingLayer) : [];
      this.tiles.set(tile.key, {
        tile,
        rawData: response?.data && buildMaxTier < BUILDING_DETAIL_TIERS.length - 1 ? response.data : null,
        builtMaxTier: buildMaxTier,
        tiers,
        mesh: tiers.find(Boolean) ?? null,
        collisionCells,
        landmarks,
      });
      this._overviewDirty = true;
      if (landmarks.length) this.landmarksVersion++;
      this.retryAt.delete(tile.key);
    } catch {
      if (!controller.signal.aborted) this.retryAt.set(tile.key, performance.now() + 5000);
    } finally {
      this.pending = null;
    }
  }

  getLandmarks() {
    const landmarks = [];
    for (const entry of this.tiles.values()) {
      if (entry.landmarks?.length) landmarks.push(...entry.landmarks);
    }
    return landmarks;
  }

  checkCollision(probes) {
    if (!this.tiles.size) return null;
    for (const probe of probes) {
      const { pos, radius } = probe;
      if (this.isRunwaySafetyArea?.(pos.x, pos.z)) continue;
      for (const cell of collisionCells(pos.x - radius, pos.z - radius, pos.x + radius, pos.z + radius)) {
        for (const key of this.aircraftTiles ?? []) {
          if (this.tiles.get(key)?.collisionCells.get(cell)?.some(collider => intersectsBuilding(probe, collider))) {
            return { point: pos.clone(), get part() { return probe.desc; } };
          }
        }
      }
    }
    return null;
  }

  dispose() {
    this.pending?.controller.abort();
    this.retainOverviewTiles(new Set());
    this.group.removeFromParent();
    for (const entry of this.tiles.values()) {
      disposeTileEntry(entry);
      if (entry.landmarks?.length) this.landmarksVersion++;
    }
    if (this.terrain.geographicBuildingLayer === this) delete this.terrain.geographicBuildingLayer;
    this.group.clear();
    this.tiles.clear();
    this.retryAt.clear();
    this.atlas.map.dispose();
    this.atlas.emissiveMap.dispose();
    for (const material of this.tierMaterials) material.dispose();
    this.lightMaterial.map.dispose();
    this.lightMaterial.dispose();
    this.silhouetteMaterial.dispose();
  }
}

const frames = {
  incheon: INCHEON_PATCH.origin,
  jeju: JEJU_ORIGIN,
  lukla: luklaGrid.origin,
};

export function updateGeographicBuildings(sim, elapsed) {
  const customOrigin = sim.world?.customOrigin ?? null;
  const origin = customOrigin ?? (Object.hasOwn(frames, sim.activeAirport) && frames[sim.activeAirport]);
  const terrain = sim.currentTerrain;
  const originChanged = Boolean(
    sim.geographicBuildingLayer?.origin && origin && (
      Math.abs(sim.geographicBuildingLayer.origin.latitude - origin.latitude) > 1e-6
      || Math.abs(sim.geographicBuildingLayer.origin.longitude - origin.longitude) > 1e-6
    )
  );
  if (sim.geographicBuildingLayer?.terrain !== terrain || !origin || originChanged) {
    sim.geographicBuildingLayer?.dispose();
    sim.geographicBuildingLayer = null;
  }
  if (origin && terrain?.mesh && !sim.geographicBuildingLayer) {
    const project = (!customOrigin && sim.activeAirport === 'incheon') ? projectToLocal
      : (latitude, longitude) => wgs84ToLocal(latitude, longitude, origin);
    const airport = sim.currentAirport;
    sim.geographicBuildingLayer = new GeographicBuildings({
      origin, project, terrain,
      buildingOverrides: sim.pinnedAddonPack?.buildingOverrides ?? [],
      exclude: (x, z, corners) => airport?.hasModeledBuilding?.(x, z)
        || sim.parisShowcase?.excludes?.(x, z)
        || (corners?.some(({ x: cx, y: cz }) => sim.parisShowcase?.excludes?.(cx, cz)) ?? false),
      isRunwaySafetyArea: (x, z) => airport?.isRunwaySafetyArea?.(x, z),
    });
    terrain.geographicBuildingLayer = sim.geographicBuildingLayer;
    terrain.mesh.add(sim.geographicBuildingLayer.group);
  }
  sim.geographicBuildingLayer?.update(sim.position, sim.camera.position, sim.sky.sunPosition.y, elapsed,
    sim.renderQuality);
  setMapAttributionSource(
    'geographic-buildings-attribution',
    Boolean(sim.geographicBuildingLayer?.group.children.length || sim.geographicLandmarkLayer?.hasStreamedData),
  );
}
