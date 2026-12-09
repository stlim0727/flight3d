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
        const cell = `${cx}/${cz}`;
        if (!this.cells.has(cell)) this.cells.set(cell, new Set());
        this.cells.get(cell).add(lake);
      }
    }
  }

  /** The lake whose mapped polygon contains (x, z), if its level is known. */
  lakeAt(x, z) {
    const candidates = this.cells.get(`${Math.floor(x / CELL_M)}/${Math.floor(z / CELL_M)}`);
    if (!candidates) return undefined;
    for (const lake of candidates) {
      if (lake.level === undefined) continue;
      for (const { rings, bbox } of lake.pieces.values()) {
        if (x < bbox[0] || x > bbox[2] || z < bbox[1] || z > bbox[3]) continue;
        if (insideRings(rings, x, z)) return lake;
      }
    }
    return undefined;
  }

  levelAt(x, z) {
    return this.lakeAt(x, z)?.level;
  }
}
