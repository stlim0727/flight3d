import * as THREE from 'three';

export const SHORE_FIELD_SIZE = 256;
export const SHORE_MAX_DIST_M = 1200;
export const SHORE_RECENTER_M = 6000;
export const SHORE_IMAGERY_PX = 512;
const IMAGERY_REFRESH_MS = 2500;

/** Shared uniforms published by OpenWorldTerrain and consumed by WaterOcean. */
export const shoreDistanceUniforms = {
  uShoreFieldTex: { value: null },
  // (originX, originZ, invSpan, enabled)
  uShoreFieldBounds: { value: new THREE.Vector4(0, 0, 0, 0) },
  // Satellite colour over the same window, for reef / shoal tinting.
  uShoreImageryTex: { value: null },
  uShoreImageryEnabled: { value: 0 },
};

/**
 * 2-pass chamfer distance transform over a binary water mask (1 = water, 0 = land).
 * Produces shore distance in metres, capped at maxDistM, encoded as 0..255.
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

/**
 * Rolling GPU shore distance field built from active z11 Overture water masks.
 * Feeds Beer's law shallow water transmission and shore breaker foam in WaterOcean.
 */
export class ShoreDistanceAtlas {
  constructor(size = SHORE_FIELD_SIZE, maxDistM = SHORE_MAX_DIST_M) {
    this.size = size;
    this.maxDistM = maxDistM;
    this.mask = new Uint8Array(size * size);
    this.data = new Uint8Array(size * size);
    this.texture = new THREE.DataTexture(
      this.data,
      size,
      size,
      THREE.RedFormat,
      THREE.UnsignedByteType,
    );
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.needsUpdate = true;

    this.centerX = Number.NaN;
    this.centerZ = Number.NaN;
    this.originX = 0;
    this.originZ = 0;
    this.span = 0;
    this.dirty = true;
    this.imageryCanvas = null;
    this.imageryTexture = null;
    this.imageryCount = 0;
    this.imageryCheckAt = 0;
  }

  /** Satellite tiles arrive after the DEM and water; repaint when more have loaded. */
  imageryChanged(tiles, now = 0) {
    if (typeof document === 'undefined' || !tiles || now < this.imageryCheckAt) return false;
    this.imageryCheckAt = now + IMAGERY_REFRESH_MS;
    let count = 0;
    for (const entry of tiles.values()) {
      if (entry?.water && entry?.bounds && entry?.baseMap?.image && !entry.baseFromParent) count++;
    }
    return count !== this.imageryCount;
  }

  paintImagery(entries, originX, originZ, span) {
    if (typeof document === 'undefined') return;
    const px = SHORE_IMAGERY_PX;
    if (!this.imageryCanvas) {
      this.imageryCanvas = document.createElement('canvas');
      this.imageryCanvas.width = px;
      this.imageryCanvas.height = px;
    }
    const ctx = this.imageryCanvas.getContext?.('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, px, px);
    let count = 0;
    for (const entry of entries) {
      const image = entry.baseMap?.image;
      if (!image || entry.baseFromParent) continue;
      const [w, n, e, s] = entry.bounds;
      try {
        ctx.drawImage(image,
          (w - originX) / span * px, (n - originZ) / span * px,
          (e - w) / span * px + 1, (s - n) / span * px + 1);
        count++;
      } catch {
        // A tile whose image was released mid-frame is repainted on the next refresh.
      }
    }
    this.imageryCount = count;
    if (!this.imageryTexture) {
      this.imageryTexture = new THREE.CanvasTexture(this.imageryCanvas);
      this.imageryTexture.flipY = false;
      this.imageryTexture.colorSpace = THREE.SRGBColorSpace;
      this.imageryTexture.wrapS = this.imageryTexture.wrapT = THREE.ClampToEdgeWrapping;
    }
    this.imageryTexture.needsUpdate = true;
    shoreDistanceUniforms.uShoreImageryTex.value = this.imageryTexture;
    shoreDistanceUniforms.uShoreImageryEnabled.value = count > 0 ? 1 : 0;
  }

  markDirty() {
    this.dirty = true;
  }

  needsRebuild(centerX, centerZ) {
    if (this.dirty) return true;
    if (!Number.isFinite(this.centerX) || !Number.isFinite(this.centerZ)) return true;
    const dx = centerX - this.centerX;
    const dz = centerZ - this.centerZ;
    return dx * dx + dz * dz > SHORE_RECENTER_M * SHORE_RECENTER_M;
  }

  /** Repaint only the shore imagery canvas without re-running the water-mask Chamfer transform. */
  refreshImagery(tiles) {
    if (!tiles || !(this.span > 0)) return false;
    const entries = [];
    for (const entry of tiles.values()) {
      if (entry?.water && entry?.bounds) entries.push(entry);
    }
    if (!entries.length) return false;
    this.paintImagery(entries, this.originX, this.originZ, this.span);
    return true;
  }

  rebuild(tiles, centerX, centerZ) {
    if (!tiles || tiles.size === 0) {
      shoreDistanceUniforms.uShoreFieldBounds.value.set(0, 0, 0, 0);
      shoreDistanceUniforms.uShoreFieldTex.value = null;
      this.dirty = false;
      return false;
    }

    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    const entries = [];
    for (const entry of tiles.values()) {
      if (!entry?.water || !entry?.bounds) continue;
      const [w, n, e, s] = entry.bounds;
      if (w < minX) minX = w;
      if (n < minZ) minZ = n;
      if (e > maxX) maxX = e;
      if (s > maxZ) maxZ = s;
      entries.push(entry);
    }
    if (entries.length === 0) {
      shoreDistanceUniforms.uShoreFieldBounds.value.set(0, 0, 0, 0);
      shoreDistanceUniforms.uShoreFieldTex.value = null;
      this.dirty = false;
      return false;
    }

    const span = Math.max(36000, Math.min(96000, Math.max(maxX - minX, maxZ - minZ)));
    const originX = centerX - span * 0.5;
    const originZ = centerZ - span * 0.5;
    const size = this.size;
    const cellMeters = span / (size - 1);
    const mask = this.mask;
    mask.fill(0);

    let lastEntry = null;
    for (let row = 0; row < size; row++) {
      const wz = originZ + row * cellMeters;
      const rowOffset = row * size;
      for (let col = 0; col < size; col++) {
        const wx = originX + col * cellMeters;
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
        if (!owner) continue;
        const [w, n, e, s] = owner.bounds;
        const u = Math.max(0, Math.min(1, (wx - w) / Math.max(1e-6, e - w)));
        const v = Math.max(0, Math.min(1, (wz - n) / Math.max(1e-6, s - n)));
        const sx = Math.min(255, Math.max(0, Math.round(u * 255)));
        const sy = Math.min(255, Math.max(0, Math.round(v * 255)));
        // Overture water masks are RGBA Uint8Array with alpha >= 128 indicating wet.
        const alpha = owner.water[(sy * 256 + sx) * 4 + 3] ?? 0;
        mask[rowOffset + col] = alpha >= 128 ? 1 : 0;
      }
    }

    const encoded = computeChamferShoreDistance(mask, size, cellMeters, this.maxDistM);
    this.data.set(encoded);
    this.texture.needsUpdate = true;
    this.centerX = centerX;
    this.centerZ = centerZ;
    this.originX = originX;
    this.originZ = originZ;
    this.span = span;
    this.dirty = false;
    shoreDistanceUniforms.uShoreFieldTex.value = this.texture;
    shoreDistanceUniforms.uShoreFieldBounds.value.set(originX, originZ, 1 / span, 1);
    this.paintImagery(entries, originX, originZ, span);
    return true;
  }

  dispose() {
    if (shoreDistanceUniforms.uShoreFieldTex.value === this.texture) {
      shoreDistanceUniforms.uShoreFieldTex.value = null;
      shoreDistanceUniforms.uShoreFieldBounds.value.set(0, 0, 0, 0);
      shoreDistanceUniforms.uShoreImageryTex.value = null;
      shoreDistanceUniforms.uShoreImageryEnabled.value = 0;
    }
    this.imageryTexture?.dispose();
    this.texture.dispose();
  }
}
