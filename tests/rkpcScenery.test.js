import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Box3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { getAirportOverride } from '../src/config/airportOverrides.js';
import { buildExternalFacilityDescriptors, createExternalAirportFacilities } from '../src/geospatial/externalAirportSurface.js';

const [tower, terminal, hangars] = buildExternalFacilityDescriptors(getAirportOverride('RKPC').facilities);

async function readAsset(facility) {
  const bytes = await readFile(new URL('../public/' + facility.asset, import.meta.url));
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
}

test('RKPC replaces only the visual and stays within its collision envelope', async () => {
  const gltf = await readAsset(tower);
  const result = createExternalAirportFacilities([tower], 0, () => Promise.resolve(gltf));
  const anchor = result.gazeTargets[0].object;
  assert.equal(anchor.children.length, 2);
  await Promise.resolve();
  assert.equal(anchor.children.length, 1);
  assert.equal(anchor.children[0], gltf.scene);
  const { min, max } = new Box3().setFromObject(anchor);
  assert.ok(Math.abs(min.y - 36) < 0.001 && Math.abs(max.y - 91) < 0.001);
  assert.ok(min.x >= -92 && max.x <= -68 && min.z >= 248 && max.z <= 272);
  assert.ok(result.hasModeledBuilding(-80, 260));
  result.dispose();
  assert.equal(anchor.children.length, 0);
});

test('late GLB is disposed after the tile leaves', async () => {
  const gltf = await readAsset(tower);
  let disposed = false;
  gltf.scene.getObjectByProperty('isMesh', true).geometry.addEventListener('dispose', () => { disposed = true; });
  const result = createExternalAirportFacilities([tower], 0, () => Promise.resolve(gltf));
  result.dispose();
  await Promise.resolve();
  assert.ok(disposed);
  assert.equal(gltf.scene.parent, null);
});

test('missing GLB retains the original tower', async t => {
  const warning = t.mock.method(console, 'warn', () => {});
  const result = createExternalAirportFacilities([tower], 0, () => Promise.reject(Error('404')));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(result.gazeTargets[0].object.children.length, 2);
  result.dispose();
});

test('Jeju tower camera follows the streamed offset without accumulating it', async () => {
  const { installPresetSpawner } = await import('../src/core/PresetSpawner.js');
  class Simulator {}
  installPresetSpawner(Simulator);
  const sim = new Simulator();
  sim.world = { offsets: new Map() };
  let position;
  sim.cameraSystem = { towerPos: { set: (...xyz) => { position = xyz; } } };
  sim.syncJejuTowerCamera();
  assert.deepEqual(position, [-80, 93, 260]);
  sim.world.offsets.set('RKPC', [-42, -84]);
  sim.syncJejuTowerCamera();
  sim.syncJejuTowerCamera();
  assert.deepEqual(position, [-122, 93, 176]);
});

for (const building of [terminal, hangars]) {
  test(`RKPC ${building.id} fits its footprint and retains its gaze anchor`, async () => {
    const gltf = await readAsset(building);
    const result = createExternalAirportFacilities([building], 36, () => Promise.resolve(gltf));
    const anchor = result.gazeTargets[0].object;
    assert.equal(anchor.children[0].name, 'fallback');
    await Promise.resolve();
    assert.equal(anchor.children.length, 1);
    assert.equal(anchor.children[0], gltf.scene);
    const [x, y, z] = building.position;
    const { halfX, halfZ, maxAltitudeM } = building.collision;
    const { min, max } = new Box3().setFromObject(anchor);
    assert.ok(Math.abs(min.y - y) < .001 && max.y <= maxAltitudeM);
    assert.ok(min.x >= x - halfX && max.x <= x + halfX);
    assert.ok(min.z >= z - halfZ && max.z <= z + halfZ);
    assert.ok(result.hasModeledBuilding(x, z));
    assert.ok(!result.hasModeledBuilding(x + halfX + 1, z));
    const colors = new Set();
    gltf.scene.traverse(obj => { if (obj.isMesh) colors.add(obj.material.color.getHex()); });
    assert.ok(colors.size >= 4, 'Preserve distinct exported surface materials');
    result.dispose();
    assert.equal(anchor.children.length, 0);
  });
}
