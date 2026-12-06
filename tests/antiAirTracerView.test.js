import assert from 'node:assert/strict';
import test from 'node:test';
import { NormalBlending, Scene, Vector3 } from 'three';
import { AA_TRAIL_SECONDS, AntiAirTracerView } from '../src/weapons/AntiAirTracerView.js';

test('AA tracer view mirrors in-flight rounds as stretched ellipses', () => {
  const scene = new Scene();
  const view = new AntiAirTracerView(scene);
  assert.equal(scene.children.length, 1);
  assert.equal(scene.children[0].name, 'AntiAirTracers');
  assert.equal(view.material.uniforms.nearScale.value, 2000);
  assert.equal(view.material.uniforms.minPixels.value, 2);
  assert.equal(view.material.uniforms.maxPixels.value, 18);
  assert.equal(view.material.uniforms.widthMin.value, 1);
  assert.equal(view.material.uniforms.widthMax.value, 2.5);
  assert.equal(view.material.uniforms.trailSeconds.value, AA_TRAIL_SECONDS);
  assert.equal(view.material.uniforms.tracerOpacity.value, 0.58);
  assert.equal(view.material.uniforms.pixelRatio.value, 1);
  assert.equal(view.material.blending, NormalBlending);
  assert.match(view.material.vertexShader, /logdepthbuf_vertex/);
  assert.match(view.material.fragmentShader, /logdepthbuf_fragment/);
  assert.match(view.material.fragmentShader, /vHalfLength/);
  assert.match(view.material.fragmentShader, /across \/ max\(vRadius \* taper/);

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
  assert.deepEqual([...view.velocities.slice(0, 9)], [0, 0, 0, 0, 0, 0, 0, 0, 0]);

  view.sync([]);
  assert.equal(view.geometry.drawRange.count, 0);
  view.dispose();
  assert.equal(scene.children.length, 0);
});

test('AA tracer ellipses use each round velocity for their axis', () => {
  const scene = new Scene();
  const view = new AntiAirTracerView(scene);
  view.sync([{
    antiAir: [{ gun: { bullets: [{ position: new Vector3(20, 100, -50), velocity: new Vector3(500, 100, -200) }] } }],
  }]);
  assert.deepEqual([...view.velocities.slice(0, 3)], [500, 100, -200]);
  view.dispose();
});

test('AA tracer view follows renderer pixel ratio and drawing buffer', () => {
  const scene = new Scene();
  const size = { x: 0, y: 0 };
  const renderer = {
    getPixelRatio: () => 1.5,
    getDrawingBufferSize: target => {
      target.set(900, 600);
      size.x = target.x;
      size.y = target.y;
      return target;
    },
  };
  const view = new AntiAirTracerView(scene, renderer);
  assert.equal(view.material.uniforms.pixelRatio.value, 1.5);
  view.sync([]);
  assert.equal(view.material.uniforms.pixelRatio.value, 1.5);
  assert.equal(size.x, 900);
  assert.equal(size.y, 600);
  view.dispose();
});
