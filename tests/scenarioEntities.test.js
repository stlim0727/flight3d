import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { BoxGeometry, Mesh, MeshBasicMaterial, Quaternion, Scene, Vector3 } from 'three';
import { createAddonScenarioDriver } from '../src/addons/addonScenarioDriver.js';
import { loadScenarioEntityModel } from '../src/addons/loadScenarioEntityModel.js';
import { createScenarioEntities } from '../src/addons/scenarioEntities.js';
import { validateScenarioScripts, validateScriptCommand } from '../src/addons/scenarioScripts.js';
import { FLOW } from '../src/ui/GameFlowController.js';
import { VesselInstance } from '../src/environment/AddonVessels.js';

const hash = bytes => createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
const origin = { x: 0, y: 0, z: 0, headingDeg: 0 };
const asset = { id: 'marker', url: 'https://example.test/marker.glb', sha256: '1'.repeat(64) };
const capabilities = ['entities.spawn', 'entities.setPose', 'entities.despawn'];
const spawn = { op: 'spawn', id: 'marker', assetId: 'marker', pose: origin };
const script = {
  id: 'one', kind: 'scenario-script', abiVersion: 1, url: 'https://example.test/script.mjs',
  sha256: '2'.repeat(64), capabilities, entityAssets: [asset],
};
const flush = () => new Promise(resolve => setImmediate(resolve));

function triangleGlb(edit = () => {}) {
  const doc = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{
      bufferView: 0, componentType: 5126, count: 3, type: 'VEC3',
      min: [0, 0, 0], max: [1, 1, 0],
    }],
  };
  edit(doc);
  const json = JSON.stringify(doc);
  const padded = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4, ' '));
  const buffer = new ArrayBuffer(28 + padded.length + 36);
  const data = new DataView(buffer);
  const words = [0x46546c67, 2, buffer.byteLength, padded.length, 0x4e4f534a];
  words.forEach((word, index) => data.setUint32(index * 4, word, true));
  new Uint8Array(buffer, 20, padded.length).set(padded);
  data.setUint32(20 + padded.length, 36, true);
  data.setUint32(24 + padded.length, 0x004e4942, true);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) =>
    data.setFloat32(28 + padded.length + index * 4, value, true));
  return buffer;
}

test('entity commands require registered capabilities and a declared model ID', () => {
  assert.deepEqual(validateScenarioScripts([script]), []);
  assert.ok(validateScenarioScripts([{ ...script, entityAssets: [asset, asset] }]).length);
  assert.ok(validateScenarioScripts([{ ...script, entityAssets: undefined }]).length);
  assert.equal(validateScriptCommand({ entities: [spawn] }, capabilities, [asset]).ok, true);
  assert.equal(validateScriptCommand({ entities: [spawn] }, capabilities).ok, false);
  assert.equal(validateScriptCommand({ entities: [spawn] }, [], [asset]).ok, false);
  const badPose = { op: 'setPose', id: 'marker', pose: { ...origin, x: Infinity }, lerpSec: 1 };
  assert.equal(validateScriptCommand({ entities: [badPose] }, capabilities).ok, false);
});

test('entity commands allow a full carrier battery of mount poses', () => {
  const operations = Array.from({ length: 44 }, (_, index) => ({
    op: 'setPose', id: `marker-${index}`, pose: origin, lerpSec: 0.1,
  }));
  assert.equal(validateScriptCommand({ entities: operations }, capabilities, [asset]).ok, true);
  assert.equal(validateScriptCommand({ entities: [...operations, ...operations.slice(0, 21)] }, capabilities, [asset]).ok, false);
});

test('the loader verifies actual GLB bytes and rejects external resources and scene cycles', async () => {
  const buffer = triangleGlb();
  const verified = { ...asset, sha256: hash(buffer) };
  const model = await loadScenarioEntityModel(verified, {
    fetchImpl: async (url, options) => {
      assert.equal(url, asset.url);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      return new Response(buffer);
    },
  });
  assert.equal(model.children[0].geometry.attributes.position.count, 3);
  await assert.rejects(loadScenarioEntityModel(asset, { fetchImpl: async () => new Response(buffer) }), /checksum/);
  for (const edit of [
    doc => { doc.buffers[0].uri = 'https://example.test/unpinned.bin'; },
    doc => { doc.nodes[0].children = [0]; },
    doc => { doc.accessors[0].count = 90_000; },
  ]) {
    const bad = triangleGlb(edit);
    await assert.rejects(loadScenarioEntityModel({ ...asset, sha256: hash(bad) }, {
      fetchImpl: async () => new Response(bad),
    }), /entity-model/);
  }
});

test('the scenario driver applies poses between script ticks and disposes owned models', async () => {
  const scene = new Scene();
  const model = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  let disposed = false;
  model.geometry.addEventListener('dispose', () => { disposed = true; });
  const sim = {
    scene, gameFlow: { state: FLOW.FLIGHT }, demoDirector: {},
  };
  const commands = [
    { entities: [spawn] },
    { entities: [{ op: 'setPose', id: 'marker', pose: { ...origin, x: 10, headingDeg: 90 }, lerpSec: 1 }] },
  ];
  const driver = createAddonScenarioDriver(sim, {
    createEntities: graph => createScenarioEntities(graph, { loadModel: async () => model }),
    loadScript: async () => ({
      create: () => ({}),
      step: async () => commands.shift() ?? null,
      dispose() {},
    }),
  });
  driver.start(null, {
    id: 'scenario', scripts: [script],
    objectives: [{ id: 'survive', type: 'survive', durationSec: 10 }],
  });
  await flush();
  driver.update(0.1);
  await flush();
  const entity = scene.children[0];
  assert.equal(entity.children[0], model);
  driver.update(0.1);
  await flush();
  driver.update(0.05);
  assert.ok(Math.abs(entity.position.x - 0.5) < 1e-8);
  driver.update(0.95);
  assert.equal(entity.position.x, 10);
  assert.ok(new Vector3(0, 0, -1).applyQuaternion(entity.quaternion).distanceTo(new Vector3(1, 0, 0)) < 1e-8);
  driver.stop();
  assert.equal(scene.children.length, 0);
  assert.equal(disposed, true);
});

test('spectator follows scenario entities and vessel viewpoints without enabling takeover', async () => {
  const vessel = new VesselInstance({ id: 'carrier', descriptor: {}, x: 30, y: 1, z: 50, headingDeg: 90 });
  const fighter = {
    alive: true, faction: 'friendly', callsign: 'Fighter', aircraftId: 'F16',
    position: new Vector3(), quaternion: new Quaternion(),
  };
  const scene = new Scene();
  const sim = {
    scene, gameFlow: { state: FLOW.FLIGHT }, demoDirector: {},
    missileCombat: { targets: [fighter], dogfightSightings: new Set() },
    addonVessels: { vessels: [vessel], clear() {} },
    aircraft: { group: scene },
    cameraSystem: { setMode() {} },
    inputCoordinator: { updateInputBlocked() {} },
  };
  const commands = [{ entities: [spawn] }, { entities: [{ op: 'despawn', id: 'marker' }] }];
  const driver = createAddonScenarioDriver(sim, {
    createEntities: graph => createScenarioEntities(graph, { loadModel: async () => new Scene() }),
    loadScript: async () => ({
      create: () => ({}),
      step: async () => commands.shift() ?? null,
      dispose() {},
    }),
  });
  driver.start(null, {
    id: 'scenario', spectator: true,
    scripts: [script],
    spectatorViews: [
      { kind: 'script-entity', label: 'Raid', scriptId: 'one', entityId: 'marker' },
      { kind: 'vessel', label: 'Tower', vesselId: 'carrier', offset: [10, 40, -8], pitchDeg: -8 },
    ],
    objectives: [{ id: 'survive', type: 'survive', durationSec: 10 }],
  });
  try {
    const spectator = sim.squadronSpectator;
    assert.equal(spectator.followed, fighter);
    assert.equal(spectator.contactMarkerMode, 'full');
    sim.activeHudConfig = () => ({ contactMarkerMode: 'minimal' });
    assert.equal(spectator.contactMarkerMode, 'minimal');
    spectator.contactMarkerOverride = 'full';
    assert.equal(spectator.contactMarkerMode, 'full');
    spectator.contactMarkerOverride = null;
    delete sim.activeHudConfig;
    assert.equal(spectator.canTakeControl(), true);
    await flush();
    driver.update(0.1);
    await flush();
    assert.equal(spectator.cycleFollowed().callsign, 'Raid');
    assert.equal(spectator.canTakeControl(), false);
    assert.equal(spectator.cycleFollowed().callsign, 'Tower');
    assert.equal(spectator.followed.fixedView, true);
    assert.equal(spectator.contactMarkerMode, 'minimal');
    spectator.contactMarkerOverride = 'off';
    assert.equal(spectator.contactMarkerMode, 'off');
    spectator.contactMarkerOverride = null;
    assert.equal(spectator.canTakeControl(), false);
    assert.deepEqual(spectator.refresh(sim.missileCombat).position.toArray(), [38, 41, 60]);
    vessel.position.x += 20;
    assert.equal(spectator.refresh(sim.missileCombat).position.x, 58);
    assert.equal(spectator.cycleFollowed(), fighter);
    assert.equal(spectator.cycleFollowed().callsign, 'Raid');
    driver.update(0.15);
    await flush();
    spectator.refresh(sim.missileCombat);
    assert.equal(spectator.followed, fighter);
    assert.equal(spectator.canTakeControl(), true);
  } finally {
    driver.stop();
  }
});

test('despawn cancels pending loads, isolates owners and disposes stale results', async () => {
  const scene = new Scene();
  const loads = [];
  const entities = createScenarioEntities(scene, {
    loadModel: (_asset, { signal }) => new Promise(resolve => loads.push({ signal, resolve })),
  });
  entities.apply('one', [asset], [spawn]);
  entities.apply('two', [asset], [spawn]);
  entities.apply('one', [], [{ op: 'despawn', id: 'marker' }]);
  assert.equal(loads[0].signal.aborted, true);
  assert.equal(loads[1].signal.aborted, false);
  const stale = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  let disposed = false;
  stale.material.addEventListener('dispose', () => { disposed = true; });
  loads[0].resolve(stale);
  loads[1].resolve(new Mesh(new BoxGeometry(), new MeshBasicMaterial()));
  await flush();
  assert.equal(disposed, true);
  assert.deepEqual(scene.children.map(child => child.name), ['two:marker']);
  entities.removeOwner('two');
  assert.equal(scene.children.length, 0);
});

test('scenario load and live entity budgets apply across scripts', async () => {
  const scene = new Scene();
  const resolveLoads = [];
  const entities = createScenarioEntities(scene, {
    loadModel: () => new Promise(resolve => resolveLoads.push(resolve)),
  });
  const apply = start => {
    for (let index = start; index < start + 5; index++) {
      entities.apply(`owner-${index}`, [asset], [spawn]);
    }
  };
  const finish = async () => {
    for (const resolve of resolveLoads.splice(0)) resolve(new Mesh(new BoxGeometry(), new MeshBasicMaterial()));
    await flush();
  };
  // Four loads may be in flight; sixteen models may be live.
  for (let start = 0; start < 20; start += 5) {
    apply(start);
    assert.equal(resolveLoads.length, 4);
    await finish();
  }
  assert.equal(scene.children.length, 16);
  apply(20);
  assert.equal(resolveLoads.length, 0);
  assert.equal(scene.children.length, 16);
  entities.dispose();
});

test('entity poses carry pitch and roll so scripted aircraft can dive and bank', async () => {
  const valid = validateScriptCommand({ entities: [{ ...spawn, pose: { ...origin, pitchDeg: -70, rollDeg: 30 } }] },
    capabilities, [asset]);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.command.entities[0].pose, { x: 0, y: 0, z: 0, headingDeg: 0, pitchDeg: -70, rollDeg: 30 });
  assert.deepEqual(validateScriptCommand({ entities: [spawn] }, capabilities, [asset]).command.entities[0].pose,
    { x: 0, y: 0, z: 0, headingDeg: 0, pitchDeg: 0, rollDeg: 0 });
  for (const bad of [{ pitchDeg: 91 }, { pitchDeg: NaN }, { rollDeg: 181 }]) {
    assert.equal(validateScriptCommand({ entities: [{ ...spawn, pose: { ...origin, ...bad } }] },
      capabilities, [asset]).ok, false);
  }
  const scene = new Scene();
  const entities = createScenarioEntities(scene, { loadModel: async () => new Scene() });
  entities.apply('one', [asset], [{ ...spawn, pose: { ...origin, headingDeg: 90, pitchDeg: -90, rollDeg: 0 } }]);
  await flush();
  const root = entities.getAnchor('one', 'marker');
  assert.ok(new Vector3(0, 0, -1).applyQuaternion(root.quaternion).distanceTo(new Vector3(0, -1, 0)) < 1e-8);
  entities.apply('one', [asset], [{ op: 'setPose', id: 'marker', pose: { ...origin, rollDeg: 90 }, lerpSec: 0 }]);
  // Positive roll banks right: the right wing (+X) points down.
  assert.ok(new Vector3(1, 0, 0).applyQuaternion(root.quaternion).distanceTo(new Vector3(0, -1, 0)) < 1e-8);
  entities.dispose();
});

test('driver scales entity budgets so all 44 CV-6 AA mounts render', async () => {
  const scene = new Scene();
  const antiAir = Array.from({ length: 44 }, (_, index) => ({ id: `aa-${index}` }));
  const sim = {
    scene, gameFlow: { state: FLOW.FLIGHT }, demoDirector: {},
    addonVessels: { vessels: [{ id: 'cv6', antiAir }], clear() {} },
  };
  let spawned = false;
  const driver = createAddonScenarioDriver(sim, {
    createEntities: (graph, options) => createScenarioEntities(graph, {
      ...options,
      loadModel: async () => new Mesh(new BoxGeometry(), new MeshBasicMaterial()),
    }),
    loadScript: async () => ({
      create: () => ({}),
      step: async () => {
        if (spawned) return null;
        spawned = true;
        return {
          entities: antiAir.map(b => ({ op: 'spawn', id: b.id, assetId: 'marker', pose: origin })),
        };
      },
      dispose() {},
    }),
  });
  driver.start(null, {
    id: 'cv6-aa', scripts: [script],
    objectives: [{ id: 'survive', type: 'survive', durationSec: 10 }],
  });
  await flush();
  driver.update(0.1);
  await flush();
  assert.equal(scene.children.length, 44);
  driver.stop();
});

test('entity asset transforms are bounded and applied when a model mounts', async () => {
  const transformed = {
    ...asset,
    transform: { position: [-2, 0.45, -1.5], rotationDeg: [0, 90, 0], scale: 3 },
  };
  assert.deepEqual(validateScenarioScripts([{ ...script, entityAssets: [transformed] }]), []);
  assert.deepEqual(validateScenarioScripts([{ ...script, entityAssets: [{ ...asset, transform: { rotationDeg: [0, 180, 0] } }] }]), []);
  for (const transform of [
    { position: [0, 0] }, { rotationDeg: [0, 361, 0] }, { scale: 0 }, { scale: 101 }, null,
  ]) {
    assert.ok(validateScenarioScripts([{ ...script, entityAssets: [{ ...asset, transform }] }]).length);
  }
  const scene = new Scene();
  let mounted;
  const entities = createScenarioEntities(scene, {
    loadModel: async () => {
      mounted = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
      return mounted;
    },
  });
  entities.apply('owner', [transformed], [spawn]);
  await flush();
  assert.deepEqual(mounted.position.toArray(), [-2, 0.45, -1.5]);
  assert.deepEqual(mounted.scale.toArray(), [3, 3, 3]);
  assert.ok(Math.abs(mounted.rotation.y - Math.PI / 2) < 1e-8);
  entities.dispose();
});
