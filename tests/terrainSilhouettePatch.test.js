import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { REGION_SURFACES } from '../src/config/regionSurfaces.js';
import { RENDER_QUALITY } from '../src/config/renderQuality.js';
import { RasterRegionSurface } from '../src/environment/RasterRegionSurface.js';
import { OpenWorldTerrain, buildLocalImageryGeometry } from '../src/environment/OpenWorldTerrain.js';
import {
  NO_ANCHOR_HOLE, PATCH_BAND_CELLS, PATCH_SUBDIVISION, excludeSourceRect, installAnchorPatchHole,
  sampleAnchorSurface, silhouettePatchRect,
} from '../src/environment/terrainSilhouettePatch.js';

const config = REGION_SURFACES.lukla;

function luklaSurface() {
  const buf = fs.readFileSync('public/terrain/lukla_dem.bin');
  const elevations = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  return new RasterRegionSurface(config, { elevations, load: false });
}

// Lukla as updateOpenWorldTerrain wires it: the whole anchor is protected and
// is the local surface. Tiles get the localMesh load() would give them.
function luklaWorld(surface, quality = 'balanced') {
  const half = surface.size / 2;
  const world = new OpenWorldTerrain({
    origin: config.origin, protectedAreas: [[-half, -half, half, half]], localSurface: surface, quality,
  });
  surface.openWorld = world;
  world.patchBudgetMs = Infinity;
  return world;
}

function addTiles(world, rect) {
  const a = world.coordinate(rect.minX, rect.minZ);
  const b = world.coordinate(rect.maxX, rect.maxZ);
  for (let ty = Math.min(a.y, b.y); ty <= Math.max(a.y, b.y); ty++) {
    for (let tx = Math.min(a.x, b.x); tx <= Math.max(a.x, b.x); tx++) {
      const geometry = buildLocalImageryGeometry(world.localImagery, tx, ty);
      if (!geometry) continue;
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
      const localMesh = new THREE.Mesh(geometry, mesh.material);
      mesh.add(localMesh);
      world.tiles.set(`${tx}/${ty}`, { mesh, localMesh });
    }
  }
}

function placePatch(world, x, z) {
  world.updateGrainAnchor({ x, y: 3000, z }, null);
  world.updateSilhouettePatch();
  return world.silhouettePatch;
}

// Index entries a geometry draws (excludeSourceRect shortens the draw range).
function drawnCount(geometry) {
  return Math.min(geometry.index.count, geometry.drawRange.count);
}

// Ground-plane area of a mesh's drawn indexed triangles.
function planArea(geometry) {
  const p = geometry.attributes.position;
  const index = geometry.index.array;
  let area = 0;
  for (let i = 0; i < drawnCount(geometry); i += 3) {
    const [a, b, c] = [index[i], index[i + 1], index[i + 2]];
    area += Math.abs((p.getX(b) - p.getX(a)) * (p.getZ(c) - p.getZ(a)) - (p.getX(c) - p.getX(a)) * (p.getZ(b) - p.getZ(a))) / 2;
  }
  return area;
}

test('patch rectangles snap to the anchor grid, clamp to its edge and vanish off it', () => {
  const surface = { size: 44000, segments: 255 };
  const step = 44000 / 255;
  const rect = silhouettePatchRect(surface, 120, -80, 7000);
  assert.equal(rect.c1 - rect.c0, 2 * Math.round(7000 / step));
  assert.equal(rect.cx % 4, 0);
  assert.ok(Math.abs(rect.minX - (-22000 + rect.c0 * step)) < 1e-9);
  // Small moves keep the snapped rectangle.
  assert.equal(silhouettePatchRect(surface, 120 + step, -80, 7000).key, rect.key);
  const edge = silhouettePatchRect(surface, 21000, 0, 7000);
  assert.equal(edge.c1, 255);
  assert.ok(edge.maxX <= 22000 + 1e-9);
  assert.equal(silhouettePatchRect(surface, 40000, 0, 7000), null);
  assert.equal(silhouettePatchRect(surface, 0, 0, 0), null);
});

test('render heights keep the anchor vertices, and collision heights ignore the patch', () => {
  const surface = luklaSurface();
  const positions = surface.geometry.attributes.position;
  for (let i = 0; i < positions.count; i += 997) {
    assert.equal(positions.getY(i), Math.fround(surface.renderHeight(positions.getX(i), positions.getZ(i))));
  }
  const probes = Array.from({ length: 200 }, (_, i) => [Math.sin(i * 1.7) * 9000, Math.cos(i * 2.3) * 9000]);
  const before = probes.map(([x, z]) => surface.getHeight(x, z));
  const world = luklaWorld(surface);
  const patch = placePatch(world, -1072, 670);
  addTiles(world, patch.rect);
  world.syncSilhouettePatchTiles();
  assert.deepEqual(probes.map(([x, z]) => surface.getHeight(x, z)), before);
  world.dispose();
});

test('the patch replaces the anchor triangles it covers without gaps, overlaps or a step at its edge', () => {
  const surface = luklaSurface();
  const world = luklaWorld(surface);
  const patch = placePatch(world, -1072, 670);
  const { rect, grid } = patch;
  assert.equal(grid.cols, (rect.c1 - rect.c0) * PATCH_SUBDIVISION);
  addTiles(world, rect);
  const fullArea = [...world.tiles.values()].reduce((sum, entry) => sum + planArea(entry.localMesh.geometry), 0);
  world.syncSilhouettePatchTiles();
  let keptArea = 0, patchArea = 0;
  for (const entry of world.tiles.values()) {
    keptArea += planArea(entry.localMesh.geometry);
    if (entry.patchMesh) patchArea += planArea(entry.patchMesh.geometry);
  }
  // The patch also carries the 800 × 300 m terrace triangles inside it.
  const rectArea = (rect.maxX - rect.minX) * (rect.maxZ - rect.minZ) + config.terrace.lengthM * config.terrace.widthM;
  assert.ok(Math.abs(patchArea - rectArea) / rectArea < 1e-4, `patch ${patchArea} vs rect ${rectArea}`);
  assert.ok(Math.abs(keptArea + patchArea - fullArea) / fullArea < 1e-4, `kept ${keptArea} + patch ${patchArea} vs ${fullArea}`);

  // Border vertices sit on the anchor surface; interior vertices on the DEM render height.
  const { positions, width, cols, rows } = grid;
  const at = (col, row) => (row * width + col) * 3;
  for (let col = 0; col <= cols; col += 7) {
    for (const row of [0, rows]) {
      const i = at(col, row);
      assert.ok(Math.abs(positions[i + 1] - sampleAnchorSurface(surface.geometry, surface.size, surface.segments, positions[i], positions[i + 2])) < 1e-3);
    }
  }
  const band = PATCH_BAND_CELLS * PATCH_SUBDIVISION;
  const spacing = surface.size / surface.segments / PATCH_SUBDIVISION;
  for (let row = band; row <= rows - band; row += 13) {
    for (let col = band; col <= cols - band; col += 11) {
      const i = at(col, row);
      assert.ok(Math.abs(positions[i + 1] - surface.renderHeight(positions[i], positions[i + 2], spacing)) < 1e-3);
    }
  }
  world.dispose();
});

test('the patch follows ridges the anchor cuts across', () => {
  const surface = luklaSurface();
  const world = luklaWorld(surface);
  const { rect, grid } = placePatch(world, -1072, 670);
  const band = PATCH_BAND_CELLS * PATCH_SUBDIVISION;
  const anchorGap = [], patchGap = [];
  // Cell centres of the patch interior, where neither mesh has a vertex. Each cell is
  // drawn as (nw, sw, ne) + (sw, se, ne), so its centre lies on the shared SW-NE edge.
  for (let row = band; row < grid.rows - band; row += 3) {
    for (let col = band; col < grid.cols - band; col += 3) {
      const i = (row * grid.width + col + 1) * 3;
      const j = ((row + 1) * grid.width + col) * 3;
      const x = (grid.positions[i] + grid.positions[j]) / 2;
      const z = (grid.positions[i + 2] + grid.positions[j + 2]) / 2;
      const truth = surface.getNaturalHeight(x, z);
      anchorGap.push(Math.abs(sampleAnchorSurface(surface.geometry, surface.size, surface.segments, x, z) - truth));
      patchGap.push(Math.abs((grid.positions[i + 1] + grid.positions[j + 1]) / 2 - truth));
    }
  }
  const p95 = values => values.sort((a, b) => a - b)[Math.floor(values.length * 0.95)];
  assert.ok(rect.c1 > rect.c0);
  assert.ok(p95(patchGap) < p95(anchorGap) / 3, `patch p95 ${p95(patchGap)} m vs anchor ${p95(anchorGap)} m`);
  world.dispose();
});

test('the anchor yields inside the patch only once every tile under it draws the patch', () => {
  const surface = luklaSurface();
  const world = luklaWorld(surface);
  const hole = surface.mesh.material.userData.anchorPatchHole;
  assert.ok(hole);
  const patch = placePatch(world, -1072, 670);
  addTiles(world, patch.rect);
  for (const entry of world.tiles.values()) entry.localMesh.visible = false;
  world.syncSilhouettePatchTiles();
  assert.deepEqual(hole.value.toArray(), NO_ANCHOR_HOLE);
  for (const entry of world.tiles.values()) world.applyImagery(entry, new THREE.Texture());
  world.syncSilhouettePatchTiles();
  assert.deepEqual(hole.value.toArray(), [patch.rect.minX + 1, patch.rect.minZ + 1, patch.rect.maxX - 1, patch.rect.maxZ - 1]);
  for (const entry of world.tiles.values()) assert.equal(entry.patchMesh?.visible ?? true, true);
  world.dispose();
  assert.deepEqual(hole.value.toArray(), NO_ANCHOR_HOLE);
});

test('presets without the patch restore the anchor triangles', () => {
  assert.ok(RENDER_QUALITY.high.terrainSilhouettePatchM > RENDER_QUALITY.balanced.terrainSilhouettePatchM);
  assert.equal(RENDER_QUALITY.performance.terrainSilhouettePatchM, 0);
  assert.equal(RENDER_QUALITY.ultraLow.terrainSilhouettePatchM, 0);
  const surface = luklaSurface();
  const world = luklaWorld(surface);
  const patch = placePatch(world, -1072, 670);
  addTiles(world, patch.rect);
  const full = new Map([...world.tiles].map(([key, entry]) => [key, drawnCount(entry.localMesh.geometry)]));
  world.syncSilhouettePatchTiles();
  assert.ok([...world.tiles].some(([key, entry]) => drawnCount(entry.localMesh.geometry) < full.get(key)));
  world.setImageryQuality('performance');
  placePatch(world, -1072, 670);
  assert.equal(world.silhouettePatch, null);
  for (const [key, entry] of world.tiles) {
    assert.equal(drawnCount(entry.localMesh.geometry), full.get(key));
    assert.equal(entry.patchMesh, null);
  }
  world.dispose();
});

test('the patch recentres only after the eye moves several anchor cells', () => {
  const surface = luklaSurface();
  const world = luklaWorld(surface);
  const first = placePatch(world, -1072, 670);
  const step = surface.size / surface.segments;
  const near = first.rect.cx * step - surface.size / 2;
  assert.ok(placePatch(world, near + 3 * step, 670) === first);
  const moved = placePatch(world, near + 5 * step, 670);
  assert.notEqual(moved.rect.key, first.rect.key);
  world.dispose();
});

test('recentering restores tiles left behind and skips tiles outside both patches', () => {
  const surface = luklaSurface();
  const world = luklaWorld(surface);
  const first = placePatch(world, -1072, 670);
  const half = surface.size / 2;
  addTiles(world, { minX: -half, minZ: -half, maxX: half, maxZ: half });
  const versions = new Map([...world.tiles].map(([key, entry]) => [key, entry.localMesh.geometry.index.version]));
  world.syncSilhouettePatchTiles();
  const moved = placePatch(world, 15000, 670);
  const covered = new Set(world.patchTiles(moved.rect).map(([x, y]) => `${x}/${y}`));
  const previous = new Set(world.patchTiles(first.rect).map(([x, y]) => `${x}/${y}`));
  let restored = 0, untouched = 0;
  for (const [key, entry] of world.tiles) {
    if (covered.has(key)) continue;
    const geometry = entry.localMesh.geometry;
    assert.ok(!entry.patchMesh);
    if (previous.has(key)) {
      assert.deepEqual(geometry.index.array, geometry.userData.fullIndex);
      assert.equal(drawnCount(geometry), geometry.userData.fullIndex.length);
      restored++;
    } else {
      assert.equal(geometry.index.version, versions.get(key), `unexpected index upload for ${key}`);
      untouched++;
    }
  }
  assert.ok(restored > 0 && untouched > 0);
  world.dispose();
});

test('local imagery meshes drop and restore whole source triangles', () => {
  const source = {
    vertices: [
      [0, 10, 0, 4.2, 3.2, 0, 1, 0], [0, 10, 10, 4.2, 3.4, 0, 1, 0], [10, 10, 0, 4.4, 3.2, 0, 1, 0],
      [20, 10, 0, 4.6, 3.2, 0, 1, 0], [20, 10, 10, 4.6, 3.4, 0, 1, 0], [30, 10, 0, 4.8, 3.2, 0, 1, 0],
    ],
    triangles: [0, 1, 2, 3, 4, 5],
  };
  const geometry = buildLocalImageryGeometry([source], 4, 3);
  assert.equal(drawnCount(geometry), 6);
  const index = geometry.index;
  excludeSourceRect(geometry, { minX: -1, maxX: 15, minZ: -1, maxZ: 15 });
  // The same index buffer is rewritten in place and the draw range shortened.
  assert.equal(geometry.index, index);
  assert.deepEqual([...index.array.slice(0, drawnCount(geometry))], [3, 4, 5]);
  excludeSourceRect(geometry, null);
  assert.equal(drawnCount(geometry), 6);
  assert.deepEqual([...index.array], [0, 1, 2, 3, 4, 5]);
  assert.deepEqual([...geometry.userData.fullIndex], [0, 1, 2, 3, 4, 5]);
});

test('the anchor hole is installed once and discards inside its rectangle', () => {
  const material = new THREE.MeshStandardMaterial();
  const key = material.customProgramCacheKey();
  const hole = installAnchorPatchHole(material);
  assert.equal(installAnchorPatchHole(material), hole);
  assert.equal(material.customProgramCacheKey(), `${key}-anchor-patch-hole`);
  const shader = {
    uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms),
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.anchorPatchHole, hole);
  assert.match(shader.vertexShader, /vAnchorPatchXZ = transformed\.xz;/);
  assert.match(shader.fragmentShader, /lessThan\(vAnchorPatchXZ, anchorPatchHole\.zw\)\)\) discard;/);
});

test('the next patch builds a few milliseconds per frame while the current one stays', () => {
  const surface = luklaSurface();
  const world = luklaWorld(surface);
  world.patchBudgetMs = 1;
  let frames = 0;
  while (!world.silhouettePatch && frames < 10000) {
    placePatch(world, -1072, 670);
    frames++;
  }
  assert.ok(world.silhouettePatch);
  assert.ok(frames > 3, `built in ${frames} frames`);
  const first = world.silhouettePatch;
  const step = surface.size / surface.segments;
  placePatch(world, first.rect.cx * step - surface.size / 2 + 6 * step, 670);
  assert.ok(world.patchJob);
  assert.ok(world.silhouettePatch === first);
  world.dispose();
});

test('a patch still finishes while the eye recentres faster than one builds', () => {
  const surface = luklaSurface();
  const world = luklaWorld(surface);
  const first = placePatch(world, -1072, 670);
  const step = surface.size / surface.segments;
  // One build step per frame while the eye crosses the recentre distance every 40 frames.
  world.patchBudgetMs = 0;
  let x = first.rect.cx * step - surface.size / 2;
  let frames = 0;
  while (world.silhouettePatch === first && frames < 2000) {
    x += step / 10;
    placePatch(world, x, 670);
    frames++;
  }
  assert.ok(world.silhouettePatch !== first, `no patch finished in ${frames} frames`);
  // The finished patch lags the eye but still covers it, inside its morph band.
  const patch = world.silhouettePatch;
  const gx = (x + surface.size / 2) / step;
  assert.ok(Math.abs(gx - patch.rect.cx) <= patch.rect.halfCells - PATCH_BAND_CELLS);
  world.dispose();
});
