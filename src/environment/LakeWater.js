import * as THREE from 'three';
import { OCEAN_NOISE_GLSL, OCEAN_SURFACE_GLSL } from './WaterOcean.js';
import { SHORE_MAX_DIST_M, shoreDistanceUniforms } from './shoreDistanceField.js';

/**
 * Procedural lake water (#1170, #1444).
 *
 * Every mapped lake piece the LakeRegistry holds is triangulated from the
 * mapped polygon itself at its lake's level, so the shoreline follows the map
 * rather than the 120 m terrain grid; the pieces of a loaded terrain tile share
 * one mesh and one draw call. The shading is the sea's
 * (OCEAN_SURFACE_GLSL) with short, weak wind ripples, no swell and no rim.
 */

// Inland water is darker and greener than the open sea.
export const LAKE_DEEP_COLOR = 0x0f2a2c;
export const LAKE_SHALLOW_COLOR = 0x2a5a52;
export const LAKE_ROUGHNESS = 0.22;
// The levelled bed sits this far under the surface, so the two never share a depth.
export const LAKE_BED_DEPTH_M = 1.5;
// Terrain just outside the mapped shore is capped this far above the level.
export const LAKE_SHORE_LIFT_M = 0.3;
// Ripple steepness and the slope variance they leave once none is resolved:
// 0.5·s²·|gradient|², with the cross modulation's mean |gradient|² = 1 + 0.258²/2.
export const LAKE_RIPPLE_STEEPNESS = Object.freeze([0.006, 0.012, 0.016, 0.020]);
export const LAKE_UNRESOLVED_VARIANCE = LAKE_RIPPLE_STEEPNESS
  .reduce((sum, steepness) => sum + 0.5 * steepness ** 2 * (1 + 0.258 ** 2 / 2), 0);
// Beyond this the lake is fog and the graded, water-tinted terrain under it
// stands in; hidden again only past LAKE_WATER_FAR_M × 1.1 so it cannot flicker.
export const LAKE_WATER_FAR_M = 20000;

const signedArea = ring => {
  let area = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    area += (ring[j] - ring[i]) * (ring[j + 1] + ring[i + 1]);
  }
  return area / 2;
};

function containsPoint(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], zi = ring[i + 1], xj = ring[j], zj = ring[j + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

const toPoints = ring => {
  const points = [];
  for (let i = 0; i < ring.length; i += 2) points.push(new THREE.Vector2(ring[i], ring[i + 1]));
  return points;
};

/**
 * Triangulate one lake piece: rings are flat [x, z, x, z, ...] arrays in the
 * order the vector tile gives them, outer rings first with their holes after.
 * Rings wound like the first are outer rings; the others are holes of the
 * outer ring that contains them. Returns positions (x, 0, z) with an
 * upward-facing index buffer.
 */
export function triangulateLakePiece(rings) {
  const usable = rings.filter(ring => ring.length >= 6 && signedArea(ring) !== 0);
  if (!usable.length) return null;
  const outerSign = Math.sign(signedArea(usable[0]));
  const polygons = [];
  for (const ring of usable) {
    if (Math.sign(signedArea(ring)) === outerSign) {
      polygons.push({ outer: ring, holes: [] });
      continue;
    }
    const owner = polygons.find(({ outer }) => containsPoint(outer, ring[0], ring[1])) ?? polygons.at(-1);
    owner?.holes.push(ring);
  }
  const positions = [];
  const indices = [];
  for (const { outer, holes } of polygons) {
    const contour = toPoints(outer);
    const holePoints = holes.map(toPoints);
    const base = positions.length / 3;
    // triangulateShape drops closing points that repeat the first, in place,
    // so the flattened vertex list below matches its indices.
    const triangles = THREE.ShapeUtils.triangulateShape(contour, holePoints);
    const flat = [contour, ...holePoints].flat();
    for (const point of flat) positions.push(point.x, 0, point.y);
    for (const [a, b, c] of triangles) {
      const pa = flat[a], pb = flat[b], pc = flat[c];
      // In the xz plane, an upward normal needs (b - a) × (c - a) to have a positive y.
      const up = (pc.x - pa.x) * (pb.y - pa.y) - (pb.x - pa.x) * (pc.y - pa.y) > 0;
      if (up) indices.push(base + a, base + b, base + c);
      else indices.push(base + a, base + c, base + b);
    }
  }
  if (!indices.length) return null;
  return { positions: new Float32Array(positions), indices };
}

/**
 * One geometry for every lake piece of a tile, each at its lake's level, so a
 * tile costs one draw call however many ponds it maps.
 */
export function lakeWaterGeometry(parts) {
  const positions = [];
  const indices = [];
  for (const { rings, level } of parts) {
    const triangulated = triangulateLakePiece(rings);
    if (!triangulated) continue;
    const base = positions.length / 3;
    for (let i = 0; i < triangulated.positions.length; i += 3) {
      positions.push(triangulated.positions[i], level, triangulated.positions[i + 2]);
    }
    for (const index of triangulated.indices) indices.push(base + index);
  }
  if (!indices.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const normals = new Float32Array(positions.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(positions.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(indices, 1) : new THREE.Uint16BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}

export function createLakeWaterMaterial(quality = 'high') {
  return new THREE.ShaderMaterial({
    name: 'Lake water',
    defines: {
      WATER_FLAT: quality === 'ultraLow' ? 1 : 0,
      LAKE_UNRESOLVED_VARIANCE: LAKE_UNRESOLVED_VARIANCE.toFixed(8),
    },
    lights: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
      ...shoreDistanceUniforms,
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.5, 0.6, 0.4).normalize() },
      uDeepColor: { value: new THREE.Color(LAKE_DEEP_COLOR) },
      uShallowColor: { value: new THREE.Color(LAKE_SHALLOW_COLOR) },
      uRoughness: { value: LAKE_ROUGHNESS },
      uDaylightScale: { value: 1.0 },
      uSunColor: { value: new THREE.Color(0xffeedd) },
      uFogColor: { value: new THREE.Color(0xc8def4) },
      uFogHeightFalloff: { value: 0.00068 },
      uBaseFogDensity: { value: 0.00020 },
    },
    vertexShader: /* glsl */`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      #include <shadowmap_pars_vertex>

      varying vec3 vWorldPos;

      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
        #include <logdepthbuf_vertex>
        vec3 transformedNormal = normalMatrix * normal;
        #include <shadowmap_vertex>
      }
    `,
    fragmentShader: /* glsl */`
      #include <common>
      #include <logdepthbuf_pars_fragment>
      #include <bsdfs>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>
      #include <shadowmask_pars_fragment>

      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform float uRoughness;
      uniform float uDaylightScale;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform float uFogHeightFalloff;
      uniform float uBaseFogDensity;
      uniform sampler2D uShoreFieldTex;
      uniform vec4 uShoreFieldBounds;
      uniform sampler2D uShoreImageryTex;
      uniform float uShoreImageryEnabled;

      varying vec3 vWorldPos;

      ${OCEAN_NOISE_GLSL}
      ${OCEAN_SURFACE_GLSL}

      // The sea's ripple filter: ripples finer than a few pixels per cycle turn
      // into roughness instead of shimmering (see WaterOcean). The phase change
      // per pixel is k·gradient·dp, taken from the pixel footprint dpdx/dpdy, so
      // no derivative sits inside the distance branch below.
      vec3 rippleSlope(vec2 direction, float steepness, float wavelength, float speed, vec2 dpdx, vec2 dpdy) {
        vec2 dir = normalize(direction);
        float k = 6.2831853 / wavelength;
        vec2 p = vWorldPos.xz;
        vec2 crossDir = vec2(-dir.y, dir.x);
        float crossPhase = dot(p, crossDir) * k * 0.43 + uTime * 0.13;
        float phase = k * (dot(dir, p) - sqrt(9.8 / k) * speed * uTime) + 0.6 * sin(crossPhase);
        vec2 gradient = dir + 0.258 * cos(crossPhase) * crossDir;
        float phasePerPixel = k * length(vec2(dot(gradient, dpdx), dot(gradient, dpdy)));
        float resolved = 1.0 - smoothstep(0.52, 2.09, phasePerPixel);
        vec2 slope = gradient * steepness * cos(phase) * resolved;
        float variance = 0.5 * steepness * steepness * dot(gradient, gradient) * (1.0 - resolved * resolved);
        return vec3(slope, variance);
      }

      void main() {
        #include <logdepthbuf_fragment>
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        #if defined(WATER_FLAT) && WATER_FLAT == 1
          vec3 ripples = vec3(0.0);
          vec3 normal = vec3(0.0, 1.0, 0.0);
          float lakePatch = 0.5;
          float lakeRipples = 0.5;
        #else
          // Sheltered water: catspaw ripples plus broad tailfin-style wind lanes and patches
          // so lakes stay textured from altitude instead of collapsing to a flat teal sheet.
          vec2 dpdx = dFdx(vWorldPos.xz), dpdy = dFdy(vWorldPos.xz);
          float footprint = max(length(dpdx), length(dpdy));
          vec2 lakeXZ = vWorldPos.xz;
          vec2 windDir = vec2(0.842, 0.54);
          vec2 windDrift = lakeXZ - windDir * uTime * 2.1;
          vec2 windLanes = vec2(dot(windDrift, windDir), dot(windDrift, vec2(-0.54, 0.842)));
          vec2 patchUv = vec2(dot(lakeXZ, vec2(0.00057, 0.00041)), dot(lakeXZ, vec2(-0.0012, 0.00164))) - uTime * vec2(0.004, 0.0015);
          float lakePatch = gustNoise(patchUv) * 0.6 + gustNoise(patchUv * 2.3 + 7.1) * 0.4;
          float lakeStreak = gustNoise(windLanes * vec2(0.0027, 0.0063) + lakePatch * vec2(1.28, -1.57));
          float lakeSmallGust = gustNoise(windDrift * 0.0138 + lakeStreak * 1.45);
          float lakeRipples = mix(lakeStreak, lakeSmallGust, (1.0 - smoothstep(10.0, 58.0, footprint)) * 0.41);
          vec3 ripples;
          // Far away even the longest ripple (2.4 m, k 2.62) is under three pixels
          // a cycle and the filter leaves only its roughness: a plain reflection
          // with that roughness looks the same without the four wave evaluations.
          if (footprint * 2.62 > 2.4) {
            ripples = vec3(0.0, 0.0, LAKE_UNRESOLVED_VARIANCE);
          } else {
            ripples = rippleSlope(vec2(-0.6, 0.8), 0.006, 2.4, 1.0, dpdx, dpdy)
                    + rippleSlope(vec2(0.2, -1.0), 0.012, 1.1, 1.0, dpdx, dpdy)
                    + rippleSlope(vec2(0.8, 0.6), 0.016, 0.57, 0.9, dpdx, dpdy)
                    + rippleSlope(vec2(-0.9, 0.3), 0.020, 0.31, 0.8, dpdx, dpdy);
          }
          // Subtle wind-lane tilt so broad gusts stay legible in the sky reflection at altitude,
          // using independent lakeStreak/lakePatch axes and fading at far grazing footprints.
          float gustState = smoothstep(0.16, 0.85, lakePatch) * 0.75 + 0.68;
          float laneFade = 1.0 - smoothstep(40.0, 180.0, footprint);
          vec2 laneSlope = (vec2(lakeStreak, lakePatch) - 0.5) * 0.032 * gustState * laneFade;
          vec3 normal = normalize(vec3(-(ripples.x + laneSlope.x), 1.0, -(ripples.y + laneSlope.y)));
        #endif
        float gustRough = mix(0.82, 1.18, clamp(lakePatch * 0.6 + lakeRipples * 0.4, 0.0, 1.0));
        float roughness = pow(pow(uRoughness * 0.714 * gustRough, 4.0) + ripples.z, 0.25);
        vec3 lightDir = normalize(uSunDir);
        float sunVisibility = mix(1.0, getShadowMask(), smoothstep(-0.04, 0.15, lightDir.y));
        // Tailfin lake-body modulation: break up the uniform teal sheet with wind-dappled tones.
        float bodyMod = (lakePatch * 0.46 + 0.77) * (lakeRipples * 0.16 + 0.92);
        vec3 lakeDeep = uDeepColor * bodyMod;
        vec3 lakeShallow = mix(uDeepColor, uShallowColor, clamp(lakePatch * 0.65 + lakeRipples * 0.35, 0.0, 1.0)) * bodyMod;
        float shoreBankCalm = 1.0;
        #if !(defined(WATER_FLAT) && WATER_FLAT == 1)
          // Reuse the shared shore distance/imagery atlas (active on high/balanced) to pull
          // real-world lake colour (alpine turquoise, sediment-rich reservoirs) and soften
          // the transition near the mapped shoreline without extra textures or draw calls.
          if (uShoreFieldBounds.w > 0.0) {
            vec2 shoreUv = (vWorldPos.xz - uShoreFieldBounds.xy) * uShoreFieldBounds.z;
            vec2 shoreEdge = abs(shoreUv - 0.5) * 2.0;
            float shoreMargin = max(shoreEdge.x, shoreEdge.y);
            if (shoreMargin < 0.98) {
              float shoreFade = 1.0 - smoothstep(0.75, 0.98, shoreMargin);
              float shoreDistM = textureLod(uShoreFieldTex, shoreUv, 0.0).r * ${SHORE_MAX_DIST_M}.0;
              float nearBank = (1.0 - smoothstep(0.0, 120.0, shoreDistM)) * shoreFade;
              shoreBankCalm = mix(1.0, 0.45, nearBank);
              if (uShoreImageryEnabled > 0.5) {
                vec3 img = textureLod(uShoreImageryTex, shoreUv, 0.0).rgb;
                vec3 survey = textureLod(uShoreImageryTex, shoreUv, 4.0).rgb;
                float waterCue = smoothstep(-0.02, 0.06, max(img.b, img.g) - img.r * 0.95);
                float cloud = smoothstep(0.36, 0.79, survey.r) * (1.0 - smoothstep(0.024, 0.14, min(img.g, img.b) - img.r));
                float imgWeight = waterCue * (1.0 - cloud) * shoreFade;
                // Tailfin sediment & blue-green return: keeps real turquoise/teal/olive lake hues.
                float sediment = smoothstep(-0.006, 0.044, survey.g - survey.b * 0.72);
                vec3 tailfinLake = mix(vec3(0.005, 0.032, 0.055), vec3(0.036, 0.077, 0.056), sediment);
                vec3 sampledTint = mix(tailfinLake, mix(img, survey, 0.40), 0.78) * bodyMod;
                lakeDeep = mix(lakeDeep, sampledTint * 0.88, imgWeight * 0.72);
                lakeShallow = mix(lakeShallow, sampledTint * mix(1.12, 1.28, nearBank), imgWeight * 0.82);
              }
              lakeShallow = mix(lakeShallow, lakeShallow * 1.18, nearBank * 0.35);
            }
          }
        #endif
        float sunBreak = smoothstep(0.19, 0.86, lakeRipples * 0.68 + lakePatch * 0.32);
        float glitter = mix(0.58, 1.53, sunBreak) * shoreBankCalm;
        vec3 color = oceanSurfaceColorShaded(viewDir, normal, roughness, sunVisibility,
          lightDir, uSunColor, uFogColor, lakeDeep, lakeShallow, uDaylightScale, glitter);

        // The sea's height-weighted haze, so lake and sea fade alike.
        float dist = length(cameraPosition - vWorldPos);
        float camY = max(0.0, cameraPosition.y);
        float ptY = max(0.0, vWorldPos.y);
        float deltaY = abs(camY - ptY);
        float hWeight = deltaY < 2.0
          ? exp(-uFogHeightFalloff * camY)
          : (exp(-uFogHeightFalloff * min(camY, ptY)) - exp(-uFogHeightFalloff * max(camY, ptY))) / (uFogHeightFalloff * deltaY);
        float fogExp = uBaseFogDensity * hWeight * dist;
        float fogFactor = clamp(1.0 - exp(-fogExp * fogExp), 0.0, 1.0);

        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(uFogColor, 1.0)).rgb, fogFactor);
      }
    `,
    // Presets without logarithmicDepthBuffer (performance, ultraLow) have a 24-bit depth
    // buffer whose step exceeds LAKE_BED_DEPTH_M beyond ~1.5 km (near 0.2 m, far 45 km), so the
    // lake and its levelled bed, which lies BELOW the water, z-fight. Unlike the sea, whose
    // terrain sits above it, the water must win: pull it one depth step toward the camera.
    // (Ignored under logarithmicDepthBuffer, where gl_FragDepth separates them exactly.)
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
}

const eye = new THREE.Vector3();
const center = new THREE.Vector3();

// Uniforms the sea keeps current with the sky and the clock.
const SHARED_UNIFORMS = ['uTime', 'uSunDir', 'uSunColor', 'uFogColor', 'uFogHeightFalloff', 'uBaseFogDensity', 'uDaylightScale'];

export class LakeWater {
  constructor({ quality = 'high' } = {}) {
    this.quality = quality;
    this.group = new THREE.Group();
    this.group.name = 'Lake water';
    this.material = createLakeWaterMaterial(quality);
    // Tile key → { mesh, parts }: one merged mesh per terrain tile.
    this.tiles = new Map();
    // Streaming bookkeeping for captures: meshes built, and lakes whose level
    // moved under a mesh already shown.
    this.stats = { builds: 0, levelMoves: 0, lastSyncMs: 0 };
  }

  /**
   * Match the meshes to the registry's pieces and levels. Only tiles in
   * `shown` (the loaded terrain tiles; anything with has(key)) get water:
   * without its tile the levelled bed and the shore around it are gone.
   */
  sync(registry, shown = null) {
    const started = performance.now();
    const wanted = new Map();
    for (const lake of registry.lakes.values()) {
      if (lake.level === undefined) continue;
      for (const [key, piece] of lake.pieces) {
        if (shown && !shown.has(key)) continue;
        let parts = wanted.get(key);
        if (!parts) wanted.set(key, parts = []);
        parts.push({ piece, rings: piece.rings, level: lake.level });
      }
    }
    for (const [key, current] of this.tiles) {
      if (wanted.has(key)) continue;
      this.release(current.mesh);
      this.tiles.delete(key);
    }
    for (const [key, parts] of wanted) {
      const current = this.tiles.get(key);
      if (current && current.parts.length === parts.length
        && current.parts.every((part, i) => part.piece === parts[i].piece && part.level === parts[i].level)) continue;
      if (current) {
        this.release(current.mesh);
        if (current.parts.some((part, i) => parts[i] && part.level !== parts[i].level)) this.stats.levelMoves++;
      }
      const geometry = lakeWaterGeometry(parts);
      this.stats.builds++;
      let mesh = null;
      if (geometry) {
        mesh = new THREE.Mesh(geometry, this.material);
        mesh.name = `Lake water ${key}`;
        mesh.receiveShadow = this.quality !== 'ultraLow';
        mesh.matrixAutoUpdate = false;
        this.group.add(mesh);
      }
      this.tiles.set(key, { mesh, parts });
    }
    this.stats.lastSyncMs = performance.now() - started;
  }

  /**
   * Hide lakes past LAKE_WATER_FAR_M from the camera, where fog has taken them
   * and the water-tinted bed stands in, with a 10% band so the edge cannot flicker.
   */
  updateVisibility(camera) {
    if (!camera) return;
    camera.getWorldPosition(eye);
    for (const { mesh } of this.tiles.values()) {
      if (!mesh) continue;
      const sphere = mesh.geometry.boundingSphere;
      center.copy(sphere.center).applyMatrix4(mesh.matrixWorld);
      const distance = Math.max(0, center.distanceTo(eye) - sphere.radius);
      if (mesh.visible && distance > LAKE_WATER_FAR_M * 1.1) mesh.visible = false;
      else if (!mesh.visible && distance < LAKE_WATER_FAR_M) mesh.visible = true;
    }
  }

  /** Follow the sea's clock, sun and haze; a missing sea leaves the defaults. */
  syncAtmosphere(water) {
    const source = water?.material?.uniforms;
    if (source) {
      const target = this.material.uniforms;
      for (const name of SHARED_UNIFORMS) {
        const value = source[name]?.value;
        if (value === undefined) continue;
        if (typeof value === 'number') target[name].value = value;
        else target[name].value.copy(value);
      }
    }
    const quality = water?.quality ?? this.quality;
    if (quality !== this.quality) this.setQuality(quality);
  }

  setQuality(quality) {
    this.quality = quality;
    const flat = quality === 'ultraLow' ? 1 : 0;
    if (this.material.defines.WATER_FLAT !== flat) {
      this.material.defines.WATER_FLAT = flat;
      this.material.needsUpdate = true;
    }
    for (const { mesh } of this.tiles.values()) if (mesh) mesh.receiveShadow = !flat;
  }

  release(mesh) {
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.geometry.dispose();
  }

  dispose() {
    for (const { mesh } of this.tiles.values()) this.release(mesh);
    this.tiles.clear();
    this.material.dispose();
    this.group.removeFromParent();
  }
}
