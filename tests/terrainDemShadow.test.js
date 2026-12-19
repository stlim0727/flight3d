import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DEM_SHADOW_SIZE,
  TERRAIN_DEM_SHADOW_GLSL,
  TerrainDemShadowAtlas,
  installTerrainDemShadow,
} from '../src/environment/terrainDemShadow.js';

test('TerrainDemShadowAtlas rebuilds HalfFloat R16F texture from tile rasters', () => {
  const atlas = new TerrainDemShadowAtlas(64);
  const raster = new Float32Array(256 * 256);
  for (let i = 0; i < raster.length; i++) raster[i] = 1200;
  const tiles = new Map([
    ['0:0', { bounds: [-20000, -20000, 20000, 20000], raster }],
  ]);

  assert.equal(atlas.needsRebuild(0, 0), true);
  assert.equal(atlas.rebuild(tiles, 0, 0), true);
  assert.equal(atlas.needsRebuild(100, 100), false);
  assert.equal(atlas.needsRebuild(10000, 0), true);
  assert.equal(atlas.uniforms.uDemShadowBounds.value.w, 1);
  assert.ok(atlas.uniforms.uDemShadowBounds.value.z > 0);
  const centerIdx = 32 * 64 + 32;
  const centerMeters = THREE.DataUtils.fromHalfFloat(atlas.halfData[centerIdx]);
  assert.ok(Math.abs(centerMeters - 1200) < 2, `expected ~1200m, got ${centerMeters}`);

  atlas.dispose();
  assert.equal(atlas.uniforms.uDemShadowBounds.value.w, 0);
});

test('installTerrainDemShadow binds uniforms and prepends 8-tap GLSL helper', () => {
  const atlas = new TerrainDemShadowAtlas(32);
  const shader = { uniforms: {}, fragmentShader: 'void main() {}' };
  installTerrainDemShadow(shader, atlas);
  assert.equal(shader.uniforms.uDemShadowTex, atlas.uniforms.uDemShadowTex);
  assert.equal(shader.uniforms.uDemShadowBounds, atlas.uniforms.uDemShadowBounds);
  assert.ok(shader.fragmentShader.includes('sampleTerrainDemSun'));
  assert.ok(TERRAIN_DEM_SHADOW_GLSL.includes(`${DEM_SHADOW_SIZE - 1}.0`));
  atlas.dispose();
});
