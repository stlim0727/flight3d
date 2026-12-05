import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene, Vector3 } from 'three';
import { AntiAirTracerView } from '../src/weapons/AntiAirTracerView.js';

test('AA tracer view mirrors in-flight rounds at a constant screen size', () => {
  const scene = new Scene();
  const view = new AntiAirTracerView(scene);
  assert.equal(scene.children[0].name, 'AntiAirTracers');
  assert.equal(view.material.sizeAttenuation, false);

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
