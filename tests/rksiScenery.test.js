import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { pointInRing, segmentDistance } from '../src/geospatial/incheonDressing.js';
import pack from '../src/config/rksiScenery.json' with { type: 'json' };
import { createIncheonBuildings } from '../src/environment/IncheonBuildings.js';
import { AirportNightLighting } from '../src/environment/AirportNightLighting.js';
import { createBuildingMaterials } from '../src/previews/incheonCityAssets.js';
import { placeBuilding } from '../src/previews/incheonGeometry.js';

const patch = JSON.parse(await readFile(new URL('../public/scenery/incheon/patch.json', import.meta.url)));
const height = (x, z) => 7 + x * .0002 + z * .0003;
const records = pack.buildings.map(({ feature: id }) => {
  const feature = patch.features.find(f => f.id === id);
  const shape = new THREE.Shape(feature.parts[0].slice(0, -1).map(([x,z]) => new THREE.Vector2(x,-z)));
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: feature.height.meters, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  return { feature, ...placeBuilding(geometry, height, feature.height.meters) };
});

async function readPack(url) {
  assert.equal(url, '/' + pack.asset);
  const bytes = await readFile(new URL('../public' + url, import.meta.url));
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
}

test('RKSI drapes GLB base vertices on the patch, preserving ring coordinates and collision ceilings', async () => {
  const lighting = new AirportNightLighting(new THREE.Group(), []);
  lighting.update(-1);
  const { buildings, ready } = createIncheonBuildings(records, createBuildingMaterials(), height, lighting, readPack);
  const lod = buildings.getObjectByName('rksi-architecture');
  assert.equal(lod.children.length, 1);
  assert.equal(await ready, true);
  buildings.updateMatrixWorld(true);
  for (const [i, entry] of pack.buildings.entries()) {
    const root = buildings.getObjectByName(entry.id);
    const { floor, feature } = records[i];
    const ring = feature.parts[0];
    const base = [];
    let windows = 0;
    root.traverse(mesh => {
      if (!mesh.isMesh) return;
      if (mesh.material.name === 'Curtain glass') {
        assert.ok(mesh.material.emissive.getHex() !== 0 && mesh.material.emissiveIntensity > 0);
        windows++;
      }
      const p = mesh.geometry.attributes.position;
      const v = new THREE.Vector3();
      for (let j = 0; j < p.count; j++) {
        v.fromBufferAttribute(p, j).applyMatrix4(mesh.matrixWorld);
        assert.ok(v.y <= floor + feature.height.meters + .001);
        // Only the 12 cm facade framing projects beyond the OSM footprint.
        assert.ok(pointInRing(v.x, v.z, ring) || ring.some((a, k) =>
          k > 0 && segmentDistance(v.x, v.z, ring[k - 1], a) <= .121));
        if (v.y < floor) {
          assert.ok(Math.abs(v.y - height(v.x, v.z)) < .001);
          base.push([v.x, v.z]);
        }
      }
    });
    assert.ok(windows > 0);
    for (const [x,z] of feature.parts[0]) {
      assert.ok(base.some(([a,b]) => Math.hypot(a-x, b-z) < .001), entry.id + ' footprint ' + [x,z]);
    }
  }
  lighting.update(.6);
  buildings.getObjectByName('rksi-detailed-shells').traverse(node => {
    if (node.material?.name === 'Curtain glass') assert.equal(node.material.emissive.getHex(), 0);
  });
  const camera = new THREE.PerspectiveCamera();
  for (const [distance, expected] of [[800,0], [3300,1], [3000,1], [2800,0]]) {
    camera.position.copy(lod.position);
    camera.position.z += distance;
    camera.updateMatrixWorld();
    lod.update(camera);
    assert.equal(lod.getCurrentLevel(), expected);
    assert.equal(lod.children.filter(child => child.visible).length, 1);
  }
});

test('RKSI keeps the original shells if the pack is missing or incomplete', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const load of [async () => { throw Error('offline'); }, async () => ({ scene: new THREE.Group() })]) {
    const { buildings, ready } = createIncheonBuildings(records, createBuildingMaterials(), height, null, load);
    assert.equal(await ready, false);
    const lod = buildings.getObjectByName('rksi-architecture');
    assert.equal(lod.children.length, 1);
    assert.equal(lod.children[0].name, 'rksi-original-shells');
    assert.ok(lod.children[0].visible && lod.children[0].children.length);
  }
  assert.equal(warn.mock.callCount(), 2);
});
