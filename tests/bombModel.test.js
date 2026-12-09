import assert from 'node:assert/strict';
import test from 'node:test';
import { Box3, Group, Mesh, BoxGeometry, Scene, Vector3 } from 'three';
import { normalizeBombModel } from '../src/weapons/bombModel.js';
import { MissileCombatView } from '../src/weapons/MissileCombatView.js';
import { validateAddonManifest } from '../src/addons/addonContract.js';

const sha = 'a'.repeat(64);

function manifest(model) {
  return {
    schemaVersion: 1,
    id: 'pacific/aircraft/d3a1-val',
    publisher: 'pacific',
    version: '1.0.0',
    addonApiRange: { min: '1.8.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-4.0',
    attribution: 'test',
    aircraft: {
      id: 'd3a1-val',
      physics: {
        profile: 'flight-model-v1',
        massKg: 1000, wingAreaM2: 16, wingspanM: 10, lengthM: 8,
        propulsion: { numEngines: 1, maxStaticThrustPerEngineN: 8000, fuelCapacityKg: 120 },
      },
      model: { url: 'https://pack.example/a.glb', sha256: sha },
      controlBindings: {},
      weapons: { bomb: { id: 'd3a-centerline', label: '250 kg bomb', mount: [0, -1.2, 0], model } },
    },
    assets: [{ url: 'https://pack.example/a.glb', sha256: sha }],
  };
}

test('bomb model contract accepts a pinned GLB and rejects bad lengths', () => {
  const good = manifest({ url: 'https://pack.example/bomb.glb', sha256: sha, lengthM: 2.5 });
  assert.equal(validateAddonManifest(good, { addonApiVersion: '1.8.0' }).ok, true);
  const bad = manifest({ url: 'https://pack.example/bomb.glb', sha256: 'short', lengthM: 20 });
  const result = validateAddonManifest(bad, { addonApiVersion: '1.8.0' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes('bomb.model')));
});

test('normalizeBombModel centers, points -Z, and scales to the declared length', () => {
  const source = new Group();
  // 1 m long on X, offset from origin, as in the downloaded Quaternius bomb.
  const mesh = new Mesh(new BoxGeometry(1, 0.2, 0.2));
  mesh.position.set(5, 2, 0);
  source.add(mesh);
  const model = normalizeBombModel(source, 2.5);
  assert.ok(model);
  model.updateMatrixWorld(true);
  const box = new Box3().setFromObject(model);
  const size = box.getSize(new Vector3());
  assert.ok(Math.abs(Math.max(size.x, size.z) - 2.5) < 1e-6, `nose-to-tail length is 2.5 m, got ${size.toArray()}`);
  assert.ok(Math.max(size.x, size.y) <= 0.91, 'girth stays bomb-shaped');
  assert.ok(box.getCenter(new Vector3()).length() < 1e-6, 'centered at origin');
  // The original +X nose becomes -Z, so the visible box stays centered either way.
  assert.ok(Math.abs(model.rotation.y + Math.PI / 2) < 1e-6);
});

test('combat view falls back to the procedural bomb when no descriptor is given', () => {
  const scene = new Scene();
  const bomb = { position: new Vector3(), velocity: new Vector3(0, 0, -100), forward: new Vector3(0, 0, -1) };
  const view = new MissileCombatView(scene, { bombs: [bomb], targets: [], missiles: [], flares: [], chaffClouds: [] });
  view.sync(0);
  const group = view.bombViews.get(bomb);
  assert.ok(group);
  assert.equal(group.children.length, 1);
  assert.ok(group.children[0].geometry.type === 'LatheGeometry');
  view.clear();
  assert.equal(view.bombViews.size, 0);
});

test('shared bomb template clones stay independent and keep their geometry', async () => {
  const { loadBombModel } = await import('../src/weapons/bombModel.js');
  const source = new Group();
  source.add(new Mesh(new BoxGeometry(1, 0.2, 0.2)));
  // In Node the loader returns null; verify the normalizer's clones directly.
  const template = normalizeBombModel(source, 2.5);
  const first = template.clone(true);
  const second = template.clone(true);
  assert.notEqual(first, second);
  assert.equal(first.children[0].children[0].geometry, second.children[0].children[0].geometry);
  const view = new Scene();
  view.add(first, second);
  view.remove(first);
  assert.ok(second.parent === view);
  assert.ok(second.children[0].children[0].geometry.attributes.position);
});
