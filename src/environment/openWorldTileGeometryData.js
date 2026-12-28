import { tileToWgs84, wgs84ToLocal } from '../geospatial/TileCoordinateSystem.js';
import { terrainVertexColor } from './streamedDemDetail.js';
import { waterMaskFormat } from './openWorldWaterMaskData.js';

/**
 * Pure worker-safe builder for open-world terrain tiles that do not intersect
 * protected areas, runway cutouts, local surface blends, regional flatteners,
 * or mapped lake cells. Produces transferable typed arrays matching
 * `buildOpenTerrainTile()` bit-for-bit.
 */
export function buildSimpleOpenTerrainTileBuffers({
  x,
  y,
  raster,
  east,
  south,
  southeast,
  water,
  waterAlphaOnly = Boolean(water?.alphaOnly),
  origin,
  level,
  segments,
  samples,
}) {
  const stride = segments + 1;
  const vertexCount = stride * stride;
  const sampleStep = samples / segments;
  const position = new Float32Array(vertexCount * 3);
  const rawHeight = new Float32Array(vertexCount);
  const uv = new Float32Array(vertexCount * 2);
  const color = new Float32Array(vertexCount * 3);
  const terrainWet = new Float32Array(vertexCount);
  const data = [raster, east, south, southeast];
  const { size: maskSize, stride: maskStride, offset: maskOffset } = waterMaskFormat(water, waterAlphaOnly);

  let vIdx = 0;
  for (let row = 0; row < stride; row++) {
    const v = row / segments;
    const isBottom = v === 1;
    const sampleRow = (row * sampleStep) % samples;
    const waterRow = maskSize ? Math.min(Math.round(v * maskSize), maskSize - 1) : 0;
    for (let col = 0; col < stride; col++) {
      const u = col / segments;
      const source = data[(u === 1 ? 1 : 0) + (isBottom ? 2 : 0)];
      const sampleCol = (col * sampleStep) % samples;
      const height = source[sampleRow * samples + sampleCol];
      const { latitude, longitude } = tileToWgs84(x + u, y + v, level);
      const [localX, localZ] = wgs84ToLocal(latitude, longitude, origin);
      const waterCol = maskSize ? Math.min(Math.round(u * maskSize), maskSize - 1) : 0;
      const waterMaskWet = maskSize ? (water[(waterRow * maskSize + waterCol) * maskStride + maskOffset] ?? 0) >= 128 : false;
      // Only fall back to height <= 0 when the archive confirmed no water tile (null);
      // when fetch failed / is pending retry (undefined), keep 0 m reclaimed land dry.
      const wet = water ? waterMaskWet : (water === undefined ? height < 0 : height <= 0);

      const p3 = vIdx * 3;
      const p2 = vIdx * 2;
      position[p3] = localX;
      position[p3 + 1] = height;
      position[p3 + 2] = localZ;
      rawHeight[vIdx] = height;
      uv[p2] = u;
      uv[p2 + 1] = 1 - v;
      const groundColor = terrainVertexColor(height, wet);
      color[p3] = groundColor.r;
      color[p3 + 1] = groundColor.g;
      color[p3 + 2] = groundColor.b;
      terrainWet[vIdx] = wet ? 1 : 0;
      vIdx++;
    }
  }

  const indexCount = segments * segments * 6;
  const index = vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  let iIdx = 0;
  for (let row = 0; row < segments; row++) {
    for (let col = 0; col < segments; col++) {
      const nw = row * stride + col;
      index[iIdx++] = nw;
      index[iIdx++] = nw + stride;
      index[iIdx++] = nw + 1;
      index[iIdx++] = nw + stride + 1;
      index[iIdx++] = nw + 1;
      index[iIdx++] = nw + stride;
    }
  }

  // Equivalent to BufferGeometry.computeVertexNormals() for indexed triangles.
  const normal = new Float32Array(vertexCount * 3);
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3;
    const b = index[i + 1] * 3;
    const c = index[i + 2] * 3;
    const abx = position[b] - position[a];
    const aby = position[b + 1] - position[a + 1];
    const abz = position[b + 2] - position[a + 2];
    const cbx = position[c] - position[b];
    const cby = position[c + 1] - position[b + 1];
    const cbz = position[c + 2] - position[b + 2];
    // (c - b) x (a - b) matches Three.js computeVertexNormals winding.
    const nx = cby * (-abz) - cbz * (-aby);
    const ny = cbz * (-abx) - cbx * (-abz);
    const nz = cbx * (-aby) - cby * (-abx);
    normal[a] += nx; normal[a + 1] += ny; normal[a + 2] += nz;
    normal[b] += nx; normal[b + 1] += ny; normal[b + 2] += nz;
    normal[c] += nx; normal[c + 1] += ny; normal[c + 2] += nz;
  }
  for (let i = 0; i < normal.length; i += 3) {
    const len = Math.hypot(normal[i], normal[i + 1], normal[i + 2]);
    if (len > 0) {
      const inv = 1 / len;
      normal[i] *= inv;
      normal[i + 1] *= inv;
      normal[i + 2] *= inv;
    }
  }

  return { position, normal, rawHeight, uv, color, terrainWet, index };
}
