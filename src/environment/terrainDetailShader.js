import * as THREE from 'three';
import { generateGroundDetailBuffer } from './terrainTextureData.js';
import { applyLogDepthOffset } from './RunwayMarkings.js';

/**
 * Ground grain for streamed terrain (#1318, stage 1 of #1298).
 *
 * The satellite tile stays the colour of the ground; a small repeating grain
 * texture only brightens and darkens it. Placement and fading follow three rules:
 *
 * - The grain is laid in terrain metres, not tile UVs, so it runs on across tile,
 *   imagery-level and anchor/streamed boundaries. The vertex shader subtracts a
 *   lattice-aligned anchor near the camera to keep the numbers small for float32;
 *   because the anchor only moves by whole pattern periods, the pattern never jumps.
 * - Repetition is hidden by hex-tiling (Mikkelsen, "Practical Real-Time
 *   Hex-Tiling", JCGT 2022): every hexagon shows the texture under its own random
 *   rotation and offset, and three hexagons are blended across each border with
 *   weights sharpened by the grain's own height. `performance` takes one rotated
 *   sample instead; `ultraLow` has no grain.
 * - The grain fades in only where one satellite texel covers more than a screen
 *   pixel, i.e. where the imagery itself has run out of detail.
 */

export const TERRAIN_DETAIL_REPEAT_M = 16;
/** Hex lattice cells per anchor period; a power of two so ids wrap with `&`. */
export const TERRAIN_DETAIL_HEX_PERIOD = 32;
/** Repeats per anchor period for the single sample; 5 keeps ROT * period integral. */
export const TERRAIN_DETAIL_GRID_PERIOD = 5;
export const TERRAIN_DETAIL_STRENGTH = 0.22;

const HEX_SCALE = 2 * Math.sqrt(3);
// Skewed-grid constants exactly as the shader spells them.
const SKEW_X = 0.57735027;
const SKEW_Y = 1.15470054;

const glslFloat = value => {
  const text = String(value);
  return text.includes('.') || text.includes('e') ? text : `${text}.0`;
};

let groundDetailTexture = null;

/** Shared, lazily generated 256 px grain texture (linear, mipmapped, repeating). */
export function getGroundDetailTexture() {
  if (groundDetailTexture) return groundDetailTexture;
  const { data, width, height } = generateGroundDetailBuffer(256);
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.NoColorSpace;
  // Trilinear only: three anisotropic taps per pixel cost about 3 ms of GPU time
  // on the #1317 views (Arc 140V) and only sharpen grain at grazing angles.
  texture.anisotropy = 1;
  texture.needsUpdate = true;
  groundDetailTexture = texture;
  return texture;
}

/** One uniform set shared by every streamed tile material of an OpenWorldTerrain. */
export function createTerrainDetailUniforms() {
  return {
    terrainGroundDetail: { value: getGroundDetailTexture() },
    terrainDetailAnchor: { value: new THREE.Vector2() },
    terrainDetailStrength: { value: TERRAIN_DETAIL_STRENGTH },
  };
}

/**
 * Anchor, in pattern repeats, for an eye at terrain-local (x, z) metres. The
 * result is a whole number of anchor periods of the lattice the quality samples,
 * so subtracting it shifts cell ids by multiples of the hash period and the
 * texture by whole repeats: the pattern on the ground is unchanged.
 */
export function terrainDetailAnchor(x, z, quality, out = new THREE.Vector2()) {
  const sx = x / TERRAIN_DETAIL_REPEAT_M;
  const sz = z / TERRAIN_DETAIL_REPEAT_M;
  if (quality === 'performance') {
    const period = TERRAIN_DETAIL_GRID_PERIOD;
    return out.set(Math.floor(sx / period) * period, Math.floor(sz / period) * period);
  }
  const period = TERRAIN_DETAIL_HEX_PERIOD;
  const gx = sx * HEX_SCALE;
  const gy = sz * HEX_SCALE;
  const a = Math.floor(gx / period) * period;
  const b = Math.floor((-SKEW_X * gx + SKEW_Y * gy) / period) * period;
  return out.set(a / HEX_SCALE, (b + SKEW_X * a) / SKEW_Y / HEX_SCALE);
}

const OFF = '(defined(QUALITY_ULTRALOW) && QUALITY_ULTRALOW == 1)';

const vertexHeader = `
  #if !${OFF}
    uniform vec2 terrainDetailAnchor;
    varying vec2 vTerrainDetailSt;
  #endif
`;

const vertexBody = `
  #if !${OFF}
    vTerrainDetailSt = position.xz * ${glslFloat(1 / TERRAIN_DETAIL_REPEAT_M)} - terrainDetailAnchor;
  #endif
`;

const fragmentHeader = `
  #if !${OFF}
    uniform sampler2D terrainGroundDetail;
    uniform float terrainDetailStrength;
    varying vec2 vTerrainDetailSt;

    uint terrainDetailPcg(uint v) {
      uint state = v * 747796405u + 2891336453u;
      uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
      return (word >> 22u) ^ word;
    }

    #if !(defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1)
      // Rotation, then offset, of one hexagon. Ids wrap at the anchor period.
      vec4 terrainDetailCell(ivec2 cell, vec2 st, vec2 dx, vec2 dy) {
        ivec2 wrapped = cell & ${TERRAIN_DETAIL_HEX_PERIOD - 1};
        uint h = terrainDetailPcg(uint(wrapped.x) + terrainDetailPcg(uint(wrapped.y)));
        vec3 r = vec3(float(h & 1023u), float((h >> 10u) & 1023u), float((h >> 20u) & 1023u)) / 1023.0;
        float angle = r.x * 6.28318531;
        float c = cos(angle);
        float s = sin(angle);
        mat2 rotation = mat2(c, s, -s, c);
        vec2 centre = vec2(float(cell.x), (float(cell.y) + ${SKEW_X} * float(cell.x)) / ${SKEW_Y})
          * ${glslFloat(1 / HEX_SCALE)};
        return textureGrad(terrainGroundDetail, rotation * (st - centre) + r.yz, rotation * dx, rotation * dy);
      }
    #endif

    // Grain in 0..1 around 0.5; dx/dy are taken in uniform control flow.
    float terrainDetailGrain(vec2 st, vec2 dx, vec2 dy) {
      #if defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1
        const mat2 rotation = mat2(0.8, 0.6, -0.6, 0.8);
        return textureGrad(terrainGroundDetail, rotation * st, rotation * dx, rotation * dy).r;
      #else
        vec2 grid = st * ${glslFloat(HEX_SCALE)};
        vec2 skewed = vec2(grid.x, -${SKEW_X} * grid.x + ${SKEW_Y} * grid.y);
        vec2 base = floor(skewed);
        vec3 t = vec3(skewed - base, 0.0);
        t.z = 1.0 - t.x - t.y;
        float upper = step(0.0, -t.z);
        float sign2 = 2.0 * upper - 1.0;
        vec3 w = vec3(-t.z * sign2, upper - t.y * sign2, upper - t.x * sign2);
        ivec2 id = ivec2(base);
        int u = int(upper);
        vec4 c1 = terrainDetailCell(id + ivec2(u, u), st, dx, dy);
        vec4 c2 = terrainDetailCell(id + ivec2(u, 1 - u), st, dx, dy);
        vec4 c3 = terrainDetailCell(id + ivec2(1 - u, u), st, dx, dy);
        // Sharpen toward the nearest hexagon and let brighter (higher) grain win.
        w = w * w * w * (vec3(c1.a, c2.a, c3.a) + 0.25);
        w /= max(dot(w, vec3(1.0)), 1e-4);
        // Blend zero-mean grain without losing its contrast at hexagon borders.
        float grain = dot(w, vec3(c1.r, c2.r, c3.r) - 0.5) / max(length(w), 1e-4);
        return clamp(0.5 + grain, 0.0, 1.0);
      #endif
    }
  #endif
`;

const fragmentBody = `
  #if !${OFF} && defined(USE_MAP)
    {
      vec2 grainDx = dFdx(vTerrainDetailSt);
      vec2 grainDy = dFdy(vTerrainDetailSt);
      // Screen pixels per satellite texel of the imagery currently shown.
      vec2 satelliteTexels = mix(vec2(textureSize(map, 0)), vec2(textureSize(terrainDetailMap, 0)), terrainDetailBlend);
      vec2 texelDx = dFdx(vMapUv) * satelliteTexels;
      vec2 texelDy = dFdy(vMapUv) * satelliteTexels;
      float pixelsPerTexel = inversesqrt(max(abs(texelDx.x * texelDy.y - texelDx.y * texelDy.x), 1e-8));
      float grainWeight = smoothstep(1.0, 4.0, pixelsPerTexel) * (1.0 - step(0.5, vTerrainWet));
      if (grainWeight > 0.0) {
        float grain = terrainDetailGrain(vTerrainDetailSt, grainDx, grainDy);
        diffuseColor.rgb *= 1.0 + terrainDetailStrength * grainWeight * (2.0 * grain - 1.0);
      }
    }
  #endif
`;

/**
 * Add the grain to a streamed-terrain shader. Needs the `terrainDetailMap`,
 * `terrainDetailBlend` and `vTerrainWet` declarations the tile material provides.
 */
export function installTerrainDetail(shader, uniforms) {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = vertexHeader + shader.vertexShader.replace(
    '#include <begin_vertex>',
    `#include <begin_vertex>
    ${vertexBody}`,
  );
  shader.fragmentShader = fragmentHeader + shader.fragmentShader.replace(
    '#include <color_fragment>',
    `#include <color_fragment>
    ${fragmentBody}`,
  );
  return shader;
}

/**
 * A local surface that renders its own copy of the triangles the streamed
 * `localMesh` draws (Lukla's anchor) is pushed slightly behind it, so the
 * streamed surface wins wherever its imagery has loaded and the anchor only
 * fills in before then. Heights, collision and shadow casting are unchanged.
 */
export function yieldToStreamedImagery(material) {
  if (!material || material.userData?.yieldsToStreamedImagery) return material;
  applyLogDepthOffset(material, -2);
  material.userData.yieldsToStreamedImagery = true;
  material.needsUpdate = true;
  return material;
}
