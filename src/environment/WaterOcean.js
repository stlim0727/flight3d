import * as THREE from 'three';
import { AERIAL_SEA_GLSL } from './AerialPerspective.js';
import { CLOUD_LIGHT_GLSL, cloudLightUniforms } from './CloudLight.js';
import { SHORE_MAX_DIST_M, shoreDistanceUniforms } from './shoreDistanceField.js';

/**
 * Sea colour, shared with the sky pass, which carries the same sea from the mesh rim to
 * the horizon (#751). `skyColor` is the haze colour the reflection is built on.
 */
export const OCEAN_SURFACE_GLSL = /* glsl */`
  ${AERIAL_SEA_GLSL}

  vec3 oceanSurfaceColor(vec3 viewDir, vec3 normal, float roughness, float sunVisibility,
      vec3 sunDir, vec3 sunColor, vec3 skyColor, vec3 deepColor, vec3 shallowColor, float daylightScale) {
    // Water is a dielectric (F0 ~ 0.02), with stronger sky reflection at grazing angles.
    float cosTheta = clamp(dot(viewDir, normal), 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
    float nDotH = max(0.0, dot(normal, normalize(sunDir + viewDir)));
    float daylight = smoothstep(-0.04, 0.15, sunDir.y);
    // Unresolved ripples broaden the sun reflection instead of sparkling at subpixel scale.
    float alpha2 = pow(roughness, 4.0);
    float denominator = nDotH * nDotH * (alpha2 - 1.0) + 1.0;
    float distribution = alpha2 / max(0.00001, 3.14159265 * denominator * denominator);
    float sunGlint = min(8.0, distribution * 0.02) * daylight * sunVisibility;
    float skyHeight = clamp(reflect(-viewDir, normal).y, 0.0, 1.0);
    vec3 skyReflection = mix(skyColor, skyColor * vec3(0.42, 0.62, 0.85), sqrt(skyHeight));
    vec3 waterColor = mix(deepColor, shallowColor, 0.12) * mix(0.08, 0.7 * daylightScale, daylight);
    // Shadowed water loses the sun glint and the sunlight scattered back out of the
    // water body and unresolved ripples. The sky reflection dims with them: it is most
    // of what a chase camera sees, and left alone it would hide the height cue (#648).
    return mix(waterColor, skyReflection, fresnel) * mix(0.55, 1.0, sunVisibility) + sunColor * sunGlint;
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
            vec3 normal = normalize(vec3(-waves.x, 1.0, -waves.y));
          #endif

          float roughness = pow(pow(uRoughness * 0.714, 4.0) + waves.z, 0.25);
          vec3 lightDir = normalize(uSunDir);
          float sunVisibility = mix(1.0, getShadowMask(), smoothstep(-0.04, 0.15, lightDir.y));
          vec3 finalColor = oceanSurfaceColor(viewDir, normal, roughness, sunVisibility,
            lightDir, uSunColor, uFogColor, uDeepColor, uShallowColor, uDaylightScale);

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
                finalColor = mix(finalColor, foamColor, clamp(breaker * 0.72, 0.0, 0.72));
              }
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
