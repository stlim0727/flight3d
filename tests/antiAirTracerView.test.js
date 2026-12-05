import assert from 'node:assert/strict';
import test from 'node:test';
import { NormalBlending, Scene, Vector3 } from 'three';
import { AA_TRAIL_SECONDS, AntiAirTracerView } from '../src/weapons/AntiAirTracerView.js';

test('AA tracer view mirrors in-flight rounds with distance-clamped sizing', () => {
  const scene = new Scene();
  const view = new AntiAirTracerView(scene);
  assert.equal(scene.children[0].name, 'AntiAirTracers');
  assert.equal(scene.children[1].name, 'AntiAirTracerStreaks');
  assert.equal(view.material.uniforms.nearScale.value, 750);
  assert.equal(view.material.uniforms.minPixels.value, 5);
  assert.equal(view.material.uniforms.maxPixels.value, 12);
  assert.equal(view.material.uniforms.tracerOpacity.value, 0.85);
  assert.equal(view.material.uniforms.pixelRatio.value, 1);
  assert.equal(view.material.blending, NormalBlending);
  assert.match(view.material.vertexShader, /logdepthbuf_vertex/);
  assert.match(view.material.fragmentShader, /logdepthbuf_fragment/);
  assert.match(view.trailMaterial.vertexShader, /logdepthbuf_vertex/);
  assert.match(view.trailMaterial.fragmentShader, /logdepthbuf_fragment/);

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
  assert.equal(view.trailGeometry.drawRange.count, 6);
  assert.deepEqual([...view.trailPositions.slice(0, 18)], [
    1, 2, 3, 1, 2, 3, 4, 5, 6, 4, 5, 6, 7, 8, 9, 7, 8, 9,
  ]);

  view.sync([]);
  assert.equal(view.geometry.drawRange.count, 0);
  assert.equal(view.trailGeometry.drawRange.count, 0);
  view.dispose();
  assert.equal(scene.children.length, 0);
});

test('AA tracer streaks trail each round along its velocity', () => {
  const scene = new Scene();
  const view = new AntiAirTracerView(scene);
  view.sync([{
    antiAir: [{ gun: { bullets: [{ position: new Vector3(20, 100, -50), velocity: new Vector3(500, 100, -200) }] } }],
  }]);
  assert.deepEqual([...view.trailPositions.slice(0, 6)], [
    20 - 500 * AA_TRAIL_SECONDS, 100 - 100 * AA_TRAIL_SECONDS, -50 + 200 * AA_TRAIL_SECONDS,
    20, 100, -50,
  ]);
  assert.ok(Math.abs(view.trailFades[0] - 0.15) < 1e-6);
  assert.equal(view.trailFades[1], 1);
  view.dispose();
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
