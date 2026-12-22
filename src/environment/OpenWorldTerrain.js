import * as THREE from 'three';
import { overtureBase as waterArchive, isWaterPolygon } from '../geospatial/overtureWater.js';
import { LakeWater, LAKE_BED_DEPTH_M, LAKE_SHORE_LIFT_M } from './LakeWater.js';
import { LakeRegistry, readLakeFeatures } from './lakeSurfaces.js';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { applyFarSunShadow } from './FarSunShadow.js';
import { addTerrainAirLight, cloudLightUniforms } from './CloudLight.js';
import { TerrainDemShadowAtlas, installTerrainDemShadow } from './terrainDemShadow.js';
import { NearImageryAtlas, NEAR_IMAGERY_EDGE_FADE } from './nearImageryAtlas.js';
import { ShoreDistanceAtlas } from './shoreDistanceField.js';
import { ViirsNightLights, installViirsNightLights } from './viirsNightLights.js';
import { TileCacheManager } from './TileCacheManager.js';
import { localToWgs84, tileToWgs84, wgs84ToLocal, wgs84ToTile } from '../geospatial/TileCoordinateSystem.js';
import luklaGrid from '../config/luklaTerrainGrid.json' with { type: 'json' };
import { INCHEON_PATCH } from '../geospatial/incheon.js';
import { JEJU_ORIGIN } from '../geospatial/CorridorCoordinateSystem.js';
import { PATAGONIA_ORIGIN } from '../geospatial/patagonia.js';
import { getInsetsForRegion } from '../config/terrainInsets.js';
import { parisShowcaseInsets } from '../config/parisShowcase.js';
import { setMapAttributionSource } from '../ui/mapAttribution.js';
import { EARTH_RADIUS_M } from './AerialPerspective.js';
import { RENDER_QUALITY, resolveRenderQuality } from '../config/renderQuality.js';
import { authorityZonesFromBounds, createAuthorityZones, zoneDistance } from '@stlim0727/flightsim-core/terrain/AuthorityZones.js';
import {
  TERRAIN_MATERIAL_DETAIL_LEVELS, createTerrainDetailUniforms, installTerrainDetail, terrainDetailAnchors,
  terrainMaterialDetailLevel, yieldToStreamedImagery,
} from './terrainDetailShader.js';
import {
  NO_ANCHOR_HOLE, PATCH_BAND_CELLS, PATCH_RECENTER_CELLS, advanceBuild, buildPatchTileGeometry, clipSide, clipToTile,
  excludeSourceRect, installAnchorPatchHole, silhouettePatchRect, silhouettePatchSteps,
} from './terrainSilhouettePatch.js';
import { prepareStreamedDem, streamedDemHeight, streamedDetailRect, streamedDetailWindow, terrainVertexColor, updateStreamedDetail } from './streamedDemDetail.js';
import { buildOpenWorldTileInWorker, canUseOpenWorldTileWorker } from './openWorldTileWorkerPool.js';

export const OPEN_WORLD_RENDER_MIN_Y = 1.05;

const zoom = 11;
const farZoom = 8;
const farSegments = 32;
const nearClipM = 45000;
const highAltitudeClipM = 180000;
const tilesAcross = 2 ** zoom;
const samples = 256;
const segments = 128;
const stride = segments + 1;
const isolatedHeightDelta = 180;
const elevationUrl = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const keyOf = (x, y) => `${x}/${y}`;
const wrapX = x => (x + tilesAcross) % tilesAcross;
const contains = ([west, north, east, south], x, z) => x >= west && x <= east && z >= north && z <= south;

function projectedBounds(x, y, project, level = zoom) {
  const corners = [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]].map(([tx, ty]) => {
    const { latitude, longitude } = tileToWgs84(tx, ty, level);
    return project(latitude, longitude);
  });
  const xs = corners.map(point => point[0]);
  const zs = corners.map(point => point[1]);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
}


export function decodeTerrarium(rgba) {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0, j = 0; i < heights.length; i++, j += 4) {
    heights[i] = rgba[j] * 256 + rgba[j + 1] + rgba[j + 2] / 256 - 32768;
  }
  return heights;
}

export function repairElevationSpikes(heights) {
  const repaired = heights.slice();
  const neighbors = [];
  // Pass 1: single-pixel isolated spikes across the full raster (including the
  // outer 2-pixel band). Read from the original raster so a repair cannot
  // propagate through nearby samples or depend on tile order.
  for (let row = 0; row < samples; row++) {
    for (let col = 0; col < samples; col++) {
      // Preserve the established even-grid filter inside the tile; inspect
      // outer-band (edge/near-edge) and odd native samples with immediate neighbors.
      const onOuterBand = row < 2 || row >= samples - 2 || col < 2 || col >= samples - 2;
      const sampleStep = onOuterBand || row % 2 || col % 2 ? 1 : 2;
      const index = row * samples + col;
      const height = heights[index];
      let lower = 0, higher = 0;
      neighbors.length = 0;
      for (let dy = -sampleStep; dy <= sampleStep; dy += sampleStep) {
        const nr = row + dy;
        if (nr < 0 || nr >= samples) continue;
        for (let dx = -sampleStep; dx <= sampleStep; dx += sampleStep) {
          if (dx === 0 && dy === 0) continue;
          const nc = col + dx;
          if (nc < 0 || nc >= samples) continue;
          const neighbor = heights[nr * samples + nc];
          neighbors.push(neighbor);
          if (height - neighbor > isolatedHeightDelta) lower++;
          if (neighbor - height > isolatedHeightDelta) higher++;
        }
      }
      const consensus = Math.ceil(neighbors.length * 0.75);
      if (lower < consensus && higher < consensus) continue;
      neighbors.sort((a, b) => a - b);
      const middle = Math.floor(neighbors.length / 2);
      repaired[index] = neighbors.length % 2
        ? neighbors[middle]
        : (neighbors[middle - 1] + neighbors[middle]) / 2;
    }
  }

  // Pass 2: multi-pixel DEM blunder/ringing clusters (e.g. AWS Terrarium
  // coastal resampling ringing with adjacent +600..950 m spikes and -300..-800 m pits).
  // 1) Fast O(1) curvature gate skips linear steep slopes with near-zero sorting.
  // 2) Require biphasic ringing evidence strictly inside the outer ring (both an
  //    overshoot above AND an undershoot below the trimmed ring envelope) so
  //    compact positive landforms (e.g. a 3x3 butte) and steep corner planes stay intact.
  const ringRadius = 4;
  const clusterMarginMin = 100;
  const ringingWindow = ringRadius - 1;
  const flagged = new Uint8Array(samples * samples);
  const ring = [];
  const candidates = [];
  for (let pass = 0; pass < 2; pass++) {
    flagged.fill(0);
    candidates.length = 0;
    for (let row = 0; row < samples; row++) {
      for (let col = 0; col < samples; col++) {
        const index = row * samples + col;
        const height = repaired[index];
        // Fast O(1) Laplacian/curvature gate: skip smooth/linear slopes even if steep.
        let sum = 0;
        let neighborCount = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const nr = row + dy;
          if (nr < 0 || nr >= samples) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nc = col + dx;
            if (nc < 0 || nc >= samples) continue;
            sum += repaired[nr * samples + nc];
            neighborCount++;
          }
        }
        if (neighborCount === 0 || Math.abs(height - sum / neighborCount) < clusterMarginMin * 0.5) continue;
        ring.length = 0;
        for (let d = -ringRadius; d <= ringRadius; d++) {
          const nrTop = row - ringRadius;
          const nrBot = row + ringRadius;
          const ncLeft = col - ringRadius;
          const ncRight = col + ringRadius;
          if (nrTop >= 0 && col + d >= 0 && col + d < samples) ring.push(repaired[nrTop * samples + col + d]);
          if (nrBot < samples && col + d >= 0 && col + d < samples) ring.push(repaired[nrBot * samples + col + d]);
          if (d > -ringRadius && d < ringRadius) {
            if (ncLeft >= 0 && row + d >= 0 && row + d < samples) ring.push(repaired[(row + d) * samples + ncLeft]);
            if (ncRight < samples && row + d >= 0 && row + d < samples) ring.push(repaired[(row + d) * samples + ncRight]);
          }
        }
        if (ring.length < 8) continue;
        ring.sort((a, b) => a - b);
        const trim = Math.min(2, Math.floor(ring.length / 8));
        const low = ring[trim];
        const high = ring[ring.length - 1 - trim];
        const margin = Math.max(clusterMarginMin, (high - low) * 0.5);
        if (height <= high + margin && height >= low - margin) continue;
        // Require opposite-sign overshoot strictly inside the outer ring (true ringing).
        let hasOpposite = false;
        const needLow = height > high + margin;
        for (let dr = -ringingWindow; dr <= ringingWindow && !hasOpposite; dr++) {
          const nr = row + dr;
          if (nr < 0 || nr >= samples) continue;
          for (let dc = -ringingWindow; dc <= ringingWindow; dc++) {
            const nc = col + dc;
            if (nc < 0 || nc >= samples) continue;
            const value = repaired[nr * samples + nc];
            if (needLow ? value < low - margin * 0.6 : value > high + margin * 0.6) {
              hasOpposite = true;
              break;
            }
          }
        }
        if (hasOpposite) {
          flagged[index] = 1;
          candidates.push(index);
        }
      }
    }
    if (!candidates.length) break;
    const next = repaired.slice();
    for (const index of candidates) {
      const row = Math.floor(index / samples);
      const col = index % samples;
      neighbors.length = 0;
      for (let dr = -ringRadius; dr <= ringRadius; dr++) {
        const nr = row + dr;
        if (nr < 0 || nr >= samples) continue;
        for (let dc = -ringRadius; dc <= ringRadius; dc++) {
          const nc = col + dc;
          if (nc < 0 || nc >= samples || flagged[nr * samples + nc]) continue;
          if (Math.max(Math.abs(dr), Math.abs(dc)) < 2) continue;
          neighbors.push(repaired[nr * samples + nc]);
        }
      }
      if (!neighbors.length) continue;
      neighbors.sort((a, b) => a - b);
      const middle = Math.floor(neighbors.length / 2);
      next[index] = neighbors.length % 2
        ? neighbors[middle]
        : (neighbors[middle - 1] + neighbors[middle]) / 2;
    }
    repaired.set(next);
  }
  return repaired;
}

function tileContext() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = samples;
  return canvas.getContext('2d', { willReadFrequently: true });
}

function readWaterMask(data) {
  const context = tileContext();
  const layer = new VectorTile(new PbfReader(data)).layers.water;
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer.feature(i);
    if (!isWaterPolygon(feature)) continue;
    const scale = samples / feature.extent;
    context.beginPath();
    for (const ring of feature.loadGeometry()) {
      if (!ring.length) continue;
      context.moveTo(ring[0].x * scale, ring[0].y * scale);
      for (let j = 1; j < ring.length; j++) context.lineTo(ring[j].x * scale, ring[j].y * scale);
      context.closePath();
    }
    context.fill('evenodd');
  }
  const mask = context.getImageData(0, 0, samples, samples).data;
  // Lake polygons travel with the mask so lakes get one level each (#1443).
  mask.lakes = readLakeFeatures(layer, isWaterPolygon);
  return mask;
}

const viewportSize = new THREE.Vector2();
const viewProjection = new THREE.Matrix4();
const imageryFrustum = new THREE.Frustum();
const detailTileLimit = 6;
const highDetailTileLimit = 3;
const ultraDetailTileLimit = 1;
const defaultAnisotropy = 8;
const detailHoldMs = 1000;
const detailFadeMs = 350;
const detailEdgeWidth = 0.035;
// Fraction of a tile over which wet detail imagery meets its base colour at an edge
// shared with another detail level (#1372); about 3.9 km of a zoom-11 tile at Incheon.
const wetEdgeWidth = '0.25';
const imageryNeighbors = [[-1, 0], [0, -1], [1, 0], [0, 1]];
const tileSphere = new THREE.Sphere();
const grainEye = new THREE.Vector3();
const viewCenter = new THREE.Vector3();

export function isExampleTileUrl(url) {
  return typeof url !== 'string'
    || url.includes('://packs.example/')
    || url.includes('://raw.githubusercontent.com/example/');
}

function projectedTilePixels(mesh, camera, viewportHeight) {
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  mesh.updateWorldMatrix(true, false);
  tileSphere.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
  if (!imageryFrustum.intersectsSphere(tileSphere)) return 0;
  viewCenter.copy(tileSphere.center).applyMatrix4(camera.matrixWorldInverse);
  const depth = Math.max(camera.near, -viewCenter.z);
  return Math.min(viewportHeight * 2, tileSphere.radius * camera.projectionMatrix.elements[5] * viewportHeight / depth);
}

/** Shader defines of a streamed tile material for a render quality preset. */
export function terrainMaterialDefines(quality) {
  const resolved = resolveRenderQuality(quality);
  return {
    QUALITY_ULTRALOW: resolved === 'ultraLow' ? 1 : 0,
    QUALITY_PERFORMANCE: resolved === 'performance' ? 1 : 0,
    QUALITY_HIGH: resolved === 'high' ? 1 : 0,
    TERRAIN_MATERIAL_DETAIL: terrainMaterialDetailLevel(RENDER_QUALITY[resolved].terrainMaterialDetail),
  };
}

const detailNames = Object.fromEntries(Object.entries(TERRAIN_MATERIAL_DETAIL_LEVELS).map(([name, level]) => [level, name]));

export function applyTerrainMaterialQuality(material, quality) {
  const next = terrainMaterialDefines(quality);
  if (!material.defines) material.defines = {};
  if (Object.entries(next).some(([name, value]) => material.defines[name] !== value)) {
    Object.assign(material.defines, next);
    material.needsUpdate = true;
  }
}

function terrainMaterial(detail, distanceFade, quality = 'balanced', seaPalette = null, grain = null, demShadowAtlas = null, viirsNightLights = null, nearImageryAtlas = null) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.defines = terrainMaterialDefines(quality);
  const useDemShadow = Boolean(demShadowAtlas);
  const useViirsNight = Boolean(viirsNightLights) && !material.defines.QUALITY_ULTRALOW && !material.defines.QUALITY_PERFORMANCE;
  const useNearImagery = Boolean(nearImageryAtlas) && !material.defines.QUALITY_ULTRALOW && !material.defines.QUALITY_PERFORMANCE;
  if (useDemShadow) material.defines.TERRAIN_DEM_SHADOW = 1;
  if (useViirsNight) material.defines.TERRAIN_VIIRS_NIGHT = 1;
  if (useNearImagery) material.defines.TERRAIN_NEAR_IMAGERY = 1;
  // One program per imagery path and ground-layer detail; presets that share both share it.
  material.customProgramCacheKey = () => (
    material.defines?.QUALITY_ULTRALOW === 1 ? 'open-world-terrain-ultralow'
      : material.defines?.QUALITY_PERFORMANCE === 1 ? 'open-world-terrain-performance'
        : material.defines?.QUALITY_HIGH === 1 ? 'open-world-terrain-high'
          : 'open-world-terrain-standard'
  ) + `-${detailNames[material.defines?.TERRAIN_MATERIAL_DETAIL] ?? 'off'}`
    + (seaPalette ? '-sea-palette' : '')
    + (material.defines?.TERRAIN_DEM_SHADOW && material.defines?.QUALITY_HIGH === 1 ? '-dem-shadow' : '');
  material.onBeforeCompile = shader => {
    shader.uniforms.terrainBaseMap = detail.base;
    shader.uniforms.terrainDetailEdges = detail.edges;
    shader.uniforms.terrainDetailCorners = detail.corners;
    shader.uniforms.terrainDetailMap = detail.map;
    shader.uniforms.terrainDetailBlend = detail.blend;
    shader.uniforms.terrainDistanceFade = distanceFade;
    shader.uniforms.terrainSeaColor = { value: new THREE.Color(seaPalette?.shallowColor ?? 0x426982) };
    if (useNearImagery) {
      shader.uniforms.uNearImageryMap = nearImageryAtlas.uniforms.uNearImageryMap;
      shader.uniforms.uNearImageryBounds = nearImageryAtlas.uniforms.uNearImageryBounds;
      shader.uniforms.uNearImageryBlend = nearImageryAtlas.uniforms.uNearImageryBlend;
    }
    shader.vertexShader = `
      #if (defined(QUALITY_ULTRALOW) && QUALITY_ULTRALOW == 1) || (defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1)
      #else
        varying vec3 vTerrainViewPosition;
        #if defined(TERRAIN_NEAR_IMAGERY) && TERRAIN_NEAR_IMAGERY == 1
          varying vec2 vTerrainLocalXZ;
        #endif
      #endif
      attribute float terrainWet;
      varying float vTerrainWet;
      ${seaPalette ? 'varying float vTerrainBelowSea;' : ''}
    ` + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      ${seaPalette ? 'vTerrainBelowSea = float(transformed.y < -1.05);' : ''}
      transformed.y = max(transformed.y, ${OPEN_WORLD_RENDER_MIN_Y.toFixed(2)});`,
    ).replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      #if (defined(QUALITY_ULTRALOW) && QUALITY_ULTRALOW == 1) || (defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1)
      #else
        vTerrainViewPosition = mvPosition.xyz;
        #if defined(TERRAIN_NEAR_IMAGERY) && TERRAIN_NEAR_IMAGERY == 1
          vTerrainLocalXZ = transformed.xz;
        #endif
      #endif
      vTerrainWet = terrainWet;`,
    );
    shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
      #include <clipping_planes_fragment>
      ${seaPalette ? `// Bathymetry must not cover the ocean when DEM and imagery tiles arrive.
      // Keep mixed shoreline triangles and the low coastal shelf.
      if (vTerrainBelowSea > 0.999) discard;` : ''}
      #if (defined(QUALITY_ULTRALOW) && QUALITY_ULTRALOW == 1) || (defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1)
      #else
        if (terrainDistanceFade > 0.0) {
          // Dither coverage so the ocean/sky shows through while terrain retains opaque depth writes.
          float distanceM = length(vTerrainViewPosition);
          if (distanceM > 26000.0) {
            float fade = terrainDistanceFade * smoothstep(26000.0, 32000.0, distanceM);
            float threshold = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
            if (fade > threshold) discard;
          }
        }
      #endif
    `);
    shader.fragmentShader = `varying float vTerrainWet;
uniform vec3 terrainSeaColor;
${seaPalette ? 'varying float vTerrainBelowSea;' : ''}
` + shader.fragmentShader;
    // Tint wet tiles after base/detail imagery is blended: zoom levels are captured at
    // different tides, so tinting only the base let detail tiles leave straight seams at sea.
    const seaTint = seaPalette ? `if (vTerrainWet > 0.5) {
            diffuseColor.rgb = mix(diffuseColor.rgb, terrainSeaColor.rgb, 0.82);
          }` : '';
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      #ifdef USE_MAP
        #if defined(QUALITY_ULTRALOW) && QUALITY_ULTRALOW == 1
          if (terrainDetailBlend > 0.0) {
            diffuseColor = mix(diffuseColor, terrainDetailTexel(vMapUv, vTerrainWet), terrainDetailBlend);
          }
          ${seaTint}
        #elif defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1
          if (terrainDetailBlend > 0.0) {
            diffuseColor = mix(diffuseColor, terrainDetailTexel(vMapUv, vTerrainWet), terrainDetailBlend);
            vec4 edgeDistances = vec4(vMapUv.x, 1.0 - vMapUv.y, 1.0 - vMapUv.x, vMapUv.y);
            vec4 proximity = 1.0 - smoothstep(0.0, ${detailEdgeWidth}, edgeDistances);
            float centerX = 1.0 - proximity.x - proximity.z;
            float centerY = 1.0 - proximity.y - proximity.w;
            vec4 edgeWeights = proximity * vec4(centerY, centerX, centerY, centerX);
            vec4 cornerWeights = proximity * proximity.yzwx;
            float edgeBlend = dot(terrainDetailEdges, edgeWeights) + dot(terrainDetailCorners, cornerWeights);
            vec2 uvDx = dFdx(vMapUv);
            vec2 uvDy = dFdy(vMapUv);
            if (edgeBlend > 0.0) {
              diffuseColor = mix(diffuseColor, textureGrad(terrainBaseMap, vMapUv, uvDx, uvDy), edgeBlend);
            }
          }
          ${seaTint}
          // Fast contrast boost with 2 MADs instead of transcendental pow(x, 1.08)
          diffuseColor.rgb = diffuseColor.rgb * (diffuseColor.rgb * 0.16 + 0.88);
        #else
          vec3 unsharpBaseCenter = diffuseColor.rgb;
          vec3 unsharpDetailCenter = diffuseColor.rgb;
          float unsharpEdgeBlend = 0.0;
          float nearImageryWeight = 0.0;
          if (terrainDetailBlend > 0.0) {
            vec4 detailTexel = terrainDetailTexel(vMapUv, vTerrainWet);
            unsharpDetailCenter = detailTexel.rgb;
            diffuseColor = mix(diffuseColor, detailTexel, terrainDetailBlend);
            vec4 edgeDistances = vec4(vMapUv.x, 1.0 - vMapUv.y, 1.0 - vMapUv.x, vMapUv.y);
            vec4 proximity = 1.0 - smoothstep(0.0, ${detailEdgeWidth}, edgeDistances);
            float centerX = 1.0 - proximity.x - proximity.z;
            float centerY = 1.0 - proximity.y - proximity.w;
            vec4 edgeWeights = proximity * vec4(centerY, centerX, centerY, centerX);
            vec4 cornerWeights = proximity * proximity.yzwx;
            float edgeBlend = dot(terrainDetailEdges, edgeWeights) + dot(terrainDetailCorners, cornerWeights);
            vec2 uvDx = dFdx(vMapUv);
            vec2 uvDy = dFdy(vMapUv);
            if (edgeBlend > 0.0) {
              unsharpEdgeBlend = edgeBlend;
              diffuseColor = mix(diffuseColor, textureGrad(terrainBaseMap, vMapUv, uvDx, uvDy), edgeBlend);
            }
          }
          #if defined(TERRAIN_NEAR_IMAGERY) && TERRAIN_NEAR_IMAGERY == 1
            if (uNearImageryBlend > 0.001) {
              vec2 nearUv = vec2(
                (vTerrainLocalXZ.x - uNearImageryBounds.x) * uNearImageryBounds.z,
                1.0 - (vTerrainLocalXZ.y - uNearImageryBounds.y) * uNearImageryBounds.w
              );
              if (nearUv.x > 0.0 && nearUv.x < 1.0 && nearUv.y > 0.0 && nearUv.y < 1.0) {
                float nearEdge = min(min(nearUv.x, 1.0 - nearUv.x), min(nearUv.y, 1.0 - nearUv.y));
                nearImageryWeight = uNearImageryBlend * smoothstep(0.0, ${NEAR_IMAGERY_EDGE_FADE.toFixed(2)}, nearEdge);
                vec4 nearTexel = texture2D(uNearImageryMap, nearUv);
                diffuseColor.rgb = mix(diffuseColor.rgb, nearTexel.rgb, nearImageryWeight);
              }
            }
          #endif
          ${seaTint}
          // Restore natural micro-contrast and chroma of baked satellite imagery.
          float camDistM = length(vTerrainViewPosition);
          vec2 satGradXZ = vec2(0.0);
          #if defined(QUALITY_HIGH) && QUALITY_HIGH == 1
            vec2 sharpDx = dFdx(vMapUv) * 0.84;
            vec2 sharpDy = dFdy(vMapUv) * 0.84;
            if (vTerrainWet < 0.5) {
              float baseSharpFade = (1.0 - smoothstep(24000.0, 78000.0, camDistM)) * (1.0 - nearImageryWeight);
              float effectiveBaseWeight = 1.0 - terrainDetailBlend * (1.0 - unsharpEdgeBlend);
              if (effectiveBaseWeight > 0.01 && baseSharpFade > 0.01) {
                float baseTexels = float(textureSize(map, 0).x);
                vec2 baseGrad = vec2(0.0);
                float baseDetail = terrainImageryUnsharp(map, vMapUv, unsharpBaseCenter, baseTexels, sharpDx, sharpDy, baseGrad);
                satGradXZ = baseGrad * 0.82;
                diffuseColor.rgb *= 1.0 + baseDetail * baseSharpFade * 0.9 * effectiveBaseWeight;
              }
              if (terrainDetailBlend > 0.01) {
                float detailSharpFade = (1.0 - smoothstep(16000.0, 48000.0, camDistM)) * (1.0 - nearImageryWeight);
                if (detailSharpFade > 0.01) {
                  float detailTexels = float(textureSize(terrainDetailMap, 0).x);
                  vec2 detailGrad = vec2(0.0);
                  float detailAmount = terrainImageryUnsharp(terrainDetailMap, vMapUv, unsharpDetailCenter, detailTexels, sharpDx, sharpDy, detailGrad);
                  satGradXZ = mix(satGradXZ, detailGrad, terrainDetailBlend);
                  diffuseColor.rgb *= 1.0 + detailAmount * detailSharpFade * terrainDetailBlend;
                }
              }
            }
          #endif
          vec2 terrainSatGrad = clamp(satGradXZ, vec2(-0.26), vec2(0.26)) * (1.0 - smoothstep(22000.0, 88000.0, camDistM)) * (1.0 - step(0.5, vTerrainWet));
          float satLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          diffuseColor.rgb = mix(vec3(satLuma), diffuseColor.rgb, 1.14);
          diffuseColor.rgb = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(1.08));
        #endif
      #else
        ${seaTint}
      #endif
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `
      #include <normal_fragment_maps>
      #if (defined(QUALITY_ULTRALOW) && QUALITY_ULTRALOW == 1) || (defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1)
      #else
        #ifdef USE_MAP
          if (dot(terrainSatGrad, terrainSatGrad) > 1e-6) {
            // World-space satellite luminance gradient bump (zero extra texture taps).
            vec3 satBumpWorld = vec3(-terrainSatGrad.x * 1.35, 0.0, -terrainSatGrad.y * 1.35);
            vec3 satBumpView = mat3(viewMatrix) * satBumpWorld;
            normal = normalize(normal + satBumpView * 0.22);
          }
        #endif
      #endif
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `
      #include <lights_fragment_end>
      #ifdef USE_MAP
        // Satellite tiles already carry baked overhead illumination. Trim excess
        // ambient washout and direct over-exposure while keeping sunset/night/cloud shading.
        reflectedLight.indirectDiffuse *= 0.68;
        reflectedLight.directDiffuse *= 0.88;
      #endif
      #if (defined(QUALITY_ULTRALOW) && QUALITY_ULTRALOW == 1) || (defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1)
      #else
        #if defined(FLIGHT_HEIGHT_FOG) && defined(FOG_EXP2)
          // Project real 3D cloud deck optical depth onto ground direct sunlight.
          vec3 shadowWorldPos = cameraPosition + vFogOffset;
          reflectedLight.directDiffuse *= cloudSunTransmittance(shadowWorldPos);
          #if defined(QUALITY_HIGH) && QUALITY_HIGH == 1 && defined(TERRAIN_DEM_SHADOW)
            if (vTerrainWet < 0.5) {
              reflectedLight.directDiffuse *= sampleTerrainDemSun(shadowWorldPos.xz, uAirSun.xyz);
            }
          #endif
          #if defined(USE_MAP) && defined(TERRAIN_VIIRS_NIGHT)
            reflectedLight.indirectDiffuse += sampleViirsNightEmission(shadowWorldPos.xz, uAirSun.xyz, 1.0 - step(0.5, vTerrainWet), dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)));
          #endif
        #endif
      #endif
    `);
    shader.fragmentShader = `
      uniform sampler2D terrainBaseMap;
      uniform vec4 terrainDetailEdges;
      uniform vec4 terrainDetailCorners;
      uniform sampler2D terrainDetailMap;
      uniform float terrainDetailBlend;
      #if (defined(QUALITY_ULTRALOW) && QUALITY_ULTRALOW == 1) || (defined(QUALITY_PERFORMANCE) && QUALITY_PERFORMANCE == 1)
      #else
        uniform float terrainDistanceFade;
        varying vec3 vTerrainViewPosition;
        #if defined(TERRAIN_NEAR_IMAGERY) && TERRAIN_NEAR_IMAGERY == 1
          uniform sampler2D uNearImageryMap;
          uniform vec4 uNearImageryBounds;
          uniform float uNearImageryBlend;
          varying vec2 vTerrainLocalXZ;
        #endif
        // 4-tap anisotropic unsharp mask + luminance gradient (reuses already-sampled center texel).
        float terrainImageryUnsharp(sampler2D tex, vec2 uv, vec3 center, float texSize, vec2 dx, vec2 dy, out vec2 gradXZ) {
          vec3 lumaWeights = vec3(0.2126, 0.7152, 0.0722);
          float safeSize = max(texSize, 1.0);
          vec2 radius = clamp(max(abs(dx), abs(dy)) * 1.15, vec2(1.2 / safeSize), vec2(6.0 / safeSize));
          vec3 tapN = textureGrad(tex, uv - vec2(0.0, radius.y), dx, dy).rgb;
          vec3 tapS = textureGrad(tex, uv + vec2(0.0, radius.y), dx, dy).rgb;
          vec3 tapE = textureGrad(tex, uv + vec2(radius.x, 0.0), dx, dy).rgb;
          vec3 tapW = textureGrad(tex, uv - vec2(radius.x, 0.0), dx, dy).rgb;
          vec3 avg4 = (tapN + tapS + tapE + tapW) * 0.25;
          gradXZ = vec2(dot(tapE - tapW, lumaWeights), dot(tapS - tapN, lumaWeights));
          float luma = dot(center, lumaWeights);
          float contrast = (luma - dot(avg4, lumaWeights)) / (luma + 0.028);
          return clamp(contrast * 0.61, -0.16, 0.24);
        }
      #endif
      // Imagery zoom levels are captured on different days and tides, so at sea a
      // detail tile beside a coarser one met it in a straight line (#1372). Wet ground
      // keeps its own detail colour inside the tile, but toward an edge shared with
      // another detail level it takes the base tile's local colour, which both sides
      // reach at the edge. The band is wide because sea is seen at grazing angles.
      // Both colours are averaged over one footprint of two base texels or one pixel,
      // and the texture is a bounded ratio: a tide line inside the detail image would
      // otherwise leave a dark undershoot as wide as that footprint.
      float terrainWetEdgeBlend(vec2 uv) {
        vec4 edgeDistances = vec4(uv.x, 1.0 - uv.y, 1.0 - uv.x, uv.y);
        vec4 proximity = 1.0 - smoothstep(0.0, ${wetEdgeWidth}, edgeDistances);
        float centerX = 1.0 - proximity.x - proximity.z;
        float centerY = 1.0 - proximity.y - proximity.w;
        return clamp(dot(terrainDetailEdges, proximity * vec4(centerY, centerX, centerY, centerX))
          + dot(terrainDetailCorners, proximity * proximity.yzwx), 0.0, 1.0);
      }
      vec4 terrainDetailTexel(vec2 uv, float wet) {
        vec4 detail = texture2D(terrainDetailMap, uv);
        vec2 uvDx = dFdx(uv);
        vec2 uvDy = dFdy(uv);
        float harmonize = min(max(wet, 0.0), 1.0) * terrainWetEdgeBlend(uv);
        if (harmonize > 0.0) {
          float baseTexels = float(textureSize(terrainBaseMap, 0).x);
          float detailLod = log2(max(float(textureSize(terrainDetailMap, 0).x) / baseTexels, 1.0));
          float baseLod = log2(max(max(length(uvDx), length(uvDy)) * baseTexels, 1.0)) + 1.0;
          vec3 baseMean = textureLod(terrainBaseMap, uv, baseLod).rgb;
          vec3 detailMean = textureLod(terrainDetailMap, uv, baseLod + detailLod).rgb;
          vec3 texture = clamp(detail.rgb / max(detailMean, vec3(0.004)), vec3(0.8), vec3(1.25));
          detail.rgb = mix(detail.rgb, baseMean * texture, harmonize);
        }
        return detail;
      }
    ` + shader.fragmentShader;
    if (grain) installTerrainDetail(shader, grain);
    if (!material.defines.QUALITY_ULTRALOW && !material.defines.QUALITY_PERFORMANCE) {
      addTerrainAirLight(shader);
    }
    if (useViirsNight) installViirsNightLights(shader, viirsNightLights);
    if (useDemShadow) installTerrainDemShadow(shader, demShadowAtlas);
  };
  return material;
}

function imageryTexture(image, anisotropy = defaultAnisotropy) {
  const texture = new THREE.Texture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}

function disposeImageryTexture(texture) {
  if (!texture) return;
  if (typeof texture.image?.close === 'function') texture.image.close();
  texture.dispose();
}

function parentImageryTexture(image, x, y, anisotropy) {
  const sourceWidth = image?.naturalWidth ?? image?.width;
  const sourceHeight = image?.naturalHeight ?? image?.height;
  if (typeof document !== 'undefined' && Number.isFinite(sourceWidth) && Number.isFinite(sourceHeight)
    && sourceWidth >= 2 && sourceHeight >= 2) {
    // Crop in pixel space so the base texture keeps identity UVs; the detail
    // atlas shares vMapUv and must not inherit the parent quadrant transform.
    const size = Math.min(sourceWidth, sourceHeight) / 2;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    canvas.getContext('2d').drawImage(image, (x % 2) * size, (y % 2) * size, size, size, 0, 0, size, size);
    return imageryTexture(canvas, anisotropy);
  }
  // Node/texture-only fallback where canvas drawing is unavailable.
  const texture = imageryTexture(image, anisotropy);
  texture.repeat.set(0.5, 0.5);
  texture.offset.set((x % 2) * 0.5, (y % 2 === 0) ? 0.5 : 0);
  return texture;
}

function installFarTerrainShader(material, opacity) {
  material.onBeforeCompile = shader => {
    shader.uniforms.farTerrainOpacity = opacity;
    shader.vertexShader = `
      varying float vFarTerrainHeight;
      varying vec3 vFarTerrainViewPosition;
    ` + shader.vertexShader
      .replace('#include <project_vertex>', `
        vFarTerrainHeight = transformed.y;
        vec2 offset = (modelMatrix * vec4(transformed, 1.0)).xz - cameraPosition.xz;
        transformed.y -= dot(offset, offset) / ${(2 * EARTH_RADIUS_M).toFixed(1)};
        #include <project_vertex>
        vFarTerrainViewPosition = mvPosition.xyz;
      `);
    shader.fragmentShader = `
      uniform float farTerrainOpacity;
      varying float vFarTerrainHeight;
      varying vec3 vFarTerrainViewPosition;
    ` + shader.fragmentShader
      .replace('#include <clipping_planes_fragment>', `
        #include <clipping_planes_fragment>
        float distanceM = length(vFarTerrainViewPosition);
        float coverage = farTerrainOpacity * smoothstep(0.0, 15.0, vFarTerrainHeight)
          * smoothstep(22000.0, 26000.0, distanceM)
          * (1.0 - smoothstep(115000.0, 155000.0, distanceM));
        if (coverage <= 0.0) discard;
      `)
      .replace('#include <logdepthbuf_fragment>', `
        #include <logdepthbuf_fragment>
        #if defined(USE_LOGDEPTHBUF)
        // Reserve a depth range behind foreground scenery while retaining the order
        // of the backdrop's own surfaces. Both passes must compute identical depth.
        gl_FragDepth = 0.995 + 0.004 * clamp(-vFarTerrainViewPosition.z / ${highAltitudeClipM.toFixed(1)}, 0.0, 1.0);
        #endif
      `)
      .replace('#include <opaque_fragment>', `
        diffuseColor.a *= coverage;
        #include <opaque_fragment>
      `);
  };
}

function subtractRectangle(polygon, [west, north, east, south]) {
  const bounds = [[0, west, -1], [0, east, 1], [2, north, -1], [2, south, 1]];
  const outside = [];
  let inside = polygon;
  for (const [axis, limit, side] of bounds) {
    if (!inside.length) break;
    const piece = clipSide(inside, axis, limit, side);
    if (piece.length >= 3) outside.push(piece);
    inside = clipSide(inside, axis, limit, -side);
  }
  return outside;
}

// A runway strip is a rotated rectangle, so the axis-aligned subtractRectangle
// path cannot carve it out of a terrain triangle. Keep the half-plane outside
// each edge; the centroid decides which side is the strip interior.
function clipLine(polygon, nx, nz, limit) {
  const clipped = [];
  let a = polygon.at(-1);
  for (const b of polygon) {
    const da = nx * a[0] + nz * a[2] - limit;
    const db = nx * b[0] + nz * b[2] - limit;
    if ((da >= 0) !== (db >= 0)) {
      const weight = da / (da - db);
      clipped.push(a.map((value, index) => THREE.MathUtils.lerp(value, b[index], weight)));
    }
    if (db >= 0) clipped.push(b);
    a = b;
  }
  return clipped;
}

function subtractConvexPolygon(polygon, cut) {
  const cx = cut.reduce((sum, point) => sum + point[0], 0) / cut.length;
  const cz = cut.reduce((sum, point) => sum + point[1], 0) / cut.length;
  const outside = [];
  let inside = polygon;
  for (let i = 0; i < cut.length && inside.length; i++) {
    const a = cut[i];
    const b = cut[(i + 1) % cut.length];
    let nx = b[1] - a[1];
    let nz = -(b[0] - a[0]);
    const offset = nx * a[0] + nz * a[1];
    if (nx * cx + nz * cz > offset) {
      nx = -nx;
      nz = -nz;
    }
    const limit = nx * a[0] + nz * a[1];
    const piece = clipLine(inside, nx, nz, limit);
    if (piece.length >= 3) outside.push(piece);
    inside = clipLine(inside, -nx, -nz, -limit);
  }
  return outside;
}

function projectLocalImagery(sources, coordinate) {
  return sources.map(source => {
    const { position, normal } = source.attributes;
    const vertices = Array.from({ length: position.count }, (_, i) => {
      const px = position.getX(i), pz = position.getZ(i);
      const tile = coordinate(px, pz);
      return [px, position.getY(i), pz, tile.x + tile.fx, tile.y + tile.fy,
        normal.getX(i), normal.getY(i), normal.getZ(i)];
    });
    return { vertices, triangles: source.index.array };
  });
}

// Keep the local DEM and terrace triangles, with the same Mercator UVs as
// the surrounding tile. Both meshes share that tile's imagery and LOD.
// userData keeps each output triangle's source-triangle centroid, so the
// near-camera silhouette patch can take over whole source triangles.
export function buildLocalImageryGeometry(sources, x, y) {
  const positions = [], normals = [], uvs = [], indices = [], centroids = [];
  for (const { vertices, triangles } of sources) {
    for (let i = 0; i < triangles.length; i += 3) {
      const source = [vertices[triangles[i]], vertices[triangles[i + 1]], vertices[triangles[i + 2]]];
      const polygon = clipToTile(source, x, y);
      if (polygon.length < 3) continue;
      const cx = (source[0][0] + source[1][0] + source[2][0]) / 3;
      const cz = (source[0][2] + source[1][2] + source[2][2]) / 3;
      const first = positions.length / 3;
      for (const [px, py, pz, u, v, nx, ny, nz] of polygon) {
        positions.push(px, py, pz);
        uvs.push(u - x, y + 1 - v);
        normals.push(nx, ny, nz);
      }
      for (let j = 1; j < polygon.length - 1; j++) {
        indices.push(first, first + j, first + j + 1);
        centroids.push(cx, cz);
      }
    }
  }
  if (!indices.length) return null;
  const geometry = new THREE.BufferGeometry();
  const fullIndex = new Uint32Array(indices);
  // excludeSourceRect rewrites this copy in place, so recentring the patch
  // updates one GPU index buffer instead of allocating a new one per tile.
  geometry.setIndex(new THREE.BufferAttribute(fullIndex.slice(), 1));
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.userData.fullIndex = fullIndex;
  geometry.userData.sourceCentroids = new Float32Array(centroids);
  return geometry;
}

// Split clipped edges at every local mesh vertex so both sides interpolate
// the same piecewise-linear height, including between Mercator grid vertices.
function stitchLocalEdge(piece, local) {
  const { size, segments, geometry } = local;
  const half = size / 2;
  const step = size / segments;
  const width = segments + 1;
  const positions = geometry.attributes.position;
  const stitched = [];
  let joined = false;
  for (let i = 0; i < piece.length; i++) {
    const a = [...piece[i]];
    const b = piece[(i + 1) % piece.length];
    stitched.push(a);
    for (const axis of [0, 2]) {
      if (Math.abs(Math.abs(a[axis]) - half) > 1e-6) continue;
      const along = 2 - axis;
      const edge = a[axis] < 0 ? 0 : segments;
      const height = n => positions.getY(axis === 0 ? n * width + edge : edge * width + n);
      const index = value => THREE.MathUtils.clamp((value + half) / step, 0, segments);
      if (Math.abs(a[along]) <= half + 1e-6) {
        const t = index(a[along]);
        const n = Math.min(Math.floor(t), segments - 1);
        a[1] = THREE.MathUtils.lerp(height(n), height(n + 1), t - n);
        joined = true;
      }
      if (Math.abs(a[axis] - b[axis]) > 1e-6 || a[along] === b[along]) continue;
      const direction = Math.sign(b[along] - a[along]);
      const start = (a[along] + half) / step;
      const first = direction > 0
        ? Math.max(0, Math.floor(start) + 1)
        : Math.min(segments, Math.ceil(start) - 1);
      for (let n = first; n >= 0 && n <= segments; n += direction) {
        const value = -half + n * step;
        const fraction = (value - a[along]) / (b[along] - a[along]);
        if (fraction <= 1e-8 || fraction >= 1 - 1e-8) break;
        const vertex = a.map((item, j) => THREE.MathUtils.lerp(item, b[j], fraction));
        vertex[1] = height(n);
        stitched.push(vertex);
        joined = true;
      }
    }
  }
  return joined ? stitched : null;
}

export function buildOpenTerrainTile({ x, y, raster, east, south, southeast, water, project,
  protectedAreas = [], blendHeight, localSurface, runwayCutouts = [], level = zoom, subdivisions = segments }) {
  const bounds = projectedBounds(x, y, project, level);
  const segments = subdivisions;
  const stride = segments + 1;
  const sampleStep = samples / segments;
  const overlaps = protectedAreas.filter(([west, north, east, south]) =>
    west < bounds[2] && east > bounds[0] && north < bounds[3] && south > bounds[1]);
  const vertices = [];
  const indices = [];
  const cellOffsets = overlaps.length || runwayCutouts.length
    ? new Uint32Array(segments ** 2 + 1) : null;
  const mapCoordinates = [];
  const colors = [];
  const wetness = [];
  const rawHeights = [];
  const appendVertex = ([localX, height, localZ, u, v, wet, sourceHeight], rawHeight = sourceHeight ?? height) => {
    const index = vertices.length / 3;
    vertices.push(localX, height, localZ);
    rawHeights.push(rawHeight);
    mapCoordinates.push(u, 1 - v);
    const groundColor = terrainVertexColor(height, wet >= 0.5);
    colors.push(groundColor.r, groundColor.g, groundColor.b);
    wetness.push(wet >= 0.5 ? 1 : 0);
    return index;
  };
  const data = [raster, east, south, southeast];
  for (let row = 0; row < stride; row++) {
    for (let col = 0; col < stride; col++) {
      const u = col / segments;
      const v = row / segments;
      const source = data[Number(u === 1) + 2 * Number(v === 1)];
      const height = source[(row * sampleStep) % samples * samples + (col * sampleStep) % samples];
      const { latitude, longitude } = tileToWgs84(x + u, y + v, level);
      const [localX, localZ] = project(latitude, longitude);
      const waterMaskWet = (water?.[(Math.min(row * sampleStep, samples - 1) * samples + Math.min(col * sampleStep, samples - 1)) * 4 + 3] ?? 0) >= 128;
      const wet = water ? waterMaskWet : height <= 0;
      appendVertex([localX, blendHeight?.(localX, localZ, height) ?? height, localZ, u, v, Number(wet)], height);
    }
  }
  for (let row = 0; row < segments; row++) {
    for (let col = 0; col < segments; col++) {
      if (cellOffsets) cellOffsets[row * segments + col] = indices.length;
      const nw = row * stride + col;
      for (const triangle of [[nw, nw + stride, nw + 1], [nw + stride + 1, nw + 1, nw + stride]]) {
        let pieces = null;
        for (const area of overlaps) {
          const xs = triangle.map(index => vertices[index * 3]);
          const zs = triangle.map(index => vertices[index * 3 + 2]);
          if (Math.max(...xs) <= area[0] || Math.min(...xs) >= area[2]
            || Math.max(...zs) <= area[1] || Math.min(...zs) >= area[3]) continue;
          if (triangle.every((_, i) => contains(area, xs[i], zs[i]))) {
            pieces = [];
            break;
          }
          pieces ??= [triangle.map(index => [...vertices.slice(index * 3, index * 3 + 3),
            mapCoordinates[index * 2], 1 - mapCoordinates[index * 2 + 1], Number(vertices[index * 3 + 1] <= 0), rawHeights[index]])];
          pieces = pieces.flatMap(piece => subtractRectangle(piece, area));
        }
        if (!pieces && runwayCutouts.length) {
          const xs = triangle.map(index => vertices[index * 3]);
          const zs = triangle.map(index => vertices[index * 3 + 2]);
          const touchesRunway = runwayCutouts.some(cut =>
            Math.max(...xs) >= cut.minX && Math.min(...xs) <= cut.maxX
            && Math.max(...zs) >= cut.minZ && Math.min(...zs) <= cut.maxZ);
          if (touchesRunway) {
            pieces = [triangle.map(index => [...vertices.slice(index * 3, index * 3 + 3),
              mapCoordinates[index * 2], 1 - mapCoordinates[index * 2 + 1], Number(vertices[index * 3 + 1] <= 0), rawHeights[index]])];
          }
        }
        if (pieces) for (const cut of runwayCutouts) {
          const xs = pieces.flatMap(piece => piece.map(vertex => vertex[0]));
          const zs = pieces.flatMap(piece => piece.map(vertex => vertex[2]));
          if (!xs.length || Math.max(...xs) < cut.minX || Math.min(...xs) > cut.maxX
            || Math.max(...zs) < cut.minZ || Math.min(...zs) > cut.maxZ) continue;
          pieces = pieces.flatMap(piece => subtractConvexPolygon(piece, cut.poly));
        }
        if (!pieces) indices.push(...triangle);
        else for (const piece of pieces) {
          const stitched = cellOffsets && localSurface && stitchLocalEdge(piece, localSurface);
          if (stitched) {
            // A center fan preserves the new edge segments when they are collinear.
            const center = appendVertex(piece[0].map((_, j) =>
              piece.reduce((sum, vertex) => sum + vertex[j], 0) / piece.length));
            const polygon = stitched.map(vertex => appendVertex(vertex));
            for (let i = 0; i < polygon.length; i++) {
              indices.push(center, polygon[i], polygon[(i + 1) % polygon.length]);
            }
          } else {
            const polygon = piece.map(vertex => appendVertex(vertex));
            for (let i = 1; i < polygon.length - 1; i++) indices.push(polygon[0], polygon[i], polygon[i + 1]);
          }
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('rawHeight', new THREE.Float32BufferAttribute(rawHeights, 1));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(mapCoordinates, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('terrainWet', new THREE.Float32BufferAttribute(wetness, 1));
  geometry.computeVertexNormals();
  if (cellOffsets) cellOffsets[cellOffsets.length - 1] = indices.length;
  return { geometry, water, cellOffsets };
}

// Keep every boundary sample so reduced tiles join full-resolution neighbors.
export function buildReducedTerrainGeometry(full) {
  if (full.attributes.position.count !== stride * stride || full.index.count !== segments * segments * 6) return null;
  const step = 4;
  const indices = [];
  for (let row = 0; row < segments; row += step) {
    for (let col = 0; col < segments; col += step) {
      const nw = row * stride + col;
      const sw = nw + step * stride;
      const se = sw + step;
      const ne = nw + step;
      if (row > 0 && col > 0 && row + step < segments && col + step < segments) {
        indices.push(nw, sw, ne, se, ne, sw);
        continue;
      }
      const ring = [nw];
      if (col === 0) for (let i = 1; i < step; i++) ring.push(nw + i * stride);
      ring.push(sw);
      if (row + step === segments) for (let i = 1; i < step; i++) ring.push(sw + i);
      ring.push(se);
      if (col + step === segments) for (let i = 1; i < step; i++) ring.push(se - i * stride);
      ring.push(ne);
      if (row === 0) for (let i = 1; i < step; i++) ring.push(ne - i);
      const center = nw + (step / 2) * (stride + 1);
      for (let i = 0; i < ring.length; i++) indices.push(center, ring[i], ring[(i + 1) % ring.length]);
    }
  }
  const reduced = new THREE.BufferGeometry();
  reduced.setIndex(indices);
  for (const [name, attribute] of Object.entries(full.attributes)) reduced.setAttribute(name, attribute);
  return reduced;
}

function heightOnTriangle(positions, x, z, a, b, c, heights) {
  const ax = positions.getX(a), az = positions.getZ(a);
  const bx = positions.getX(b) - ax, bz = positions.getZ(b) - az;
  const cx = positions.getX(c) - ax, cz = positions.getZ(c) - az;
  const determinant = bx * cz - bz * cx;
  const u = ((x - ax) * cz - (z - az) * cx) / determinant;
  const v = (bx * (z - az) - bz * (x - ax)) / determinant;
  if (!(u >= -0.0001 && v >= -0.0001 && u + v <= 1.0001)) return undefined;
  const yA = heights ? heights.getX(a) : positions.getY(a);
  const yB = heights ? heights.getX(b) : positions.getY(b);
  const yC = heights ? heights.getX(c) : positions.getY(c);
  return yA * (1 - u - v) + yB * u + yC * v;
}

export class OpenWorldTerrain {
  constructor({ origin, protectedAreas = [], insets = [], elevationCache, imageryCache, fallbackImagery = false, waterSource = waterArchive, localSurface, imageryBudget, world, quality = 'balanced', seaPalette = null }) {
    this.origin = {
      latitude: origin.latitude ?? origin.lat,
      longitude: origin.longitude ?? origin.lon,
    };
    this.renderQuality = resolveRenderQuality(quality);
    this.protectedAreas = protectedAreas;
    this._authority = createAuthorityZones(authorityZonesFromBounds(protectedAreas || []));
    this.insets = insets;
    this.localSurface = localSurface;
    this.world = world;
    this._runwayVisibilityKey = '';
    this.elevationCache = elevationCache ?? new TileCacheManager({ urlTemplate: elevationUrl });
    this.imageryCache = imageryCache ?? new TileCacheManager({ enableBrowserCache: false, maxMemoryTiles: 128, maxConcurrent: 6 });
    this.fallbackImageryCache = imageryCache && fallbackImagery
      ? new TileCacheManager({ enableBrowserCache: false, maxMemoryTiles: 128, maxConcurrent: 6 })
      : null;
    this.waterSource = waterSource;
    this.seaPalette = seaPalette;
    this.imageryBudget = {
      detailTileLimit: imageryBudget?.detailTileLimit ?? detailTileLimit,
      highDetailTileLimit: imageryBudget?.highDetailTileLimit ?? highDetailTileLimit,
      ultraDetailTileLimit: imageryBudget?.ultraDetailTileLimit ?? ultraDetailTileLimit,
      anisotropy: imageryBudget?.anisotropy ?? defaultAnisotropy,
    };
    this.grain = createTerrainDetailUniforms();
    this.demShadowAtlas = (this.renderQuality === 'high' || this.renderQuality === 'balanced')
      ? new TerrainDemShadowAtlas()
      : null;
    this.shoreAtlas = (this.renderQuality === 'high' || this.renderQuality === 'balanced')
      ? new ShoreDistanceAtlas()
      : null;
    const nearTiles = RENDER_QUALITY[this.renderQuality].nearImageryTiles ?? 0;
    this.nearImageryAtlas = (this.renderQuality === 'high' || this.renderQuality === 'balanced') && nearTiles > 0
      ? new NearImageryAtlas({
        project: (lat, lon) => this.project(lat, lon),
        getImagery: (level, x, y) => this.getImagery(level, x, y),
        tileCount: nearTiles,
        anisotropy: this.imageryBudget.anisotropy,
      })
      : null;
    // Lukla's anchor draws the same triangles as the streamed localMesh; let the
    // streamed surface (sharper imagery, ground layers) win wherever it has loaded.
    // The anchor gets no layers: under a logarithmic depth buffer it is shaded even
    // where the streamed surface hides it, so its shader must stay cheap.
    // The surface handed in may be the UnifiedWorld, which exposes Lukla's anchor as `mesh`.
    if (localSurface?.mesh?.isMesh) yieldToStreamedImagery(localSurface.mesh.material);
    this.group = new THREE.Group();
    this.group.name = 'Streaming open-world terrain';
    this.tiles = new Map();
    this.rasters = new Map();
    this.pending = new Map();
    this.retry = new Map();
    this.wanted = [];
    this.distanceFade = { value: 0 };
    this.farGroup = new THREE.Group();
    this.farGroup.visible = false;
    this.group.add(this.farGroup);
    this.farTiles = new Map();
    this.farRetry = new Map();
    this.farOpacity = { value: 0 };
    this.detailWanted = new Map();
    this.pendingDetail = null;
    this.pendingImagery = null;
    this.pendingWater = null;
    this.project = (latitude, longitude) => wgs84ToLocal(latitude, longitude, origin);
    this.viirsNightLights = (this.renderQuality === 'high' || this.renderQuality === 'balanced')
      ? new ViirsNightLights(this.origin, this.project)
      : null;
    this.lakes = new LakeRegistry({ project: this.project, zoom });
    // One native DEM sample at the origin, the shore margin near the camera.
    this.lakeNativeCell = 40075016.686 * Math.cos(this.origin.latitude * Math.PI / 180) / 2 ** zoom / samples;
    this.lakeWater = new LakeWater({ quality: this.renderQuality });
    this.group.add(this.lakeWater.group);
    if (localSurface) {
      const sources = Array.isArray(localSurface.geometries)
        ? localSurface.geometries
        : [localSurface.geometry, localSurface.localTerraceGeometry].filter(Boolean);
      this.localImagery = projectLocalImagery(sources,
        (x, z) => this.coordinate(x, z));
      // A raster anchor (Lukla) can be refined near the camera (#1321): the
      // patch replaces its grid triangles and carries its other sources along.
      const renderHeight = localSurface.renderHeight;
      if (typeof renderHeight === 'function' && localSurface.geometry?.attributes?.normal
        && localSurface.size > 0 && localSurface.segments > 0) {
        this.patchSurface = {
          size: localSurface.size,
          segments: localSurface.segments,
          geometry: localSurface.geometry,
          renderHeight: renderHeight.bind(localSurface),
          extraSources: this.localImagery.filter((_, i) => sources[i] !== localSurface.geometry),
        };
        this.anchorHole = localSurface.mesh?.isMesh ? installAnchorPatchHole(localSurface.mesh.material) : null;
      }
    }
    this.silhouettePatchM = RENDER_QUALITY[this.renderQuality].terrainSilhouettePatchM ?? 0;
    this.silhouettePatch = null;
    this.patchJob = null;
    // Milliseconds per frame spent building the next silhouette patch.
    this.patchBudgetMs = 4;
  }

  get tileZoom() { return zoom; }
  get farTileZoom() { return farZoom; }

  coordinate(x, z) {
    const { latitude, longitude } = localToWgs84(x, z, this.origin);
    return wgs84ToTile(latitude, longitude, zoom);
  }

  /** Runway strips in render-local metres, cut out of terrain before it can cover pavement. */
  runwayCutouts(bounds) {
    const world = this.world;
    if (!world?.regions?.size) return [];
    const cutouts = [];
    for (const [id, region] of world.regions) {
      const runways = region.terrain?.runways;
      if (!Array.isArray(runways) || !runways.length) continue;
      if (!this.runwayVisible(region)) continue;
      const offset = world.offsets.get(id);
      if (!offset) continue;
      const extent = region.extent;
      if (extent && (extent.minX + offset[0] > bounds[2] || extent.maxX + offset[0] < bounds[0]
        || extent.minZ + offset[1] > bounds[3] || extent.maxZ + offset[1] < bounds[1])) continue;
      for (const runway of runways) {
        const a = runway.ends?.[0]?.physical;
        const b = runway.ends?.[1]?.physical;
        const width = runway.widthM;
        if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.z)
          || !Number.isFinite(b.x) || !Number.isFinite(b.z)
          || !Number.isFinite(width) || width <= 0) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const length = Math.hypot(dx, dz);
        if (!(length > 1e-6)) continue;
        // Inset leaves terrain beneath the pavement edge; the end overlap
        // keeps threshold samples strictly inside the cutout.
        const half = width / 2 - Math.min(0.25, width * 0.05);
        if (!(half > 0)) continue;
        const px = -dz / length * half;
        const pz = dx / length * half;
        const ux = dx / length, uz = dz / length;
        const start = [a.x - ux, a.z - uz];
        const finish = [b.x + ux, b.z + uz];
        const poly = [
          [start[0] + px, start[1] + pz], [start[0] - px, start[1] - pz],
          [finish[0] - px, finish[1] - pz], [finish[0] + px, finish[1] + pz],
        ].map(([px, pz]) => [px + offset[0], pz + offset[1]]);
        const xs = poly.map(point => point[0]);
        const zs = poly.map(point => point[1]);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minZ = Math.min(...zs), maxZ = Math.max(...zs);
        if (maxX < bounds[0] || minX > bounds[2] || maxZ < bounds[1] || minZ > bounds[3]) continue;
        cutouts.push({ poly, minX, maxX, minZ, maxZ });
      }
    }
    return cutouts;
  }

  runwayVisible(region) {
    return region.mounted !== false && region.group?.visible !== false && region.mesh?.visible !== false;
  }

  runwayVisibilityKey() {
    const world = this.world;
    if (!world?.regions) return '';
    return [...world.regions]
      .filter(([, region]) => (region.terrain?.runways?.length
        || typeof region.terrain?.flattenHeight === 'function') && this.runwayVisible(region))
      .map(([id]) => id)
      .sort()
      .join('|');
  }

  /** Reload tiles whose cutout set no longer matches visible runway meshes. */
  syncRunwayVisibility() {
    const key = this.runwayVisibilityKey();
    if (key === this._runwayVisibilityKey) return;
    this._runwayVisibilityKey = key;
    for (const [tileKey, entry] of this.tiles) {
      if (entry.runwayVisibilityKey === key) continue;
      const [x, y] = tileKey.split('/').map(Number);
      this.pending.get(tileKey)?.abort();
      void this.load({ x, y, key: tileKey });
    }
  }

  protects(x, z) {
    return this._authority.protects(x, z);
  }

  protectsTile(west, north, east, south) {
    return this._authority.zones.some(zone =>
      zoneDistance(west, north, zone) === 0 && zoneDistance(east, south, zone) === 0);
  }

  sample(x, z, { unblended = false } = {}) {
    const sample = this.sampleSurface(x, z, unblended);
    if (!sample) return undefined;
    if (sample.lake) return { height: sample.height, water: true };
    return { height: Math.max(0, sample.height), water: sample.water || sample.height <= 0 };
  }

  sampleContact(x, z) {
    return this.sampleSurface(x, z, false);
  }

  sampleSurface(x, z, unblended) {
    if (this.protects(x, z)) return undefined;
    const { x: tx, y: ty, fx, fy } = this.coordinate(x, z);
    const tile = this.tiles.get(keyOf(wrapX(tx), ty));
    if (!tile) return undefined;
    // Inside a mapped lake the water level, not the uneven DEM, is the surface,
    // and the levelled bed would otherwise need the slower triangle search.
    const lakeLevel = this.lakes.levelAt(x, z);
    if (lakeLevel !== undefined) return { height: lakeLevel, water: true, lake: true };
    const height = (tile.dem && streamedDemHeight(tile.dem, fx, fy))
      ?? this.sampleCoarseHeight(tile, x, z, fx, fy, unblended);
    if (height === undefined) return undefined;
    const pixel = (Math.floor(fy * samples) * samples + Math.floor(fx * samples)) * 4 + 3;
    return { height, water: (tile.water?.[pixel] ?? 0) >= 128 };
  }

  sampleCoarseHeight(tile, x, z, fx, fy, unblended) {
    const col = Math.min(segments - 1, Math.floor(fx * segments));
    const row = Math.min(segments - 1, Math.floor(fy * segments));
    const geometry = tile.fullGeometry ?? tile.mesh.geometry;
    const positions = geometry.attributes.position;
    const heights = unblended ? (geometry.attributes.rawHeight ?? null) : null;
    let height;
    for (let dz = -1; dz <= 1 && height === undefined; dz++) {
      for (let dx = -1; dx <= 1 && height === undefined; dx++) {
        if (row + dz < 0 || row + dz >= segments || col + dx < 0 || col + dx >= segments) continue;
        if (tile.cellOffsets) {
          const cell = (row + dz) * segments + col + dx;
          const indices = geometry.index.array;
          for (let i = tile.cellOffsets[cell]; i < tile.cellOffsets[cell + 1] && height === undefined; i += 3) {
            height = heightOnTriangle(positions, x, z, indices[i], indices[i + 1], indices[i + 2], heights);
          }
          continue;
        }
        const nw = (row + dz) * stride + col + dx;
        height = heightOnTriangle(positions, x, z, nw, nw + stride, nw + 1, heights)
          ?? heightOnTriangle(positions, x, z, nw + stride + 1, nw + 1, nw + stride, heights);
      }
    }
    return height;
  }

  sampleRaw(x, z) {
    return this.sample(x, z, { unblended: true })?.height;
  }

  /**
   * Mapped water at a point from the tile's water mask alone, without the DEM's
   * sea-level fallback: true or false where the mask is loaded, undefined where
   * no mask covers the point (no tile, a failed fetch, or an empty archive tile).
   */
  waterMaskAt(x, z) {
    if (this.protects(x, z)) return undefined;
    if (this.lakes.levelAt(x, z) !== undefined) return true;
    const { x: tx, y: ty, fx, fy } = this.coordinate(x, z);
    const water = this.tiles.get(keyOf(wrapX(tx), ty))?.water;
    if (!water) return undefined;
    const row = Math.min(samples - 1, Math.floor(fy * samples));
    const col = Math.min(samples - 1, Math.floor(fx * samples));
    return water[(row * samples + col) * 4 + 3] >= 128;
  }

  readyAt(x, z) {
    if (this.protects(x, z)) return true;
    const { x: tx, y: ty } = this.coordinate(x, z);
    return this.tiles.has(keyOf(wrapX(tx), ty));
  }

  invalidateArea([minX, minZ, maxX, maxZ]) {
    for (const [key, entry] of [...this.tiles.entries()]) {
      const [x, y] = key.split('/').map(Number);
      const bounds = projectedBounds(x, y, this.project);
      if (bounds[0] < maxX && bounds[2] > minX && bounds[1] < maxZ && bounds[3] > minZ) {
        this.pending.get(key)?.abort();
        void this.load({ x, y, key });
      }
    }
  }

  readyForTile(tile, level) {
    const [west, north, east, south] = projectedBounds(tile.x, tile.y, this.project, level);
    if (this.protectsTile(west, north, east, south)) return true;
    const children = 2 ** (level - zoom);
    const x = Math.floor(tile.x / children);
    const y = Math.floor(tile.y / children);
    return this.tiles.has(keyOf(wrapX(x), y));
  }

  setImageryQuality(renderQuality, maxAnisotropy = defaultAnisotropy) {
    const resolvedQuality = resolveRenderQuality(renderQuality);
    const qualityChanged = this.renderQuality !== resolvedQuality;
    this.renderQuality = resolvedQuality;
    const preset = RENDER_QUALITY[resolvedQuality];
    this.silhouettePatchM = preset.terrainSilhouettePatchM ?? 0;
    const anisotropy = Math.max(1, Math.min(preset.terrainAnisotropy ?? defaultAnisotropy, maxAnisotropy || defaultAnisotropy));
    const next = {
      detailTileLimit: preset.terrainDetailTiles ?? detailTileLimit,
      highDetailTileLimit: preset.terrainHighDetailTiles ?? highDetailTileLimit,
      ultraDetailTileLimit: preset.terrainUltraDetailTiles ?? ultraDetailTileLimit,
      anisotropy,
    };
    const prev = this.imageryBudget;
    const budgetChanged = (prev.detailTileLimit !== next.detailTileLimit
      || prev.highDetailTileLimit !== next.highDetailTileLimit
      || prev.ultraDetailTileLimit !== next.ultraDetailTileLimit
      || prev.anisotropy !== next.anisotropy);
    if (!budgetChanged && !qualityChanged) return;
    const anisotropyChanged = prev.anisotropy !== next.anisotropy;
    this.imageryBudget = next;
    this.nextImagerySelection = 0;
    if (qualityChanged) {
      this.nearImageryAtlas?.setConfig({
        tileCount: preset.nearImageryTiles ?? 0,
        anisotropy,
      });
      for (const entry of this.tiles.values()) {
        if (entry.mesh?.material) {
          applyTerrainMaterialQuality(entry.mesh.material, resolvedQuality);
          entry.mesh.receiveShadow = resolvedQuality !== 'ultraLow';
        }
        if (entry.localMesh?.material) {
          applyTerrainMaterialQuality(entry.localMesh.material, resolvedQuality);
          entry.localMesh.receiveShadow = resolvedQuality !== 'ultraLow';
        }
        if (entry.patchMesh) entry.patchMesh.receiveShadow = resolvedQuality !== 'ultraLow';
      }
    }
    if (anisotropyChanged) {
      this.nearImageryAtlas?.setConfig({ anisotropy });
      for (const entry of this.tiles.values()) {
        for (const tex of [entry.baseMap, entry.detailMap, entry.previousDetailMap]) {
          if (tex) {
            tex.anisotropy = anisotropy;
            tex.needsUpdate = true;
          }
        }
      }
      for (const mesh of this.farTiles.values()) {
        if (mesh.material?.map) {
          mesh.material.map.anisotropy = anisotropy;
          mesh.material.map.needsUpdate = true;
        }
      }
    }
  }

  update(position, velocity, camera, viewportHeight, reducedGeometry = false) {
    this.syncRunwayVisibility();
    this.updateGrainAnchor(position, camera);
    this.updateStreamedDemWindow();
    const center = this.coordinate(position.x, position.z);
    const detailedKey = reducedGeometry ? keyOf(wrapX(center.x), center.y) : null;
    if (this.reducedGeometry !== reducedGeometry || this.detailedKey !== detailedKey) {
      this.reducedGeometry = reducedGeometry;
      this.detailedKey = detailedKey;
      for (const [key, entry] of this.tiles) this.updateRenderGeometry(entry, key);
    }
    const forward = this.coordinate(position.x + velocity.x * 65, position.z + velocity.z * 65);
    const selection = `${center.x}/${center.y}:${forward.x}/${forward.y}`;
    if (selection !== this.selection) {
      this.selection = selection;
      const candidates = [];
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          const x = wrapX(center.x + dx), y = center.y + dz;
          if (y < 0 || y >= tilesAcross - 1) continue;
          const [west, north, east, south] = projectedBounds(x, y, this.project);
          if (!this.localSurface && this.protectsTile(west, north, east, south)) continue;
          candidates.push({ x, y, key: keyOf(x, y),
            order: dx ** 2 + dz ** 2 - (x === forward.x && y === forward.y ? 0.5 : 0) });
        }
      }
      this.wanted = candidates.sort((a, b) => a.order - b.order);
      const keys = new Set(this.wanted.map(tile => tile.key));
      for (const [key, entry] of this.tiles) if (!keys.has(key)) this.release(key, entry);
      for (const [key, controller] of this.pending) if (!keys.has(key)) controller.abort();
      for (const key of this.retry.keys()) if (!keys.has(key)) this.retry.delete(key);
    }
    this.updateSilhouettePatch(position, camera);
    this.updateImageryDetail(camera, viewportHeight);
    if (this.nearImageryAtlas) {
      const eyeWgs = localToWgs84(grainEye.x, grainEye.z, this.origin);
      this.nearImageryAtlas.update(eyeWgs.latitude, eyeWgs.longitude, Math.max(0, grainEye.y));
    }
    this.updateTileResources();
    // Stagger heavy atlas rebuilds across frames so DEM shadow and shore distance
    // transforms never spike the same update() tick.
    if (this.demShadowAtlas && this.demShadowAtlas.needsRebuild(position.x, position.z)) {
      this.demShadowAtlas.rebuild(this.tiles, position.x, position.z);
    } else if (this.shoreAtlas && this.shoreAtlas.needsRebuild(position.x, position.z)) {
      this.shoreAtlas.rebuild(this.tiles, position.x, position.z);
    } else if (this.shoreAtlas && this.shoreAtlas.imageryChanged(this.tiles, performance.now())) {
      this.shoreAtlas.refreshImagery(this.tiles);
    }
    this.viirsNightLights?.update(position, cloudLightUniforms.uAirSun.value.y);
    const now = performance.now();
    if (this.pending.size < 3) {
      const next = this.wanted.find(({ key }) =>
        !this.tiles.has(key) && !this.pending.has(key) && now >= (this.retry.get(key) ?? 0));
      if (next) void this.load(next);
    }
    this.updateFarTerrain(position, camera, now);
    this.distanceFade.value = reducedGeometry ? 1 : this.farTiles.size ? this.farOpacity.value : 0;
  }

  /** Keep ground-layer coordinates small near the eye without moving the pattern. */
  updateGrainAnchor(position, camera) {
    const eye = grainEye;
    if (camera?.matrixWorld) {
      camera.updateWorldMatrix?.(true, false);
      eye.setFromMatrixPosition(camera.matrixWorld);
      this.group.updateWorldMatrix(true, false);
      this.group.worldToLocal(eye);
    } else {
      eye.set(position.x, position.y, position.z);
    }
    terrainDetailAnchors(eye.x, eye.z, this.grain.terrainDetailAnchor.value);
  }

  updateStreamedDemWindow() {
    const radius = RENDER_QUALITY[this.renderQuality].streamedDemBlockRadius;
    const eye = radius ? this.coordinate(grainEye.x, grainEye.z) : null;
    const window = streamedDetailWindow(this.demWindow, eye, radius, tilesAcross);
    if (window === this.demWindow) return;
    this.demWindow = window;
    for (const tile of this.tiles.values()) this.updateStreamedTile(tile);
  }

  updateStreamedTile(tile) {
    if (!tile.dem) return;
    const rect = streamedDetailRect(tile.x, tile.y, this.demWindow);
    updateStreamedDetail(tile, rect);
  }

  /**
   * Near-camera silhouette patch on a raster anchor (#1321). Runs after
   * updateGrainAnchor, whose terrain-local eye it reuses.
   */
  updateSilhouettePatch() {
    const surface = this.patchSurface;
    if (!surface) return;
    const halfM = this.silhouettePatchM;
    const current = this.silhouettePatch;
    const step = surface.size / surface.segments;
    const gx = (grainEye.x + surface.size / 2) / step;
    const gz = (grainEye.z + surface.size / 2) / step;
    const stays = current && current.halfM === halfM
      && Math.abs(gx - current.rect.cx) <= PATCH_RECENTER_CELLS && Math.abs(gz - current.rect.cz) <= PATCH_RECENTER_CELLS;
    if (!stays) {
      const rect = halfM > 0 ? silhouettePatchRect(surface, grainEye.x, grainEye.z, halfM) : null;
      if (!rect) {
        this.silhouettePatch = null;
        this.patchJob = null;
      } else if (current?.rect.key === rect.key && current.halfM === halfM) {
        current.rect = rect;
        this.patchJob = null;
      } else if (this.patchJob?.rect.key !== rect.key && !this.patchJobCovers(gx, gz, halfM)) {
        // Build the next patch a few milliseconds per frame; the current one stays until it is done.
        this.patchJob = {
          rect, halfM, buildMs: 0,
          steps: silhouettePatchSteps(surface, rect, (x, z) => this.coordinate(x, z), this.patchTiles(rect)),
        };
      }
    }
    const job = this.patchJob;
    if (job) {
      const started = performance.now();
      const result = advanceBuild(job.steps, this.patchBudgetMs);
      job.buildMs += performance.now() - started;
      if (result.done) {
        const tileKeys = [...result.value.geometries.keys()];
        this.silhouettePatch = { ...result.value, tileKeys, halfM: job.halfM, buildMs: job.buildMs };
        this.patchJob = null;
      }
    }
    this.syncSilhouettePatchTiles();
  }

  /**
   * Whether the patch being built still refines the eye at anchor grid (gx, gz).
   * A fast aircraft crosses the recentre distance before a build ends; starting
   * over each time would never finish one, so the job runs on until the eye
   * nears its morph band.
   */
  patchJobCovers(gx, gz, halfM) {
    const job = this.patchJob;
    if (!job || job.halfM !== halfM) return false;
    const reach = job.rect.halfCells - PATCH_BAND_CELLS;
    return Math.abs(gx - job.rect.cx) <= reach && Math.abs(gz - job.rect.cz) <= reach;
  }

  /** Mercator tiles under a patch rectangle, as [x, y] pairs. */
  patchTiles({ minX, minZ, maxX, maxZ }) {
    const a = this.coordinate(minX, minZ);
    const b = this.coordinate(maxX, maxZ);
    const tiles = [];
    for (let ty = Math.min(a.y, b.y); ty <= Math.max(a.y, b.y); ty++) {
      for (let tx = Math.min(a.x, b.x); tx <= Math.max(a.x, b.x); tx++) tiles.push([wrapX(tx), ty]);
    }
    return tiles;
  }

  /** Swap each tile's anchor triangles inside the patch for patch triangles. */
  syncSilhouettePatchTiles() {
    const patch = this.silhouettePatch;
    for (const [tileKey, entry] of this.tiles) {
      const key = patch?.tileKeys.includes(tileKey) ? patch.rect.key : null;
      if (!entry.localMesh || (entry.patchKey ?? null) === key) continue;
      if (entry.patchMesh) {
        entry.patchMesh.removeFromParent();
        entry.patchMesh.geometry.dispose();
        entry.patchMesh = null;
      }
      excludeSourceRect(entry.localMesh.geometry, key === null ? null : patch.rect);
      if (key !== null) {
        // Tiles that loaded after the build started get their share now.
        let geometry = patch.geometries.get(tileKey);
        if (geometry === undefined) {
          const [x, y] = tileKey.split('/').map(Number);
          geometry = buildPatchTileGeometry(patch.grid, x, y, patch.extra);
        }
        patch.geometries.delete(tileKey);
        if (geometry) {
          const mesh = new THREE.Mesh(geometry, entry.localMesh.material);
          mesh.name = 'Near-camera terrain silhouette patch';
          mesh.receiveShadow = entry.localMesh.receiveShadow;
          mesh.visible = entry.localMesh.visible;
          entry.mesh.add(mesh);
          entry.patchMesh = mesh;
        }
      }
      entry.patchKey = key;
    }
    if (!this.anchorHole) return;
    // The anchor yields inside the patch only once every tile under it draws
    // the patch; until then it is the visible fallback there.
    const ready = Boolean(patch) && patch.tileKeys.every(tileKey => {
      const entry = this.tiles.get(tileKey);
      return Boolean(entry?.patchKey === patch.rect.key && entry.localMesh?.visible);
    });
    // Inset 1 m so the anchor still fills any rasterization gap at the patch edge.
    if (ready) this.anchorHole.value.set(patch.rect.minX + 1, patch.rect.minZ + 1, patch.rect.maxX - 1, patch.rect.maxZ - 1);
    else this.anchorHole.value.set(...NO_ANCHOR_HOLE);
  }

  updateFarTerrain(position, camera, now) {
    const visibility = THREE.MathUtils.smoothstep(camera?.position.y ?? position.y, 7500, 11000);
    this.farOpacity.value = visibility;
    this.farGroup.visible = visibility > 0;
    if (!visibility) return;
    const { latitude, longitude } = localToWgs84(position.x, position.z, this.origin);
    const { x, y } = wgs84ToTile(latitude, longitude, farZoom);
    const center = keyOf(x, y);
    if (center !== this.farCenter) {
      this.farCenter = center;
      const limit = 2 ** farZoom;
      this.farWanted = new Map();
      // Center first, then the remaining eight tiles around it.
      for (const [dx, dy] of [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0],
        [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const tx = (x + dx + limit) % limit, ty = y + dy;
        if (ty < 0 || ty >= limit - 1) continue;
        this.farWanted.set(keyOf(tx, ty), { x: tx, y: ty });
      }
      for (const key of this.farTiles.keys()) {
        if (!this.farWanted.has(key)) this.releaseFarTile(key);
      }
      for (const key of this.farRetry.keys()) {
        if (!this.farWanted.has(key)) this.farRetry.delete(key);
      }
    }
    if (this.farPending) return;
    for (const [key, { x, y }] of this.farWanted) {
      if (this.farTiles.has(key) || now < (this.farRetry.get(key) ?? 0)) continue;
      this.farPending = this.loadFarTile(key, x, y).finally(() => { this.farPending = null; });
      break;
    }
  }

  async loadFarTile(key, x, y) {
    try {
      const nextX = (x + 1) % (2 ** farZoom);
      const [raster, east, south, southeast, image] = await Promise.all([
        this.raster(x, y, farZoom), this.raster(nextX, y, farZoom),
        this.raster(x, y + 1, farZoom), this.raster(nextX, y + 1, farZoom),
        this.getImagery(farZoom, x, y),
      ]);
      if (!this.farWanted.has(key)) return;
      if (!image) throw new Error('Far terrain imagery unavailable');
      const { geometry } = buildOpenTerrainTile({
        x, y, raster, east, south, southeast, project: this.project, level: farZoom, subdivisions: farSegments,
      });
      const depthMaterial = new THREE.MeshBasicMaterial({
        transparent: true, colorWrite: false, fog: false,
      });
      const material = new THREE.MeshLambertMaterial({
        map: imageryTexture(image, this.imageryBudget.anisotropy), transparent: true, depthWrite: false, depthFunc: THREE.EqualDepth,
      });
      installFarTerrainShader(depthMaterial, this.farOpacity);
      installFarTerrainShader(material, this.farOpacity);
      const depthMesh = new THREE.Mesh(geometry, depthMaterial);
      depthMesh.renderOrder = -2;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = -1;
      mesh.add(depthMesh);
      this.farTiles.set(key, mesh);
      this.farGroup.add(mesh);
      this.farRetry.delete(key);
    } catch {
      if (this.farWanted.has(key)) this.farRetry.set(key, performance.now() + 8000);
    }
  }

  releaseFarTile(key) {
    const mesh = this.farTiles.get(key);
    this.farTiles.delete(key);
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.children[0].material.dispose();
    mesh.material.map.dispose();
    mesh.material.dispose();
  }

  updateTileResources() {
    const now = performance.now();
    if (!this.pendingImagery) {
      const tile = [...this.wanted].sort((a, b) => (this.tiles.get(b.key)?.imageryPriority ?? 0)
        - (this.tiles.get(a.key)?.imageryPriority ?? 0)).find(({ key }) => {
        const entry = this.tiles.get(key);
        return (entry?.mesh.geometry.index?.count || entry?.localMesh)
          && (!entry.baseMap || entry.baseFromParent) && now >= (entry.imageryRetryAt ?? 0);
      });
      if (tile) {
        this.pendingImagery = this.loadBaseImagery(tile, this.tiles.get(tile.key))
          .finally(() => { this.pendingImagery = null; });
      }
    }
    if (!this.pendingWater) {
      const tile = this.wanted.find(({ key }) => {
        const entry = this.tiles.get(key);
        return entry && entry.water === undefined && now >= entry.waterRetryAt;
      });
      if (tile) {
        this.pendingWater = this.retryWater(tile, this.tiles.get(tile.key))
          .finally(() => { this.pendingWater = null; });
      }
    }
  }

  async loadBaseImagery({ x, y, key }, entry) {
    let image = await this.imageryCache.getTileImage(zoom, x, y);
    let fromParent = false;
    if (!image && this.fallbackImageryCache) {
      image = await this.fallbackImageryCache.getTileImage(zoom, x, y);
    }
    if (!image && !entry.baseFromParent) {
      // Cold-cache partial outage: use the z10 parent quadrant until the
      // preferred z11 tile succeeds on retry.
      let parent = await this.imageryCache.getTileImage(zoom - 1, Math.floor(x / 2), Math.floor(y / 2));
      if (!parent && this.fallbackImageryCache) {
        parent = await this.fallbackImageryCache.getTileImage(zoom - 1, Math.floor(x / 2), Math.floor(y / 2));
      }
      if (parent) {
        image = parent;
        fromParent = true;
      }
    }
    if (this.tiles.get(key) !== entry) return;
    if (!image) {
      entry.imageryRetryAt = performance.now() + 8000;
      return;
    }
    const previous = entry.baseMap;
    entry.baseMap = fromParent
      ? parentImageryTexture(image, x, y, this.imageryBudget.anisotropy)
      : imageryTexture(image, this.imageryBudget.anisotropy);
    entry.baseFromParent = fromParent;
    entry.imageryRetryAt = fromParent ? performance.now() + 8000 : 0;
    entry.detail.base.value = entry.baseMap;
    if (previous && entry.detail.map?.value === previous) entry.detail.map.value = entry.baseMap;
    // During a detail upgrade the outgoing atlas occupies material.map until the blend finishes.
    if (!entry.previousDetailMap) this.applyImagery(entry, entry.baseMap);
    previous?.dispose();
  }

  async fetchWater({ x, y }, signal) {
    try {
      const result = await this.waterSource.getZxy(zoom, x, y, AbortSignal.any([signal, AbortSignal.timeout(4500)]));
      // null is a successful lookup without a tile, undefined means retryable failure.
      return result ? readWaterMask(result.data) : null;
    } catch {
      return undefined;
    }
  }

  async retryWater(tile, entry) {
    const controller = new AbortController();
    entry.waterRequest = controller;
    const water = await this.fetchWater(tile, controller.signal);
    if (this.tiles.get(tile.key) !== entry) return;
    entry.waterRequest = null;
    entry.water = water;
    entry.waterRetryAt = performance.now() + 8000;
    // The tile was built without its lakes; rebuild it so their beds are levelled.
    if (water?.lakes?.length && entry.raster) {
      this.registerLakes(tile.key, tile.x, tile.y, water, entry.raster);
      void this.load(tile);
    }
  }

  /**
   * Terrain height at a vertex near a mapped lake, or undefined to keep it.
   * Inside the polygon the bed sits LAKE_BED_DEPTH_M under the level. A vertex
   * within one grid cell outside it shares a triangle with the bed, and its
   * DEM bank would cut through the water in teeth along the shore: it is
   * capped just above the level, so the shore runs close to the mapped edge.
   */
  lakeGrade(px, pz, height, cell) {
    if (!this.lakes.cells.size) return undefined;
    const minCx = Math.floor((px - cell) / 1000), maxCx = Math.floor((px + cell) / 1000);
    const minCz = Math.floor((pz - cell) / 1000), maxCz = Math.floor((pz + cell) / 1000);
    if (minCx === maxCx && minCz === maxCz && !this.lakes.hasCell(px, pz)) return undefined;
    const level = this.lakes.levelAt(px, pz);
    if (level !== undefined) return level - LAKE_BED_DEPTH_M;
    let cap = Infinity;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const near = this.lakes.levelAt(px + dx * cell, pz + dz * cell);
        if (near !== undefined) cap = Math.min(cap, near + LAKE_SHORE_LIFT_M);
      }
    }
    return height > cap ? cap : undefined;
  }

  /**
   * The height the near-camera terrain is drawn at around mapped lakes, for
   * overlays draped on it (parks): DEM banks there are graded under the water.
   */
  renderHeight(px, pz, height) {
    return this.lakeGrade(px, pz, height, this.lakeNativeCell) ?? height;
  }

  /**
   * Register a tile's lake polygons and rebuild other loaded tiles whose share
   * of a lake was levelled before this piece of its shoreline arrived.
   */
  registerLakes(key, x, y, water, raster) {
    for (const lake of this.lakes.addTile(key, x, y, water?.lakes, raster)) {
      for (const other of lake.pieces.keys()) {
        if (other === key || !this.tiles.has(other) || this.pending.has(other)) continue;
        const [ox, oy] = other.split('/').map(Number);
        void this.load({ x: ox, y: oy, key: other });
      }
    }
  }

  updateImageryDetail(camera, viewportHeight, now = performance.now()) {
    if (!camera?.isPerspectiveCamera || !viewportHeight) return;
    if (now >= (this.nextImagerySelection ?? 0)) {
      this.nextImagerySelection = now + 200;
      camera.updateWorldMatrix(true, false);
      viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      imageryFrustum.setFromProjectionMatrix(viewProjection);
      const visible = [];
      const wanted = new Map();
      for (const [key, entry] of this.tiles) {
        const demPixels = entry.mesh.geometry.index?.count
          ? projectedTilePixels(entry.mesh, camera, viewportHeight) : 0;
        const localPixels = entry.localMesh
          ? projectedTilePixels(entry.localMesh, camera, viewportHeight) : 0;
        const pixels = Math.max(demPixels, localPixels);
        entry.imageryPriority = pixels;
        const previous = this.detailWanted.get(key);
        if (previous) {
          if (pixels >= samples * 0.65) entry.detailLastVisibleAt = now;
          if (now - entry.detailLastVisibleAt < detailHoldMs) wanted.set(key, previous);
        }
        if (pixels >= samples * 0.85) visible.push({ key, entry, pixels });
      }
      const budget = this.imageryBudget;
      // Nearby projected spheres can all hit the pixel cap, even behind the eye.
      // Reserve the first slot for foreground imagery well inside a tile. Keep
      // the existing hold across a seam to avoid reloading atlases on small turns.
      const { x, z } = camera.position;
      const foreground = visible.find(({ entry: { bounds }, pixels }) =>
        bounds && pixels >= 3 * samples
        && Math.min(x - bounds[0], z - bounds[1], bounds[2] - x, bounds[3] - z) > 250);
      if (foreground && budget.detailTileLimit > 0) {
        foreground.entry.imageryPriority = viewportHeight * 2 + 1;
        foreground.entry.detailLastVisibleAt = now;
        wanted.set(foreground.key, 14); // Reconciled against all three limits below.
      }
      visible.sort((a, b) => b.entry.imageryPriority - a.entry.imageryPriority);
      // Reconcile resident selections against the active quality budget so
      // lowering render quality immediately shrinks retained detail tiles.
      if (wanted.size > 0) {
        const byPriority = [...wanted.entries()]
          .sort(([a], [b]) => (this.tiles.get(b)?.imageryPriority ?? 0) - (this.tiles.get(a)?.imageryPriority ?? 0));
        wanted.clear();
        let keptHigh = 0;
        let keptUltra = 0;
        for (const [key, level] of byPriority) {
          if (wanted.size >= budget.detailTileLimit) break;
          let capped = level;
          if (capped >= 14 && keptUltra >= budget.ultraDetailTileLimit) capped = 13;
          if (capped >= 13 && keptHigh >= budget.highDetailTileLimit) capped = 12;
          wanted.set(key, capped);
          if (capped >= 13) keptHigh++;
          if (capped >= 14) keptUltra++;
        }
      }
      let highDetailCount = 0;
      let ultraDetailCount = 0;
      for (const level of wanted.values()) {
        if (level >= 13) highDetailCount++;
        if (level >= 14) ultraDetailCount++;
      }
      for (const { key, entry, pixels } of visible) {
        const previous = wanted.get(key);
        if (!previous && wanted.size >= budget.detailTileLimit) continue;
        let level = 12;
        if (pixels >= 3 * samples && (ultraDetailCount < budget.ultraDetailTileLimit || previous >= 14)) {
          level = 14;
        } else if (pixels >= 1.8 * samples && (highDetailCount < budget.highDetailTileLimit || previous >= 13)) {
          level = 13;
        }
        if (previous >= level) continue;
        wanted.set(key, level);
        entry.detailLastVisibleAt = now;
        if (level >= 13 && !(previous >= 13)) highDetailCount++;
        if (level >= 14 && !(previous >= 14)) ultraDetailCount++;
      }
      if (this.insets?.length > 0 && camera?.position) {
        const camX = camera.position.x;
        const camZ = camera.position.z;
        for (const inset of this.insets) {
          const [minX, minZ, maxX, maxZ] = inset.bounds;
          const distToInset = Math.hypot(
            camX < minX ? minX - camX : camX > maxX ? camX - maxX : 0,
            camZ < minZ ? minZ - camZ : camZ > maxZ ? camZ - maxZ : 0
          );
          const approachDist = inset.approachDistanceM ?? 8000;
          if (distToInset <= approachDist) {
            for (const [key, entry] of this.tiles) {
              const b = entry.bounds;
              if (b && b[0] < maxX && b[2] > minX && b[1] < maxZ && b[3] > minZ) {
                if (!wanted.has(key) && wanted.size >= budget.detailTileLimit) continue;
                const current = wanted.get(key) ?? zoom;
                let targetLevel = distToInset <= approachDist * 0.5
                  ? (inset.maxDetailLevel ?? 14)
                  : (inset.minDetailLevel ?? 13);
                const needsUltra = targetLevel >= 14 && !(current >= 14);
                if (needsUltra && (budget.ultraDetailTileLimit <= 0 || ultraDetailCount >= budget.ultraDetailTileLimit)) {
                  targetLevel = 13;
                }
                const needsHigh = targetLevel >= 13 && !(current >= 13);
                if (needsHigh && (budget.highDetailTileLimit <= 0 || highDetailCount >= budget.highDetailTileLimit)) {
                  targetLevel = 12;
                }
                if (budget.detailTileLimit <= 0) targetLevel = zoom;
                if (current < targetLevel) {
                  wanted.set(key, targetLevel);
                  entry.detailLastVisibleAt = now;
                  if (targetLevel >= 13 && !(current >= 13)) highDetailCount++;
                  if (targetLevel >= 14 && !(current >= 14)) ultraDetailCount++;
                }
              }
            }
          }
        }
      }
      this.detailWanted = wanted;
    }

    for (const [key, entry] of this.tiles) {
      if (!entry.detailMap) continue;
      const wanted = this.detailWanted.get(key) >= entry.detailLevel;
      const elapsed = Math.max(0, now - entry.detailUpdatedAt);
      const blend = entry.detail.blend;
      const fadingIn = wanted || entry.previousDetailMap;
      blend.value = THREE.MathUtils.clamp(blend.value + (fadingIn ? 1 : -1) * elapsed / detailFadeMs, 0, 1);
      if (entry.previousDetailMap && blend.value === 1) {
        this.applyImagery(entry, entry.baseMap);
        disposeImageryTexture(entry.previousDetailMap);
        entry.previousDetailMap = null;
      }
      entry.detailUpdatedAt = now;
      if (!wanted && blend.value === 0) {
        disposeImageryTexture(entry.detailMap);
        entry.detailMap = null;
        entry.detail.map.value = entry.baseMap;
        entry.detailLevel = zoom;
      }
    }

    this.updateImageryEdges(now);
    if (this.pendingDetail) return;
    const candidates = [...this.detailWanted.entries()]
      .sort(([a], [b]) => (this.tiles.get(b)?.imageryPriority ?? 0) - (this.tiles.get(a)?.imageryPriority ?? 0));
    for (const [key, level] of candidates) {
      const entry = this.tiles.get(key);
      if (!entry?.baseMap || entry.detailLevel >= level || now < (entry.detailRetryAt ?? 0)) continue;
      if (entry.detailMap && (entry.detail.blend.value < 1
        || (entry.detail.edges && !entry.detail.edges.value.toArray().every(value => value === 1)))) continue;
      this.pendingDetail = this.loadImageryDetail(key, entry, level).finally(() => { this.pendingDetail = null; });
      break;
    }
  }

  updateImageryEdges(now) {
    const step = Math.max(0, now - (this.detailEdgesUpdatedAt ?? now)) / detailFadeMs;
    this.detailEdgesUpdatedAt = now;
    for (const [key, entry] of this.tiles) {
      const edges = entry.detail?.edges?.value;
      if (!edges) continue;
      const [x, y] = key.split('/').map(Number);
      const level = entry.detailLevel;
      for (const [side, [dx, dy]] of imageryNeighbors.entries()) {
        const neighborKey = keyOf(wrapX(x + dx), y + dy);
        const neighbor = this.tiles.get(neighborKey);
        const opposite = neighbor?.detail?.edges?.value;
        // Process a shared edge once, then apply the same weight to both tiles.
        if (opposite && key > neighborKey) continue;
        const otherSide = (side + 2) % 4;
        let weight = 1;
        if (entry.detailMap && neighbor?.detailMap && level === neighbor.detailLevel) {
          const current = Math.max(edges.getComponent(side), opposite?.getComponent(otherSide) ?? 1);
          const ready = entry.detail.blend.value === 1 && neighbor.detail.blend.value === 1
            && !entry.previousDetailMap && !neighbor.previousDetailMap;
          const staying = this.detailWanted.get(key) === level && this.detailWanted.get(neighborKey) === level;
          weight = THREE.MathUtils.clamp(current + (ready && staying ? -step : step), 0, 1);
        }
        edges.setComponent(side, weight);
        opposite?.setComponent(otherSide, weight);
      }
    }
    // All four tiles touching a corner must fade to the same degree there.
    for (const [key, entry] of this.tiles) {
      const corners = entry.detail?.corners?.value;
      if (!corners) continue;
      const edges = entry.detail.edges.value;
      const [x, y] = key.split('/').map(Number);
      const neighboringEdges = imageryNeighbors.map(([dx, dy]) =>
        this.tiles.get(keyOf(wrapX(x + dx), y + dy))?.detail?.edges?.value);
      for (let side = 0; side < 4; side++) {
        const next = (side + 1) % 4;
        corners.setComponent(side, Math.max(
          edges.getComponent(side), edges.getComponent(next),
          neighboringEdges[side]?.getComponent(next) ?? 1,
          neighboringEdges[next]?.getComponent(side) ?? 1,
        ));
      }
    }
  }

  applyImagery(entry, map) {
    const material = entry.mesh.material;
    material.map = map;
    material.vertexColors = !map;
    material.needsUpdate = true;
    if (entry.localMesh) entry.localMesh.visible = Boolean(map);
    if (entry.patchMesh) entry.patchMesh.visible = Boolean(map);
  }

  async getImagery(level, x, y) {
    const image = await this.imageryCache.getTileImage(level, x, y);
    if (image || !this.fallbackImageryCache) return image;
    return this.fallbackImageryCache.getTileImage(level, x, y);
  }

  async loadImageryDetail(key, entry, level) {
    const [x, y] = key.split('/').map(Number);
    const count = 2 ** (level - zoom);
    const images = await Promise.all(Array.from({ length: count * count }, (_, i) =>
      this.getImagery(level, x * count + i % count, y * count + Math.floor(i / count))));
    if (this.tiles.get(key) !== entry || this.detailWanted.get(key) !== level) return;
    if (images.some(image => !image || image.width !== samples || image.height !== samples)) {
      entry.detailRetryAt = performance.now() + 15000;
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = samples * count;
    const context = canvas.getContext('2d', { alpha: false });
    const sliceBudgetMs = 5;
    let sliceStart = performance.now();
    for (let i = 0; i < images.length; i++) {
      context.drawImage(images[i], (i % count) * samples, Math.floor(i / count) * samples);
      if (i + 1 < images.length && (i + 1) % 8 === 0 && performance.now() - sliceStart >= sliceBudgetMs) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (this.tiles.get(key) !== entry || this.detailWanted.get(key) !== level) return;
        sliceStart = performance.now();
      }
    }
    let textureSource = canvas;
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(canvas);
        if (this.tiles.get(key) !== entry || this.detailWanted.get(key) !== level) {
          bitmap.close?.();
          return;
        }
        textureSource = bitmap;
      } catch {
        textureSource = canvas;
      }
    }
    const replacing = Boolean(entry.detailMap);
    if (replacing) {
      entry.previousDetailMap = entry.detailMap;
      this.applyImagery(entry, entry.previousDetailMap);
    }
    entry.detailMap = imageryTexture(textureSource, this.imageryBudget.anisotropy);
    entry.detailLevel = level;
    entry.detail.map.value = entry.detailMap;
    entry.detail.blend.value = replacing ? 1e-4 : 0;
    entry.detailUpdatedAt = performance.now();
  }

  raster(x, y, level = zoom) {
    const key = `${level}/${x}/${y}`;
    const prior = this.rasters.get(key);
    if (prior) {
      this.rasters.delete(key);
      this.rasters.set(key, prior);
      return prior;
    }
    const request = this.elevationCache.getTileImage(level, x, y).then(image => {
      if (!image || image.width !== samples || image.height !== samples) throw new Error('Elevation tile unavailable');
      const context = tileContext();
      context.drawImage(image, 0, 0);
      return repairElevationSpikes(decodeTerrarium(context.getImageData(0, 0, samples, samples).data));
    }).catch(error => {
      if (this.rasters.get(key) === request) this.rasters.delete(key);
      throw error;
    });
    this.rasters.set(key, request);
    if (this.rasters.size > 64) this.rasters.delete(this.rasters.keys().next().value);
    return request;
  }

  async load(tile) {
    const { x, y, key } = tile;
    const controller = new AbortController();
    this.pending.get(key)?.abort();
    this.pending.set(key, controller);
    let entry = null;
    try {
      const waterData = this.fetchWater(tile, controller.signal);
      const [raster, east, south, southeast, water] = await Promise.all([
        this.raster(x, y), this.raster(wrapX(x + 1), y), this.raster(x, y + 1), this.raster(wrapX(x + 1), y + 1), waterData,
      ]);
      if (controller.signal.aborted || this.pending.get(key) !== controller) return;
      this.registerLakes(key, x, y, water, raster);
      const local = this.localSurface;
      const half = local?.size / 2;
      const blendDistance = 1200;
      const world = this.world;
      const [westX, , eastX] = projectedBounds(x, y, this.project);
      const coarseCell = (eastX - westX) / segments;
      const blendHeight = (px, pz, height) => {
        // A lake bed is levelled just under its water surface (LakeWater) and
        // its banks are kept from rising through it; the native-DEM refinement
        // grades them the same way through entry.lakeGrade.
        const graded = this.lakeGrade(px, pz, height, coarseCell);
        if (graded !== undefined) return graded;
        if (local) {
          const distance = Math.max(Math.abs(px), Math.abs(pz)) - half;
          if (distance < blendDistance) {
            return THREE.MathUtils.lerp(local.getNaturalHeight(px, pz), height,
              THREE.MathUtils.smoothstep(distance, 0, blendDistance));
          }
        }
        if (world?.regions) {
          let blended = height;
          for (const [id, reg] of world.regions) {
            const offset = world.offsets.get(id);
            if (!offset) continue;
            if (!this.runwayVisible(reg)) continue;
            const lx = px - offset[0];
            const lz = pz - offset[1];
            const e = reg.extent;
            if (e && (lx < e.minX || lx > e.maxX || lz < e.minZ || lz > e.maxZ)) continue;
            if (typeof reg.terrain?.flattenHeight === 'function') {
              blended = reg.terrain.flattenHeight(lx, lz, blended);
            } else if (reg.terrain?.runways?.length) {
              const nearest = reg.terrain.nearest(lx, lz);
              if (nearest && nearest.hit.distance < 260) {
                const blend = THREE.MathUtils.smoothstep(nearest.hit.distance, 80, 260);
                blended = THREE.MathUtils.lerp(nearest.hit.elevationM, blended, blend);
              }
            }
          }
          return blended;
        }
        return height;
      };
      const bounds = projectedBounds(x, y, this.project);
      const cutouts = this.runwayCutouts(bounds);
      const overlapsProtected = this.protectedAreas.some(([pw, pn, pe, ps]) =>
        pw < bounds[2] && pe > bounds[0] && pn < bounds[3] && ps > bounds[1]);
      const overlapsLocal = Boolean(local && (
        bounds[0] < half + blendDistance && bounds[2] > -(half + blendDistance)
        && bounds[1] < half + blendDistance && bounds[3] > -(half + blendDistance)
      ));
      let overlapsRegion = false;
      if (world?.regions?.size) {
        for (const [id, reg] of world.regions) {
          const offset = world.offsets?.get(id);
          if (!offset || !this.runwayVisible(reg)) continue;
          const e = reg.extent;
          if (!e) { overlapsRegion = true; break; }
          const minX = e.minX + offset[0];
          const maxX = e.maxX + offset[0];
          const minZ = e.minZ + offset[1];
          const maxZ = e.maxZ + offset[1];
          if (bounds[0] <= maxX && bounds[2] >= minX && bounds[1] <= maxZ && bounds[3] >= minZ) {
            overlapsRegion = true;
            break;
          }
        }
      }
      const overlapsLake = this.lakes.hasInBounds(
        bounds[0] - coarseCell, bounds[1] - coarseCell, bounds[2] + coarseCell, bounds[3] + coarseCell,
      );
      let geometry = null;
      let cellOffsets = null;
      if (!overlapsProtected && !cutouts.length && !overlapsLocal && !overlapsRegion && !overlapsLake
        && canUseOpenWorldTileWorker()) {
        try {
          const buffers = await buildOpenWorldTileInWorker({
            x, y, raster, east, south, southeast, water,
            origin: this.origin, level: zoom, segments, samples,
          });
          if (controller.signal.aborted || this.pending.get(key) !== controller) return;
          if (buffers) {
            geometry = new THREE.BufferGeometry();
            geometry.setIndex(new THREE.BufferAttribute(buffers.index, 1));
            geometry.setAttribute('position', new THREE.BufferAttribute(buffers.position, 3));
            geometry.setAttribute('normal', new THREE.BufferAttribute(buffers.normal, 3));
            geometry.setAttribute('rawHeight', new THREE.BufferAttribute(buffers.rawHeight, 1));
            geometry.setAttribute('uv', new THREE.BufferAttribute(buffers.uv, 2));
            geometry.setAttribute('color', new THREE.BufferAttribute(buffers.color, 3));
            geometry.setAttribute('terrainWet', new THREE.BufferAttribute(buffers.terrainWet, 1));
          }
        } catch {
          // Fall back to synchronous tile construction on main thread.
          if (controller.signal.aborted || this.pending.get(key) !== controller) return;
        }
      }
      if (!geometry) {
        ({ geometry, cellOffsets } = buildOpenTerrainTile({
          blendHeight, localSurface: local, runwayCutouts: cutouts,
          x, y, raster, east, south, southeast, water, project: this.project, protectedAreas: this.protectedAreas,
        }));
      }
      const detail = {
        map: { value: null },
        blend: { value: 0 },
        base: { value: null },
        edges: { value: new THREE.Vector4(1, 1, 1, 1) },
        corners: { value: new THREE.Vector4(1, 1, 1, 1) },
      };
      const material = terrainMaterial(detail, this.distanceFade, this.renderQuality, this.seaPalette, this.grain, this.demShadowAtlas, this.viirsNightLights, this.nearImageryAtlas);
      if (local) applyFarSunShadow(material);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.receiveShadow = this.renderQuality !== 'ultraLow';
      entry = { x, y, mesh, fullGeometry: geometry, cellOffsets, runwayCutouts: cutouts, runwayVisibilityKey: this.runwayVisibilityKey(), detail, water, raster, waterRetryAt: performance.now() + 8000, baseMap: null, detailLevel: zoom, bounds };
      entry.lakeGrade = (px, pz, height, native = false) =>
        this.lakeGrade(px, pz, height, native ? coarseCell / 2 : coarseCell);
      entry.inLake = (px, pz) => this.lakes.levelAt(px, pz) !== undefined;
      entry.dem = prepareStreamedDem(entry, [raster, east, south, southeast]);
      if (this.localImagery) {
        const [west, north, eastEdge, southEdge] = bounds;
        const extent = local?.extent ?? (half > 0 ? { minX: -half, maxX: half, minZ: -half, maxZ: half } : null);
        const overlaps = !extent || (west < extent.maxX && eastEdge > extent.minX && north < extent.maxZ && southEdge > extent.minZ);
        if (overlaps) {
          const localGeometry = buildLocalImageryGeometry(this.localImagery, x, y);
          if (localGeometry) {
            entry.localMesh = new THREE.Mesh(localGeometry, material);
            entry.localMesh.receiveShadow = this.renderQuality !== 'ultraLow';
            entry.localMesh.visible = false;
            mesh.add(entry.localMesh);
          }
        }
      }
      if (controller.signal.aborted || this.pending.get(key) !== controller) {
        this.releaseEntry(entry);
        return;
      }
      this.updateStreamedTile(entry);
      this.updateRenderGeometry(entry, key);
      const previous = this.tiles.get(key);
      if (previous?.baseMap) {
        entry.baseMap = previous.baseMap;
        entry.baseFromParent = previous.baseFromParent;
        entry.imageryRetryAt = previous.imageryRetryAt;
        entry.detail.base.value = previous.baseMap;
        this.applyImagery(entry, previous.baseMap);
        previous.baseMap = null;
      }
      if (previous?.detailMap) {
        entry.detailMap = previous.detailMap;
        entry.detailLevel = previous.detailLevel;
        entry.detail.map.value = previous.detailMap;
        entry.detail.blend.value = previous.detail.blend.value;
        entry.detailUpdatedAt = previous.detailUpdatedAt ?? performance.now();
        if (previous.detailLastVisibleAt !== undefined) {
          entry.detailLastVisibleAt = previous.detailLastVisibleAt;
        }
        previous.detailMap = null;
      }
      if (previous?.detail?.edges) {
        entry.detail.edges.value.copy(previous.detail.edges.value);
      }
      if (previous?.detail?.corners) {
        entry.detail.corners.value.copy(previous.detail.corners.value);
      }
      if (previous?.previousDetailMap) {
        entry.previousDetailMap = previous.previousDetailMap;
        previous.previousDetailMap = null;
      }
      this.tiles.set(key, entry);
      this.demShadowAtlas?.markDirty();
      this.shoreAtlas?.markDirty();
      this.group.add(mesh);
      this.lakeWater.sync(this.lakes, this.tiles);
      if (previous && previous !== entry) {
        this.releaseEntry(previous);
      }
      this.retry.delete(key);
    } catch {
      if (!controller.signal.aborted && this.pending.get(key) === controller) {
        this.retry.set(key, performance.now() + 4000);
      }
    } finally {
      if (this.pending.get(key) === controller) {
        this.pending.delete(key);
      }
    }
  }

  updateRenderGeometry(entry, key) {
    // Reduced tiles span ~4x more ground per triangle and could bridge a narrow
    // strip even after clipping, so keep the full mesh wherever a runway lives.
    const useReduced = this.reducedGeometry && key !== this.detailedKey && !entry.runwayCutouts?.length;
    if (useReduced && entry.reducedGeometry === undefined) {
      entry.reducedGeometry = buildReducedTerrainGeometry(entry.fullGeometry);
    }
    entry.mesh.geometry = (useReduced && entry.reducedGeometry) || entry.fullGeometry;
  }

  release(key, entry) {
    this.tiles.delete(key);
    this.releaseEntry(entry);
    this.lakeWater.sync(this.lakes, this.tiles);
  }

  releaseEntry({ mesh, localMesh, patchMesh, demPatch, fullGeometry, reducedGeometry, baseMap, detailMap, previousDetailMap, waterRequest }) {
    waterRequest?.abort();
    mesh.removeFromParent();
    (fullGeometry ?? mesh.geometry).dispose();
    reducedGeometry?.dispose();
    localMesh?.geometry.dispose();
    patchMesh?.geometry.dispose();
    demPatch?.geometry.dispose();
    baseMap?.dispose();
    disposeImageryTexture(detailMap);
    disposeImageryTexture(previousDetailMap);
    mesh.material.dispose();
  }

  hasVisibleLocalMesh() {
    for (const entry of this.tiles.values()) {
      if (entry.localMesh?.visible) return true;
    }
    return false;
  }

  dispose() {
    for (const controller of this.pending.values()) controller.abort();
    for (const [key, entry] of this.tiles) this.release(key, entry);
    this.farWanted?.clear();
    for (const key of this.farTiles.keys()) this.releaseFarTile(key);
    this.elevationCache.dispose();
    this.imageryCache.dispose();
    this.fallbackImageryCache?.dispose();
    this.rasters.clear();
    this.anchorHole?.value.set(...NO_ANCHOR_HOLE);
    this.silhouettePatch = null;
    this.patchJob = null;
    this.lakeWater.dispose();
    this.demShadowAtlas?.dispose();
    this.shoreAtlas?.dispose();
    this.nearImageryAtlas?.dispose();
    this.viirsNightLights?.dispose();
    this.group.removeFromParent();
  }
}


const frames = {
  lukla: { origin: luklaGrid.origin },
  incheon: {
    origin: INCHEON_PATCH.origin,
    insets: getInsetsForRegion('incheon'),
  },
  jeju: { origin: JEJU_ORIGIN, insets: getInsetsForRegion('jeju') },
  patagonia: { origin: { latitude: PATAGONIA_ORIGIN.lat, longitude: PATAGONIA_ORIGIN.lon } },
};

function originWithinBounds(origin, bounds) {
  if (!origin || !bounds) return false;
  const lat = origin.latitude ?? origin.lat;
  const lon = origin.longitude ?? origin.lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return lat >= bounds.south && lat <= bounds.north && lon >= bounds.west && lon <= bounds.east;
}

function setCorridorStreamersVisible(surface, visible) {
  if (surface?.corridorStreamer?.group) surface.corridorStreamer.group.visible = visible;
  if (surface?.regions) {
    for (const region of surface.regions.values()) {
      const streamer = region.terrain?.corridorStreamer ?? region.airport?.corridorStreamer;
      if (streamer?.group) streamer.group.visible = visible;
    }
  }
}

export function updateOpenWorldTerrain(sim) {
  const surface = sim.currentTerrain;
  const customOrigin = sim.world?.customOrigin ?? null;
  const frame = customOrigin
    ? { origin: customOrigin, protectedAreas: [], insets: parisShowcaseInsets(customOrigin) }
    : (Object.hasOwn(frames, sim.activeAirport) && frames[sim.activeAirport]);
  const originChanged = Boolean(
    surface?.openWorld && frame && (
      Math.abs(surface.openWorld.origin.latitude - frame.origin.latitude) > 1e-6
      || Math.abs(surface.openWorld.origin.longitude - frame.origin.longitude) > 1e-6
    )
  );
  if (sim.openWorldSurface !== surface || !frame || originChanged) {
    const previous = originChanged ? surface : sim.openWorldSurface;
    if (previous?.openWorld) {
      previous.openWorld.dispose();
      previous.openWorld = null;
      setCorridorStreamersVisible(previous, true);
    }
    sim.openWorldSurface = frame ? surface : null;
  }
  if (!frame) {
    setCorridorStreamersVisible(surface, true);
  }
  if (frame && surface?.mesh && (customOrigin || sim.activeAirport !== 'lukla' || surface.isLoaded)) {
    if (!surface.openWorld) {
      let localSurface = null;
      let protectedAreas = frame.protectedAreas;
      const airportMesh = customOrigin ? null : (surface.airportMesh ?? surface.anchorTerrain?.airportMesh);
      if (!customOrigin && sim.activeAirport === 'lukla') {
        const half = surface.size / 2;
        protectedAreas = [[-half, -half, half, half]];
        localSurface = surface;
      } else if (!customOrigin && protectedAreas?.length && surface.localSurface) {
        localSurface = surface.localSurface;
      } else if (!customOrigin && protectedAreas?.length && airportMesh?.geometry) {
        localSurface = {
          geometry: airportMesh.geometry,
          extent: surface.localImageryExtent
            ? { minX: surface.localImageryExtent[0], minZ: surface.localImageryExtent[1],
              maxX: surface.localImageryExtent[2], maxZ: surface.localImageryExtent[3] }
            : { minX: -3200, maxX: 3200, minZ: -1500, maxZ: 1500 },
        };
      }
      const activeRegionPack = originWithinBounds(frame.origin, sim.pinnedAddonPack?.bounds)
        ? sim.pinnedAddonPack
        : null;
      surface.openWorld = new OpenWorldTerrain({
        ...frame,
        protectedAreas,
        localSurface,
        world: sim.world,
        quality: sim.renderQuality,
        ...(activeRegionPack?.cacheOptions && !isExampleTileUrl(activeRegionPack.urlTemplate) ? { imageryCache: new TileCacheManager({
          ...activeRegionPack.cacheOptions,
          enableBrowserCache: false,
          maxMemoryTiles: 128,
          maxConcurrent: 6,
        }) } : {}),
        ...(activeRegionPack?.cacheOptions && !isExampleTileUrl(activeRegionPack.urlTemplate) ? { fallbackImagery: true } : {}),
        ...(activeRegionPack?.palette?.sea ? { seaPalette: activeRegionPack.palette.sea } : {}),
      });
      surface.mesh.add(surface.openWorld.group);
    }
    if (surface.openWorld && !surface.openWorld.world && sim.world) {
      surface.openWorld.world = sim.world;
    }
    setCorridorStreamersVisible(surface, false);
    const height = sim.renderer?.getDrawingBufferSize?.(viewportSize)?.y;
    const maxAnisotropy = sim.renderer?.capabilities?.getMaxAnisotropy?.() ?? defaultAnisotropy;
    surface.openWorld.setImageryQuality(sim.renderQuality, maxAnisotropy);
    surface.openWorld.update(sim.position, sim.linearVelocity, sim.camera, height,
      sim.renderQuality === 'ultraLow');
    surface.openWorld.lakeWater.syncAtmosphere(sim.water);
    surface.openWorld.lakeWater.updateVisibility(sim.camera);
  }
  const world = surface?.openWorld;
  const farVisible = Boolean(frame && world?.farOpacity.value && world.farTiles.size);
  if (sim.camera?.isPerspectiveCamera) {
    const far = farVisible ? highAltitudeClipM : nearClipM;
    if (sim.camera.far !== far) {
      sim.camera.far = far;
      sim.camera.updateProjectionMatrix();
    }
  }
  setMapAttributionSource('open-world-attribution', Boolean(world?.tiles.size || farVisible));
}
