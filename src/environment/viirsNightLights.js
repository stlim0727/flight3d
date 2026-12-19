import * as THREE from 'three';
import { localToWgs84, tileToWgs84, wgs84ToTile } from '../geospatial/TileCoordinateSystem.js';

export const VIIRS_ZOOM = 8;
export const VIIRS_TILE_PX = 256;
export const VIIRS_MOSAIC_PX = VIIRS_TILE_PX * 3;
export const VIIRS_LOAD_SUN_THRESHOLD = 0.064;
export const VIIRS_URL_TEMPLATE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Night_Lights/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png';

export const VIIRS_NIGHT_LIGHTS_GLSL = /* glsl */`
  uniform sampler2D uViirsNightTex;
  uniform vec4 uViirsNightBounds;

  vec3 sampleViirsNightEmission(vec2 worldXZ, vec3 sunDir, float dryMask, float satLuma) {
    if (uViirsNightBounds.w <= 0.0 || sunDir.y >= 0.025) return vec3(0.0);
    float dusk = 1.0 - smoothstep(-0.125, 0.025, sunDir.y);
    vec2 uv = (worldXZ - uViirsNightBounds.xy) * uViirsNightBounds.z;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec3(0.0);
    float radiance = texture2D(uViirsNightTex, uv).a;
    if (radiance < 0.01) return vec3(0.0);
    // Modulate city radiance by local imagery structure so parks/water stay dark.
    float developed = 0.25 + 0.75 * smoothstep(0.03, 0.26, satLuma);
    float strength = radiance * dusk * dryMask * developed;
    float warmth = fract(sin(dot(floor(worldXZ * 0.025), vec2(12.9898, 78.233))) * 43758.5453);
    vec3 lampColor = mix(vec3(1.0, 0.42, 0.11), vec3(1.0, 0.78, 0.54), warmth);
    return lampColor * strength * 0.95;
  }
`;

/** Shared with WaterOcean so the sea can mirror city lights at night. */
export const viirsNightUniforms = {
  uViirsNightTex: { value: null },
  // (originX, originZ, invSpan, enabled)
  uViirsNightBounds: { value: new THREE.Vector4(0, 0, 0, 0) },
};

export function viirsTileUrl(x, y, z = VIIRS_ZOOM) {
  return VIIRS_URL_TEMPLATE
    .replace('{z}', String(z))
    .replace('{y}', String(y))
    .replace('{x}', String(x));
}

/**
 * Lazy 3×3 NASA GIBS VIIRS Night Lights mosaic for dusk/night city background glow.
 * Complements flight3d's Overture 3D building windows and road street lamps.
 */
export class ViirsNightLights {
  constructor(origin, project) {
    this.origin = origin;
    this.project = project;
    this.centerKey = '';
    this.loading = false;
    this.canvas = null;
    this.texture = null;
    this.disposed = false;
    this.uniforms = viirsNightUniforms;
  }

  update(position, sunY = 1) {
    if (this.disposed || sunY >= VIIRS_LOAD_SUN_THRESHOLD) return;
    if (typeof document === 'undefined' || typeof Image === 'undefined') return;
    if (!this.origin || !this.project) return;
    const { latitude, longitude } = localToWgs84(position.x, position.z, this.origin);
    const center = wgs84ToTile(latitude, longitude, VIIRS_ZOOM);
    const key = `${center.x}/${center.y}`;
    if (key === this.centerKey || this.loading) return;
    this.centerKey = key;
    void this.loadMosaic(center.x, center.y);
  }

  async loadMosaic(cx, cy) {
    this.loading = true;
    try {
      const limit = 2 ** VIIRS_ZOOM;
      const canvas = this.canvas ?? document.createElement('canvas');
      canvas.width = VIIRS_MOSAIC_PX;
      canvas.height = VIIRS_MOSAIC_PX;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, VIIRS_MOSAIC_PX, VIIRS_MOSAIC_PX);

      const tasks = [];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const tx = (cx + dx + limit) % limit;
          const ty = cy + dy;
          if (ty < 0 || ty >= limit) continue;
          const url = viirsTileUrl(tx, ty, VIIRS_ZOOM);
          tasks.push(
            new Promise(resolve => {
              const img = new Image();
              img.crossOrigin = 'anonymous';
              img.onload = () => {
                if (!this.disposed) {
                  ctx.drawImage(img, (dx + 1) * VIIRS_TILE_PX, (dy + 1) * VIIRS_TILE_PX, VIIRS_TILE_PX, VIIRS_TILE_PX);
                }
                resolve();
              };
              img.onerror = () => resolve();
              img.src = url;
            }),
          );
        }
      }
      await Promise.all(tasks);
      if (this.disposed) return;

      const nw = tileToWgs84(cx - 1, cy - 1, VIIRS_ZOOM);
      const se = tileToWgs84(cx + 2, cy + 2, VIIRS_ZOOM);
      const [originX, originZ] = this.project(nw.latitude, nw.longitude);
      const [endX, endZ] = this.project(se.latitude, se.longitude);
      const span = Math.max(1, Math.max(endX - originX, endZ - originZ));

      this.canvas = canvas;
      if (!this.texture) {
        this.texture = new THREE.CanvasTexture(canvas);
        this.texture.minFilter = THREE.LinearFilter;
        this.texture.magFilter = THREE.LinearFilter;
        this.texture.generateMipmaps = false;
        this.texture.wrapS = THREE.ClampToEdgeWrapping;
        this.texture.wrapT = THREE.ClampToEdgeWrapping;
      }
      this.texture.needsUpdate = true;
      this.uniforms.uViirsNightTex.value = this.texture;
      this.uniforms.uViirsNightBounds.value.set(originX, originZ, 1 / span, 1);
    } finally {
      this.loading = false;
    }
  }

  dispose() {
    this.disposed = true;
    this.texture?.dispose();
    this.texture = null;
    this.canvas = null;
    this.uniforms.uViirsNightTex.value = null;
    this.uniforms.uViirsNightBounds.value.set(0, 0, 0, 0);
  }
}

export function installViirsNightLights(shader, viirs) {
  if (!viirs) return shader;
  Object.assign(shader.uniforms, viirs.uniforms);
  shader.fragmentShader = VIIRS_NIGHT_LIGHTS_GLSL + shader.fragmentShader;
  return shader;
}
