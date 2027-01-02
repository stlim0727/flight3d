import assert from 'node:assert/strict';
import test from 'node:test';
import { BoxGeometry, Group, Mesh, PerspectiveCamera, PlaneGeometry, Raycaster, ShaderLib, Texture, UniformsUtils, Vector3, Vector4 } from 'three';
import { applyTerrainMaterialQuality, applyWaterMaskToGeometry, buildLocalImageryGeometry, buildOpenTerrainTile, buildReducedTerrainGeometry, decodeTerrarium, OpenWorldTerrain, repairElevationSpikes, updateOpenWorldTerrain } from '../src/environment/OpenWorldTerrain.js';
import { tileToWgs84, wgs84ToLocal } from '../src/geospatial/TileCoordinateSystem.js';
import { UnifiedWorld, REGION_EXTENTS } from '../src/world/UnifiedWorld.js';
import { createWorldAirportFacade } from '../src/world/WorldAirportFacade.js';

const origin = { latitude: 37.55, longitude: 126.98 };
const x = 1746, y = 793;
const flat = height => new Float32Array(256 ** 2).fill(height);

test('high-altitude backdrop loads nine coarse visual-only tiles and hides on descent', async () => {
  const requests = [];
  const imageryCache = {
    getTileImage: async (...coordinate) => {
      requests.push(coordinate);
      return { width: 256, height: 256 };
    },
    dispose() {},
  };
  const world = new OpenWorldTerrain({ origin, imageryCache });
  const raster = flat(100);
  world.raster = async () => raster;
  const position = new Vector3(0, 5000, 0);
  world.updateFarTerrain(position, null, 0);
  assert.equal(requests.length, 0);
  assert.equal(world.farGroup.visible, false);

  position.y = 12192;
  for (let i = 0; i < 10; i++) {
    world.updateFarTerrain(position, null, 0);
    await world.farPending;
  }
  assert.equal(requests.length, 9);
  assert.ok(requests.every(([level]) => level === 8));
  assert.equal(world.farTiles.size, 9);
  assert.equal(world.farGroup.children[0].geometry.index.count / 3, 2048);
  assert.equal(world.sample(position.x, position.z), undefined);

  position.y = 5000;
  world.updateFarTerrain(position, null, 0);
  assert.equal(world.farGroup.visible, false);
  world.dispose();
  assert.equal(world.farTiles.size, 0);
});

test('decodes signed Terrarium heights with sub-meter precision', () => {
  assert.deepEqual([...decodeTerrarium(Uint8Array.from([128, 13, 128, 255, 127, 246, 0, 255]))], [13.5, -10]);
});

test('repairElevationSpikes repairs isolated ±256 m spikes on edges, corners, near-edges, and interior', () => {
  const raster = flat(10);
  // Corner, edge, near-edge even row/col (254), and interior even/odd indices.
  const spikeIndices = [
    0,                     // (0, 0) corner
    255,                   // (0, 255) corner
    255 * 256 + 255,       // (255, 255) corner
    12,                    // (0, 12) north edge
    255 * 256 + 12,        // (255, 12) south edge
    12 * 256,              // (12, 0) west edge
    12 * 256 + 255,        // (12, 255) east edge
    254 * 256 + 20,        // (254, 20) previously skipped even near-edge row
    20 * 256 + 254,        // (20, 254) previously skipped even near-edge col
    100 * 256 + 100,       // interior even
    101 * 256 + 100,       // interior odd
  ];
  for (let i = 0; i < spikeIndices.length; i++) {
    raster[spikeIndices[i]] = i % 2 === 0 ? 10 + 256 : 10 - 256;
  }
  const repaired = repairElevationSpikes(raster);
  for (const idx of spikeIndices) {
    assert.equal(repaired[idx], 10, `expected spike at index ${idx} to be repaired`);
  }
});

test('repairElevationSpikes uses exact odd median on tile edges and preserves real edge cliffs', () => {
  const edgeSpike = flat(10);
  edgeSpike[0 * 256 + 19] = 12;
  edgeSpike[0 * 256 + 21] = 14;
  edgeSpike[1 * 256 + 19] = 10;
  edgeSpike[1 * 256 + 20] = 11;
  edgeSpike[1 * 256 + 21] = 15;
  edgeSpike[0 * 256 + 20] = 266; // sorted neighbors: [10, 11, 12, 14, 15] -> median is 12
  assert.equal(repairElevationSpikes(edgeSpike)[20], 12);

  // Continuous high cliff/plateau along the north edge must stay intact.
  const ridge = flat(10);
  for (let row = 0; row <= 2; row++) {
    for (let col = 40; col <= 60; col++) ridge[row * 256 + col] = 260;
  }
  const repairedRidge = repairElevationSpikes(ridge);
  for (let col = 41; col <= 59; col++) {
    assert.equal(repairedRidge[col], 260);
  }
});

test('repairElevationSpikes repairs multi-pixel DEM ringing clusters while preserving continuous steep slopes', () => {
  const coastal = flat(10);
  // Multi-pixel cluster matching AWS Terrarium RPMN 11/1705/995 ringing blunder.
  const cluster = [
    [73, 83, 340], [73, 84, 615], [73, 85, 120],
    [74, 83, 479], [74, 84, 674], [74, 85, 177],
    [72, 83, -124], [72, 84, -227], [72, 87, -236], [72, 88, -311],
  ];
  for (const [r, c, h] of cluster) coastal[r * 256 + c] = h;
  const repaired = repairElevationSpikes(coastal);
  for (const [r, c] of [[73, 83], [74, 83], [74, 84], [72, 84], [72, 87], [72, 88]]) {
    assert.ok(Math.abs(repaired[r * 256 + c] - 10) < 25, `expected (${r},${c}) near 10 m, got ${repaired[r * 256 + c]}`);
  }
  assert.ok(Math.abs(repaired[73 * 256 + 84] - 10) < 160, `expected (73,84) strongly reduced from 615 m, got ${repaired[73 * 256 + 84]}`);

  // Compact positive landform (3×3 butte at 260 m on 10 m flat ground) has
  // no opposite-sign ringing pit nearby and must be preserved.
  const butte = flat(10);
  for (let r = 100; r <= 102; r++) {
    for (let c = 100; c <= 102; c++) butte[r * 256 + c] = 260;
  }
  const repairedButte = repairElevationSpikes(butte);
  for (let r = 100; r <= 102; r++) {
    for (let c = 100; c <= 102; c++) assert.equal(repairedButte[r * 256 + c], 260);
  }

  // Continuous steep mountain slope (~150 m per pixel) must remain unchanged.
  const slope = new Float32Array(256 ** 2);
  for (let r = 0; r < 256; r++) {
    for (let c = 0; c < 256; c++) slope[r * 256 + c] = 2000 + c * 150;
  }
  const repairedSlope = repairElevationSpikes(slope);
  assert.equal(repairedSlope[100 * 256 + 100], slope[100 * 256 + 100]);
  assert.equal(repairedSlope[100 * 256 + 150], slope[100 * 256 + 150]);
});

test('repairElevationSpikes repairs moderate coastal ringing spikes like RJTT 11/1819/807', () => {
  const coastal = flat(0);
  // Mirrors the AWS Terrarium 11/1819/807 Kawasaki/Tokyo Bay ringing clusters:
  // a 227 m spike with shallow -36 m pits inside r=3 and -83 m at r=4, plus a
  // second cluster where repairing +242..283 / -157 in pass 0 previously hid
  // the opposite-sign evidence for adjacent +103..110 m ringing spikes.
  const cluster1 = [
    [146, 22, 60], [147, 21, -36], [147, 22, 67], [147, 23, 227],
    [148, 21, -36], [148, 22, 47], [148, 23, 200],
    [149, 23, 66], [149, 24, 99], [149, 25, 80],
    [150, 23, -35], [150, 24, -72], [151, 24, -83], [151, 25, 93],
    [152, 24, -67], [152, 25, 117], [153, 24, -103], [154, 24, -97],
    [155, 26, 118], [156, 26, -38], [157, 27, -49],
  ];
  const cluster2 = [
    [195, 26, -68], [195, 27, -84], [196, 26, 50], [196, 27, 110], [196, 28, 86],
    [197, 26, 242], [197, 28, 260], [198, 26, 283], [198, 28, 187],
    [199, 26, 103], [200, 26, -157], [201, 25, -118],
  ];
  for (const [r, c, h] of [...cluster1, ...cluster2]) coastal[r * 256 + c] = h;
  const repaired = repairElevationSpikes(coastal);
  for (const [r, c] of [[147, 23], [148, 23], [155, 26], [196, 27], [197, 26], [198, 26], [199, 26]]) {
    assert.ok(Math.abs(repaired[r * 256 + c]) < 40, `expected (${r},${c}) near 0 m, got ${repaired[r * 256 + c]}`);
  }
});

test('samples the rendered triangles and honors mapped water and the airport exclusion', () => {
  const protectedAreas = [[-30, -30, 30, 30]];
  const world = new OpenWorldTerrain({ origin, protectedAreas });
  const raster = Float32Array.from({ length: 256 ** 2 }, (_, i) => 40 + (i % 256) / 2 + Math.floor(i / 256) / 4);
  const water = new Uint8ClampedArray(256 ** 2 * 4);
  const u = 0.54, v = 0.41;
  water[(Math.floor(v * 256) * 256 + Math.floor(u * 256)) * 4 + 3] = 255;
  const { geometry } = buildOpenTerrainTile({
    x, y, raster, east: flat(35), south: flat(35), southeast: flat(35),
    water, project: world.project, protectedAreas,
  });
  assert.equal(buildReducedTerrainGeometry(geometry), null);
  const mesh = new Mesh(geometry);
  world.tiles.set(`${x}/${y}`, { mesh, water });
  const { latitude, longitude } = tileToWgs84(x + u, y + v, 11);
  const [px, pz] = world.project(latitude, longitude);
  const hit = new Raycaster(new Vector3(px, 1000, pz), new Vector3(0, -1, 0)).intersectObject(mesh)[0];
  assert.ok(hit);
  const result = world.sample(px, pz);
  assert.equal(result.water, true);
  assert.ok(Math.abs(result.height - hit.point.y) < 0.01);
  assert.equal(world.sample(0, 0), undefined);
  assert.equal(world.readyAt(0, 0), true);
  assert.equal(new Raycaster(new Vector3(0, 1000, 0), new Vector3(0, -1, 0)).intersectObject(mesh).length, 0);
  world.dispose();
});

test('neighbor tiles share the same edge heights', () => {
  const world = new OpenWorldTerrain({ origin });
  const raster = flat(30), east = flat(80), south = flat(25), southeast = flat(90);
  const left = buildOpenTerrainTile({ x, y, raster, east, south, southeast, project: world.project }).geometry;
  const right = buildOpenTerrainTile({
    x: x + 1, y, raster: east, east: flat(70), south: southeast, southeast: flat(50), project: world.project,
  }).geometry;
  for (let row = 0; row < 129; row++) {
    const a = new Vector3().fromBufferAttribute(left.attributes.position, row * 129 + 128);
    const b = new Vector3().fromBufferAttribute(right.attributes.position, row * 129);
    assert.deepEqual(a.toArray(), b.toArray());
  }
  left.dispose();
  right.dispose();
  world.dispose();
});

test('reduced terrain preserves tile seams and the full-resolution collision surface', () => {
  const world = new OpenWorldTerrain({ origin });
  const raster = Float32Array.from({ length: 256 ** 2 }, (_, index) => 30 + index % 11);
  const full = buildOpenTerrainTile({
    x, y, raster, east: flat(80), south: flat(25), southeast: flat(90), project: world.project,
  }).geometry;
  const tile = { mesh: new Mesh(full), fullGeometry: full };
  world.tiles.set(`${x}/${y}`, tile);
  const point = tileToWgs84(x + .3, y + .4, 11);
  const xy = world.project(point.latitude, point.longitude);
  const sample = world.sample(...xy);
  assert.ok(sample);
  world.reducedGeometry = true;
  world.updateRenderGeometry(tile, `${x}/${y}`);
  const reduced = tile.mesh.geometry;
  assert.ok(reduced.index.count < full.index.count / 8);
  assert.equal(reduced.attributes.position, full.attributes.position);
  const used = new Set(reduced.index.array);
  for (let i = 0; i < 129; i++) {
    assert.ok(used.has(i) && used.has(128 * 129 + i));
    assert.ok(used.has(i * 129) && used.has(i * 129 + 128));
  }
  assert.deepEqual(world.sample(...xy), sample);
  world.detailedKey = `${x}/${y}`;
  world.updateRenderGeometry(tile, `${x}/${y}`);
  assert.equal(tile.mesh.geometry, full);
  world.reducedGeometry = false;
  world.updateRenderGeometry(tile, `${x}/${y}`);
  assert.equal(tile.mesh.geometry, full);
  world.dispose();
});

test('prioritizes visible imagery at cruise altitude and fades back to the base map', () => {
  const world = new OpenWorldTerrain({ origin });
  const camera = new PerspectiveCamera(55, 16 / 9, 1, 100000);
  camera.position.y = 4000;
  camera.lookAt(0, 0, -10000);
  const baseMap = { dispose() {} };
  let released = false;
  const detailMap = { dispose() { released = true; } };
  const key = `${x}/${y}`;
  const front = new Mesh(new BoxGeometry(12000, 100, 12000));
  front.position.z = -10000;
  front.material.map = baseMap;
  const behind = new Mesh(new BoxGeometry(4000, 100, 4000));
  behind.position.z = 10000;
  const detail = { map: { value: detailMap }, blend: { value: 0 } };
  world.tiles.set(key, { mesh: front, baseMap, detailMap, detail, detailLevel: 14, detailUpdatedAt: 0 });
  world.tiles.set(`${x + 1}/${y}`, { mesh: behind });
  world.updateImageryDetail(camera, 1080, 350);
  assert.equal(world.detailWanted.get(key), 14);
  assert.equal(world.detailWanted.has(`${x + 1}/${y}`), false);
  assert.equal(detail.blend.value, 1);
  camera.lookAt(0, 4000, 10000);
  world.updateImageryDetail(camera, 1080, 550);
  assert.equal(world.detailWanted.has(key), true);
  assert.equal(detail.blend.value, 1);
  world.updateImageryDetail(camera, 1080, 1250);
  world.updateImageryDetail(camera, 1080, 1450);
  assert.equal(world.detailWanted.has(key), false);
  assert.ok(detail.blend.value > 0 && detail.blend.value < 1);
  assert.equal(released, false);
  world.updateImageryDetail(camera, 1080, 1800);
  assert.equal(released, true);
  assert.equal(front.material.map, baseMap);
  world.dispose();
});

test('holds the high-detail slot when straight flight changes tile ranking', () => {
  const world = new OpenWorldTerrain({
    origin,
    imageryBudget: { detailTileLimit: 4, highDetailTileLimit: 1, ultraDetailTileLimit: 0 },
  });
  const camera = new PerspectiveCamera(55, 2, 1, 100000);
  camera.position.set(0, 4000, 0);
  camera.lookAt(0, 4000, -10000);
  const first = new Mesh(new BoxGeometry(5000, 100, 5000));
  const next = new Mesh(new BoxGeometry(8000, 100, 8000));
  first.position.set(-3000, 0, -10000);
  next.position.set(3000, 0, -18000);
  world.tiles.set('first', { mesh: first });
  world.tiles.set('next', { mesh: next });
  world.updateImageryDetail(camera, 1080, 200);
  assert.equal(world.detailWanted.get('first'), 13);
  assert.equal(world.detailWanted.get('next'), 12);

  camera.position.z = -6000;
  world.updateImageryDetail(camera, 1080, 400);
  // Both tiles are still visible. Reduce the first tile's projected size by
  // continuing forward past it, while keeping the heading fixed.
  camera.position.z = -12000;
  world.updateImageryDetail(camera, 1080, 600);
  assert.ok(world.tiles.get('next').imageryPriority > world.tiles.get('first').imageryPriority);
  assert.equal(world.detailWanted.get('first'), 13);
  assert.equal(world.detailWanted.get('next'), 12);
  world.updateImageryDetail(camera, 1080, 1500);
  assert.equal(world.detailWanted.get('first'), undefined);
  assert.equal(world.detailWanted.get('next'), 13);
  world.dispose();
});

test('the foreground can reclaim a retained high-resolution slot after crossing a tile seam', () => {
  const world = new OpenWorldTerrain({ origin });
  world.setImageryQuality('performance', 4);
  const camera = new PerspectiveCamera(60, 1.6, 1, 45000);
  camera.position.set(0, 307, 300);
  const tile = z => {
    const mesh = new Mesh(new BoxGeometry(15000, 10, 15000));
    mesh.position.z = z;
    return { mesh, bounds: [-7500, z - 7500, 7500, z + 7500] };
  };
  world.tiles.set('behind', tile(7500));
  world.tiles.set('ahead', tile(-7500));
  world.updateImageryDetail(camera, 720, 200);
  assert.equal(world.detailWanted.get('behind'), 13);
  camera.position.z = -20;
  world.updateImageryDetail(camera, 720, 400);
  assert.equal(world.detailWanted.get('behind'), 13);
  camera.position.z = -600;
  world.updateImageryDetail(camera, 720, 600);
  assert.equal(world.detailWanted.get('ahead'), 13);
  assert.equal(world.detailWanted.get('behind'), 12);
  world.dispose();
});

test('scales multi-tile z13/z14 detail budget and anisotropy with render quality', () => {
  const world = new OpenWorldTerrain({ origin });
  const camera = new PerspectiveCamera(55, 2, 1, 100000);
  camera.position.set(0, 2000, 0);
  camera.lookAt(0, 0, -12000);
  const near = new Mesh(new BoxGeometry(9000, 100, 9000));
  const midA = new Mesh(new BoxGeometry(8000, 100, 8000));
  const midB = new Mesh(new BoxGeometry(8000, 100, 8000));
  near.position.set(0, 0, -7000);
  midA.position.set(-6000, 0, -15000);
  midB.position.set(6000, 0, -15000);
  world.tiles.set('near', { mesh: near });
  world.tiles.set('midA', { mesh: midA });
  world.tiles.set('midB', { mesh: midB });

  world.setImageryQuality('balanced', 16);
  assert.equal(world.imageryBudget.anisotropy, 8);
  world.updateImageryDetail(camera, 1080, 200);
  assert.equal(world.detailWanted.get('near'), 14);
  assert.equal(world.detailWanted.get('midA'), 13);
  assert.equal(world.detailWanted.get('midB'), 13);

  // Lowering quality while tiles remain visible must immediately reconcile retained selections.
  world.setImageryQuality('performance', 4);
  assert.equal(world.imageryBudget.anisotropy, 4);
  world.updateImageryDetail(camera, 1080, 500);
  assert.equal(world.detailWanted.get('near'), 13);
  assert.equal(world.detailWanted.get('midA'), 12);
  assert.equal(world.detailWanted.get('midB'), 12);

  world.setImageryQuality('ultraLow', 16);
  assert.equal(world.imageryBudget.anisotropy, 2);
  world.updateImageryDetail(camera, 1080, 800);
  assert.equal(world.detailWanted.size, 2);
  assert.ok([...world.detailWanted.values()].every(level => level === 12));
  world.dispose();
});

test('upgrades z12 to z13 directly, then restores the base for a later fade-out', async () => {
  const key = `${x}/${y}`;
  const world = new OpenWorldTerrain({ origin, imageryCache: {
    getTileImage: async () => ({ width: 256, height: 256 }),
    dispose() {},
  } });
  const mesh = new Mesh(new BoxGeometry(4000, 100, 4000));
  let disposed = false;
  const previous = { dispose() { disposed = true; } };
  const baseMap = { dispose() {} };
  const detail = { map: { value: previous }, blend: { value: 1 } };
  const entry = { mesh, baseMap, detailMap: previous, detailLevel: 12, detail };
  mesh.material.map = baseMap;
  world.tiles.set(key, entry);
  world.detailWanted.set(key, 13);
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) };
  try {
    await world.loadImageryDetail(key, entry, 13);
    assert.equal(mesh.material.map, previous);
    assert.equal(detail.blend.value, 1e-4);
    assert.equal(disposed, false);
    const camera = new PerspectiveCamera();
    const start = 1000;
    entry.detailUpdatedAt = start;
    world.nextImagerySelection = Infinity;
    world.updateImageryDetail(camera, 1080, start + 175);
    assert.ok(Math.abs(detail.blend.value - 0.5001) < 1e-9);
    assert.equal(mesh.material.map, previous);
    world.updateImageryDetail(camera, 1080, start + 350);
    assert.equal(detail.blend.value, 1);
    assert.equal(mesh.material.map, baseMap);
    assert.equal(disposed, true);
  } finally {
    delete globalThis.document;
    world.dispose();
  }
});

test('shares imagery edge weights and eases between compatible detail tiles', () => {
  const world = new OpenWorldTerrain({ origin });
  const west = `${x}/${y}`;
  const east = `${x + 1}/${y}`;
  const north = `${x}/${y - 1}`;
  const addTile = (key, level, blend = 1) => {
    const entry = {
      detailLevel: level,
      detailMap: level > 11 ? {} : null,
      detail: {
        blend: { value: blend },
        edges: { value: new Vector4(1, 1, 1, 1) },
        corners: { value: new Vector4(1, 1, 1, 1) },
      },
    };
    world.tiles.set(key, entry);
    world.detailWanted.set(key, level);
    return entry;
  };
  const left = addTile(west, 12);
  const right = addTile(east, 11);
  const above = addTile(north, 13);
  const assertShared = expected => {
    assert.equal(left.detail.edges.value.z, expected);
    assert.equal(right.detail.edges.value.x, expected);
  };
  world.updateImageryEdges(0);
  assertShared(1);
  assert.equal(left.detail.edges.value.y, 1);
  assert.equal(above.detail.edges.value.w, 1);
  assert.equal(left.detail.edges.value.x, 1);

  right.detailLevel = 12;
  right.detailMap = {};
  right.detail.blend.value = 0.5;
  world.detailWanted.set(east, 12);
  world.updateImageryEdges(175);
  assertShared(1);
  right.detail.blend.value = 1;
  world.updateImageryEdges(350);
  assertShared(0.5);
  world.updateImageryEdges(525);
  assertShared(0);
  assert.equal(left.detail.edges.value.y, 1, 'the other side of the corner still needs a fade');
  assert.equal(left.detail.corners.value.y, 1, 'north-east corner uses the strongest adjacent edge');
  assert.equal(right.detail.corners.value.x, 1, 'the neighboring north-west corner uses the same weight');

  world.detailWanted.set(east, 13);
  world.updateImageryEdges(700);
  assertShared(0.5);
  world.updateImageryEdges(875);
  assertShared(1);
  right.detailLevel = 13;
  right.previousDetailMap = {};
  world.updateImageryEdges(1050);
  assertShared(1);
  world.tiles.delete(east);
  world.updateImageryEdges(1225);
  assert.equal(left.detail.edges.value.z, 1);
});

test('building tiles crossing the Incheon scenery edge wait for their DEM parent', () => {
  const world = new OpenWorldTerrain({
    origin: { latitude: 37.448, longitude: 126.455 },
    protectedAreas: [[-25000, -25000, 25000, 25000]],
  });
  const crossing = { x: 13959, y: 6351 };
  const center = tileToWgs84(crossing.x + 0.5, crossing.y + 0.5, 14);
  assert.equal(world.readyAt(...world.project(center.latitude, center.longitude)), true);
  assert.equal(world.readyForTile(crossing, 14), false);
  assert.equal(world.readyForTile({ x: crossing.x - 2, y: crossing.y }, 14), true);
  world.tiles.set('1744/793', { mesh: new Mesh() });
  assert.equal(world.readyForTile(crossing, 14), true);
  world.dispose();
});

test('refreshes failed imagery and water without rebuilding the terrain tile', async () => {
  let imageAttempts = 0, waterAttempts = 0, imageryOffline = true;
  const image = { width: 256, height: 256 };
  const imageryCache = {
    getTileImage: async () => { imageAttempts += 1; return imageryOffline ? null : image; },
    dispose() {},
  };
  const world = new OpenWorldTerrain({ origin, imageryCache });
  const mesh = new Mesh();
  mesh.geometry.setIndex([0, 1, 2]);
  const key = `${x}/${y}`;
  const entry = { mesh, waterRetryAt: 0, baseMap: null, detail: { base: { value: null } } };
  const mask = new Uint8Array(256 * 256 * 4);
  world.fetchWater = async () => ++waterAttempts === 1 ? undefined : mask;
  world.tiles.set(key, entry);
  world.wanted = [{ x, y, key }];

  world.updateTileResources();
  await Promise.all([world.pendingImagery, world.pendingWater]);
  assert.equal(entry.baseMap, null);
  assert.equal(entry.water, undefined);
  world.updateTileResources();
  assert.equal(imageAttempts, 2, 'z11 and its z10 parent are both attempted before failing');
  assert.equal(waterAttempts, 1);

  imageryOffline = false;
  entry.imageryRetryAt = entry.waterRetryAt = 0;
  world.updateTileResources();
  await Promise.all([world.pendingImagery, world.pendingWater]);
  assert.equal(world.tiles.get(key).mesh, mesh);
  assert.equal(mesh.material.map.image, image);
  assert.equal(entry.water, mask);
  assert.equal(imageAttempts, 3);
  assert.equal(waterAttempts, 2);
  world.dispose();
});

test('falls back to the z10 parent quadrant when a z11 image is unavailable', async () => {
  const parentImage = { width: 256, height: 256 };
  const attempts = [];
  const imageryCache = {
    getTileImage: async (z, tx, ty) => {
      attempts.push([z, tx, ty]);
      return z === 11 ? null : parentImage;
    },
    dispose() {},
  };
  const world = new OpenWorldTerrain({ origin, imageryCache });
  const key = `${x}/${y}`;
  const entry = { mesh: new Mesh(), baseMap: null, detail: { base: { value: null } } };
  world.tiles.set(key, entry);
  await world.loadBaseImagery({ x, y, key }, entry);
  assert.deepEqual(attempts, [[11, x, y], [10, Math.floor(x / 2), Math.floor(y / 2)]]);
  assert.equal(entry.baseFromParent, true);
  assert.deepEqual(entry.baseMap.repeat.toArray(), [0.5, 0.5]);
  assert.deepEqual(entry.baseMap.offset.toArray(), [(x % 2) * 0.5, y % 2 === 0 ? 0.5 : 0]);
  assert.equal(entry.mesh.material.map, entry.baseMap);
  const parent = entry.baseMap;
  let released = 0;
  parent.addEventListener('dispose', () => released++);
  world.wanted = [{ x, y, key }];
  entry.mesh.geometry = new BoxGeometry();
  entry.water = null;
  world.updateTileResources();
  assert.equal(world.pendingImagery, null);
  entry.imageryRetryAt = 0;
  world.updateTileResources();
  await world.pendingImagery;
  assert.equal(entry.baseMap, parent);
  assert.equal(released, 0);
  assert.deepEqual(attempts.map(([z]) => z), [11, 10, 11]);
  entry.imageryRetryAt = 0;
  imageryCache.getTileImage = async () => ({ width: 256, height: 256 });
  world.updateTileResources();
  await world.pendingImagery;
  assert.equal(entry.baseFromParent, false);
  assert.equal(released, 1);
  assert.equal(entry.mesh.material.map, entry.detail.base.value);
  world.dispose();
});

test('repairs isolated coastal DEM extremes while preserving steep connected terrain', async () => {
  const raster = flat(20);
  // The decimated 3×3 neighborhood of a real coastal DEM spike near Jeju.
  const patch = [[16, 34, 118], [177, -1076, 787], [0, 0, 0]];
  for (let row = 0; row < patch.length; row++) {
    for (let col = 0; col < patch[row].length; col++) {
      raster[(242 + row * 2) * 256 + 34 + col * 2] = patch[row][col];
    }
  }
  for (let row = 20; row <= 30; row++) {
    for (let col = 20; col <= 30; col++) raster[row * 256 + col] = 900;
  }
  raster[151 * 256 + 151] = 2000; // isolated odd native sample
  raster[254 * 256 + 100] = 2500; // isolated near-edge sample (old two-step check skipped this)
  // A steep plane crosses the northwest corner. The in-tile neighbors
  // alone would all vote to flatten its valid 2000 m corner.
  for (let row = 0; row <= 8; row++) {
    for (let col = 0; col <= 8; col++) raster[row * 256 + col] = 2000 - 100 * (row + col);
  }
  const rgba = new Uint8ClampedArray(256 ** 2 * 4);
  for (const [index, height] of raster.entries()) {
    const encoded = height + 32768;
    rgba.set([encoded >> 8, encoded & 255, 0, 255], index * 4);
  }
  const world = new OpenWorldTerrain({ origin, elevationCache: {
    getTileImage: async () => ({ width: 256, height: 256 }),
    dispose() {},
  } });
  globalThis.document = { createElement: () => ({ getContext: () => ({
    drawImage() {},
    getImageData: () => ({ data: rgba }),
  }) }) };
  try {
    const repaired = await world.raster(x, y);
    assert.equal(repaired[244 * 256 + 36], 25);
    assert.equal(repaired[244 * 256 + 38], 20);
    assert.equal(repaired[20 * 256 + 20], 900);
    assert.equal(repaired[151 * 256 + 151], raster[150 * 256 + 151]);
    assert.equal(repaired[254 * 256 + 100], 20);
    assert.equal(repaired[0], 2000);
    assert.equal(repaired[2 * 256 + 2], 1600);
  } finally {
    delete globalThis.document;
    world.dispose();
  }
});

test('local terrain triangles keep their surface and use continuous tile UVs', () => {
  const source = {
    vertices: [
      [0, 10, 0, 4.5, 3.25, 0, 1, 0],
      [0, 10, 2, 4.5, 3.75, 0, 1, 0],
      [2, 20, 0, 5.5, 3.25, 0, 1, 0],
    ],
    triangles: [0, 1, 2],
  };
  const west = buildLocalImageryGeometry([source], 4, 3);
  const east = buildLocalImageryGeometry([source], 5, 3);
  const edge = (geometry, u) => {
    const { position, uv } = geometry.attributes;
    return Array.from({ length: uv.count }, (_, i) => i)
      .filter(i => uv.getX(i) === u)
      .map(i => [position.getX(i), position.getY(i), position.getZ(i), uv.getY(i)])
      .sort((a, b) => a[2] - b[2]);
  };
  assert.deepEqual(edge(west, 1), [[1, 15, 0, 0.75], [1, 15, 1, 0.5]]);
  assert.deepEqual(edge(west, 1), edge(east, 0));
  assert.equal(buildLocalImageryGeometry([source], 6, 3), null);
  west.dispose();
  east.dispose();
});

test('streamed edge follows local mesh breakpoints and collision samples the stitched triangles', () => {
  const center = tileToWgs84(x + 0.5, y + 0.5, 11);
  const size = 1000, segments = 40;
  const localGeometry = new PlaneGeometry(size, size, segments, segments).rotateX(-Math.PI / 2);
  const points = localGeometry.attributes.position;
  for (let i = 0; i < points.count; i++) points.setY(i, i % 2 ? 150 : 100);
  const protectedAreas = [[-500, -500, 500, 500]];
  const world = new OpenWorldTerrain({ origin: center, protectedAreas });
  const raster = flat(80);
  const { geometry, cellOffsets } = buildOpenTerrainTile({
    x, y, raster, east: raster, south: raster, southeast: raster, project: world.project,
    protectedAreas, localSurface: { size, segments, geometry: localGeometry },
  });
  const mesh = new Mesh(geometry);
  world.tiles.set(`${x}/${y}`, { mesh, cellOffsets });
  const edge = new Map();
  for (const index of geometry.index.array) {
    const position = geometry.attributes.position;
    if (position.getX(index) === 500) edge.set(position.getZ(index), position.getY(index));
  }
  assert.equal(edge.get(0), 100);
  assert.equal(edge.get(25), 150);
  assert.equal(edge.get(50), 100);
  const ray = new Raycaster(new Vector3(501, 1000, 25), new Vector3(0, -1, 0));
  const hit = ray.intersectObject(mesh)[0];
  assert.ok(hit);
  assert.ok(Math.abs(world.sample(501, 25).height - hit.point.y) < 0.001);
  localGeometry.dispose();
  world.dispose();
});

test('open-world terrain suppresses Jeju corridor streamer across unified world regions', () => {
  const world = new UnifiedWorld('incheon');
  const incheonMesh = new Group();
  const incheonTerrain = { mesh: incheonMesh, size: 12000 };
  const corridorGroup = new Group();
  const jejuTerrain = { mesh: new Group(), corridorStreamer: { group: corridorGroup } };
  let receivedHasOpenWorld = null;
  const jejuAirport = {
    terrain: jejuTerrain,
    corridorStreamer: jejuTerrain.corridorStreamer,
    update(_dt, _pos, _time, options) {
      receivedHasOpenWorld = options.hasOpenWorld;
    },
  };
  world.register('incheon', { terrain: incheonTerrain, airport: null, mesh: incheonMesh, extent: REGION_EXTENTS.incheon });
  world.register('jeju', { terrain: jejuTerrain, airport: jejuAirport, mesh: jejuTerrain.mesh, extent: REGION_EXTENTS.jeju });

  const sim = {
    activeAirport: 'incheon',
    currentTerrain: world,
    position: new Vector3(238900, 1200, 252400),
    linearVelocity: new Vector3(100, 0, -40),
    camera: new PerspectiveCamera(58, 16 / 9, 0.08, 45000),
  };
  updateOpenWorldTerrain(sim);
  assert.equal(corridorGroup.visible, false, 'non-anchor Jeju corridorStreamer must be hidden while OpenWorldTerrain is active');

  const facade = createWorldAirportFacade(world, null);
  facade.update(0.016, sim.position, 0, {});
  assert.equal(receivedHasOpenWorld, true, 'WorldAirportFacade must inform mounted airports that OpenWorldTerrain is active');

  sim.activeAirport = 'coastal';
  updateOpenWorldTerrain(sim);
  assert.equal(corridorGroup.visible, true, 'corridorStreamer visibility is restored when OpenWorldTerrain is disposed');
  facade.update(0.016, sim.position, 0, {});
  assert.equal(receivedHasOpenWorld, false);

  // Also restore when PresetSpawner.syncUnifiedWorld() disposes openWorld and clears openWorldSurface before updateOpenWorldTerrain()
  sim.activeAirport = 'incheon';
  updateOpenWorldTerrain(sim);
  assert.equal(corridorGroup.visible, false);
  incheonTerrain.openWorld.dispose();
  incheonTerrain.openWorld = null;
  sim.openWorldSurface = null;
  sim.activeAirport = 'coastal';
  updateOpenWorldTerrain(sim);
  assert.equal(corridorGroup.visible, true, 'corridorStreamer visibility is restored even after external openWorld disposal on anchor switch');
});

test('OpenWorldTerrain blends vertices near registered external airport runways', async () => {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const fakeWorld = {
    regions: new Map([
      ['RKPK', {
        extent: { minX: -2000, maxX: 2000, minZ: -2000, maxZ: 2000 },
        terrain: {
          runways: [{ id: '18R' }],
          nearest(lx, lz) {
            return {
              hit: {
                distance: Math.hypot(lx, lz),
                elevationM: 4.0,
              },
            };
          },
        },
      }],
    ]),
    offsets: new Map([['RKPK', [0, 0]]]),
  };
  const raster = flat(25);
  const openWorld = new OpenWorldTerrain({
    origin,
    world: fakeWorld,
    elevationCache: {
      get() { return Promise.resolve(new ImageData(new Uint8ClampedArray(256 * 256 * 4), 256, 256)); },
      prefetch() {},
      dispose() {},
    },
  });
  openWorld.raster = () => Promise.resolve(raster);
  openWorld.fetchWater = () => Promise.resolve(null);
  await openWorld.load({ x, y, key: `${x}/${y}` });
  const tile = openWorld.tiles.get(`${x}/${y}`);
  assert.ok(tile);
  const sampled = openWorld.sample(0, 0);
  assert.ok(sampled);
  assert.ok(sampled.height < 10, `Height at airport centre should be close to runway elevation: got ${sampled.height}`);
  const raw = openWorld.sampleRaw(0, 0);
  assert.equal(Math.round(raw), 25, 'sampleRaw must return the unblended DEM height');
  openWorld.dispose();
});

test('ignores hidden regions when flattening streamed terrain for a custom origin', async () => {
  const customOrigin = { latitude: 27.4032, longitude: 89.424599 };
  const tile = { x: 1532, y: 861, key: '1532/861' };
  const extent = { minX: -2000, maxX: 2000, minZ: -2000, maxZ: 2000 };
  const fakeWorld = {
    customOrigin,
    regions: new Map([
      ['incheon', {
        mounted: true,
        group: { visible: false },
        mesh: { visible: false },
        extent,
        terrain: { flattenHeight: () => 7 },
      }],
      ['VQPR', {
        mounted: true,
        group: { visible: true },
        mesh: { visible: true },
        extent,
        terrain: { flattenHeight: (_x, _z, height) => height },
      }],
    ]),
    offsets: new Map([['incheon', [0, 0]], ['VQPR', [0, 0]]]),
  };
  const openWorld = new OpenWorldTerrain({
    origin: customOrigin,
    world: fakeWorld,
    elevationCache: {
      get() { return Promise.resolve(new ImageData(new Uint8ClampedArray(256 * 256 * 4), 256, 256)); },
      prefetch() {},
      dispose() {},
    },
  });
  openWorld.raster = () => Promise.resolve(flat(3000));
  openWorld.fetchWater = () => Promise.resolve(null);
  await openWorld.load(tile);
  const [px, pz] = wgs84ToLocal(customOrigin.latitude, customOrigin.longitude, customOrigin);
  const sampled = openWorld.sample(px, pz);
  assert.ok(sampled);
  assert.ok(sampled.height > 2900, `Hidden Incheon must not flatten Paro terrain: got ${sampled.height}`);
  openWorld.dispose();
});

test('shows flatten-only regions in the visibility key so mounted tiles reload', async () => {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const tile = { x, y, key: `${x}/${y}` };
  const region = {
    mounted: true,
    group: { visible: false },
    mesh: { visible: false },
    extent: { minX: -2000, maxX: 2000, minZ: -2000, maxZ: 2000 },
    terrain: { flattenHeight: () => 7 },
  };
  const fakeWorld = {
    regions: new Map([['RKSI', region]]),
    offsets: new Map([['RKSI', [0, 0]]]),
  };
  const openWorld = new OpenWorldTerrain({
    origin,
    world: fakeWorld,
    elevationCache: {
      get() { return Promise.resolve(new ImageData(new Uint8ClampedArray(256 * 256 * 4), 256, 256)); },
      prefetch() {},
      dispose() {},
    },
  });
  openWorld.raster = () => Promise.resolve(flat(3000));
  openWorld.fetchWater = () => Promise.resolve(null);
  await openWorld.load(tile);
  assert.equal(openWorld.runwayVisibilityKey(), '');
  assert.equal(openWorld.sample(0, 0).height > 2900, true);

  region.group.visible = true;
  region.mesh.visible = true;
  assert.equal(openWorld.runwayVisibilityKey(), 'RKSI');
  openWorld.syncRunwayVisibility();
  await openWorld.farPending;
  await Promise.all(openWorld.pending.values());
  assert.equal(openWorld.sample(0, 0).height, 7);
  openWorld.dispose();
});

test('invalidateArea retains existing tiles until reload finishes without gap', async () => {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const openWorld = new OpenWorldTerrain({
    origin,
    elevationCache: {
      get() { return Promise.resolve(new ImageData(new Uint8ClampedArray(256 * 256 * 4), 256, 256)); },
      prefetch() {},
      dispose() {},
    },
  });
  const raster = flat(50);
  let allowDelay = false;
  let resolveGate;
  const gate = new Promise(resolve => { resolveGate = resolve; });
  openWorld.raster = () => {
    if (allowDelay) {
      return gate.then(() => raster);
    }
    return Promise.resolve(raster);
  };
  openWorld.fetchWater = () => Promise.resolve(null);
  await openWorld.load({ x, y, key: `${x}/${y}` });
  const initialTile = openWorld.tiles.get(`${x}/${y}`);
  assert.ok(initialTile);
  assert.equal(openWorld.group.children.includes(initialTile.mesh), true);
  assert.equal(openWorld.readyAt(0, 0), true);

  allowDelay = true;
  openWorld.invalidateArea([-1000, -1000, 1000, 1000]);

  // While reloading in background, tile remains accessible and rendered
  assert.equal(openWorld.tiles.get(`${x}/${y}`), initialTile);
  assert.equal(openWorld.group.children.includes(initialTile.mesh), true);
  assert.equal(openWorld.readyAt(0, 0), true);
  assert.equal(openWorld.sample(0, 0)?.height, 50);

  // Complete reload
  resolveGate();
  await new Promise(resolve => setTimeout(resolve, 20));
  const newTile = openWorld.tiles.get(`${x}/${y}`);
  assert.ok(newTile && newTile !== initialTile);
  assert.equal(openWorld.group.children.includes(newTile.mesh), true);
  assert.equal(openWorld.group.children.includes(initialTile.mesh), false);

  openWorld.dispose();
});

test('sampleRaw matches triangle interpolation on rawHeight matching mesh vertices', async () => {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const slopeRaster = new Float32Array(256 * 256);
  for (let r = 0; r < 256; r++) {
    for (let c = 0; c < 256; c++) {
      slopeRaster[r * 256 + c] = 100 + r * 0.5 + c * 0.25;
    }
  }
  const fakeWorld = {
    regions: new Map([
      ['RKPK', {
        extent: { minX: -5000, maxX: 5000, minZ: -5000, maxZ: 5000 },
        terrain: {
          runways: [{ id: '18R' }],
          nearest() {
            return { hit: { distance: 0, elevationM: 10 } };
          },
        },
      }],
    ]),
    offsets: new Map([['RKPK', [0, 0]]]),
  };
  const openWorld = new OpenWorldTerrain({
    origin,
    world: fakeWorld,
    elevationCache: {
      get() { return Promise.resolve(new ImageData(new Uint8ClampedArray(256 * 256 * 4), 256, 256)); },
      prefetch() {},
      dispose() {},
    },
  });
  openWorld.raster = () => Promise.resolve(slopeRaster);
  openWorld.fetchWater = () => Promise.resolve(null);
  await openWorld.load({ x, y, key: `${x}/${y}` });
  const tile = openWorld.tiles.get(`${x}/${y}`);
  assert.ok(tile.fullGeometry.attributes.rawHeight, 'rawHeight attribute must be populated on geometry');

  const blended = openWorld.sample(0, 0);
  assert.equal(blended.height, 10);

  const raw = openWorld.sampleRaw(0, 0);
  assert.equal(Math.round(raw), 196);

  openWorld.dispose();
});

test('reloaded tile preserves transferred detail imagery timestamp without NaN blend', async () => {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const openWorld = new OpenWorldTerrain({
    origin,
    elevationCache: {
      get() { return Promise.resolve(new ImageData(new Uint8ClampedArray(256 * 256 * 4), 256, 256)); },
      prefetch() {},
      dispose() {},
    },
  });
  const raster = flat(50);
  openWorld.raster = () => Promise.resolve(raster);
  openWorld.fetchWater = () => Promise.resolve(null);
  await openWorld.load({ x, y, key: `${x}/${y}` });
  const entry = openWorld.tiles.get(`${x}/${y}`);
  const texture = new Texture();
  entry.detailMap = texture;
  entry.detailLevel = 13;
  entry.detail.map.value = texture;
  entry.detail.blend.value = 0.5;
  entry.detailUpdatedAt = 1000;

  // Invalidate to reload
  await openWorld.load({ x, y, key: `${x}/${y}` });
  const reloaded = openWorld.tiles.get(`${x}/${y}`);
  assert.equal(reloaded.detailMap, texture);
  assert.equal(reloaded.detailUpdatedAt, 1000);

  // updateImageryDetail should advance blend without NaN
  const camera = new PerspectiveCamera(60, 1, 0.1, 1000);
  openWorld.detailWanted.set(`${x}/${y}`, 13);
  openWorld.updateImageryDetail(camera, 1080, 1500);
  assert.equal(Number.isFinite(reloaded.detail.blend.value), true);
  assert.ok(reloaded.detail.blend.value > 0.5);

  openWorld.dispose();
});

test('aborted load finally does not remove newer pending controller for same tile', async () => {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const openWorld = new OpenWorldTerrain({
    origin,
    elevationCache: {
      get() { return Promise.resolve(new ImageData(new Uint8ClampedArray(256 * 256 * 4), 256, 256)); },
      prefetch() {},
      dispose() {},
    },
  });
  const raster = flat(50);
  let resolveFirst, resolveSecond;
  const unblockFirst = new Promise(resolve => { resolveFirst = resolve; });
  const unblockSecond = new Promise(resolve => { resolveSecond = resolve; });
  let phase = 1;
  openWorld.raster = () => {
    if (phase === 1) return unblockFirst.then(() => raster);
    if (phase === 2) return unblockSecond.then(() => raster);
    return Promise.resolve(raster);
  };
  openWorld.fetchWater = () => Promise.resolve(null);

  // Start first load (blocked on unblockFirst)
  const firstPromise = openWorld.load({ x, y, key: `${x}/${y}` });
  const firstController = openWorld.pending.get(`${x}/${y}`);
  assert.ok(firstController);

  // Start second load for same key (which aborts first and sets second controller, blocked on unblockSecond)
  phase = 2;
  const secondPromise = openWorld.load({ x, y, key: `${x}/${y}` });
  const secondController = openWorld.pending.get(`${x}/${y}`);
  assert.ok(secondController && secondController !== firstController);

  // Allow first to unblock and run its finally block
  resolveFirst();
  await firstPromise;

  // The second controller must NOT have been deleted from pending by first's finally
  assert.equal(openWorld.pending.get(`${x}/${y}`), secondController);

  // Allow second to complete
  resolveSecond();
  await secondPromise;
  assert.equal(openWorld.pending.has(`${x}/${y}`), false);

  openWorld.dispose();
});

test('OpenWorldTerrain jeju frame streams common open-world tiles without a protected precinct hole', () => {
  const terrain = { mesh: new Group() };
  const sim = {
    activeAirport: 'jeju',
    currentTerrain: terrain,
    renderQuality: 'medium',
    position: new Vector3(3741.4, 3048, 16591.7),
    linearVelocity: new Vector3(0, 0, 100),
    camera: new PerspectiveCamera(58, 16 / 9, 0.08, 45000),
    world: null,
  };
  updateOpenWorldTerrain(sim);

  const openWorld = terrain.openWorld;
  assert.ok(openWorld, 'openWorld must be mounted on jeju terrain');

  // RKPC precinct and surrounding island stream via common tiles + runway flattening/cutouts
  assert.equal(openWorld.protects(0, 0), false, 'RKPC airport precinct must stream via common tiles');
  assert.equal(openWorld.protects(-1463, 621), false, 'Runway 07 threshold must stream via common tiles');

  // Mount Hallasan (3741.4, 16591.7) must NOT be protected
  assert.equal(openWorld.protects(3741.4, 16591.7), false, 'Mount Hallasan must NOT be protected; open-world streams it');

  // Coastal waters and island perimeter must NOT be protected
  assert.equal(openWorld.protects(20000, 20000), false, 'East island slopes must be open to streaming');
  assert.equal(openWorld.protects(-20000, 10000), false, 'West island slopes must be open to streaming');

  openWorld.dispose();
});

test('tile protection requires one protected area to cover both corners', () => {
  const tile = { x, y };
  const probe = new OpenWorldTerrain({ origin });
  const corners = [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]].map(([tx, ty]) => {
    const { latitude, longitude } = tileToWgs84(tx, ty, 11);
    return probe.project(latitude, longitude);
  });
  const west = Math.min(...corners.map(([px]) => px));
  const north = Math.min(...corners.map(([, pz]) => pz));
  const east = Math.max(...corners.map(([px]) => px));
  const south = Math.max(...corners.map(([, pz]) => pz));

  const split = new OpenWorldTerrain({ origin, protectedAreas: [
    [west - 100, north - 100, west + 1, north + 1],
    [east - 1, south - 1, east + 100, south + 100],
  ] });
  assert.equal(split.protects(west, north), true);
  assert.equal(split.protects(east, south), true);
  assert.equal(split.protectsTile(west, north, east, south), false);
  assert.equal(split.readyForTile(tile, 11), false);

  const covered = new OpenWorldTerrain({ origin, protectedAreas: [[west - 100, north - 100, east + 100, south + 100]] });
  assert.equal(covered.protectsTile(west, north, east, south), true);
  assert.equal(covered.readyForTile(tile, 11), true);
  split.dispose();
  covered.dispose();
});

test('terrain material applies shader fast paths and disables shadow writes for performance and ultraLow presets', () => {
  const world = new OpenWorldTerrain({ origin, quality: 'balanced' });
  assert.equal(world.renderQuality, 'balanced');

  // Create a dummy tile entry to verify material quality propagation
  const material = { defines: {}, needsUpdate: false };
  const mockMesh = { material, receiveShadow: true };
  const mockLocalMesh = { material: { defines: {}, needsUpdate: false }, receiveShadow: true };
  world.tiles.set('test-tile', { mesh: mockMesh, localMesh: mockLocalMesh });

  // When switched via setImageryQuality to ultraLow:
  world.setImageryQuality('ultraLow');
  assert.equal(mockMesh.material.defines.QUALITY_ULTRALOW, 1);
  assert.equal(mockMesh.material.defines.QUALITY_PERFORMANCE, 0);
  assert.equal(mockMesh.receiveShadow, false);
  assert.equal(mockLocalMesh.receiveShadow, false);

  // Switch to performance preset:
  world.setImageryQuality('performance');
  assert.equal(world.renderQuality, 'performance');
  assert.equal(mockMesh.material.defines.QUALITY_ULTRALOW, 0);
  assert.equal(mockMesh.material.defines.QUALITY_PERFORMANCE, 1);
  assert.equal(mockMesh.receiveShadow, true);
  assert.equal(mockLocalMesh.receiveShadow, true);

  // Switch to high/balanced preset:
  world.setImageryQuality('high');
  assert.equal(world.renderQuality, 'high');
  assert.equal(mockMesh.material.defines.QUALITY_ULTRALOW, 0);
  assert.equal(mockMesh.material.defines.QUALITY_PERFORMANCE, 0);
  assert.equal(mockMesh.material.defines.TERRAIN_MATERIAL_DETAIL, 3);
  assert.equal(mockMesh.receiveShadow, true);

  // high → balanced changes only the ground-layer detail, which still needs a new program.
  mockMesh.material.needsUpdate = false;
  world.setImageryQuality('balanced');
  assert.equal(mockMesh.material.defines.QUALITY_PERFORMANCE, 0);
  assert.equal(mockMesh.material.defines.TERRAIN_MATERIAL_DETAIL, 2);
  assert.equal(mockMesh.material.needsUpdate, true);

  // Direct helper test
  const testMat = { defines: { QUALITY_ULTRALOW: 0, QUALITY_PERFORMANCE: 0 }, needsUpdate: false };
  applyTerrainMaterialQuality(testMat, 'ultraLow');
  assert.equal(testMat.defines.QUALITY_ULTRALOW, 1);
  assert.equal(testMat.needsUpdate, true);

  world.tiles.clear();
  world.dispose();
});

test('terrain material cache key updates across presets and patches performance textureGrad and ultraLow lighting', async () => {
  const tileOrigin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const openWorld = new OpenWorldTerrain({
    origin: tileOrigin,
    quality: 'balanced',
    elevationCache: {
      get() { return Promise.resolve(new ImageData(new Uint8ClampedArray(256 * 256 * 4), 256, 256)); },
      prefetch() {},
      dispose() {},
    },
  });
  const raster = flat(50);
  openWorld.raster = () => Promise.resolve(raster);
  openWorld.fetchWater = () => Promise.resolve(null);
  await openWorld.load({ x, y, key: `${x}/${y}` });

  const entry = openWorld.tiles.get(`${x}/${y}`);
  const material = entry.mesh.material;
  assert.equal(material.customProgramCacheKey(), 'open-world-terrain-standard-pair');

  // high and balanced use separate imagery shader paths (unsharp + DEM shadow raymarch only on high).
  openWorld.setImageryQuality('high');
  assert.equal(material.customProgramCacheKey(), 'open-world-terrain-high-hex-dem-shadow');

  openWorld.setImageryQuality('performance');
  assert.equal(material.customProgramCacheKey(), 'open-world-terrain-performance-single');

  openWorld.setImageryQuality('ultraLow');
  assert.equal(material.customProgramCacheKey(), 'open-world-terrain-ultralow-off');

  openWorld.setImageryQuality('balanced');
  assert.equal(material.customProgramCacheKey(), 'open-world-terrain-standard-pair');
  const version = material.version;
  openWorld.setImageryQuality('high');
  assert.equal(material.version, version + 1, 'switching high ↔ balanced recompiles the tile material');
  openWorld.setImageryQuality('balanced');

  const shader = {
    vertexShader: ShaderLib.lambert.vertexShader,
    fragmentShader: ShaderLib.lambert.fragmentShader,
    uniforms: UniformsUtils.clone(ShaderLib.lambert.uniforms),
  };
  material.onBeforeCompile(shader);

  const perfMatch = shader.fragmentShader.match(/#elif defined\(QUALITY_PERFORMANCE\) && QUALITY_PERFORMANCE == 1([\s\S]*?)#else/);
  assert.ok(perfMatch, 'fragment shader must include QUALITY_PERFORMANCE branch');
  const perfBranch = perfMatch[1];
  const dFdxIdx = perfBranch.indexOf('dFdx(vMapUv)');
  const dFdyIdx = perfBranch.indexOf('dFdy(vMapUv)');
  const edgeIfIdx = perfBranch.indexOf('if (edgeBlend > 0.0)');
  assert.ok(dFdxIdx >= 0 && dFdyIdx >= 0 && edgeIfIdx > dFdxIdx && edgeIfIdx > dFdyIdx,
    'dFdx/dFdy derivatives must be hoisted before if (edgeBlend > 0.0)');
  assert.ok(perfBranch.includes('textureGrad(terrainBaseMap, vMapUv, uvDx, uvDy)'));
  assert.equal(perfBranch.includes('texture2D(terrainBaseMap'), false);

  assert.equal(shader.fragmentShader.includes('diffuseColor.rgb * 0.95'), false,
    'ultraLow must not replace scene lighting with constant 95% ambient');
  assert.equal(shader.fragmentShader.includes('directDiffuse = vec3(0.0)'), false,
    'ultraLow must preserve direct diffuse scene lighting');
  assert.match(shader.fragmentShader, /reflectedLight\.indirectDiffuse \*= 0\.68;/);
  assert.match(shader.fragmentShader, /reflectedLight\.directDiffuse \*= 0\.88;/);

  openWorld.dispose();
});

test('loadImageryDetail starts blend at 0 when no previous detailMap exists', async () => {
  const key = `${x}/${y}`;
  const world = new OpenWorldTerrain({
    origin,
    imageryCache: {
      getTileImage: async () => ({ width: 256, height: 256 }),
      dispose() {},
    },
  });
  const baseMap = { dispose() {} };
  const mesh = new Mesh(new BoxGeometry(4000, 100, 4000));
  mesh.material.map = baseMap;
  const detail = { map: { value: baseMap }, blend: { value: 0.5 } };
  const entry = { mesh, baseMap, detailMap: null, detailLevel: 11, detail };
  world.tiles.set(key, entry);
  world.detailWanted.set(key, 12);
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) };
  try {
    await world.loadImageryDetail(key, entry, 12);
    assert.equal(entry.previousDetailMap, undefined);
    assert.equal(detail.blend.value, 0);
  } finally {
    delete globalThis.document;
    world.dispose();
  }
});

test('water mask lookup ignores the DEM sea-level fallback and reports unknown tiles', () => {
  const protectedAreas = [[-30, -30, 30, 30]];
  const world = new OpenWorldTerrain({ origin, protectedAreas });
  const water = new Uint8ClampedArray(256 ** 2 * 4);
  const wetU = 0.54, wetV = 0.41;
  water[(Math.floor(wetV * 256) * 256 + Math.floor(wetU * 256)) * 4 + 3] = 255;
  const at = (u, v) => {
    const { latitude, longitude } = tileToWgs84(x + u, y + v, 11);
    return world.project(latitude, longitude);
  };
  assert.equal(world.waterMaskAt(...at(wetU, wetV)), undefined, 'no tile loaded');
  world.tiles.set(`${x}/${y}`, { water });
  assert.equal(world.waterMaskAt(...at(wetU, wetV)), true);
  assert.equal(world.waterMaskAt(...at(0.2, 0.2)), false, 'mapped land, whatever the DEM height');
  world.tiles.set(`${x}/${y}`, { water: null });
  assert.equal(world.waterMaskAt(...at(0.2, 0.2)), undefined, 'no archive tile');
  world.tiles.set(`${x}/${y}`, { water: undefined });
  assert.equal(world.waterMaskAt(...at(0.2, 0.2)), undefined, 'failed fetch awaiting retry');
  assert.equal(world.waterMaskAt(0, 0), undefined, 'protected airport surface');
  world.tiles.clear();
  world.dispose();
});

test('missing water fetch keeps 0 m reclaimed land dry and retryWater applies mask in-place', () => {
  const project = (lat, lon) => wgs84ToLocal(lat, lon, origin);
  const zeroRaster = flat(0);
  const pending = buildOpenTerrainTile({
    x, y, raster: zeroRaster, east: zeroRaster, south: zeroRaster, southeast: zeroRaster,
    water: undefined, project, level: 11, subdivisions: 8,
  });
  const wetAttr = pending.geometry.attributes.terrainWet;
  for (let i = 0; i < wetAttr.count; i++) {
    assert.equal(wetAttr.getX(i), 0, 'undefined water must not turn 0 m land into sea');
  }

  // Confirmed empty archive tile (null) keeps legacy height <= 0 fallback.
  const empty = buildOpenTerrainTile({
    x, y, raster: zeroRaster, east: zeroRaster, south: zeroRaster, southeast: zeroRaster,
    water: null, project, level: 11, subdivisions: 8,
  });
  assert.equal(empty.geometry.attributes.terrainWet.getX(0), 1);

  // Applying a water mask in-place flips only wet pixels.
  const mask = new Uint8ClampedArray(256 * 256 * 4);
  for (let row = 0; row < 256; row++) {
    for (let col = 128; col < 256; col++) {
      mask[(row * 256 + col) * 4 + 3] = 255;
    }
  }
  assert.equal(applyWaterMaskToGeometry(pending.geometry, mask, 256), true);
  assert.equal(wetAttr.getX(0), 0, 'west edge stays dry');
  assert.equal(wetAttr.getX(8), 1, 'east edge flips to wet');
});

test('sample honors loaded water mask saying land at 0 m elevation', () => {
  const world = new OpenWorldTerrain({ origin, protectedAreas: [] });
  const project = world.project;
  const zeroRaster = flat(0);
  const { geometry } = buildOpenTerrainTile({
    x, y, raster: zeroRaster, east: zeroRaster, south: zeroRaster, southeast: zeroRaster,
    water: new Uint8ClampedArray(256 * 256 * 4), project,
  });
  const mesh = new Mesh(geometry);
  const dryMask = new Uint8ClampedArray(256 * 256 * 4);
  world.tiles.set(`${x}/${y}`, { mesh, water: dryMask });
  const { latitude, longitude } = tileToWgs84(x + 0.25, y + 0.25, 11);
  const [px, pz] = project(latitude, longitude);
  assert.equal(world.sample(px, pz).water, false, 'loaded dry mask overrides height <= 0');
  world.tiles.get(`${x}/${y}`).water = null;
  assert.equal(world.sample(px, pz).water, true, 'missing mask falls back to height <= 0');
  world.dispose();
});

test('loadImageryDetail flips ImageBitmap rows during decode and sets flipY false', async () => {
  const originalDocument = globalThis.document;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const calls = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {} }),
  };
  globalThis.document = { createElement: () => canvas };
  globalThis.createImageBitmap = async (source, options) => {
    calls.push({ source, options });
    return { width: source.width, height: source.height, close() {} };
  };
  try {
    const imageryCache = {
      getTileImage: async () => ({ width: 256, height: 256 }),
      dispose() {},
    };
    const world = new OpenWorldTerrain({ origin, imageryCache });
    const key = `${x}/${y}`;
    const entry = {
      mesh: new Mesh(),
      detail: { map: { value: null }, blend: { value: 0 } },
      detailMap: null,
      detailLevel: 11,
      detailUpdatedAt: 0,
    };
    world.tiles.set(key, entry);
    world.detailWanted.set(key, 12);

    await world.loadImageryDetail(key, entry, 12);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].options, { imageOrientation: 'flipY' });
    assert.equal(entry.detailMap.flipY, false);

    // Fallback to raw canvas keeps flipY true when createImageBitmap rejects.
    globalThis.createImageBitmap = async () => { throw new Error('unsupported'); };
    world.detailWanted.set(key, 13);
    await world.loadImageryDetail(key, entry, 13);
    assert.equal(entry.detailMap.image, canvas);
    assert.equal(entry.detailMap.flipY, true);
    world.dispose();
  } finally {
    globalThis.document = originalDocument;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test('load completes without blocking on fetchWater and schedules immediate retryWater', async () => {
  let fetchWaterCalls = 0;
  const world = new OpenWorldTerrain({ origin, protectedAreas: [] });
  world.raster = async () => flat(10);
  world.fetchWater = () => {
    fetchWaterCalls += 1;
    return new Promise(() => {}); // Never resolves.
  };
  const key = `${x}/${y}`;
  await world.load({ x, y, key });
  const entry = world.tiles.get(key);
  assert.ok(entry, 'tile mesh should load without waiting for water fetch');
  assert.equal(fetchWaterCalls, 0, 'load must not invoke fetchWater');
  assert.equal(entry.water, undefined);
  assert.equal(entry.waterRetryAt, 0, 'retryWater should be eligible immediately');
  assert.equal(world.pending.size, 0);

  // Rebuilding a tile with an already-loaded water mask preserves it.
  const loadedMask = new Uint8Array(512 * 512);
  loadedMask.alphaOnly = true;
  entry.water = loadedMask;
  await world.load({ x, y, key });
  const rebuilt = world.tiles.get(key);
  assert.equal(rebuilt.water, loadedMask);
  assert.ok(rebuilt.waterRetryAt > 0);
  world.dispose();
});

test('retryWater applies 512x512 alpha-only water mask using its actual dimensions', async () => {
  const world = new OpenWorldTerrain({ origin, protectedAreas: [] });
  const project = world.project;
  const { geometry } = buildOpenTerrainTile({
    x, y, raster: flat(0), east: flat(0), south: flat(0), southeast: flat(0),
    water: undefined, project, level: 11, subdivisions: 8,
  });
  const mask = new Uint8Array(512 * 512);
  mask.alphaOnly = true;
  for (let row = 0; row < 512; row++) {
    for (let col = 256; col < 512; col++) {
      mask[row * 512 + col] = 255;
    }
  }
  const key = `${x}/${y}`;
  const entry = {
    x, y, mesh: new Mesh(geometry), fullGeometry: geometry,
    water: undefined, waterRetryAt: 0, baseMap: null, detail: { base: { value: null } },
  };
  let shoreDirtyCalls = 0;
  world.shoreAtlas = { markDirty() { shoreDirtyCalls += 1; }, dispose() {} };
  world.fetchWater = async () => mask;
  world.tiles.set(key, entry);

  await world.retryWater({ x, y, key }, entry);
  const wetAttr = geometry.attributes.terrainWet;
  assert.equal(wetAttr.getX(0), 0, 'west edge stays dry');
  assert.equal(wetAttr.getX(8), 1, 'east edge flips to wet with 512x512 mask');
  assert.equal(shoreDirtyCalls, 1, 'shoreAtlas should be marked dirty when late mask arrives');
  world.dispose();
});

test('RetryablePMTiles preserves shared cache on TimeoutError and AbortError', async () => {
  const { RetryablePMTiles } = await import('../src/geospatial/RetryablePMTiles.js');
  const { PMTiles } = await import('pmtiles');
  const originalGetZxy = PMTiles.prototype.getZxy;
  const archive = new RetryablePMTiles('https://example.invalid/test.pmtiles');
  const initialCache = archive.cache;
  try {
    PMTiles.prototype.getZxy = async () => {
      throw new DOMException('Timed out', 'TimeoutError');
    };
    await assert.rejects(() => archive.getZxy(11, 0, 0), { name: 'TimeoutError' });
    assert.equal(archive.cache, initialCache, 'TimeoutError must not wipe shared cache');

    PMTiles.prototype.getZxy = async () => {
      throw new DOMException('Aborted', 'AbortError');
    };
    await assert.rejects(() => archive.getZxy(11, 0, 0), { name: 'AbortError' });
    assert.equal(archive.cache, initialCache, 'AbortError must not wipe shared cache');

    PMTiles.prototype.getZxy = async () => {
      throw new TypeError('Failed to fetch');
    };
    await assert.rejects(() => archive.getZxy(11, 0, 0), TypeError);
    assert.notEqual(archive.cache, initialCache, 'non-timeout failure should rotate cache');
  } finally {
    PMTiles.prototype.getZxy = originalGetZxy;
  }
});
