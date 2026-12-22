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

function compiledTerrainFragment(world, key) {
  const shader = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.lambert.vertexShader,
    fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
  };
  world.tiles.get(key).mesh.material.onBeforeCompile(shader);
  return shader.fragmentShader;
}

async function loadFlatTile(seaPalette) {
  const world = new OpenWorldTerrain({ origin: { latitude: 37.45, longitude: 126.45 }, quality: 'balanced', seaPalette });
  const raster = new Float32Array(256 ** 2).fill(0);
  world.raster = async () => raster;
  world.fetchWater = async () => undefined;
  await world.load({ x: 1743, y: 793, key: '1743/793' });
  return world;
}

const seaTint = 'mix(diffuseColor.rgb, terrainSeaColor.rgb, 0.82)';

// #1372: detail imagery of another zoom level (low-tide flats beside open water)
// must not overwrite the coastal tint and leave straight tile seams at sea.
test('coastal sea tint follows detail imagery blending on every imagery path', async () => {
  const world = await loadFlatTile({ shallowColor: '#426982' });
  try {
    const source = compiledTerrainFragment(world, '1743/793');
    const fromMap = source.slice(source.indexOf('#include <map_fragment>'));
    const [ultraLow, performance, standard, untextured] = fromMap
      .split(/#elif defined\(QUALITY_PERFORMANCE\)|\n\s*#else\n/);
    for (const [name, branch, blended, graded] of [
      ['ultraLow', ultraLow, 'texture2D(terrainDetailMap', null],
      ['performance', performance, 'textureGrad(terrainBaseMap', 'diffuseColor.rgb * (diffuseColor.rgb * 0.16 + 0.88)'],
      ['standard', standard, 'textureGrad(terrainBaseMap', 'float satLuma'],
    ]) {
      assert.ok(branch.includes(seaTint), `${name} path tints wet terrain`);
      assert.ok(branch.indexOf(seaTint) > branch.lastIndexOf(blended), `${name} tint follows detail blending`);
      if (graded) assert.ok(branch.indexOf(seaTint) < branch.indexOf(graded), `${name} tint precedes colour grading`);
    }
    assert.ok(untextured.includes(seaTint), 'untextured terrain keeps the tint');
    assert.equal(source.split(seaTint).length - 1, 4);
  } finally {
    world.dispose();
  }
});

// #1372 Incheon has no sea palette: zoom levels captured at different tides
// (bright low-tide flats beside dark water) met in a straight line at sea.
test('wet detail imagery meets the base tile colour at mixed-level edges on every imagery path', async () => {
  for (const seaPalette of [null, { shallowColor: '#426982' }]) {
    const world = await loadFlatTile(seaPalette);
    try {
      const source = compiledTerrainFragment(world, '1743/793');
      assert.match(source, /vec4 terrainDetailTexel\(vec2 uv, float wet\)/);
      const helper = source.slice(source.indexOf('vec4 terrainDetailTexel'), source.indexOf('void main'));
      // Both means cover one footprint: the detail LOD is offset by the resolution ratio.
      assert.match(helper, /textureSize\(terrainDetailMap, 0\)/);
      assert.match(helper, /textureLod\(terrainBaseMap, uv, baseLod\)/);
      assert.match(helper, /textureLod\(terrainDetailMap, uv, baseLod \+ detailLod\)/);
      // Only a wide band along edges shared with another detail level takes the base
      // colour; tile interiors keep the brighter detail imagery.
      assert.match(source, /float terrainWetEdgeBlend\(vec2 uv\)[\s\S]*smoothstep\(0\.0, 0\.25, edgeDistances\)[\s\S]*terrainDetailEdges[\s\S]*terrainDetailCorners/);
      assert.match(helper, /float harmonize = min\(max\(wet, 0\.0\), 1\.0\) \* terrainWetEdgeBlend\(uv\);/);
      assert.match(helper, /mix\(detail\.rgb, baseMean \* texture, harmonize\)/);
      // Derivatives are taken before the per-pixel branch.
      assert.ok(helper.indexOf('dFdx(uv)') < helper.indexOf('if (harmonize > 0.0)'));
      const main = source.slice(source.indexOf('void main'));
      assert.equal(main.split('texture2D(terrainDetailMap, vMapUv)').length - 1, 0, 'main samples detail only through the helper');
      assert.equal(main.split('terrainDetailTexel(vMapUv, vTerrainWet)').length - 1, 3);
    } finally {
      world.dispose();
    }
  }
});

test('terrain without a sea palette compiles no coastal tint', async () => {
  const world = await loadFlatTile(null);
  try {
    assert.ok(!compiledTerrainFragment(world, '1743/793').includes(seaTint));
  } finally {
    world.dispose();
  }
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
      assert.match(shader.vertexShader, /vTerrainSeaHeight = transformed\.y;\s*transformed\.y = max/);
      assert.match(shader.fragmentShader, /if \(vTerrainSeaHeight < 0\.0 \|\| \(vTerrainWet > 0\.5 && vTerrainSeaHeight < 5\.0\)\) discard;[\s\S]*#include <map_fragment>/);
    } finally {
      world.dispose();
    }
  }
});
