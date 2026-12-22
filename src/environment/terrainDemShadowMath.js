import * as THREE from 'three';

/**
 * Build a `size × size` HalfFloat (R16F) elevation atlas from active z11 tile
 * rasters. Pure math, safe to run in a Web Worker.
 */
export function computeDemShadowHalfData(entries, originX, originZ, span, size) {
  const halfData = new Uint16Array(size * size);
  const step = span / (size - 1);
  const toHalf = THREE.DataUtils.toHalfFloat;

  let lastEntry = null;
  for (let row = 0; row < size; row++) {
    const wz = originZ + row * step;
    const rowOffset = row * size;
    for (let col = 0; col < size; col++) {
      const wx = originX + col * step;
      let owner = lastEntry;
      if (
        !owner
        || wx < owner.bounds[0]
        || wx > owner.bounds[2]
        || wz < owner.bounds[1]
        || wz > owner.bounds[3]
      ) {
        owner = null;
        for (let i = 0; i < entries.length; i++) {
          const candidate = entries[i];
          const b = candidate.bounds;
          if (wx >= b[0] && wx <= b[2] && wz >= b[1] && wz <= b[3]) {
            owner = candidate;
            lastEntry = candidate;
            break;
          }
        }
      }
      let h = 0;
      if (owner) {
        const [w, n, e, s] = owner.bounds;
        const u = Math.max(0, Math.min(1, (wx - w) / Math.max(1e-6, e - w)));
        const v = Math.max(0, Math.min(1, (wz - n) / Math.max(1e-6, s - n)));
        const sx = Math.min(255, Math.max(0, Math.round(u * 255)));
        const sy = Math.min(255, Math.max(0, Math.round(v * 255)));
        h = owner.raster[sy * 256 + sx];
        if (!Number.isFinite(h)) h = 0;
        else if (h < -450) h = -450;
        else if (h > 9200) h = 9200;
      }
      halfData[rowOffset + col] = toHalf(h);
    }
  }
  return halfData;
}
