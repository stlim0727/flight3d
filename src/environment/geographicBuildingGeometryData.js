import * as THREE from 'three';
import { buildGeographicPitchedRoof } from './geographicPitchedRoof.js';

const white = new THREE.Color(0xffffff);

// Material and map albedo multiply vertex colors in linear space. Preserve
// atlas detail while giving the plain roof membrane the selected map color.
export function roofTint(roofColor, albedo) {
  const color = new THREE.Color(roofColor);
  return color.setRGB(color.r / albedo.r, color.g / albedo.g, color.b / albedo.b);
}

// A valid floor tag sets the spacing when it gives a plausible storey; other
// buildings keep their profile's untagged floor height.
export function facadeFloorHeight({ floors, facade }, wallM) {
  const tagged = floors ? wallM / floors : NaN;
  return tagged >= 2 && tagged <= 6 ? tagged : facade.floorM;
}

const fract = value => value - Math.floor(value);
const roofAtlasUv = (x, z) => [
  (1 + 0.02 + fract(x / 24) * 0.96) / 2,
  (1 + 0.02 + fract(z / 24) * 0.96) / 2,
];

function ringStarts(ring) {
  const starts = [0];
  for (let j = 1; j < ring.length; j++) {
    starts.push(starts[j - 1] + Math.hypot(ring[j][0] - ring[j - 1][0], ring[j][1] - ring[j - 1][1]));
  }
  return starts;
}

function createGeometryBucket() {
  return { positions: [], facadeUvs: [], facadeMetric: [], tint: [], count: 0 };
}

function computeFlatNormals(positions) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i];
    const ay = positions[i + 1];
    const az = positions[i + 2];
    const e1x = positions[i + 3] - ax;
    const e1y = positions[i + 4] - ay;
    const e1z = positions[i + 5] - az;
    const e2x = positions[i + 6] - ax;
    const e2y = positions[i + 7] - ay;
    const e2z = positions[i + 8] - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len > 0) {
      nx /= len;
      ny /= len;
      nz /= len;
    }
    normals[i] = nx; normals[i + 1] = ny; normals[i + 2] = nz;
    normals[i + 3] = nx; normals[i + 4] = ny; normals[i + 5] = nz;
    normals[i + 6] = nx; normals[i + 7] = ny; normals[i + 8] = nz;
  }
  return normals;
}

function serializeTriangle(tri) {
  return [tri.a.x, tri.a.y, tri.a.z, tri.b.x, tri.b.y, tri.b.z, tri.c.x, tri.c.y, tri.c.z];
}

function finalizeBucketBuffers(bucket) {
  if (!bucket.positions.length) return null;
  const position = new Float32Array(bucket.positions);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < position.length; i += 3) {
    const x = position[i];
    const y = position[i + 1];
    const z = position[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const normal = computeFlatNormals(position);
  const uv = new Float32Array(bucket.facadeUvs);
  const cityFacadeMetric = new Float32Array(bucket.facadeMetric);
  const color = bucket.tint.length === position.length
    ? new Float32Array(bucket.tint)
    : new Float32Array(position.length).fill(1);
  return {
    position,
    normal,
    uv,
    cityFacadeMetric,
    color,
    bounds: [minX, minY, minZ, maxX, maxY, maxZ],
    count: bucket.count,
  };
}

function packBuildingColliders(colliders) {
  const count = colliders.length;
  const aabbs = new Float32Array(count * 6);
  const ringStart = new Int32Array(count);
  const ringCount = new Int32Array(count);
  const roofMeta = new Float32Array(count * 5);
  const roofEndCount = new Int32Array(count);
  const ringRangesArr = [];
  const ringCoordsArr = [];
  const triCoordsArr = [];
  const triEndEdgesArr = [];

  for (let b = 0; b < count; b++) {
    const c = colliders[b];
    const outer = c.rings[0];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let j = 0; j < outer.length; j++) {
      const x = outer[j][0];
      const z = outer[j][1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const base = b * 6;
    aabbs[base] = minX;
    aabbs[base + 1] = minZ;
    aabbs[base + 2] = maxX;
    aabbs[base + 3] = maxZ;
    aabbs[base + 4] = c.low;
    aabbs[base + 5] = c.roof;

    ringStart[b] = ringRangesArr.length / 2;
    ringCount[b] = c.rings.length;
    for (let r = 0; r < c.rings.length; r++) {
      const ring = c.rings[r];
      ringRangesArr.push(ringCoordsArr.length / 2, ring.length);
      for (let j = 0; j < ring.length; j++) {
        ringCoordsArr.push(ring[j][0], ring[j][1]);
      }
    }

    const rBase = b * 5;
    if (c.pitchedRoof) {
      const pr = c.pitchedRoof;
      const slopeStart = triCoordsArr.length / 9;
      for (let s = 0; s < pr.slopes.length; s++) {
        const tri = pr.slopes[s];
        for (let k = 0; k < 9; k++) triCoordsArr.push(tri[k]);
      }
      const endStart = triCoordsArr.length / 9;
      for (let e = 0; e < pr.ends.length; e++) {
        const tri = pr.ends[e];
        for (let k = 0; k < 9; k++) triCoordsArr.push(tri[k]);
      }
      const edgeStart = triEndEdgesArr.length;
      for (let e = 0; e < pr.endEdges.length; e++) triEndEdgesArr.push(pr.endEdges[e]);
      roofMeta[rBase] = pr.shape === 'hipped' ? 2 : 1;
      roofMeta[rBase + 1] = pr.eave;
      roofMeta[rBase + 2] = slopeStart;
      roofMeta[rBase + 3] = pr.slopes.length;
      roofMeta[rBase + 4] = endStart;
      roofEndCount[b] = (pr.ends.length << 16) | (edgeStart & 0xffff);
    } else {
      roofMeta[rBase] = 0;
      roofEndCount[b] = 0;
    }
  }

  return {
    count,
    aabbs,
    ringStart,
    ringCount,
    roofMeta,
    roofEndCount,
    ringRanges: new Int32Array(ringRangesArr),
    ringCoords: new Float32Array(ringCoordsArr),
    triCoords: new Float32Array(triCoordsArr),
    triEndEdges: new Int32Array(triEndEdgesArr),
  };
}

/**
 * Pure worker-safe building mesh builder.
 *
 * Accepts pre-filtered building placements (with exact main-thread terrain heights
 * and exclusion checks already applied) and runs the expensive triangulation,
 * pitched-roof synthesis, wall extrusion, and normal computation off the main thread.
 * Returns transferable Float32Array buffers plus plain or packed binary collider records.
 */
export function buildBuildingGeometryBuffers({
  placements,
  tierCount = 3,
  splitByTier = true,
  includeColliders = false,
  packColliders = false,
  roofAtlasRgb,
}) {
  if (!placements?.length) {
    return {
      tiers: Array.from({ length: splitByTier ? tierCount : 1 }, () => null),
      colliders: includeColliders && !packColliders ? [] : null,
      packedColliders: null,
    };
  }
  const roofAtlasColor = new THREE.Color().setRGB(
    roofAtlasRgb[0] / 255, roofAtlasRgb[1] / 255, roofAtlasRgb[2] / 255, THREE.SRGBColorSpace,
  );
  const buckets = Array.from({ length: splitByTier ? tierCount : 1 }, () => createGeometryBucket());
  const colliders = includeColliders ? [] : null;

  for (let i = 0; i < placements.length; i++) {
    const placement = placements[i];
    const { tier, rings, center, low, high, style, overrideBaseColor, complete } = placement;
    const [outer, ...holes] = rings;
    const roof = high + style.heightM;
    const outerVecs = complete && !holes.length
      ? outer.map(([x, y]) => new THREE.Vector2(x, y))
      : null;
    const pitchedRoof = outerVecs
      ? buildGeographicPitchedRoof(style.roofShape, outerVecs, roof, style.heightM)
      : null;
    const eave = pitchedRoof?.eave ?? roof;
    const bucket = splitByTier ? buckets[tier] : buckets[0];
    bucket.count++;
    const { positions, facadeUvs, facadeMetric, tint } = bucket;
    const overrideColor = overrideBaseColor ? new THREE.Color(overrideBaseColor) : null;
    const wallColor = overrideColor ?? white;
    const roofColor = overrideColor ?? (style.roofColor ? roofTint(style.roofColor, roofAtlasColor) : white);
    const facadeTile = Math.floor(Math.abs(center[0]) / 83 + Math.abs(center[1]) / 47) % 3;
    const facadeUvX = (facadeTile % 2 + 0.5) / 2;
    const facadeUvY = (Math.floor(facadeTile / 2) + 0.5) / 2;
    const { bayM } = style.facade;
    const floorM = facadeFloorHeight(style, eave - high);
    const perimeters = rings.map(ringStarts);
    const facadeUnits = (ringIndex, j, x, y, z) => {
      const ring = rings[ringIndex];
      const a = ring[j];
      const b = ring[(j + 1) % ring.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const length = Math.hypot(dx, dy) || 1;
      const along = ((x - a[0]) * dx + (z - a[1]) * dy) / length;
      return [(perimeters[ringIndex][j] + along) / bayM, (y - high) / floorM];
    };

    if (pitchedRoof) {
      for (const faces of [pitchedRoof.slopes, pitchedRoof.ends]) {
        const isRoof = faces === pitchedRoof.slopes;
        const color = isRoof ? roofColor : wallColor;
        for (let f = 0; f < faces.length; f++) {
          const { a, b, c } = faces[f];
          for (const pt of [a, b, c]) {
            positions.push(pt.x, pt.y, pt.z);
            if (isRoof) {
              const ruv = roofAtlasUv(pt.x, pt.z);
              facadeUvs.push(ruv[0], ruv[1]);
              facadeMetric.push(0, 0);
            } else {
              facadeUvs.push(facadeUvX, facadeUvY);
              const fm = facadeUnits(0, pitchedRoof.endEdges[f], pt.x, pt.y, pt.z);
              facadeMetric.push(fm[0], fm[1]);
            }
            tint.push(color.r, color.g, color.b);
          }
        }
      }
    } else {
      const outerShape = outer.map(([x, y]) => new THREE.Vector2(x, y));
      const holeShapes = holes.map(ring => ring.map(([x, y]) => new THREE.Vector2(x, y)));
      const roofTriangles = THREE.ShapeUtils.triangulateShape(outerShape, holeShapes);
      if (!roofTriangles.length) continue;
      const points = rings.flat();
      for (let t = 0; t < roofTriangles.length; t++) {
        const triangle = roofTriangles[t];
        for (let v = triangle.length - 1; v >= 0; v--) {
          const point = points[triangle[v]];
          positions.push(point[0], roof, point[1]);
          const ruv = roofAtlasUv(point[0], point[1]);
          facadeUvs.push(ruv[0], ruv[1]);
          facadeMetric.push(0, 0);
          tint.push(roofColor.r, roofColor.g, roofColor.b);
        }
      }
    }

    if (colliders) {
      colliders.push({
        rings,
        low,
        roof,
        pitchedRoof: pitchedRoof
          ? {
            shape: pitchedRoof.shape,
            eave: pitchedRoof.eave,
            slopes: pitchedRoof.slopes.map(serializeTriangle),
            ends: pitchedRoof.ends.map(serializeTriangle),
            endEdges: pitchedRoof.endEdges,
          }
          : null,
      });
    }

    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      for (let j = 0; j < ring.length; j++) {
        const a = ring[j];
        const b = ring[(j + 1) % ring.length];
        positions.push(
          a[0], low, a[1], b[0], low, b[1], a[0], eave, a[1],
          b[0], low, b[1], b[0], eave, b[1], a[0], eave, a[1],
        );
        facadeUvs.push(
          facadeUvX, facadeUvY, facadeUvX, facadeUvY, facadeUvX, facadeUvY,
          facadeUvX, facadeUvY, facadeUvX, facadeUvY, facadeUvX, facadeUvY,
        );
        const fmA0 = facadeUnits(r, j, a[0], low, a[1]);
        const fmB0 = facadeUnits(r, j, b[0], low, b[1]);
        const fmA1 = facadeUnits(r, j, a[0], eave, a[1]);
        const fmB1 = facadeUnits(r, j, b[0], eave, b[1]);
        facadeMetric.push(
          fmA0[0], fmA0[1], fmB0[0], fmB0[1], fmA1[0], fmA1[1],
          fmB0[0], fmB0[1], fmB1[0], fmB1[1], fmA1[0], fmA1[1],
        );
        for (let v = 0; v < 6; v++) tint.push(wallColor.r, wallColor.g, wallColor.b);
      }
    }
  }

  return {
    tiers: buckets.map(finalizeBucketBuffers),
    colliders: includeColliders && !packColliders ? colliders : null,
    packedColliders: includeColliders && packColliders && colliders.length
      ? packBuildingColliders(colliders)
      : null,
  };
}
