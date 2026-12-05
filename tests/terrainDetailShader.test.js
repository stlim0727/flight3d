import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Mesh, PerspectiveCamera, PlaneGeometry, ShaderLib, UniformsUtils, Vector2, Vector4 } from 'three';
import { OpenWorldTerrain } from '../src/environment/OpenWorldTerrain.js';
import { createRasterSurfaceMaterial } from '../src/environment/RasterRegionSurface.js';
import {
  TERRAIN_DETAIL_GRID_PERIOD, TERRAIN_DETAIL_HEX_PERIOD, TERRAIN_DETAIL_REPEAT_M,
  TERRAIN_GROUND_LAYERS, TERRAIN_GROUND_LAYER_REPEAT_M, TERRAIN_GROUND_LAYER_SIZE,
  createTerrainDetailUniforms, getGroundLayersUniform, installTerrainDetail, packGroundLayerData,
  terrainDetailAnchor, terrainDetailAnchors, yieldToStreamedImagery,
} from '../src/environment/terrainDetailShader.js';
import { tileToWgs84 } from '../src/geospatial/TileCoordinateSystem.js';
import { decodePng } from '../scripts/lib/png.mjs';

const HEX_SCALE = 2 * Math.sqrt(3);
const SKEW_X = 0.57735027;
const SKEW_Y = 1.15470054;
const LAYER_SCALES = TERRAIN_GROUND_LAYER_REPEAT_M.map(repeat => TERRAIN_DETAIL_REPEAT_M / repeat);
const skew = ([sx, sz]) => {
  const gx = sx * HEX_SCALE, gy = sz * HEX_SCALE;
  return [gx, -SKEW_X * gx + SKEW_Y * gy];
};
const nearInteger = value => Math.abs(value - Math.round(value)) < 1e-6;

// The shader's hex lookup, ported: the three cell ids around st (hash ids wrapped
// to the period) and each cell's local coordinate st - centre.
function hexCells(st) {
  const [kx, ky] = skew(st);
  const bx = Math.floor(kx), by = Math.floor(ky);
  const tx = kx - bx, ty = ky - by;
  const u = 1 - tx - ty < 0 ? 1 : 0;
  return [[bx + u, by + u], [bx + u, by + 1 - u], [bx + 1 - u, by + u]].map(([cx, cy]) => {
    const centre = [cx / HEX_SCALE, (cy + SKEW_X * cx) / SKEW_Y / HEX_SCALE];
    const wrap = TERRAIN_DETAIL_HEX_PERIOD - 1;
    return { hash: [cx & wrap, cy & wrap], local: [st[0] - centre[0], st[1] - centre[1]] };
  });
}

function lambertShader() {
  return {
    vertexShader: ShaderLib.lambert.vertexShader,
    fragmentShader: ShaderLib.lambert.fragmentShader,
    uniforms: UniformsUtils.clone(ShaderLib.lambert.uniforms),
  };
}

test('layer anchors land on whole lattice periods', () => {
  const anchor = new Vector2();
  for (const [x, z] of [[0, 0], [12345.6, -9876.5], [-44000, 31000], [181234, -77777]]) {
    terrainDetailAnchor(x, z, 'balanced', anchor);
    const [ax, ay] = skew([anchor.x, anchor.y]);
    for (const value of [ax, ay]) {
      assert.ok(nearInteger(value / TERRAIN_DETAIL_HEX_PERIOD), `hex anchor ${value} is not a whole period`);
    }
    // The eye stays within one period of the anchor, so shader coordinates stay small.
    const [ex, ey] = skew([x / TERRAIN_DETAIL_REPEAT_M, z / TERRAIN_DETAIL_REPEAT_M]);
    assert.ok(ex - ax >= -1e-6 && ex - ax < TERRAIN_DETAIL_HEX_PERIOD + 1e-6);
    assert.ok(ey - ay >= -1e-6 && ey - ay < TERRAIN_DETAIL_HEX_PERIOD + 1e-6);

    terrainDetailAnchor(x, z, 'performance', anchor);
    for (const value of [anchor.x, anchor.y]) {
      assert.ok(nearInteger(value / TERRAIN_DETAIL_GRID_PERIOD));
      // Every layer, under the single sample's rotation (0.8, 0.6; -0.6, 0.8) or none
      // (side projections), moves by whole texture repeats.
      for (const scale of LAYER_SCALES) {
        for (const factor of [1, 0.8, 0.6]) assert.ok(nearInteger(value * scale * factor), `${value} × ${scale}`);
      }
    }
  }
  const both = terrainDetailAnchors(5000, -3000, new Vector4());
  assert.deepEqual([both.x, both.y], terrainDetailAnchor(5000, -3000, 'balanced').toArray());
  assert.deepEqual([both.z, both.w], terrainDetailAnchor(5000, -3000, 'performance').toArray());
});

test('moving the layer anchor does not move the layers on the ground', () => {
  const groundPoints = [[1000.3, -2000.7], [1003.9, -1997.2], [-523.1, 811.4]];
  const anchors = [[0, 0], [1500, -2500], [-9000, 4000]].map(([x, z]) => terrainDetailAnchor(x, z, 'high'));
  for (const [px, pz] of groundPoints) {
    const views = anchors.map(anchor => hexCells([
      px / TERRAIN_DETAIL_REPEAT_M - anchor.x,
      pz / TERRAIN_DETAIL_REPEAT_M - anchor.y,
    ]));
    for (const cells of views.slice(1)) {
      cells.forEach((cell, i) => {
        assert.deepEqual(cell.hash, views[0][i].hash, 'hash ids differ between anchors');
        assert.ok(Math.abs(cell.local[0] - views[0][i].local[0]) < 1e-6);
        assert.ok(Math.abs(cell.local[1] - views[0][i].local[1]) < 1e-6);
      });
    }
  }
});

test('packed ground layers are mean-neutral, flat on average and seamless', () => {
  const dir = new URL('../public/textures/terrain/', import.meta.url);
  const surface = decodePng(readFileSync(new URL('ground-layers-surface.png', dir)));
  const height = decodePng(readFileSync(new URL('ground-layers-height.png', dir)));
  const size = TERRAIN_GROUND_LAYER_SIZE;
  const layers = TERRAIN_GROUND_LAYERS.length;
  assert.deepEqual([surface.width, surface.height, surface.channels], [size, size * layers, 3]);
  assert.deepEqual([height.width, height.height, height.channels], [size, size * layers, 1]);
  // No gamma or colour-profile chunk, so browsers decode the bytes unchanged.
  assert.deepEqual(surface.chunks, ['IHDR', 'IDAT', 'IEND']);
  assert.deepEqual(height.chunks, ['IHDR', 'IDAT', 'IEND']);

  const pixels = size * size;
  for (let layer = 0; layer < layers; layer++) {
    let brightness = 0, brightnessSq = 0, slopeX = 0, slopeY = 0, low = 255, high = 0;
    for (let i = 0; i < pixels; i++) {
      const o = (layer * pixels + i) * 3;
      const deviation = surface.data[o] / 127.5 - 1;
      brightness += deviation;
      brightnessSq += deviation * deviation;
      const nx = surface.data[o + 1] / 127.5 - 1, ny = surface.data[o + 2] / 127.5 - 1;
      const nz = Math.sqrt(Math.max(1 - nx * nx - ny * ny, 0.04));
      slopeX += nx / nz;
      slopeY += ny / nz;
      low = Math.min(low, height.data[layer * pixels + i]);
      high = Math.max(high, height.data[layer * pixels + i]);
    }
    const name = TERRAIN_GROUND_LAYERS[layer];
    assert.ok(Math.abs(brightness / pixels) < 0.01, `${name}: mean brightness deviation`);
    const std = Math.sqrt(brightnessSq / pixels);
    assert.ok(std > 0.1 && std < 0.7, `${name}: brightness spread ${std}`);
    assert.ok(Math.abs(slopeX / pixels) < 0.01 && Math.abs(slopeY / pixels) < 0.01, `${name}: mean slope`);
    assert.ok(low < 10 && high > 245, `${name}: height range`);

    let wrapStep = 0, innerStep = 0;
    for (let y = 0; y < size; y++) {
      const row = (layer * pixels + y * size) * 3;
      wrapStep += Math.abs(surface.data[row + (size - 1) * 3] - surface.data[row]);
      innerStep += Math.abs(surface.data[row + 3] - surface.data[row]);
    }
    assert.ok(wrapStep < innerStep * 1.5, `${name}: the wrap edge must not step more than the texture`);
  }
});

test('ground layer sources are recorded CC0 scans in layer order', () => {
  const sources = JSON.parse(readFileSync(new URL('../public/textures/terrain/sources.json', import.meta.url), 'utf8'));
  assert.deepEqual([...new Set(sources.map(entry => entry.layer))], [...TERRAIN_GROUND_LAYERS]);
  for (const entry of sources) {
    assert.equal(entry.license, 'CC0-1.0');
    assert.match(entry.source, /^https:\/\/dl\.polyhaven\.org\//);
    assert.match(entry.md5, /^[0-9a-f]{32}$/);
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
  }
  for (const layer of TERRAIN_GROUND_LAYERS) {
    assert.deepEqual(sources.filter(entry => entry.layer === layer).map(entry => entry.map).sort(), ['diffuse', 'height', 'normal']);
  }
});

test('packGroundLayerData interleaves brightness, height and normal', () => {
  const surface = Uint8Array.from([10, 20, 30, 255, 11, 21, 31, 255]);
  const height = Uint8Array.from([40, 40, 40, 255, 41, 41, 41, 255]);
  assert.deepEqual([...packGroundLayerData(surface, 4, height, 4, 1, 2)], [10, 40, 20, 30, 11, 41, 21, 31]);
  const uniform = getGroundLayersUniform();
  assert.equal(uniform, getGroundLayersUniform(), 'one shared texture uniform');
  assert.equal(uniform.value.isDataArrayTexture, true);
  assert.equal(uniform.value.image.depth, TERRAIN_GROUND_LAYERS.length);
  assert.equal(uniform.value.anisotropy, 1, 'anisotropic taps cost ~3 ms on the #1317 views');
});

test('layers are installed into streamed tile materials and skipped on ultraLow', async () => {
  const x = 1746, y = 793;
  const world = new OpenWorldTerrain({
    origin: tileToWgs84(x + 0.5, y + 0.5, 11),
    quality: 'balanced',
    elevationCache: { getTileImage: async () => null, dispose() {} },
  });
  world.raster = async () => new Float32Array(256 ** 2).fill(40);
  world.fetchWater = async () => null;
  await world.load({ x, y, key: `${x}/${y}` });
  const material = world.tiles.get(`${x}/${y}`).mesh.material;
  const shader = lambertShader();
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.terrainGroundLayers, world.grain.terrainGroundLayers);
  assert.equal(shader.uniforms.terrainDetailAnchor, world.grain.terrainDetailAnchor);
  assert.match(shader.vertexShader, /vTerrainDetailSt = vec4\(terrainDetailLattice - terrainDetailAnchor\.xy, terrainDetailLattice - terrainDetailAnchor\.zw\);/);
  assert.match(shader.vertexShader, /position\.xz \* 0\.03125/);
  assert.match(shader.fragmentShader, /#include <color_fragment>[\s\S]*terrainTopLayers\(weights, layer, layerWeight\)/);
  assert.match(shader.fragmentShader, /#include <normal_fragment_maps>\s*#if !\(defined\(QUALITY_ULTRALOW\) && QUALITY_ULTRALOW == 1\) && defined\(USE_MAP\)\s*normal = perturbNormalBySurfaceGradient/);
  assert.match(shader.fragmentShader, /textureSize\(terrainDetailMap, 0\)/);
  // Derivatives come before the branch that skips distant pixels.
  const body = shader.fragmentShader.slice(shader.fragmentShader.indexOf('vec2 layerDx'));
  assert.ok(body.indexOf('dFdx(vMapUv)') < body.indexOf('if (layerFade > 0.0)'));
  assert.ok(body.indexOf('sideXDx = dFdx') < body.indexOf('if (layerFade > 0.0)'));

  const camera = new PerspectiveCamera();
  camera.position.set(5000, 800, -3000);
  camera.updateMatrixWorld();
  world.update(camera.position, { x: 0, z: 0 }, camera, 900);
  const expected = terrainDetailAnchors(5000, -3000).toArray();
  world.grain.terrainDetailAnchor.value.toArray().forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9));
  world.tiles.clear();
  world.dispose();
});

test('the local anchor surface yields to the streamed localMesh and stays plain', () => {
  const material = createRasterSurfaceMaterial();
  // Like the UnifiedWorld handed in for Lukla: the anchor is reachable only as `mesh`.
  const surface = { mesh: new Mesh(new PlaneGeometry(100, 100, 2, 2), material), geometry: new PlaneGeometry(100, 100, 2, 2), size: 100 };
  surface.mesh.geometry.rotateX(-Math.PI / 2);
  const world = new OpenWorldTerrain({ origin: { latitude: 27.6868342, longitude: 86.7294519 }, localSurface: surface, quality: 'balanced' });
  assert.equal(material.userData.yieldsToStreamedImagery, true);
  assert.equal(material.polygonOffset, true);
  assert.ok(material.polygonOffsetFactor > 0 && material.polygonOffsetUnits > 0, 'pushed away from the camera');
  const key = material.customProgramCacheKey();
  yieldToStreamedImagery(material);
  assert.equal(material.customProgramCacheKey(), key, 'applied once');

  const shader = {
    vertexShader: ShaderLib.standard.vertexShader,
    fragmentShader: ShaderLib.standard.fragmentShader,
    uniforms: UniformsUtils.clone(ShaderLib.standard.uniforms),
  };
  material.onBeforeCompile(shader, {});
  assert.match(shader.fragmentShader, /vFragDepth \* 1\.001 \+ 0\.05/);
  // Shaded even where the streamed surface hides it (log depth writes gl_FragDepth).
  assert.equal(shader.uniforms.terrainGroundLayers, undefined, 'no ground layers on the anchor');
  assert.doesNotMatch(shader.fragmentShader, /surfaceNoise|terrainLayerWeights/);
  world.dispose();
});

test('installTerrainDetail leaves shaders without the tile hooks untouched apart from headers', () => {
  const shader = { vertexShader: 'void main() {}', fragmentShader: 'void main() {}', uniforms: {} };
  installTerrainDetail(shader, createTerrainDetailUniforms());
  assert.ok(shader.uniforms.terrainGroundLayers);
  assert.ok(shader.uniforms.terrainDetailRelief);
  assert.ok(shader.vertexShader.endsWith('void main() {}'));
  assert.ok(shader.fragmentShader.endsWith('void main() {}'));
});
