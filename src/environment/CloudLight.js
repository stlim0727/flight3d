import * as THREE from 'three';
import { CLOUD_DENSITY_SIZE } from './cloudDensityData.js';

const SIZE = 256;
const WIDTH = 48000; // metres, covers the diagonal of the fixed 32 km cloud field
const STEP = 3; // one sample per 3³ density voxels
const UP = new THREE.Vector3(0, 1, 0);
const SUN_REFRESH_COS = Math.cos(THREE.MathUtils.degToRad(0.1));

// Shared like the far shadow uniforms. The active sky publishes them before each draw.
export const cloudLightUniforms = {
  uAirSun: { value: new THREE.Vector4(0, 0, 0, 0) },
  uCloudU: { value: new THREE.Vector3() },
  uCloudV: { value: new THREE.Vector3() },
  uCloudOpacity: { value: null },
  uShaftStrength: { value: 0 },
  uCloudFloor: { value: 0 },
};

// Integrate the actual density volumes along sunlight. Each sample contributes
// extinction * density * world volume / projected texel area to optical depth.
// Bilinear splats keep the result continuous as the light direction changes.
export function projectCloudDepth(layer, u, v, depth) {
  const { data, width: n } = layer.densityTexture.image;
  const pixel = WIDTH / SIZE;
  const p = new THREE.Vector3();
  depth.fill(0);
  layer.updateWorldMatrix(true, true);
  for (const cloud of layer.clouds) {
    if (!cloud.visible) continue;
    const variant = cloud.material.uniforms.cloudVariant.value;
    const offset = (variant * (n + 2) + 1) * n * n;
    const volume = Math.abs(cloud.matrixWorld.determinant()) * (STEP / (n - 1)) ** 3;
    const scale = 0.012 * volume / (255 * pixel * pixel);
    for (let z = 1; z < n; z += STEP) for (let y = 1; y < n; y += STEP) {
      for (let x = 1; x < n; x += STEP) {
        const density = data[offset + (z * n + y) * n + x];
        if (!density) continue;
        p.set(x, y, z).divideScalar(n - 1).subScalar(0.5).applyMatrix4(cloud.matrixWorld);
        const a = SIZE * (0.5 + p.dot(u)) - 0.5;
        const b = SIZE * (0.5 + p.dot(v)) - 0.5;
        const i = Math.floor(a), j = Math.floor(b);
        // Leave the clamped border clear for flights outside the cloud field.
        if (i < 1 || j < 1 || i + 2 >= SIZE || j + 2 >= SIZE) continue;
        const f = a - i, g = b - j, k = j * SIZE + i;
        const mass = density * scale;
        depth[k] += mass * (1 - f) * (1 - g);
        depth[k + 1] += mass * f * (1 - g);
        depth[k + SIZE] += mass * (1 - f) * g;
        depth[k + SIZE + 1] += mass * f * g;
      }
    }
  }
}

export class CloudLight {
  constructor() {
    this.sun = new THREE.Vector3();
  }

  update(layer, sun, quality, attenuation) {
    const uniforms = cloudLightUniforms;
    const daylight = THREE.MathUtils.smoothstep(sun.y, 0.015, 0.13) * attenuation;
    const haze = quality === 'high' || quality === 'balanced';
    uniforms.uAirSun.value.set(sun.x, sun.y, sun.z, haze ? daylight : 0);
    uniforms.uShaftStrength.value = 0;
    uniforms.uCloudOpacity.value = null;
    if (quality !== 'high') {
      this.dispose();
      return;
    }
    if (!daylight || !layer.visible || !layer.parent.visible ||
        layer.densityTexture.image.width !== CLOUD_DENSITY_SIZE) return;

    if (!this.texture || this.sun.dot(sun) < SUN_REFRESH_COS || this.offset !== layer.parent.position.y) {
      if (!this.texture) {
        this.depth = new Float32Array(SIZE * SIZE);
        this.texture = new THREE.DataTexture(new Uint8Array(SIZE * SIZE), SIZE, SIZE, THREE.RedFormat);
        this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
        this.u = new THREE.Vector3();
        this.v = new THREE.Vector3();
      }
      this.sun.copy(sun);
      this.offset = layer.parent.position.y;
      this.u.crossVectors(UP, sun);
      if (this.u.lengthSq() < 1e-8) this.u.set(1, 0, 0);
      this.u.normalize().divideScalar(WIDTH);
      this.v.crossVectors(sun, this.u);
      projectCloudDepth(layer, this.u, this.v, this.depth);
      const pixels = this.texture.image.data;
      for (let i = 0; i < pixels.length; i++) pixels[i] = Math.round(255 * (1 - Math.exp(-this.depth[i])));
      this.texture.needsUpdate = true;
    }
    uniforms.uCloudU.value.copy(this.u);
    uniforms.uCloudV.value.copy(this.v);
    uniforms.uCloudOpacity.value = this.texture;
    uniforms.uCloudFloor.value = this.offset + 1800;
    uniforms.uShaftStrength.value = daylight;
  }

  dispose() {
    this.texture?.dispose();
    this.texture = this.depth = null;
  }
}

// Applied in output space alongside height fog. Surface distance terminates the
// integral. A single light-plane map is only valid below the cloud deck.
export const CLOUD_LIGHT_GLSL = /* glsl */`
  uniform vec4 uAirSun;
  uniform vec3 uCloudU, uCloudV;
  uniform sampler2D uCloudOpacity;
  uniform float uShaftStrength, uCloudFloor;

  float cloudSunTransmittance(vec3 worldPos) {
    if (uShaftStrength <= 0.0 || worldPos.y >= uCloudFloor) return 1.0;
    vec2 cloudUv = vec2(dot(worldPos, uCloudU), dot(worldPos, uCloudV)) + 0.5;
    float opacity = textureLod(uCloudOpacity, cloudUv, 0.0).r;
    return clamp(1.0 - opacity, 0.24, 1.0);
  }

  vec3 airLight(vec3 ray, float distanceM, float haze) {
    if (uAirSun.w <= 0.0 || distanceM < 1.0) return vec3(0.0);
    float mu = max(0.0, dot(ray, uAirSun.xyz));
    float forward = mu * mu * mu * mu;
    vec3 tint = vec3(0.055, 0.019, -0.023) * forward * haze * uAirSun.w;
    float strength = uShaftStrength * forward
      * (1.0 - smoothstep(uCloudFloor - 700.0, uCloudFloor, cameraPosition.y));
    strength *= smoothstep(250.0, 1800.0, distanceM);
    if (strength < 0.001) return tint;
    float reach = min(distanceM, 12000.0);
    reach = min(reach, max(0.0, uCloudFloor - cameraPosition.y) / max(ray.y, 0.001));
    vec2 start = vec2(dot(cameraPosition, uCloudU), dot(cameraPosition, uCloudV)) + 0.5;
    vec2 stepUV = vec2(dot(ray, uCloudU), dot(ray, uCloudV)) * reach / 10.0;
    float blocked = 0.0;
    for (int i = 0; i < 10; ++i) {
      blocked += textureLod(uCloudOpacity, start + (float(i) + 0.5) * stepUV, 0.0).r;
    }
    // Attenuate the existing bright solar haze; gaps retain its full radiance.
    return tint - vec3(0.19, 0.16, 0.115) * strength * blocked * 0.1
      * (1.0 - exp(-reach / 6000.0));
  }
`;

export function addTerrainAirLight(shader) {
  Object.assign(shader.uniforms, cloudLightUniforms);
  shader.fragmentShader = CLOUD_LIGHT_GLSL + shader.fragmentShader.replace('#include <fog_fragment>', `
    #include <fog_fragment>
    #if defined(FLIGHT_HEIGHT_FOG) && defined(FOG_EXP2)
      float airDistance = length(vFogOffset);
      gl_FragColor.rgb += airLight(vFogOffset / max(airDistance, 1.0), airDistance, fogFactor);
    #endif
  `);
}
