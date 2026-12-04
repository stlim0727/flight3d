import assert from 'node:assert/strict';
import test from 'node:test';
import { Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, ShaderLib, UniformsUtils, Vector2 } from 'three';
import { OpenWorldTerrain } from '../src/environment/OpenWorldTerrain.js';
import {
  TERRAIN_DETAIL_GRID_PERIOD, TERRAIN_DETAIL_HEX_PERIOD, TERRAIN_DETAIL_REPEAT_M,
  createTerrainDetailUniforms, getGroundDetailTexture, installTerrainDetail, terrainDetailAnchor, yieldToStreamedImagery,
} from '../src/environment/terrainDetailShader.js';
import { generateGroundDetailBuffer } from '../src/environment/terrainTextureData.js';
import { tileToWgs84 } from '../src/geospatial/TileCoordinateSystem.js';

const HEX_SCALE = 2 * Math.sqrt(3);
const SKEW_X = 0.57735027;
const SKEW_Y = 1.15470054;
const skew = ([sx, sz]) => {
  const gx = sx * HEX_SCALE, gy = sz * HEX_SCALE;
  return [gx, -SKEW_X * gx + SKEW_Y * gy];
};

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

test('ground grain anchors land on whole lattice periods', () => {
  const anchor = new Vector2();
  for (const [x, z] of [[0, 0], [12345.6, -9876.5], [-44000, 31000], [181234, -77777]]) {
    terrainDetailAnchor(x, z, 'balanced', anchor);
    const [ax, ay] = skew([anchor.x, anchor.y]);
    for (const value of [ax, ay]) {
      const periods = value / TERRAIN_DETAIL_HEX_PERIOD;
      assert.ok(Math.abs(periods - Math.round(periods)) < 1e-6, `hex anchor ${value} is not a whole period`);
    }
    // The eye stays within one period of the anchor, so shader coordinates stay small.
    const [ex, ey] = skew([x / TERRAIN_DETAIL_REPEAT_M, z / TERRAIN_DETAIL_REPEAT_M]);
    assert.ok(ex - ax >= -1e-6 && ex - ax < TERRAIN_DETAIL_HEX_PERIOD + 1e-6);
    assert.ok(ey - ay >= -1e-6 && ey - ay < TERRAIN_DETAIL_HEX_PERIOD + 1e-6);

    terrainDetailAnchor(x, z, 'performance', anchor);
    for (const value of [anchor.x, anchor.y]) {
      assert.equal(value % TERRAIN_DETAIL_GRID_PERIOD === 0 || Object.is(value % TERRAIN_DETAIL_GRID_PERIOD, -0), true);
      // ROT = (0.8, 0.6; -0.6, 0.8) maps whole multiples of 5 to whole texture repeats.
      assert.ok(Number.isInteger(Math.round(value * 0.8 * 1e6) / 1e6));
    }
  }
});

test('moving the grain anchor does not move the grain on the ground', () => {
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

test('ground grain texture is zero-mean, contrasted and seamless', () => {
  const { data, width, height } = generateGroundDetailBuffer(256);
  assert.equal(width, 256);
  assert.equal(height, 256);
  let sum = 0, sq = 0, wrapStep = 0, innerStep = 0;
  for (let i = 0; i < width * height; i++) {
    const v = data[i * 4] / 255;
    sum += v;
    sq += v * v;
    assert.equal(data[i * 4], data[i * 4 + 3], 'blend height must match the grain');
  }
  const mean = sum / (width * height);
  const std = Math.sqrt(sq / (width * height) - mean ** 2);
  assert.ok(Math.abs(mean - 0.5) < 0.01, `mean ${mean}`);
  assert.ok(std > 0.12 && std < 0.22, `std ${std}`);
  for (let y = 0; y < height; y++) {
    wrapStep += Math.abs(data[(y * width + width - 1) * 4] - data[y * width * 4]);
    innerStep += Math.abs(data[(y * width + 1) * 4] - data[y * width * 4]);
  }
  assert.ok(wrapStep < innerStep * 1.5, 'the wrap edge must not step more than the texture itself');
  const texture = getGroundDetailTexture();
  assert.equal(texture, getGroundDetailTexture(), 'one shared texture');
  assert.equal(texture.anisotropy, 1, 'three anisotropic taps per pixel cost ~3 ms on the #1317 views');
});

test('grain is installed into streamed tile materials and skipped on ultraLow', async () => {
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
  const shader = {
    vertexShader: ShaderLib.lambert.vertexShader,
    fragmentShader: ShaderLib.lambert.fragmentShader,
    uniforms: UniformsUtils.clone(ShaderLib.lambert.uniforms),
  };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.terrainGroundDetail, world.grain.terrainGroundDetail);
  assert.equal(shader.uniforms.terrainDetailAnchor, world.grain.terrainDetailAnchor);
  assert.match(shader.vertexShader, /vTerrainDetailSt = position\.xz \* 0\.0625 - terrainDetailAnchor;/);
  assert.match(shader.fragmentShader, /#include <color_fragment>[\s\S]*terrainDetailGrain\(vTerrainDetailSt, grainDx, grainDy\)/);
  assert.match(shader.fragmentShader, /#if !\(defined\(QUALITY_ULTRALOW\) && QUALITY_ULTRALOW == 1\) && defined\(USE_MAP\)/);
  // Derivatives come before the branch that skips distant pixels.
  const body = shader.fragmentShader.slice(shader.fragmentShader.indexOf('vec2 grainDx'));
  assert.ok(body.indexOf('dFdx(vTerrainDetailSt)') < body.indexOf('if (grainWeight > 0.0)'));

  const camera = new PerspectiveCamera();
  camera.position.set(5000, 800, -3000);
  camera.updateMatrixWorld();
  world.update(camera.position, { x: 0, z: 0 }, camera, 900);
  const expected = terrainDetailAnchor(5000, -3000, 'balanced');
  assert.ok(world.grain.terrainDetailAnchor.value.distanceTo(expected) < 1e-9);
  world.setImageryQuality('performance');
  world.update(camera.position, { x: 0, z: 0 }, camera, 900);
  assert.ok(world.grain.terrainDetailAnchor.value.distanceTo(terrainDetailAnchor(5000, -3000, 'performance')) < 1e-9);
  world.tiles.clear();
  world.dispose();
});

test('a self-rendering local surface yields to the streamed localMesh', () => {
  const material = new MeshStandardMaterial();
  material.customProgramCacheKey = () => 'raster-surface-v1';
  // Like the UnifiedWorld handed in for Lukla: the anchor is reachable only as `mesh`.
  const surface = { mesh: new Mesh(new PlaneGeometry(100, 100, 2, 2), material), geometry: new PlaneGeometry(100, 100, 2, 2), size: 100 };
  surface.mesh.geometry.rotateX(-Math.PI / 2);
  const world = new OpenWorldTerrain({ origin: { latitude: 27.6868342, longitude: 86.7294519 }, localSurface: surface });
  assert.equal(material.userData.yieldsToStreamedImagery, true);
  assert.equal(material.polygonOffset, true);
  assert.ok(material.polygonOffsetFactor > 0 && material.polygonOffsetUnits > 0, 'pushed away from the camera');
  const key = material.customProgramCacheKey();
  assert.match(key, /^raster-surface-v1:log-depth-offset:-0\.05$/);
  yieldToStreamedImagery(material);
  assert.equal(material.customProgramCacheKey(), key, 'applied once');
  const shader = {
    vertexShader: ShaderLib.standard.vertexShader,
    fragmentShader: ShaderLib.standard.fragmentShader,
    uniforms: UniformsUtils.clone(ShaderLib.standard.uniforms),
  };
  material.onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /vFragDepth \* 1\.001 \+ 0\.05/);
  world.dispose();
});

test('installTerrainDetail leaves shaders without the tile hooks untouched apart from headers', () => {
  const shader = { vertexShader: 'void main() {}', fragmentShader: 'void main() {}', uniforms: {} };
  installTerrainDetail(shader, createTerrainDetailUniforms());
  assert.ok(shader.uniforms.terrainGroundDetail);
  assert.ok(shader.vertexShader.endsWith('void main() {}'));
});
