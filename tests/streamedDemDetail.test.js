import assert from 'node:assert/strict';
import test from 'node:test';
import { Raycaster, Vector3 } from 'three';
import { OpenWorldTerrain, OPEN_WORLD_RENDER_MIN_Y } from '../src/environment/OpenWorldTerrain.js';
import { tileToWgs84 } from '../src/geospatial/TileCoordinateSystem.js';
import { TerrainPerception } from '../src/pilot/TerrainPerception.js';

const x = 1518, y = 858;
const address = { x, y, key: `${x}/${y}` };
const down = new Vector3(0, -1, 0);
const point = (world, col, row) => {
  const { latitude, longitude } = tileToWgs84(x + col / 256, y + row / 256, 11);
  return world.project(latitude, longitude);
};
async function makeWorld(options = {}) {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const world = new OpenWorldTerrain({ origin, ...options });
  // The old mesh skipped the odd column carrying the narrow north/south ridge.
  const raster = Float32Array.from({ length: 256 ** 2 }, (_, i) =>
    i % 256 === 137 ? 230 : 100);
  world.raster = async () => raster;
  world.fetchWater = async () => null;
  await world.load(address);
  return world;
}
function moveEye(world, col, row, quality) {
  const [px, pz] = point(world, col, row);
  world.setImageryQuality(quality);
  world.updateGrainAnchor(new Vector3(px, 500, pz));
  world.updateStreamedDemWindow();
}
function rendered(world, px, pz) {
  const hits = new Raycaster(new Vector3(px, 1000, pz), down).intersectObject(world.group, true);
  assert.ok(hits.length, 'no hole in the visible terrain');
  return hits[0].point.y;
}

test('native ridge is both visible and sensed, and remains authoritative through LOD, reload and release', async () => {
  const world = await makeWorld();
  try {
    const tile = world.tiles.get(address.key);
    const before = tile.fullGeometry.index.array.slice();
    const [px, pz] = point(world, 137, 131.25);
    assert.equal(rendered(world, px, pz), 100);
    const assertContactMatchesRendered = () => {
      assert.ok(Math.abs(world.sampleContact(px, pz).height - rendered(world, px, pz)) < 0.01);
    };
    const assertSensorSeesRidge = () => {
      assert.ok(Math.abs(world.sample(px, pz).height - 230) < 0.01);
      assert.equal(world.sampleRaw(px, pz), world.sample(px, pz).height);
    };
    for (const quality of ['balanced', 'high', 'performance', 'ultraLow', 'balanced']) {
      moveEye(world, 135, 131, quality);
      assertSensorSeesRidge();
      assertContactMatchesRendered();
      if (quality === 'balanced' || quality === 'high') {
        assert.ok(Math.abs(rendered(world, px, pz) - 230) < 0.01);
        assert.ok(Math.abs(world.sampleContact(px, pz).height - 230) < 0.01);
        assert.ok(tile.demPatch.geometry.attributes.position.count <= (quality === 'high' ? 161 ** 2 : 97 ** 2));
      } else {
        assert.deepEqual(tile.fullGeometry.index.array, before);
        assert.equal(rendered(world, px, pz), 100);
        assert.equal(world.sampleContact(px, pz).height, 100);
      }
    }
    const [startX, startZ] = point(world, 134, 131.25);
    const sensor = new TerrainPerception({ noise: false, azimuthsDeg: [0], elevationsDeg: [0] });
    const hit = sensor.sample({ position: { x: startX, y: 165, z: startZ },
      quaternion: { x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
      getHeight: (x, z) => world.sample(x, z)?.height }, 0).cells[0];
    assert.equal(hit.status, 'available');
    assert.ok(hit.rangeM.mean < px - startX);
    await world.load(address);
    assertSensorSeesRidge();
    assertContactMatchesRendered();
    assert.ok(Math.abs(rendered(world, px, pz) - 230) < 0.01);
    moveEye(world, 6, 6, 'balanced');
    assertSensorSeesRidge();
    assertContactMatchesRendered();
    assert.equal(rendered(world, px, pz), 100);
    assert.equal(world.sampleContact(px, pz).height, 100);
    world.release(address.key, world.tiles.get(address.key));
    assert.equal(world.sampleContact(px, pz), undefined);
  } finally { world.dispose(); }
});

test('mixed-LOD tile edges and protected-area cutouts retain their original surface', async () => {
  const world = await makeWorld({ protectedAreas: [[-90, -90, 90, 90]] });
  try {
    await world.load({ x, y: y + 1, key: `${x}/${y + 1}` });
    moveEye(world, 138, 254, 'balanced');
    const tile = world.tiles.get(address.key);
    const neighbor = world.tiles.get(`${x}/${y + 1}`);
    assert.ok(tile.demPatch && neighbor.demPatch);
    const seam = (geometry, v) => {
      const { position, uv } = geometry.attributes;
      return Array.from({ length: uv.count }, (_, i) => i).filter(i => uv.getY(i) === v)
        .map(i => [position.getX(i), position.getY(i), position.getZ(i)]);
    };
    assert.deepEqual(seam(tile.demPatch.geometry, 0), seam(neighbor.demPatch.geometry, 1));
    moveEye(world, 138, 218, 'balanced');
    assert.ok(tile.demPatch && !neighbor.demPatch);
    const coarseEdge = seam(neighbor.fullGeometry, 1);
    for (const [i, vertex] of seam(tile.demPatch.geometry, 0).entries()) {
      const firstCol = tile.demPatch.geometry.attributes.uv.getX(0) * 256;
      const col = firstCol + i;
      const a = coarseEdge[Math.floor(col / 2)], b = coarseEdge[Math.ceil(col / 2)];
      vertex.forEach((value, axis) => assert.ok(Math.abs(value - (a[axis] + b[axis]) / 2) < 0.001));
    }
    const index = tile.fullGeometry.index.array.slice();
    moveEye(world, 128, 128, 'high');
    assert.equal(world.sampleContact(0, 0), undefined);
    assert.equal(new Raycaster(new Vector3(0, 1000, 0), down).intersectObject(world.group, true).length, 0);
    const [px, pz] = point(world, 137, 131);
    assert.equal(rendered(world, px, pz), 100, 'clipped block retains the coarse surface');
    assert.equal(world.sampleContact(px, pz).height, 100);
    assert.notDeepEqual(tile.fullGeometry.index.array, index);
  } finally { world.dispose(); }
});

test('visible runway retains its cutout on high with native terrain in the same tile', async () => {
  const runway = { widthM: 36, ends: [{ physical: { x: 0, z: -600 } }, { physical: { x: 0, z: 600 } }] };
  const region = { terrain: { runways: [runway], flattenHeight: (_x, _z, h) => h } };
  const world = await makeWorld({ world: { regions: new Map([['field', region]]), offsets: new Map([['field', [0, 0]]]) } });
  try {
    moveEye(world, 129, 129, 'high');
    assert.ok(world.tiles.get(address.key).demPatch);
    assert.equal(world.sampleContact(0, 0), undefined);
    assert.equal(new Raycaster(new Vector3(0, 1000, 0), down).intersectObject(world.group, true).length, 0);
    assert.ok(Math.abs(world.sampleContact(30, 0).height - 100) < 0.001);
    assert.ok(Math.abs(rendered(world, 30, 0) - 100) < 0.001);
  } finally { world.dispose(); }
});

test('runtime camera follows block crossings with hysteresis and restores geometry on quality change', async () => {
  const world = await makeWorld();
  try {
    const tile = world.tiles.get(address.key);
    const base = tile.fullGeometry.index.array.slice();
    world.updateTileResources = () => {};
    world.load = async () => {};
    const move = (col, quality) => {
      const [x, z] = point(world, col, 117);
      world.setImageryQuality(quality);
      world.update(new Vector3(x, 500, z), new Vector3(), null, 720, quality === 'ultraLow');
    };
    move(127, 'balanced');
    const firstPatch = tile.demPatch;
    move(129, 'balanced');
    assert.equal(tile.demPatch, firstPatch);
    move(135, 'balanced');
    assert.ok(tile.demPatch && tile.demPatch !== firstPatch);
    move(135, 'ultraLow');
    assert.equal(tile.demPatch, null);
    assert.deepEqual(tile.fullGeometry.index.array, base);
  } finally { world.dispose(); }
});

test('sampleContact clamps negative bathymetry to sea level and matches sample() water fallback', async () => {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const world = new OpenWorldTerrain({ origin });
  world.raster = async () => new Float32Array(256 ** 2).fill(-20);
  world.fetchWater = async () => null;
  await world.load(address);
  try {
    const [px, pz] = point(world, 128, 128);
    assert.deepEqual(world.sampleContact(px, pz), { height: 0, water: true });
    assert.deepEqual(world.sampleContact(px, pz), world.sample(px, pz));
    assert.equal(world.sampleHeight(px, pz), 0);
    assert.equal(world.sampleRaw(px, pz), 0);
  } finally { world.dispose(); }
});

test('sampleContact lifts dry low-lying land to OPEN_WORLD_RENDER_MIN_Y to match rendered mesh', async () => {
  const origin = tileToWgs84(x + 0.5, y + 0.5, 11);
  const world = new OpenWorldTerrain({ origin });
  world.raster = async () => new Float32Array(256 ** 2).fill(0.25);
  world.fetchWater = async () => null;
  await world.load(address);
  try {
    const [px, pz] = point(world, 128, 128);
    assert.deepEqual(world.sampleContact(px, pz), { height: OPEN_WORLD_RENDER_MIN_Y, water: false });
  } finally { world.dispose(); }

  const worldDryZero = new OpenWorldTerrain({ origin });
  worldDryZero.raster = async () => new Float32Array(256 ** 2).fill(0);
  worldDryZero.fetchWater = async () => null;
  await worldDryZero.load(address);
  try {
    worldDryZero.tiles.get(address.key).water = new Uint8Array(4 * 4 * 4);
    const [px, pz] = point(worldDryZero, 128, 128);
    assert.deepEqual(worldDryZero.sampleContact(px, pz), { height: OPEN_WORLD_RENDER_MIN_Y, water: false });
  } finally { worldDryZero.dispose(); }
});
