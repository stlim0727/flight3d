export const SHORE_MAX_DIST_M = 1200;

/**
 * Pure worker-safe 2-pass chamfer distance transform over a binary water mask
 * (1 = water, 0 = land). Produces shore distance in metres, capped at maxDistM,
 * encoded as 0..255.
 */
export function computeChamferShoreDistance(waterMask, size, cellMeters, maxDistM = SHORE_MAX_DIST_M) {
  const count = size * size;
  const dist = new Float32Array(count);
  const diag = cellMeters * Math.SQRT2;
  for (let i = 0; i < count; i++) dist[i] = waterMask[i] ? maxDistM : 0;

  // Forward pass (top-left to bottom-right)
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const i = row + x;
      let d = dist[i];
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, dist[i - 1] + cellMeters);
      if (y > 0) {
        const up = i - size;
        d = Math.min(d, dist[up] + cellMeters);
        if (x > 0) d = Math.min(d, dist[up - 1] + diag);
        if (x + 1 < size) d = Math.min(d, dist[up + 1] + diag);
      }
      dist[i] = d;
    }
  }

  // Backward pass (bottom-right to top-left)
  for (let y = size - 1; y >= 0; y--) {
    const row = y * size;
    for (let x = size - 1; x >= 0; x--) {
      const i = row + x;
      let d = dist[i];
      if (d === 0) continue;
      if (x + 1 < size) d = Math.min(d, dist[i + 1] + cellMeters);
      if (y + 1 < size) {
        const dn = i + size;
        d = Math.min(d, dist[dn] + cellMeters);
        if (x + 1 < size) d = Math.min(d, dist[dn + 1] + diag);
        if (x > 0) d = Math.min(d, dist[dn - 1] + diag);
      }
      dist[i] = d;
    }
  }

  const out = new Uint8Array(count);
  const scale = 255 / maxDistM;
  for (let i = 0; i < count; i++) {
    out[i] = Math.min(255, Math.max(0, Math.round(dist[i] * scale)));
  }
  return out;
}
