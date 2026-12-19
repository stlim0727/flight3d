import * as THREE from 'three';

export const DEM_SHADOW_SIZE = 512;
export const DEM_SHADOW_RECENTER_M = 6000;
export const DEM_SHADOW_PROBES_M = Object.freeze([125, 260, 510, 950, 1600, 2600, 4100, 6400]);

/**
 * Rolling single-channel HalfFloat (R16F) elevation atlas built from active
 * z11 tile rasters for GPU 8-tap raymarched terrain self-shadowing (tailfin parity).
 * Kept strictly off the worker geometry path so tile streaming remains non-blocking.
 */
export class TerrainDemShadowAtlas {
  constructor(size = DEM_SHADOW_SIZE) {
    this.size = size;
    this.halfData = new Uint16Array(size * size);
    this.texture = new THREE.DataTexture(
      this.halfData,
      size,
      size,
      THREE.RedFormat,
      THREE.HalfFloatType,
    );
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.needsUpdate = true;

    this.originX = 0;
    this.originZ = 0;
    this.span = 0;
    this.centerX = Number.NaN;
    this.centerZ = Number.NaN;
    this.dirty = true;

    this.uniforms = {
      uDemShadowTex: { value: this.texture },
      // (originX, originZ, invSpan, enabled)
      uDemShadowBounds: { value: new THREE.Vector4(0, 0, 0, 0) },
    };
  }

  markDirty() {
    this.dirty = true;
  }

  needsRebuild(centerX, centerZ) {
    if (this.dirty) return true;
    if (!Number.isFinite(this.centerX) || !Number.isFinite(this.centerZ)) return true;
    const dx = centerX - this.centerX;
    const dz = centerZ - this.centerZ;
    return dx * dx + dz * dz > DEM_SHADOW_RECENTER_M * DEM_SHADOW_RECENTER_M;
  }

  rebuild(tiles, centerX, centerZ) {
    if (!tiles || tiles.size === 0) {
      this.uniforms.uDemShadowBounds.value.set(0, 0, 0, 0);
      this.dirty = false;
      return false;
    }

    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    const entries = [];
    for (const entry of tiles.values()) {
      if (!entry?.raster || !entry?.bounds) continue;
      const [w, n, e, s] = entry.bounds;
      if (w < minX) minX = w;
      if (n < minZ) minZ = n;
      if (e > maxX) maxX = e;
      if (s > maxZ) maxZ = s;
      entries.push(entry);
    }
    if (entries.length === 0) {
      this.uniforms.uDemShadowBounds.value.set(0, 0, 0, 0);
      this.dirty = false;
      return false;
    }

    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;
    const span = Math.max(40000, Math.min(120000, Math.max(spanX, spanZ)));
    const originX = centerX - span * 0.5;
    const originZ = centerZ - span * 0.5;
    const size = this.size;
    const invSpan = 1 / span;
    const step = span / (size - 1);
    const halfData = this.halfData;
    const toHalf = THREE.DataUtils.toHalfFloat;

    // Fast tile-raster fill: sample each texel from its owning z11 tile.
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

    this.originX = originX;
    this.originZ = originZ;
    this.span = span;
    this.centerX = centerX;
    this.centerZ = centerZ;
    this.dirty = false;
    this.texture.needsUpdate = true;
    this.uniforms.uDemShadowBounds.value.set(originX, originZ, invSpan, 1);
    return true;
  }

  dispose() {
    this.texture.dispose();
    this.uniforms.uDemShadowBounds.value.set(0, 0, 0, 0);
  }
}

export const TERRAIN_DEM_SHADOW_GLSL = /* glsl */`
  uniform sampler2D uDemShadowTex;
  uniform vec4 uDemShadowBounds;

  float sampleTerrainDemSun(vec2 worldXZ, vec3 sunDir) {
    if (uDemShadowBounds.w <= 0.0 || sunDir.y <= 0.01) return 1.0;
    vec2 rawUv = (worldXZ - uDemShadowBounds.xy) * uDemShadowBounds.z;
    vec2 edge = abs(rawUv - 0.5) * 2.0;
    float edgeDist = max(edge.x, edge.y);
    if (edgeDist >= 0.98) return 1.0;
    float edgeWeight = 1.0 - smoothstep(0.72, 0.98, edgeDist);
    vec2 uv = rawUv * (${DEM_SHADOW_SIZE - 1}.0 / ${DEM_SHADOW_SIZE}.0) + (0.5 / ${DEM_SHADOW_SIZE}.0);
    float receiver = max(textureLod(uDemShadowTex, uv, 0.0).r, 0.0) + 5.0;
    vec2 stepDir = sunDir.xz * uDemShadowBounds.z;
    float horizon = -1.0;
    const float probes[8] = float[8](125.0, 260.0, 510.0, 950.0, 1600.0, 2600.0, 4100.0, 6400.0);
    for (int i = 0; i < 8; ++i) {
      float d = probes[i];
      float elev = textureLod(uDemShadowTex, uv + stepDir * d, 0.0).r;
      horizon = max(horizon, (elev - receiver) / d);
    }
    float sunlight = smoothstep(-0.055, 0.055, sunDir.y - horizon);
    return mix(1.0, sunlight, edgeWeight * 0.8);
  }
`;

export function installTerrainDemShadow(shader, atlas) {
  if (!atlas) return shader;
  Object.assign(shader.uniforms, atlas.uniforms);
  shader.fragmentShader = TERRAIN_DEM_SHADOW_GLSL + shader.fragmentShader;
  return shader;
}
