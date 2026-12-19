import { tileToWgs84 } from '../geospatial/TileCoordinateSystem.js';

/**
 * Lakes as whole polygons with one water level each (#1170, #1443).
 *
 * The water mask rasterizes every water polygon into tile pixels, and the DEM
 * under a reservoir is not flat: Gwanggyo's Woncheon reservoir spans 39–55 m.
 * Standing water is level, so for lakes, ponds and reservoirs the polygon
 * itself decides where the water is, and one level per lake is taken from the
 * DEM along its mapped shoreline. Rivers and other water keep the DEM height.
 */
export const LAKE_SUBTYPES = new Set(['lake', 'pond', 'reservoir']);

// Shoreline DEM samples include banks and embankments; the low tail is the water.
const SHORE_PERCENTILE = 0.1;
// A level change smaller than this does not rebuild tiles already showing the lake.
export const LAKE_LEVEL_TOLERANCE_M = 0.1;
const CELL_M = 1000;
// Lookup grid inside each lake piece: most queries are decided by one cell.
const GRID_M = 16;
const OUTSIDE = 0, INSIDE = 1, EDGE = 2;
// Numeric hash keys: a string key per query costs more than the lookup itself.
const cellKey = (cx, cz) => (cx + 1048576) * 2097152 + cz + 1048576;

export function isLakeFeature(properties = {}) {
  return LAKE_SUBTYPES.has(properties.subtype) || LAKE_SUBTYPES.has(properties.class);
}

/**
 * Lake polygons of one water vector-tile layer, rings in tile fractions
 * (0..1 inside the tile; clipped edges in the tile buffer fall outside).
 */
export function readLakeFeatures(layer, isWaterPolygon = () => true) {
  const lakes = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer.feature(i);
    if (!isWaterPolygon(feature) || !isLakeFeature(feature.properties)) continue;
    const rings = feature.loadGeometry()
      .filter(ring => ring.length >= 3)
      .map(ring => ring.map(point => [point.x / feature.extent, point.y / feature.extent]));
    if (!rings.length) continue;
    const { id, '@name': name = null } = feature.properties;
    lakes.push({ id: id ?? null, name, rings });
  }
  return lakes;
}

/** Bilinear DEM height at tile fraction (fx, fy) of a samples × samples raster. */
function rasterHeightAt(raster, fx, fy) {
  const size = Math.round(Math.sqrt(raster.length));
  const x = Math.min(size - 1, Math.max(0, fx * size));
  const y = Math.min(size - 1, Math.max(0, fy * size));
  const col = Math.min(size - 2, Math.floor(x)), row = Math.min(size - 2, Math.floor(y));
  const u = x - col, v = y - row;
  const at = (c, r) => raster[r * size + c];
  return (at(col, row) * (1 - u) + at(col + 1, row) * u) * (1 - v)
    + (at(col, row + 1) * (1 - u) + at(col + 1, row + 1) * u) * v;
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
}

function insideRings(rings, x, z) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const xi = ring[i], zi = ring[i + 1], xj = ring[j], zj = ring[j + 1];
      if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}

// Cells crossed by a ring edge need the exact test; every other cell is wholly
// inside or outside, decided once at its centre.
const MAX_GRID_DIM = 64;

function buildPieceGrid({ rings, bbox: [minX, minZ, maxX, maxZ] }) {
  const step = Math.max(GRID_M, Math.ceil(Math.max(maxX - minX, maxZ - minZ) / MAX_GRID_DIM));
  const cols = Math.max(1, Math.ceil((maxX - minX) / step));
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / step));
  const cells = new Uint8Array(cols * rows);
  const col = x => Math.min(cols - 1, Math.max(0, Math.floor((x - minX) / step)));
  const row = z => Math.min(rows - 1, Math.max(0, Math.floor((z - minZ) / step)));
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const c0 = col(Math.min(ring[i], ring[j])), c1 = col(Math.max(ring[i], ring[j]));
      const r0 = row(Math.min(ring[i + 1], ring[j + 1])), r1 = row(Math.max(ring[i + 1], ring[j + 1]));
      // An edge's cells along its length, widened by one cell for rounding.
      const steps = Math.max(c1 - c0, r1 - r0) * 2 + 1;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const cx = col(ring[j] + (ring[i] - ring[j]) * t), cz = row(ring[j + 1] + (ring[i + 1] - ring[j + 1]) * t);
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const x = cx + dx, z = cz + dz;
            if (x >= 0 && x < cols && z >= 0 && z < rows) cells[z * cols + x] = EDGE;
          }
        }
      }
    }
  }
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < cols; x++) {
      const index = z * cols + x;
      if (cells[index] === EDGE) continue;
      cells[index] = insideRings(rings, minX + (x + 0.5) * step, minZ + (z + 0.5) * step) ? INSIDE : OUTSIDE;
    }
  }
  return { cols, rows, cells, step };
}

function pieceContains(piece, x, z) {
  const [minX, minZ, maxX, maxZ] = piece.bbox;
  if (x < minX || x > maxX || z < minZ || z > maxZ) return false;
  piece.grid ??= buildPieceGrid(piece);
  const { cols, rows, cells, step } = piece.grid;
  const cell = cells[Math.min(rows - 1, Math.floor((z - minZ) / step)) * cols
    + Math.min(cols - 1, Math.floor((x - minX) / step))];
  return cell === EDGE ? insideRings(piece.rings, x, z) : cell === INSIDE;
}

export class LakeRegistry {
  constructor({ project, zoom }) {
    this.project = project;
    this.zoom = zoom;
    this.lakes = new Map();
    this.cells = new Map();
  }

  /**
   * Register the lake pieces of tile (x, y) with shoreline heights from its DEM.
   * Returns the lakes whose level moved, so tiles already built for them can be rebuilt.
   */
  addTile(key, x, y, features, raster) {
    const changed = [];
    if (!features?.length) return changed;
    features.forEach((feature, index) => {
      const id = feature.id ?? `${key}#${index}`;
      const shore = [];
      const bbox = [Infinity, Infinity, -Infinity, -Infinity];
      const rings = feature.rings.map(ring => {
        const local = new Float64Array(ring.length * 2);
        ring.forEach(([fx, fy], i) => {
          const { latitude, longitude } = tileToWgs84(x + fx, y + fy, this.zoom);
          const [px, pz] = this.project(latitude, longitude);
          local[i * 2] = px;
          local[i * 2 + 1] = pz;
          bbox[0] = Math.min(bbox[0], px); bbox[1] = Math.min(bbox[1], pz);
          bbox[2] = Math.max(bbox[2], px); bbox[3] = Math.max(bbox[3], pz);
          // Vertices on the tile clip are not shoreline.
          if (raster && fx > 0 && fx < 1 && fy > 0 && fy < 1) {
            const height = rasterHeightAt(raster, fx, fy);
            if (Number.isFinite(height)) shore.push(height);
          }
        });
        return local;
      });
      let lake = this.lakes.get(id);
      if (!lake) {
        lake = { id, name: feature.name ?? null, pieces: new Map(), level: undefined };
        this.lakes.set(id, lake);
      }
      lake.pieces.set(key, { rings, bbox, shore });
      lake.pieceList = [...lake.pieces.values()];
      this.index(lake, bbox);
      const previous = lake.level;
      const samples = [...lake.pieces.values()].flatMap(piece => piece.shore);
      lake.level = samples.length ? percentile(samples, SHORE_PERCENTILE) : undefined;
      if (previous !== undefined && !(Math.abs(lake.level - previous) <= LAKE_LEVEL_TOLERANCE_M)) changed.push(lake);
    });
    return changed;
  }

  index(lake, [minX, minZ, maxX, maxZ]) {
    for (let cx = Math.floor(minX / CELL_M); cx <= Math.floor(maxX / CELL_M); cx++) {
      for (let cz = Math.floor(minZ / CELL_M); cz <= Math.floor(maxZ / CELL_M); cz++) {
        const cell = cellKey(cx, cz);
        const lakes = this.cells.get(cell);
        if (!lakes) this.cells.set(cell, [lake]);
        else if (!lakes.includes(lake)) lakes.push(lake);
      }
    }
  }

  /** True when any 1 km cell overlapping the axis-aligned bounds has an indexed lake. */
  hasInBounds(minX, minZ, maxX, maxZ) {
    if (!this.cells.size) return false;
    for (let cx = Math.floor(minX / CELL_M); cx <= Math.floor(maxX / CELL_M); cx++) {
      for (let cz = Math.floor(minZ / CELL_M); cz <= Math.floor(maxZ / CELL_M); cz++) {
        if (this.cells.has(cellKey(cx, cz))) return true;
      }
    }
    return false;
  }

  /** True when the 1 km spatial cell containing (x, z) has any indexed lake. */
  hasCell(x, z) {
    return this.cells.has(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)));
  }

  /** The lake whose mapped polygon contains (x, z), if its level is known. */
  lakeAt(x, z) {
    const candidates = this.cells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)));
    if (!candidates) return undefined;
    for (let i = 0; i < candidates.length; i++) {
      const lake = candidates[i];
      if (lake.level === undefined) continue;
      for (let j = 0; j < lake.pieceList.length; j++) {
        if (pieceContains(lake.pieceList[j], x, z)) return lake;
      }
    }
    return undefined;
  }

  levelAt(x, z) {
    return this.lakeAt(x, z)?.level;
  }
}
