import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Box3, Raycaster, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { getAirportOverride } from '../src/config/airportOverrides.js';
import {
  buildExternalFacilityDescriptors,
  createExternalAirportFacilities,
  createExternalAirportLighting,
} from '../src/geospatial/externalAirportSurface.js';

const facilities = buildExternalFacilityDescriptors(getAirportOverride('VNLK').facilities, 2836);
const byId = id => facilities.find(facility => facility.id === id);
const authored = facilities.filter(facility => facility.asset);

async function readAsset(facility) {
  const bytes = await readFile(new URL('../public/' + facility.asset, import.meta.url));
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
}

function vertices(scene) {
  const points = [];
  scene.updateMatrixWorld(true);
  scene.traverse(mesh => {
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      points.push(new Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
    }
  });
  return points;
}

test('VNLK authors terminal, tower and retaining wall as GLBs', () => {
  assert.deepEqual(authored.map(facility => facility.id), ['terminal', 'tower', 'upper-wall']);
  for (const facility of authored) {
    assert.match(facility.asset, /^scenery\/airports\/VNLK\/\w+\.glb$/);
    assert.ok(facility.model.startsWith('vnlk-'), 'Keep the procedural fallback');
  }
});

for (const facility of authored) {
  test(`VNLK ${facility.id} GLB replaces the procedural visual in place`, async () => {
    const gltf = await readAsset(facility);
    const result = createExternalAirportFacilities([facility], 2836, () => Promise.resolve(gltf));
    const anchor = result.group.getObjectByName(facility.model);
    assert.equal(result.gazeTargets[0].object, anchor);
    assert.ok(anchor.children.some(child => child.isMesh || child.isGroup));
    await Promise.resolve();
    assert.ok(anchor.children.includes(gltf.scene));
    assert.ok(anchor.children.every(child => child === gltf.scene || child.isLight));
    assert.deepEqual(anchor.position.toArray(), facility.position);
    assert.equal(anchor.rotation.y, facility.rotationY);
    const [x, , z] = facility.position;
    assert.ok(result.hasModeledBuilding(x, z));
    const colors = new Set();
    gltf.scene.traverse(obj => { if (obj.isMesh) colors.add(obj.material.color.getHex()); });
    assert.ok(colors.size >= 3, 'Preserve distinct exported surface materials');
    result.dispose();
    assert.equal(anchor.children.length, 0);
  });
}

test('VNLK terminal and wall stay inside their local collision boxes', async () => {
  for (const facility of [byId('terminal'), byId('upper-wall')]) {
    const { scene } = await readAsset(facility);
    const { min, max } = new Box3().setFromObject(scene);
    const { halfX, halfZ, maxAltitudeM } = facility.collision;
    assert.ok(min.x >= -halfX - 1e-3 && max.x <= halfX + 1e-3, facility.id);
    assert.ok(min.z >= -halfZ - 1e-3 && max.z <= halfZ + 1e-3, facility.id);
    assert.ok(max.y <= maxAltitudeM - facility.position[1], facility.id);
    // Foundations reach below the sloping DEM so no edge floats.
    assert.ok(min.y <= -2 && min.y >= -3, facility.id);
  }
});

test('VNLK terminal leaves a flat roof for the tower at its base elevation', async () => {
  const terminal = byId('terminal');
  const tower = byId('tower');
  const { scene } = await readAsset(terminal);
  const dx = tower.position[0] - terminal.position[0];
  const dz = tower.position[2] - terminal.position[2];
  const c = Math.cos(terminal.rotationY);
  const s = Math.sin(terminal.rotationY);
  const local = [dx * c - dz * s, dx * s + dz * c];
  const roof = tower.position[1] - terminal.position[1];
  scene.updateMatrixWorld(true);
  for (const [ox, oz] of [[0, 0], [3, 3], [-3, 3], [3, -3], [-3, -3]]) {
    const ray = new Raycaster(new Vector3(local[0] + ox, 30, local[1] + oz), new Vector3(0, -1, 0));
    const top = 30 - ray.intersectObject(scene, true)[0].distance;
    assert.ok(Math.abs(top - roof) < .01, `roof slab ${top} vs tower base ${roof}`);
  }
});

test('VNLK tower fits its cylinder; only the mast rises above the roof', async () => {
  const tower = byId('tower');
  const points = vertices((await readAsset(tower)).scene);
  for (const p of points) {
    assert.ok(Math.hypot(p.x, p.z) <= tower.radius + 1e-3);
    if (p.y > tower.height + 1e-3) assert.ok(Math.hypot(p.x, p.z) <= 1.2);
  }
  assert.ok(Math.max(...points.map(p => p.y)) < tower.height + 7.5, 'Beacon stays above mast');
});

test('VNLK tower beacon keeps blinking after the GLB swap', async () => {
  const tower = byId('tower');
  const gltf = await readAsset(tower);
  const result = createExternalAirportFacilities([tower], 2836, () => Promise.resolve(gltf));
  await Promise.resolve();
  const beacon = result.group.getObjectByName('vnlk-tower').children.find(child => child.isLight);
  assert.ok(beacon);
  result.update(.1);
  const on = beacon.intensity;
  result.update(.6);
  assert.notEqual(beacon.intensity, on);
  result.dispose();
});

test('missing VNLK GLB keeps the procedural building', async t => {
  const warning = t.mock.method(console, 'warn', () => {});
  const terminal = byId('terminal');
  const result = createExternalAirportFacilities([terminal], 2836, () => Promise.reject(Error('404')));
  const anchor = result.group.getObjectByName('vnlk-terminal');
  const before = anchor.children.length;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(anchor.children.length, before);
  result.dispose();
});

test('late VNLK GLB is disposed after the tile leaves', async () => {
  const wall = byId('upper-wall');
  const gltf = await readAsset(wall);
  let disposed = false;
  gltf.scene.getObjectByProperty('isMesh', true).geometry.addEventListener('dispose', () => { disposed = true; });
  const result = createExternalAirportFacilities([wall], 2836, () => Promise.resolve(gltf));
  result.dispose();
  await Promise.resolve();
  assert.ok(disposed);
  assert.equal(gltf.scene.parent, null);
});

test('VNLK glazing follows airport dusk, including GLBs that load at night', async () => {
  const glazed = authored.filter(facility => facility.windowMaterials);
  const models = await Promise.all(glazed.map(readAsset));
  const result = createExternalAirportFacilities(glazed, 2836,
    async path => models[glazed.findIndex(facility => facility.asset === path)]);
  const lights = createExternalAirportLighting([], { setDusk: result.setDusk });
  lights.update(-.2);
  await Promise.resolve();
  const windows = models.map(({ scene }, i) =>
    scene.children.find(child => child.material.name === glazed[i].windowMaterials[0]).material);
  for (const material of windows) assert.ok(material.emissiveIntensity > 0);
  lights.update(.5);
  for (const material of windows) assert.equal(material.emissiveIntensity, 0);
  result.dispose();
  lights.dispose();
});
