// Renderless check that streamed-building collision matches the drawn roofs and
// walls of fixed Songdo and Seongsan-ri buildings at every detail-tier step of a
// descent. Uses the live Overture archive; terrain is a flat 10 m plane.
//   node scripts/verify-building-lod-collision.mjs
import assert from 'node:assert/strict';
import { Raycaster, Vector2, Vector3 } from 'three';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { PMTiles } from 'pmtiles';
import { buildingArchiveUrl } from '../src/geospatial/buildingArchive.js';
import { localToWgs84, tileToWgs84, wgs84ToLocal, wgs84ToTile } from '../src/geospatial/TileCoordinateSystem.js';
import { pointInRing, segmentDistance } from '../src/geospatial/incheonDressing.js';
import {
  BUILDING_DETAIL_TIERS, buildGeographicBuildingTiers, classifyBuildingTier, GeographicBuildings,
} from '../src/environment/GeographicBuildings.js';

const zoom = 14;
const ground = 10;
const archive = new PMTiles(buildingArchiveUrl);
// Same approach starts as docs/development/songdo-seongsan-building-comparison.md.
const regions = [
  { name: 'songdo', latitude: 37.390, longitude: 126.642, pick: 'tallest flat roof' },
  { name: 'seongsan', latitude: 33.461, longitude: 126.932, pick: 'nearest gable' },
];
const stages = [3048, 1350, 525, 120, 20];

const centroid = ring => ring.reduce((sum, [x, z]) => [sum[0] + x / ring.length, sum[1] + z / ring.length], [0, 0]);
const edgeDistance = (x, z, ring) =>
  Math.min(...ring.map((point, i) => segmentDistance(x, z, point, ring[(i + 1) % ring.length])));
const ringArea = ring => Math.abs(ring.reduce((sum, [x, z], i) => {
  const [nx, nz] = ring[(i + 1) % ring.length];
  return sum + x * nz - nx * z;
}, 0) / 2);

function candidates(colliders, pick) {
  const distance = ({ rings }) => Math.hypot(...centroid(rings[0]));
  const near = colliders.filter(collider => distance(collider) < 700 && collider.rings.length === 1);
  return pick === 'nearest gable'
    ? near.filter(({ pitchedRoof }) => pitchedRoof?.shape === 'gabled').sort((a, b) => distance(a) - distance(b))
    : near.filter(({ pitchedRoof }) => !pitchedRoof).sort((a, b) => (b.roof - b.low) - (a.roof - a.low));
}

// Roof points 1 m inside the outline, and wall points whose probes cannot
// reach a neighbouring building.
function probePoints(sample, colliders) {
  const ring = sample.rings[0];
  const others = colliders.filter(collider => collider !== sample).map(collider => collider.rings[0]);
  const clearOfOthers = (x, z) => others.every(other => !pointInRing(x, z, other) && edgeDistance(x, z, other) > 1);
  const xs = ring.map(([x]) => x);
  const zs = ring.map(([, z]) => z);
  const interior = [];
  for (let u = 0.1; u < 1; u += 0.2) {
    for (let v = 0.1; v < 1; v += 0.2) {
      const x = Math.min(...xs) + u * (Math.max(...xs) - Math.min(...xs));
      const z = Math.min(...zs) + v * (Math.max(...zs) - Math.min(...zs));
      if (pointInRing(x, z, ring) && edgeDistance(x, z, ring) > 1) interior.push([x, z]);
    }
  }
  const walls = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const mid = new Vector2((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    const normal = new Vector2(b[1] - a[1], a[0] - b[0]).normalize();
    if (pointInRing(mid.x + normal.x * 0.1, mid.y + normal.y * 0.1, ring)) normal.negate();
    return offset => [mid.x + normal.x * offset, mid.y + normal.y * offset];
  }).filter(wall => clearOfOthers(...wall(2)) && clearOfOthers(...wall(0.3)));
  return interior.length >= 4 && walls.length >= 2 ? { interior, walls } : null;
}

// The source feature whose projected outline centre lies in the sample footprint.
function sourceFeature(data, tile, project, ring) {
  const layer = new VectorTile(new PbfReader(data)).layers.building;
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3) continue;
    const outline = feature.loadGeometry()[0].map(({ x, y }) => {
      const { latitude, longitude } = tileToWgs84(tile.x + x / feature.extent, tile.y + y / feature.extent, zoom);
      return project(latitude, longitude);
    });
    const [x, z] = centroid(outline.slice(0, -1));
    if (pointInRing(x, z, ring)) return feature;
  }
  return null;
}

async function verifyRegion({ name, latitude, longitude, pick }) {
  const origin = { latitude, longitude };
  const project = (lat, lon) => wgs84ToLocal(lat, lon, origin);
  const terrain = { getHeight: () => ground };
  const center = wgs84ToTile(latitude, longitude, zoom);
  const tile = { x: Math.floor(center.x), y: Math.floor(center.y) };
  const key = `${tile.x}/${tile.y}`;
  const response = await archive.getZxy(zoom, tile.x, tile.y);
  assert.ok(response?.data, `${name}: tile ${key} missing`);
  const colliders = [];
  buildGeographicBuildingTiers(response.data, tile, project, terrain, () => false, colliders)
    .geometries.forEach(geometry => geometry?.dispose());
  const sample = candidates(colliders, pick).find(candidate => probePoints(candidate, colliders));
  assert.ok(sample, `${name}: no ${pick} within 700 m with clear probe points`);
  const { interior, walls } = probePoints(sample, colliders);
  const ring = sample.rings[0];
  const footprintM2 = ringArea(ring);
  const tier = classifyBuildingTier(sample.roof - sample.low, footprintM2);
  const feature = sourceFeature(response.data, tile, project, ring);
  const [cx, cz] = centroid(ring);

  const layer = new GeographicBuildings({ origin, project, terrain, archive });
  const hits = (pos, radius) => Boolean(layer.checkCollision([{ pos, radius }]));
  const raycaster = new Raycaster();
  const down = new Vector3(0, -1, 0);
  const rows = [];
  for (const [index, agl] of stages.entries()) {
    const aircraft = new Vector3(cx, ground + agl, cz);
    layer.update(aircraft, aircraft, 1, 1 / 60);
    if (index === 0) {
      while (layer.pending || !layer.tiles.has(key)) {
        await new Promise(resolve => setTimeout(resolve, 50));
        layer.update(aircraft, aircraft, 1, 1 / 60);
      }
    }
    const entry = layer.tiles.get(key);
    const mesh = entry.tiers[tier];
    const row = {
      agl, builtMaxTier: entry.builtMaxTier,
      drawn: Boolean(mesh?.visible && layer.tierMaterials[tier].opacity > 0),
      opacity: +layer.tierMaterials[tier].opacity.toFixed(2),
      roofHit: 0, roofMiss: 0, wallHit: 0, wallClear: 0, mismatches: 0,
    };
    if (!mesh) {
      // Neither drawn nor solid, and only while the aircraft is far above the roof.
      assert.ok(agl > BUILDING_DETAIL_TIERS[tier].maxAgl, `${name}: tier ${tier} missing at ${agl} m AGL`);
      for (const [x, z] of interior) if (hits(new Vector3(x, ground + 2, z), 0.5)) row.mismatches++;
    } else {
      let lowestTop = Infinity;
      for (const [x, z] of interior) {
        raycaster.set(new Vector3(x, 10000, z), down);
        const top = raycaster.intersectObject(mesh, false)[0]?.point.y;
        if (!(top > ground)) {
          row.mismatches++;
          continue;
        }
        lowestTop = Math.min(lowestTop, top);
        if (hits(new Vector3(x, top - 0.6, z), 0.25)) row.roofHit++; else row.mismatches++;
        if (!hits(new Vector3(x, top + 0.6, z), 0.25)) row.roofMiss++; else row.mismatches++;
      }
      const y = (ground + lowestTop) / 2;
      for (const wall of walls) {
        const [nearX, nearZ] = wall(0.3);
        const [clearX, clearZ] = wall(2);
        if (hits(new Vector3(nearX, y, nearZ), 0.5)) row.wallHit++; else row.mismatches++;
        if (!hits(new Vector3(clearX, y, clearZ), 0.5)) row.wallClear++; else row.mismatches++;
      }
    }
    rows.push(row);
  }
  layer.dispose();
  return {
    name,
    tile: `${zoom}/${key}`,
    // GERS ID is stable across releases; the tile feature ID is the float64 key
    // src/config/regionalOverviewProperties.json uses.
    gersId: feature?.properties.id ?? null,
    featureId: feature ? String(feature.id) : null,
    tags: feature ? Object.fromEntries(Object.entries(feature.properties)
      .filter(([tag]) => ['height', 'num_floors', 'roof_shape', 'class', 'subtype'].includes(tag))) : null,
    tier,
    heightM: +(sample.roof - sample.low).toFixed(1),
    gable: sample.pitchedRoof?.shape === 'gabled',
    footprintM2: Math.round(footprintM2),
    centre: (({ latitude: lat, longitude: lon }) => [+lat.toFixed(6), +lon.toFixed(6)])(localToWgs84(cx, cz, origin)),
    probes: { interior: interior.length, walls: walls.length },
    rows,
  };
}

const results = [];
for (const region of regions) results.push(await verifyRegion(region));
console.log(JSON.stringify(results, null, 2));
const failures = results.flatMap(({ name, rows }) => rows.filter(row => row.mismatches).map(row => `${name}@${row.agl}`));
assert.deepEqual(failures, [], 'collision disagrees with drawn geometry');
console.log('OK: collision matches drawn geometry at every tier step');
