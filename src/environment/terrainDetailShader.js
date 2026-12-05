import * as THREE from 'three';
import { applyLogDepthOffset } from './RunwayMarkings.js';
import { SURFACE_GRADIENT_GLSL } from './surfaceGradientShader.js';

/**
 * Ground material layers for streamed terrain (#1319, stage 2 of #1298; stage 1
 * #1318 laid the hex-tiled grain this replaces).
 *
 * The satellite tile stays the colour of the ground. Four small scans (grass,
 * soil, rock, snow; `public/textures/terrain`) only brighten and darken it and
 * tilt its normal, so the ground shows what it is made of where the imagery has
 * run out of texels.
 *
 * - Layer weights are smooth functions of continuous inputs: the satellite colour
 *   (vegetation from excess green), the mesh normal and the altitude (bare ground
 *   is rock where it is steep or above the vegetation limit), and the altitude
 *   together with the satellite brightness (snow).
 * - Each pixel samples only its two strongest layers. Both weights are reduced
 *   by the third strongest, so a layer that changes rank enters at zero weight.
 *   The two are then blended by their own heights, so grass fills the hollows
 *   between rocks rather than fading across them.
 * - Placement follows stage 1: terrain metres with a lattice-aligned anchor.
 * - How much is sampled is the preset's `terrainMaterialDetail` (#1320, stage 3),
 *   compiled in through the `TERRAIN_MATERIAL_DETAIL` define:
 *   - `hex` (`high`): hex tiling (Mikkelsen, JCGT 2022), three taps per layer,
 *     normals, and rock on steep ground adds two side projections (triplanar)
 *     with no rotation, so its strata stay level;
 *   - `pair` (`balanced`): two taps per layer under fixed rotations, mixed by a
 *     smooth noise, and normals;
 *   - `single` (`performance`): one tap per layer under a fixed rotation, no
 *     normals;
 *   - `off` (`ultraLow`): nothing.
 * - Everything fades in where one satellite texel covers more than a screen
 *   pixel. The normal detail also fades out as one pixel covers more ground
 *   (0.2 → 0.8 m), so it is gone in the distance instead of aliasing.
 */

/** `terrainMaterialDetail` names (see renderQuality.js) and their define values. */
export const TERRAIN_MATERIAL_DETAIL_LEVELS = Object.freeze({ off: 0, single: 1, pair: 2, hex: 3 });

/** The `TERRAIN_MATERIAL_DETAIL` define for a `terrainMaterialDetail` name; unknown is off. */
export function terrainMaterialDetailLevel(name) {
  return Object.hasOwn(TERRAIN_MATERIAL_DETAIL_LEVELS, name) ? TERRAIN_MATERIAL_DETAIL_LEVELS[name] : 0;
}

/** Metres per lattice repeat; the hex cells are 32 / 2√3 ≈ 9.2 m across. */
export const TERRAIN_DETAIL_REPEAT_M = 32;
/** Hex lattice cells per anchor period; a power of two so ids wrap with `&`. */
export const TERRAIN_DETAIL_HEX_PERIOD = 32;
/**
 * Repeats per anchor period of the unrotated grid used by the rotated taps and
 * the side projections. With rotations whose cosine and sine are ±0.8/±0.6 and
 * layer scales of ½ and 2, every layer moves by whole texture repeats when the
 * anchor moves by 10.
 */
export const TERRAIN_DETAIL_GRID_PERIOD = 10;
/**
 * Cells of the noise that mixes the `pair` taps, per grid repeat (16 m cells).
 * Cell ids wrap at `TERRAIN_DETAIL_GRID_PERIOD` times this, so the anchor can move.
 */
export const TERRAIN_DETAIL_PAIR_CELLS = 2;
/** Overall strength of the brightness modulation. */
export const TERRAIN_DETAIL_STRENGTH = 1;
/** Overall strength of the normal detail. */
export const TERRAIN_DETAIL_RELIEF = 1;
/**
 * Ground footprint of one screen pixel, in metres, over which the normal detail
 * fades out: relief much smaller than a pixel cannot be resolved, only aliased.
 */
export const TERRAIN_DETAIL_RELIEF_FOOTPRINT_M = Object.freeze([0.2, 0.8]);

export const TERRAIN_GROUND_LAYERS = Object.freeze(['grass', 'soil', 'rock', 'snow']);
export const TERRAIN_GROUND_LAYER_SIZE = 512;
/** Metres per texture repeat; close to each scan's own size (15, 20, 50, 80 m). */
export const TERRAIN_GROUND_LAYER_REPEAT_M = Object.freeze([16, 16, 64, 64]);
/** Brightness deviation at full layer weight per unit of the stored deviation. */
export const TERRAIN_GROUND_LAYER_CONTRAST = Object.freeze([0.5, 0.4, 0.45, 0.3]);
/** Scale of each layer's normal-map slope. */
export const TERRAIN_GROUND_LAYER_RELIEF = Object.freeze([0.6, 0.6, 0.8, 0.5]);

/**
 * Layer-weight inputs, read off Lukla's streamed imagery (see terrain-detail.md):
 * - Slope is `1 - normal.y` of the terrain mesh, whose ~135–172 m cells understate
 *   local slope (0.08 ≈ 23°, 0.25 ≈ 41°). Steep ground is rock only where it is bare:
 *   the forested valley walls below Lukla are as steep as the bare ones above.
 * - Excess green is `(2g - r - b) / (r + g + b)` of the linear satellite colour;
 *   its median is ~0.2 at 2.5 km (forest, fields) and ~0 above 4 km.
 * - Snow needs the altitude and a bright pixel: linear luminance is below 0.12 on
 *   90 % of the ground under 4 km and above 0.3 on half of it over 5.5 km.
 * - Vegetation thins out toward ~5.3 km; bare ground above that limit is scree and
 *   rock however gentle the mesh slope (dark rock in shadow can read as green).
 */
export const TERRAIN_LAYER_INPUTS = Object.freeze({
  rockSlope: [0.08, 0.25],
  vegetationExcessGreen: [0.05, 0.25],
  snowAltitudeM: [4200, 5000],
  vegetationLimitM: [4600, 5300],
  snowLuminance: [0.2, 0.45],
});

const HEX_SCALE = 2 * Math.sqrt(3);
// Skewed-grid constants exactly as the shader spells them.
const SKEW_X = 0.57735027;
const SKEW_Y = 1.15470054;
const LAYER_URLS = ['ground-layers-surface.png', 'ground-layers-height.png'];

const glslFloat = value => {
  const text = String(value);
  return text.includes('.') || text.includes('e') ? text : `${text}.0`;
};
const glslVec4 = values => `vec4(${values.map(glslFloat).join(', ')})`;
const glslRange = ([low, high]) => `${glslFloat(low)}, ${glslFloat(high)}`;

/**
 * Interleave the two packed images (rows top to bottom, layers stacked
 * vertically) into one RGBA array texture: R brightness, G height, BA normal xy.
 */
export function packGroundLayerData(surface, surfaceChannels, height, heightChannels, size, layers) {
  const pixels = size * size * layers;
  const data = new Uint8Array(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    data[4 * i] = surface[i * surfaceChannels];
    data[4 * i + 1] = height[i * heightChannels];
    data[4 * i + 2] = surface[i * surfaceChannels + 1];
    data[4 * i + 3] = surface[i * surfaceChannels + 2];
  }
  return data;
}

function layerTexture(data, size) {
  const texture = new THREE.DataArrayTexture(data, size, size, TERRAIN_GROUND_LAYERS.length);
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.generateMipmaps = size > 1;
  texture.minFilter = size > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  // Trilinear only: anisotropic taps cost ~3 ms on the #1317 views (#1318).
  texture.anisotropy = 1;
  texture.needsUpdate = true;
  return texture;
}

/** Neutral layers (no brightness change, flat) shown until the scans have loaded. */
function neutralLayerTexture() {
  return layerTexture(new Uint8Array(4 * TERRAIN_GROUND_LAYERS.length).fill(128), 1);
}

async function readImagePixels(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob(), {
    colorSpaceConversion: 'none', premultiplyAlpha: 'none',
  });
  const canvas = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(bitmap.width, bitmap.height)
    : Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

const groundLayers = { value: null };
let groundLayersRequested = false;

/** Load the packed scans once; the shared uniform switches to them when ready. */
function requestGroundLayers() {
  if (groundLayersRequested) return;
  groundLayersRequested = true;
  if (typeof fetch !== 'function' || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return;
  const base = `${import.meta.env?.BASE_URL ?? '/'}textures/terrain/`;
  const size = TERRAIN_GROUND_LAYER_SIZE;
  Promise.all(LAYER_URLS.map(file => readImagePixels(base + file))).then(([surface, height]) => {
    const expected = size * size * TERRAIN_GROUND_LAYERS.length * 4;
    if (surface.length !== expected || height.length !== expected) throw new Error('Unexpected ground layer size');
    const previous = groundLayers.value;
    groundLayers.value = layerTexture(packGroundLayerData(surface, 4, height, 4, size, TERRAIN_GROUND_LAYERS.length), size);
    previous?.dispose();
  }).catch(error => {
    // Terrain keeps its imagery without the layers; a page reload retries.
    console.warn('Terrain ground layers unavailable', error);
  });
}

/** The shared ground-layer texture uniform (neutral until the scans load). */
export function getGroundLayersUniform() {
  if (!groundLayers.value) groundLayers.value = neutralLayerTexture();
  requestGroundLayers();
  return groundLayers;
}

/** One uniform set shared by every streamed tile material of an OpenWorldTerrain. */
export function createTerrainDetailUniforms() {
  return {
    terrainGroundLayers: getGroundLayersUniform(),
    // xy: hex lattice anchor; zw: grid anchor (single sample and side projections).
    terrainDetailAnchor: { value: new THREE.Vector4() },
    terrainDetailStrength: { value: TERRAIN_DETAIL_STRENGTH },
    terrainDetailRelief: { value: TERRAIN_DETAIL_RELIEF },
  };
}

/**
 * Anchor, in lattice repeats, for an eye at terrain-local (x, z) metres, on the
 * `hex` lattice or the rotated taps' `grid`. The result is a whole number of
 * anchor periods of that lattice, so subtracting it shifts cell ids by multiples
 * of the hash period and every layer by whole texture repeats: the pattern on
 * the ground is unchanged.
 */
export function terrainDetailAnchor(x, z, lattice, out = new THREE.Vector2()) {
  const sx = x / TERRAIN_DETAIL_REPEAT_M;
  const sz = z / TERRAIN_DETAIL_REPEAT_M;
  if (lattice === 'grid') {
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

const anchorHex = new THREE.Vector2();
const anchorGrid = new THREE.Vector2();

/** Both anchors at once, as the shader's `terrainDetailAnchor` (xy hex, zw grid). */
export function terrainDetailAnchors(x, z, out = new THREE.Vector4()) {
  terrainDetailAnchor(x, z, 'hex', anchorHex);
  terrainDetailAnchor(x, z, 'grid', anchorGrid);
  return out.set(anchorHex.x, anchorHex.y, anchorGrid.x, anchorGrid.y);
}

// Preprocessor conditions on the material's TERRAIN_MATERIAL_DETAIL define.
const DETAIL = 'TERRAIN_MATERIAL_DETAIL';
const ON = `${DETAIL} >= ${TERRAIN_MATERIAL_DETAIL_LEVELS.single}`;
const NORMALS = `${DETAIL} >= ${TERRAIN_MATERIAL_DETAIL_LEVELS.pair}`;
const PAIR = `${DETAIL} == ${TERRAIN_MATERIAL_DETAIL_LEVELS.pair}`;
const HEX = `${DETAIL} >= ${TERRAIN_MATERIAL_DETAIL_LEVELS.hex}`;// A shader without the define gets no layers.
const DETAIL_DEFAULT = `
  #ifndef ${DETAIL}
    #define ${DETAIL} ${TERRAIN_MATERIAL_DETAIL_LEVELS.off}
  #endif
`;
const PAIR_WRAP = TERRAIN_DETAIL_GRID_PERIOD * TERRAIN_DETAIL_PAIR_CELLS;
const LAYER_SCALE = TERRAIN_GROUND_LAYER_REPEAT_M.map(repeat => TERRAIN_DETAIL_REPEAT_M / repeat);
const ROCK = TERRAIN_GROUND_LAYERS.indexOf('rock');

const vertexHeader = `${DETAIL_DEFAULT}
  #if ${ON}
    uniform vec4 terrainDetailAnchor;
    varying vec4 vTerrainDetailSt;
    varying vec3 vTerrainDetailNormal;
    varying float vTerrainDetailHeight;
  #endif
`;

const vertexBody = `
  #if ${ON}
    vec2 terrainDetailLattice = position.xz * ${glslFloat(1 / TERRAIN_DETAIL_REPEAT_M)};
    vTerrainDetailSt = vec4(terrainDetailLattice - terrainDetailAnchor.xy, terrainDetailLattice - terrainDetailAnchor.zw);
    vTerrainDetailNormal = normal;
    vTerrainDetailHeight = position.y;
  #endif
`;

const fragmentHeader = `${DETAIL_DEFAULT}
  #if ${ON}
    uniform highp sampler2DArray terrainGroundLayers;
    uniform float terrainDetailStrength;
    uniform float terrainDetailRelief;
    uniform mat3 normalMatrix;
    varying vec4 vTerrainDetailSt;
    varying vec3 vTerrainDetailNormal;
    varying float vTerrainDetailHeight;

    ${SURFACE_GRADIENT_GLSL}

    uint terrainDetailPcg(uint v) {
      uint state = v * 747796405u + 2891336453u;
      uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
      return (word >> 22u) ^ word;
    }

    const vec4 terrainLayerScale = ${glslVec4(LAYER_SCALE)};
    const vec4 terrainLayerContrast = ${glslVec4(TERRAIN_GROUND_LAYER_CONTRAST)};
    const vec4 terrainLayerRelief = ${glslVec4(TERRAIN_GROUND_LAYER_RELIEF)};

    // grass, soil, rock, snow; they sum to one.
    vec4 terrainLayerWeights(vec3 albedo, float upness, float altitude) {
      float total = max(albedo.r + albedo.g + albedo.b, 1e-4);
      float excessGreen = (2.0 * albedo.g - albedo.r - albedo.b) / total;
      float luminance = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
      float alpine = smoothstep(${glslRange(TERRAIN_LAYER_INPUTS.vegetationLimitM)}, altitude);
      float vegetation = smoothstep(${glslRange(TERRAIN_LAYER_INPUTS.vegetationExcessGreen)}, excessGreen)
        * (1.0 - alpine);
      float steep = smoothstep(${glslRange(TERRAIN_LAYER_INPUTS.rockSlope)}, 1.0 - upness);
      float rock = 1.0 - (1.0 - steep) * (1.0 - alpine);
      float snow = smoothstep(${glslRange(TERRAIN_LAYER_INPUTS.snowAltitudeM)}, altitude)
        * smoothstep(${glslRange(TERRAIN_LAYER_INPUTS.snowLuminance)}, luminance);
      float bare = (1.0 - snow) * (1.0 - vegetation);
      return vec4((1.0 - snow) * vegetation, bare * (1.0 - rock), bare * rock, snow);
    }

    // The two strongest layers, both reduced by the third so ranks change smoothly.
    void terrainTopLayers(vec4 w, out ivec2 index, out vec2 weight) {
      int first = 0;
      for (int i = 1; i < 4; i++) if (w[i] > w[first]) first = i;
      int second = first == 0 ? 1 : 0;
      for (int i = 0; i < 4; i++) if (i != first && w[i] > w[second]) second = i;
      float third = 0.0;
      for (int i = 0; i < 4; i++) if (i != first && i != second) third = max(third, w[i]);
      index = ivec2(first, second);
      weight = max(vec2(w[first], w[second]) - third, 0.0);
    }

    // Brightness deviation, height, and height slope along +u/+v of one texel.
    vec4 terrainLayerTexel(vec4 texel) {
      vec2 n = texel.ba * 2.0 - 1.0;
      float nz = sqrt(max(1.0 - dot(n, n), 0.04));
      return vec4(2.0 * texel.r - 1.0, texel.g, -n / nz);
    }

    #if ${HEX}
      struct TerrainHexCell { vec2 delta; mat2 rotation; vec2 offset; };

      TerrainHexCell terrainHexCell(ivec2 cell, vec2 st) {
        ivec2 wrapped = cell & ${TERRAIN_DETAIL_HEX_PERIOD - 1};
        uint h = terrainDetailPcg(uint(wrapped.x) + terrainDetailPcg(uint(wrapped.y)));
        vec3 r = vec3(float(h & 1023u), float((h >> 10u) & 1023u), float((h >> 20u) & 1023u)) / 1023.0;
        float angle = r.x * 6.28318531;
        float c = cos(angle);
        float s = sin(angle);
        vec2 centre = vec2(float(cell.x), (float(cell.y) + ${SKEW_X} * float(cell.x)) / ${SKEW_Y})
          * ${glslFloat(1 / HEX_SCALE)};
        return TerrainHexCell(st - centre, mat2(c, s, -s, c), r.yz);
      }

      vec4 terrainHexSample(TerrainHexCell cell, int layer, vec2 dx, vec2 dy) {
        float scale = terrainLayerScale[layer];
        mat2 m = scale * cell.rotation;
        vec4 t = terrainLayerTexel(textureGrad(terrainGroundLayers,
          vec3(m * cell.delta + cell.offset, float(layer)), m * dx, m * dy));
        // Slope back into lattice axes: the transpose undoes the rotation.
        t.zw = t.zw * cell.rotation;
        return t;
      }

      // One layer over the three hexagons around the pixel.
      vec4 terrainHexLayer(TerrainHexCell c1, TerrainHexCell c2, TerrainHexCell c3, vec3 baseWeights,
          int layer, vec2 dx, vec2 dy) {
        vec4 a = terrainHexSample(c1, layer, dx, dy);
        vec4 b = terrainHexSample(c2, layer, dx, dy);
        vec4 c = terrainHexSample(c3, layer, dx, dy);
        // Sharpen toward the nearest hexagon and let higher texels win the border.
        vec3 w = baseWeights * baseWeights * baseWeights * (vec3(a.y, b.y, c.y) + 0.25);
        w /= max(dot(w, vec3(1.0)), 1e-4);
        // Zero-mean brightness and slope keep their contrast across borders.
        float spread = 1.0 / max(length(w), 1e-4);
        return vec4(
          dot(w, vec3(a.x, b.x, c.x)) * spread,
          dot(w, vec3(a.y, b.y, c.y)),
          (w.x * a.zw + w.y * b.zw + w.z * c.zw) * spread);
      }
    #else
      // One layer tap under a fixed rotation whose cosine and sine are ±0.8/±0.6.
      vec4 terrainRotatedSample(mat2 rotation, vec2 offset, int layer, vec2 st, vec2 dx, vec2 dy) {
        float scale = terrainLayerScale[layer];
        mat2 m = scale * rotation;
        vec4 t = terrainLayerTexel(textureGrad(terrainGroundLayers,
          vec3(m * st + offset, float(layer)), m * dx, m * dy));
        t.zw = t.zw * rotation;
        return t;
      }

      #if ${PAIR}
        float terrainPairHash(vec2 cell) {
          uvec2 wrapped = uvec2(mod(cell, ${glslFloat(PAIR_WRAP)}));
          return float(terrainDetailPcg(wrapped.x + terrainDetailPcg(wrapped.y)) & 1023u) / 1023.0;
        }

        // Share of the second tap: smooth value noise over 16 m cells, mostly 0 or 1.
        float terrainPairWeight(vec2 st) {
          vec2 p = st * ${glslFloat(TERRAIN_DETAIL_PAIR_CELLS)};
          vec2 cell = floor(p);
          vec2 f = p - cell;
          f = f * f * (3.0 - 2.0 * f);
          float noise = mix(
            mix(terrainPairHash(cell), terrainPairHash(cell + vec2(1.0, 0.0)), f.x),
            mix(terrainPairHash(cell + vec2(0.0, 1.0)), terrainPairHash(cell + vec2(1.0)), f.x), f.y);
          return smoothstep(0.3, 0.7, noise);
        }
      #endif

      vec4 terrainRotatedLayer(int layer, vec2 st, vec2 dx, vec2 dy, float pairWeight) {
        vec4 a = terrainRotatedSample(mat2(0.8, 0.6, -0.6, 0.8), vec2(0.0), layer, st, dx, dy);
        #if ${PAIR}
          vec4 b = terrainRotatedSample(mat2(-0.6, 0.8, -0.8, -0.6), vec2(0.5, 0.25), layer, st, dx, dy);
          vec2 w = vec2(1.0 - pairWeight, pairWeight);
          // Zero-mean brightness and slope keep their contrast where the taps mix.
          float spread = inversesqrt(max(dot(w, w), 1e-4));
          return vec4((w.x * a.x + w.y * b.x) * spread, w.x * a.y + w.y * b.y, (w.x * a.zw + w.y * b.zw) * spread);
        #else
          return a;
        #endif
      }
    #endif
  #endif
`;

/**
 * Colour-stage body. `imagerySize` is a GLSL vec2 expression for the size in
 * texels of the imagery currently shown; `wet` is 1 where water hides the ground.
 */
const fragmentBody = ({ imagerySize, wet }) => `
  #if ${NORMALS}
    vec3 terrainDetailGradient = vec3(0.0);
  #endif
  #if ${ON} && defined(USE_MAP)
    {
      #if ${HEX}
        vec2 layerSt = vTerrainDetailSt.xy;
      #else
        vec2 layerSt = vTerrainDetailSt.zw;
      #endif
      vec2 layerDx = dFdx(layerSt);
      vec2 layerDy = dFdy(layerSt);
      // Screen pixels per satellite texel of the imagery currently shown.
      vec2 satelliteTexels = ${imagerySize};
      vec2 texelDx = dFdx(vMapUv) * satelliteTexels;
      vec2 texelDy = dFdy(vMapUv) * satelliteTexels;
      float pixelsPerTexel = inversesqrt(max(abs(texelDx.x * texelDy.y - texelDx.y * texelDy.x), 1e-8));
      float layerFade = smoothstep(1.0, 4.0, pixelsPerTexel) * (1.0 - step(0.5, ${wet}));
      #if ${NORMALS}
        // Metres of ground under one pixel (square root of its area).
        float footprintM = sqrt(abs(layerDx.x * layerDy.y - layerDx.y * layerDy.x)) * ${glslFloat(TERRAIN_DETAIL_REPEAT_M)};
        float reliefFade = terrainDetailRelief * layerFade
          * (1.0 - smoothstep(${glslRange(TERRAIN_DETAIL_RELIEF_FOOTPRINT_M)}, footprintM));
      #endif
      #if ${HEX}
        vec2 sideU = vec2(vTerrainDetailSt.w, vTerrainDetailSt.z);
        vec2 sideV = vec2(vTerrainDetailHeight * ${glslFloat(1 / TERRAIN_DETAIL_REPEAT_M)});
        vec2 sideXDx = dFdx(vec2(sideU.x, sideV.x));
        vec2 sideXDy = dFdy(vec2(sideU.x, sideV.x));
        vec2 sideZDx = dFdx(vec2(sideU.y, sideV.y));
        vec2 sideZDy = dFdy(vec2(sideU.y, sideV.y));
      #endif
      if (layerFade > 0.0) {
        vec3 layerNormal = normalize(vTerrainDetailNormal);
        vec4 weights = terrainLayerWeights(diffuseColor.rgb, layerNormal.y, vTerrainDetailHeight);
        ivec2 layer;
        vec2 layerWeight;
        terrainTopLayers(weights, layer, layerWeight);
        #if ${HEX}
          vec2 grid = layerSt * ${glslFloat(HEX_SCALE)};
          vec2 skewed = vec2(grid.x, -${SKEW_X} * grid.x + ${SKEW_Y} * grid.y);
          vec2 base = floor(skewed);
          vec3 t = vec3(skewed - base, 0.0);
          t.z = 1.0 - t.x - t.y;
          float upper = step(0.0, -t.z);
          float sign2 = 2.0 * upper - 1.0;
          vec3 hexWeights = vec3(-t.z * sign2, upper - t.y * sign2, upper - t.x * sign2);
          ivec2 id = ivec2(base);
          int u = int(upper);
          TerrainHexCell c1 = terrainHexCell(id + ivec2(u, u), layerSt);
          TerrainHexCell c2 = terrainHexCell(id + ivec2(u, 1 - u), layerSt);
          TerrainHexCell c3 = terrainHexCell(id + ivec2(1 - u, u), layerSt);
          vec4 sample0 = terrainHexLayer(c1, c2, c3, hexWeights, layer.x, layerDx, layerDy);
          vec4 sample1 = terrainHexLayer(c1, c2, c3, hexWeights, layer.y, layerDx, layerDy);
          vec3 gradient0 = vec3(sample0.z, 0.0, sample0.w);
          vec3 gradient1 = vec3(sample1.z, 0.0, sample1.w);
          // Rock on steep ground: two level side projections (triplanar).
          vec3 sideBlend = layerNormal * layerNormal;
          sideBlend *= sideBlend;
          sideBlend /= max(dot(sideBlend, vec3(1.0)), 1e-4);
          bool rockFirst = layer.x == ${ROCK};
          if ((rockFirst || layer.y == ${ROCK}) && sideBlend.y < 0.98) {
            float scale = terrainLayerScale[${ROCK}];
            vec4 sx = terrainLayerTexel(textureGrad(terrainGroundLayers,
              vec3(scale * vec2(sideU.x, sideV.x), ${glslFloat(ROCK)}), scale * sideXDx, scale * sideXDy));
            vec4 sz = terrainLayerTexel(textureGrad(terrainGroundLayers,
              vec3(scale * vec2(sideU.y, sideV.y), ${glslFloat(ROCK)}), scale * sideZDx, scale * sideZDy));
            vec4 top = rockFirst ? sample0 : sample1;
            vec3 topGradient = rockFirst ? gradient0 : gradient1;
            float spread = 1.0 / max(length(sideBlend), 1e-4);
            vec4 rock = vec4(
              (sideBlend.x * sx.x + sideBlend.y * top.x + sideBlend.z * sz.x) * spread,
              sideBlend.x * sx.y + sideBlend.y * top.y + sideBlend.z * sz.y,
              0.0, 0.0);
            // x faces vary along (z, y), z faces along (x, y); height is along the face.
            vec3 rockGradient = (sideBlend.x * vec3(0.0, sx.w, sx.z)
              + sideBlend.y * topGradient + sideBlend.z * vec3(sz.z, sz.w, 0.0)) * spread;
            if (rockFirst) { sample0 = rock; gradient0 = rockGradient; }
            else { sample1 = rock; gradient1 = rockGradient; }
          }
        #else
          #if ${PAIR}
            float pairWeight = terrainPairWeight(layerSt);
          #else
            float pairWeight = 0.0;
          #endif
          vec4 sample0 = terrainRotatedLayer(layer.x, layerSt, layerDx, layerDy, pairWeight);
          vec4 sample1 = terrainRotatedLayer(layer.y, layerSt, layerDx, layerDy, pairWeight);
          vec3 gradient0 = vec3(sample0.z, 0.0, sample0.w);
          vec3 gradient1 = vec3(sample1.z, 0.0, sample1.w);
        #endif
        // Height blend between the two layers; zero weight stays zero.
        vec2 blend = layerWeight * exp2(6.0 * vec2(sample0.y, sample1.y));
        blend /= max(blend.x + blend.y, 1e-4);
        float brightness = blend.x * terrainLayerContrast[layer.x] * sample0.x
          + blend.y * terrainLayerContrast[layer.y] * sample1.x;
        diffuseColor.rgb *= max(1.0 + terrainDetailStrength * layerFade * brightness, 0.0);
        #if ${NORMALS}
          // Normal-map slopes are height per horizontal distance, so they need no unit change.
          terrainDetailGradient = reliefFade * (blend.x * terrainLayerRelief[layer.x] * gradient0
            + blend.y * terrainLayerRelief[layer.y] * gradient1);
        #endif
      }
    }
  #endif
`;

const normalBody = `
  #if ${NORMALS} && defined(USE_MAP)
    normal = perturbNormalBySurfaceGradient(normal,
      surfaceGradientFromVolumeGradient(normal, normalMatrix * terrainDetailGradient));
  #endif
`;

const TILE_OPTIONS = {
  imagerySize: 'mix(vec2(textureSize(map, 0)), vec2(textureSize(terrainDetailMap, 0)), terrainDetailBlend)',
  wet: 'vTerrainWet',
};

/**
 * Add the ground layers to a terrain shader that has `map`, `vMapUv` and the
 * position/normal attributes in terrain-local metres. The defaults suit streamed
 * tiles, which provide `terrainDetailMap`, `terrainDetailBlend` and `vTerrainWet`.
 */
export function installTerrainDetail(shader, uniforms, options = TILE_OPTIONS) {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = vertexHeader + shader.vertexShader.replace(
    '#include <begin_vertex>',
    `#include <begin_vertex>
    ${vertexBody}`,
  );
  shader.fragmentShader = fragmentHeader + shader.fragmentShader.replace(
    '#include <color_fragment>',
    `#include <color_fragment>
    ${fragmentBody({ ...TILE_OPTIONS, ...options })}`,
  ).replace(
    '#include <normal_fragment_maps>',
    `#include <normal_fragment_maps>
    ${normalBody}`,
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
