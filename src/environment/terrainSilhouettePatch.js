import * as THREE from 'three';

/**
 * Near-camera refinement of a raster anchor surface (Lukla, #1321).
 *
 * The anchor mesh samples its DEM every few grid points, so ridges between
 * vertices render as straight chords. Around the camera this module builds a
 * patch at DEM resolution that replaces the anchor's triangles inside a
 * rectangle aligned to the anchor grid. Every anchor triangle lies wholly
 * inside or outside such a rectangle, so the two meshes partition the ground.
 * An edge band morphs the patch back to the anchor surface, so the patch
 * border meets the anchor triangles without cracks.
 *
 * Rendering only: collision keeps reading the DEM through getHeight.
 */

/** Patch cells per anchor cell edge: 4 × 172.5 m anchor cells ≈ 43 m, the Lukla DEM spacing. */
export const PATCH_SUBDIVISION = 4;
/** The patch recentres once the eye is more than this many anchor cells from its centre. */
export const PATCH_RECENTER_CELLS = 4;
/** Anchor cells over which the patch edge morphs from DEM heights to the anchor surface. */
export const PATCH_BAND_CELLS = 8;
/** Patch rows built between yields of the incremental builders. */
const ROWS_PER_STEP = 8;

export function clipSide(polygon, axis, limit, direction) {
  const clipped = [];
  let a = polygon.at(-1);
  for (const b of polygon) {
    const da = (a[axis] - limit) * direction;
    const db = (b[axis] - limit) * direction;
    if ((da >= 0) !== (db >= 0)) {
      const weight = da / (da - db);
      clipped.push(a.map((value, index) => THREE.MathUtils.lerp(value, b[index], weight)));
    }
    if (db >= 0) clipped.push(b);
    a = b;
  }
  return clipped;
}

/** Clip a polygon of [x, y, z, tileU, tileV, ...] vertices to Mercator tile (x, y). */
export function clipToTile(polygon, x, y) {
  for (const [axis, limit, side] of [[3, x, 1], [3, x + 1, -1], [4, y, 1], [4, y + 1, -1]]) {
    if (polygon.length < 3) return polygon;
    if (polygon.some(vertex => (vertex[axis] - limit) * side < 0)) polygon = clipSide(polygon, axis, limit, side);
  }
  return polygon;
}

/**
 * Rectangle of anchor cells around (x, z), or null when too little of it lies
 * on the anchor surface to carry its edge band.
 */
export function silhouettePatchRect({ size, segments }, x, z, halfM) {
  if (!(halfM > 0) || !(size > 0) || !(segments > 0)) return null;
  const step = size / segments;
  const half = size / 2;
  const halfCells = Math.max(PATCH_BAND_CELLS + 1, Math.round(halfM / step));
  const snap = value => Math.round((value + half) / step / PATCH_RECENTER_CELLS) * PATCH_RECENTER_CELLS;
  const cx = snap(x);
  const cz = snap(z);
  const c0 = THREE.MathUtils.clamp(cx - halfCells, 0, segments);
  const c1 = THREE.MathUtils.clamp(cx + halfCells, 0, segments);
  const r0 = THREE.MathUtils.clamp(cz - halfCells, 0, segments);
  const r1 = THREE.MathUtils.clamp(cz + halfCells, 0, segments);
  if (c1 - c0 <= 2 * PATCH_BAND_CELLS || r1 - r0 <= 2 * PATCH_BAND_CELLS) return null;
  return {
    c0, r0, c1, r1, cx, cz, halfCells,
    key: `${c0},${r0},${c1},${r1}`,
    minX: -half + c0 * step, maxX: -half + c1 * step,
    minZ: -half + r0 * step, maxZ: -half + r1 * step,
  };
}

/** Height (and optionally normal) of the anchor mesh triangles at (x, z). */
export function sampleAnchorSurface(geometry, size, segments, x, z, normal = null) {
  const half = size / 2;
  const step = size / segments;
  const width = segments + 1;
  const gx = THREE.MathUtils.clamp((x + half) / step, 0, segments);
  const gz = THREE.MathUtils.clamp((z + half) / step, 0, segments);
  const col = Math.min(Math.floor(gx), segments - 1);
  const row = Math.min(Math.floor(gz), segments - 1);
  const u = gx - col;
  const v = gz - row;
  const nw = row * width + col;
  const ne = nw + 1;
  const sw = nw + width;
  const se = sw + 1;
  // PlaneGeometry splits each cell along sw–ne: (nw, sw, ne) and (sw, se, ne).
  const lower = u + v <= 1;
  const a = lower ? nw : se;
  const wa = lower ? 1 - u - v : u + v - 1;
  const wb = lower ? u : 1 - v;
  const wc = lower ? v : 1 - u;
  const positions = geometry.attributes.position;
  if (normal) {
    const normals = geometry.attributes.normal;
    normal.set(
      normals.getX(a) * wa + normals.getX(ne) * wb + normals.getX(sw) * wc,
      normals.getY(a) * wa + normals.getY(ne) * wb + normals.getY(sw) * wc,
      normals.getZ(a) * wa + normals.getZ(ne) * wb + normals.getZ(sw) * wc,
    ).normalize();
  }
  return positions.getY(a) * wa + positions.getY(ne) * wb + positions.getY(sw) * wc;
}

/** Advance an incremental build for up to `budgetMs`; returns the iterator result. */
export function advanceBuild(iterator, budgetMs = Infinity) {
  const start = performance.now();
  let result;
  do result = iterator.next(); while (!result.done && performance.now() - start < budgetMs);
  return result;
}

const anchorNormal = new THREE.Vector3();
const fineNormal = new THREE.Vector3();

/**
 * Incremental build of the patch vertices inside `rect`. Heights come from
 * `renderHeight` (the anchor's own vertex rule) and morph to the anchor surface
 * across the edge band. Mercator tile positions come from `coordinate` at the
 * anchor vertices and are interpolated between them, as the anchor's own
 * imagery is.
 */
export function* silhouettePatchGridSteps({ size, segments, geometry }, rect, renderHeight, coordinate) {
  const step = size / segments;
  const half = size / 2;
  const sub = PATCH_SUBDIVISION;
  const baseCols = rect.c1 - rect.c0;
  const baseRows = rect.r1 - rect.r0;
  const cols = baseCols * sub;
  const rows = baseRows * sub;
  const width = cols + 1;
  const count = width * (rows + 1);
  const band = PATCH_BAND_CELLS * sub;
  const spacing = step / sub;
  const baseU = new Float64Array((baseCols + 1) * (baseRows + 1));
  const baseV = new Float64Array(baseU.length);
  for (let r = 0, i = 0; r <= baseRows; r++) {
    for (let c = 0; c <= baseCols; c++, i++) {
      const tile = coordinate(-half + (rect.c0 + c) * step, -half + (rect.r0 + r) * step);
      baseU[i] = tile.x + tile.fx;
      baseV[i] = tile.y + tile.fy;
    }
  }
  yield;
  const positions = new Float32Array(count * 3);
  const weights = new Float32Array(count);
  const tileU = new Float64Array(count);
  const tileV = new Float64Array(count);
  for (let row = 0, i = 0; row <= rows; row++) {
    const z = -half + (rect.r0 + row / sub) * step;
    const br = Math.min(Math.floor(row / sub), baseRows - 1);
    const fz = row / sub - br;
    for (let col = 0; col <= cols; col++, i++) {
      const x = -half + (rect.c0 + col / sub) * step;
      const w = THREE.MathUtils.smoothstep(Math.min(col, cols - col, row, rows - row), 0, band);
      const height = w >= 1 ? renderHeight(x, z, spacing)
        : w <= 0 ? sampleAnchorSurface(geometry, size, segments, x, z)
          : THREE.MathUtils.lerp(sampleAnchorSurface(geometry, size, segments, x, z), renderHeight(x, z, spacing), w);
      positions[i * 3] = x;
      positions[i * 3 + 1] = height;
      positions[i * 3 + 2] = z;
      weights[i] = w;
      const bc = Math.min(Math.floor(col / sub), baseCols - 1);
      const fx = col / sub - bc;
      const b = br * (baseCols + 1) + bc;
      const d = baseCols + 1;
      tileU[i] = (baseU[b] * (1 - fx) + baseU[b + 1] * fx) * (1 - fz) + (baseU[b + d] * (1 - fx) + baseU[b + d + 1] * fx) * fz;
      tileV[i] = (baseV[b] * (1 - fx) + baseV[b + 1] * fx) * (1 - fz) + (baseV[b + d] * (1 - fx) + baseV[b + d + 1] * fx) * fz;
    }
    if (row % ROWS_PER_STEP === ROWS_PER_STEP - 1) yield;
  }
  // Normals from height differences, eased to the anchor's across the band so
  // lighting has no step where the two meshes meet.
  const normals = new Float32Array(count * 3);
  const h = i => positions[i * 3 + 1];
  for (let row = 0, i = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++, i++) {
      const west = col > 0 ? i - 1 : i, east = col < cols ? i + 1 : i;
      const north = row > 0 ? i - width : i, south = row < rows ? i + width : i;
      fineNormal.set(
        -(h(east) - h(west)) / ((east - west) * spacing),
        1,
        -(h(south) - h(north)) / (((south - north) / width) * spacing),
      ).normalize();
      const w = weights[i];
      if (w < 1) {
        sampleAnchorSurface(geometry, size, segments, positions[i * 3], positions[i * 3 + 2], anchorNormal);
        fineNormal.copy(anchorNormal.lerp(fineNormal, w).normalize());
      }
      fineNormal.toArray(normals, i * 3);
    }
    if (row % ROWS_PER_STEP === ROWS_PER_STEP - 1) yield;
  }
  return { rect, cols, rows, width, positions, normals, tileU, tileV, vertexCount: count, triangleCount: cols * rows * 2 };
}

/** The patch grid built in one go. */
export function buildSilhouettePatchGrid(surface, rect, renderHeight, coordinate) {
  return advanceBuild(silhouettePatchGridSteps(surface, rect, renderHeight, coordinate)).value;
}

/**
 * Incremental build of the patch triangles on Mercator tile (x, y), with the
 * tile's imagery UVs. `extra` holds projected source triangles
 * ({ vertices, triangles }) drawn with the patch, such as the terrace triangles
 * the anchor mesh gives up inside it. Returns null when nothing falls on the tile.
 */
export function* patchTileGeometrySteps(grid, x, y, extra = []) {
  const { cols, rows, width, positions, normals, tileU, tileV, vertexCount } = grid;
  const remap = new Int32Array(vertexCount).fill(-1);
  const outPositions = new Float32Array(vertexCount * 3);
  const outNormals = new Float32Array(vertexCount * 3);
  const outUvs = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(cols * rows * 6);
  let vertices = 0, indexCount = 0;
  // Triangles cut by the tile edge and extra triangles, indexed after the grid vertices.
  const cut = { positions: [], normals: [], uvs: [], indices: [] };
  const gridVertex = i => {
    if (remap[i] < 0) {
      remap[i] = vertices;
      outPositions[vertices * 3] = positions[i * 3];
      outPositions[vertices * 3 + 1] = positions[i * 3 + 1];
      outPositions[vertices * 3 + 2] = positions[i * 3 + 2];
      outNormals[vertices * 3] = normals[i * 3];
      outNormals[vertices * 3 + 1] = normals[i * 3 + 1];
      outNormals[vertices * 3 + 2] = normals[i * 3 + 2];
      outUvs[vertices * 2] = tileU[i] - x;
      outUvs[vertices * 2 + 1] = y + 1 - tileV[i];
      vertices++;
    }
    return remap[i];
  };
  const appendClipped = polygon => {
    polygon = clipToTile(polygon, x, y);
    if (polygon.length < 3) return;
    const first = cut.positions.length / 3;
    for (const [px, py, pz, u, v, nx, ny, nz] of polygon) {
      cut.positions.push(px, py, pz);
      cut.normals.push(nx, ny, nz);
      cut.uvs.push(u - x, y + 1 - v);
    }
    for (let j = 1; j < polygon.length - 1; j++) cut.indices.push(first, first + j, first + j + 1);
  };
  const gridPoint = i => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], tileU[i], tileV[i],
    normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const nw = row * width + col;
      const ne = nw + 1;
      const sw = nw + width;
      const se = sw + 1;
      const minU = Math.min(tileU[nw], tileU[ne], tileU[sw], tileU[se]);
      const maxU = Math.max(tileU[nw], tileU[ne], tileU[sw], tileU[se]);
      const minV = Math.min(tileV[nw], tileV[ne], tileV[sw], tileV[se]);
      const maxV = Math.max(tileV[nw], tileV[ne], tileV[sw], tileV[se]);
      if (maxU <= x || minU >= x + 1 || maxV <= y || minV >= y + 1) continue;
      if (minU >= x && maxU <= x + 1 && minV >= y && maxV <= y + 1) {
        indices[indexCount++] = gridVertex(nw);
        indices[indexCount++] = gridVertex(sw);
        indices[indexCount++] = gridVertex(ne);
        indices[indexCount++] = gridVertex(sw);
        indices[indexCount++] = gridVertex(se);
        indices[indexCount++] = gridVertex(ne);
      } else {
        appendClipped([nw, sw, ne].map(gridPoint));
        appendClipped([sw, se, ne].map(gridPoint));
      }
    }
    if (row % ROWS_PER_STEP === ROWS_PER_STEP - 1) yield;
  }
  for (const source of extra) {
    for (let i = 0; i < source.triangles.length; i += 3) {
      appendClipped([source.vertices[source.triangles[i]], source.vertices[source.triangles[i + 1]],
        source.vertices[source.triangles[i + 2]]]);
    }
  }
  const cutVertices = cut.positions.length / 3;
  if (!indexCount && !cut.indices.length) return null;
  const join = (head, tail, stride) => {
    const out = new Float32Array((vertices + cutVertices) * stride);
    out.set(head.subarray(0, vertices * stride));
    out.set(tail, vertices * stride);
    return out;
  };
  const index = new Uint32Array(indexCount + cut.indices.length);
  index.set(indices.subarray(0, indexCount));
  for (let i = 0; i < cut.indices.length; i++) index[indexCount + i] = cut.indices[i] + vertices;
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.setAttribute('position', new THREE.BufferAttribute(join(outPositions, cut.positions, 3), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(join(outNormals, cut.normals, 3), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(join(outUvs, cut.uvs, 2), 2));
  return geometry;
}

/** The patch triangles on one tile, built in one go. */
export function buildPatchTileGeometry(grid, x, y, extra = []) {
  return advanceBuild(patchTileGeometrySteps(grid, x, y, extra)).value;
}

/**
 * The whole patch for `rect`: its grid, the extra source triangles inside it,
 * and its geometry on each listed tile ([x, y] pairs), built a few rows at a time.
 */
export function* silhouettePatchSteps(surface, rect, coordinate, tiles) {
  const grid = yield* silhouettePatchGridSteps(surface, rect, surface.renderHeight, coordinate);
  const extra = surface.extraSources.map(source => selectSourceTriangles(source, rect));
  const geometries = new Map();
  for (const [x, y] of tiles) {
    geometries.set(`${x}/${y}`, yield* patchTileGeometrySteps(grid, x, y, extra));
  }
  return { rect, grid, extra, geometries };
}

const insideRect = (x, z, rect) => x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ;

/** Source triangles whose centroid lies inside `rect` (or outside, with `inside` false). */
export function selectSourceTriangles({ vertices, triangles }, rect, inside = true) {
  const kept = [];
  for (let i = 0; i < triangles.length; i += 3) {
    const a = vertices[triangles[i]], b = vertices[triangles[i + 1]], c = vertices[triangles[i + 2]];
    if (insideRect((a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3, rect) === inside) {
      kept.push(triangles[i], triangles[i + 1], triangles[i + 2]);
    }
  }
  return { vertices, triangles: kept };
}

/**
 * Drop the triangles of a local imagery mesh whose source triangle lies inside
 * `rect`, or restore them all when `rect` is null. Needs the per-triangle
 * source centroids buildLocalImageryGeometry records. The kept triangles are
 * packed to the front of the existing index buffer and the draw range ends
 * after them, so the GPU buffer is reused.
 */
export function excludeSourceRect(geometry, rect) {
  const { fullIndex, sourceCentroids } = geometry.userData;
  const index = geometry.index;
  if (!fullIndex || !sourceCentroids || index?.array.length !== fullIndex.length) return false;
  const out = index.array;
  let count = fullIndex.length;
  if (rect) {
    count = 0;
    for (let t = 0; t < fullIndex.length / 3; t++) {
      if (insideRect(sourceCentroids[t * 2], sourceCentroids[t * 2 + 1], rect)) continue;
      out[count++] = fullIndex[t * 3];
      out[count++] = fullIndex[t * 3 + 1];
      out[count++] = fullIndex[t * 3 + 2];
    }
  } else {
    out.set(fullIndex);
  }
  index.clearUpdateRanges();
  index.addUpdateRange(0, count);
  index.needsUpdate = true;
  geometry.setDrawRange(0, rect ? count : Infinity);
  return true;
}

export const NO_ANCHOR_HOLE = Object.freeze([0, 0, -1, -1]);

/**
 * Let the anchor surface material discard fragments inside a rectangle of its
 * own (x, z) frame, where the patch draws instead. The anchor is coarser, so
 * in hollows it would otherwise poke through the patch. Shadow casting is
 * untouched. Returns the shared vec4 uniform (minX, minZ, maxX, maxZ).
 */
export function installAnchorPatchHole(material) {
  if (!material) return null;
  material.userData ??= {};
  if (material.userData.anchorPatchHole) return material.userData.anchorPatchHole;
  const hole = { value: new THREE.Vector4(...NO_ANCHOR_HOLE) };
  material.userData.anchorPatchHole = hole;
  const previousCompile = material.onBeforeCompile;
  // The default key is the onBeforeCompile source, which is about to change.
  const previousKey = material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey
    ? () => String(previousCompile)
    : material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = function (shader, renderer) {
    previousCompile?.call(this, shader, renderer);
    shader.uniforms.anchorPatchHole = hole;
    shader.vertexShader = `varying vec2 vAnchorPatchXZ;\n${shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n  vAnchorPatchXZ = transformed.xz;',
    )}`;
    shader.fragmentShader = `uniform vec4 anchorPatchHole;\nvarying vec2 vAnchorPatchXZ;\n${shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
      if (all(greaterThan(vAnchorPatchXZ, anchorPatchHole.xy)) && all(lessThan(vAnchorPatchXZ, anchorPatchHole.zw))) discard;`,
    )}`;
  };
  material.customProgramCacheKey = () => `${previousKey()}-anchor-patch-hole`;
  material.needsUpdate = true;
  return hole;
}
