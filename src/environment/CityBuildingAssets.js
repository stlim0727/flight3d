import * as THREE from 'three';
import { applyFarSunShadow } from './FarSunShadow.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Original 2 x 2 atlas: three facades and a shared rooftop. Kept in source so
// the browser receives no separately licensed texture or model download.
const TILE = 256;
const SIZE = TILE * 2;
const GUTTER = 4; // matches 2 / 128 normalized gutter in cityWallFacadeUvShader
const BAY = 48; // 5 bays * 48 = 240 px, matching 120 / 128 normalized cellScale
export const cityRoofAtlasRgb = [86, 91, 96];

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

// Fast deterministic integer hash returning [0, 1).
function hash2(x, y, seed = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function seamlessNoise(x, y, period, seed) {
  const xi = ((x % period) + period) % period;
  const yi = ((y % period) + period) % period;
  return hash2(xi, yi, seed);
}

// Subtle smooth value noise over a repeating tile period for concrete/gravel grain.
function tiledSmoothNoise(x, y, cellSize, tileSize, seed) {
  const gx = x / cellSize;
  const gy = y / cellSize;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const period = Math.max(1, Math.round(tileSize / cellSize));
  const n00 = seamlessNoise(x0, y0, period, seed);
  const n10 = seamlessNoise(x0 + 1, y0, period, seed);
  const n01 = seamlessNoise(x0, y0 + 1, period, seed);
  const n11 = seamlessNoise(x0 + 1, y0 + 1, period, seed);
  return (n00 * (1 - u) + n10 * u) * (1 - v) + (n01 * (1 - u) + n11 * u) * v;
}

function sampleOfficeTile(x, y, windowLight) {
  const u = x - GUTTER;
  const v = y - GUTTER;
  const bayX = Math.floor(u / BAY);
  const bayY = Math.floor(v / BAY);
  const lx = ((u % BAY) + BAY) % BAY;
  const ly = ((v % BAY) + BAY) % BAY;
  const bayRand = hash2(bayX, bayY, 11);
  const bayRand2 = hash2(bayX, bayY, 23);
  const grain = (hash2(x, y, 31) - 0.5) * 6;

  // Curtain-wall aluminum mullions and transoms.
  const isOuterMullion = lx < 2 || lx >= BAY - 1 || ly < 2 || ly >= BAY - 1;
  const isCenterMullion = lx === Math.floor(BAY / 2);
  const isSpandrel = ly < 11;
  const isSlabShadow = ly === 11 || ly === 12;

  if (isOuterMullion || isCenterMullion) {
    const shade = isCenterMullion ? 0.92 : 1.0;
    const base = isOuterMullion && (ly === 0 || ly === BAY - 1) ? [78, 92, 108] : [52, 66, 82];
    return {
      rgb: base.map(c => clampByte(c * shade + grain * 0.4)),
      lit: 0,
      warmth: 0,
    };
  }

  if (isSpandrel) {
    const spandrelTone = (bayRand - 0.5) * 10 + (ly / 11) * 8;
    return {
      rgb: [
        clampByte(42 + spandrelTone + grain * 0.4),
        clampByte(58 + spandrelTone + grain * 0.4),
        clampByte(76 + spandrelTone * 1.1 + grain * 0.4),
      ],
      lit: 0,
      warmth: 0,
    };
  }

  // Glazed pane interior with vertical sky reflection gradient and subtle blinds.
  const paneY = (ly - 11) / (BAY - 12); // 0 bottom -> 1 top
  const paneX = (lx - 2) / (BAY - 3);
  const skyReflect = Math.pow(paneY, 1.35) * 34;
  const diagSheen = Math.max(0, 1 - Math.abs((paneX * 0.7 + paneY * 0.5) - 0.72) * 5.0) * 16;
  const blindsHeight = bayRand2 > 0.55 ? 0.45 + (bayRand - 0.5) * 0.25 : 0;
  const hasBlind = paneY > 1 - blindsHeight;
  const lit = bayRand < 0.38;
  const innerShadow = isSlabShadow ? -14 : 0;

  let r = 38 + skyReflect * 0.85 + diagSheen + innerShadow + grain * 0.5;
  let g = 58 + skyReflect * 1.05 + diagSheen + innerShadow + grain * 0.5;
  let b = 80 + skyReflect * 1.25 + diagSheen * 1.1 + innerShadow + grain * 0.5;

  if (hasBlind) {
    const slat = ((ly % 3) === 0 ? -7 : 4);
    r = r * 0.55 + 72 + slat;
    g = g * 0.55 + 76 + slat;
    b = b * 0.55 + 78 + slat;
  } else if (lit) {
    const warm = bayRand2 > 0.45;
    r += warm ? 56 : 38;
    g += warm ? 50 : 48;
    b += warm ? 34 : 52;
  }

  const litStrength = lit ? (hasBlind ? 0.38 : 0.85 + bayRand2 * 0.15) : 0;
  return {
    rgb: [clampByte(r), clampByte(g), clampByte(b)],
    lit: litStrength,
    warmth: bayRand2 > 0.45 ? 1 : 0.25,
    windowLight,
  };
}

function sampleResidentialTile(x, y, windowLight) {
  const u = x - GUTTER;
  const v = y - GUTTER;
  const bayX = Math.floor(u / BAY);
  const bayY = Math.floor(v / BAY);
  const lx = ((u % BAY) + BAY) % BAY;
  const ly = ((v % BAY) + BAY) % BAY;
  const bayRand = hash2(bayX, bayY, 43);
  const bayRand2 = hash2(bayX, bayY, 59);
  const panelRand = hash2(bayX, bayY, 71);
  const fineNoise = (hash2(x, y, 83) - 0.5) * 9;
  const broadNoise = (tiledSmoothNoise(x, y, 24, TILE, 97) - 0.5) * 14;
  const rainStreak = (seamlessNoise(x, 0, TILE, 101) - 0.5) * 5 * (1 - ly / BAY);

  // Subtle horizontal floor-slab molding and vertical panel seams.
  const isSlabLine = ly === 0 || ly === 1;
  const isPanelSeam = lx === 0;

  // Recessed residential / apartment window opening.
  const winX0 = 9;
  const winX1 = BAY - 9;
  const winY0 = 13;
  const winY1 = BAY - 8;
  const inOpening = lx >= winX0 && lx < winX1 && ly >= winY0 && ly < winY1;
  const isSill = lx >= winX0 - 2 && lx < winX1 + 2 && ly >= winY0 - 3 && ly < winY0;
  const isLintelShadow = lx >= winX0 && lx < winX1 && ly >= winY1 && ly < winY1 + 2;
  const isFrame = inOpening && (lx <= winX0 + 1 || lx >= winX1 - 2 || ly <= winY0 + 1 || ly >= winY1 - 2
    || lx === Math.floor((winX0 + winX1) / 2));

  if (inOpening && !isFrame) {
    const paneY = (ly - winY0) / (winY1 - winY0);
    const sky = paneY * 24;
    const lit = bayRand < 0.36;
    const hasCurtain = bayRand2 > 0.52 && (lx < winX0 + 7 || lx >= winX1 - 7);
    const topRecess = paneY > 0.82 ? -14 : 0;

    let r = 46 + sky * 0.8 + topRecess + fineNoise * 0.4;
    let g = 60 + sky * 0.95 + topRecess + fineNoise * 0.4;
    let b = 74 + sky * 1.15 + topRecess + fineNoise * 0.4;

    if (hasCurtain) {
      r = r * 0.45 + 112;
      g = g * 0.45 + 106;
      b = b * 0.45 + 96;
    } else if (lit) {
      r += 68;
      g += 54;
      b += 30;
    }

    return {
      rgb: [clampByte(r), clampByte(g), clampByte(b)],
      lit: lit ? (hasCurtain ? 0.45 : 0.92) : 0,
      warmth: 1,
      windowLight,
    };
  }

  if (isFrame) {
    return {
      rgb: [clampByte(198 + fineNoise * 0.4), clampByte(194 + fineNoise * 0.4), clampByte(184 + fineNoise * 0.4)],
      lit: 0,
      warmth: 0,
    };
  }

  const wallShift = (panelRand - 0.5) * 10 + broadNoise + fineNoise + rainStreak;
  let r = 186 + wallShift;
  let g = 179 + wallShift;
  let b = 165 + wallShift;

  if (isSlabLine) {
    r -= 20; g -= 20; b -= 18;
  } else if (isPanelSeam) {
    r -= 14; g -= 14; b -= 12;
  } else if (isSill) {
    const highlight = ly === winY0 - 1 ? 14 : -18;
    r += highlight; g += highlight; b += highlight;
  } else if (isLintelShadow) {
    r -= 16; g -= 16; b -= 14;
  }

  return {
    rgb: [clampByte(r), clampByte(g), clampByte(b)],
    lit: 0,
    warmth: 0,
  };
}

function sampleCommercialTile(x, y, windowLight) {
  const u = x - GUTTER;
  const v = y - GUTTER;
  const bayX = Math.floor(u / BAY);
  const bayY = Math.floor(v / BAY);
  const lx = ((u % BAY) + BAY) % BAY;
  const ly = ((v % BAY) + BAY) % BAY;
  const bayRand = hash2(bayX, bayY, 113);
  const bayRand2 = hash2(bayX, bayY, 127);
  const fineNoise = (hash2(x, y, 139) - 0.5) * 7;
  const panelNoise = (tiledSmoothNoise(x, y, 24, TILE, 149) - 0.5) * 10;

  // Wide horizontal ribbon windows with clean architectural cladding bands.
  const winY0 = 15;
  const winY1 = BAY - 10;
  const inBand = ly >= winY0 && ly < winY1;
  const isMullion = inBand && (lx === 0 || lx === 1 || lx === 16 || lx === 32);
  const isSill = ly === winY0 - 1 || ly === winY0 - 2;
  const isTopTrim = ly === winY1 || ly === winY1 + 1;
  const isPanelJoint = !inBand && (lx === 0 || ly === 0);

  if (inBand && !isMullion) {
    const paneY = (ly - winY0) / (winY1 - winY0);
    const subPane = Math.floor(lx / 16);
    const subRand = hash2(bayX * 3 + subPane, bayY, 163);
    const sky = Math.pow(paneY, 1.2) * 28;
    const lit = (bayRand + subRand * 0.4) < 0.52;
    const shadow = paneY > 0.85 ? -12 : 0;

    let r = 36 + sky * 0.8 + shadow + fineNoise * 0.4;
    let g = 52 + sky * 1.0 + shadow + fineNoise * 0.4;
    let b = 68 + sky * 1.18 + shadow + fineNoise * 0.4;

    if (lit) {
      r += 54;
      g += 48;
      b += 34;
    }

    return {
      rgb: [clampByte(r), clampByte(g), clampByte(b)],
      lit: lit ? 0.78 + bayRand2 * 0.22 : 0,
      warmth: subRand > 0.35 ? 0.9 : 0.3,
      windowLight,
    };
  }

  if (isMullion) {
    return {
      rgb: [clampByte(56 + fineNoise * 0.4), clampByte(64 + fineNoise * 0.4), clampByte(72 + fineNoise * 0.4)],
      lit: 0,
      warmth: 0,
    };
  }

  const shift = (bayRand - 0.5) * 10 + panelNoise + fineNoise;
  let r = 132 + shift;
  let g = 138 + shift;
  let b = 144 + shift;

  if (isSill) {
    r += 22; g += 22; b += 22;
  } else if (isTopTrim) {
    r -= 20; g -= 20; b -= 18;
  } else if (isPanelJoint) {
    r -= 16; g -= 16; b -= 15;
  }

  return {
    rgb: [clampByte(r), clampByte(g), clampByte(b)],
    lit: 0,
    warmth: 0,
  };
}

// Rooftop units kept compact & realistic so 24m tiling never shows giant flat squares.
const ROOF_UNITS = [
  { x0: 28, y0: 32, x1: 58, y1: 54, tone: 30 },
  { x0: 66, y0: 36, x1: 84, y1: 52, tone: 22 },
  { x0: 164, y0: 146, x1: 196, y1: 170, tone: 28 },
  { x0: 172, y0: 180, x1: 194, y1: 198, tone: -14 }, // dark skylight/hatch
  { x0: 122, y0: 66, x1: 146, y1: 88, tone: 24 },
];

function sampleRoofTile(x, y) {
  const fineGravel = (hash2(x, y, 211) - 0.5) * 16;
  const patch = (tiledSmoothNoise(x, y, 32, TILE, 223) - 0.5) * 16;
  const macro = (tiledSmoothNoise(x, y, 64, TILE, 229) - 0.5) * 12;

  // Subtle bitumen/membrane roll seams and concrete expansion joints.
  const seam = (x % 64 === 0 || y % 64 === 0) ? -9 : (x % 32 === 0 ? -4 : 0);

  let delta = fineGravel + patch + macro + seam;

  for (let i = 0; i < ROOF_UNITS.length; i++) {
    const unit = ROOF_UNITS[i];
    if (x >= unit.x0 && x < unit.x1 && y >= unit.y0 && y < unit.y1) {
      const border = x === unit.x0 || x === unit.x1 - 1 || y === unit.y0 || y === unit.y1 - 1;
      const louver = unit.tone > 0 && ((y - unit.y0) % 4 === 1) && x > unit.x0 + 3 && x < unit.x1 - 3;
      delta = unit.tone + (border ? -12 : louver ? -18 : 0) + fineGravel * 0.35;
      break;
    }
    // Soft sun drop-shadow to the south-east of each compact unit.
    if (x >= unit.x0 + 3 && x < unit.x1 + 5 && y >= unit.y0 + 3 && y < unit.y1 + 5) {
      delta -= 18;
    }
  }

  return [
    clampByte(cityRoofAtlasRgb[0] + delta),
    clampByte(cityRoofAtlasRgb[1] + delta),
    clampByte(cityRoofAtlasRgb[2] + delta),
  ];
}

// Streamed buildings are seen up close after overview lights fade, so they use a
// brighter lit-window mask than the hand-placed city's subtle night glow.
export function createCityFacadeAtlas(windowLight = [80, 68, 44]) {
  const color = new Uint8Array(SIZE * SIZE * 4);
  const windows = new Uint8Array(SIZE * SIZE * 4);
  for (let tile = 0; tile < 4; tile++) {
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const px = (x + (tile % 2) * TILE + (y + Math.floor(tile / 2) * TILE) * SIZE) * 4;
        if (tile === 3) {
          const rgb = sampleRoofTile(x, y);
          color.set([...rgb, 255], px);
          windows.set([0, 0, 0, 255], px);
          continue;
        }
        const sample = tile === 0
          ? sampleOfficeTile(x, y, windowLight)
          : tile === 1
            ? sampleResidentialTile(x, y, windowLight)
            : sampleCommercialTile(x, y, windowLight);
        color.set([...sample.rgb, 255], px);
        if (sample.lit > 0) {
          const warm = sample.warmth;
          const lr = clampByte(windowLight[0] * sample.lit * (0.9 + 0.1 * warm));
          const lg = clampByte(windowLight[1] * sample.lit * (0.94 + 0.06 * warm));
          const lb = clampByte(windowLight[2] * sample.lit * (1.0 - 0.18 * warm + 0.28 * (1 - warm)));
          windows.set([lr, lg, lb, 255], px);
        } else {
          windows.set([0, 0, 0, 255], px);
        }
      }
    }
  }
  const makeTexture = (data, colorSpace) => {
    const texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
    texture.colorSpace = colorSpace;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    return texture;
  };
  return {
    map: makeTexture(color, THREE.SRGBColorSpace),
    emissiveMap: makeTexture(windows, THREE.SRGBColorSpace)
  };
}

function box(width, height, depth, bottom, facadeTile) {
  const geometry = new THREE.BoxGeometry(width, height, depth);
  geometry.translate(0, bottom + height / 2, 0);
  const uv = geometry.getAttribute('uv');
  for (let face = 0; face < 6; face++) {
    const tile = face === 2 || face === 3 ? 3 : facadeTile;
    const tx = tile % 2;
    const ty = Math.floor(tile / 2);
    for (let corner = 0; corner < 4; corner++) {
      const index = face * 4 + corner;
      uv.setXY(index, (tx + 0.01 + uv.getX(index) * 0.98) / 2,
        (ty + 0.01 + uv.getY(index) * 0.98) / 2);
    }
  }
  return geometry;
}

// Keep window bays close to human scale even when a normalized archetype is
// instanced as a 25 m block or a 150 m tower. Rooftops retain their original UVs.
export function cityFacadeUvShader(shader) {
  patchFacadeShader(shader, false);
}

// Streamed footprints carry cityFacadeMetric: (window bays along the wall,
// floors above the highest ground point), measured when the mesh is built.
export function cityWallFacadeUvShader(shader) {
  patchFacadeShader(shader, true);
}

function patchFacadeShader(shader, wallMetric) {
  shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
    ${wallMetric ? 'attribute vec2 cityFacadeMetric;\n    attribute vec3 cityBuildingTint;\n    varying vec3 vCityBuildingTint;' : ''}
    varying vec3 vCityMetricPosition;
    varying vec3 vCityFaceNormal;`);
  shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
    vec3 cityScale = vec3(1.0);
    #ifdef USE_INSTANCING
      cityScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
    #endif
    vCityMetricPosition = ${wallMetric ? 'vec3(cityFacadeMetric, 0.0)' : 'position * cityScale'};
    ${wallMetric ? 'vCityBuildingTint = cityBuildingTint;' : ''}
    vCityFaceNormal = normal;`);
  // The atlas has 5 1/3 bays per tile: approximately 3.75 m wide, 3 m
  // floor-to-floor. Measured walls repeat exactly 5 bays (120 of 128 px) so
  // floor and bay lines stay on the 24 px window grid. Both keep a gutter
  // against filtering into adjacent tiles.
  const facadeRepeat = wallMetric
    ? `vec2 repeatCoord = vCityMetricPosition.xy / 5.0;
      vec2 cellOrigin = (tile * 128.0 + 2.0) / 256.0;
      const vec2 cellScale = vec2(120.0 / 256.0);`
    : `vec2 repeatCoord = vec2(abs(vCityFaceNormal.z) > 0.5 ? vCityMetricPosition.x : vCityMetricPosition.z,
        vCityMetricPosition.y) / vec2(20.0, 16.0);
      vec2 cellOrigin = (tile + 0.01) * 0.5;
      const vec2 cellScale = vec2(0.49);`;
  const wallDetailHelpers = wallMetric
    ? `varying vec3 vCityBuildingTint;
    float cityBayHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }`
    : '';
  // fract() jumps 1 -> 0 at every repeat, so implicit derivatives spike and a
  // pixel quad straddling the wrap falls to the smallest mip: a dotted seam.
  // Gradients from the continuous repeat coordinate keep the mip steady.
  // Derivatives are taken before any per-pixel selection (uniform control flow).
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
    varying vec3 vCityMetricPosition;
    varying vec3 vCityFaceNormal;
    ${wallDetailHelpers}
    vec4 cityFacadeTexel(sampler2D facadeMap, vec2 atlasUv) {
      vec2 tile = floor(atlasUv * 2.0);
      ${facadeRepeat}
      vec2 atlasDx = dFdx(atlasUv), atlasDy = dFdy(atlasUv);
      vec2 cellDx = dFdx(repeatCoord) * cellScale, cellDy = dFdy(repeatCoord) * cellScale;
      bool roof = abs(vCityFaceNormal.y) > 0.5;
      vec2 uv = roof ? atlasUv : cellOrigin + fract(repeatCoord) * cellScale;
      return textureGrad(facadeMap, uv, roof ? atlasDx : cellDx, roof ? atlasDy : cellDy);
    }`);
  const mapChunk = replaceFacadeSample(THREE.ShaderChunk.map_fragment, 'texture2D( map, vMapUv )',
    'cityFacadeTexel( map, vMapUv )');
  const wallShading = wallMetric
    ? `\n    diffuseColor.rgb *= vCityBuildingTint;
    if (abs(vCityFaceNormal.y) <= 0.5) {
      float floorY = vCityMetricPosition.y;
      float bayId = cityBayHash(floor(vCityMetricPosition.xy));
      // Subtle per-bay brightness variation breaks up 5x5 tile repetition.
      diffuseColor.rgb *= 0.90 + bayId * 0.20;
      // Ground-level ambient occlusion and subtle podium cornice band.
      float groundAo = mix(0.76, 1.0, smoothstep(0.0, 2.2, floorY));
      float corniceDist = (floorY - 1.02) * 18.0;
      float cornice = 1.0 - 0.14 * exp(-(corniceDist * corniceDist));
      diffuseColor.rgb *= groundAo * cornice;
    }`
    : '';
  shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', mapChunk + wallShading);
  const emissiveChunk = replaceFacadeSample(THREE.ShaderChunk.emissivemap_fragment, 'texture2D( emissiveMap, vEmissiveMapUv )',
    'cityFacadeTexel( emissiveMap, vEmissiveMapUv )');
  const emissiveVariation = wallMetric
    ? `\n    if (abs(vCityFaceNormal.y) <= 0.5) {
      float nightRand = cityBayHash(floor(vCityMetricPosition.xy) + vec2(17.3, 41.9));
      totalEmissiveRadiance *= step(0.42, nightRand) * (0.65 + 0.55 * fract(nightRand * 7.13));
    }`
    : '';
  shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', emissiveChunk + emissiveVariation);
}

function replaceFacadeSample(chunk, sample, facadeSample) {
  if (!chunk.includes(sample)) throw new Error(`Facade shader chunk no longer samples ${sample}`);
  return chunk.replace(sample, facadeSample);
}

function offsetBox(width, height, depth, bottom, tile, x = 0, z = 0) {
  return box(width, height, depth, bottom, tile).translate(x, 0, z);
}

// All parts stay inside the original 1 x 1 footprint and 0..1 height so visual
// detail never silently changes collision envelopes or a demo's clear corridor.
function roofRim(width, depth, bottom, height = 0.025) {
  const edge = 0.025;
  return [
    offsetBox(width, height, edge, bottom, 3, 0, (depth - edge) / 2),
    offsetBox(width, height, edge, bottom, 3, 0, -(depth - edge) / 2),
    offsetBox(edge, height, depth - edge * 2, bottom, 3, (width - edge) / 2),
    offsetBox(edge, height, depth - edge * 2, bottom, 3, -(width - edge) / 2),
  ];
}

export function createCityBuildingAssets() {
  const atlas = createCityFacadeAtlas();
  const nearMaterial = new THREE.MeshStandardMaterial({
    map: atlas.map,
    emissiveMap: atlas.emissiveMap,
    emissive: 0xffffff,
    emissiveIntensity: 0,
    roughness: 0.65,
    metalness: 0.15
  });
  nearMaterial.onBeforeCompile = cityFacadeUvShader;
  nearMaterial.customProgramCacheKey = () => 'city-metric-facade-v2';
  const farMaterial = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.8, metalness: 0.1 });
  const parts = [
    // Office: street podium, stepped glazed tower, crown and service enclosure.
    [box(1, 0.10, 1, 0, 2), box(0.84, 0.73, 0.84, 0.10, 0),
      box(0.70, 0.12, 0.70, 0.83, 0), ...roofRim(0.70, 0.70, 0.95),
      offsetBox(0.22, 0.05, 0.18, 0.95, 3, -0.12, 0.08),
      offsetBox(0.14, 0.035, 0.24, 0.95, 3, 0.16, -0.10),
      // Corner fins catch the light without a material/draw-call per strip.
      ...[-1, 1].flatMap(x => [-1, 1].map(z => offsetBox(0.035, 0.73, 0.035, 0.10, 2, x * 0.425, z * 0.425)))],
    // Residential: recessed upper mass with full-height end piers and rooftop plant.
    [box(1, 0.08, 1, 0, 2), box(0.88, 0.84, 0.88, 0.08, 1),
      ...[-1, 1].map(x => offsetBox(0.06, 0.84, 1, 0.08, 1, x * 0.47)),
      ...roofRim(0.88, 0.88, 0.92, 0.03),
      box(0.35, 0.08, 0.30, 0.92, 3),
      offsetBox(0.18, 0.045, 0.16, 0.92, 3, -0.24, 0.20)],
    // Commercial: broad podium, setback roof terrace and paired ventilation units.
    [box(1, 0.16, 1, 0, 2), box(0.90, 0.64, 0.90, 0.16, 2),
      ...roofRim(0.90, 0.90, 0.80), box(0.60, 0.16, 0.65, 0.80, 0),
      ...roofRim(0.60, 0.65, 0.96),
      ...[-1, 1].map(x => offsetBox(0.16, 0.04, 0.22, 0.96, 3, x * 0.16)),
      ...[-1, 1].map(x => offsetBox(0.035, 0.64, 0.92, 0.16, 1, x * 0.45))]
  ];
  const nearGeometries = parts.map(pieces => {
    const geometry = mergeGeometries(pieces);
    pieces.forEach(piece => piece.dispose());
    return geometry;
  });
  const farGeometry = box(1, 1, 1, 0, 0);
  applyFarSunShadow(nearMaterial);
  applyFarSunShadow(farMaterial);
  return { atlas, nearMaterial, farMaterial, nearGeometries, farGeometry };
}

export function cityWindowIntensity(hour) {
  const daylight = Math.max(0, Math.sin((hour - 6) * Math.PI / 12));
  return 0.75 * (1 - THREE.MathUtils.smoothstep(daylight, 0.03, 0.35));
}
