import * as THREE from 'three';
import { createEffectAtlas, createFlipbookMaterial, effectAtlasFromData, updateFlipbook } from './EffectFlipbook.js';
import { applyLogDepthOffset } from '../environment/RunwayMarkings.js';
import { createAftermathWarmupMesh } from './CrashAftermath.js';

// Idle flash lights stay visible at zero intensity. Three includes the visible
// point-light count in every material program key, so hiding them on impact
// would recompile every lit scene material mid-frame.
const FLASH_LIGHT_POOL_SIZE = 1;

// Surface contacts (a struck façade or roof with a known outward normal).
// Emission starts this far off the surface so camera-facing sprites are not
// half-buried; the depth test then clips their flash against the struck wall.
const SURFACE_STANDOFF = 1.2;
// Even a slow light-aircraft strike flashes on contact, unlike a fuel fire.
const CONTACT_FLASH_MIN = 0.4;
const CONTACT_FLASH_LIFE = 0.22;
// The flare swells threefold over its life, from 10 m at a light single's
// strike (power 1); see Rolandjg/fableflight crash.rs. Bounded for heavy hits.
const CONTACT_FLASH_STANDOFF = 2;
const CONTACT_FLASH_SIZE = 10;
const CONTACT_FLASH_GROWTH = 3;
const CONTACT_FLASH_MAX = 45;
const MAX_CONTACT_FLASHES = 4;
const MAX_IMPACT_MARKS = 4;
const IMPACT_MARK_LIFE = 12;
const IMPACT_MARK_FADE = 4;
// The mark glows like hot metal, then cools to soot. Unlit soot alone vanishes
// on the dark Neon façades, so the glow is what shows the strike there.
const IMPACT_MARK_HOT = 1;
const IMPACT_MARK_COOL = 5;
// A strike up a building's side scorches the street below, where the burning
// wreck lands; the scorch grows with the fuel aboard (half tanks when the
// caller does not know).
const SCORCH_MIN_LIFT = 6;
const SCORCH_RADIUS = 12;
const DEFAULT_FUEL_SHARE = 0.5;
const SCORCH_GROW = 1.2;
const SCORCH_LIFE = 30;
// Without an ignition outcome (remote and replayed crashes) the wreck smokes this long.
const LEGACY_WRECK_SMOKE = 30;
// A burning wreck (#1382): flames licking off it, a dark column above, and
// both dying down over the last stretch of the fire.
const WRECK_FIRE_DEFAULT = 70;
const WRECK_FIRE_FADE = 20;
const WRECK_FLAME_INTERVAL = 0.12;
const WRECK_FIRE_SMOKE_INTERVAL = 0.2;
const WRECK_FIRE_SMOKE = 0x2b2825;
// An ignited crash at low speed still makes a fireball of this heat.
const IGNITED_MIN_HEAT = 0.5;
const MARK_EMBER = new THREE.Color(0xff6a1f);
const SNOW_MIST = 0xeef3f8;
const MARK_SOOT = new THREE.Color(0x1c1916);
const MARK_TEXTURE_SIZE = 64;
const UP = new THREE.Vector3(0, 1, 0);
const PLANE_FACING = new THREE.Vector3(0, 0, 1);

/** Impact strength as a light single's strike at 65 m/s, as in the reference crash model. */
function impactPower(speed) {
  return THREE.MathUtils.clamp(speed / 65, 0.7, 2.2);
}

/** Mark shape: bright centre, ragged radial falloff; tinted by the material. Pure data so tests need no canvas. */
function createImpactMarkTexture() {
  const size = MARK_TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size * 2 - 1, dy = (y + 0.5) / size * 2 - 1;
      const angle = Math.atan2(dy, dx);
      const edge = 0.78 + 0.12 * Math.sin(angle * 5 + 0.7) + 0.07 * Math.sin(angle * 11 + 2.1);
      const r = Math.hypot(dx, dy) / edge;
      const alpha = r >= 1 ? 0 : Math.pow(1 - r, 0.65);
      const i = (y * size + x) * 4;
      const shade = Math.round(255 * (0.55 + 0.45 * Math.max(0, 1 - r)));
      data[i] = shade; data[i + 1] = shade; data[i + 2] = shade;
      data[i + 3] = Math.round(255 * Math.min(1, alpha * 1.15));
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.name = 'impact-mark';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

// Bounded impact particles: ballistic spray, surface foam, dust and short-lived heat.
export class ExplosionSystem {
  constructor(scene, terrain = null, options = {}) {
    this.scene = scene;
    this.terrain = terrain;

    this.group = new THREE.Group();
    this.scene.add(this.group);

    // Active particle systems
    this.fireballs = [];
    this.smokePuffs = [];
    this.debrisParticles = [];
    this.cometDebris = [];
    this.cometTailParticles = [];
    this.waterPlumes = [];
    this.shockwaves = [];
    this.contactFlashes = [];
    this.impactMarks = [];
    this.persistentWreckage = null;
    this.persistentWreckages = [];
    this.persistentWaterWreckages = [];

    // Point lights for dynamic illumination
    this.lightPool = [];
    this.initLightPool();

    this.fireTexture = null;
    this.smokeTexture = null;
    this.waterTexture = null;
    this.dustTexture = null;
    this.sparkTexture = null;
    this.markTexture = null;
    this.markGeometry = null;
    if (!options.deferTextures) {
      this.ensureTextures();
    }
  }

  ensureTextures() {
    this.fireTexture ??= createEffectAtlas('fire');
    this.smokeTexture ??= createEffectAtlas('smoke');
    this.waterTexture ??= createEffectAtlas('water');
    this.dustTexture ??= createEffectAtlas('tire');
    this.sparkTexture ??= this.createSparkTexture();
    this.markTexture ??= createImpactMarkTexture();
  }

  applyAtlasBuffers(buffers = {}) {
    if (!this.fireTexture && buffers.fire) this.fireTexture = effectAtlasFromData('fire', buffers.fire);
    if (!this.smokeTexture && buffers.smoke) this.smokeTexture = effectAtlasFromData('smoke', buffers.smoke);
    if (!this.waterTexture && buffers.water) this.waterTexture = effectAtlasFromData('water', buffers.water);
    if (!this.dustTexture && buffers.tire) this.dustTexture = effectAtlasFromData('tire', buffers.tire);
    this.sparkTexture ??= this.createSparkTexture();
    this.markTexture ??= createImpactMarkTexture();
  }

  createSparkTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0.0, 'rgba(255, 255, 200, 1.0)');
    grad.addColorStop(0.4, 'rgba(255, 160, 40, 0.9)');
    grad.addColorStop(1.0, 'rgba(255, 50, 0, 0.0)');

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 32, 32);

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  initLightPool() {
    for (let i = 0; i < FLASH_LIGHT_POOL_SIZE; i++) {
      const light = new THREE.PointLight(0xff8822, 0.0, 140, 1.5);
      light.visible = true;
      light.intensity = 0;
      this.group.add(light);
      this.lightPool.push({ light, life: 0, maxLife: 0 });
    }
  }

  getAvailableLight() {
    for (const item of this.lightPool) {
      if (item.life >= item.maxLife) return item;
    }
    return this.lightPool[0];
  }

  /**
   * Representative off-scene materials for the one-time particle/shockwave
   * program link. Kept alive for the system lifetime so the program cache does
   * not release the variants before the first impact.
   */
  createShaderWarmupRoot() {
    if (this.shaderWarmupRoot) return this.shaderWarmupRoot;
    this.ensureTextures();
    const root = new THREE.Group();
    root.name = 'ExplosionShaderWarmup';
    root.visible = false;
    const spriteMaterials = [
      createFlipbookMaterial(this.fireTexture, {
        transparent: true, opacity: 0.98, blending: THREE.NormalBlending, depthWrite: false,
      }),
      createFlipbookMaterial(this.fireTexture, {
        transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false,
      }),
      createFlipbookMaterial(this.smokeTexture, { transparent: true, opacity: 0.75, depthWrite: false }),
      createFlipbookMaterial(this.dustTexture, {
        transparent: true, opacity: 0.65, color: 0xa28b6c, depthWrite: false,
      }),
      createFlipbookMaterial(this.waterTexture, {
        transparent: true, opacity: 0.9, blending: THREE.NormalBlending, depthWrite: false,
      }),
      new THREE.SpriteMaterial({
        map: this.sparkTexture, color: 0xffc255, transparent: true, opacity: 1,
        blending: THREE.NormalBlending, depthWrite: false,
      }),
      new THREE.SpriteMaterial({
        map: this.sparkTexture, color: 0xffe8a3, transparent: true, opacity: 1,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }),
    ];
    for (const material of spriteMaterials) {
      const sprite = new THREE.Sprite(material);
      sprite.scale.set(1, 1, 1);
      root.add(sprite);
    }
    for (const isWater of [false, true]) {
      const geometry = new THREE.RingGeometry(0.82, 1.0, 64);
      geometry.rotateX(-Math.PI * 0.5);
      root.add(new THREE.Mesh(geometry, this.createShockwaveMaterial(isWater)));
    }
    root.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.createImpactMarkMaterial()));
    // Crash aftermath foam and trails (`CrashAftermath`) share one decal program.
    root.add(createAftermathWarmupMesh());
    this.shaderWarmupRoot = root;
    return root;
  }

  /** Shockwave shader variants are shared by live rings and startup warmup. */
  createShockwaveMaterial(isWater) {
    const mat = new THREE.MeshBasicMaterial({
      color: isWater ? 0xd0f0fd : 0xffddaa,
      transparent: true,
      opacity: isWater ? 0.3 : 0.42,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    mat.defines = { USE_UV: '' };
    mat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        float radius = length(vUv - 0.5) * 2.0;
        diffuseColor.a *= smoothstep(0.82, 0.9, radius) * (1.0 - smoothstep(0.92, 1.0, radius));
      `);
    };
    mat.customProgramCacheKey = () => 'explosion-shockwave-v1';
    return mat;
  }

  /**
   * Unlit decal. The scene writes logarithmic depth, where hardware polygon
   * offset alone does not separate it from the façade; the shared log-depth
   * bias does.
   */
  createImpactMarkMaterial() {
    return applyLogDepthOffset(new THREE.MeshBasicMaterial({
      map: this.markTexture,
      color: MARK_EMBER,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    }), 2);
  }

  /**
   * Spawns an explosion at the given collision result. A result with a surface
   * `normal` (a struck façade or roof) anchors its flash, dust, fragments and
   * mark to that surface: emission leaves along the normal, and incoming
   * momentum keeps only its component along the surface.
   */
  spawnExplosion(crashResult, velocity = new THREE.Vector3(), options = {}) {
    this.ensureTextures();
    const pos = (crashResult.point || new THREE.Vector3()).clone();
    const isWater = crashResult.type === 'WATER';
    const speed = Math.max(velocity.length(), (crashResult.speedKnots || 0) / 1.94384);
    const intensity = THREE.MathUtils.clamp(options.intensity ?? (options.exaggerated ? 1.45 : 1.0), 0.5, 2.2);
    const isMushroom = Boolean(options.mushroom ?? options.detonation);
    const energy = THREE.MathUtils.clamp(speed * speed / (90 * 90), 0.04, 1.5);
    const spread = Math.sqrt(energy);
    if (isWater) {
      // A bomb's contact point already sits on the sampled water surface.
      pos.y = options.detonation ? pos.y + 0.08 : 0.08;
      const waterSpread = options.detonation ? spread * intensity : spread;
      this.spawnShockwave(pos, true, isMushroom ? waterSpread * 1.45 : waterSpread, null, {
        maxScale: isMushroom ? 52 + 40 * waterSpread : undefined,
        opacity: isMushroom ? 0.65 : undefined,
        maxLife: isMushroom ? 2.4 : undefined,
      });
      this.spawnWaterGeyser(pos, Math.ceil((options.detonation ? 90 : 35) + (options.detonation ? 50 : 35) * waterSpread), velocity, waterSpread);
      if (options.detonation) {
        const flash = this.getAvailableLight();
        flash.light.position.copy(pos).setY(pos.y + 6);
        flash.light.color.set(0xdcf0ff);
        flash.light.intensity = 22 * intensity;
        flash.light.distance = 200;
        flash.light.visible = true;
        flash.life = 0;
        flash.maxLife = 0.55;
        this.spawnWaterMushroomCrown(pos, waterSpread, intensity);
      }
      // A local crash hands its lasting white water to `CrashAftermath`.
      if (options.detonation || options.persistentFoam === false) return;
      const waterWreckage = {
        pos: pos.clone(),
        remote: options.remote === true,
        timer: 0,
        duration: 30.0,
        foamInterval: 0.35,
        isWater: true
      };
      if (!this.persistentWaterWreckages) this.persistentWaterWreckages = [];
      this.persistentWaterWreckages.push(waterWreckage);
      return; // No combustion, glowing sparks or persistent smoke on water.
    }

    const isAir = crashResult.type === 'AIR';
    const normal = !isAir && crashResult.normal?.lengthSq?.() > 1e-6
      ? crashResult.normal.clone().normalize() : null;
    // Effects are generated about +Y, then turned onto the struck surface.
    const frame = normal ? new THREE.Quaternion().setFromUnitVectors(UP, normal) : null;
    const origin = normal ? pos.clone().addScaledVector(normal, SURFACE_STANDOFF) : pos;
    // The contact stops motion into the surface; motion along it carries on.
    const carried = velocity.clone();
    if (normal) {
      const into = carried.dot(normal);
      if (into < 0) carried.addScaledVector(normal, -into);
    }
    const fireStart = this.fireballs.length;
    const smokeStart = this.smokePuffs.length;
    const debrisStart = this.debrisParticles.length;
    const cometStart = this.cometDebris.length;
    // A crash that did not set its fuel alight (#1382) has no fireball:
    // dust and fragments only. `ignited` left out keeps the speed-driven burst.
    const ignited = options.detonation ? undefined : options.ignited;
    const speedHeat = options.detonation ? 1 : THREE.MathUtils.smoothstep(speed, 55, 120);
    const baseHeat = ignited === false ? 0 : ignited === true ? Math.max(IGNITED_MIN_HEAT, speedHeat) : speedHeat;
    const heat = baseHeat > 0 ? Math.min(1.6, baseHeat * intensity) : 0;
    const flashHeat = normal ? Math.max(heat, CONTACT_FLASH_MIN * spread) : heat;
    if (flashHeat > 0) {
      const flash = this.getAvailableLight();
      flash.light.position.copy(origin);
      if (isMushroom && !isAir) {
        flash.light.position.y += 4;
        flash.light.color.set(0xffdfb0);
        flash.light.intensity = 28 * intensity;
        flash.light.distance = 240;
        flash.life = 0;
        flash.maxLife = 0.72;
      } else {
        flash.light.color.set(0xffaa66);
        flash.light.intensity = 16 * flashHeat;
        // A surface flash lights the struck face and its surroundings, not the block.
        flash.light.distance = normal ? THREE.MathUtils.lerp(40, 110, Math.min(1, heat)) : 110;
        flash.life = 0;
        flash.maxLife = 0.32;
      }
      flash.light.visible = true;
      if (normal) this.spawnContactFlash(pos, normal, isMushroom ? Math.max(impactPower(speed), 1.8 * intensity) : impactPower(speed));
    }
    if (isMushroom && !isAir && heat > 0) {
      this.spawnShockwave(origin, false, spread * intensity, velocity, {
        maxScale: 58 + 48 * spread * intensity,
        opacity: 0.78,
        maxLife: 1.2,
        color: 0xffe8b0,
      });
      this.spawnMushroomExplosion(origin, spread, intensity, { snow: Boolean(options.snow) });
      const cometCount = Math.min(14, Math.ceil(8 * heat));
      const cometVelocity = frame ? carried.clone().applyQuaternion(frame.clone().invert()) : velocity;
      this.spawnCometDebris(origin, cometCount, cometVelocity, spread * 1.25, false, intensity);
      if (frame) for (const c of this.cometDebris.slice(cometStart)) c.vel.applyQuaternion(frame);
      this.spawnShrapnel(origin, Math.ceil(18 + 24 * spread), false);
    } else {
      if (heat > 0) {
        if (isAir || options.detonation) {
          this.spawnShockwave(origin, false, spread * intensity, velocity);
        }
        this.spawnFireballCore(origin, Math.ceil(14 * heat), false, isAir);
        for (const f of this.fireballs.slice(fireStart)) {
          if (frame) f.vel.applyQuaternion(frame);
          f.vel.multiplyScalar(isAir ? 0.35 : 0.32);
          if (isAir) f.vel.addScaledVector(velocity, 0.14);
          f.scale *= (isAir ? 0.95 : 0.55) * Math.min(1.35, intensity);
          f.sprite.scale.set(f.scale, f.scale, 1);
          f.growth *= (isAir ? 0.8 : 0.4) * Math.min(1.3, intensity);
          f.maxLife = Math.min(f.maxLife, isAir ? 1.25 : 0.78);
        }
        const cometCount = Math.min(12, Math.ceil((isAir ? 8 : 6) * heat));
        // Comets add inherited momentum in their +Y emission frame.
        const cometVelocity = frame ? carried.clone().applyQuaternion(frame.clone().invert()) : velocity;
        this.spawnCometDebris(origin, cometCount, cometVelocity, spread, isAir, intensity);
        if (frame) for (const c of this.cometDebris.slice(cometStart)) c.vel.applyQuaternion(frame);
      }
      this.spawnSmokePlume(origin, Math.ceil(20 + 30 * spread), crashResult.type);
      // Snow ground throws up white powder, not earth (#1381).
      if (options.snow) for (const p of this.smokePuffs.slice(smokeStart)) p.sprite.material.color.set(SNOW_MIST);
      this.spawnShrapnel(origin, Math.ceil(15 + 25 * spread), false);
      // Material ejection inherits momentum instead of a symmetric explosion.
      for (const p of [...this.smokePuffs.slice(smokeStart), ...this.debrisParticles.slice(debrisStart)]) {
        if (frame) {
          // Spread dust across the struck face and eject fragments along its normal.
          p.sprite.position.sub(origin).applyQuaternion(frame).add(origin);
          p.vel.applyQuaternion(frame).multiplyScalar(spread * 0.45).addScaledVector(carried, 0.12);
          if (p.isDust) p.vel.y = Math.max(0.5, p.vel.y);
        } else {
          p.vel.multiplyScalar(spread * 0.45).addScaledVector(velocity, 0.12);
          p.vel.y = Math.max(1, p.vel.y);
        }
      }
    }
    if (normal) {
      this.spawnImpactMark(pos, normal, THREE.MathUtils.clamp(3 + 6 * spread, 3, 10));
      if (ignited !== false) this.spawnStreetScorch(pos, normal, impactPower(speed), options.fuel);
    }
    // Mid-air detonations leave no ground wreck; a persistent smoke column
    // suspended in the sky would outlive the fireball at the wrong position.
    // A crash whose fuel did not catch leaves no fire or smoke column either.
    if (crashResult.type !== 'AIR' && ignited !== false) {
      const fire = ignited === true;
      const groundWreckage = {
        pos: origin.clone(),
        timer: 0,
        duration: fire ? (options.fireDuration ?? WRECK_FIRE_DEFAULT) : LEGACY_WRECK_SMOKE,
        smokeInterval: fire ? WRECK_FIRE_SMOKE_INTERVAL : 0.25,
        flameInterval: 0,
        fire,
        size: fire ? THREE.MathUtils.clamp(options.fireSize ?? 1, 1, 2.5) : 1,
        anchor: null,
        remote: options.remote === true,
        isWater: false
      };
      this.persistentWreckages.push(groundWreckage);
      this.persistentWreckage = groundWreckage;
    }
  }

  /**
   * Lets the latest burning wreck follow the piece it burns on (the fuselage
   * sliding on after the impact). It stays where it was once that piece is gone.
   */
  followWreckage(object) {
    const w = this.persistentWreckage;
    if (w?.fire && object?.position) w.anchor = object;
  }

  /**
   * A survivable obstacle contact (#1297): no fire, smoke column or wreck.
   * A façade strike throws a few sparks off the surface and, when it closes
   * hard enough, flares and marks it; foliage sheds leaves and twigs. Debris
   * keeps the aircraft's motion along the surface, as in `spawnExplosion`.
   */
  spawnGrazeContact(crashResult, velocity = new THREE.Vector3(), outcome = {}) {
    this.ensureTextures();
    const pos = (crashResult.point || new THREE.Vector3()).clone();
    const normal = (crashResult.contact?.normal ?? crashResult.normal ?? UP).clone().normalize();
    const frame = new THREE.Quaternion().setFromUnitVectors(UP, normal);
    const carried = velocity.clone();
    const into = carried.dot(normal);
    if (into < 0) carried.addScaledVector(normal, -into);
    const closing = Math.max(0, outcome.closing ?? 0);
    const tree = crashResult.type === 'TREE';
    const strength = THREE.MathUtils.clamp(tree ? (outcome.speed ?? 0) / 45 : closing / 4, 0.2, 1.5);
    const debrisStart = this.debrisParticles.length;
    const smokeStart = this.smokePuffs.length;
    this.spawnShrapnel(pos, Math.ceil(4 + 8 * strength), false);
    if (tree) this.spawnSmokePlume(pos, Math.ceil(2 + 3 * strength), 'TREE');
    for (const p of this.debrisParticles.slice(debrisStart)) {
      p.vel.applyQuaternion(frame).multiplyScalar(0.18 + 0.12 * strength).addScaledVector(carried, tree ? 0.6 : 0.85);
      p.maxLife = Math.min(p.maxLife, 1.2);
      if (tree) p.sprite.material.color.set(0x5b4630);
    }
    for (const p of this.smokePuffs.slice(smokeStart)) {
      // Torn leaves: a small green puff carried off with the aircraft, not a dust plume.
      p.sprite.position.sub(pos).multiplyScalar(0.25).add(pos);
      p.vel.multiplyScalar(0.3).addScaledVector(carried, 0.5);
      p.scale *= 0.3;
      p.growth *= 0.4;
      p.maxLife = Math.min(p.maxLife, 1.6);
      p.sprite.scale.set(p.scale, p.scale, 1);
      p.sprite.material.color.set(0x56703a);
    }
    if (!tree && closing > 0.5) {
      this.spawnContactFlash(pos, normal, THREE.MathUtils.clamp(closing / 8, 0.1, 0.6));
      if (closing > 1.5) this.spawnImpactMark(pos, normal, THREE.MathUtils.clamp(1 + 0.5 * closing, 1.2, 3));
    }
  }

  /** Brief, bounded contact flare; its sprite is depth-clipped by the struck surface. */
  /**
   * Wreckage striking the ground or sea again after the impact (#1381), from a
   * `CrashAftermath` cue: a small splash on water; elsewhere a low puff (earth
   * dust, grey runway grit or white snow mist) with a few clods, metal
   * fragments or snow clumps. Ejecta keep part of the piece's horizontal motion.
   */
  spawnDebrisContact(cue) {
    this.ensureTextures();
    const pos = cue.point.clone();
    const strength = THREE.MathUtils.clamp((cue.closing ?? 0) / 6, 0.25, 1.5);
    const scale = THREE.MathUtils.clamp((cue.size ?? 2) / 4, 0.3, 1.5);
    const carried = (cue.velocity ?? new THREE.Vector3()).clone();
    carried.y = 0;
    if (cue.surface === 'water') {
      const start = this.waterPlumes.length;
      this.spawnWaterGeyser(pos, Math.ceil(3 + 5 * strength), carried, 0.3 + 0.25 * strength);
      for (const p of this.waterPlumes.slice(start)) {
        p.sprite.position.sub(pos).multiplyScalar(0.25 * scale).add(pos);
        p.scale *= 0.5 + 0.3 * scale;
        p.sprite.scale.set(p.scale, p.scale, 1);
      }
      return;
    }
    const snow = cue.surface === 'snow';
    const smokeStart = this.smokePuffs.length;
    const debrisStart = this.debrisParticles.length;
    this.spawnSmokePlume(pos, Math.ceil(2 + 3 * strength), cue.surface === 'runway' ? 'RUNWAY' : 'TERRAIN');
    for (const p of this.smokePuffs.slice(smokeStart)) {
      // A low puff where the piece struck, not a rising plume.
      p.sprite.position.sub(pos).multiplyScalar(0.3 * scale).add(pos);
      p.vel.multiplyScalar(0.3).addScaledVector(carried, 0.4);
      p.scale *= (0.3 + 0.15 * strength) * (snow ? 1.3 : 1) * Math.max(0.6, scale);
      p.growth *= 0.5;
      p.maxLife = Math.min(p.maxLife, snow ? 3.2 : 2.4);
      p.sprite.scale.set(p.scale, p.scale, 1);
      if (snow) {
        p.sprite.material.color.set(SNOW_MIST);
        p.sprite.material.opacity = 0.75;
      }
    }
    this.spawnShrapnel(pos, Math.ceil(2 + 4 * strength), false);
    const clod = snow ? 0xf4f7fa : cue.surface === 'terrain' ? 0x5b4630 : null;
    for (const p of this.debrisParticles.slice(debrisStart)) {
      p.vel.multiplyScalar(0.12 + 0.08 * strength).addScaledVector(carried, 0.6);
      p.maxLife = Math.min(p.maxLife, 1.0);
      if (clod !== null) p.sprite.material.color.set(clod);
    }
  }

  spawnContactFlash(point, normal, power) {
    if (this.contactFlashes.length >= MAX_CONTACT_FLASHES) {
      const oldest = this.contactFlashes.shift();
      this.group.remove(oldest.sprite);
      oldest.sprite.material.dispose();
    }
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.sparkTexture,
      color: 0xffe8a3,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    }));
    const scale = Math.min(CONTACT_FLASH_SIZE * power, CONTACT_FLASH_MAX / CONTACT_FLASH_GROWTH);
    sprite.position.copy(point).addScaledVector(normal, CONTACT_FLASH_STANDOFF);
    sprite.scale.set(scale, scale, 1);
    // Drawn after the dust it lights; the struck wall still depth-clips it.
    sprite.renderOrder = 1;
    this.group.add(sprite);
    this.contactFlashes.push({ sprite, scale, life: 0, maxLife: CONTACT_FLASH_LIFE });
  }

  /**
   * Burn mark on the street below a strike up a wall, a little out from its
   * foot. Roof strikes and low wall strikes leave only the surface mark.
   */
  spawnStreetScorch(point, normal, power, fuel = DEFAULT_FUEL_SHARE) {
    const out = new THREE.Vector3(normal.x, 0, normal.z);
    if (!this.terrain || out.lengthSq() < 0.25) return;
    out.normalize();
    const share = THREE.MathUtils.clamp(Number.isFinite(fuel) ? fuel : DEFAULT_FUEL_SHARE, 0, 1);
    const radius = SCORCH_RADIUS * power * (0.35 + 0.65 * share);
    const at = point.clone().addScaledVector(out, radius * 0.5);
    const ground = this.terrain.getHeight(at.x, at.z);
    if (!Number.isFinite(ground) || point.y - ground < SCORCH_MIN_LIFT) return;
    at.y = ground;
    this.spawnImpactMark(at, UP, radius * 2, { scorch: true });
  }

  /** Short-lived decal on the struck surface: a glowing mark, or a street scorch. */
  spawnImpactMark(point, normal, size, { scorch = false } = {}) {
    if (this.impactMarks.length >= MAX_IMPACT_MARKS) this.removeImpactMark(0);
    this.markGeometry ??= new THREE.PlaneGeometry(1, 1);
    const mesh = new THREE.Mesh(this.markGeometry, this.createImpactMarkMaterial());
    mesh.name = 'impact-mark';
    mesh.position.copy(point).addScaledVector(normal, 0.05);
    mesh.quaternion.setFromUnitVectors(PLANE_FACING, normal);
    mesh.rotateZ(Math.random() * Math.PI * 2);
    mesh.scale.set(size, size, 1);
    if (scorch) mesh.material.color.copy(MARK_SOOT);
    this.group.add(mesh);
    this.impactMarks.push({ mesh, size, scorch, life: 0, maxLife: scorch ? SCORCH_LIFE : IMPACT_MARK_LIFE });
    if (scorch) this.updateImpactMark(this.impactMarks.at(-1));
  }

  updateImpactMark(m) {
    const fade = 0.9 * Math.min(1, (m.maxLife - m.life) / IMPACT_MARK_FADE);
    if (m.scorch) {
      // The scorch spreads with the burning spill, then holds.
      const s = m.size * (0.3 + 0.7 * Math.min(1, m.life / SCORCH_GROW));
      m.mesh.scale.set(s, s, 1);
      m.mesh.material.opacity = fade;
      return;
    }
    m.mesh.material.color.lerpColors(MARK_EMBER, MARK_SOOT, THREE.MathUtils.smoothstep(m.life, IMPACT_MARK_HOT, IMPACT_MARK_COOL));
    m.mesh.material.opacity = fade;
  }

  removeImpactMark(index) {
    const [mark] = this.impactMarks.splice(index, 1);
    this.group.remove(mark.mesh);
    mark.mesh.material.dispose();
  }

  spawnShockwave(pos, isWater, spread = 1, velocity = null, options = {}) {
    if (this.shockwaves.length >= 4) return;
    const geo = new THREE.RingGeometry(0.82, 1.0, 64);
    geo.rotateX(-Math.PI * 0.5);

    const material = this.createShockwaveMaterial(isWater);
    if (options.color !== undefined) material.color.set(options.color);
    const opacity = options.opacity ?? (isWater ? 0.3 : 0.42);
    material.opacity = opacity;

    const mesh = new THREE.Mesh(geo, material);
    mesh.position.copy(pos);
    if (isWater) {
      mesh.position.y += 0.25;
    } else if (velocity && velocity.lengthSq() > 1) {
      const normal = velocity.clone().normalize();
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
    }

    this.group.add(mesh);
    this.shockwaves.push({
      mesh,
      scale: 1.0,
      maxScale: options.maxScale ?? (isWater ? 12 + 18 * spread : 22 + 24 * spread),
      opacity,
      life: 0.0,
      maxLife: options.maxLife ?? (isWater ? 4.0 : 0.85)
    });
  }

  spawnFireballCore(pos, count, isWater, isAir = false) {
    for (let i = 0; i < count && this.fireballs.length < 60; i++) {
      // Additive fire disappears against a bright sky. Air bursts blend
      // normally so the fireball keeps its colour above cloud and haze.
      const spriteMat = createFlipbookMaterial(isWater ? this.waterTexture : this.fireTexture, {
        transparent: true,
        opacity: isAir ? 0.98 : 0.95,
        blending: isWater || isAir ? THREE.NormalBlending : THREE.AdditiveBlending,
        depthWrite: false
      });

      const sprite = new THREE.Sprite(spriteMat);
      sprite.position.copy(pos);

      // Random spherical velocity
      const phi = Math.random() * Math.PI * 2;
      const theta = Math.random() * Math.PI * 0.65; // Bias upwards
      const speed = 12.0 + Math.random() * 32.0;

      const vel = new THREE.Vector3(
        Math.sin(theta) * Math.cos(phi) * speed,
        Math.cos(theta) * speed * 1.2 + 4.0,
        Math.sin(theta) * Math.sin(phi) * speed
      );

      const baseScale = 4.5 + Math.random() * 6.5;
      sprite.scale.set(baseScale, baseScale, 1.0);

      this.group.add(sprite);
      this.fireballs.push({
        sprite,
        vel,
        scale: baseScale,
        growth: 12.0 + Math.random() * 16.0,
        life: 0.0,
        maxLife: 0.9 + Math.random() * 0.7,
        isWater
      });
    }
  }

  /**
   * Dramatic, shiny mushroom-cloud detonation for bombs:
   * - Brilliant additive thermal flash + inner white-gold core
   * - Rising incandescent stem (fire + dark soot column)
   * - Rolling toroidal mushroom cap (glowing underside + billowing dark crown)
   * - Ground-hugging radial Mach-stem dust skirt
   */
  spawnMushroomExplosion(origin, spread = 1, intensity = 1.9, { snow = false } = {}) {
    const scaleBoost = Math.max(1.0, intensity) * (0.85 + 0.25 * spread);

    // 1. Blinding shiny thermal flash halos
    for (let i = 0; i < 2 && this.fireballs.length < 60; i++) {
      const flashMat = new THREE.SpriteMaterial({
        map: this.sparkTexture,
        color: i === 0 ? 0xfff8df : 0xffcc66,
        transparent: true,
        opacity: 1.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(flashMat);
      sprite.position.copy(origin).setY(origin.y + 3 + i * 3);
      const baseScale = (i === 0 ? 22 : 16) * scaleBoost;
      sprite.scale.set(baseScale, baseScale, 1);
      this.group.add(sprite);
      this.fireballs.push({
        sprite,
        vel: new THREE.Vector3(0, 6 * scaleBoost, 0),
        scale: baseScale,
        growth: (i === 0 ? 95 : 58) * scaleBoost,
        life: 0,
        maxLife: i === 0 ? 0.42 : 0.72,
        isWater: false,
        isFlash: true,
      });
    }

    // 2. Incandescent stem (tight vertical column)
    for (let i = 0; i < 10 && this.fireballs.length < 60; i++) {
      const frac = i / 10;
      const additive = i < 4;
      const mat = createFlipbookMaterial(this.fireTexture, {
        transparent: true,
        opacity: additive ? 0.95 : 0.98,
        color: 0xffe49e,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      const angle = Math.random() * Math.PI * 2;
      const r = Math.random() * 2.8 * scaleBoost;
      sprite.position.set(
        origin.x + Math.cos(angle) * r,
        origin.y + 1 + frac * 8 * scaleBoost,
        origin.z + Math.sin(angle) * r,
      );
      const baseScale = (6.5 + Math.random() * 4.5) * scaleBoost;
      sprite.scale.set(baseScale, baseScale, 1);
      this.group.add(sprite);
      this.fireballs.push({
        sprite,
        vel: new THREE.Vector3(
          Math.cos(angle) * (1.2 + Math.random() * 2.5),
          (18 + frac * 22 + Math.random() * 8) * scaleBoost,
          Math.sin(angle) * (1.2 + Math.random() * 2.5),
        ),
        scale: baseScale,
        growth: (4.5 + Math.random() * 3.5) * scaleBoost,
        life: 0,
        maxLife: 1.6 + Math.random() * 0.9,
        isWater: false,
        hotColor: new THREE.Color(0xfff1b8),
        coolColor: new THREE.Color(0xc83e0b),
      });
    }

    // 3. Rolling incandescent mushroom cap (rises, then blooms radially at altitude)
    const capFireCount = 14;
    for (let i = 0; i < capFireCount && this.fireballs.length < 60; i++) {
      const ringAngle = (i / capFireCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
      const additive = i % 3 === 0;
      const mat = createFlipbookMaterial(this.fireTexture, {
        transparent: true,
        opacity: 0.98,
        color: 0xfff0b8,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(
        origin.x + Math.cos(ringAngle) * 2.5 * scaleBoost,
        origin.y + 4 + Math.random() * 4,
        origin.z + Math.sin(ringAngle) * 2.5 * scaleBoost,
      );
      const baseScale = (8.0 + Math.random() * 5.0) * scaleBoost;
      sprite.scale.set(baseScale, baseScale, 1);
      const radialSpeed = (14 + Math.random() * 12) * scaleBoost;
      const climbSpeed = (34 + Math.random() * 14) * scaleBoost;
      this.group.add(sprite);
      this.fireballs.push({
        sprite,
        vel: new THREE.Vector3(Math.cos(ringAngle) * 4, climbSpeed, Math.sin(ringAngle) * 4),
        scale: baseScale,
        growth: (8.5 + Math.random() * 5.5) * scaleBoost,
        life: 0,
        maxLife: 2.2 + Math.random() * 0.9,
        isWater: false,
        mushroomCap: true,
        capClimbEnd: 0.24,
        capRadialVel: new THREE.Vector3(Math.cos(ringAngle) * radialSpeed, 0, Math.sin(ringAngle) * radialSpeed),
        hotColor: new THREE.Color(0xfff3c4),
        coolColor: new THREE.Color(0x8c2208),
      });
    }

    // 4. Mushroom cap billowing smoke crown (dark outer lobes lit warm from within)
    const capSmokeCount = 16;
    for (let i = 0; i < capSmokeCount && this.smokePuffs.length < 120; i++) {
      const ringAngle = (i / capSmokeCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.28;
      const mat = createFlipbookMaterial(this.smokeTexture, {
        transparent: true,
        opacity: 0.86,
        color: 0x7a5c46,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(
        origin.x + Math.cos(ringAngle) * 3.0 * scaleBoost,
        origin.y + 5 + Math.random() * 5,
        origin.z + Math.sin(ringAngle) * 3.0 * scaleBoost,
      );
      const baseScale = (10.5 + Math.random() * 6.5) * scaleBoost;
      sprite.scale.set(baseScale, baseScale, 1);
      const radialSpeed = (16 + Math.random() * 13) * scaleBoost;
      const climbSpeed = (32 + Math.random() * 14) * scaleBoost;
      this.group.add(sprite);
      this.smokePuffs.push({
        sprite,
        vel: new THREE.Vector3(Math.cos(ringAngle) * 4, climbSpeed, Math.sin(ringAngle) * 4),
        scale: baseScale,
        growth: (5.0 + Math.random() * 3.5) * scaleBoost,
        isDust: false,
        mushroomCap: true,
        capClimbEnd: 0.16,
        capRadialVel: new THREE.Vector3(Math.cos(ringAngle) * radialSpeed, 0, Math.sin(ringAngle) * radialSpeed),
        hotColor: new THREE.Color(0x8e6648),
        coolColor: new THREE.Color(0x2a2624),
        life: 0,
        maxLife: 6.2 + Math.random() * 2.2,
      });
    }

    // 5. Rising stem smoke column
    for (let i = 0; i < 10 && this.smokePuffs.length < 120; i++) {
      const frac = i / 10;
      const mat = createFlipbookMaterial(this.smokeTexture, {
        transparent: true,
        opacity: 0.8,
        color: 0x4b4039,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      const angle = Math.random() * Math.PI * 2;
      const r = Math.random() * 3.5 * scaleBoost;
      sprite.position.set(
        origin.x + Math.cos(angle) * r,
        origin.y + 2 + frac * 10 * scaleBoost,
        origin.z + Math.sin(angle) * r,
      );
      const baseScale = (7.0 + Math.random() * 4.5) * scaleBoost;
      sprite.scale.set(baseScale, baseScale, 1);
      this.group.add(sprite);
      this.smokePuffs.push({
        sprite,
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 3.5,
          (14 + frac * 18 + Math.random() * 6) * scaleBoost,
          (Math.random() - 0.5) * 3.5,
        ),
        scale: baseScale,
        growth: (2.8 + Math.random() * 2.2) * scaleBoost,
        isDust: false,
        life: 0,
        maxLife: 5.5 + Math.random() * 2.0,
      });
    }

    // 6. Ground-hugging Mach-stem dust skirt
    const skirtCount = 12;
    for (let i = 0; i < skirtCount && this.smokePuffs.length < 120; i++) {
      const angle = (i / skirtCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const mat = createFlipbookMaterial(this.dustTexture, {
        transparent: true,
        opacity: 0.72,
        color: snow ? SNOW_MIST : 0xb39a7d,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(
        origin.x + Math.cos(angle) * 4 * scaleBoost,
        origin.y + 1.5 + Math.random() * 2.5,
        origin.z + Math.sin(angle) * 4 * scaleBoost,
      );
      const baseScale = (8.0 + Math.random() * 5.0) * scaleBoost;
      sprite.scale.set(baseScale, baseScale, 1);
      const outSpeed = (18 + Math.random() * 14) * scaleBoost;
      this.group.add(sprite);
      this.smokePuffs.push({
        sprite,
        vel: new THREE.Vector3(Math.cos(angle) * outSpeed, 2.0 + Math.random() * 3.0, Math.sin(angle) * outSpeed),
        scale: baseScale,
        growth: (4.5 + Math.random() * 3.0) * scaleBoost,
        isDust: true,
        life: 0,
        maxLife: 4.0 + Math.random() * 1.8,
      });
    }
  }

  /**
   * Towering mushroom-crowned sea mist plume for water bomb detonations (no orange fireball).
   */
  spawnWaterMushroomCrown(pos, waterSpread = 1, intensity = 1.9) {
    const scaleBoost = Math.max(1.0, intensity) * (0.8 + 0.2 * waterSpread);
    const mistCount = Math.ceil(18 + 14 * waterSpread);
    for (let i = 0; i < mistCount && this.smokePuffs.length < 120; i++) {
      const isCrown = i < Math.ceil(mistCount * 0.6);
      const angle = (i / Math.max(1, mistCount)) * Math.PI * 2 + Math.random() * 0.35;
      const mat = createFlipbookMaterial(this.dustTexture, {
        transparent: true,
        opacity: 0.82,
        color: 0xeef6ff,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(
        pos.x + Math.cos(angle) * (isCrown ? 2.5 : 5.0) * scaleBoost,
        pos.y + (isCrown ? 4 : 1.5) + Math.random() * 3,
        pos.z + Math.sin(angle) * (isCrown ? 2.5 : 5.0) * scaleBoost,
      );
      const baseScale = (isCrown ? 8.5 + Math.random() * 5.5 : 6.5 + Math.random() * 4.5) * scaleBoost;
      sprite.scale.set(baseScale, baseScale, 1);
      const radialSpeed = (isCrown ? 12 + Math.random() * 10 : 14 + Math.random() * 10) * scaleBoost;
      this.group.add(sprite);
      this.smokePuffs.push({
        sprite,
        vel: isCrown
          ? new THREE.Vector3(Math.cos(angle) * 3, (28 + Math.random() * 12) * scaleBoost, Math.sin(angle) * 3)
          : new THREE.Vector3(Math.cos(angle) * radialSpeed, 2.5 + Math.random() * 4, Math.sin(angle) * radialSpeed),
        scale: baseScale,
        growth: (isCrown ? 4.5 : 3.0) * scaleBoost,
        isDust: !isCrown,
        mushroomCap: isCrown,
        capClimbEnd: 0.18,
        capRadialVel: isCrown ? new THREE.Vector3(Math.cos(angle) * radialSpeed, 0, Math.sin(angle) * radialSpeed) : null,
        life: 0,
        maxLife: isCrown ? 5.2 + Math.random() * 1.8 : 3.8 + Math.random() * 1.4,
      });
    }
  }

  spawnSmokePlume(pos, count, type) {
    const isAir = type === 'AIR';
    for (let i = 0; i < count && this.smokePuffs.length < 120; i++) {
      const spriteMat = createFlipbookMaterial(this.dustTexture, {
        transparent: true,
        // An air-burst plume has no ground behind it; a darker core keeps the
        // kill readable against bright cloud without becoming a black wall.
        opacity: isAir ? 0.74 : 0.65,
        color: type === 'TERRAIN' ? 0xa28b6c : isAir ? 0x5a5c60 : 0xa3a5a7,
        depthWrite: false
      });

      const sprite = new THREE.Sprite(spriteMat);
      sprite.position.copy(pos).add(new THREE.Vector3(
        (Math.random() - 0.5) * 8.0,
        Math.random() * 3.0,
        (Math.random() - 0.5) * 8.0
      ));

      // Buoyant rising velocity
      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 6.0,
        4.5 + Math.random() * 9.5,
        (Math.random() - 0.5) * 6.0
      );

      const baseScale = 6.0 + Math.random() * 8.0;
      sprite.scale.set(baseScale, baseScale, 1.0);

      this.group.add(sprite);
      this.smokePuffs.push({
        sprite,
        vel,
        scale: baseScale,
        growth: 2.5 + Math.random() * 3.0,
        isDust: true,
        life: 0.0,
        maxLife: 3.0 + Math.random() * 2.0
      });
    }
  }

  spawnShrapnel(pos, count, isWater) {
    const emberPalette = [0xffc255, 0xff7b29, 0x8a7d72];
    for (let i = 0; i < count && this.debrisParticles.length < 70; i++) {
      const spriteMat = new THREE.SpriteMaterial({
        map: this.sparkTexture,
        color: emberPalette[i % emberPalette.length],
        transparent: true,
        opacity: 1.0,
        blending: THREE.NormalBlending,
        depthWrite: false
      });

      const sprite = new THREE.Sprite(spriteMat);
      sprite.position.copy(pos);

      // Explosive outward cone
      const phi = Math.random() * Math.PI * 2;
      const theta = Math.random() * Math.PI * 0.45;
      const speed = 25.0 + Math.random() * 55.0;

      const vel = new THREE.Vector3(
        Math.sin(theta) * Math.cos(phi) * speed,
        Math.cos(theta) * speed * 1.4,
        Math.sin(theta) * Math.sin(phi) * speed
      );

      const baseScale = 0.15 + Math.random() * 0.55;
      sprite.scale.set(baseScale, baseScale, 1.0);

      this.group.add(sprite);
      this.debrisParticles.push({
        sprite,
        vel,
        scale: baseScale,
        life: 0.0,
        maxLife: 2.5 + Math.random() * 2.0
      });
    }
  }

  spawnCometDebris(pos, count, velocity = new THREE.Vector3(), spread = 1, isAir = false, intensity = 1) {
    for (let i = 0; i < count && this.cometDebris.length < 28; i++) {
      const spriteMat = new THREE.SpriteMaterial({
        map: this.sparkTexture,
        color: 0xffe8a3,
        transparent: true,
        opacity: 1.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });

      const sprite = new THREE.Sprite(spriteMat);
      sprite.position.copy(pos);

      const phi = Math.random() * Math.PI * 2;
      const theta = isAir
        ? Math.acos(1 - 2 * Math.random())
        : 0.14 * Math.PI + Math.random() * 0.34 * Math.PI;
      const burstSpeed = (24 + Math.random() * 38) * Math.max(0.75, spread) * Math.min(1.4, intensity);
      const vel = new THREE.Vector3(
        Math.sin(theta) * Math.cos(phi) * burstSpeed,
        Math.cos(theta) * burstSpeed * (isAir ? 1.0 : 1.25),
        Math.sin(theta) * Math.sin(phi) * burstSpeed
      );
      vel.addScaledVector(velocity, isAir ? 0.55 : 0.22);
      if (!isAir) vel.y = Math.max(10, vel.y);

      const baseScale = (1.5 + Math.random() * 1.4) * Math.min(1.4, intensity);
      sprite.scale.set(baseScale, baseScale, 1.0);

      this.group.add(sprite);
      this.cometDebris.push({
        sprite,
        vel,
        scale: baseScale,
        isAir,
        tailTimer: 0,
        tailStep: 0,
        life: 0.0,
        maxLife: 1.3 + Math.random() * 1.2
      });
    }
  }

  spawnCometTailParticle(pos, cometVel, isSmoke, isAir, baseScale) {
    if (this.cometTailParticles.length >= 240) return;
    const spriteMat = createFlipbookMaterial(isSmoke ? this.dustTexture : this.fireTexture, {
      transparent: true,
      opacity: isSmoke ? 0.52 : 0.92,
      color: isSmoke ? 0x3b3835 : 0xffb844,
      blending: isSmoke || isAir ? THREE.NormalBlending : THREE.AdditiveBlending,
      depthWrite: false
    });

    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.copy(pos);
    const scale = isSmoke ? baseScale * (1.1 + Math.random() * 0.6) : baseScale * (0.95 + Math.random() * 0.55);
    sprite.scale.set(scale, scale, 1.0);

    const vel = cometVel.clone().multiplyScalar(0.18);
    vel.x += (Math.random() - 0.5) * 3.0;
    vel.y += (Math.random() - 0.5) * 3.0 + (isSmoke ? 2.0 : 0.5);
    vel.z += (Math.random() - 0.5) * 3.0;

    this.group.add(sprite);
    this.cometTailParticles.push({
      sprite,
      vel,
      scale,
      growth: isSmoke ? 3.2 : 1.4,
      isSmoke,
      life: 0.0,
      maxLife: isSmoke ? (0.9 + Math.random() * 0.5) : (0.42 + Math.random() * 0.28)
    });
  }

  spawnWaterGeyser(pos, count, velocity = new THREE.Vector3(), spread = 1) {
    for (let i = 0; i < count && this.waterPlumes.length < 90; i++) {
      const spriteMat = createFlipbookMaterial(this.waterTexture, {
        transparent: true,
        opacity: 0.9,
        blending: THREE.NormalBlending,
        depthWrite: false
      });

      const sprite = new THREE.Sprite(spriteMat);
      sprite.position.copy(pos).add(new THREE.Vector3(
        (Math.random() - 0.5) * 12.0,
        0.5,
        (Math.random() - 0.5) * 12.0
      ));

      spriteMat.rotation = (Math.random() - 0.5) * 0.35;

      // Ballistic sheets stretch upward, then break into falling foam.
      const angle = Math.random() * Math.PI * 2;
      const radialSpeed = (4.0 + Math.random() * 15.0) * spread;
      const upSpeed = (3 + Math.random() * 12) * spread + Math.min(18, Math.abs(velocity.y) * 0.35);

      const vel = new THREE.Vector3(
        Math.cos(angle) * radialSpeed + velocity.x * 0.22,
        upSpeed,
        Math.sin(angle) * radialSpeed + velocity.z * 0.22
      );

      const baseScale = 1.0 + Math.random() * 2.5;
      sprite.scale.set(baseScale, baseScale, 1.0);

      this.group.add(sprite);
      this.waterPlumes.push({
        sprite,
        vel,
        scale: baseScale,
        growth: 1.0 + Math.random() * 2.0,
        surfaceY: pos.y,
        life: 0.0,
        maxLife: 3.0 + Math.random() * 1.5
      });
    }
  }

  update(dt) {
    // 1. Update point lights. They stay visible at zero intensity so the
    // scene's point-light count never changes during an impact.
    for (const item of this.lightPool) {
      if (!(item.maxLife > 0) || item.light.intensity <= 0) continue;
      item.life += dt;
      const progress = item.life / item.maxLife;
      if (progress >= 1.0) {
        item.light.intensity = 0;
        item.life = item.maxLife;
      } else {
        // Rapid decay
        item.light.intensity *= Math.max(0.0, 1.0 - dt * 3.2);
      }
    }

    // 1b. Contact flares swell briefly and vanish.
    for (let i = this.contactFlashes.length - 1; i >= 0; i--) {
      const f = this.contactFlashes[i];
      f.life += dt;
      const t = f.life / f.maxLife;
      if (t >= 1.0) {
        this.group.remove(f.sprite);
        f.sprite.material.dispose();
        this.contactFlashes.splice(i, 1);
      } else {
        const s = f.scale * (1 + (CONTACT_FLASH_GROWTH - 1) * t);
        f.sprite.scale.set(s, s, 1);
        f.sprite.material.opacity = (1 - t) * (1 - t);
      }
    }

    // 1c. Impact marks hold, then fade out.
    for (let i = this.impactMarks.length - 1; i >= 0; i--) {
      const m = this.impactMarks[i];
      m.life += dt;
      if (m.life >= m.maxLife) this.removeImpactMark(i);
      else this.updateImpactMark(m);
    }

    // 2. Update shockwaves
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const s = this.shockwaves[i];
      s.life += dt;
      const t = s.life / s.maxLife;
      if (t >= 1.0) {
        this.group.remove(s.mesh);
        s.mesh.geometry.dispose();
        s.mesh.material.dispose();
        this.shockwaves.splice(i, 1);
      } else {
        const curScale = 1.0 + (s.maxScale - 1.0) * Math.sin(t * Math.PI * 0.5);
        s.mesh.scale.set(curScale, curScale, curScale);
        s.mesh.material.opacity = s.opacity * (1.0 - t * t);
      }
    }

    // 3. Update fireballs
    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const f = this.fireballs[i];
      f.life += dt;
      updateFlipbook(f);
      const t = f.life / f.maxLife;
      if (t >= 1.0) {
        this.group.remove(f.sprite);
        f.sprite.material.dispose();
        this.fireballs.splice(i, 1);
      } else {
        if (f.mushroomCap && f.capRadialVel) {
          const climbEnd = f.capClimbEnd ?? 0.24;
          if (t < climbEnd) {
            f.vel.multiplyScalar(Math.max(0.0, 1.0 - dt * 0.65));
          } else {
            f.vel.y *= Math.exp(-dt * 4.2);
            f.vel.x = f.capRadialVel.x * Math.exp(-(t - climbEnd) * 2.2);
            f.vel.z = f.capRadialVel.z * Math.exp(-(t - climbEnd) * 2.2);
          }
        } else {
          f.vel.multiplyScalar(Math.max(0.0, 1.0 - dt * 1.8)); // Air drag
        }
        f.sprite.position.addScaledVector(f.vel, dt);
        f.scale += f.growth * dt;
        f.sprite.scale.set(f.scale, f.scale, 1.0);
        if (f.hotColor && f.coolColor) {
          f.sprite.material.color.lerpColors(f.hotColor, f.coolColor, Math.min(1, t * 1.35));
        }
        f.sprite.material.opacity = f.isFlash
          ? Math.max(0.0, (1.0 - t) * (1.0 - t))
          : Math.max(0.0, (1.0 - t) * 0.95);
      }
    }

    // 4. Update smoke puffs
    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const s = this.smokePuffs[i];
      s.life += dt;
      updateFlipbook(s);
      const t = s.life / s.maxLife;
      if (t >= 1.0) {
        this.group.remove(s.sprite);
        s.sprite.material.dispose();
        this.smokePuffs.splice(i, 1);
      } else {
        if (s.mushroomCap && s.capRadialVel) {
          const climbEnd = s.capClimbEnd ?? 0.16;
          if (t < climbEnd) {
            s.vel.multiplyScalar(Math.exp(-dt * 0.5));
          } else {
            s.vel.y = Math.max(1.2, s.vel.y * Math.exp(-dt * 3.8));
            const radialDecay = Math.exp(-(t - climbEnd) * 2.4);
            s.vel.x = s.capRadialVel.x * radialDecay + 0.8 * t;
            s.vel.z = s.capRadialVel.z * radialDecay;
          }
          s.sprite.position.addScaledVector(s.vel, dt);
        } else {
          s.sprite.position.addScaledVector(s.vel, dt);
          s.vel.x += dt * 0.8; // Atmospheric wind drift
          if (s.isDust) {
            s.vel.multiplyScalar(Math.exp(-dt * 0.7));
            s.vel.y -= dt * 0.8; // Suspended dust slows and settles rather than rising like hot smoke.
          } else {
            s.vel.y = Math.max(1.5, s.vel.y - dt * 0.5);
          }
        }
        if (s.hotColor && s.coolColor) {
          s.sprite.material.color.lerpColors(s.hotColor, s.coolColor, Math.min(1, t * 1.8));
        }
        s.scale += s.growth * dt;
        s.sprite.scale.set(s.scale, s.scale, 1.0);
        s.sprite.material.opacity = Math.max(0.0, (1.0 - t * 0.9) * 0.75);
      }
    }

    // 5. Update debris & shrapnel with ballistic gravity
    for (let i = this.debrisParticles.length - 1; i >= 0; i--) {
      const d = this.debrisParticles[i];
      d.life += dt;
      const t = d.life / d.maxLife;
      if (t >= 1.0) {
        this.group.remove(d.sprite);
        d.sprite.material.dispose();
        this.debrisParticles.splice(i, 1);
      } else {
        // Gravity
        d.vel.y -= 9.8 * dt;
        d.sprite.position.addScaledVector(d.vel, dt);

        // Ground bounce collision
        const groundY = this.terrain ? this.terrain.getHeight(d.sprite.position.x, d.sprite.position.z) : 0.0;
        if (d.sprite.position.y < groundY + 0.2) {
          d.sprite.position.y = groundY + 0.2;
          d.vel.y = -d.vel.y * 0.35; // Bounce
          d.vel.x *= 0.65;
          d.vel.z *= 0.65;
        }

        d.sprite.material.opacity = Math.max(0.0, 1.0 - t);
      }
    }

    // 5b. Update comet-like flaming debris and shed flame/smoke tails
    for (let i = this.cometDebris.length - 1; i >= 0; i--) {
      const c = this.cometDebris[i];
      c.life += dt;
      const t = c.life / c.maxLife;
      if (t >= 1.0) {
        this.group.remove(c.sprite);
        c.sprite.material.dispose();
        this.cometDebris.splice(i, 1);
      } else {
        c.vel.y -= 9.81 * dt;
        c.vel.multiplyScalar(Math.exp(-0.22 * dt));
        c.sprite.position.addScaledVector(c.vel, dt);

        if (!c.isAir) {
          const groundY = this.terrain ? this.terrain.getHeight(c.sprite.position.x, c.sprite.position.z) : 0.0;
          if (c.sprite.position.y < groundY + 0.3) {
            c.sprite.position.y = groundY + 0.3;
            c.vel.y = -c.vel.y * 0.32;
            c.vel.x *= 0.68;
            c.vel.z *= 0.68;
          }
        }

        c.tailTimer += dt;
        while (c.tailTimer >= 0.028) {
          c.tailTimer -= 0.028;
          this.spawnCometTailParticle(c.sprite.position, c.vel, false, c.isAir, c.scale);
          if ((c.tailStep++ % 2) === 0) {
            this.spawnCometTailParticle(c.sprite.position, c.vel, true, c.isAir, c.scale);
          }
        }

        const fade = Math.max(0.0, 1.0 - t * t);
        c.sprite.scale.set(c.scale * (0.6 + 0.4 * fade), c.scale * (0.6 + 0.4 * fade), 1.0);
        c.sprite.material.opacity = fade;
      }
    }

    // 5c. Update comet tail flame and soot particles
    for (let i = this.cometTailParticles.length - 1; i >= 0; i--) {
      const p = this.cometTailParticles[i];
      p.life += dt;
      updateFlipbook(p);
      const t = p.life / p.maxLife;
      if (t >= 1.0) {
        this.group.remove(p.sprite);
        p.sprite.material.dispose();
        this.cometTailParticles.splice(i, 1);
      } else {
        p.sprite.position.addScaledVector(p.vel, dt);
        p.vel.multiplyScalar(Math.exp(-2.4 * dt));
        p.scale += p.growth * dt;
        p.sprite.scale.set(p.scale, p.scale, 1.0);
        if (!p.isSmoke) {
          // Cool incandescent yellow-orange -> deep red as the tail ages
          p.sprite.material.color.setRGB(1.0, Math.max(0.18, 0.72 * (1.0 - t)), Math.max(0.04, 0.27 * (1.0 - t * 1.4)));
        }
        p.sprite.material.opacity = Math.max(0.0, (1.0 - t) * (p.isSmoke ? 0.52 : 0.92));
      }
    }

    // 6. Update water plumes
    for (let i = this.waterPlumes.length - 1; i >= 0; i--) {
      const w = this.waterPlumes[i];
      w.life += dt;
      updateFlipbook(w);
      const t = w.life / w.maxLife;
      if (t >= 1.0) {
        this.group.remove(w.sprite);
        w.sprite.material.dispose();
        this.waterPlumes.splice(i, 1);
      } else {
        w.vel.y -= 9.81 * dt; // Ballistic spray falls back to the surface.
        w.sprite.position.addScaledVector(w.vel, dt);
        if (w.sprite.position.y < w.surfaceY) {
          w.sprite.position.y = w.surfaceY;
          w.vel.set(0, 0, 0);
          w.life = Math.max(w.life, w.maxLife - 0.3);
        }
        w.scale += w.growth * dt;
        w.sprite.scale.set(w.scale * 0.7, w.scale * (1 + Math.max(0, w.vel.y) * 0.07), 1.0);
        w.sprite.material.opacity = Math.max(0.0, (1.0 - t) * 0.9);
      }
    }

    // 7. Persistent wreckage smoke & water disturbance emission
    if (!this.persistentWreckages) this.persistentWreckages = [];
    if (!this.persistentWaterWreckages) this.persistentWaterWreckages = [];
    if (this.persistentWreckage && !this.persistentWreckages.includes(this.persistentWreckage)) {
      this.persistentWreckages.push(this.persistentWreckage);
    }
    for (let i = this.persistentWreckages.length - 1; i >= 0; i--) {
      const w = this.persistentWreckages[i];
      w.timer += dt;
      if (w.timer < w.duration) {
        if (w.fire) {
          this.updateWreckFire(w, dt);
          continue;
        }
        w.smokeInterval = (w.smokeInterval ?? 0.25) - dt;
        if (w.smokeInterval <= 0) {
          w.smokeInterval = 0.25;
          this.spawnWreckageSmoke(w.pos);
        }
      } else {
        this.persistentWreckages.splice(i, 1);
        if (this.persistentWreckage === w) {
          this.persistentWreckage = this.persistentWreckages.at(-1) ?? null;
        }
      }
    }
    for (let i = this.persistentWaterWreckages.length - 1; i >= 0; i--) {
      const w = this.persistentWaterWreckages[i];
      w.timer += dt;
      if (w.timer < w.duration) {
        w.foamInterval = (w.foamInterval ?? 0.35) - dt;
        if (w.foamInterval <= 0) {
          w.foamInterval = 0.35;
          this.spawnWaterFoam(w.pos);
        }
      } else {
        this.persistentWaterWreckages.splice(i, 1);
      }
    }
  }

  spawnWaterFoam(pos) {
    if (this.waterPlumes.length >= 90) return;
    this.ensureTextures();
    const spriteMat = createFlipbookMaterial(this.waterTexture, {
      transparent: true,
      opacity: 0.8,
      blending: THREE.NormalBlending,
      depthWrite: false
    });

    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.copy(pos).add(new THREE.Vector3(
      (Math.random() - 0.5) * 8.0,
      0.15,
      (Math.random() - 0.5) * 8.0
    ));

    const baseScale = 2.0 + Math.random() * 3.0;
    sprite.scale.set(baseScale, baseScale, 1.0);

    this.group.add(sprite);
    this.waterPlumes.push({
      sprite,
      vel: new THREE.Vector3((Math.random() - 0.5) * 0.4, 0.04, (Math.random() - 0.5) * 0.4),
      scale: baseScale,
      growth: 0.8,
      surfaceY: pos.y,
      life: 0.0,
      maxLife: 3.5
    });
  }

  /** One step of a burning wreck: flames and dark smoke, dying down at the end. */
  updateWreckFire(w, dt) {
    if (w.anchor) {
      if (w.anchor.parent) w.pos.copy(w.anchor.position);
      else w.anchor = null;
    }
    const strength = THREE.MathUtils.clamp((w.duration - w.timer) / WRECK_FIRE_FADE, 0, 1);
    w.flameInterval -= dt;
    if (w.flameInterval <= 0) {
      // Fewer flames as the fire dies down; the last of it only smoulders.
      w.flameInterval = WRECK_FLAME_INTERVAL / Math.max(0.25, strength);
      if (strength > 0.1) this.spawnWreckageFlame(w.pos, strength, w.size);
    }
    w.smokeInterval -= dt;
    if (w.smokeInterval <= 0) {
      w.smokeInterval = WRECK_FIRE_SMOKE_INTERVAL / Math.max(0.3, strength);
      this.spawnWreckageSmoke(w.pos, { color: WRECK_FIRE_SMOKE, scale: (0.8 + 0.6 * strength) * Math.sqrt(w.size), rise: 1.3, life: 7 });
    }
  }

  spawnWreckageFlame(pos, strength = 1, size = 1) {
    if (this.fireballs.length >= 60) return;
    this.ensureTextures();
    const sprite = new THREE.Sprite(createFlipbookMaterial(this.fireTexture, {
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    }));
    sprite.position.copy(pos).add(new THREE.Vector3(
      (Math.random() - 0.5) * 5.0 * size,
      0.5 + Math.random() * 1.5 * size,
      (Math.random() - 0.5) * 5.0 * size
    ));
    const scale = (2.5 + Math.random() * 2.5) * (0.6 + 0.4 * strength) * size;
    sprite.scale.set(scale, scale, 1.0);
    this.group.add(sprite);
    this.fireballs.push({
      sprite,
      vel: new THREE.Vector3((Math.random() - 0.5) * 1.0, 3.0 + Math.random() * 3.0, (Math.random() - 0.5) * 1.0),
      scale,
      growth: 1.5 + Math.random() * 1.5,
      life: 0.0,
      maxLife: 0.7 + Math.random() * 0.5,
      isWater: false
    });
  }

  spawnWreckageSmoke(pos, { color = null, scale = 1, rise = 1, life = 4.5 } = {}) {
    if (this.smokePuffs.length >= 120) return; // Particle budget cap
    this.ensureTextures();
    const spriteMat = createFlipbookMaterial(this.smokeTexture, {
      transparent: true,
      opacity: 0.75,
      ...(color === null ? {} : { color }),
      depthWrite: false
    });

    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.copy(pos).add(new THREE.Vector3(
      (Math.random() - 0.5) * 3.5,
      1.5,
      (Math.random() - 0.5) * 3.5
    ));

    const vel = new THREE.Vector3(
      (Math.random() - 0.5) * 2.0 + 1.2, // Wind drift
      (3.0 + Math.random() * 4.0) * rise,
      (Math.random() - 0.5) * 2.0
    );

    const baseScale = (4.0 + Math.random() * 4.0) * scale;
    sprite.scale.set(baseScale, baseScale, 1.0);

    this.group.add(sprite);
    this.smokePuffs.push({
      sprite,
      vel,
      scale: baseScale,
      growth: 3.5,
      life: 0.0,
      maxLife: life
    });
  }

  /**
   * Resets and clears all explosion particles and wreckage
   */
  dispose() {
    this.clear();
    this.disposeShaderWarmup();
    for (const texture of [this.fireTexture, this.smokeTexture, this.waterTexture, this.dustTexture, this.sparkTexture, this.markTexture]) texture?.dispose?.();
    this.markGeometry?.dispose();
    this.markGeometry = null;
    this.scene.remove(this.group);
  }

  disposeShaderWarmup() {
    if (!this.shaderWarmupRoot) return;
    this.shaderWarmupRoot.traverse(node => {
      if (node.isMesh) node.geometry?.dispose();
      if (!node.isMesh && !node.isSprite) return;
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) material?.dispose?.();
    });
    this.shaderWarmupRoot = null;
  }

  /**
   * Removes every particle, flash and mark. Wreck smoke, fire and foam go too,
   * except, with `keepRemote`, those of remote aircraft (#1383): a remote
   * wreck smokes on for its 30 s through the local pilot's reset.
   */
  clear({ keepRemote = false } = {}) {
    for (const f of this.fireballs) {
      this.group.remove(f.sprite);
      f.sprite.material.dispose();
    }
    this.fireballs = [];

    for (const s of this.smokePuffs) {
      this.group.remove(s.sprite);
      s.sprite.material.dispose();
    }
    this.smokePuffs = [];

    for (const d of this.debrisParticles) {
      this.group.remove(d.sprite);
      d.sprite.material.dispose();
    }
    this.debrisParticles = [];

    for (const c of this.cometDebris) {
      this.group.remove(c.sprite);
      c.sprite.material.dispose();
    }
    this.cometDebris = [];

    for (const p of this.cometTailParticles) {
      this.group.remove(p.sprite);
      p.sprite.material.dispose();
    }
    this.cometTailParticles = [];

    for (const w of this.waterPlumes) {
      this.group.remove(w.sprite);
      w.sprite.material.dispose();
    }
    this.waterPlumes = [];

    for (const sw of this.shockwaves) {
      this.group.remove(sw.mesh);
      sw.mesh.geometry.dispose();
      sw.mesh.material.dispose();
    }
    this.shockwaves = [];

    for (const f of this.contactFlashes) {
      this.group.remove(f.sprite);
      f.sprite.material.dispose();
    }
    this.contactFlashes = [];
    while (this.impactMarks.length) this.removeImpactMark(0);

    for (const item of this.lightPool) {
      item.light.intensity = 0;
      item.life = item.maxLife;
    }

    const kept = w => keepRemote && w.remote === true;
    this.persistentWreckages = (this.persistentWreckages ?? []).filter(kept);
    this.persistentWaterWreckages = (this.persistentWaterWreckages ?? []).filter(kept);
    this.persistentWreckage = this.persistentWreckages.at(-1) ?? null;
  }
}
