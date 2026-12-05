import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene, Group, Mesh, PerspectiveCamera } from 'three';
import { compileVisibleScene, QUALITY_SHADER_HOLD_MS, QualityShaderWarmup } from '../src/core/sceneShaderWarmup.js';

test('shader warmup excludes hidden subtrees and other camera layers without moving scene objects', async () => {
  const scene = new Scene(), camera = new PerspectiveCamera();
  const visible = new Mesh(), hiddenParent = new Group(), hidden = new Mesh(), otherLayer = new Mesh();
  hiddenParent.visible = false; hiddenParent.add(hidden); otherLayer.layers.set(1);
  scene.add(visible, hiddenParent, otherLayer);
  const children = [...scene.children];
  let compiled;
  const renderer = { compileAsync(root, viewCamera, targetScene) {
    assert.equal(viewCamera, camera); assert.equal(targetScene, scene);
    compiled = []; root.traverse(object => compiled.push(object));
    return Promise.resolve('ready');
  } };
  assert.equal(await compileVisibleScene(renderer, scene, camera), 'ready');
  assert.ok(compiled.includes(visible));
  assert.ok(!compiled.includes(hidden)); assert.ok(!compiled.includes(otherLayer));
  assert.deepEqual(scene.children, children); assert.equal(visible.parent, scene);
  assert.equal(hidden.parent, hiddenParent); assert.equal(hiddenParent.visible, false);
});

test('a quality change holds scene draws until its programs link', async () => {
  let now = 0, resolve, compiles = 0;
  const settled = [];
  const warmup = new QualityShaderWarmup({
    clock: () => now,
    compile: () => { compiles++; return new Promise(done => { resolve = done; }); },
    onSettled: report => settled.push(report),
  });
  assert.equal(warmup.holdFrame(), false, 'nothing requested');
  warmup.request();
  assert.equal(compiles, 0, 'compiles on the next frame, after the scene update');
  assert.equal(warmup.holdFrame(), true);
  assert.equal(compiles, 1);
  now = 200;
  assert.equal(warmup.holdFrame(), true);
  resolve();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  now = 240;
  assert.equal(warmup.holdFrame(), false);
  assert.deepEqual(settled, [{ heldMs: 240, timedOut: false }]);
  assert.equal(warmup.holdFrame(), false, 'released once');
});

test('the quality-change hold is bounded and survives a failed compile', async () => {
  let now = 0;
  const settled = [];
  const hung = new QualityShaderWarmup({ clock: () => now, compile: () => new Promise(() => {}), onSettled: r => settled.push(r) });
  hung.request();
  assert.equal(hung.holdFrame(), true);
  now = QUALITY_SHADER_HOLD_MS;
  assert.equal(hung.holdFrame(), false);
  assert.deepEqual(settled, [{ heldMs: QUALITY_SHADER_HOLD_MS, timedOut: true }]);

  const warn = console.warn;
  console.warn = () => {};
  try {
    const failing = new QualityShaderWarmup({ clock: () => 0, compile: () => { throw new Error('lost context'); } });
    failing.request();
    assert.equal(failing.holdFrame(), true);
    await new Promise(done => setTimeout(done, 0));
    assert.equal(failing.holdFrame(), false);
  } finally { console.warn = warn; }
});
