import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { CloudLayer } from './CloudLayer.js';
import { createScreenSky } from './ScreenSky.js';
import { CloudLight } from './CloudLight.js';
import { CockpitSunShadow } from './CockpitSunShadow.js';
import { SunShadowRefresh } from './SunShadowRefresh.js';
import { FarSunShadow } from './FarSunShadow.js';
import { HAZE_HEIGHT_FALLOFF, installHeightFog } from './AerialPerspective.js';

const OVERCAST_GREY = new THREE.Color(0.55, 0.57, 0.60);

/**
 * Lightweight 1024x4 equirectangular fallback environment texture matching sky_1k.hdr's
 * 1024px width (PMREM cubeSize=256) so swapping in the real HDR never alters envMapCubeUVHeight
 * or triggers full-scene USE_ENVMAP shader recompilation.
 */
export function createFallbackEnvironmentTexture() {
  const width = 1024;
  const height = 4;
  const data = new Uint8Array(width * height * 4);
  const rows = [
    [92, 100, 108, 255],
    [165, 185, 205, 255],
    [205, 224, 245, 255],
    [105, 165, 235, 255],
  ];
  for (let y = 0; y < height; y++) {
    const [r, g, b, a] = rows[y];
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// Tail height of the tallest shipped airliner (737-800, 12.6 m), used to size the
// sun-shadow box so a low sun's projected airframe shadow stays inside the map.
export const GROUND_SHADOW_HEIGHT_M = 13;

/**
 * Where to centre the sun's orthographic shadow box so both the aircraft and the
 * shadow it projects on the ground stay inside the map. A low sun throws the ground
 * shadow far behind the airframe; centring on the aircraft alone clips it entirely.
 */
export function sunShadowPlacement(sunPosition, aircraftPosition, out = new THREE.Vector3(), reachLimit = 160) {
  const sunY = sunPosition.y;
  const sunHorizon = Math.hypot(sunPosition.x, sunPosition.z);
  const reach = sunY > 0.05 && sunHorizon > 1e-4
    ? Math.min(GROUND_SHADOW_HEIGHT_M * sunHorizon / sunY, reachLimit) : 0;
  out.copy(aircraftPosition);
  if (reach > 0) {
    out.x -= sunPosition.x / sunHorizon * reach / 2;
    out.z -= sunPosition.z / sunHorizon * reach / 2;
  }
  return { focus: out, reach };
}

/**
 * Atmospheric Sky, Sun, Dynamic Lighting & Cumulus Clouds
 * Features realistic Rayleigh & Mie scattering Sky shader, time-of-day presets (Dawn, Noon, Sunset, Night),
 * and instanced cumulus density volumes at 2,800–3,600m altitude.
 */
export class SkyAtmosphere {
  constructor(scene, renderer = null, water = null, options = {}) {
    this.scene = scene;
    this.renderer = renderer;
    this.water = water;
    this.deferCloudDensity = Boolean(options.deferCloudDensity);
    this.deferHdr = Boolean(options.deferHdr);
    this.fallbackEnvTexture = null;
    this._hdrRequested = false;

    // Atmospheric Exponential Height Fog parameters
    installHeightFog();
    this.fogColor = new THREE.Color(0xc8def4);
    this.hazePalette = null;
    this.baseDensity = 0.00016;
    this.heightFalloff = HAZE_HEIGHT_FALLOFF;
    this.currentDensity = 0.00016;
    this.currentExposure = 1.05;

    // Time of day (hours: 0.0 to 24.0; the lobby default is a fixed noon sky)
    this.timeOfDay = 12;

    // Cloud cover 0..1: fair-weather by default, attenuates direct sun and softens shadows
    this.cloudCover = 0;
    this.sunAttenuation = 1;
    this.shadowSoftening = 1;

    // Sunlight & Ambient lights
    this.sunLight = new THREE.DirectionalLight(0xfff4e5, 3.5);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 1.0;
    this.sunLight.shadow.camera.far = 2000;
    // Depth bias is normalized by the 1999 m depth range: the previous -0.0003
    // detached shadows by ~60 cm. Four centimetres plus a small normal offset
    // suppress grazing-angle acne while keeping thin gear/wing shadows attached.
    this.sunLight.shadow.bias = -0.00002;
    this.sunLight.shadow.normalBias = 0.04;
    // A 32 m radius encloses the whole 737 through arbitrary heading and bank.
    const sCam = 32;
    this.sunLight.shadow.camera.left = -sCam;
    this.sunLight.shadow.camera.right = sCam;
    this.sunLight.shadow.camera.top = sCam;
    this.sunLight.shadow.camera.bottom = -sCam;
    this.sunLight.shadow.camera.updateProjectionMatrix();
    // Reused until its inputs change, on SunShadowRefresh's word from prepareRender, so a
    // deck that is only turning its head does not redraw the whole map behind the cockpit.
    this.sunLight.shadow.autoUpdate = false;
    this.sunShadowRefresh = new SunShadowRefresh(this.sunLight);
    this.shadowFocus = new THREE.Vector3();
    // Ridges, trees and buildings beyond the airframe's box (#745). Off until a quality
    // preset gives it a map size.
    this.farSunShadow = new FarSunShadow();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.ambientLight = new THREE.AmbientLight(0xdde8f5, 1.2);
    this.scene.add(this.ambientLight);

    // Sunlight admitted through the windshield, so that the flight deck reads the same
    // time of day, weather and heading as the exterior. Built here rather than on first
    // cockpit entry: adding a shadow-casting light later recompiles every lit material.
    this.cockpitSun = new CockpitSunShadow(this.scene);

    // Sky shader object, drawn as a screen-space background (see ScreenSky.js)
    this.sky = createScreenSky();
    this.cloudLight = new CloudLight();
    this.scene.add(this.sky);

    this.sunPosition = new THREE.Vector3();

    // Fair-weather cumulus cloud layer
    this.cloudsGroup = new THREE.Group();
    this.initClouds();
    this.scene.add(this.cloudsGroup);

    this.updateSun();
    this.initEnvironmentMap();
  }

  initEnvironmentMap() {
    if (typeof window === 'undefined') return;
    this.fallbackEnvTexture = createFallbackEnvironmentTexture();
    this.scene.environment = this.fallbackEnvTexture;
    if (!this.deferHdr) {
      this.loadEnvironmentHdr();
    }
  }

  loadEnvironmentHdr() {
    if (this._hdrRequested || typeof window === 'undefined') return;
    this._hdrRequested = true;
    try {
      const loader = new RGBELoader();
      loader.load(
        `${import.meta.env?.BASE_URL ?? '/'}textures/environment/sky_1k.hdr`,
        (texture) => {
          texture.mapping = THREE.EquirectangularReflectionMapping;
          this.scene.environment = texture;
          this.fallbackEnvTexture?.dispose();
          this.fallbackEnvTexture = null;
        },
        undefined,
        () => {
          // Keep the lightweight fallback environment texture active if HDR fails to load
        }
      );
    } catch (e) {
      // Graceful fallback
    }
  }

  setRenderer(renderer) {
    this.renderer = renderer;
    if (this.renderer && this.currentExposure !== undefined) {
      this.renderer.toneMappingExposure = this.currentExposure;
    }
  }

  setWater(water) {
    this.water = water;
    if (this.water && typeof this.water.syncWithAtmosphere === 'function') {
      this.water.syncWithAtmosphere(this);
    }
  }

  setTimeOfDay(hours, targetPos = null, cameraPos = null) {
    this.timeOfDay = (hours + 24) % 24;
    this.updateSun(targetPos, cameraPos);
  }

  /**
   * Set cloud cover for the atmospheric gate: 0 is the shipped fair-weather sky, 1 is
   * featureless overcast. Takes effect on the next updateSun.
   */
  setCloudCover(value) {
    this.cloudCover = Math.min(1, Math.max(0, value));
  }

  /**
   * Aim the flight deck sun at the windshield for this frame and return the daylight
   * diagnostic. Baked flood control receives sky and sun irradiance separately.
   */
  updateCockpitSun({ position, quaternion, cockpitActive = false, dt = 0, casterState }) {
    return this.cockpitSun.update({
      position,
      quaternion,
      sunDir: this.sunPosition,
      sunColor: this.sunLight.color,
      sunIntensity: this.sunLight.intensity,
      cockpitActive,
      dt,
      casterState,
    });
  }

  updateSun(targetPos = null, cameraPos = null) {
    // Map 24h to solar elevation and azimuth
    // 06:00 = Sunrise (elev 0°), 12:00 = Noon (elev 65°), 18:00 = Sunset (elev 0°), 24:00 = Midnight
    const hourRad = ((this.timeOfDay - 6.0) / 24.0) * Math.PI * 2.0;

    const elevation = this.sunDirectionOverride
      ? THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(this.sunDirectionOverride.y, -1, 1)))
      : Math.sin(hourRad) * 65.0; // degrees
    const azimuth = this.sunDirectionOverride
      ? THREE.MathUtils.radToDeg(Math.atan2(this.sunDirectionOverride.x, this.sunDirectionOverride.z))
      : 180.0 + Math.cos(hourRad) * 45.0; // degrees
    const isMorning = Math.cos(hourRad) >= 0;
    const daylight = THREE.MathUtils.smoothstep(elevation, -12, 5);
    // The HDR is a daytime sky: scale its indirect illumination as the sun sets,
    // including when the texture finishes loading after a time/airport change.
    this.scene.environmentIntensity = this.activeAirport === 'neon'
      ? 0.03 : THREE.MathUtils.lerp(0.05, 1, daylight);

    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(azimuth);

    if (this.activeAirport === 'neon') {
      // Celestial moon shines from the East horizon (where the retro sun/moon is at +X)
      this.sunPosition.set(0.98, 0.12, 0.0).normalize();
    } else {
      this.sunPosition.setFromSphericalCoords(1, phi, theta);
    }

    // Update Sky Shader uniforms (smooth continuous Rayleigh transition prevents sky flashing)
    const rayleighT = Math.max(0.0, Math.min(1.0, (elevation - 4.0) / 12.0));
    const uniforms = this.sky.material.uniforms;
    uniforms['turbidity'].value = 8.0;
    uniforms['rayleigh'].value = 3.5 - 2.3 * rayleighT;
    uniforms['mieCoefficient'].value = 0.005;
    uniforms['mieDirectionalG'].value = 0.85;
    uniforms['sunPosition'].value.copy(this.sunPosition);

    // Update Sun Light direction & position following aircraft to eliminate shadow clipping popping
    if (targetPos) {
      this.sunLight.target.position.copy(targetPos);
      this.sunLight.position.copy(targetPos).addScaledVector(this.sunPosition, 600);
    } else {
      this.sunLight.position.copy(this.sunPosition).multiplyScalar(800);
    }

    // Determine observer altitude for exponential height fog
    const altitude = cameraPos ? Math.max(0, cameraPos.y) : (targetPos ? Math.max(0, targetPos.y) : 0);

    // 1. Time-of-Day Atmospheric Scattering, Light Colors & Base Fog Properties
    let exposure = 1.05;

    if (this.activeAirport === 'neon') {
      // Soft Dreamy Lofi / Synthwave Night:
      // Soothing deep violet-indigo sky, gentle lavender-magenta moonlight, seamless dark horizon haze
      this.sunLight.color.setRGB(0.85, 0.55, 0.90); // Gentle celestial lavender-pink moon/sun glow
      this.sunLight.intensity = 0.70;
      this.ambientLight.color.setRGB(0.18, 0.10, 0.28); // Gentle deep lavender-indigo ambient
      this.ambientLight.intensity = 0.55;

      this.fogColor.setRGB(0.06, 0.02, 0.11); // Deep midnight purple night mist matching horizon
      this.baseDensity = 0.00008;
      exposure = 1.02; // Calm exposure, eliminates harsh eye strain
    } else if (elevation > 5.0) {
      // Daylight / Noon (elevation 5° to 65°)
      const t = Math.min(1.0, (elevation - 5.0) / 25.0);
      this.sunLight.color.setRGB(1.0, 0.95 + t * 0.05, 0.88 + t * 0.12);
      this.sunLight.intensity = 2.0 + t * 1.5;
      // Clear high-altitude Himalayan air gives stronger direct illumination.
      // Ramp from the horizon so the boost does not jump at the daylight boundary.
      if (this.activeAirport === 'lukla') this.sunLight.intensity *= 1 + 0.8 * t;
      this.ambientLight.color.setRGB(0.85, 0.92, 1.0);
      this.ambientLight.intensity = 0.85 + t * 0.45;

      this.baseDensity = 0.00016 - t * 0.00004; // 0.00012 at noon
      if (this.hazePalette) this.fogColor.copy(this.hazePalette).lerp(new THREE.Color(0.70 + t * 0.02, 0.82 + t * 0.04, 0.93 + t * 0.03), 0.15);
      else this.fogColor.setRGB(0.70 + t * 0.02, 0.82 + t * 0.04, 0.93 + t * 0.03); // Crisp Rayleigh sky-blue haze
      exposure = 1.04 - t * 0.06; // 0.98 at noon to eliminate white fuselage highlight blowout
    } else if (elevation > -4.0) {
      // Twilight / Golden Hour: Dawn/Sunrise (06:00) vs Sunset (18:00)
      const trans = (elevation + 4.0) / 9.0;
      if (isMorning) {
        // Dawn / Sunrise: soft rosy-peach & golden morning mist
        this.sunLight.color.setRGB(1.0, 0.65 * trans + 0.35, 0.40 * trans + 0.15);
        this.sunLight.intensity = Math.max(0.2, trans * 1.8);
        this.ambientLight.color.setRGB(0.65, 0.65, 0.78);
        this.ambientLight.intensity = 0.50 + trans * 0.35;

        this.fogColor.setRGB(0.88, 0.64 * trans + 0.30, 0.54 * trans + 0.25);
        this.baseDensity = 0.00023; // Richer low-level morning ground mist
        exposure = 1.08;
      } else {
        // Sunset / Golden Hour: warm amber, fiery crimson & golden glow
        this.sunLight.color.setRGB(1.0, 0.45 * trans + 0.25, 0.12 * trans + 0.08);
        this.sunLight.intensity = Math.max(0.2, trans * 1.6);
        this.ambientLight.color.setRGB(0.70, 0.52, 0.58);
        this.ambientLight.intensity = 0.48 + trans * 0.32;

        this.fogColor.setRGB(0.92, 0.54 * trans + 0.22, 0.32 * trans + 0.18);
        this.baseDensity = 0.00022;
        exposure = 1.06;
      }
    } else {
      // Night / Twilight (elevation < -4.0°)
      this.sunLight.intensity = 0.025;
      this.sunLight.color.setRGB(0.2, 0.3, 0.5); // Cool lunar moonlight
      this.ambientLight.color.setRGB(0.18, 0.22, 0.35);
      this.ambientLight.intensity = 0.22;

      this.fogColor.setRGB(0.03, 0.05, 0.10); // Deep midnight navy/indigo
      this.baseDensity = 0.00020;
      exposure = 1.0; // Preserve night contrast while keeping nearby surfaces readable.
    }

    if (this.activeAirport !== 'neon') {
      // 1b. Cloud Cover: direct sun and shadow sharpness fall off continuously with
      // overcast, skylight and haze take over. Functions of the cloudCover state scalar,
      // never a clear/overcast mode switch.
      const cloud = Math.min(1, Math.max(0, this.cloudCover));
      const cloudRamp = cloud * cloud * (3 - 2 * cloud);
      this.sunAttenuation = 1 - 0.85 * cloudRamp;
      this.shadowSoftening = 1 - 0.65 * cloudRamp;
      this.sunLight.intensity *= this.sunAttenuation;
      this.sunLight.shadow.intensity = this.shadowSoftening;
      this.cockpitSun.light.shadow.intensity = this.shadowSoftening;
      this.ambientLight.intensity += 0.25 * cloudRamp * daylight;
      this.fogColor.lerp(OVERCAST_GREY, 0.35 * cloudRamp * daylight);

      // 2. High-Altitude Rayleigh Blue Depth Cueing
      // As aircraft ascends above 400m towards stratosphere (1,500m ~ 3,000m+),
      // aerosol turbidity gives way to pure Rayleigh blue scatter
      const altT = Math.min(1.0, Math.max(0.0, (altitude - 400.0) / 2200.0));
      if (elevation > 5.0) {
        this.fogColor.lerp(new THREE.Color(0.48, 0.64, 0.86), altT * 0.40);
      }
    }

    // 3. Exponential Height Falloff: Density(y) = baseDensity * exp(-lambda * max(0, y))
    const heightFactor = Math.exp(-this.heightFalloff * Math.max(0, altitude));
    this.currentDensity = this.baseDensity * heightFactor;
    this.currentExposure = exposure;

    // 4. Update Three.js Scene Fog
    if (!this.scene.fog) {
      this.scene.fog = new THREE.FogExp2(this.fogColor.getHex(), this.currentDensity);
    } else {
      this.scene.fog.color.copy(this.fogColor);
      this.scene.fog.density = this.currentDensity;
    }

    // 5. Update ACESFilmic Tone Mapping Exposure
    if (this.renderer) {
      this.renderer.toneMappingExposure = exposure;
    }

    this.cloudLayer.syncLighting(this.sunLight, this.ambientLight);

    // 6. Synchronize Water Ocean Atmospheric Shaders
    if (this.water && typeof this.water.syncWithAtmosphere === 'function') {
      this.water.syncWithAtmosphere(this);
    }

    // 7. Haze and the surface beyond the meshes, drawn by the sky pass out to the horizon.
    // Regions that hide the sea mesh are inland: the far surface there is land.
    uniforms.uHazeColor.value.copy(this.fogColor);
    uniforms.uHazeDensity.value = this.baseDensity;
    uniforms.uSunColor.value.copy(this.sunLight.color);
    uniforms.uSeaBelow.value = this.water?.mesh && !this.water.mesh.visible ? 0 : 1;
    const sea = this.water?.material?.uniforms;
    if (sea) {
      uniforms.uSeaRim.value = sea.uEdgeFadeEnd.value;
      uniforms.uDeepColor.value.copy(sea.uDeepColor.value);
      uniforms.uShallowColor.value.copy(sea.uShallowColor.value);
      if (sea.uRoughness) uniforms.uRoughness.value = sea.uRoughness.value;
      if (sea.uDaylightScale) uniforms.uDaylightScale.value = sea.uDaylightScale.value;
    }
  }

  initClouds() {
    this.cloudLayer = new CloudLayer({ deferDensity: this.deferCloudDensity });
    this.cloudsGroup.add(this.cloudLayer);
  }

  setCloudsVisible(visible) {
    if (this.cloudsGroup) {
      this.cloudsGroup.visible = visible;
    }
    if (this.cloudLayer) {
      this.cloudLayer.visible = visible;
    }
  }

  setRegionPalette({ hazeColor } = {}) {
    const nextHaze = hazeColor ? new THREE.Color(hazeColor) : null;
    if (this.hazePalette && nextHaze && this.hazePalette.equals(nextHaze)) return;
    if (!this.hazePalette && !nextHaze) return;
    if (nextHaze) {
      this.hazePalette = nextHaze;
      this.fogColor.copy(this.hazePalette);
      this.sky?.material?.uniforms?.uHazeColor?.value?.copy(this.hazePalette);
    } else {
      this.hazePalette = null;
      if (this.sky) this.updateSun();
    }
  }

  setShadowMapSize(size) {
    const shadow = this.sunLight.shadow;
    if (size <= 0) {
      this.sunLight.castShadow = false;
      if (shadow.mapSize.x === 0 && shadow.mapSize.y === 0) return;
      shadow.map?.dispose();
      shadow.mapPass?.dispose();
      shadow.map = null;
      shadow.mapPass = null;
      shadow.mapSize.set(0, 0);
      return;
    }
    this.sunLight.castShadow = true;
    const supportedSize = Math.min(size, this.renderer?.capabilities?.maxTextureSize ?? size);
    if (shadow.mapSize.x === supportedSize && shadow.mapSize.y === supportedSize) return;
    shadow.map?.dispose();
    shadow.mapPass?.dispose();
    shadow.map = null;
    shadow.mapPass = null;
    shadow.mapSize.set(supportedSize, supportedSize);
    shadow.needsUpdate = true;
  }

  /** Coarse sun shadows out to `range` metres from the camera; a zero size turns them off. */
  setFarShadowQuality(mapSize, range) {
    this.farSunShadow.setQuality(mapSize, range);
  }

  prepareRender(camera, aircraftPosition = this.sunLight.target.position, groundHeightAt = null, quality = 'balanced') {
    this.cloudLayer?.setQuality?.(quality);
    this.cloudLight.update(this.cloudLayer, this.sunPosition, quality, this.sky.visible ? this.sunAttenuation : 0);
    // Before the near map's refresh decision: this draws the scene with its own camera and
    // must not consume a refresh that decision is about to request.
    if (this.renderer) {
      this.farSunShadow.update({
        renderer: this.renderer,
        scene: this.scene,
        camera,
        sunDirection: this.sunPosition,
        strength: this.sunLight.castShadow ? this.sunLight.shadow.intensity : 0,
        groundHeightAt,
      });
    }
    // Use the displayed aircraft pose, including interpolation, at the final
    // render boundary. Close views retain ~3 cm texels at balanced quality;
    // distant tower/flyby views expand continuously up to the old world coverage.
    if (this.sunLight.castShadow) {
      const distance = camera.position.distanceTo(aircraftPosition);
      const halfSize = THREE.MathUtils.clamp(32 + Math.max(0, distance - 60) * 0.2, 32, 120);
      const { focus, reach } = sunShadowPlacement(this.sunPosition, aircraftPosition, this.shadowFocus);
      const coverage = halfSize + reach / 2;
      const shadowCamera = this.sunLight.shadow.camera;
      if (shadowCamera.right !== coverage) {
        shadowCamera.left = shadowCamera.bottom = -coverage;
        shadowCamera.right = shadowCamera.top = coverage;
        shadowCamera.updateProjectionMatrix();
      }
      this.sunLight.target.position.copy(focus);
      this.sunLight.position.copy(focus).addScaledVector(this.sunPosition, 600);
      this.sunShadowRefresh.beforeRender(this.scene, camera);
    }
  }

  getSunDirection() {
    return this.sunPosition.clone().normalize();
  }

  /**
   * Adjust cloud base altitude depending on active airport
   * Coastal airport sits at sea level (12m), while Lukla sits at 2,845m in the Himalayas.
   */
  setAirport(airportId) {
    this.activeAirport = airportId;
    this.farSunShadow.invalidate(); // a different region's casters
    // Only Neon hides the scattering sky; every other region must restore it (#633).
    const isNeon = airportId === 'neon';
    this.sky.visible = !isNeon;
    this.cloudsGroup.visible = !isNeon;
    // Elevate fair-weather cloud deck high above Himalayan peaks (base ~6,200m / 20,300 FT)
    this.cloudsGroup.position.y = airportId === 'lukla' ? 3400 : airportId === 'patagonia' ? 4100 : 0;
    this.updateSun();
  }
}
