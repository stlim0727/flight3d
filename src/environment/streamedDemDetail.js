import * as THREE from 'three';
import { sampleWaterMask } from './openWorldWaterMaskData.js';

// Each z11 tile has 8 × 8 independently eligible blocks. A block spans 16
// legacy cells (32 native DEM intervals, about 2.2 km at Lukla).
const size = 256;
const block = 32;
const blocksPerTile = size / block;
const stride = size / 2 + 1;
const blockId = (x, y) => Math.floor(y / block) * blocksPerTile + Math.floor(x / block);

const waterColor = new THREE.Color(0x426982);
const uplandColor = new THREE.Color(0x637153);
const lowlandColor = new THREE.Color(0x78816a);
export function terrainVertexColor(height, wet) {
  return wet ? waterColor : height > 550 ? uplandColor : lowlandColor;
}

export function prepareStreamedDem(tile, sources) {
  const { position, rawHeight } = tile.fullGeometry.attributes;
  const eligible = new Uint8Array(blocksPerTile ** 2).fill(1);
  const offsets = tile.cellOffsets;
  const indices = tile.fullGeometry.index.array;
  // Lake beds and banks are graded on the native grid too (updateStreamedDetail),
  // so they do not hold a block to the coarse triangulation.
  const graded = vertex => position.getY(vertex) !== rawHeight.getX(vertex)
    && tile.lakeGrade?.(position.getX(vertex), position.getZ(vertex), rawHeight.getX(vertex)) === undefined;
  // A clipped or graded cell keeps its entire block's original triangulation.
  for (let row = 0; row < size / 2; row++) {
    for (let col = 0; col < size / 2; col++) {
      const id = blockId(col * 2, row * 2);
      if (!eligible[id]) continue;
      const nw = row * stride + col;
      const cell = row * (size / 2) + col;
      if (offsets && (offsets[cell + 1] - offsets[cell] !== 6 || indices[offsets[cell]] !== nw
        || indices[offsets[cell] + 3] !== nw + stride + 1)
        || graded(nw) || graded(nw + 1) || graded(nw + stride) || graded(nw + stride + 1)) eligible[id] = 0;
    }
  }
  return { sources, eligible };
}

function rasterHeight(sources, col, row) {
  return sources[Number(col === size) + 2 * Number(row === size)][(row % size) * size + col % size];
}

function regular(dem, col, row) {
  return col >= 0 && col < size && row >= 0 && row < size && dem.eligible[blockId(col, row)];
}

function vertexHeight(dem, col, row) {
  // Keep the original edge profile against clipped blocks and adjacent tiles,
  // including a tile whose runway visibility or LOD changes independently.
  if ((col & 1) && row % block === 0 && !(regular(dem, col, row - 1) && regular(dem, col, row))) {
    return (rasterHeight(dem.sources, col - 1, row) + rasterHeight(dem.sources, col + 1, row)) / 2;
  }
  if ((row & 1) && col % block === 0 && !(regular(dem, col - 1, row) && regular(dem, col, row))) {
    return (rasterHeight(dem.sources, col, row - 1) + rasterHeight(dem.sources, col, row + 1)) / 2;
  }
  return rasterHeight(dem.sources, col, row);
}

export function streamedDemHeight(dem, fx, fy, activeRect = null) {
  const x = fx * size, y = fy * size;
  const col = Math.min(size - 1, Math.floor(x)), row = Math.min(size - 1, Math.floor(y));
  if (activeRect && (col < activeRect[0] || col >= activeRect[2] || row < activeRect[1] || row >= activeRect[3])) {
    return undefined;
  }
  if (!regular(dem, col, row)) return undefined;
  const u = x - col, v = y - row;
  const ne = vertexHeight(dem, col + 1, row), sw = vertexHeight(dem, col, row + 1);
  if (u + v <= 1) {
    return vertexHeight(dem, col, row) * (1 - u - v) + ne * u + sw * v;
  }
  return vertexHeight(dem, col + 1, row + 1) * (u + v - 1) + sw * (1 - u) + ne * (1 - v);
}

// Keep the previous block for a short distance at its edge so camera jitter
// cannot rebuild the window every frame. Global block X wraps at the dateline.
export function streamedDetailWindow(previous, eye, radius, tilesAcross) {
  if (!radius) return null;
  const x = (eye.x + eye.fx) * blocksPerTile, y = (eye.y + eye.fy) * blocksPerTile;
  const period = tilesAcross * blocksPerTile;
  if (previous?.radius === radius) {
    const dx = THREE.MathUtils.euclideanModulo(x - previous.x + period / 2, period) - period / 2;
    if (Math.abs(dx - 0.5) < 0.625 && Math.abs(y - previous.y - 0.5) < 0.625) return previous;
  }
  return { x: Math.floor(x), y: Math.floor(y), radius, period };
}

// Tile-local native sample bounds of the camera window, snapped to block edges.
export function streamedDetailRect(tileX, tileY, window) {
  if (!window) return null;
  const { radius, period } = window;
  const cx = THREE.MathUtils.euclideanModulo(window.x - tileX * blocksPerTile + period / 2, period) - period / 2;
  const cy = window.y - tileY * blocksPerTile;
  const left = Math.max(0, cx - radius), right = Math.min(blocksPerTile, cx + radius + 1);
  const top = Math.max(0, cy - radius), bottom = Math.min(blocksPerTile, cy + radius + 1);
  return left < right && top < bottom ? [left * block, top * block, right * block, bottom * block] : null;
}

function restoreStreamedDetail(tile) {
  if (!tile.demPatch) return;
  tile.demPatch.removeFromParent();
  tile.demPatch.geometry.dispose();
  tile.demPatch = null;
  tile.demRect = null;
  tile.fullGeometry.index.array.set(tile.demBaseIndex);
  tile.fullGeometry.index.needsUpdate = true;
  tile.demBaseIndex = null;
}

export function updateStreamedDetail(tile, rect) {
  const key = rect?.join('/') ?? '';
  if (key === (tile.demRectKey ?? '')) return;
  restoreStreamedDetail(tile);
  tile.demRectKey = key;
  if (!rect) return;
  const [left, top, right, bottom] = rect;
  const { dem, fullGeometry, cellOffsets } = tile;
  const width = right - left + 1;
  const count = width * (bottom - top + 1);
  const indices = new Uint16Array((right - left) * (bottom - top) * 6);
  let indexCount = 0;
  const ranges = [];
  for (let row = top; row < bottom; row += block) {
    for (let col = left; col < right; col += block) {
      if (!regular(dem, col, row)) continue;
      for (let r = row; r < row + block; r++) {
        for (let c = col; c < col + block; c++) {
          const i = (r - top) * width + c - left;
          indices[indexCount++] = i;
          indices[indexCount++] = i + width;
          indices[indexCount++] = i + 1;
          indices[indexCount++] = i + width + 1;
          indices[indexCount++] = i + 1;
          indices[indexCount++] = i + width;
        }
        if (r % 2 === 0) {
          const cell = (r / 2) * (size / 2) + col / 2;
          ranges.push([cellOffsets?.[cell] ?? cell * 6, cellOffsets?.[cell + block / 2] ?? (cell + block / 2) * 6]);
        }
      }
    }
  }
  if (!indexCount) return;

  const positions = new Float32Array(count * 3), uvs = new Float32Array(count * 2);
  const colors = new Float32Array(count * 3), wetness = new Float32Array(count);
  const coarse = fullGeometry.attributes.position;
  for (let row = top, i = 0; row <= bottom; row++) {
    for (let col = left; col <= right; col++, i++) {
      const nw = (row >> 1) * stride + (col >> 1);
      // The centre lies on the original SW–NE diagonal. All new X/Z points
      // stay on the same projected triangle, even at a mixed-resolution edge.
      const a = nw + ((row & 1) ? stride : 0);
      const b = nw + (col & 1);
      const rim = ((row === top || row === bottom) && (col & 1))
        || ((col === left || col === right) && (row & 1));
      const x = (coarse.getX(a) + coarse.getX(b)) / 2, z = (coarse.getZ(a) + coarse.getZ(b)) / 2;
      // Native DEM inside and along a mapped lake would rise through its level surface (#1444).
      const native = rim ? (coarse.getY(a) + coarse.getY(b)) / 2 : vertexHeight(dem, col, row);
      const h = (rim ? undefined : tile.lakeGrade?.(x, z, native, true)) ?? native;
      positions[i * 3] = x;
      positions[i * 3 + 1] = h;
      positions[i * 3 + 2] = z;
      const maskU = col / size;
      const maskV = row / size;
      uvs[i * 2] = maskU;
      uvs[i * 2 + 1] = 1 - maskV;
      const wet = (!rim && tile.inLake?.(x, z)) || (tile.water ? sampleWaterMask(tile.water, maskU, maskV) : h <= 0);
      wetness[i] = Number(wet);
      terrainVertexColor(h, wet).toArray(colors, i * 3);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(indices.subarray(0, indexCount), 1));
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('terrainWet', new THREE.BufferAttribute(wetness, 1));
  geometry.computeVertexNormals();
  tile.demPatch = new THREE.Mesh(geometry, tile.mesh.material);
  tile.demPatch.receiveShadow = tile.mesh.receiveShadow;
  tile.demRect = rect;
  tile.mesh.add(tile.demPatch);
  // Mask only ordinary source cells. Retain the index layout of runway and
  // protected-area fragments for height queries until this tile is released.
  const index = fullGeometry.index;
  tile.demBaseIndex = index.array.slice();
  for (const [start, end] of ranges) index.array.fill(0, start, end);
  index.needsUpdate = true;
}
