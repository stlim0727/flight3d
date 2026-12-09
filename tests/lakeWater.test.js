import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { LakeRegistry } from '../src/environment/lakeSurfaces.js';
import { LAKE_BED_DEPTH_M, LakeWater, triangulateLakePiece } from '../src/environment/LakeWater.js';
import { OpenWorldTerrain } from '../src/environment/OpenWorldTerrain.js';
import { WaterOcean } from '../src/environment/WaterOcean.js';
import { tileToWgs84, wgs84ToLocal } from '../src/geospatial/TileCoordinateSystem.js';

// The z11 tile holding Gwanggyo Lake Park.
const x = 1746, y = 795, zoom = 11;
const origin = tileToWgs84(x + 0.5, y + 0.5, zoom);
const project = (latitude, longitude) => wgs84ToLocal(latitude, longitude, origin);
const square = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const flat = ring => Float64Array.from(ring.flat());
const sloped = () => Float32Array.from({ length: 256 ** 2 }, (_, i) => 30 + (i % 256) * 0.2);

function area(positions, indices) {
  let total = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]].map(v => [positions[v * 3], positions[v * 3 + 2]]);
    // Signed so that an upward-facing triangle counts positive.
    total += ((c[0] - a[0]) * (b[1] - a[1]) - (b[0] - a[0]) * (c[1] - a[1])) / 2;
  }
  return total;
}

test('a lake piece triangulates around its islands, every triangle facing up', () => {
  const outer = flat(square(0, 0, 100, 100));
  const island = flat(square(40, 40, 60, 60).reverse());
  const { positions, indices } = triangulateLakePiece([outer, island]);
  assert.ok(Math.abs(area(positions, indices) - (100 ** 2 - 20 ** 2)) < 1e-6);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]].map(v => [positions[v * 3], positions[v * 3 + 2]]);
    assert.ok((c[0] - a[0]) * (b[1] - a[1]) - (b[0] - a[0]) * (c[1] - a[1]) > 0, 'faces up');
  }
  // Either winding of the outer ring works; a second outer ring is a second polygon.
  const reversed = triangulateLakePiece([flat(square(0, 0, 100, 100).reverse()), flat(square(200, 0, 210, 10).reverse())]);
  assert.ok(Math.abs(area(reversed.positions, reversed.indices) - (100 ** 2 + 10 ** 2)) < 1e-6);
  assert.equal(triangulateLakePiece([flat([[0, 0], [1, 1], [2, 2], [0, 0]])]), null, 'degenerate');
});

test('lake meshes sit at the level and follow the registry', () => {
  const lakes = new LakeRegistry({ project, zoom });
  const water = new LakeWater();
  lakes.addTile(`${x}/${y}`, x, y, [{ id: 'w1', rings: [square(0.4, 0.4, 0.6, 0.6)] }], sloped());
  water.sync(lakes);
  const [mesh] = water.group.children;
  const level = lakes.lakes.get('w1').level;
  assert.equal(water.group.children.length, 1);
  assert.equal(mesh.position.y, level);
  assert.equal(mesh.matrix.elements[13], level);
  mesh.geometry.computeBoundingBox();
  const { min, max } = mesh.geometry.boundingBox;
  assert.equal(min.y, 0);
  assert.equal(max.y, 0);
  // The same tile again replaces its piece: one mesh, the old geometry released.
  let disposed = false;
  mesh.geometry.addEventListener('dispose', () => { disposed = true; });
  lakes.addTile(`${x}/${y}`, x, y, [{ id: 'w1', rings: [square(0.4, 0.4, 0.6, 0.6)] }], new Float32Array(256 ** 2).fill(20));
  water.sync(lakes);
  assert.equal(water.group.children.length, 1);
  assert.ok(disposed);
  assert.equal(water.group.children[0].position.y, 20);
  water.dispose();
  assert.equal(water.group.children.length, 0);
});

test('lake water follows the sea clock, sun, haze and quality', () => {
  const ocean = new WaterOcean(1000, 4, { quality: 'high' });
  const water = new LakeWater({ quality: 'high' });
  ocean.material.uniforms.uTime.value = 12.5;
  ocean.setSunDirection(new THREE.Vector3(0, 1, 0));
  ocean.material.uniforms.uFogColor.value.set(0x336699);
  ocean.material.uniforms.uBaseFogDensity.value = 0.0005;
  water.syncAtmosphere(ocean);
  const uniforms = water.material.uniforms;
  assert.equal(uniforms.uTime.value, 12.5);
  assert.deepEqual(uniforms.uSunDir.value.toArray(), [0, 1, 0]);
  assert.equal(uniforms.uFogColor.value.getHex(), 0x336699);
  assert.equal(uniforms.uBaseFogDensity.value, 0.0005);
  assert.notEqual(uniforms.uSunDir.value, ocean.material.uniforms.uSunDir.value, 'copied, not shared');
  assert.equal(water.material.defines.WATER_FLAT, 0);
  ocean.setQuality('ultraLow');
  water.syncAtmosphere(ocean);
  assert.equal(water.material.defines.WATER_FLAT, 1);
  water.syncAtmosphere(null);
  assert.equal(uniforms.uTime.value, 12.5, 'no sea keeps the last values');
  water.dispose();
});

test('streamed terrain shows the lake surface over a bed just below it', async () => {
  const world = new OpenWorldTerrain({ origin });
  const mask = new Uint8Array(256 * 256 * 4);
  mask.lakes = [{ id: 'w1', name: '원천저수지', rings: [square(0.4, 0.4, 0.6, 0.6)] }];
  world.raster = () => Promise.resolve(sloped());
  world.fetchWater = () => Promise.resolve(mask);
  await world.load({ x, y, key: `${x}/${y}` });
  const level = world.lakes.lakes.get('w1').level;
  const [mesh] = world.lakeWater.group.children;
  assert.equal(world.lakeWater.group.parent, world.group);
  assert.equal(mesh.position.y, level);
  // Terrain vertices inside the lake are graded to just under the water.
  const { geometry } = world.tiles.get(`${x}/${y}`).mesh;
  const position = geometry.attributes.position;
  const bed = [];
  for (let i = 0; i < position.count; i++) {
    if (world.lakes.levelAt(position.getX(i), position.getZ(i)) !== undefined) bed.push(position.getY(i));
  }
  assert.ok(bed.length > 0);
  assert.ok(bed.every(height => Math.abs(height - (level - LAKE_BED_DEPTH_M)) < 1e-3), 'bed under the water');
  world.dispose();
  assert.equal(world.lakeWater.group.parent, null);
  assert.equal(world.lakeWater.group.children.length, 0);
});
