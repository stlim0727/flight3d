import assert from 'node:assert/strict';
import test from 'node:test';
import { NormalBlending, Scene, Vector3 } from 'three';
import { AntiAirTracerView } from '../src/weapons/AntiAirTracerView.js';

test('AA tracer view mirrors in-flight rounds with distance-clamped sizing', () => {
  const scene = new Scene();
  const view = new AntiAirTracerView(scene);
  assert.equal(scene.children[0].name, 'AntiAirTracers');
  assert.equal(view.material.uniforms.nearScale.value, 750);
  assert.equal(view.material.uniforms.minPixels.value, 5);
  assert.equal(view.material.uniforms.maxPixels.value, 12);
  assert.equal(view.material.uniforms.tracerOpacity.value, 0.85);
  assert.equal(view.material.uniforms.pixelRatio.value, 1);
  assert.equal(view.material.blending, NormalBlending);

  const vessels = [
    {
      antiAir: [
        { gun: { bullets: [{ position: new Vector3(1, 2, 3) }, { position: new Vector3(4, 5, 6) }] } },
        { gun: { bullets: [] } },
      ],
    },
    { antiAir: [{ gun: { bullets: [{ position: new Vector3(7, 8, 9) }] } }] },
  ];
  view.sync(vessels);
  assert.equal(view.geometry.drawRange.count, 3);
  assert.deepEqual([...view.positions.slice(0, 9)], [1, 2, 3, 4, 5, 6, 7, 8, 9]);

  view.sync([]);
  assert.equal(view.geometry.drawRange.count, 0);
  view.dispose();
  assert.equal(scene.children.length, 0);
});

test('AA tracer view follows renderer pixel ratio', () => {
  const scene = new Scene();
  const renderer = { getPixelRatio: () => 1.5 };
  const view = new AntiAirTracerView(scene, renderer);
  assert.equal(view.material.uniforms.pixelRatio.value, 1.5);

  renderer.getPixelRatio = () => 2;
  view.sync([]);
  assert.equal(view.material.uniforms.pixelRatio.value, 2);
  view.dispose();
});
