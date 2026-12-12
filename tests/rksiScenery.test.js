import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { pointInRing, segmentDistance } from '../src/geospatial/incheonDressing.js';
import { intersectsBuilding } from '../src/environment/IncheonAirport.js';
import { projectToLocal } from '../src/geospatial/incheon.js';
import t2 from '../src/config/rksiTerminal2.json' with { type: 'json' };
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

test('RKSI T2 uses the projected perimeter and keeps both courtyards open', async () => {
  const source = JSON.parse(await readFile(new URL('../assets/blender/rksi/terminal2-source.json', import.meta.url)));
  const [points, ...holes] = source.latLonRings.map(r => r.map(p => projectToLocal(...p)));
  const feature = t2.footprint;
  assert.deepEqual(feature.parts, [points]);
  assert.deepEqual(feature.holes, holes);
  assert.equal(holes.length, 2);
  const collider = { points, holes };
  assert.ok(intersectsBuilding(collider, ...t2.center));
  const lighting = new AirportNightLighting(new THREE.Group(), []);
  const load = async url => {
    const bytes = await readFile(new URL('../public' + url, import.meta.url));
    return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
  };
  const shape = ring => new THREE.Shape(ring.slice(0,-1).map(([x,z]) => new THREE.Vector2(x,-z)));
  const outline = shape(points);
  outline.holes = holes.map(shape);
  const geometry = new THREE.ExtrudeGeometry(outline, { depth: feature.height.meters, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  const record = { feature, ...placeBuilding(geometry, height, feature.height.meters) };
  const { buildings, ready } = createIncheonBuildings([record], createBuildingMaterials(), height, lighting, load, t2);
  assert.equal(await ready, true);
  buildings.updateMatrixWorld(true);
  const lod = buildings.getObjectByName('rksi-t2-architecture');
  assert.equal(lod.children.length, 2);
  for (const child of lod.children) {
    const hits = (x,z) => new THREE.Raycaster(new THREE.Vector3(x,100,z),
      new THREE.Vector3(0,-1,0)).intersectObject(child).length;
    assert.ok(hits(...t2.center));
    for (const ring of holes) {
      const [x,z] = [0,1].map(i => ring.reduce((sum,p) => sum + p[i], 0) / ring.length);
      assert.equal(hits(x,z), 0);
      assert.equal(intersectsBuilding(collider,x,z,1), false);
      assert.ok(intersectsBuilding(collider,x,z,40));
    }
  }
  buildings.getObjectByName('terminal2').traverse(mesh => {
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
      assert.ok(v.y <= record.floor + feature.height.meters + .001);
      assert.ok(intersectsBuilding(collider,v.x,v.z,.121), v.toArray().join(','));
    }
  });
});
