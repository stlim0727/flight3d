import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { LakeRegistry } from '../src/environment/lakeSurfaces.js';
import { LAKE_BED_DEPTH_M, LAKE_SHORE_LIFT_M, LAKE_UNRESOLVED_VARIANCE, LAKE_WATER_FAR_M, LakeWater, createLakeWaterMaterial, triangulateLakePiece } from '../src/environment/LakeWater.js';
import { OpenWorldTerrain } from '../src/environment/OpenWorldTerrain.js';
import { updateStreamedDetail } from '../src/environment/streamedDemDetail.js';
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

function heights(mesh) {
  const position = mesh.geometry.attributes.position;
  return new Set(Array.from({ length: position.count }, (_, i) => position.getY(i)));
}

test('the lakes of a tile share one mesh at their levels and follow the registry', () => {
  const lakes = new LakeRegistry({ project, zoom });
  const water = new LakeWater();
  const key = `${x}/${y}`;
  lakes.addTile(key, x, y, [
    { id: 'w1', rings: [square(0.4, 0.4, 0.5, 0.5)] },
    { id: 'p1', rings: [square(0.7, 0.4, 0.75, 0.45)] },
  ], sloped());
  water.sync(lakes);
  assert.equal(water.group.children.length, 1, 'one draw call for the tile');
  const [mesh] = water.group.children;
  assert.deepEqual([...heights(mesh)].sort(), [lakes.lakes.get('w1').level, lakes.lakes.get('p1').level].map(Math.fround).sort());
  // Unchanged pieces and levels keep the mesh.
  water.sync(lakes);
  assert.equal(water.group.children[0], mesh);
  // The same tile again replaces its pieces: one mesh, the old geometry released.
  let disposed = false;
  mesh.geometry.addEventListener('dispose', () => { disposed = true; });
  lakes.addTile(key, x, y, [{ id: 'w1', rings: [square(0.4, 0.4, 0.5, 0.5)] }, { id: 'p1', rings: [square(0.7, 0.4, 0.75, 0.45)] }],
    new Float32Array(256 ** 2).fill(20));
  water.sync(lakes);
  assert.equal(water.group.children.length, 1);
  assert.ok(disposed);
  assert.deepEqual([...heights(water.group.children[0])], [20]);
  // A tile that is not shown has no water.
  water.sync(lakes, new Set());
  assert.equal(water.group.children.length, 0);
  water.sync(lakes, new Set([key]));
  assert.equal(water.group.children.length, 1);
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
  // Water masks stream independently of elevation; apply the mask and let the
  // levelled lake rebuild finish.
  await world.retryWater({ x, y, key: `${x}/${y}` }, world.tiles.get(`${x}/${y}`));
  await new Promise(resolve => setTimeout(resolve, 20));
  const level = world.lakes.lakes.get('w1').level;
  const [mesh] = world.lakeWater.group.children;
  assert.equal(world.lakeWater.group.parent, world.group);
  assert.deepEqual([...heights(mesh)], [Math.fround(level)]);
  // Terrain vertices inside the lake are graded to just under the water.
  const { geometry } = world.tiles.get(`${x}/${y}`).mesh;
  const position = geometry.attributes.position;
  const bed = [];
  for (let i = 0; i < position.count; i++) {
    if (world.lakes.levelAt(position.getX(i), position.getZ(i)) !== undefined) bed.push(position.getY(i));
  }
  assert.ok(bed.length > 0);
  assert.ok(bed.every(height => Math.abs(height - (level - LAKE_BED_DEPTH_M)) < 1e-3), 'bed under the water');
  // The native-DEM refinement near the camera grades the bed the same way
  // instead of raising the reservoir floor through the surface.
  const tile = world.tiles.get(`${x}/${y}`);
  assert.ok(tile.dem.eligible.some(Boolean));
  updateStreamedDetail(tile, [0, 0, 256, 256]);
  const patch = tile.demPatch.geometry.attributes.position;
  let inside = 0;
  for (let i = 0; i < patch.count; i++) {
    const px = patch.getX(i), pz = patch.getZ(i);
    if (world.lakes.levelAt(px, pz) === undefined) continue;
    inside++;
    assert.ok(patch.getY(i) <= level - LAKE_BED_DEPTH_M + 1e-3, `native vertex ${patch.getY(i)} above the bed`);
  }
  assert.ok(inside > 100, `${inside} native vertices in the lake`);
  // The bank one native cell around the lake stays just above the water, so
  // its DEM does not cut through the surface in teeth along the shore.
  const cell = (patch.getX(1) - patch.getX(0));
  let shore = 0;
  for (let i = 0; i < patch.count; i++) {
    const px = patch.getX(i), pz = patch.getZ(i);
    if (world.lakes.levelAt(px, pz) !== undefined) continue;
    const near = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]]
      .some(([dx, dz]) => world.lakes.levelAt(px + dx * cell, pz + dz * cell) !== undefined);
    if (!near) continue;
    shore++;
    assert.ok(patch.getY(i) <= level + LAKE_SHORE_LIFT_M + 1e-3, `shore vertex ${patch.getY(i)} over the water`);
  }
  assert.ok(shore > 20, `${shore} shore vertices`);
  // Overlays draped on the terrain (parks) get the same graded height.
  const [inX, inZ] = project(...Object.values(tileToWgs84(x + 0.5, y + 0.5, zoom)).slice(0, 2));
  assert.equal(world.renderHeight(inX, inZ, 55), level - LAKE_BED_DEPTH_M);
  const [farX, farZ] = project(...Object.values(tileToWgs84(x + 0.9, y + 0.5, zoom)).slice(0, 2));
  assert.equal(world.renderHeight(farX, farZ, 55), 55);
  const [bankX, bankZ] = project(...Object.values(tileToWgs84(x + 0.6, y + 0.5, zoom)).slice(0, 2));
  assert.equal(world.renderHeight(bankX + world.lakeNativeCell / 2, bankZ, 70), level + LAKE_SHORE_LIFT_M);
  // An unloaded tile takes its water with it.
  world.release(`${x}/${y}`, tile);
  assert.equal(world.lakeWater.group.children.length, 0);
  world.dispose();
  assert.equal(world.lakeWater.group.parent, null);
  assert.equal(world.lakeWater.group.children.length, 0);
});

test('far lakes give way to the terrain without flickering at the edge', () => {
  const lakes = new LakeRegistry({ project, zoom });
  const water = new LakeWater();
  lakes.addTile(`${x}/${y}`, x, y, [{ id: 'w1', rings: [square(0.45, 0.45, 0.55, 0.55)] }], sloped());
  water.sync(lakes);
  water.group.updateMatrixWorld(true);
  const [mesh] = water.group.children;
  const { center, radius } = mesh.geometry.boundingSphere;
  const camera = new THREE.PerspectiveCamera();
  const at = distance => {
    camera.position.set(center.x + radius + distance, center.y, center.z);
    camera.updateMatrixWorld(true);
    water.updateVisibility(camera);
    return mesh.visible;
  };
  assert.equal(at(1000), true);
  assert.equal(at(LAKE_WATER_FAR_M * 1.05), true, 'inside the band it stays shown');
  assert.equal(at(LAKE_WATER_FAR_M * 1.2), false);
  assert.equal(at(LAKE_WATER_FAR_M * 1.05), false, 'inside the band it stays hidden');
  assert.equal(at(LAKE_WATER_FAR_M * 0.9), true);
  water.dispose();
});

test('the far-lake shortcut keeps the roughness the ripple filter would leave', () => {
  // Every ripple unresolved: rippleSlope returns 0.5·s²·|g|², |g|² averaging 1 + 0.258²/2.
  const expected = [0.006, 0.012, 0.016, 0.020].reduce((sum, s) => sum + 0.5 * s * s * (1 + 0.258 ** 2 / 2), 0);
  assert.ok(Math.abs(LAKE_UNRESOLVED_VARIANCE - expected) < 1e-12);
  const material = createLakeWaterMaterial();
  assert.equal(Number(material.defines.LAKE_UNRESOLVED_VARIANCE), Number(LAKE_UNRESOLVED_VARIANCE.toFixed(8)));
  for (const steepness of [0.006, 0.012, 0.016, 0.020]) {
    assert.ok(material.fragmentShader.includes(`${steepness.toFixed(3)}, `), `shader ripple ${steepness}`);
  }
  assert.ok(!/rippleSlope[^]*dFdx\(phase/.test(material.fragmentShader), 'no derivative inside the distance branch');
  material.dispose();
});

test('lake water material is pulled in front of its bed for non-logarithmic depth buffers', () => {
  const material = createLakeWaterMaterial('performance');
  assert.equal(material.polygonOffset, true);
  assert.ok(material.polygonOffsetFactor < 0 && material.polygonOffsetUnits < 0);
  material.dispose();
});

test('lake water includes tailfin wind-lane modulation and soft Gaussian glint breakup', () => {
  const material = createLakeWaterMaterial('balanced');
  const shader = material.fragmentShader;
  assert.ok(shader.includes('gustNoise('), 'uses shared triangular-lattice gustNoise');
  assert.ok(shader.includes('oceanSurfaceColorShaded('), 'uses glint-broken shading helper');
  assert.ok(shader.includes('sunBreak'), 'breaks sun glint across wind lanes');
  assert.ok(!shader.includes('min(8.0, glintPeak'), 'no hard-clamped peak glint blow-out');
  assert.ok(shader.includes('glint * 1.26 / (glint * 0.34 + 1.0)'), 'soft glint highlight rolloff');
  material.dispose();
});

test('lake water samples shared shore imagery atlas for satellite tinting and soft shorelines', () => {
  const material = createLakeWaterMaterial('balanced');
  assert.ok('uShoreImageryTex' in material.uniforms, 'exposes shared imagery atlas uniform');
  assert.ok('uShoreFieldTex' in material.uniforms, 'exposes shared shore distance uniform');
  assert.ok('uShoreFieldBounds' in material.uniforms, 'exposes shared shore bounds uniform');
  const shader = material.fragmentShader;
  assert.ok(shader.includes('uShoreImageryTex'), 'reads satellite lake colour');
  assert.ok(shader.includes('uShoreFieldTex'), 'softens shading near shore');
  assert.ok(shader.includes('textureLod(uShoreImageryTex, shoreUv, 0.0)'), 'no implicit derivatives in dynamic branch');
  material.dispose();
});
