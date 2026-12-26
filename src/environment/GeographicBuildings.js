import * as THREE from 'three';
import { nightLightLevel } from './AirportNightLighting.js';
import { cityRoofAtlasRgb, cityWallFacadeUvShader, createCityFacadeAtlas } from './CityBuildingAssets.js';
import { PMTiles } from 'pmtiles';
import { localToWgs84, tileToWgs84, wgs84ToLocal, wgs84ToTile } from '../geospatial/TileCoordinateSystem.js';
import { projectToLocal, INCHEON_PATCH } from '../geospatial/incheon.js';
import { JEJU_ORIGIN } from '../geospatial/CorridorCoordinateSystem.js';
import { pointInRing, segmentDistance } from '../geospatial/incheonDressing.js';
import { buildingArchiveUrl } from '../geospatial/buildingArchive.js';
import { resolveBuildingStyle } from '../geospatial/regionalBuildingStyle.js';
import { intersectsPitchedRoof } from './geographicPitchedRoof.js';
import { isGeographicLand } from './geographicLand.js';
import luklaGrid from '../config/luklaTerrainGrid.json' with { type: 'json' };
import { setMapAttributionSource } from '../ui/mapAttribution.js';
import { decodeGeographicBuildingTile, decodeGeographicOverviewTile } from './geographicTileDecode.js';
import { canUseGeographicTileWorker, decodeGeographicTileInWorker } from './geographicTileWorkerPool.js';
import { sharedTileBudget } from './tileMainThreadBudget.js';
import {
  buildBuildingGeometryBuffers,
  facadeFloorHeight,
  roofTint,
} from './geographicBuildingGeometryData.js';

export { facadeFloorHeight };

const neighbors = [[0, 0], [0, -1], [-1, 0], [1, 0], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];
const zoom = 14;
const overviewZoom = 12;
const collisionCellSize = 128;
const source = new PMTiles(buildingArchiveUrl);
const silhouetteColor = new THREE.Color(0xa99f94);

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

const OVERVIEW_UPDATE_INTERVAL_S = 1 / 10;
const OVERVIEW_FRAME_BUDGET_MS = 2.0;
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

function appendOverviewCandidate(candidate, tile, project, terrain, exclude, occupied, positions, detailKeys, footprintOffsets, majorProxies, boxes) {
  const { west, north, east, south, extent, cell, latitude, longitude, style, detailKey } = candidate;
  if (occupied.has(cell)) return;
  const [localX, localZ] = project(latitude, longitude);
  if (Number.isFinite(terrain.size) && Math.max(Math.abs(localX), Math.abs(localZ)) > terrain.size / 2) return;
  const height = terrain.getHeight(localX, localZ);
  // At this scale a mapped footprint still contributes light where the flight surface
  // lacks local terrain. Its source coordinates remain the anchor.
  occupied.add(cell);
  positions.push(localX, (Number.isFinite(height) ? height : 0) + 30, localZ);
  detailKeys.push(detailKey);

  footprintOffsets.push(-1);
  majorProxies.push(0);
  if (!isGeographicLand(terrain, localX, localZ, height)) return;
  const { latitude: nwLat, longitude: nwLon } = tileToWgs84(
    tile.x + west / extent, tile.y + north / extent, overviewZoom,
  );
  const { latitude: seLat, longitude: seLon } = tileToWgs84(
    tile.x + east / extent, tile.y + south / extent, overviewZoom,
  );
  const [x0, z0] = project(nwLat, nwLon);
  const [x1, z1] = project(seLat, seLon);
  const width = Math.min(180, Math.abs(x1 - x0) * 0.75);
  const depth = Math.min(180, Math.abs(z1 - z0) * 0.75);
  if (width * depth < 65) return;
  const corners = [
    { x: localX - width / 2, y: localZ - depth / 2 },
    { x: localX - width / 2, y: localZ + depth / 2 },
    { x: localX + width / 2, y: localZ - depth / 2 },
    { x: localX + width / 2, y: localZ + depth / 2 },
  ];
  if (exclude(localX, localZ, corners)) return;
  const base = Math.min(height, ...corners.map(point => terrain.getHeight(point.x, point.y)));
  if (!Number.isFinite(base)) return;
  footprintOffsets[footprintOffsets.length - 1] = boxes.length;
  majorProxies[majorProxies.length - 1] = Number(style.heightM >= BUILDING_DETAIL_TIERS[0].minHeight);
  boxes.push({ x: localX, z: localZ, base, width, depth, top: height + style.heightM, roofColor: style.roofColor });
}

function finalizeOverviewTile(positions, detailKeys, footprintOffsets, majorProxies, boxes) {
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

function buildOverviewTileFromCandidates(candidates, tile, project, terrain, exclude) {
  if (!candidates?.length) return null;
  const occupied = new Set();
  const positions = [];
  const detailKeys = [];
  const footprintOffsets = [];
  // Proxies tall enough to be the major tier, whose detail mesh has no range limit.
  const majorProxies = [];
  const boxes = [];
  for (const candidate of candidates) {
    appendOverviewCandidate(candidate, tile, project, terrain, exclude, occupied, positions, detailKeys, footprintOffsets, majorProxies, boxes);
  }
  return finalizeOverviewTile(positions, detailKeys, footprintOffsets, majorProxies, boxes);
}

const OVERVIEW_SLICE_SIZE = 256;

async function buildOverviewTileFromCandidatesSliced(candidates, tile, project, terrain, exclude, signal = null) {
  if (!candidates?.length) return null;
  const occupied = new Set();
  const positions = [];
  const detailKeys = [];
  const footprintOffsets = [];
  const majorProxies = [];
  const boxes = [];
  let index = 0;
  let sliceStart = performance.now();
  while (index < candidates.length) {
    if (signal?.aborted) return null;
    const end = Math.min(candidates.length, index + OVERVIEW_SLICE_SIZE);
    for (let i = index; i < end; i++) {
      appendOverviewCandidate(candidates[i], tile, project, terrain, exclude, occupied, positions, detailKeys, footprintOffsets, majorProxies, boxes);
    }
    index = end;
    if (index < candidates.length && sharedTileBudget.shouldYield(performance.now() - sliceStart)) {
      await sharedTileBudget.yieldTurn(signal);
      sliceStart = performance.now();
    }
  }
  if (signal?.aborted) return null;
  return finalizeOverviewTile(positions, detailKeys, footprintOffsets, majorProxies, boxes);
}

function buildOverviewTile(data, tile, project, terrain, exclude) {
  const { candidates } = decodeGeographicOverviewTile({ data, tile, overviewZoom, detailZoom: zoom });
  return buildOverviewTileFromCandidates(candidates, tile, project, terrain, exclude);
}

const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
const boxVertexCount = boxGeometry.attributes.position.count;
const boxIndexArray = boxGeometry.index.array;
const boxIndexCount = boxIndexArray.length;

function buildSilhouettes(boxes) {
  if (!boxes.length) return null;
  const vertexCount = boxes.length * boxVertexCount;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = vertexCount > 65535
    ? new Uint32Array(boxes.length * boxIndexCount)
    : new Uint16Array(boxes.length * boxIndexCount);
  const colors = new Float32Array(vertexCount * 4).fill(1);
  const { position, normal } = boxGeometry.attributes;
  const srcPos = position.array;
  const srcNorm = normal.array;
  for (let i = 0; i < boxes.length; i++) {
    const { x, z, base, width, depth, top, roofColor } = boxes[i];
    const mid = (base + top) / 2;
    const height = top - base;
    const tint = roofColor && roofTint(roofColor, silhouetteColor);
    const vBase = i * boxVertexCount;
    for (let v = 0; v < boxVertexCount; v++) {
      const s3 = v * 3;
      const d3 = (vBase + v) * 3;
      positions[d3] = x + width * srcPos[s3];
      positions[d3 + 1] = mid + height * srcPos[s3 + 1];
      positions[d3 + 2] = z + depth * srcPos[s3 + 2];
      const ny = srcNorm[s3 + 1];
      normals[d3] = srcNorm[s3];
      normals[d3 + 1] = ny;
      normals[d3 + 2] = srcNorm[s3 + 2];
      if (tint && ny === 1) tint.toArray(colors, (vBase + v) * 4);
    }
    const iBase = i * boxIndexCount;
    for (let k = 0; k < boxIndexCount; k++) {
      indices[iBase + k] = vBase + boxIndexArray[k];
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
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

function polygonAreaSq(ring) {
  let area = 0;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(area) * 0.5;
}

function collectBuildingPlacementsFromSlice(features, start, end, tile, project, terrain, exclude, overrides,
  minTier, maxTier, out) {
  for (let i = start; i < end; i++) {
    const feature = features[i];
    const { location, complete, polygons } = feature;
    for (let p = 0; p < polygons.length; p++) {
      const polygon = polygons[p];
      const outerTileRing = polygon[0];
      if (!outerTileRing || outerTileRing.length < 4) continue;
      const outerLen = outerTileRing.length - 1;
      let tileCenterX = 0;
      let tileCenterY = 0;
      for (let j = 0; j < outerLen; j++) {
        tileCenterX += outerTileRing[j][0];
        tileCenterY += outerTileRing[j][1];
      }
      const tileCenter = { x: tileCenterX / outerLen, y: tileCenterY / outerLen };
      const rings = new Array(polygon.length);
      for (let r = 0; r < polygon.length; r++) {
        const srcRing = polygon[r];
        const ringLen = srcRing.length - 1;
        const dstRing = new Array(ringLen);
        for (let j = 0; j < ringLen; j++) {
          const { latitude, longitude } = tileToWgs84(
            tile.x + srcRing[j][0] / feature.extent,
            tile.y + srcRing[j][1] / feature.extent,
            zoom,
          );
          dstRing[j] = project(latitude, longitude);
        }
        rings[r] = dstRing;
      }
      const outer = rings[0];
      if (outer.length < 3) continue;
      const footprintAreaM2 = polygonAreaSq(outer);
      if (footprintAreaM2 < 3) continue;
      let cx = 0;
      let cy = 0;
      for (let j = 0; j < outer.length; j++) {
        cx += outer[j][0];
        cy += outer[j][1];
      }
      cx /= outer.length;
      cy /= outer.length;
      if (Number.isFinite(terrain.size) && Math.max(Math.abs(cx), Math.abs(cy)) > terrain.size / 2) continue;
      const override = findBuildingOverride(overrides, feature, tileCenter, tile);
      if (override?.collision === 'suppress') continue;
      const outerPts = outer.map(([x, y]) => ({ x, y }));
      if (exclude(cx, cy, outerPts)) continue;
      let low = Infinity;
      let high = -Infinity;
      for (let j = 0; j < outer.length; j++) {
        const h = terrain.getHeight(outer[j][0], outer[j][1]);
        if (h < low) low = h;
        if (h > high) high = h;
      }
      if (!Number.isFinite(low) || !isGeographicLand(terrain, cx, cy, high)) continue;
      const style = resolveBuildingStyle({ ...location, id: feature.id, properties: feature.properties, footprintAreaM2 });
      const tier = classifyBuildingTier(style.heightM, footprintAreaM2);
      if (tier < minTier || tier > maxTier) continue;
      out.push({
        tier,
        rings,
        center: [cx, cy],
        low,
        high,
        style,
        overrideBaseColor: override?.material?.baseColor ?? null,
        complete,
      });
    }
  }
}

function collectBuildingPlacements(features, tile, project, terrain, exclude = () => false, overrides = [],
  { minTier = 0, maxTier = 2 } = {}) {
  if (!features?.length) return [];
  const placements = [];
  collectBuildingPlacementsFromSlice(
    features, 0, features.length, tile, project, terrain, exclude, overrides, minTier, maxTier, placements,
  );
  return placements;
}

const PLACEMENT_SLICE_SIZE = 128;

async function collectBuildingPlacementsSliced(features, tile, project, terrain, exclude, overrides,
  { minTier = 0, maxTier = 2 } = {}, signal = null) {
  if (!features?.length) return [];
  const placements = [];
  let index = 0;
  let sliceStart = performance.now();
  while (index < features.length) {
    if (signal?.aborted) return [];
    const end = Math.min(features.length, index + PLACEMENT_SLICE_SIZE);
    collectBuildingPlacementsFromSlice(
      features, index, end, tile, project, terrain, exclude, overrides, minTier, maxTier, placements,
    );
    index = end;
    if (index < features.length && sharedTileBudget.shouldYield(performance.now() - sliceStart)) {
      await sharedTileBudget.yieldTurn(signal);
      sliceStart = performance.now();
    }
  }
  return placements;
}

function geometryFromBuffers(buffers) {
  if (!buffers?.position?.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(buffers.position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(buffers.normal, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(buffers.uv, 2));
  geometry.setAttribute('cityFacadeMetric', new THREE.BufferAttribute(buffers.cityFacadeMetric, 2));
  if (buffers.cityBuildingTint) {
    geometry.setAttribute('cityBuildingTint', new THREE.BufferAttribute(buffers.cityBuildingTint, 3));
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(buffers.color, 3));
  if (buffers.bounds) {
    const b = buffers.bounds;
    geometry.boundingBox = new THREE.Box3(
      new THREE.Vector3(b[0], b[1], b[2]),
      new THREE.Vector3(b[3], b[4], b[5]),
    );
  }
  return geometry;
}

function hydrateTriangle(values, cache) {
  const point = offset => {
    const x = values[offset];
    const y = values[offset + 1];
    const z = values[offset + 2];
    const key = `${x},${y},${z}`;
    let vec = cache.get(key);
    if (!vec) {
      vec = new THREE.Vector3(x, y, z);
      cache.set(key, vec);
    }
    return vec;
  };
  return new THREE.Triangle(point(0), point(3), point(6));
}

function hydrateColliders(rawColliders) {
  if (!rawColliders?.length) return [];
  return rawColliders.map(item => {
    if (!item.pitchedRoof) {
      return { rings: item.rings, low: item.low, roof: item.roof, pitchedRoof: null };
    }
    const cache = new Map();
    return {
      rings: item.rings,
      low: item.low,
      roof: item.roof,
      pitchedRoof: {
        shape: item.pitchedRoof.shape,
        eave: item.pitchedRoof.eave,
        slopes: item.pitchedRoof.slopes.map(values => hydrateTriangle(values, cache)),
        ends: item.pitchedRoof.ends.map(values => hydrateTriangle(values, cache)),
        endEdges: item.pitchedRoof.endEdges,
      },
    };
  });
}

const PACKED_COLLIDER_SLICE_SIZE = 512;

async function indexPackedCollidersSliced(packed, signal = null) {
  if (!packed?.count) return null;
  const { count, aabbs } = packed;
  const cells = new Map();
  let index = 0;
  let sliceStart = performance.now();
  while (index < count) {
    if (signal?.aborted) return null;
    const end = Math.min(count, index + PACKED_COLLIDER_SLICE_SIZE);
    for (let b = index; b < end; b++) {
      const base = b * 6;
      const cx0 = Math.floor(aabbs[base] / collisionCellSize);
      const cz0 = Math.floor(aabbs[base + 1] / collisionCellSize);
      const cx1 = Math.floor(aabbs[base + 2] / collisionCellSize);
      const cz1 = Math.floor(aabbs[base + 3] / collisionCellSize);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cz = cz0; cz <= cz1; cz++) {
          const key = `${cx}/${cz}`;
          let list = cells.get(key);
          if (!list) {
            list = [];
            cells.set(key, list);
          }
          list.push(b);
        }
      }
    }
    index = end;
    if (index < count && sharedTileBudget.shouldYield(performance.now() - sliceStart)) {
      await sharedTileBudget.yieldTurn(signal);
      sliceStart = performance.now();
    }
  }
  return { packed, cells };
}

function indexPackedColliders(packed) {
  if (!packed?.count) return null;
  const { count, aabbs } = packed;
  const cells = new Map();
  for (let b = 0; b < count; b++) {
    const base = b * 6;
    const cx0 = Math.floor(aabbs[base] / collisionCellSize);
    const cz0 = Math.floor(aabbs[base + 1] / collisionCellSize);
    const cx1 = Math.floor(aabbs[base + 2] / collisionCellSize);
    const cz1 = Math.floor(aabbs[base + 3] / collisionCellSize);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = `${cx}/${cz}`;
        let list = cells.get(key);
        if (!list) {
          list = [];
          cells.set(key, list);
        }
        list.push(b);
      }
    }
  }
  return { packed, cells };
}

function unpackCollider(packed, b) {
  const { aabbs, ringStart, ringCount, roofMeta, roofEndCount, ringRanges, ringCoords, triCoords, triEndEdges } = packed;
  const base = b * 6;
  const low = aabbs[base + 4];
  const roof = aabbs[base + 5];
  const rStart = ringStart[b];
  const rCount = ringCount[b];
  const rings = new Array(rCount);
  for (let r = 0; r < rCount; r++) {
    const metaIdx = (rStart + r) * 2;
    const vStart = ringRanges[metaIdx];
    const vCount = ringRanges[metaIdx + 1];
    const ring = new Array(vCount);
    for (let v = 0; v < vCount; v++) {
      const ci = (vStart + v) * 2;
      ring[v] = [ringCoords[ci], ringCoords[ci + 1]];
    }
    rings[r] = ring;
  }
  const rmBase = b * 5;
  const shapeCode = roofMeta[rmBase];
  let pitchedRoof = null;
  if (shapeCode > 0) {
    const eave = roofMeta[rmBase + 1];
    const slopeStart = roofMeta[rmBase + 2];
    const slopeCount = roofMeta[rmBase + 3];
    const endStart = roofMeta[rmBase + 4];
    const packedEnd = roofEndCount[b];
    const endCount = packedEnd >>> 16;
    const edgeStart = packedEnd & 0xffff;
    const readTri = idx => {
      const o = idx * 9;
      return new THREE.Triangle(
        new THREE.Vector3(triCoords[o], triCoords[o + 1], triCoords[o + 2]),
        new THREE.Vector3(triCoords[o + 3], triCoords[o + 4], triCoords[o + 5]),
        new THREE.Vector3(triCoords[o + 6], triCoords[o + 7], triCoords[o + 8]),
      );
    };
    const slopes = new Array(slopeCount);
    for (let s = 0; s < slopeCount; s++) slopes[s] = readTri(slopeStart + s);
    const ends = new Array(endCount);
    for (let e = 0; e < endCount; e++) ends[e] = readTri(endStart + e);
    const endEdges = new Array(endCount);
    for (let e = 0; e < endCount; e++) endEdges[e] = triEndEdges[edgeStart + e];
    pitchedRoof = {
      shape: shapeCode === 2 ? 'hipped' : 'gabled',
      eave,
      slopes,
      ends,
      endEdges,
    };
  }
  return { rings, low, roof, pitchedRoof };
}

async function buildBuildingBuffersWithWorker({ placements, tierCount, splitByTier, includeColliders }) {
  if (!placements.length) {
    return {
      tiers: Array.from({ length: splitByTier ? tierCount : 1 }, () => null),
      colliders: includeColliders ? [] : null,
      packedColliders: null,
    };
  }
  const useWorker = canUseGeographicTileWorker();
  const payload = {
    kind: 'buildingGeometry',
    placements,
    tierCount,
    splitByTier,
    includeColliders,
    packColliders: useWorker && includeColliders,
    roofAtlasRgb: cityRoofAtlasRgb,
  };
  if (useWorker) {
    try {
      const result = await decodeGeographicTileInWorker(payload);
      if (result) return result;
    } catch {
      // Fall back to synchronous build below if the worker fails.
    }
  }
  return buildBuildingGeometryBuffers({ ...payload, packColliders: false });
}

export function buildGeographicBuildingTiers(data, tile, project, terrain, exclude = () => false, colliders = null,
  overrides = [], options = {}) {
  const { minTier = 0, maxTier = 2, decodedFeatures = null } = options;
  const features = decodedFeatures ?? decodeGeographicBuildingTile({ data, tile, zoom }).features;
  const placements = collectBuildingPlacements(features, tile, project, terrain, exclude, overrides, { minTier, maxTier });
  if (!placements.length) {
    return { geometries: BUILDING_DETAIL_TIERS.map(() => null), counts: BUILDING_DETAIL_TIERS.map(() => 0) };
  }
  const result = buildBuildingGeometryBuffers({
    placements,
    tierCount: BUILDING_DETAIL_TIERS.length,
    splitByTier: true,
    includeColliders: Boolean(colliders),
    roofAtlasRgb: cityRoofAtlasRgb,
  });
  if (colliders && result.colliders?.length) colliders.push(...hydrateColliders(result.colliders));
  return {
    geometries: result.tiers.map(geometryFromBuffers),
    counts: result.tiers.map(tier => tier?.count ?? 0),
  };
}

export function buildGeographicBuildingTile(data, tile, project, terrain, exclude = () => false, colliders = null,
  overrides = []) {
  const features = decodeGeographicBuildingTile({ data, tile, zoom }).features;
  const placements = collectBuildingPlacements(features, tile, project, terrain, exclude, overrides, {
    minTier: 0,
    maxTier: BUILDING_DETAIL_TIERS.length - 1,
  });
  if (!placements.length) return null;
  const result = buildBuildingGeometryBuffers({
    placements,
    tierCount: 1,
    splitByTier: false,
    includeColliders: Boolean(colliders),
    roofAtlasRgb: cityRoofAtlasRgb,
  });
  if (colliders && result.colliders?.length) colliders.push(...hydrateColliders(result.colliders));
  return geometryFromBuffers(result.tiers[0]);
}

function* collisionCells(minX, minZ, maxX, maxZ) {
  for (let x = Math.floor(minX / collisionCellSize); x <= Math.floor(maxX / collisionCellSize); x++) {
    for (let z = Math.floor(minZ / collisionCellSize); z <= Math.floor(maxZ / collisionCellSize); z++) {
      yield `${x}/${z}`;
    }
  }
}

function addCollidersToIndex(cells, colliders) {
  for (let i = 0; i < colliders.length; i++) {
    const collider = colliders[i];
    const outer = collider.rings[0];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let j = 0; j < outer.length; j++) {
      const x = outer[j][0];
      const z = outer[j][1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx0 = Math.floor(minX / collisionCellSize);
    const cx1 = Math.floor(maxX / collisionCellSize);
    const cz0 = Math.floor(minZ / collisionCellSize);
    const cz1 = Math.floor(maxZ / collisionCellSize);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = `${cx}/${cz}`;
        let cell = cells.get(key);
        if (!cell) {
          cell = [];
          cells.set(key, cell);
        }
        cell.push(collider);
      }
    }
  }
  return cells;
}

function indexColliders(colliders) {
  return addCollidersToIndex(new Map(), colliders);
}

const COLLIDER_SLICE_SIZE = 256;

async function indexRawCollidersSliced(rawColliders, signal = null) {
  const cells = new Map();
  if (!rawColliders?.length) return cells;
  let index = 0;
  let sliceStart = performance.now();
  while (index < rawColliders.length) {
    if (signal?.aborted) return cells;
    const end = Math.min(rawColliders.length, index + COLLIDER_SLICE_SIZE);
    const hydrated = hydrateColliders(rawColliders.slice(index, end));
    addCollidersToIndex(cells, hydrated);
    index = end;
    if (index < rawColliders.length && sharedTileBudget.shouldYield(performance.now() - sliceStart)) {
      await sharedTileBudget.yieldTurn(signal);
      sliceStart = performance.now();
    }
  }
  return cells;
}

function hasVisibleDetail(entry) {
  if (!entry) return false;
  if (entry.tiers) return entry.tiers.some(mesh => mesh?.visible);
  return Boolean(entry.mesh?.visible);
}

function disposeTileEntry(entry) {
  entry.disposed = true;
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
  entry.decodedFeatures = null;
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
    this.pendingLoads = new Map();
    this.maxConcurrentLoads = 3;
    this.pendingUpgrade = null;
    this.retryAt = new Map();
    this._prevPos = null;
    this._travelDirX = 0;
    this._travelDirZ = 0;
  }

  tilesNear(position) {
    if (position.y - this.terrain.getHeight(position.x, position.z) >= BUILDING_DETAIL_TIERS[0].maxAgl) return [];
    return this.tilesAround(position, zoom);
  }

  tilesAround(position, level) {
    const worldTiles = 2 ** level;
    const { latitude, longitude } = localToWgs84(position.x, position.z, this.origin);
    const center = wgs84ToTile(latitude, longitude, level);
    const tiles = neighbors.map(([dx, dy]) => {
      const x = (center.x + dx + worldTiles) % worldTiles;
      const y = center.y + dy;
      return { key: `${x}/${y}`, x, y, dx, dy };
    }).filter(tile => tile.y >= 0 && tile.y < worldTiles);
    // Prioritize tiles ahead of travel direction (keep center tile first).
    const dirX = this._travelDirX;
    const dirZ = this._travelDirZ;
    if (level === zoom && (dirX !== 0 || dirZ !== 0)) {
      const first = tiles[0];
      const rest = tiles.slice(1).sort((a, b) => {
        const dotA = a.dx * dirX + a.dy * dirZ;
        const dotB = b.dx * dirX + b.dy * dirZ;
        return dotB - dotA;
      });
      return [first, ...rest];
    }
    return tiles;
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
    if (this._prevPos) {
      const mvx = position.x - this._prevPos.x;
      const mvz = position.z - this._prevPos.z;
      const dist = Math.hypot(mvx, mvz);
      if (dist > 0.5 && dist < 5000) {
        this._travelDirX = mvx / dist;
        this._travelDirZ = mvz / dist;
      }
    }
    this._prevPos = { x: position.x, z: position.z };
    const aircraftTiles = this.tilesNear(position);
    const cameraTiles = cameraPosition === position ? [] : this.tilesNear(cameraPosition);
    const selection = `${aircraftTiles[0]?.key ?? ''}:${cameraTiles[0]?.key ?? ''}`;
    if (selection !== this.selection) {
      this.selection = selection;
      this.aircraftTiles = new Set(aircraftTiles.map(tile => tile.key));
      this.wantedTiles = [...new Map([...aircraftTiles, ...cameraTiles].map(tile => [tile.key, tile])).values()];
      this.retainTiles(this.wantedTiles);
      for (const [key, controller] of this.pendingLoads) {
        if (!this.aircraftTiles.has(key) && aircraftTiles.some(t => !this.tiles.has(t.key) && !this.pendingLoads.has(t.key))) {
          controller.abort();
        }
      }
    }
    // Upgrade at most one loaded tile at a time when descending into finer tiers.
    if (this.targetTier > 0 && !this.pendingUpgrade) {
      for (const candidate of this.wantedTiles ?? []) {
        const entry = this.tiles.get(candidate.key);
        if ((entry?.decodedFeatures || entry?.rawData) && !entry.upgrading && entry.builtMaxTier < this.targetTier) {
          void this.upgradeTile(entry, this.targetTier);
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
          // Avoid alphaHash discard (which defeats early-Z on mobile Vulkan TBDR GPUs)
          // whenever a tier is fully opaque. Both materials are pre-compiled at startup.
          if (t > 0 && mesh.visible) {
            const targetMat = tierOpacities[t] >= 0.999 ? this.material : this.tierMaterials[t];
            if (mesh.material !== targetMat) mesh.material = targetMat;
          }
        }
      } else if (entry.mesh) {
        entry.mesh.visible = detailRadius === Infinity || key === cameraTiles[0]?.key || key === aircraftTiles[0]?.key
          || nearBuildingTile(entry.mesh, position, detailRadius)
          || nearBuildingTile(entry.mesh, cameraPosition, detailRadius);
      }
    }
    this.updateOverview(cameraPosition, night, elapsed, ultraLow);
    if (this.pendingLoads.size >= this.maxConcurrentLoads) return;
    const now = performance.now();
    // Keep candidate order prioritized along current travel direction.
    const ordered = this._travelDirX || this._travelDirZ
      ? [...this.wantedTiles].sort((a, b) => {
        if (a.key === aircraftTiles[0]?.key) return -1;
        if (b.key === aircraftTiles[0]?.key) return 1;
        const dotA = (a.dx ?? 0) * this._travelDirX + (a.dy ?? 0) * this._travelDirZ;
        const dotB = (b.dx ?? 0) * this._travelDirX + (b.dy ?? 0) * this._travelDirZ;
        return dotB - dotA;
      })
      : this.wantedTiles;
    for (const candidate of ordered) {
      if (this.pendingLoads.size >= this.maxConcurrentLoads) break;
      if (this.tiles.has(candidate.key) || this.pendingLoads.has(candidate.key)) continue;
      if (now < (this.retryAt.get(candidate.key) ?? 0)) continue;
      if (!this.hasGround(candidate, zoom)) continue;
      void this.load(candidate);
    }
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
    const hasPendingQueue = Boolean(this._overviewRefreshQueue?.length);
    const shouldStartRefresh = !hasPendingQueue && (this._overviewDirty || this._overviewElapsed >= OVERVIEW_UPDATE_INTERVAL_S);
    if (shouldStartRefresh) {
      this._overviewRefreshStepDt = Math.max(elapsed, this._overviewElapsed);
      this._overviewElapsed = 0;
      this._overviewDirty = false;
      this._overviewRefreshQueue = [...this.overviewTiles.keys()];
    }
    if (this._overviewRefreshQueue?.length) {
      const stepDt = this._overviewRefreshStepDt ?? Math.max(elapsed, OVERVIEW_UPDATE_INTERVAL_S);
      const camX = cameraPosition.x;
      const camY = cameraPosition.y;
      const camZ = cameraPosition.z;
      const lightsVisible = this.lightMaterial.opacity > 0;
      const silhouettesVisible = this.silhouetteMaterial.opacity > 0;
      const budgetStart = performance.now();
      let processed = 0;
      // Amortize overview fading across frames (always advancing at least 1 tile)
      // so refreshing all loaded overview tiles never spikes a single frame.
      while (this._overviewRefreshQueue.length > 0) {
        if (processed > 0 && performance.now() - budgetStart >= OVERVIEW_FRAME_BUDGET_MS) break;
        const key = this._overviewRefreshQueue.shift();
        const tile = this.overviewTiles.get(key);
        if (!tile) continue;
        processed++;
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
      let decoded = null;
      if (response?.data && canUseGeographicTileWorker()) {
        try {
          decoded = await decodeGeographicTileInWorker({
            kind: 'overview',
            data: response.data,
            tile: { key: tile.key, x: tile.x, y: tile.y },
            overviewZoom,
            detailZoom: zoom,
          });
        } catch {
          decoded = null;
        }
        if (controller.signal.aborted) return;
      }
      const overview = response && (decoded
        ? await buildOverviewTileFromCandidatesSliced(decoded.candidates, tile, this.project, this.terrain, this.exclude, controller.signal)
        : buildOverviewTile(response.data, tile, this.project, this.terrain, this.exclude));
      if (controller.signal.aborted) return;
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
    for (const [key, controller] of this.pendingLoads) {
      if (!wantedKeys.has(key)) controller.abort();
    }
  }

  applyUpgradeResult(entry, minTier, maxTier, result) {
    if (entry.disposed || this.tiles.get(entry.tile.key) !== entry) return;
    if (result.packedColliders) {
      const layer = indexPackedColliders(result.packedColliders);
      if (layer) {
        if (!entry.packedLayers) entry.packedLayers = [];
        entry.packedLayers.push(layer);
      }
    } else if (result.colliders?.length) {
      addCollidersToIndex(entry.collisionCells, hydrateColliders(result.colliders));
    }
    for (let t = minTier; t <= maxTier; t++) {
      const geometry = geometryFromBuffers(result.tiers[t]);
      if (!geometry) continue;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const mesh = new THREE.Mesh(geometry, this.tierMaterials[t]);
      mesh.receiveShadow = true;
      this.group.add(mesh);
      entry.tiers[t] = mesh;
    }
    entry.mesh = entry.tiers.find(Boolean) ?? null;
    entry.builtMaxTier = maxTier;
    this._overviewDirty = true;
    if (maxTier >= BUILDING_DETAIL_TIERS.length - 1) {
      entry.rawData = null;
      entry.decodedFeatures = null;
    }
  }

  upgradeTile(entry, targetTier) {
    const maxTier = Math.min(targetTier, BUILDING_DETAIL_TIERS.length - 1);
    if (entry.disposed || entry.upgrading || (!entry.decodedFeatures && !entry.rawData) || entry.builtMaxTier >= maxTier) {
      return;
    }
    const minTier = entry.builtMaxTier + 1;
    const features = entry.decodedFeatures ?? decodeGeographicBuildingTile({ data: entry.rawData, tile: entry.tile, zoom }).features;
    if (!canUseGeographicTileWorker()) {
      const placements = collectBuildingPlacements(
        features, entry.tile, this.project, this.terrain, this.exclude, this.buildingOverrides, { minTier, maxTier },
      );
      const payload = {
        kind: 'buildingGeometry',
        placements,
        tierCount: BUILDING_DETAIL_TIERS.length,
        splitByTier: true,
        includeColliders: true,
        roofAtlasRgb: cityRoofAtlasRgb,
      };
      this.applyUpgradeResult(entry, minTier, maxTier, buildBuildingGeometryBuffers(payload));
      return;
    }
    entry.upgrading = true;
    this.pendingUpgrade = entry;
    void collectBuildingPlacementsSliced(
      features, entry.tile, this.project, this.terrain, this.exclude, this.buildingOverrides,
      { minTier, maxTier },
    ).then(placements => {
      if (entry.disposed || this.tiles.get(entry.tile.key) !== entry || !placements.length) return null;
      const payload = {
        kind: 'buildingGeometry',
        placements,
        tierCount: BUILDING_DETAIL_TIERS.length,
        splitByTier: true,
        includeColliders: true,
        packColliders: true,
        roofAtlasRgb: cityRoofAtlasRgb,
      };
      return decodeGeographicTileInWorker(payload)
        .catch(() => buildBuildingGeometryBuffers({ ...payload, packColliders: false }))
        .then(result => result ?? buildBuildingGeometryBuffers({ ...payload, packColliders: false }));
    }).then(result => {
      if (result) this.applyUpgradeResult(entry, minTier, maxTier, result);
    }).finally(() => {
      entry.upgrading = false;
      if (this.pendingUpgrade === entry) this.pendingUpgrade = null;
    });
  }

  async load(tile) {
    const controller = new AbortController();
    this.pendingLoads.set(tile.key, controller);
    try {
      const response = await this.archive.getZxy(zoom, tile.x, tile.y, controller.signal);
      if (controller.signal.aborted) return;
      const buildMaxTier = Math.max(0, Math.min(this.targetTier, BUILDING_DETAIL_TIERS.length - 1));
      let decoded = null;
      if (response?.data) {
        if (canUseGeographicTileWorker()) {
          try {
            decoded = await decodeGeographicTileInWorker({
              kind: 'building',
              data: response.data,
              tile: { key: tile.key, x: tile.x, y: tile.y },
              zoom,
            });
          } catch {
            decoded = null;
          }
          if (controller.signal.aborted) return;
        }
        decoded ??= decodeGeographicBuildingTile({ data: response.data, tile, zoom });
      }
      const placements = decoded?.features?.length
        ? await collectBuildingPlacementsSliced(
          decoded.features, tile, this.project, this.terrain, this.exclude, this.buildingOverrides,
          { minTier: 0, maxTier: buildMaxTier }, controller.signal,
        )
        : [];
      if (controller.signal.aborted) return;
      const result = await buildBuildingBuffersWithWorker({
        placements,
        tierCount: BUILDING_DETAIL_TIERS.length,
        splitByTier: true,
        includeColliders: true,
      });
      if (controller.signal.aborted) return;
      const packedLayer = result.packedColliders
        ? await indexPackedCollidersSliced(result.packedColliders, controller.signal)
        : null;
      if (controller.signal.aborted) return;
      const collisionCells = packedLayer
        ? new Map()
        : await indexRawCollidersSliced(result.colliders, controller.signal);
      if (controller.signal.aborted) return;
      const tiers = BUILDING_DETAIL_TIERS.map((_, t) => {
        const geometry = geometryFromBuffers(result.tiers[t]);
        if (!geometry) return null;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const mesh = new THREE.Mesh(geometry, this.tierMaterials[t]);
        mesh.receiveShadow = true;
        this.group.add(mesh);
        return mesh;
      });
      const landmarks = decoded?.landmarks ?? [];
      this.tiles.set(tile.key, {
        tile,
        rawData: null,
        decodedFeatures: decoded?.features?.length && buildMaxTier < BUILDING_DETAIL_TIERS.length - 1
          ? decoded.features : null,
        builtMaxTier: buildMaxTier,
        upgrading: false,
        disposed: false,
        tiers,
        mesh: tiers.find(Boolean) ?? null,
        collisionCells,
        packedLayers: packedLayer ? [packedLayer] : null,
        landmarks,
      });
      this._overviewDirty = true;
      if (landmarks.length) this.landmarksVersion++;
      this.retryAt.delete(tile.key);
    } catch {
      if (!controller.signal.aborted) this.retryAt.set(tile.key, performance.now() + 5000);
    } finally {
      if (this.pendingLoads.get(tile.key) === controller) {
        this.pendingLoads.delete(tile.key);
      }
    }
  }

  getLandmarks() {
    const landmarks = [];
    for (const entry of this.tiles.values()) {
      if (entry.landmarks?.length) landmarks.push(...entry.landmarks);
    }
    return landmarks;
  }

  /**
   * Return plain AABB building records within `maxRangeM` of `(x, z)` from
   * streamed vector tiles so outer-harness pilot perception (e.g. MD500 demo)
   * can observe real Seoul/Jamsil buildings without receiving raw tile internals.
   */
  getNearbyObstacles(x, z, maxRangeM = 210) {
    if (!this.tiles.size || !Number.isFinite(x) || !Number.isFinite(z)) return [];
    const results = [];
    const seen = new Set();
    const minX = x - maxRangeM;
    const maxX = x + maxRangeM;
    const minZ = z - maxRangeM;
    const maxZ = z + maxRangeM;
    for (const cell of collisionCells(minX, minZ, maxX, maxZ)) {
      for (const [key, entry] of this.tiles) {
        if (!entry) continue;
        const list = entry.collisionCells?.get(cell);
        if (list) {
          for (const collider of list) {
            if (seen.has(collider)) continue;
            seen.add(collider);
            const outer = collider.rings?.[0];
            if (!outer?.length) continue;
            let bx0 = Infinity;
            let bx1 = -Infinity;
            let bz0 = Infinity;
            let bz1 = -Infinity;
            for (const pt of outer) {
              if (pt[0] < bx0) bx0 = pt[0];
              if (pt[0] > bx1) bx1 = pt[0];
              if (pt[1] < bz0) bz0 = pt[1];
              if (pt[1] > bz1) bz1 = pt[1];
            }
            const cx = (bx0 + bx1) * 0.5;
            const cz = (bz0 + bz1) * 0.5;
            if (Math.hypot(cx - x, cz - z) > maxRangeM + Math.hypot(bx1 - bx0, bz1 - bz0) * 0.5) continue;
            results.push({
              x: cx,
              z: cz,
              width: Math.max(4, bx1 - bx0),
              depth: Math.max(4, bz1 - bz0),
              height: Math.max(2, (collider.roof ?? 0) - (collider.low ?? 0)),
              baseY: collider.low ?? 0,
            });
          }
        }
        if (entry.packedLayers) {
          for (let l = 0; l < entry.packedLayers.length; l++) {
            const { packed, cells } = entry.packedLayers[l];
            const packedList = cells?.get(cell);
            if (!packedList) continue;
            const { aabbs } = packed;
            for (let i = 0; i < packedList.length; i++) {
              const b = packedList[i];
              const dedupeKey = `${key}:${l}:${b}`;
              if (seen.has(dedupeKey)) continue;
              seen.add(dedupeKey);
              const base = b * 6;
              const bx0 = aabbs[base];
              const bz0 = aabbs[base + 1];
              const bx1 = aabbs[base + 2];
              const bz1 = aabbs[base + 3];
              const cx = (bx0 + bx1) * 0.5;
              const cz = (bz0 + bz1) * 0.5;
              if (Math.hypot(cx - x, cz - z) > maxRangeM + Math.hypot(bx1 - bx0, bz1 - bz0) * 0.5) continue;
              results.push({
                x: cx,
                z: cz,
                width: Math.max(4, bx1 - bx0),
                depth: Math.max(4, bz1 - bz0),
                height: Math.max(2, aabbs[base + 5] - aabbs[base + 4]),
                baseY: aabbs[base + 4],
              });
            }
          }
        }
      }
    }
    return results;
  }

  checkCollision(probes) {
    if (!this.tiles.size) return null;
    for (const probe of probes) {
      const { pos, radius } = probe;
      if (this.isRunwaySafetyArea?.(pos.x, pos.z)) continue;
      for (const cell of collisionCells(pos.x - radius, pos.z - radius, pos.x + radius, pos.z + radius)) {
        for (const key of this.aircraftTiles ?? []) {
          const entry = this.tiles.get(key);
          if (!entry) continue;
          if (entry.collisionCells.get(cell)?.some(collider => intersectsBuilding(probe, collider))) {
            return { point: pos.clone(), get part() { return probe.desc; } };
          }
          if (entry.packedLayers) {
            for (let l = 0; l < entry.packedLayers.length; l++) {
              const { packed, cells } = entry.packedLayers[l];
              const list = cells.get(cell);
              if (!list) continue;
              const { aabbs } = packed;
              for (let i = 0; i < list.length; i++) {
                const b = list[i];
                const base = b * 6;
                if (pos.x + radius < aabbs[base] || pos.x - radius > aabbs[base + 2]
                  || pos.z + radius < aabbs[base + 1] || pos.z - radius > aabbs[base + 3]
                  || pos.y + radius < aabbs[base + 4] || pos.y - radius > aabbs[base + 5]) {
                  continue;
                }
                if (intersectsBuilding(probe, unpackCollider(packed, b))) {
                  return { point: pos.clone(), get part() { return probe.desc; } };
                }
              }
            }
          }
        }
      }
    }
    return null;
  }

  dispose() {
    for (const controller of this.pendingLoads.values()) controller.abort();
    this.pendingLoads.clear();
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
