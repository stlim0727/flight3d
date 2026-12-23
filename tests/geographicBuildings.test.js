import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { PbfWriter } from 'pbf';
import { wgs84ToTile } from '../src/geospatial/TileCoordinateSystem.js';
import { cityFacadeUvShader, cityRoofAtlasRgb, cityWallFacadeUvShader, createCityBuildingAssets } from '../src/environment/CityBuildingAssets.js';
import {
  BUILDING_DETAIL_TIERS,
  buildGeographicBuildingTiers,
  buildGeographicBuildingTile,
  classifyBuildingTier,
  facadeFloorHeight,
  geographicBuildingHeight,
  GeographicBuildings,
  maxBuildingTierForAgl,
} from '../src/environment/GeographicBuildings.js';

function buildingTile(id, properties = {}, center, rings) {
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, 'building');
    layer.writeVarintField(15, 2);
    layer.writeVarintField(5, 4096);
    const tags = [];
    for (const [key, value] of Object.entries(properties)) {
      const index = tags.length / 2;
      layer.writeStringField(3, key);
      layer.writeMessage(4, (_, item) => typeof value === 'string'
        ? item.writeStringField(1, value) : item.writeVarintField(4, value), null);
      tags.push(index, index);
    }
    layer.writeMessage(2, (_, feature) => {
      if (id != null) feature.writeVarintField(1, id);
      feature.writePackedVarint(2, tags);
      feature.writeVarintField(3, 3);
      // The default clockwise square crosses the left boundary.
      const startX = center ? Math.round(center.fx * 4096) - 200 : -100;
      const startY = center ? Math.round(center.fy * 4096) - 200 : 100;
      const zigzag = n => (n << 1) ^ (n >> 31);
      const commands = [];
      let x = 0, y = 0;
      for (const ring of rings ?? [[[startX, startY], [startX + 400, startY],
        [startX + 400, startY + 400], [startX, startY + 400]]]) {
        for (const [i, [px, py]] of ring.entries()) {
          if (i === 0) commands.push(9);
          if (i === 1) commands.push(((ring.length - 1) << 3) | 2);
          commands.push(zigzag(px - x), zigzag(py - y));
          x = px;
          y = py;
        }
        commands.push(15);
      }
      feature.writePackedVarint(4, commands);
    }, null);
  }, null);
  return writer.finish();
}

test('uses source heights, floors, and the shared default in order', () => {
  assert.equal(geographicBuildingHeight({ height: 36, num_floors: 7 }), 36);
  assert.ok(Math.abs(geographicBuildingHeight({ height: -1, num_floors: 7 }) - 22.4) < 1e-9);
  assert.equal(geographicBuildingHeight({ height: 0, num_floors: 0 }), 9);
});

test('regional flat roofs share height with collision and leave facade colors untouched', () => {
  const tile = wgs84ToTile(37.39, 126.642, 14);
  const project = (lat, lon) => [(lon - 126.642) * 88000, (37.39 - lat) * 111000];
  const colliders = [];
  const geometry = buildGeographicBuildingTile(buildingTile(17, { class: 'apartments', roof_color: 'green' }),
    tile, project, { getHeight: x => 20 + x / 1000 }, undefined, colliders);
  geometry.computeBoundingBox();
  const [building] = colliders;
  const ground = Math.max(...building.rings[0].map(([x]) => 20 + x / 1000));
  assert.ok(building.roof - ground >= 48 && building.roof - ground <= 96);
  assert.ok(Math.abs(geometry.boundingBox.max.y - building.roof) < 0.00001);
  const { color, normal } = geometry.attributes;
  const atlas = new THREE.Color().setRGB(...cityRoofAtlasRgb.map(v => v / 255), THREE.SRGBColorSpace);
  const target = new THREE.Color('green');
  for (let v = 0; v < color.count; v++) {
    const tint = new THREE.Color().fromBufferAttribute(color, v);
    if (normal.getY(v) > 0.99) {
      const actual = tint.multiply(atlas);
      assert.ok(Math.abs(actual.g - target.g) < 1e-6 && actual.r === 0 && actual.b === 0);
    } else assert.deepEqual(tint.toArray(), [1, 1, 1]);
  }
  geometry.dispose();
});

const rotated = [[120, 100], [280, 220], [250, 260], [90, 140]];
const equatorTile = { x: 8192, y: 8192 };
const metreProjection = (lat, lon) => [lon * 100000, -lat * 100000];

test('rotated mapped gable fits its footprint and collides at the rendered slopes and ends', async () => {
  const data = buildingTile(42, { roof_shape: 'gabled', height: 9 }, null, [rotated]);
  const layer = new GeographicBuildings({ terrain: { getHeight: () => 20 }, project: metreProjection,
    archive: { getZxy: async () => ({ data }) } });
  const key = '8192/8192';
  await layer.load({ ...equatorTile, key });
  layer.aircraftTiles = new Set([key]);
  const { mesh, collisionCells } = layer.tiles.get(key);
  const { position, normal } = mesh.geometry.attributes;
  assert.equal(position.count / 3, 14);
  const [building] = collisionCells.values().next().value;
  const { slopes, eave } = building.pitchedRoof;
  const ring = building.rings[0];
  const tips = [0, 3, 1, 2].map(i => new THREE.Vector3(ring[i][0], 29, ring[i][1]));
  const ridge = [tips[0].lerp(tips[1], 0.5), tips[2].lerp(tips[3], 0.5)];
  const corners = ring.map(([x, z]) => new THREE.Vector3(x, eave, z));
  for (let i = 0; i < 12; i++) {
    const point = new THREE.Vector3().fromBufferAttribute(position, i);
    assert.ok([...corners, ...ridge].some(vertex => vertex.distanceTo(point) < 1e-4));
    assert.ok(normal.getY(i) > 0 && normal.getY(i) < 1);
  }
  const hits = (pos, radius) => Boolean(layer.checkCollision([{ pos, radius }]));
  const center = ridge[0].clone().lerp(ridge[1], 0.5);
  assert.equal(hits(center.clone().setY(29.51), 0.5), false);
  assert.equal(hits(center.clone().setY(29.49), 0.5), true);
  const face = slopes[0];
  const surface = face.getMidpoint(new THREE.Vector3());
  const outward = face.getNormal(new THREE.Vector3());
  assert.equal(hits(surface.clone().addScaledVector(outward, 0.51), 0.5), false);
  assert.equal(hits(surface.clone().addScaledVector(outward, 0.49), 0.5), true);
  assert.equal(hits(surface.clone().addScaledVector(outward, -0.5), 0.1), true);
  const end = building.pitchedRoof.ends[0];
  assert.equal(hits(end.getMidpoint(new THREE.Vector3()).addScaledVector(end.getNormal(outward), 0.49), 0.5), true);
  layer.dispose();
});

test('mapped hips share all roof faces with collision and leave the air above each eave clear', async () => {
  const square = [[100, 100], [180, 100], [180, 180], [100, 180]];
  for (const [outline, faceCount] of [[rotated, 6], [square, 4]]) {
    const data = buildingTile(42, { roof_shape: 'hipped', height: 12 }, null, [outline]);
    const layer = new GeographicBuildings({ terrain: { getHeight: () => 20 }, project: metreProjection,
      archive: { getZxy: async () => ({ data }) } });
    const key = '8192/8192';
    await layer.load({ ...equatorTile, key });
    layer.aircraftTiles = new Set([key]);
    const { mesh, collisionCells } = layer.tiles.get(key);
    const { position, cityFacadeMetric } = mesh.geometry.attributes;
    const [building] = collisionCells.values().next().value;
    const { pitchedRoof, roof, rings } = building;
    assert.equal(roof, 32);
    assert.equal(pitchedRoof.shape, 'hipped');
    assert.equal(pitchedRoof.slopes.length, faceCount);
    assert.equal(pitchedRoof.ends.length, 0);
    assert.equal(position.count / 3, faceCount + 8);
    const hits = (pos, radius) => Boolean(layer.checkCollision([{ pos, radius }]));
    const corners = rings[0].map(([x, z]) => new THREE.Vector3(x, pitchedRoof.eave, z));
    const tips = [];
    for (const [i, face] of pitchedRoof.slopes.entries()) {
      const normal = face.getNormal(new THREE.Vector3());
      assert.ok(normal.y > 0 && normal.y < 1);
      for (const [j, vertex] of [face.a, face.b, face.c].entries()) {
        const index = i * 3 + j;
        assert.ok(new THREE.Vector3().fromBufferAttribute(position, index).distanceTo(vertex) < 1e-4);
        assert.deepEqual([cityFacadeMetric.getX(index), cityFacadeMetric.getY(index)], [0, 0]);
        if (vertex.y === roof && !tips.includes(vertex)) tips.push(vertex);
      }
      const mid = face.getMidpoint(new THREE.Vector3());
      assert.equal(hits(mid.clone().addScaledVector(normal, 0.51), 0.5), false);
      assert.equal(hits(mid.clone().addScaledVector(normal, 0.49), 0.5), true);
      assert.equal(hits(mid.clone().addScaledVector(normal, -0.5), 0.1), true);
    }
    assert.equal(tips.length, faceCount === 6 ? 2 : 1);
    const width = corners[1].distanceTo(corners[2]);
    const expectedRidge = Math.max(0, corners[0].distanceTo(corners[1]) - width);
    assert.ok(Math.abs(tips[0].distanceTo(tips.at(-1)) - expectedRidge) < 0.01);
    for (const tip of tips) {
      assert.equal(hits(tip.clone().setY(roof + 0.49), 0.5), true);
      assert.equal(hits(tip.clone().setY(roof + 0.51), 0.5), false);
    }
    for (const [i, corner] of corners.entries()) {
      const eave = corner.clone().lerp(corners[(i + 1) % corners.length], 0.5);
      assert.equal(hits(eave, 0.2), true);
      assert.equal(hits(eave.setY(roof - 0.1), 0.2), false);
    }
    layer.dispose();
  }
});

test('mapped hips on clipped, concave or courtyard footprints fall back to a flat roof', () => {
  const rect = [[50, 50], [350, 50], [350, 150], [50, 150]];
  for (const rings of [
    [rect.map(([x, y]) => [x - 50, y])],
    [[[50, 50], [350, 50], [200, 80], [50, 150]]],
    [rect, [[100, 75], [100, 125], [200, 125], [200, 75]]],
  ]) {
    const colliders = [];
    const geometry = buildGeographicBuildingTile(buildingTile(1, { roof_shape: 'hipped' }, null, rings),
      equatorTile, metreProjection, { getHeight: () => 20 }, undefined, colliders);
    assert.equal(colliders.length, 1);
    assert.equal(colliders[0].pitchedRoof, null);
    const normals = geometry.attributes.normal;
    for (let i = 0; i < normals.count; i++) assert.ok([0, 1].includes(normals.getY(i)));
    geometry.dispose();
  }
});

test('holes, concavity, near-square and tile-cut outlines keep horizontal roofs', () => {
  const rect = [[50, 50], [350, 50], [350, 150], [50, 150]];
  for (const rings of [
    [rect, [[100, 75], [100, 125], [200, 125], [200, 75]]],
    [[[50, 50], [350, 50], [200, 80], [50, 150]]],
    [[[50, 50], [150, 50], [150, 150], [50, 150]]],
    [rect.map(([x, y]) => [x - 50, y])],
    [rect.map(([x, y]) => [x - 60, y])],
  ]) {
    const colliders = [];
    const geometry = buildGeographicBuildingTile(buildingTile(1, { roof_shape: 'gabled' }, null, rings),
      equatorTile, metreProjection, { getHeight: () => 20 }, undefined, colliders);
    assert.equal(colliders[0].pitchedRoof, null);
    const { normal } = geometry.attributes;
    for (let i = 0; i < normal.count; i++) assert.ok([0, 1].includes(normal.getY(i)));
    geometry.dispose();
  }
});

test('each rendered footprint yields exactly one collider', () => {
  const rect = [[50, 50], [350, 50], [350, 150], [50, 150]];
  for (const [properties, rings, gabled] of [
    [{}, [rect], false],
    [{ roof_shape: 'gabled' }, [rotated], true],
  ]) {
    const colliders = [];
    const geometry = buildGeographicBuildingTile(buildingTile(1, properties, null, rings),
      equatorTile, metreProjection, { getHeight: () => 20 }, undefined, colliders);
    assert.equal(colliders.length, 1);
    assert.equal(colliders[0].pitchedRoof != null, gabled);
    geometry.dispose();
  }
});

test('footprints whose flat roof fails to triangulate yield no mesh and no collider', () => {
  // A hole covering the whole outer ring leaves earcut nothing to triangulate.
  const square = [[50, 50], [350, 50], [350, 350], [50, 350]];
  const colliders = [];
  const geometry = buildGeographicBuildingTile(buildingTile(1, {}, null, [square, square.toReversed()]),
    equatorTile, metreProjection, { getHeight: () => 20 }, undefined, colliders);
  assert.equal(geometry, null);
  assert.deepEqual(colliders, []);
});

test('sparse Songdo overview uses matching detail height and tints only upward faces', async () => {
  const tile = wgs84ToTile(37.39, 126.642, 12);
  // Pinned Overture feature with a 55 m z14 height, omitted from z12.
  const id = 7298664347883176000;
  const terrain = { getHeight: () => 12 };
  const project = (lat, lon) => [(lon - 126.642) * 88000, (37.39 - lat) * 111000];
  const layer = new GeographicBuildings({ terrain, project,
    archive: { getZxy: async () => ({ data: buildingTile(id, {}, tile) }) } });
  await layer.loadOverviewTile({ ...tile, key: 'test' });
  const proxy = layer.overviewTiles.get('test').silhouettes.geometry;
  const detailTile = wgs84ToTile(37.39, 126.642, 14);
  const detail = buildGeographicBuildingTile(buildingTile(id, { height: 55 }, detailTile), detailTile, project, terrain);
  detail.computeBoundingBox();
  proxy.computeBoundingBox();
  assert.equal(proxy.boundingBox.max.y, detail.boundingBox.max.y);
  const { normal, color } = proxy.attributes;
  for (let v = 0; v < normal.count; v++) {
    assert.equal(color.getW(v), 1);
    assert.equal(color.getX(v) === 1, normal.getY(v) !== 1);
  }
  detail.dispose();
  layer.dispose();
});

test('clips building roofs to the tile and anchors meshes to the flight surface', () => {
  const project = (latitude, longitude) => [longitude * 100000, -latitude * 100000];
  const tile = { x: 8192, y: 8192 };
  const terrain = { getHeight: () => 44 };
  const data = buildingTile();
  const geometry = buildGeographicBuildingTile(data, tile, project, terrain);
  assert.ok(geometry);
  geometry.computeBoundingBox();
  assert.equal(geometry.boundingBox.min.x, 0);
  assert.equal(geometry.boundingBox.min.y, 44);
  assert.equal(geometry.boundingBox.max.y, 53);
  assert.equal(geometry.attributes.normal.getY(0), 1);
  assert.equal(buildGeographicBuildingTile(data, tile, project, terrain, () => true), null);
  assert.equal(buildGeographicBuildingTile(data, tile, project, { ...terrain, isWater: () => true }), null);
  geometry.dispose();
});

test('facade UVs select atlas tiles and roofs use the roof tile', () => {
  const project = (latitude, longitude) => [longitude * 100000, -latitude * 100000];
  const geometry = buildGeographicBuildingTile(
    buildingTile(), { x: 8192, y: 8192 }, project, { getHeight: () => 44 },
  );
  assert.ok(geometry);
  const { uv } = geometry.attributes;
  assert.equal(uv.count, geometry.attributes.position.count);
  // The fixture has two roof triangles, then four wall quads.
  for (let i = 0; i < 6; i++) {
    assert.ok(uv.getX(i) > 0.5 && uv.getY(i) > 0.5, `roof vertex ${i}`);
  }
  for (let i = 6; i < uv.count; i++) {
    assert.ok([0.25, 0.75].includes(uv.getX(i)), `facade u ${i}`);
    assert.ok([0.25, 0.75].includes(uv.getY(i)), `facade v ${i}`);
  }
  geometry.dispose();
});

// Each wall triangle pair: horizontal bay count must equal its real length
// over the bay width, whatever the heading; floors count from the high ground.
function wallFacadeSpans(geometry) {
  const { position, normal, cityFacadeMetric: metric } = geometry.attributes;
  const spans = [];
  for (let i = 0; i < position.count; i += 3) {
    if (Math.abs(normal.getY(i)) > 0.5) continue;
    for (let j = i; j < i + 3; j++) {
      for (let k = j + 1; k < i + 3; k++) {
        const horizontal = Math.hypot(position.getX(k) - position.getX(j), position.getZ(k) - position.getZ(j));
        spans.push({ horizontal, bays: Math.abs(metric.getX(k) - metric.getX(j)),
          rise: position.getY(k) - position.getY(j), floors: metric.getY(k) - metric.getY(j) });
      }
    }
  }
  return spans;
}

test('wall facade bays follow real wall length at any heading', () => {
  const base = [[0, 0], [400, 0], [400, 100], [0, 100]];
  const turn = degrees => base.map(([x, y]) => {
    const angle = degrees * Math.PI / 180;
    return [Math.round(1800 + x * Math.cos(angle) - y * Math.sin(angle)),
      Math.round(1800 + x * Math.sin(angle) + y * Math.cos(angle))];
  });
  const totals = [];
  for (const degrees of [0, 45, 90]) {
    const geometry = buildGeographicBuildingTile(buildingTile(9, {}, null, [turn(degrees)]),
      equatorTile, metreProjection, { getHeight: () => 44 });
    const spans = wallFacadeSpans(geometry);
    assert.ok(spans.length > 0);
    for (const { horizontal, bays } of spans) assert.ok(Math.abs(bays * 3.75 - horizontal) < 1e-3);
    const { cityFacadeMetric: metric } = geometry.attributes;
    let max = 0;
    for (let i = 0; i < metric.count; i++) max = Math.max(max, metric.getX(i));
    totals.push(max);
    geometry.dispose();
  }
  // Same perimeter, same bay count, within tile-grid rounding of the rotation.
  for (const total of totals) assert.ok(Math.abs(total - totals[0]) / totals[0] < 0.01, totals.join());
});

test('a long wall gets proportionally more bays than a short one', () => {
  const geometry = buildGeographicBuildingTile(buildingTile(9, {}, null, [[[0, 0], [400, 0], [400, 100], [0, 100]]]),
    equatorTile, metreProjection, { getHeight: () => 44 });
  const bays = wallFacadeSpans(geometry).filter(span => span.horizontal > 1).map(span => span.bays);
  const long = Math.max(...bays);
  const short = Math.min(...bays);
  assert.ok(Math.abs(long / short - 4) < 0.02, `${long} / ${short}`);
  geometry.dispose();
});

test('tagged floors set the floor spacing and untagged buildings keep the default', () => {
  const floorsOf = properties => {
    const geometry = buildGeographicBuildingTile(buildingTile(9, properties), equatorTile, metreProjection,
      { getHeight: x => 44 + x / 100 });
    const { position, cityFacadeMetric: metric } = geometry.attributes;
    let top = -Infinity;
    for (let i = 0; i < position.count; i++) top = Math.max(top, metric.getY(i));
    const rises = wallFacadeSpans(geometry).filter(span => Math.abs(span.rise) > 1);
    for (const { rise, floors } of rises) assert.ok(Math.abs(rise / floors - rises[0].rise / rises[0].floors) < 1e-6);
    geometry.dispose();
    return { top, floorM: rises[0].rise / rises[0].floors };
  };
  assert.deepEqual(floorsOf({ height: 12, num_floors: 4 }), { top: 4, floorM: 3 });
  const twoFloors = floorsOf({ height: 12, num_floors: 2 });
  assert.ok(Math.abs(twoFloors.floorM - 6) < 1e-6 && Math.abs(twoFloors.top - 2) < 1e-6);
  const untagged = floorsOf({ height: 12 });
  assert.ok(Math.abs(untagged.floorM - 3) < 1e-6 && Math.abs(untagged.top - 4) < 1e-6);
  // Implausible storeys fall back instead of stretching or squashing windows.
  assert.ok(Math.abs(floorsOf({ height: 12, num_floors: 1 }).floorM - 3) < 1e-6);
  assert.ok(Math.abs(floorsOf({ height: 12, num_floors: 30 }).floorM - 3) < 1e-6);
  assert.equal(facadeFloorHeight({ floors: null, facade: { floorM: 2.7 } }, 8), 2.7);
});

test('gable end facades continue the wall below them', () => {
  const geometry = buildGeographicBuildingTile(buildingTile(42, { roof_shape: 'gabled', height: 9 }, null, [rotated]),
    equatorTile, metreProjection, { getHeight: () => 20 });
  const { position, normal, cityFacadeMetric: metric } = geometry.attributes;
  const ends = [];
  const walls = [];
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(normal.getY(i)) > 0.5) continue;
    const vertex = { p: new THREE.Vector3().fromBufferAttribute(position, i), u: metric.getX(i), v: metric.getY(i) };
    (i < 12 + 6 ? ends : walls).push(vertex);
  }
  assert.equal(ends.length, 6);
  for (const { p, u, v } of ends.filter(({ p }) => p.y < 28.9)) {
    const below = walls.filter(wall => wall.p.distanceTo(p) < 1e-4);
    assert.ok(below.length > 0);
    assert.ok(below.some(wall => Math.abs(wall.u - u) < 1e-4 && Math.abs(wall.v - v) < 1e-4));
  }
  geometry.dispose();
});

test('only streamed walls read measured facade coordinates; hand-placed city is unchanged', () => {
  const patch = hook => {
    const shader = { vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <map_fragment>\n#include <emissivemap_fragment>' };
    hook(shader);
    return shader;
  };
  const city = patch(cityFacadeUvShader);
  const walls = patch(cityWallFacadeUvShader);
  assert.doesNotMatch(city.vertexShader, /cityFacadeMetric/);
  assert.match(city.fragmentShader, /vCityMetricPosition\.y\) \/ vec2\(20\.0, 16\.0\)/);
  assert.match(walls.vertexShader, /attribute vec2 cityFacadeMetric;/);
  assert.match(walls.fragmentShader, /repeatCoord = vCityMetricPosition\.xy \/ 5\.0/);
  assert.match(walls.fragmentShader, /cellScale = vec2\(120\.0 \/ 256\.0\)/);
  for (const { fragmentShader } of [city, walls]) {
    // Daytime and night windows share one sampler wrapper.
    assert.match(fragmentShader, /cityFacadeTexel\( map, vMapUv \)/);
    assert.match(fragmentShader, /cityFacadeTexel\( emissiveMap, vEmissiveMapUv \)/);
    assert.doesNotMatch(fragmentShader, /texture2D\( (map|emissiveMap),/);
    // Mip selection follows the continuous repeat coordinate, not the fract() wrap.
    assert.match(fragmentShader, /dFdx\(repeatCoord\) \* cellScale/);
    assert.match(fragmentShader, /textureGrad\(facadeMap, uv,/);
  }
});

test('facade programs carry the textureGrad cache keys', () => {
  const city = createCityBuildingAssets();
  assert.match(city.nearMaterial.customProgramCacheKey(), /^city-metric-facade-v2(\||$)/);
  const layer = new GeographicBuildings({
    archive: { getZxy: async () => null }, terrain: { getHeight: () => 0 }, project: () => [0, 0],
  });
  assert.deepEqual(layer.tierMaterials.map(material => material.customProgramCacheKey()),
    ['geo-city-metric-facade-v3', 'geo-city-metric-facade-alphahash-v3', 'geo-city-metric-facade-alphahash-v3']);
});

test('streamed buildings share the facade atlas and dispose it', () => {
  const layer = new GeographicBuildings({
    archive: { getZxy: async () => null }, terrain: { getHeight: () => 0 }, project: () => [0, 0],
    origin: { latitude: 37.5, longitude: 127 },
  });
  assert.ok(layer.material.map?.isDataTexture);
  assert.equal(layer.material.map.colorSpace, THREE.SRGBColorSpace);
  assert.equal(layer.material.emissiveMap, layer.atlas.emissiveMap);
  assert.equal(typeof layer.material.onBeforeCompile, 'function');
  const emissive = layer.atlas.emissiveMap.image.data;
  let brightest = 0;
  for (let i = 0; i < emissive.length; i += 4) {
    brightest = Math.max(brightest, emissive[i], emissive[i + 1], emissive[i + 2]);
  }
  assert.ok(brightest > 200, 'close-range window mask is too dim');
  layer.update({ x: 0, y: 100, z: 0 }, { x: 0, y: 100, z: 0 }, -1, 1 / 60);
  assert.ok(layer.material.color.r < 0.2, 'night albedo should fade out');
  layer.dispose();
});

test('disposal aborts pending tile fetches and ignores their late results', async () => {
  let complete;
  const archive = {
    getZxy: (_zoom, _x, _y, signal) => new Promise(resolve => {
      complete = () => {
        assert.equal(signal.aborted, true);
        resolve({ data: buildingTile() });
      };
    }),
  };
  const layer = new GeographicBuildings({ archive, terrain: {}, project: () => [0, 0] });
  const load = layer.load({ key: '8192/8192', x: 8192, y: 8192 });
  layer.dispose();
  complete();
  await load;
  assert.equal(layer.group.children.length, 0);
  assert.equal(layer.tiles.size, 0);
});

test('loaded footprints collide by aircraft position regardless of camera position', async () => {
  const { Vector3, Quaternion } = await import('three');
  const { CollisionDetector } = await import('../src/physics/CollisionDetector.js');
  const terrain = { getHeight: () => 44, getNormal: () => new Vector3(0, 1, 0) };
  const layer = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project: (latitude, longitude) => [longitude * 100000, -latitude * 100000],
    terrain,
    archive: { getZxy: async (zoom, x, y) => zoom === 14 && x === 8192 && y === 8192 ? { data: buildingTile() } : undefined },
  });
  terrain.geographicBuildingLayer = layer;
  const position = new Vector3(85, 50, 140);
  const distantCamera = new Vector3(30000, 100, 30000);
  const probe = { pos: position, radius: 1 };
  layer.update(position, distantCamera);
  assert.equal(layer.checkCollision([probe]), null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layer.checkCollision([probe]).point.equals(position), true);
  assert.equal(layer.checkCollision([{ ...probe, pos: new Vector3(85, 54.1, 140) }]), null);

  const detector = new CollisionDetector(terrain, null);
  const result = detector.checkCollision(position, new Quaternion(), new Vector3(0, 0, -70), 0, 0, 0);
  assert.equal(result?.type, 'BUILDING');

  // The tile remains visible to the old camera but no longer participates in collision.
  layer.update(distantCamera, position);
  assert.equal(layer.group.children.length, 1);
  assert.equal(layer.checkCollision([probe]), null);
  layer.update(distantCamera);
  assert.equal(layer.group.children.length, 0);
  layer.dispose();
  assert.equal(terrain.geographicBuildingLayer, undefined);
});

test('protects runway safety areas from streamed footprints and probe collisions', async () => {
  const { Vector3 } = await import('three');
  const terrain = { getHeight: () => 44 };
  const protectedPoint = (x, z) => x > 84 && x < 86 && z > 139 && z < 141;
  const layer = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project: (latitude, longitude) => [longitude * 100000, -latitude * 100000],
    terrain,
    isRunwaySafetyArea: protectedPoint,
    archive: { getZxy: async zoom => zoom === 14 ? { data: buildingTile() } : undefined },
  });
  layer.update(new Vector3(85, 50, 140));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(layer.group.children.length >= 1, 'building vertices and center are outside the protected point');
  assert.equal(layer.checkCollision([{ pos: new Vector3(85, 50, 140), radius: 1 }]), null);
  assert.ok(layer.checkCollision([{ pos: new Vector3(90, 50, 140), radius: 1 }]));
  layer.dispose();

  const overlapping = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project: (latitude, longitude) => [longitude * 100000, -latitude * 100000],
    terrain,
    isRunwaySafetyArea: (x, z) => x < 1 && z > 200,
    archive: { getZxy: async zoom => zoom === 14 ? { data: buildingTile() } : undefined },
  });
  overlapping.update(new Vector3(85, 50, 140));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(overlapping.tiles.get(overlapping.wantedTiles[0].key)?.mesh ?? null, null, 'a footprint corner enters the safety area');
  overlapping.dispose();
});

test('an overview cell keeps its tallest building, not the first one in the tile', async () => {
  // A low podium listed first and a 120 m tower share one of the 96 x 96 cells.
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, 'building');
    layer.writeVarintField(15, 2);
    layer.writeVarintField(5, 4096);
    layer.writeStringField(3, 'height');
    layer.writeMessage(4, (_, value) => value.writeDoubleField(3, 120), null);
    layer.writeMessage(2, (_, feature) => {
      feature.writeVarintField(1, 1);
      feature.writeVarintField(3, 3);
      feature.writePackedVarint(4, squareGeometryCommands(1010, 1010, 60));
    }, null);
    layer.writeMessage(2, (_, feature) => {
      feature.writeVarintField(1, 2);
      feature.writePackedVarint(2, [0, 0]);
      feature.writeVarintField(3, 3);
      feature.writePackedVarint(4, squareGeometryCommands(1030, 1030, 20));
    }, null);
  }, null);
  const data = writer.finish();
  const layer = new GeographicBuildings({ terrain: { getHeight: () => 44 }, project: metreProjection,
    archive: { getZxy: async () => ({ data }) } });
  await layer.loadOverviewTile({ x: 2048, y: 2048, key: 'cell' });
  const { points, silhouettes } = layer.overviewTiles.get('cell');
  assert.equal(points.geometry.attributes.position.count, 1);
  silhouettes.geometry.computeBoundingBox();
  assert.equal(silhouettes.geometry.boundingBox.max.y, 44 + 120);
  layer.dispose();
});

test('a major-height proxy yields to its drawn detail at any range; lights and lower proxies keep the distance fade', async () => {
  for (const [height, expected] of [[120, 0], [9, 1]]) {
    const data = buildingTile(7, { height });
    const layer = new GeographicBuildings({ origin: { latitude: 0, longitude: 0 }, project: metreProjection,
      terrain: { getHeight: () => 44 }, archive: { getZxy: async () => ({ data }) } });
    await layer.loadOverviewTile({ x: 2048, y: 2048, key: '2048/2048' });
    await layer.load({ x: 8192, y: 8192, key: '8192/8192' });
    const { points, silhouettes } = layer.overviewTiles.get('2048/2048');
    const proxy = () => silhouettes.geometry.attributes.color.getW(0);
    const camera = new THREE.Vector3(0, 3000, 5000);
    layer.updateOverview(camera, 0, 1);
    assert.equal(proxy(), expected, `${height} m proxy beside drawn detail`);
    assert.equal(points.geometry.attributes.color.getW(0), 1, `${height} m light`);
    layer.tiles.get('8192/8192').tiers[0].visible = false;
    layer.updateOverview(camera, 0, 1);
    assert.equal(proxy(), 1, `${height} m proxy once detail is hidden`);
    layer.dispose();
  }
});

test('shares overview tiles between daytime silhouettes and night lights', async () => {
  const { Vector3 } = await import('three');
  const zooms = [];
  const layer = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project: (latitude, longitude) => [longitude * 100000, -latitude * 100000],
    terrain: { getHeight: () => 44 },
    archive: { getZxy: async zoom => {
      zooms.push(zoom);
      return { data: buildingTile() };
    } },
  });
  const cruise = new Vector3(85, 10000, 140);
  layer.update(cruise, cruise, 0.5);
  assert.equal(layer.material.emissiveIntensity, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(zooms, [12]);
  const points = layer.group.children.find(child => child.isPoints);
  const silhouettes = layer.group.children.find(child => child.isMesh);
  assert.equal(points.visible, false);
  assert.equal(silhouettes.visible, true);
  layer.update(cruise, cruise, -0.5);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(layer.material.emissiveIntensity > 0);
  assert.equal(points.visible, true);
  assert.equal(silhouettes.visible, false);
  assert.equal(layer.overviewTiles.get('2048/2048').points, points);
  assert.equal(layer.tiles.size, 0);
  assert.equal(layer.checkCollision([{ pos: cruise, radius: 10 }]), null);
  const above = cruise.clone().setY(16000);
  layer.update(above, above, 0.5);
  assert.equal(layer.group.children.length, 0);
  assert.equal(layer.overviewTiles.size, 0);
  layer.dispose();
});

test('keeps city lights during descent until matching details are ready and close', async () => {
  const { Vector3 } = await import('three');
  let finishDetail;
  const data = buildingTile();
  const layer = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project: (latitude, longitude) => [longitude * 100000, -latitude * 100000],
    terrain: { getHeight: () => 44 },
    archive: { getZxy: (zoom, x, y) => {
      if (zoom === 12) return Promise.resolve(x === 2048 && y === 2048 ? { data } : undefined);
      if (x === 8192 && y === 8192) return new Promise(resolve => { finishDetail = resolve; });
      return Promise.resolve(undefined);
    } },
  });
  const cruise = new Vector3(85, 10000, 140);
  layer.update(cruise, cruise, -0.5);
  await new Promise(resolve => setImmediate(resolve));
  const points = layer.group.children.find(child => child.isPoints);
  const opacity = () => points.geometry.attributes.color.getW(0);
  assert.equal(opacity(), 1);

  const middle = new Vector3(85, 1800, 140);
  layer.update(middle, middle, -0.5);
  assert.equal(layer.lightMaterial.opacity, 0.9);
  assert.equal(opacity(), 1);
  finishDetail({ data });
  await new Promise(resolve => setImmediate(resolve));
  layer.update(middle, middle, -0.5, 0.25);
  assert.ok(opacity() > 0.5 && opacity() < 1, 'overlap after the fine tile arrives');

  const close = new Vector3(85, 200, 140);
  for (let i = 0; i < 120; i++) layer.update(close, close, -0.5);
  assert.equal(opacity(), 0);
  layer.retainTiles([]);
  layer.update(close, close, -0.5);
  assert.equal(opacity(), 1, 'coarse glow returns immediately when the detail goes away');
  layer.dispose();
});

test('keeps daytime silhouettes until nearby detail is ready, then fades them', async () => {
  const { Vector3 } = await import('three');
  let finishDetail;
  const data = buildingTile();
  const layer = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project: (latitude, longitude) => [longitude * 100000, -latitude * 100000],
    terrain: { getHeight: () => 44 },
    archive: { getZxy: (zoom, x, y) => {
      if (zoom === 12) return Promise.resolve(x === 2048 && y === 2048 ? { data } : undefined);
      if (x === 8192 && y === 8192) return new Promise(resolve => { finishDetail = resolve; });
      return Promise.resolve(undefined);
    } },
  });
  const high = new Vector3(85, 5000, 140);
  layer.update(high);
  await new Promise(resolve => setImmediate(resolve));
  const proxy = layer.overviewTiles.get('2048/2048').silhouettes;
  const opacity = () => proxy.geometry.attributes.color.getW(0);
  const low = new Vector3(85, 200, 140);
  layer.update(low);
  assert.equal(opacity(), 1);
  finishDetail({ data });
  await new Promise(resolve => setImmediate(resolve));
  layer.update(low, low, 1, 0.25);
  assert.ok(opacity() > 0 && opacity() < 1);
  for (let i = 0; i < 120; i++) layer.update(low);
  assert.equal(opacity(), 0);
  layer.retainTiles([]);
  layer.update(low);
  assert.equal(opacity(), 1);
  layer.dispose();
});

test('building detail distances step down with quality and restore the full scene', () => {
  const buildings = new GeographicBuildings({
    origin: { latitude: 37.5, longitude: 127 },
    terrain: { getHeight: () => 0 },
  });
  const aircraft = new THREE.Vector3(0, 300, 0);
  const camera = new THREE.Vector3(20, 300, 0);
  const makeTile = offset => {
    const geometry = new THREE.BoxGeometry(20, 40, 20);
    geometry.translate(offset, 20, 0);
    geometry.computeBoundingBox();
    return { mesh: new THREE.Mesh(geometry, buildings.material) };
  };
  const tiles = buildings.tilesNear(aircraft);
  const center = makeTile(0), border = makeTile(150), middle = makeTile(500), far = makeTile(850);
  buildings.tiles.set(tiles[0].key, center);
  buildings.tiles.set(tiles[1].key, border);
  buildings.tiles.set(tiles[2].key, middle);
  buildings.tiles.set(tiles[3].key, far);
  buildings.retryAt = new Map(tiles.map(tile => [tile.key, Infinity]));
  buildings.overviewRetryAt = Infinity;
  buildings.update(aircraft, camera, 1, 1 / 60, 'ultraLow');
  assert.deepEqual([center, border, middle, far].map(tile => tile.mesh.visible), [true, true, false, false]);
  assert.equal(buildings.silhouetteMaterial.opacity, 0);
  assert.equal(buildings.tiles.size, 4);
  buildings.update(aircraft, camera, 1, 1 / 60, 'performance');
  assert.deepEqual([center, border, middle, far].map(tile => tile.mesh.visible), [true, true, true, false]);
  assert.equal(buildings.silhouetteMaterial.opacity, 1);
  buildings.update(aircraft, camera, 1, 1 / 60, 'balanced');
  assert.ok([center, border, middle, far].every(tile => tile.mesh.visible));
  assert.equal(buildings.silhouetteMaterial.opacity, 1);
  buildings.dispose();
});

function encodeZigZag(n) {
  return (n << 1) ^ (n >> 31);
}

function squareGeometryCommands(x, y, size) {
  return [
    9, encodeZigZag(x), encodeZigZag(y),
    (3 << 3) | 2,
    encodeZigZag(size), encodeZigZag(0),
    encodeZigZag(0), encodeZigZag(size),
    encodeZigZag(-size), encodeZigZag(0),
    15,
  ];
}

function tieredBuildingTile() {
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, 'building');
    layer.writeVarintField(15, 2);
    layer.writeVarintField(5, 4096);
    layer.writeStringField(3, 'height');
    layer.writeMessage(4, (_, value) => value.writeDoubleField(3, 40), null);
    layer.writeMessage(4, (_, value) => value.writeDoubleField(3, 15), null);
    layer.writeMessage(4, (_, value) => value.writeDoubleField(3, 6), null);
    // Tier 0 (major): 40 m tall
    layer.writeMessage(2, (_, feature) => {
      feature.writePackedVarint(2, [0, 0]);
      feature.writeVarintField(3, 3);
      feature.writePackedVarint(4, squareGeometryCommands(100, 100, 40));
    }, null);
    // Tier 1 (medium): 15 m tall, ~15x15 m footprint (~225 m^2)
    layer.writeMessage(2, (_, feature) => {
      feature.writePackedVarint(2, [0, 1]);
      feature.writeVarintField(3, 3);
      feature.writePackedVarint(4, squareGeometryCommands(400, 100, 26));
    }, null);
    // Tier 2 (minor): 6 m tall, ~7x7 m footprint (~49 m^2)
    layer.writeMessage(2, (_, feature) => {
      feature.writePackedVarint(2, [0, 2]);
      feature.writeVarintField(3, 3);
      feature.writePackedVarint(4, squareGeometryCommands(700, 100, 12));
    }, null);
  }, null);
  return writer.finish();
}

test('classifies building tiers by height and footprint area and maps AGL bands', () => {
  assert.equal(BUILDING_DETAIL_TIERS.length, 3);
  assert.equal(classifyBuildingTier(25, 20), 0);
  assert.equal(classifyBuildingTier(8, 1200), 0);
  assert.equal(classifyBuildingTier(12, 50), 1);
  assert.equal(classifyBuildingTier(8, 250), 1);
  assert.equal(classifyBuildingTier(9, 80), 2);

  assert.equal(maxBuildingTierForAgl(3600), -1);
  assert.equal(maxBuildingTierForAgl(3048), 0); // 10,000 ft: major only
  assert.equal(maxBuildingTierForAgl(1200), 1); // medium + major
  assert.equal(maxBuildingTierForAgl(400), 2); // all 3 tiers
});

test('splits tile buildings into three tiers and respects minTier/maxTier bounds', () => {
  const project = (latitude, longitude) => [longitude * 100000, -latitude * 100000];
  const tile = { x: 8192, y: 8192 };
  const terrain = { getHeight: () => 44 };
  const data = tieredBuildingTile();

  const all = buildGeographicBuildingTiers(data, tile, project, terrain);
  assert.deepEqual(all.counts, [1, 1, 1]);
  assert.ok(all.geometries.every(Boolean));
  all.geometries.forEach(geometry => geometry.dispose());

  const majorOnly = buildGeographicBuildingTiers(data, tile, project, terrain, () => false, null, [], {
    minTier: 0, maxTier: 0,
  });
  assert.deepEqual(majorOnly.counts, [1, 0, 0]);
  assert.ok(majorOnly.geometries[0]);
  assert.equal(majorOnly.geometries[1], null);
  assert.equal(majorOnly.geometries[2], null);
  majorOnly.geometries[0].dispose();
});

test('lazily upgrades building tiers on descent without refetching and hides minor tiers when climbing', async () => {
  const { Vector3 } = await import('three');
  let fetchCount = 0;
  const data = tieredBuildingTile();
  const project = (latitude, longitude) => [longitude * 100000, -latitude * 100000];
  const terrain = { getHeight: () => 44 };
  const layer = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project,
    terrain,
    archive: {
      getZxy: async (zoom, x, y) => {
        if (zoom !== 14 || x !== 8192 || y !== 8192) return undefined;
        fetchCount++;
        return { data };
      },
    },
  });

  // At 10,000 ft (~3,048 m AGL): only Tier 0 (major) is built and visible.
  const cruise = new Vector3(100, 3092, 100);
  layer.update(cruise, cruise, 1, 1 / 60);
  await new Promise(resolve => setImmediate(resolve));
  layer.update(cruise, cruise, 1, 1 / 60);
  assert.equal(fetchCount, 1);
  const entry = layer.tiles.get('8192/8192');
  assert.equal(entry.builtMaxTier, 0);
  assert.ok(entry.decodedFeatures);
  assert.ok(entry.tiers[0]?.visible);
  assert.equal(entry.tiers[1], null);
  assert.equal(entry.tiers[2], null);
  assert.equal(layer.tierMaterials[1].opacity, 0);
  assert.equal(layer.tierMaterials[2].opacity, 0);

  // Descend into Tier 1 fade band (~1,350 m AGL): lazily upgrades Tier 1 without refetching.
  const approach = new Vector3(100, 1394, 100);
  layer.update(approach, approach, 1, 1 / 60);
  assert.equal(fetchCount, 1);
  assert.equal(entry.builtMaxTier, 1);
  assert.ok(entry.decodedFeatures);
  assert.ok(entry.tiers[1]?.visible);
  assert.equal(entry.tiers[2], null);
  assert.ok(layer.tierMaterials[1].opacity > 0 && layer.tierMaterials[1].opacity < 1);
  assert.equal(layer.tierMaterials[2].opacity, 0);

  // Descend into Tier 2 fade band (~525 m AGL): lazily upgrades Tier 2, frees decodedFeatures, enables collision.
  const low = new Vector3(100, 569, 100);
  layer.update(low, low, 1, 1 / 60);
  assert.equal(fetchCount, 1);
  assert.equal(entry.builtMaxTier, 2);
  assert.equal(entry.decodedFeatures, null);
  assert.equal(entry.rawData, null);
  assert.ok(entry.tiers[2]?.visible);
  assert.ok(layer.tierMaterials[2].opacity > 0 && layer.tierMaterials[2].opacity < 1);

  const minorBox = entry.tiers[2].geometry.boundingBox;
  const minorCenter = new Vector3(
    (minorBox.min.x + minorBox.max.x) / 2,
    47,
    (minorBox.min.z + minorBox.max.z) / 2,
  );
  assert.ok(layer.checkCollision([{ pos: minorCenter, radius: 1 }]), 'upgraded minor tier participates in collision');

  // Climb back to 2,500 m AGL: medium and minor meshes hide while major stays visible.
  const climb = new Vector3(100, 2544, 100);
  layer.update(climb, climb, 1, 1 / 60);
  assert.equal(entry.tiers[0].visible, true);
  assert.equal(entry.tiers[1].visible, false);
  assert.equal(entry.tiers[2].visible, false);
  layer.dispose();
});

function rectangleGeometryCommands(x, y, width, depth) {
  return [
    9, encodeZigZag(x), encodeZigZag(y),
    (3 << 3) | 2,
    encodeZigZag(width), encodeZigZag(0),
    encodeZigZag(0), encodeZigZag(depth),
    encodeZigZag(-width), encodeZigZag(0),
    15,
  ];
}

// One building per detail tier: a flat-roofed 40 m tower, a 15 m block and a
// 6 m mapped-gable house, the two pilot-area roof forms in miniature.
function lodSampleTile() {
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, 'building');
    layer.writeVarintField(15, 2);
    layer.writeVarintField(5, 4096);
    layer.writeStringField(3, 'height');
    layer.writeStringField(3, 'roof_shape');
    for (const height of [40, 15, 6]) layer.writeMessage(4, (_, value) => value.writeDoubleField(3, height), null);
    layer.writeMessage(4, (_, value) => value.writeStringField(1, 'gabled'), null);
    const features = [
      [[0, 0], squareGeometryCommands(100, 100, 40)],
      [[0, 1], squareGeometryCommands(400, 100, 26)],
      [[0, 2, 1, 3], rectangleGeometryCommands(700, 100, 24, 12)],
    ];
    for (const [id, [tags, geometry]] of features.entries()) {
      layer.writeMessage(2, (_, feature) => {
        feature.writeVarintField(1, id + 1);
        feature.writePackedVarint(2, tags);
        feature.writeVarintField(3, 3);
        feature.writePackedVarint(4, geometry);
      }, null);
    }
  }, null);
  return writer.finish();
}

test('each tier is collidable before the aircraft can descend to its tallest roof', () => {
  for (let t = 1; t < BUILDING_DETAIL_TIERS.length; t++) {
    // A building lands in tier t only when it is lower than tier t - 1's minimum height.
    assert.ok(BUILDING_DETAIL_TIERS[t].prefetchAgl > BUILDING_DETAIL_TIERS[t - 1].minHeight);
    assert.ok(BUILDING_DETAIL_TIERS[t].prefetchAgl >= BUILDING_DETAIL_TIERS[t].maxAgl);
  }
});

test('collision follows the rendered roofs and walls through every LOD transition', async () => {
  const ground = 44;
  const tile = { x: 8192, y: 8192 };
  const key = '8192/8192';
  const data = lodSampleTile();
  const terrain = { getHeight: () => ground };
  const reference = buildGeographicBuildingTiers(data, tile, metreProjection, terrain);
  assert.deepEqual(reference.counts, [1, 1, 1]);
  const footprints = reference.geometries.map(geometry => {
    geometry.computeBoundingBox();
    const box = geometry.boundingBox.clone();
    geometry.dispose();
    return box;
  });
  const layer = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project: metreProjection,
    terrain,
    archive: { getZxy: async (zoom, x, y) => zoom === 14 && x === tile.x && y === tile.y ? { data } : undefined },
  });
  const hits = (pos, radius) => Boolean(layer.checkCollision([{ pos, radius }]));
  const raycaster = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const renderedTop = (entry, x, z) => {
    raycaster.set(new THREE.Vector3(x, 10000, z), down);
    const [hit] = raycaster.intersectObjects(entry.tiers.filter(Boolean), false);
    return hit?.point.y ?? null;
  };
  const interior = box => [0.2, 0.5, 0.8].flatMap(u => [0.2, 0.5, 0.8].map(v => [
    THREE.MathUtils.lerp(box.min.x + 1, box.max.x - 1, u),
    THREE.MathUtils.lerp(box.min.z + 1, box.max.z - 1, v),
  ]));
  const wallProbes = box => {
    const midX = (box.min.x + box.max.x) / 2;
    const midZ = (box.min.z + box.max.z) / 2;
    return offset => [
      [box.min.x - offset, midZ], [box.max.x + offset, midZ],
      [midX, box.min.z - offset], [midX, box.max.z + offset],
    ];
  };
  const colliderCount = entry => new Set([...entry.collisionCells.values()].flat()).size;

  const stages = [
    { agl: 3048, built: [0] },
    { agl: 1350, built: [0, 1] },
    { agl: 525, built: [0, 1, 2] },
    { agl: 20, built: [0, 1, 2] },
  ];
  for (const [index, { agl, built }] of stages.entries()) {
    const aircraft = new THREE.Vector3(100, ground + agl, 100);
    layer.update(aircraft, aircraft, 1, 1 / 60);
    if (index === 0) {
      await new Promise(resolve => setImmediate(resolve));
      layer.update(aircraft, aircraft, 1, 1 / 60);
    }
    const entry = layer.tiles.get(key);
    assert.equal(colliderCount(entry), built.length, `${agl} m AGL: one collider per built building`);
    for (const [t, box] of footprints.entries()) {
      const label = `${agl} m AGL, tier ${t}`;
      const wall = wallProbes(box);
      if (!built.includes(t)) {
        // Neither drawn nor solid: the probe passes where the building will appear.
        assert.equal(entry.tiers[t], null, label);
        for (const [x, z] of interior(box)) assert.equal(hits(new THREE.Vector3(x, ground + 2, z), 0.5), false, label);
        continue;
      }
      assert.ok(entry.tiers[t]?.visible && layer.tierMaterials[t].opacity > 0, `${label}: drawn`);
      let lowestTop = Infinity;
      for (const [x, z] of interior(box)) {
        const top = renderedTop(entry, x, z);
        assert.ok(top > ground, `${label}: roof drawn at ${x},${z}`);
        lowestTop = Math.min(lowestTop, top);
        assert.equal(hits(new THREE.Vector3(x, top - 0.6, z), 0.25), true, `${label}: below roof`);
        assert.equal(hits(new THREE.Vector3(x, top + 0.6, z), 0.25), false, `${label}: above roof`);
      }
      const wallY = (ground + lowestTop) / 2;
      for (const [x, z] of wall(0.3)) assert.equal(hits(new THREE.Vector3(x, wallY, z), 0.5), true, `${label}: wall`);
      for (const [x, z] of wall(2)) assert.equal(hits(new THREE.Vector3(x, wallY, z), 0.5), false, `${label}: clear`);
    }
  }
  // The gabled house collides along its slopes, not across the box above its eaves.
  const entry = layer.tiles.get(key);
  const house = footprints[2];
  const gable = [...entry.collisionCells.values()].flat().find(collider => collider.pitchedRoof)?.pitchedRoof;
  assert.ok(gable, 'minor house keeps its mapped gable');
  const corner = new THREE.Vector3(house.min.x + 0.3, house.max.y - 0.3, house.min.z + 0.3);
  assert.ok(corner.y > gable.eave);
  assert.equal(renderedTop(entry, corner.x, corner.z) < corner.y, true);
  assert.equal(hits(corner, 0.1), false);
  layer.dispose();
});

test('overview silhouettes are not solid; detail meshes and colliders arrive together', async () => {
  const ground = 44;
  let finishDetail;
  const data = buildingTile();
  const layer = new GeographicBuildings({
    origin: { latitude: 0, longitude: 0 },
    project: metreProjection,
    terrain: { getHeight: () => ground },
    archive: { getZxy: (zoom, x, y) => {
      if (zoom === 12) return Promise.resolve(x === 2048 && y === 2048 ? { data } : undefined);
      if (x === 8192 && y === 8192) return new Promise(resolve => { finishDetail = resolve; });
      return Promise.resolve(undefined);
    } },
  });
  const high = new THREE.Vector3(85, 5000, 140);
  layer.update(high);
  await new Promise(resolve => setImmediate(resolve));
  const silhouettes = layer.overviewTiles.get('2048/2048').silhouettes;
  const low = new THREE.Vector3(85, ground + 6, 140);
  layer.update(low);
  assert.ok(silhouettes.visible && silhouettes.geometry.attributes.color.getW(0) === 1);
  assert.equal(layer.tiles.has('8192/8192'), false);
  assert.equal(layer.checkCollision([{ pos: low, radius: 1 }]), null, 'a silhouette alone does not collide');
  finishDetail({ data });
  await new Promise(resolve => setImmediate(resolve));
  const entry = layer.tiles.get('8192/8192');
  assert.ok(entry.tiers.some(Boolean));
  assert.ok(layer.checkCollision([{ pos: low, radius: 1 }]), 'collider is live as soon as the mesh exists');
  layer.update(low);
  assert.ok(entry.tiers.some(mesh => mesh?.visible));
  layer.dispose();
});

test('sea-level reclaimed land keeps buildings and colliders while mapped sea stays empty', () => {
  // Posco Tower, central Songdo: the streamed DEM reads 0 m over land reclaimed after its survey.
  const tile = wgs84ToTile(37.389265, 126.644202, 14);
  const project = (lat, lon) => [(lon - 126.644202) * 88000, (37.389265 - lat) * 111000];
  const data = buildingTile(31, { class: 'office', height: 305 });
  const land = [];
  const geometry = buildGeographicBuildingTile(data, tile, project,
    { getHeight: () => 0, isWater: () => false }, undefined, land);
  assert.ok(geometry, 'unmapped-water land at 0 m builds');
  assert.equal(land.length, 1);
  assert.equal(land[0].low, 0);
  assert.equal(land[0].roof, 305);
  geometry.dispose();
  const sea = [];
  assert.equal(buildGeographicBuildingTile(data, tile, project,
    { getHeight: () => 0, isWater: () => true }, undefined, sea), null);
  assert.equal(sea.length, 0, 'mapped sea gets no collider');
  // Without a water mask the DEM alone still treats 0 m as sea.
  assert.equal(buildGeographicBuildingTile(data, tile, project, { getHeight: () => 0 }), null);
});

test('loads up to maxConcurrentLoads tiles in parallel and prioritizes travel direction', async () => {
  const { Vector3 } = await import('three');
  const terrain = { getHeight: () => 10 };
  const requested = [];
  const layer = new GeographicBuildings({
    origin: { latitude: 35.55, longitude: 139.78 },
    project: (lat, lon) => [(lon - 139.78) * 90000, -(lat - 35.55) * 111000],
    terrain,
    archive: {
      getZxy: async (z, x, y) => {
        if (z === 14) requested.push([x, y]);
        return undefined;
      },
    },
  });
  layer.update(new Vector3(0, 100, 0));
  assert.equal(requested.length, 3, 'starts 3 concurrent building tile loads');
  layer.tiles.clear();
  layer.pendingLoads.clear();
  layer.retryAt.clear();
  requested.length = 0;

  // Move east (+X) before requesting tiles so east neighbors are prioritized ahead of west.
  layer.update(new Vector3(200, 100, 0));
  const ordered = layer.tilesAround(new Vector3(200, 100, 0), 14);
  assert.equal(ordered[0].dx, 0);
  assert.equal(ordered[0].dy, 0);
  assert.equal(ordered[1].dx, 1, 'forward east tile is prioritized ahead of rear west tile');
  assert.equal(ordered[ordered.length - 1].dx, -1, 'rear west tile is last');
  layer.dispose();
});
