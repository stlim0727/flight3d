import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildOpenTerrainTile, OpenWorldTerrain } from '../src/environment/OpenWorldTerrain.js';

test('water tiles expose a wetness attribute for palette tinting', () => {
  const samples = 4;
  const raster = new Uint8Array(samples * samples).fill(0);
  const water = new Uint8Array(samples * samples * 4).fill(0);
  for (let i = 0; i < samples * samples; i++) water[i * 4 + 3] = 255;
  const project = (lat, lon) => [lon * 100000, lat * 100000];
  const { geometry } = buildOpenTerrainTile({
    x: 0, y: 0, raster, east: raster, south: raster, southeast: raster,
    water, project, subdivisions: 2,
  });
  const wet = geometry.getAttribute('terrainWet');
  assert.ok(wet);
  assert.ok(wet.count > 0);
  assert.ok(Array.from(wet.array).some(value => value === 1));
});

test('sea palette color is available as a fresh THREE.Color for shader uniforms', () => {
  const palette = { shallowColor: '#3db8c9' };
  const color = new THREE.Color(palette.shallowColor);
  assert.equal(color.getHexString(), '3db8c9');
});

test('Midway bathymetry is masked before texture sampling at every render quality', async () => {
  for (const quality of ['balanced', 'performance', 'ultraLow']) {
    const origin = { latitude: 28.19, longitude: -177.314 };
    const world = new OpenWorldTerrain({ origin, quality, seaPalette: { shallowColor: '#1ca3b8' } });
    const raster = new Float32Array(256 ** 2).fill(-1500);
    world.raster = async () => raster;
    world.fetchWater = async () => undefined;
    try {
      await world.load({ x: 15, y: 856, key: '15/856' });
      const tile = world.tiles.get('15/856');
      assert.equal(tile.fullGeometry.attributes.position.getY(0), -1500);
      const shader = {
        uniforms: {},
        vertexShader: THREE.ShaderLib.lambert.vertexShader,
        fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
      };
      tile.mesh.material.onBeforeCompile(shader);
      assert.match(shader.vertexShader, /vTerrainBelowSea = float\(transformed.y < -1\.05\);\s*transformed.y = max/);
      assert.match(shader.fragmentShader, /if \(vTerrainBelowSea > 0\.999\) discard;[\s\S]*#include <map_fragment>/);
    } finally {
      world.dispose();
    }
  }
});
