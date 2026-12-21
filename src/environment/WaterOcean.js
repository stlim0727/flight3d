import * as THREE from 'three';
import { AERIAL_SEA_GLSL } from './AerialPerspective.js';
import { CLOUD_LIGHT_GLSL, cloudLightUniforms } from './CloudLight.js';
import { SHORE_MAX_DIST_M, shoreDistanceUniforms } from './shoreDistanceField.js';
import { viirsNightUniforms } from './viirsNightLights.js';

/**
 * Shared procedural noise for sea and lake wind lanes, patches, and chop (tailfin parity).
 */
export const OCEAN_NOISE_GLSL = /* glsl */`
  float seaHash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float seaVnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(seaHash21(i), seaHash21(i + vec2(1.0, 0.0)), f.x),
               mix(seaHash21(i + vec2(0.0, 1.0)), seaHash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  float gustCorner(vec2 o, vec2 id) {
    float r = seaHash21(id) * 4.0 - 2.0;
    vec2 g = vec2(abs(r) - 1.0, abs(abs(r + 1.0) - 2.0) - 1.0);
    float k = max(0.0, 0.5 - dot(o, o));
    k *= k;
    return k * k * dot(g, o);
  }

  // Triangular-lattice gradient noise for wind lanes and ripples, about 0..1.
  float gustNoise(vec2 p) {
    float skew = (p.x + p.y) * 0.3660254;
    vec2 cell = floor(p + skew);
    vec2 a = p - cell + (cell.x + cell.y) * 0.21132487;
    float side = step(a.y, a.x);
    vec2 mid = vec2(side, 1.0 - side);
    vec2 b = a - mid + 0.21132487;
    vec2 c = a - 0.57735027;
    return (gustCorner(a, cell) + gustCorner(b, cell + mid) + gustCorner(c, cell + 1.0)) * 38.0 + 0.5;
  }
`;

/**
 * Sea colour, shared with the sky pass, which carries the same sea from the mesh rim to
 * the horizon (#751). `skyColor` is the haze colour the reflection is built on.
 */
export const OCEAN_SURFACE_GLSL = /* glsl */`
  ${AERIAL_SEA_GLSL}

  vec3 oceanSurfaceColorShaded(vec3 viewDir, vec3 normal, float roughness, float sunVisibility,
      vec3 sunDir, vec3 sunColor, vec3 skyColor, vec3 deepColor, vec3 shallowColor, float daylightScale,
      float glitterScale) {
    // Water is a dielectric (F0 ~ 0.02), with stronger sky reflection at grazing angles.
    float cosTheta = clamp(dot(viewDir, normal), 0.0, 1.0);
    float fresnel = 0.0204 + 0.96 * pow(1.0 - cosTheta, 5.0);
    vec3 halfVec = normalize(sunDir + viewDir);
    float nDotH = max(0.0, dot(normal, halfVec));
    float daylight = smoothstep(-0.04, 0.15, sunDir.y);
    // Gaussian slope distribution of unresolved facets (tailfin parity): normalized by
    // variance, with view-dependent masking and soft highlight rolloff so the sun glint
    // does not blow out into a flat white disc at altitude.
    float alpha2 = pow(roughness, 4.0);
    float ndhClamped = clamp(nDotH, 0.01, 1.0);
    float slopeSq = 1.0 / (ndhClamped * ndhClamped) - 1.0;
    float glintVariance = alpha2 * 1.5 + 0.002;
    float distribution = exp(-slopeSq / glintVariance) / max(0.00001, 3.14159265 * glintVariance);
    float specF = 0.0204 + 0.98 * pow(1.0 - clamp(dot(viewDir, halfVec), 0.0, 1.0), 5.0);
    float glint = distribution * specF * glitterScale / (max(cosTheta, 0.025) * 3.6 + 0.22);
    float sunGlint = (glint * 1.26 / (glint * 0.34 + 1.0)) * daylight * sunVisibility;
    float skyHeight = clamp(reflect(-viewDir, normal).y, 0.0, 1.0);
    vec3 skyReflection = mix(skyColor, skyColor * vec3(0.42, 0.62, 0.85), sqrt(skyHeight));
    vec3 waterColor = mix(deepColor, shallowColor, 0.12) * mix(0.08, 0.7 * daylightScale, daylight);
    // Shadowed water loses the sun glint and the sunlight scattered back out of the
    // water body and unresolved ripples. The sky reflection dims with them: it is most
    // of what a chase camera sees, and left alone it would hide the height cue (#648).
    return mix(waterColor, skyReflection, fresnel) * mix(0.55, 1.0, sunVisibility) + sunColor * sunGlint;
  }

  vec3 oceanSurfaceColor(vec3 viewDir, vec3 normal, float roughness, float sunVisibility,
      vec3 sunDir, vec3 sunColor, vec3 skyColor, vec3 deepColor, vec3 shallowColor, float daylightScale) {
    return oceanSurfaceColorShaded(viewDir, normal, roughness, sunVisibility,
      sunDir, sunColor, skyColor, deepColor, shallowColor, daylightScale, 1.0);
  }

  // The sea where a sight line leaving the eye along "direction" strikes the sphere, every
  // ripple unresolved. grazing2 is aerialSeaReach's, clamped to the horizon.
  vec3 oceanFarColor(vec3 direction, float grazing2,
      vec3 sunDir, vec3 sunColor, vec3 skyColor, vec3 deepColor, vec3 shallowColor, float roughness, float daylightScale) {
    float curve = - direction.y - sqrt(grazing2); // distance to the sea over the earth's radius
    vec3 seaNormal = normalize(vec3(direction.x * curve, 1.0, direction.z * curve));
    return oceanSurfaceColor(-direction, seaNormal, roughness, 1.0,
      sunDir, sunColor, skyColor, deepColor, shallowColor, daylightScale);
  }
`;

/**
 * Realistic Sunlight-Reflecting Ocean Water with Gerstner Waves
 * Features broad swell displacement, filtered per-pixel ripples, Fresnel reflections,
 * deep oceanic color absorption, and wave height query for floating ships.
 */
export class WaterOcean {
  constructor(size = 36000, segments = 180, options = {}) {
    this.size = size;
    this.quality = options.quality ?? 'high';
    this.segments = this.quality === 'ultraLow' ? 64 : segments;
    // Camera snapping stays on a fixed 200 m grid: mesh density changes must not
    // make the camera-following sea jump farther as the tier drops.
    const baseSegments = options.snapSegments ?? 180;
    this.snapStep = options.snapStep ?? (this.size / baseSegments);
    this.waterLevel = 0.0;
    this.sunDirection = new THREE.Vector3(0.5, 0.6, 0.4).normalize();

    this.initWater();
  }

  initWater() {
    // Plane geometry for water
    this.geometry = new THREE.PlaneGeometry(this.size, this.size, this.segments, this.segments);
    this.geometry.rotateX(-Math.PI * 0.5);

    // Broad geometry swell and filtered fragment detail share world-space coordinates.
    // `lights` feeds the sun's shadow map in, so an aircraft skimming the sea shadows it
    // the way it shadows land; tiers without shadow maps compile the lookup out.
    this.material = new THREE.ShaderMaterial({
      defines: {
        WATER_FLAT: this.quality === 'ultraLow' ? 1 : 0
      },
      lights: true,
      uniforms: {
        ...cloudLightUniforms,
        ...shoreDistanceUniforms,
        ...viirsNightUniforms,
        uSeaState: { value: 1.0 },
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
        uTime: { value: 0 },
        uSunDir: { value: this.sunDirection },
        uDeepColor: { value: new THREE.Color(0x0a284a) },   // Deep ocean navy
        uShallowColor: { value: new THREE.Color(0x136a8a) },// Shallow coastal turquoise
        uRoughness: { value: 0.252 },
        uDaylightScale: { value: 1.0 },
        uSunColor: { value: new THREE.Color(0xffeedd) },
        uFogColor: { value: new THREE.Color(0xc8def4) },
        uFogDensity: { value: 0.00020 },
        uFogHeightFalloff: { value: 0.00068 },
        uBaseFogDensity: { value: 0.00020 },
        uEdgeFadeStart: { value: this.size * 0.5 * 0.70 },
        uEdgeFadeEnd: { value: this.size * 0.5 * 0.95 }
      },
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        #include <shadowmap_pars_vertex>

        uniform float uTime;
        varying vec3 vWorldPos;
        varying vec2 vLocalPos;

        // Gerstner Wave function
        vec3 gerstnerWave(vec2 dir, float steepness, float wavelength, float speed, vec2 pos, float time) {
          float k = 6.2831853 / wavelength;
          float c = sqrt(9.8 / k) * speed;
          float f = k * (dot(dir, pos) - c * time);
          float a = steepness / k;

          return vec3(
            dir.x * (a * cos(f)),
            a * sin(f),
            dir.y * (a * cos(f))
          );
        }

        void main() {
          vec3 pos = position;
          vLocalPos = pos.xz;

          // Evaluate Gerstner waves in global world coordinates so wave phase is invariant to mesh translation
          vec4 baseWorldPos = modelMatrix * vec4(pos, 1.0);
          vec2 worldXZ = baseWorldPos.xz;

          #if defined(WATER_FLAT) && WATER_FLAT == 1
            vec3 displacedWorld = baseWorldPos.xyz;
            vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
          #else
            // Only broad swell belongs on the 200m grid. Short waves are shaded per pixel.
            vec3 totalDisplacement = gerstnerWave(normalize(vec2(1.0, 0.4)), 0.0024, 1600.0, 1.0, worldXZ, uTime)
                                   + gerstnerWave(normalize(vec2(-0.6, 0.8)), 0.0024, 900.0, 1.2, worldXZ, uTime);
            vec3 displacedWorld = baseWorldPos.xyz + totalDisplacement;
            vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0) + viewMatrix * vec4(totalDisplacement, 0.0);
          #endif

          vWorldPos = displacedWorld;
          gl_Position = projectionMatrix * mvPosition;
          #include <logdepthbuf_vertex>

          // Shadow lookup at the displaced surface, offset along the flat-sea normal.
          vec4 worldPosition = vec4(displacedWorld, 1.0);
          vec3 transformedNormal = normalMatrix * normal;
          #include <shadowmap_vertex>
        }
      `,
      fragmentShader: `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        #include <bsdfs>
        #include <lights_pars_begin>
        #include <shadowmap_pars_fragment>
        #include <shadowmask_pars_fragment>

        uniform vec3 uSunDir;
        uniform vec3 uDeepColor;
        uniform vec3 uShallowColor;
        uniform float uRoughness;
        uniform float uDaylightScale;
        uniform vec3 uSunColor;
        ${CLOUD_LIGHT_GLSL}
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uFogHeightFalloff;
        uniform float uBaseFogDensity;
        uniform float uTime;
        uniform float uEdgeFadeStart;
        uniform float uEdgeFadeEnd;

        varying vec3 vWorldPos;
        varying vec2 vLocalPos;
        uniform sampler2D uShoreFieldTex;
        uniform vec4 uShoreFieldBounds;
        uniform sampler2D uShoreImageryTex;
        uniform float uShoreImageryEnabled;
        uniform sampler2D uViirsNightTex;
        uniform vec4 uViirsNightBounds;
        uniform float uSeaState;

        ${OCEAN_NOISE_GLSL}

        ${OCEAN_SURFACE_GLSL}

        // Integrate unresolved wave slopes into roughness instead of displaying
        // metre-scale rings from altitude. Derivatives include perspective,
        // viewing direction, resolution and the phase modulation itself.
        vec3 waveSlope(vec2 direction, float steepness, float wavelength, float speed) {
          vec2 dir = normalize(direction);
          vec2 crossDir = vec2(-dir.y, dir.x);
          float k = 6.2831853 / wavelength;
          vec2 p = vWorldPos.xz;
          float crossPhase = dot(p, crossDir) * k * 0.43 + uTime * 0.13;
          float obliquePhase = dot(p, vec2(0.37, 0.93)) * k * 0.71 - uTime * 0.09;
          float modulated = wavelength < 10.0 ? 1.0 : 0.0;
          float phase = k * (dot(dir, p) - sqrt(9.8 / k) * speed * uTime)
                      + modulated * (0.6 * sin(crossPhase) + 0.4 * sin(obliquePhase));
          vec2 gradient = dir + modulated * (
            0.258 * cos(crossPhase) * crossDir
            + 0.284 * cos(obliquePhase) * vec2(0.37, 0.93));
          float phasePerPixel = length(vec2(dFdx(phase), dFdy(phase)));
          // Fully resolve at >=12 pixels/cycle, blend into the BRDF by 3 pixels/cycle.
          float resolved = 1.0 - smoothstep(0.52, 2.09, phasePerPixel);
          vec2 slope = gradient * steepness * cos(phase) * resolved;
          float variance = 0.5 * steepness * steepness * dot(gradient, gradient)
                         * (1.0 - resolved * resolved);
          return vec3(slope, variance);
        }

        void main() {
          // Nothing is drawn past the rim circle, where the square mesh would show its corners.
          if (length(vLocalPos) > uEdgeFadeEnd) discard;
          #include <logdepthbuf_fragment>
          #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
            if (vIsPerspective != 0.0) {
              float camHeight = max(0.01, cameraPosition.y);
              float crestLift = clamp(vWorldPos.y, -2.0, camHeight * 0.95);
              float seaLevelRayScale = (camHeight + 0.35) / max(0.01, camHeight - crestLift);
              float seaLevelFragDepth = 1.0 + max(0.0, vFragDepth - 1.0) * seaLevelRayScale;
              float waterDepthBias = max(0.5, 0.002 * seaLevelFragDepth);
              gl_FragDepth = log2(max(1.0, seaLevelFragDepth + waterDepthBias)) * logDepthBufFC * 0.5;
            }
          #endif

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          // Pixel footprint on the sea, taken outside any branch (derivatives).
          float seaFootprint = length(fwidth(vWorldPos.xz));
          vec2 seaXZ = vWorldPos.xz;
          vec2 windDir = vec2(0.842, 0.54);
          vec2 windDrift = seaXZ - windDir * uTime * 3.3;
          vec2 windLanes = vec2(dot(windDrift, windDir), dot(windDrift, vec2(-0.54, 0.842)));
          vec2 swellUv = vec2(dot(seaXZ, vec2(0.00057, 0.00041)), dot(seaXZ, vec2(-0.0012, 0.00164))) - uTime * vec2(0.007, 0.002);
          float seaPatch = gustNoise(swellUv) * 0.6 + gustNoise(swellUv * 2.3 + 7.1) * 0.4;
          float seaState = clamp(uSeaState, 0.25, 1.75) * (smoothstep(0.16, 0.85, seaPatch) * 0.75 + 0.68);
          float streak = gustNoise(windLanes * vec2(0.0027, 0.0063) + seaPatch * vec2(1.28, -1.57));
          float smallGust = gustNoise(windDrift * 0.0138 + streak * 1.45);
          float seaRipples = mix(streak, smallGust, (1.0 - smoothstep(10.0, 58.0, seaFootprint)) * 0.41);
          #if defined(WATER_FLAT) && WATER_FLAT == 1
            vec3 waves = vec3(0.0);
            vec3 normal = vec3(0.0, 1.0, 0.0);
          #else
            // Fine wind ripples (16cm–1.1m) sit over gentle metre-scale waves.
            // Physical wavelengths stay in world metres; never scale UVs by camera distance.
            vec3 waves = waveSlope(vec2(1.0, 0.4), 0.0024, 1600.0, 1.0)
                       + waveSlope(vec2(-0.6, 0.8), 0.0024, 900.0, 1.2)
                       + waveSlope(vec2(1.0, 0.4), 0.008, 5.6, 1.0)
                       + waveSlope(vec2(-0.6, 0.8), 0.014, 2.4, 1.1)
                       + waveSlope(vec2(0.2, -1.0), 0.025, 1.1, 1.0)
                       + waveSlope(vec2(0.8, 0.6), 0.032, 0.57, 0.9)
                       + waveSlope(vec2(-0.9, 0.3), 0.040, 0.31, 0.8)
                       + waveSlope(vec2(0.5, -0.9), 0.045, 0.16, 0.7);
            // Wind chop between the resolved waves and the unresolved ripples.
            vec2 chop = vec2(gustNoise(seaXZ * 0.071 - uTime * vec2(0.17, 0.12)),
                             gustNoise(windLanes * vec2(0.065, 0.104) + 71.0)) - 0.5;
            waves.xy += chop * (1.0 - smoothstep(3.0, 15.0, seaFootprint)) * 0.16 * seaState;
            vec3 normal = normalize(vec3(-waves.x, 1.0, -waves.y));
          #endif

          float roughness = pow(pow(uRoughness * 0.714, 4.0) + waves.z, 0.25);
          vec3 lightDir = normalize(uSunDir);
          float sunVisibility = mix(1.0, getShadowMask(), smoothstep(-0.04, 0.15, lightDir.y));
          float sunBreak = smoothstep(0.19, 0.86, seaRipples * 0.68 + seaPatch * 0.32);
          float glitter = mix(0.58, 1.53, sunBreak);
          vec3 finalColor = oceanSurfaceColorShaded(viewDir, normal, roughness, sunVisibility,
            lightDir, uSunColor, uFogColor, uDeepColor, uShallowColor, uDaylightScale, glitter);

          // Coastal Beer's law shallow water tint + AA-faded breaker foam (tailfin parity).
          #if !(defined(WATER_FLAT) && WATER_FLAT == 1)
            if (uShoreFieldBounds.w > 0.0) {
              vec2 shoreUv = (vWorldPos.xz - uShoreFieldBounds.xy) * uShoreFieldBounds.z;
              vec2 shoreEdge = abs(shoreUv - 0.5) * 2.0;
              float shoreMargin = max(shoreEdge.x, shoreEdge.y);
              if (shoreMargin < 0.98) {
                float shoreFade = 1.0 - smoothstep(0.75, 0.98, shoreMargin);
                float shoreDistM = textureLod(uShoreFieldTex, shoreUv, 0.0).r * ${SHORE_MAX_DIST_M}.0;
                float bedDepth = max(shoreDistM * 0.046, 0.25);
                vec3 beersTrans = exp(vec3(-0.32, -0.145, -0.105) * bedDepth);
                float coastalDay = smoothstep(-0.04, 0.15, lightDir.y) * uDaylightScale;
                vec3 shoalTint = mix(uDeepColor, uShallowColor * vec3(1.12, 1.30, 1.24), 0.78) * mix(0.08, 0.78 * coastalDay, coastalDay);
                finalColor = mix(finalColor, mix(finalColor, shoalTint, clamp(beersTrans.g * 0.75, 0.0, 0.85)), shoreFade * (1.0 - smoothstep(180.0, 1100.0, shoreDistM)));
                // Animated surf breaker foam near shoreline, faded by distance to avoid moire.
                float foamDistFade = 1.0 - smoothstep(2500.0, 14000.0, length(cameraPosition - vWorldPos));
                float waveNoise = 0.5 + 0.5 * sin(vWorldPos.x * 0.031 + vWorldPos.z * 0.023 - uTime * 0.65);
                float cresting = 0.62 + 0.38 * cos(shoreDistM * 0.22 + uTime * 1.35 + waveNoise * 2.2);
                float breaker = (1.0 - smoothstep(8.0, 95.0, shoreDistM)) * cresting * smoothstep(0.28, 0.86, waveNoise) * shoreFade * foamDistFade;
                vec3 foamColor = vec3(0.86, 0.91, 0.94) * mix(0.12, 1.0, coastalDay) * mix(0.55, 1.0, sunVisibility);

                // Reefs, sand bars and shoals read from the satellite colour over the same window.
                if (uShoreImageryEnabled > 0.5) {
                  vec3 img = texture2D(uShoreImageryTex, shoreUv).rgb;
                  vec3 survey = textureLod(uShoreImageryTex, shoreUv, 4.0).rgb;
                  float reef = smoothstep(0.024, 0.14, min(img.g, img.b) - img.r);
                  float sand = img.g * 0.71 + img.b * 0.29 - img.r * 0.36;
                  float basin = survey.g * 0.71 + survey.b * 0.29 - survey.r * 0.36;
                  float surrounding = smoothstep(0.054, 0.26, basin);
                  // Cloud over the survey tile reads bright and red: do not paint it as shoal.
                  float imageCloud = smoothstep(0.36, 0.79, survey.r) * (1.0 - reef);
                  float shallow = smoothstep(0.045, 0.23, sand) * max(surrounding, reef);
                  float depthTint = mix(sand, basin, imageCloud * 0.9) * 1.88 + (seaPatch - 0.5) * 0.11;
                  vec3 pigment = mix(vec3(0.0, 0.127, 0.223), vec3(0.0097, 0.571, 0.527), smoothstep(0.06, 0.74, depthTint));
                  vec3 palette = mix(pigment, vec3(0.352, 0.762, 0.665), smoothstep(0.44, 1.25, depthTint));
                  float bathymetry = max(shallow, reef * 0.9) * 0.9;
                  vec3 reefBody = palette * vec3(0.86, 0.80, 0.92) * mix(0.06, 0.85 * uDaylightScale, smoothstep(-0.04, 0.15, lightDir.y));
                  float seeThrough = pow(clamp(dot(viewDir, normal), 0.0, 1.0), 0.6);
                  finalColor = mix(finalColor, reefBody, bathymetry * seeThrough * shoreFade * (1.0 - smoothstep(350.0, 1500.0, shoreDistM)) * (1.0 - imageCloud));
                }
                finalColor = mix(finalColor, foamColor, clamp(breaker * 0.72, 0.0, 0.72));
              }
            }
          #endif

          // Wind-driven whitecaps, only where the sea state is high enough to break waves.
          #if !(defined(WATER_FLAT) && WATER_FLAT == 1)
            {
              float capNoise = seaVnoise(seaXZ * 0.019 - uTime * vec2(0.086, 0.025)) * 0.6 + seaRipples * 0.4;
              float whitecaps = smoothstep(0.80, 0.97, capNoise) * smoothstep(0.89, 1.8, seaState)
                * (1.0 - smoothstep(14.0, 68.0, seaFootprint));
              float capDay = smoothstep(-0.04, 0.15, lightDir.y) * uDaylightScale;
              finalColor = mix(finalColor, vec3(0.80, 0.86, 0.90) * mix(0.10, 1.0, capDay) * mix(0.6, 1.0, sunVisibility), whitecaps * 0.30);
            }

            // Cloud decks mirrored in the sea. The sun-plane optical depth map is read where
            // the reflected ray crosses cloud height; it exists on the high preset only.
            if (uShaftStrength > 0.0) {
              vec3 reflected = reflect(-viewDir, normal);
              if (reflected.y > 0.03) {
                vec3 deck = vWorldPos + reflected * ((uCloudFloor + 1400.0 - vWorldPos.y) / reflected.y);
                vec2 deckUv = vec2(dot(deck, uCloudU), dot(deck, uCloudV)) + 0.5;
                vec2 deckEdge = abs(deckUv - 0.5) * 2.0;
                if (max(deckEdge.x, deckEdge.y) < 0.96) {
                  float deckOpacity = textureLod(uCloudOpacity, deckUv, 0.0).r
                    * (1.0 - smoothstep(0.72, 0.96, max(deckEdge.x, deckEdge.y)));
                  float cloudFresnel = 0.04 + 0.96 * pow(1.0 - clamp(dot(viewDir, normal), 0.0, 1.0), 5.0);
                  vec3 cloudLit = (uFogColor * 0.95 + uSunColor * 0.16) * smoothstep(-0.04, 0.15, lightDir.y) * uDaylightScale;
                  finalColor = mix(finalColor, cloudLit, clamp(deckOpacity * cloudFresnel * 0.8, 0.0, 0.6));
                }
              }
            }

            // City lights mirrored in the sea after dusk: four taps along the reflected ray.
            float seaNight = 1.0 - smoothstep(-0.11, 0.025, lightDir.y);
            if (seaNight > 0.01 && uViirsNightBounds.w > 0.0) {
              float reflectSlope = max(viewDir.y, 0.075);
              float lampSum = 0.0;
              float lampHeights[4] = float[4](20.0, 58.0, 158.0, 345.0);
              float lampWeights[4] = float[4](0.43, 0.32, 0.18, 0.07);
              for (int i = 0; i < 4; ++i) {
                vec2 lampXZ = seaXZ - viewDir.xz * lampHeights[i] / reflectSlope;
                vec2 lampUv = (lampXZ - uViirsNightBounds.xy) * uViirsNightBounds.z;
                if (lampUv.x > 0.0 && lampUv.x < 1.0 && lampUv.y > 0.0 && lampUv.y < 1.0) {
                  lampSum += texture2D(uViirsNightTex, lampUv).a * lampWeights[i];
                }
              }
              float lampRipple = seaVnoise(seaXZ * vec2(0.32, 0.09));
              float lampLight = clamp(1.0 - reflectSlope, 0.0, 1.0) * 0.29 + 0.018;
              finalColor += vec3(1.0, 0.58, 0.28) * min(1.0, lampSum) * lampLight * (lampRipple * lampRipple + 0.04) * seaNight * 1.4;
            }
          #endif

          // Synchronized atmospheric aerial perspective fog
          float dist = length(cameraPosition - vWorldPos);
          float camY = max(0.0, cameraPosition.y);
          float ptY = max(0.0, vWorldPos.y);
          float deltaY = abs(camY - ptY);
          float hWeight;
          if (deltaY < 2.0) {
            hWeight = exp(-uFogHeightFalloff * camY);
          } else {
            hWeight = (exp(-uFogHeightFalloff * min(camY, ptY)) - exp(-uFogHeightFalloff * max(camY, ptY))) / (uFogHeightFalloff * deltaY);
          }
          float effDensity = uBaseFogDensity * hWeight;
          float fogExp = effDensity * dist;
          float fogFactor = clamp(1.0 - exp(-fogExp * fogExp), 0.0, 1.0);

          // Toward the rim the mesh becomes the far sea the sky pass draws beyond it, pixel
          // for pixel, so the rim cannot be seen. Local mesh coordinates keep the blend on
          // the rim wherever the camera has carried the mesh; the rim is a circle so that it
          // sits at one depression angle on every heading (#751).
          //
          // Only where the sight line strikes the sphere's sea, which is where the sky pass
          // draws it, with the same one-pixel edge. Below about 90 m the flat mesh runs on
          // past the sphere's horizon: those lines strike nothing, the far-sea integral has
          // no meaning for them, and the mesh keeps its own shading and fog out to the rim.
          float eyeY = max(cameraPosition.y, 0.5);
          float grazing2 = viewDir.y * viewDir.y - 2.0 * eyeY / AERIAL_EARTH_RADIUS;
          float strikes = viewDir.y > 0.0 ? clamp(grazing2 / max(fwidth(grazing2), 1e-12), 0.0, 1.0) : 0.0;
          float rim = strikes * smoothstep(uEdgeFadeStart, uEdgeFadeEnd, length(vLocalPos));
          if (rim > 0.0) {
            grazing2 = max(grazing2, 0.0);
            float farReach = uBaseFogDensity * aerialSeaReach(eyeY, -viewDir.y, grazing2);
            finalColor = mix(finalColor, oceanFarColor(-viewDir, grazing2, lightDir, uSunColor, uFogColor, uDeepColor, uShallowColor, uRoughness, uDaylightScale), rim);
            fogFactor = mix(fogFactor, 1.0 - exp(-farReach * farReach), rim);
          }

          gl_FragColor = vec4(finalColor, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          // Haze goes on after tone mapping, in display space, as three's fog chunk puts it
          // on every other material. Blended before, the sea faded to a greyer colour than
          // the land beside it (#751).
          gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(uFogColor, 1.0)).rgb, fogFactor);
          gl_FragColor.rgb += airLight(-viewDir, dist, fogFactor);
        }
      `,
      transparent: false,
      depthWrite: true,
      // Presets without logarithmicDepthBuffer (performance, ultraLow) use a standard 24-bit
      // depth buffer where wave crests and sea-level terrain (y >= 1.05) quantize to the same
      // depth beyond ~2 km. Positive polygonOffset keeps water behind terrain without disabling Early-Z.
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 4
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.position.y = this.waterLevel;
    this.mesh.renderOrder = -1;
    this.mesh.receiveShadow = true;
  }

  setQuality(quality, segments) {
    this.quality = quality;
    const isUltraLow = quality === 'ultraLow';
    if (this.material?.defines) {
      this.material.defines.WATER_FLAT = isUltraLow ? 1 : 0;
      this.material.needsUpdate = true;
    }
    const targetSegments = isUltraLow ? 64
      : Number.isInteger(segments) && segments > 0 ? segments : 180;
    if (this.segments !== targetSegments) {
      this.segments = targetSegments;
      const oldGeom = this.geometry;
      this.geometry = new THREE.PlaneGeometry(this.size, this.size, this.segments, this.segments);
      this.geometry.rotateX(-Math.PI * 0.5);
      if (this.mesh) {
        this.mesh.geometry = this.geometry;
      }
      oldGeom?.dispose();
    }
  }

  /**
   * Analytical wave height query at (x, z) for ship buoyancy
   */
  getWaveHeight(x, z, time) {
    const wave = (dx, dz, wavelength, speed) => {
      const length = Math.hypot(dx, dz);
      const k = 2 * Math.PI / wavelength;
      const phase = k * (x * dx / length + z * dz / length - Math.sqrt(9.8 / k) * speed * time);
      return 0.0024 / k * Math.sin(phase);
    };
    return this.waterLevel + wave(1, 0.4, 1600, 1) + wave(-0.6, 0.8, 900, 1.2);
  }

  setSunDirection(dir) {
    this.sunDirection.copy(dir).normalize();
    if (this.material && this.material.uniforms && this.material.uniforms.uSunDir) {
      this.material.uniforms.uSunDir.value.copy(this.sunDirection);
    }
  }

  setPalette({ deepColor, shallowColor, roughness, daylightScale } = {}) {
    if (!this.material?.uniforms) return;
    const uniforms = this.material.uniforms;
    const nextDeep = new THREE.Color(deepColor ?? 0x0a284a);
    const nextShallow = new THREE.Color(shallowColor ?? 0x136a8a);
    const nextRoughness = Number.isFinite(roughness) ? roughness : 0.252;
    const nextDaylightScale = Number.isFinite(daylightScale) ? daylightScale : 1.0;
    if (uniforms.uDeepColor.value.equals(nextDeep)
      && uniforms.uShallowColor.value.equals(nextShallow)
      && uniforms.uRoughness.value === nextRoughness
      && uniforms.uDaylightScale.value === nextDaylightScale) return;
    uniforms.uDeepColor.value.copy(nextDeep);
    uniforms.uShallowColor.value.copy(nextShallow);
    uniforms.uRoughness.value = nextRoughness;
    uniforms.uDaylightScale.value = nextDaylightScale;
  }

  syncWithAtmosphere(sky) {
    if (!sky || !this.material || !this.material.uniforms) return;
    if (sky.fogColor) this.material.uniforms.uFogColor.value.copy(sky.fogColor);
    if (sky.currentDensity !== undefined) this.material.uniforms.uFogDensity.value = sky.currentDensity;
    if (sky.baseDensity !== undefined) this.material.uniforms.uBaseFogDensity.value = sky.baseDensity;
    if (sky.heightFalloff !== undefined) this.material.uniforms.uFogHeightFalloff.value = sky.heightFalloff;
    if (sky.sunLight && sky.sunLight.color) this.material.uniforms.uSunColor.value.copy(sky.sunLight.color);
    if (typeof sky.getSunDirection === 'function') {
      this.setSunDirection(sky.getSunDirection());
    }
  }

  update(dt, focusPos = null) {
    this.material.uniforms.uTime.value += dt;
    if (focusPos) {
      const snappedX = Math.round(focusPos.x / this.snapStep) * this.snapStep;
      const snappedZ = Math.round(focusPos.z / this.snapStep) * this.snapStep;
      this.mesh.position.x = snappedX;
      this.mesh.position.z = snappedZ;
    }
  }
}
