import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, InstancedMesh, Matrix4, Mesh } from 'three';
import { groundMask, measureIncheonGround, roadOverlap } from '../scripts/lib/incheonGroundSurvey.mjs';
import { serviceRoadGeometry } from '../src/environment/GeographicRoads.js';

test('local service strips follow terrain and break across excluded intervals', () => {
  const ways = [{ line: [[-24, 0], [24, 0]], width: 4 }];
  const height = x => 7 + x / 10;
  assert.equal(serviceRoadGeometry(ways, height, () => false), null);
  const geometry = serviceRoadGeometry(ways, height, (x, z, r) => Math.abs(x) > r + 1);
  const mask = groundMask([new Mesh(geometry)], 30);
  assert.ok(mask.covers(-16, 0) && mask.covers(16, 0));
  assert.equal(mask.covers(0, 0), false);
  const p = geometry.attributes.position;
  for (let i = 0; i < p.count; i++) assert.ok(Math.abs(p.getY(i) - height(p.getX(i)) - 0.35) < 1e-5);
});

test('the ground mask clips to the patch and counts overlapping instances once', () => {
  const geometry = new BoxGeometry(4, 3, 2).toNonIndexed();
  const trees = new InstancedMesh(geometry, undefined, 3);
  trees.setMatrixAt(0, new Matrix4());
  trees.setMatrixAt(1, new Matrix4().makeTranslation(2, 1, 0));
  trees.setMatrixAt(2, new Matrix4().makeTranslation(100, 0, 0));
  const mask = groundMask([trees], 3);
  assert.equal(mask.areaM2, 10);
  assert.equal(mask.covers(-2, 0), true);
  assert.equal(mask.covers(3, 0), false);
  assert.equal(mask.covers(-3, 1), false);
});

test('road coverage weights centreline length and separates local-only road classes', () => {
  const road = new Mesh(new BoxGeometry(4, 1, 2));
  road.position.x = 1;
  const mask = groundMask([null, road], 5);
  assert.equal(mask.areaM2, 8);
  const overlap = roadOverlap([
    { kind: 'road', highway: 'trunk_link', parts: [[[-3, 0], [-1, 0], [5, 0]]] },
    { kind: 'road', highway: 'service', parts: [[[0, 3], [0, 3], [2, 3]]] },
    { kind: 'road', area: true },
    { kind: 'building' },
  ], mask);
  assert.deepEqual(overlap, {
    major: { lengthM: 8, coveredM: 4 },
    service: { lengthM: 2, coveredM: 0 },
  });
});

test('an unmounted airport does not produce an empty coverage report', async () => {
  await assert.rejects(measureIncheonGround({ activeAirport: 'incheon' }), /required/);
});
