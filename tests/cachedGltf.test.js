import test from 'node:test';
import assert from 'node:assert/strict';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { fetchGltfArrayBuffer, loadCachedGltf, loadCachedGltfAsync } from '../src/aircraft/cachedGltf.js';

test('fetchGltfArrayBuffer deduplicates concurrent and repeated fetches with isolated copies', async () => {
  let fetches = 0;
  const sourceBytes = new Uint8Array([1, 2, 3, 4]).buffer;
  const fetchImpl = async () => {
    fetches++;
    await Promise.resolve();
    return { ok: true, arrayBuffer: async () => sourceBytes };
  };

  const [a, b] = await Promise.all([
    fetchGltfArrayBuffer('/models/b737-800.glb', { fetchImpl }),
    fetchGltfArrayBuffer('/models/b737-800.glb', { fetchImpl }),
  ]);
  const c = await fetchGltfArrayBuffer('/models/b737-800.glb', { fetchImpl });

  assert.equal(fetches, 1);
  assert.notEqual(a, b, 'each consumer receives an isolated ArrayBuffer copy');
  assert.notEqual(b, c);
  new Uint8Array(a)[0] = 99;
  assert.equal(new Uint8Array(c)[0], 1, 'mutating one copy does not affect cached bytes');
});

test('fetchGltfArrayBuffer evicts failed fetches so retries can succeed', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts++;
    if (attempts === 1) return { ok: false, status: 500 };
    return { ok: true, arrayBuffer: async () => new Uint8Array([7, 8]).buffer };
  };

  await assert.rejects(() => fetchGltfArrayBuffer('/models/b737-800.glb', { fetchImpl }), /500/);
  const recovered = await fetchGltfArrayBuffer('/models/b737-800.glb', { fetchImpl });
  assert.equal(attempts, 2);
  assert.deepEqual([...new Uint8Array(recovered)], [7, 8]);
});

test('loadCachedGltfAsync parses each consumer into a fresh scene graph', async () => {
  let fetches = 0;
  let parses = 0;
  const fetchImpl = async () => {
    fetches++;
    return { ok: true, arrayBuffer: async () => new Uint8Array([10, 20]).buffer };
  };
  class FakeLoader {
    async parseAsync(buffer, resourcePath) {
      parses++;
      return { scene: { id: parses }, byteLength: buffer.byteLength, resourcePath };
    }
  }

  const first = await loadCachedGltfAsync('/models/b737-800.glb', { fetchImpl, LoaderClass: FakeLoader });
  const second = await loadCachedGltfAsync('/models/b737-800.glb', { fetchImpl, LoaderClass: FakeLoader });

  assert.equal(fetches, 1);
  assert.equal(parses, 2);
  assert.notEqual(first.scene, second.scene);
  assert.equal(first.resourcePath, '/models/');
  assert.equal(second.byteLength, 2);
});

test('loadCachedGltf delegates synchronously when GLTFLoader.prototype.load is mocked', (t) => {
  let completeLoad;
  let fetched = false;
  t.mock.method(GLTFLoader.prototype, 'load', (_url, onLoad) => { completeLoad = onLoad; });

  let loaded = null;
  loadCachedGltf('/stub.glb', (gltf) => { loaded = gltf; }, undefined, undefined, {
    fetchImpl: async () => { fetched = true; throw new Error('should not fetch'); },
  });

  assert.equal(typeof completeLoad, 'function');
  assert.equal(fetched, false);
  completeLoad({ scene: { stub: true } });
  assert.deepEqual(loaded, { scene: { stub: true } });
});
