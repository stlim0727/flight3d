import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createVerifiedGltfLoader } from '../src/aircraft/verifiedGltfLoader.js';

const glb = () => {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0 }));
  const padded = json.subarray(0, Math.ceil(json.length / 4) * 4);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + 8 + padded.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(0, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, padded, binHeader]);
};

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function withLoader(asset, bytes, onLoad, onError) {
  const calls = [];
  const Loader = createVerifiedGltfLoader(() => async ({ url }) => {
    calls.push(url);
    if (url !== asset.url) throw new Error('unexpected url');
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  });
  const loader = new Loader();
  loader.assetForUrl = () => asset;
  let settle;
  const done = new Promise(resolve => { settle = resolve; });
  loader.load(asset.url, wrap(onLoad ?? (() => {}), settle), undefined, wrap(onError ?? (() => {}), settle));
  return { calls, done };
}

function wrap(callback, settle) {
  return value => { try { callback(value); } finally { settle(); } };
}

test('verified GLTF loader hashes once and parses the fetched bytes', async () => {
  const bytes = glb();
  const asset = { url: 'https://packs.example.test/model.glb', sha256: sha256(bytes) };
  const parsed = [];
  const { calls, done } = withLoader(asset, bytes, result => parsed.push(result), error => assert.fail(String(error)));
  await done;
  assert.equal(parsed.length, 1, 'model parsed once');
  assert.deepEqual(calls, [asset.url], 'asset fetched once by the shared verifier');
});

test('verified GLTF loader rejects a checksum mismatch via onError', async () => {
  const bytes = glb();
  const asset = { url: 'https://packs.example.test/model.glb', sha256: '0'.repeat(64) };
  let error = null;
  const { done } = withLoader(asset, bytes, () => assert.fail('must not parse bad bytes'), err => { error = err; });
  await done;
  assert.match(String(error), /sha256 mismatch/i);
});


test('verified GLTF loader follows the active pack verifier after a switch', async () => {
  const bytes = glb();
  const asset = { url: 'https://packs.example.test/model.glb', sha256: sha256(bytes) };
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  let active = async () => { throw new Error('old verifier'); };
  const Loader = createVerifiedGltfLoader(() => active);
  const loader = new Loader();
  loader.assetForUrl = () => asset;
  active = async () => buffer;
  let loaded = 0;
  let failure = null;
  // Verification hashes with crypto.subtle on the libuv threadpool, so wait for
  // the loader's own callback instead of a fixed number of event-loop turns.
  await new Promise(resolve => {
    loader.load(asset.url, () => { loaded++; resolve(); }, undefined, error => { failure = error; resolve(); });
  });
  assert.equal(failure, null, String(failure));
  assert.equal(loaded, 1);
});


test('verified GLTF loader falls back to an ordinary load for unpinned URLs', async () => {
  const bytes = glb();
  const Loader = createVerifiedGltfLoader(() => async () => bytes);
  const loader = new Loader();
  loader.assetForUrl = () => null;
  let loaded = 0;
  // Stub the inherited FileLoader path: no network in this unit test.
  const originalLoad = GLTFLoader.prototype.load;
  GLTFLoader.prototype.load = function (url, onLoad) { onLoad({ scene: {} }); };
  try {
    GLTFLoader.prototype.load.call(loader, 'blob:test', () => { loaded++; }, undefined, error => assert.fail(String(error)));
  } finally {
    GLTFLoader.prototype.load = originalLoad;
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loaded, 1);
});


test('verified GLTF loader never falls back when a pin exists but verification fails', async () => {
  const bytes = glb();
  const asset = { url: 'https://packs.example.test/model.glb', sha256: sha256(bytes) };
  const Loader = createVerifiedGltfLoader(() => async () => { throw new Error('asset sha256 mismatch'); });
  const loader = new Loader();
  loader.assetForUrl = () => asset;
  let loaded = 0;
  let error = null;
  await new Promise(resolve => {
    loader.load(asset.url, () => { loaded++; resolve(); }, undefined, err => { error = err; resolve(); });
  });
  assert.equal(loaded, 0);
  assert.match(String(error), /sha256 mismatch/i);
});
