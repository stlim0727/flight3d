import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBuildingGeometryBuffers } from '../src/environment/geographicBuildingGeometryData.js';
import { cityRoofAtlasRgb } from '../src/environment/CityBuildingAssets.js';

test('buildBuildingGeometryBuffers returns empty tier slots for no placements', () => {
  const result = buildBuildingGeometryBuffers({
    placements: [],
    tierCount: 3,
    splitByTier: true,
    includeColliders: true,
    roofAtlasRgb: cityRoofAtlasRgb,
  });
  assert.deepEqual(result.tiers, [null, null, null]);
  assert.deepEqual(result.colliders, []);
});

test('buildBuildingGeometryBuffers emits transferable Float32Arrays and unit normals', () => {
  const square = [[0, 0], [20, 0], [20, 12], [0, 12]];
  const result = buildBuildingGeometryBuffers({
    placements: [{
      tier: 1,
      rings: [square],
      center: [10, 6],
      low: 10,
      high: 12,
      style: {
        heightM: 9,
        roofShape: 'gabled',
        roofColor: '#886644',
        floors: 3,
        facade: { bayM: 4, floorM: 3 },
      },
      overrideBaseColor: null,
      complete: true,
    }],
    tierCount: 3,
    splitByTier: true,
    includeColliders: true,
    roofAtlasRgb: cityRoofAtlasRgb,
  });

  assert.equal(result.tiers[0], null);
  assert.equal(result.tiers[2], null);
  const tier1 = result.tiers[1];
  assert.ok(tier1);
  assert.equal(tier1.count, 1);
  assert.ok(tier1.position instanceof Float32Array);
  assert.ok(tier1.normal instanceof Float32Array);
  assert.ok(tier1.uv instanceof Float32Array);
  assert.ok(tier1.cityFacadeMetric instanceof Float32Array);
  assert.ok(tier1.color instanceof Float32Array);
  assert.equal(tier1.bounds.length, 6);
  assert.ok(tier1.bounds[0] <= 0 && tier1.bounds[3] >= 20);
  assert.ok(tier1.bounds[1] <= 10 && tier1.bounds[4] >= 21);
  assert.ok(tier1.bounds[2] <= 0 && tier1.bounds[5] >= 12);
  assert.equal(tier1.normal.length, tier1.position.length);
  for (let i = 0; i < tier1.normal.length; i += 3) {
    const len = Math.hypot(tier1.normal[i], tier1.normal[i + 1], tier1.normal[i + 2]);
    assert.ok(Math.abs(len - 1) < 1e-5, `expected unit normal, got length ${len}`);
  }
  assert.equal(result.colliders.length, 1);
  assert.equal(result.colliders[0].pitchedRoof.shape, 'gabled');
  assert.equal(result.colliders[0].pitchedRoof.slopes.length, 4);
  assert.equal(result.colliders[0].pitchedRoof.slopes[0].length, 9);
});
