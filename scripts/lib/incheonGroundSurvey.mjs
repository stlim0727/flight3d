import { Matrix4, Vector3 } from 'three';

// One metre cells in the same airport-local XZ frame as patch.json. Rasterise
// actual triangles, including overlapping crowns, independently of camera zoom.
export function groundMask(meshes, radius) {
  const size = radius * 2;
  const mask = new Uint8Array(size * size);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const matrix = new Matrix4();
  for (const mesh of meshes) {
    if (!mesh?.visible) continue;
    const { index, attributes: { position } } = mesh.geometry;
    mesh.updateMatrix();
    for (let n = 0; n < (mesh.isInstancedMesh ? mesh.count : 1); n++) {
      if (mesh.isInstancedMesh) {
        mesh.getMatrixAt(n, matrix);
        matrix.premultiply(mesh.matrix);
      } else matrix.copy(mesh.matrix);
      const read = (p, i) => p.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(matrix);
      for (let i = 0; i < (index?.count ?? position.count); i += 3) {
        read(a, i);
        read(b, i + 1);
        read(c, i + 2);
        const ux = b.x - a.x, uz = b.z - a.z;
        const vx = c.x - a.x, vz = c.z - a.z;
        const det = ux * vz - uz * vx;
        if (Math.abs(det) < 1e-9) continue;
        const left = Math.max(-radius, Math.floor(Math.min(a.x, b.x, c.x)));
        const top = Math.max(-radius, Math.floor(Math.min(a.z, b.z, c.z)));
        const right = Math.min(radius, Math.ceil(Math.max(a.x, b.x, c.x)));
        const bottom = Math.min(radius, Math.ceil(Math.max(a.z, b.z, c.z)));
        for (let z = top; z < bottom; z++) for (let x = left; x < right; x++) {
          const dx = x + 0.5 - a.x, dz = z + 0.5 - a.z;
          const u = (dx * vz - dz * vx) / det;
          const v = (dz * ux - dx * uz) / det;
          if (u >= 0 && v >= 0 && u + v <= 1) mask[(z + radius) * size + x + radius] = 1;
        }
      }
    }
  }
  return {
    areaM2: mask.reduce((sum, value) => sum + value, 0),
    covers(x, z) {
      return x >= -radius && x < radius && z >= -radius && z < radius
        && Boolean(mask[(Math.floor(z) + radius) * size + Math.floor(x) + radius]);
    },
  };
}

export function roadOverlap(features, mask) {
  const result = {};
  for (const feature of features) {
    if (feature.kind !== 'road' || feature.area) continue;
    const group = /^(trunk|tertiary)(_link)?$/.test(feature.highway) ? 'major'
      : feature.highway === 'service' ? 'service' : 'other';
    const totals = result[group] ??= { lengthM: 0, coveredM: 0 };
    for (const line of feature.parts) for (let i = 1; i < line.length; i++) {
      const [x, z] = line[i - 1];
      const dx = line[i][0] - x, dz = line[i][1] - z;
      const length = Math.hypot(dx, dz);
      const count = Math.ceil(length);
      totals.lengthM += length;
      for (let j = 0; j < count; j++) {
        const f = (j + 0.5) / count;
        if (mask.covers(x + dx * f, z + dz * f)) totals.coveredM += length / count;
      }
    }
  }
  return result;
}

// Run from a settled Incheon view on the local Vite server. Do not interpret
// unloaded scenery as absent roads or a zero-area tree layer.
export async function measureIncheonGround(sim) {
  const planting = sim.incheonAirport?.group.getObjectByName('incheon-planting');
  const layer = sim.geographicRoadLayer;
  if (sim.activeAirport !== 'incheon' || !planting?.count || !layer?.tiles.size) {
    throw new Error('Incheon planting and streamed roads are required');
  }
  const response = await fetch(import.meta.env.BASE_URL + 'scenery/incheon/patch.json');
  if (!response.ok) throw new Error('Missing Incheon reference patch');
  const { halfSizeMeters, features } = await response.json();
  const streamed = groundMask(layer.tiles.values(), halfSizeMeters);
  const service = sim.incheonAirport.group.getObjectByName('incheon-service-roads');
  const roads = groundMask([...layer.tiles.values(), service], halfSizeMeters);
  const trees = groundMask([planting], halfSizeMeters);
  if (!streamed.areaM2 || !service || !trees.areaM2) throw new Error('Empty survey layer');
  return { patchM2: (2 * halfSizeMeters) ** 2, planted: planting.count,
    treeM2: trees.areaM2, roadM2: roads.areaM2, streamedM2: streamed.areaM2,
    streamed: roadOverlap(features, streamed), roads: roadOverlap(features, roads) };
}
