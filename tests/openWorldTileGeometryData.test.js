import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOpenTerrainTile } from '../src/environment/OpenWorldTerrain.js';
import { buildSimpleOpenTerrainTileBuffers } from '../src/environment/openWorldTileGeometryData.js';
import { wgs84ToLocal } from '../src/geospatial/TileCoordinateSystem.js';

test('buildSimpleOpenTerrainTileBuffers matches buildOpenTerrainTile attributes and normals', () => {
  const origin = { latitude: 37.4602, longitude: 126.4407 };
  const samples = 256;
  const segments = 16;
  const makeRaster = offset => {
    const arr = new Float32Array(samples * samples);
    for (let r = 0; r < samples; r++) {
      for (let c = 0; c < samples; c++) {
        arr[r * samples + c] = offset + Math.sin(r * 0.08) * 40 + Math.cos(c * 0.06) * 25;
      }
    }
    return arr;
  };
  const raster = makeRaster(10);
  const east = makeRaster(15);
  const south = makeRaster(5);
  const southeast = makeRaster(20);
  const project = (lat, lon) => wgs84ToLocal(lat, lon, origin);

  const { geometry } = buildOpenTerrainTile({
    x: 1743, y: 793, raster, east, south, southeast, water: null,
    project, level: 11, subdivisions: segments,
  });
  const buffers = buildSimpleOpenTerrainTileBuffers({
    x: 1743, y: 793, raster, east, south, southeast, water: null,
    origin, level: 11, segments, samples,
  });

  assert.equal(buffers.index.length, geometry.index.count);
  for (let i = 0; i < buffers.index.length; i++) {
    assert.equal(buffers.index[i], geometry.index.array[i]);
  }
  for (const name of ['position', 'normal', 'rawHeight', 'uv', 'color', 'terrainWet']) {
    const expected = geometry.attributes[name].array;
    const actual = buffers[name];
    assert.equal(actual.length, expected.length, `${name} length`);
    for (let i = 0; i < actual.length; i++) {
      assert.ok(Math.abs(actual[i] - expected[i]) < 1e-4, `${name}[${i}]: ${actual[i]} vs ${expected[i]}`);
    }
  }
});

test('buildSimpleOpenTerrainTileBuffers keeps 0 m reclaimed land dry when water is undefined', () => {
  const origin = { latitude: 35.55, longitude: 139.78 };
  const samples = 256;
  const zero = new Float32Array(samples * samples);
  const pending = buildSimpleOpenTerrainTileBuffers({
    x: 1819, y: 806, raster: zero, east: zero, south: zero, southeast: zero, water: undefined,
    origin, level: 11, segments: 8, samples,
  });
  for (let i = 0; i < pending.terrainWet.length; i++) {
    assert.equal(pending.terrainWet[i], 0);
  }
  const confirmedEmpty = buildSimpleOpenTerrainTileBuffers({
    x: 1819, y: 806, raster: zero, east: zero, south: zero, southeast: zero, water: null,
    origin, level: 11, segments: 8, samples,
  });
  assert.equal(confirmedEmpty.terrainWet[0], 1);
});
