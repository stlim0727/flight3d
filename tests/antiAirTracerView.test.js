import assert from 'node:assert/strict';
import test from 'node:test';
import { AdditiveBlending, Scene, Vector3 } from 'three';
import { AA_TRAIL_SECONDS, AntiAirTracerView } from '../src/weapons/AntiAirTracerView.js';

test('AA tracer view mirrors in-flight rounds as light line segments', () => {
  const scene = new Scene();
  const view = new AntiAirTracerView(scene);
  assert.equal(scene.children.length, 1);
  assert.equal(scene.children[0].name, 'AntiAirTracers');
  assert.equal(scene.children[0].isLineSegments, true);
  assert.equal(view.material.uniforms.tracerOpacity.value, 0.78);
  assert.equal(view.material.blending, AdditiveBlending);
  assert.match(view.material.vertexShader, /logdepthbuf_vertex/);
  assert.match(view.material.fragmentShader, /logdepthbuf_fragment/);
  assert.doesNotMatch(view.material.vertexShader, /gl_PointSize/);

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
  assert.equal(view.geometry.drawRange.count, 6);
  assert.deepEqual([...view.positions.slice(0, 18)], [
    1, 2, 3, 1, 2, 3,
    4, 5, 6, 4, 5, 6,
    7, 8, 9, 7, 8, 9,
  ]);

  view.sync([]);
  assert.equal(view.geometry.drawRange.count, 0);
  view.dispose();
  assert.equal(scene.children.length, 0);
});

test('AA tracer segments extend backward along each round velocity', () => {
  const scene = new Scene();
  const view = new AntiAirTracerView(scene);
  view.sync([{
    antiAir: [{ gun: { bullets: [{ position: new Vector3(20, 100, -50), velocity: new Vector3(500, 100, -200) }] } }],
  }]);
  assert.deepEqual([...view.positions.slice(0, 6)], [
    20 - 500 * AA_TRAIL_SECONDS,
    100 - 100 * AA_TRAIL_SECONDS,
    -50 - (-200) * AA_TRAIL_SECONDS,
    20, 100, -50,
  ]);
  view.dispose();
});
