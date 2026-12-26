import * as THREE from 'three';
import { BanditAircraftView } from './BanditAircraftView.js';
import { createMissileMesh, preloadMissileModels } from './missileGeometry.js';
import { ZONE_LOCAL_CENTERS } from '../physics/combatDamage.js';
import { catmullRom } from '../replay/TrackSampler.js';
import { AircraftBreakup } from '../effects/AircraftBreakup.js';
import { loadBombModel } from './bombModel.js';

const FORWARD = new THREE.Vector3(0, 0, -1);
const UP = new THREE.Vector3(0, 1, 0);
const scratchDirection = new THREE.Vector3();
const scratchOffset = new THREE.Vector3();
const scratchQuat = new THREE.Quaternion();
const scratchEmitPos = new THREE.Vector3();
const scratchVelocity = new THREE.Vector3();
const scratchFrom = new THREE.Vector3();
const scratchTo = new THREE.Vector3();
const scratchInterpPos = new THREE.Vector3();

// A destroyed bandit keeps flying as a burning wreck instead of blinking out.
// Its launch velocity is the airframe's measured frame-to-frame motion, so the
// fall continues the last visible trajectory; these are presentation values.
const WRECK_GRAVITY_MPS2 = 9.81;
const WRECK_DRAG_TIME_S = 8;
const WRECK_SPIN_RAD_PER_S = 2.6;
const WRECK_MAX_AGE_S = 20;
const WRECK_GROUND_CLEARANCE_M = 2;
let smokeTexture = null;
let billowySmokeTexture = null;
let flareTexture = null;

function mostDamagedZone(damageZones) {
  if (!damageZones) return null;
  let bestZone = null;
  let bestValue = 0;
  for (const [zone, value] of Object.entries(damageZones)) {
    if (value > bestValue && ZONE_LOCAL_CENTERS[zone]) {
      bestValue = value;
      bestZone = zone;
    }
  }
  return bestZone;
}

function hashStringSeed(str) {
  let h = 2166136261;
  const s = String(str ?? '0');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

/**
 * Derive per-aircraft, per-frame smoke emission parameters from damage state
 * so damaged aircraft do not all emit identical uniform grey trails.
 */
export function damageSmokeProfile(target, elapsedSec = 0) {
  const seed = hashStringSeed(target.id ?? target.callsign);
  const dmg = Math.max(0, Math.min(1, target.damage ?? 0));
  const engineDmg = target.localizedDamage?.zones?.engine ?? target.damageZones?.engine ?? 0;
  const fuselageDmg = target.localizedDamage?.zones?.fuselage ?? target.damageZones?.fuselage ?? 0;
  const onFire = Boolean(
    target.localizedDamage
      ? target.localizedDamage.burning
      : dmg > 0.55 || engineDmg > 0.45 || fuselageDmg > 0.55,
  );
  const pulse = 0.72 + 0.28 * Math.sin(elapsedSec * (3.0 + seed * 2.4) + seed * 12.56);

  if (onFire) {
    return {
      onFire: true,
      r: 0.16 + seed * 0.05,
      g: 0.15 + seed * 0.04,
      b: 0.15 + seed * 0.04,
      alpha: Math.min(0.74, (0.52 + dmg * 0.2) * (0.84 + 0.16 * pulse)),
      sizeScale: 1.05 + dmg * 0.45,
      spread: 5.2 + seed * 1.2,
      life: 4.4 + seed * 1.1,
      spacing: 2.4,
      turbulence: 2.9,
      buoyancy: 3.1,
    };
  }
  if (engineDmg > 0.3 || dmg > 0.35) {
    return {
      onFire: false,
      r: 0.24 + seed * 0.06,
      g: 0.23 + seed * 0.05,
      b: 0.22 + seed * 0.05,
      alpha: Math.min(0.62, (0.38 + dmg * 0.24) * pulse),
      sizeScale: 0.85 + dmg * 0.45,
      spread: 4.5 + seed * 1.1,
      life: 3.5 + seed * 1.0,
      spacing: 2.8,
      turbulence: 2.4,
      buoyancy: 2.4,
    };
  }
  return {
    onFire: false,
    r: 0.72 + seed * 0.08,
    g: 0.75 + seed * 0.07,
    b: 0.79 + seed * 0.06,
    alpha: Math.min(0.40, (0.20 + dmg * 0.35) * pulse),
    sizeScale: 0.58 + dmg * 0.4,
    spread: 3.4 + seed * 0.8,
    life: 2.3 + seed * 0.7,
    spacing: 3.4,
    turbulence: 1.8,
    buoyancy: 1.5,
  };
}

function zoneEmitWorldPosition(target, zone, out) {
  const local = zone ? ZONE_LOCAL_CENTERS[zone] : null;
  if (!local) return out.copy(target.position);
  scratchOffset.set(local.x, local.y, local.z);
  if (target.quaternion) {
    scratchOffset.applyQuaternion(target.quaternion);
  } else if (target.velocity?.lengthSq() > 1) {
    scratchDirection.copy(target.velocity).normalize();
    scratchQuat.setFromUnitVectors(FORWARD, scratchDirection);
    scratchOffset.applyQuaternion(scratchQuat);
  }
  return out.copy(target.position).add(scratchOffset);
}

/** Soft circular puff: PointsMaterial without a map renders hard squares. */
function smokeMap() {
  if (smokeTexture || typeof document === 'undefined') return smokeTexture;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
  gradient.addColorStop(0, 'rgba(255,255,255,0.96)');
  gradient.addColorStop(0.35, 'rgba(242,244,248,0.72)');
  gradient.addColorStop(0.7, 'rgba(225,228,235,0.26)');
  gradient.addColorStop(1, 'rgba(210,215,220,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  smokeTexture = new THREE.CanvasTexture(canvas);
  smokeTexture.needsUpdate = true;
  return smokeTexture;
}

/** Multi-lobe organic puff texture for spreading aircraft damage smoke. */
function billowySmokeMap() {
  if (billowySmokeTexture || typeof document === 'undefined') return billowySmokeTexture;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const lobes = [
    [64, 64, 46, 0.52],
    [48, 52, 34, 0.44],
    [82, 54, 32, 0.40],
    [54, 80, 34, 0.42],
    [78, 78, 30, 0.36],
    [64, 42, 28, 0.34],
    [40, 68, 26, 0.32],
  ];
  for (const [cx, cy, r, peak] of lobes) {
    const grad = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
    grad.addColorStop(0, `rgba(255,255,255,${peak})`);
    grad.addColorStop(0.45, `rgba(242,244,248,${(peak * 0.55).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(220,224,230,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  billowySmokeTexture = new THREE.CanvasTexture(canvas);
  billowySmokeTexture.needsUpdate = true;
  return billowySmokeTexture;
}

/** Warm additive glow sprite map for ejected IR flares. */
function flareMap() {
  if (flareTexture || typeof document === 'undefined') return flareTexture;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
  gradient.addColorStop(0, 'rgba(255,255,245,1)');
  gradient.addColorStop(0.25, 'rgba(255,195,90,0.92)');
  gradient.addColorStop(0.6, 'rgba(255,110,20,0.38)');
  gradient.addColorStop(1, 'rgba(255,80,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  flareTexture = new THREE.CanvasTexture(canvas);
  flareTexture.needsUpdate = true;
  return flareTexture;
}

function createChaffCloudPoints() {
  const count = 14;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const radius = 0.6 + (i % 3) * 0.45;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = ((i % 5) - 2) * 0.25;
    positions[i * 3 + 2] = Math.sin(angle) * radius;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: 0xd8e0ea,
    map: smokeMap(),
    size: 2.8,
    transparent: true,
    opacity: 0.65,
    alphaTest: 0.02,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.name = 'ChaffCloud';
  return points;
}

/** Materials are shared; only the per-model geometry is owned by a view. */
function disposeGeometry(object) {
  object.traverse(node => {
    if (!node.isMesh) return;
    for (let parent = node; parent; parent = parent.parent) {
      if (parent.userData?.sharedBombTemplate) return;
    }
    node.geometry?.dispose();
  });
}

const scratchTrailCenter = new THREE.Vector3();

const scratchSmokeColor = new THREE.Color();

/** Bounded smoke/fire trail behind damaged aircraft, flares, and falling wrecks. */
export class SmokeTrail {
  constructor(scene, {
    max = 160,
    size = 3.2,
    color = 0x52555a,
    opacity = 0.5,
    spacing = 2.6,
    life = 4.2,
    spread = 4.8,
    blending = THREE.NormalBlending,
    buoyancy = 2.4,
    turbulence = 2.2,
  } = {}) {
    this.max = max;
    this.size = size;
    this.opacity = opacity;
    this.spacing = spacing;
    this.life = life;
    this.spread = spread;
    this.buoyancy = buoyancy;
    this.turbulence = turbulence;
    this.defaultColor = scratchSmokeColor.set(color).clone();

    this.positions = new Float32Array(this.max * 3);
    this.colors = new Float32Array(this.max * 4);
    this.ages = new Float32Array(this.max);
    this.lifetimes = new Float32Array(this.max);
    this.initialAlphas = new Float32Array(this.max);
    this.ageFracs = new Float32Array(this.max);
    this.sizeScales = new Float32Array(this.max);
    this.spreads = new Float32Array(this.max);
    this.velocities = new Float32Array(this.max * 3);
    this.seeds = new Float32Array(this.max);

    this.geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', posAttr);

    const colAttr = new THREE.BufferAttribute(this.colors, 4);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('color', colAttr);

    const addDynamicAttr = (name, array, itemSize) => {
      const attr = new THREE.BufferAttribute(array, itemSize);
      attr.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(name, attr);
    };
    addDynamicAttr('aAgeFrac', this.ageFracs, 1);
    addDynamicAttr('aLife', this.lifetimes, 1);
    addDynamicAttr('aSizeScale', this.sizeScales, 1);
    addDynamicAttr('aSpread', this.spreads, 1);
    addDynamicAttr('aVelocity', this.velocities, 3);
    addDynamicAttr('aSeed', this.seeds, 1);

    this.geometry.setDrawRange(0, 0);
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
    this.material = new THREE.PointsMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: billowySmokeMap() ?? smokeMap(),
      size,
      transparent: true,
      opacity: 1.0,
      alphaTest: 0.01,
      blending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          'void main() {',
          [
            'attribute float aAgeFrac;',
            'attribute float aLife;',
            'attribute float aSizeScale;',
            'attribute float aSpread;',
            'attribute vec3 aVelocity;',
            'attribute float aSeed;',
            'varying float vSeed;',
            'varying float vLifeFrac;',
            'varying float vDistFade;',
            'void main() {',
          ].join('\n'),
        )
        .replace(
          '#include <begin_vertex>',
          [
            '#include <begin_vertex>',
            'float lifeFrac = clamp(aAgeFrac, 0.0, 1.0);',
            'float ageSec = lifeFrac * aLife;',
            'vSeed = aSeed;',
            'vLifeFrac = lifeFrac;',
            'transformed += aVelocity * ageSec;',
            'float swirl = lifeFrac * aSpread * 0.42;',
            'transformed.x += sin(ageSec * 2.1 + aSeed * 6.2831853) * swirl;',
            'transformed.z += cos(ageSec * 1.7 + aSeed * 6.2831853) * swirl;',
          ].join('\n'),
        )
        .replace(
          'gl_PointSize = size;',
          [
            'float spreadScale = mix(1.0, max(1.0, aSpread), pow(lifeFrac, 0.68));',
            'gl_PointSize = size * max(0.25, aSizeScale) * spreadScale;',
            'vDistFade = mix(0.32, 1.0, smoothstep(4800.0, 1400.0, -mvPosition.z));',
          ].join('\n'),
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          'void main() {',
          [
            'varying float vSeed;',
            'varying float vLifeFrac;',
            'varying float vDistFade;',
            'void main() {',
          ].join('\n'),
        )
        .replace(
          '#include <map_particle_fragment>',
          [
            '#if defined( USE_MAP )',
            '  vec2 centered = vec2(gl_PointCoord.x - 0.5, 0.5 - gl_PointCoord.y);',
            '  float angle = vSeed * 6.2831853 + vLifeFrac * (vSeed - 0.5) * 2.4;',
            '  float ca = cos(angle);',
            '  float sa = sin(angle);',
            '  vec2 rotUv = vec2(centered.x * ca - centered.y * sa, centered.x * sa + centered.y * ca) + 0.5;',
            '  vec2 uv = ( uvTransform * vec3( rotUv, 1.0 ) ).xy;',
            '  diffuseColor *= texture2D( map, uv );',
            '#endif',
            'diffuseColor.a *= vDistFade;',
          ].join('\n'),
        );
    };
    this.material.customProgramCacheKey = () => 'missile-smoke-plume-v1';
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.name = 'SmokeTrail';
    scene.add(this.points);
    this.scene = scene;
    this.count = 0;
    this.fade = 0;
    this.done = false;
    this.lastPosition = null;
  }

  emit(position, opts = null) {
    let index;
    if (this.count < this.max) {
      index = this.count;
      this.count++;
    } else {
      this.positions.copyWithin(0, 3);
      this.colors.copyWithin(0, 4);
      this.ages.copyWithin(0, 1);
      this.lifetimes.copyWithin(0, 1);
      this.initialAlphas.copyWithin(0, 1);
      this.ageFracs.copyWithin(0, 1);
      this.sizeScales.copyWithin(0, 1);
      this.spreads.copyWithin(0, 1);
      this.velocities.copyWithin(0, 3);
      this.seeds.copyWithin(0, 1);
      index = this.max - 1;
    }

    const jitter = opts?.jitter ?? 0.35;
    const posOffset = index * 3;
    this.positions[posOffset] = position.x + (Math.random() - 0.5) * jitter;
    this.positions[posOffset + 1] = position.y + (Math.random() - 0.5) * jitter;
    this.positions[posOffset + 2] = position.z + (Math.random() - 0.5) * jitter;

    const r = opts?.r ?? this.defaultColor.r;
    const g = opts?.g ?? this.defaultColor.g;
    const b = opts?.b ?? this.defaultColor.b;
    const alpha = opts?.alpha ?? this.opacity;
    const colOffset = index * 4;
    this.colors[colOffset] = r;
    this.colors[colOffset + 1] = g;
    this.colors[colOffset + 2] = b;
    this.colors[colOffset + 3] = alpha;

    const lifeJitter = 0.82 + Math.random() * 0.36;
    const sizeJitter = 0.85 + Math.random() * 0.32;
    this.ages[index] = 0;
    this.lifetimes[index] = Math.max(0.15, (opts?.life ?? this.life) * lifeJitter);
    this.initialAlphas[index] = alpha;
    this.ageFracs[index] = 0;
    this.sizeScales[index] = (opts?.sizeScale ?? 1.0) * sizeJitter;
    this.spreads[index] = opts?.spread ?? this.spread;
    this.seeds[index] = Math.random();

    const turb = opts?.turbulence ?? this.turbulence;
    const buoy = opts?.buoyancy ?? this.buoyancy;
    this.velocities[posOffset] = (opts?.vx ?? 0) + (Math.random() - 0.5) * turb * 2;
    this.velocities[posOffset + 1] = (opts?.vy ?? buoy) + (Math.random() - 0.35) * turb;
    this.velocities[posOffset + 2] = (opts?.vz ?? 0) + (Math.random() - 0.5) * turb * 2;

    this._syncBuffers();
  }

  _syncBuffers() {
    if (this.count > 0) {
      const middle = (this.count - 1) / 2;
      this.geometry.boundingSphere.center.fromArray(this.positions, Math.floor(middle) * 3);
      if (this.count % 2 === 0) {
        this.geometry.boundingSphere.center.lerp(
          scratchTrailCenter.fromArray(this.positions, Math.ceil(middle) * 3), 0.5,
        );
      }
    }
    this.geometry.setDrawRange(0, this.count);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    this.geometry.attributes.aAgeFrac.needsUpdate = true;
    this.geometry.attributes.aLife.needsUpdate = true;
    this.geometry.attributes.aSizeScale.needsUpdate = true;
    this.geometry.attributes.aSpread.needsUpdate = true;
    this.geometry.attributes.aVelocity.needsUpdate = true;
    this.geometry.attributes.aSeed.needsUpdate = true;
  }

  update(dt, position, emitting, emitOpts = null) {
    if (dt > 0 && this.count > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.count; i++) {
        this.ages[i] += dt;
        const life = this.lifetimes[i] || this.life;
        if (this.ages[i] < life) {
          const t = this.ages[i] / life;
          // Smooth fade-in over first 6% of life, then gradual exponential fade-out.
          const fadeIn = Math.min(1, t / 0.06);
          const fadeOut = Math.pow(Math.max(0, 1 - t), 1.55);
          this.colors[i * 4 + 3] = this.initialAlphas[i] * fadeIn * fadeOut;
          this.ageFracs[i] = t;

          if (writeIdx !== i) {
            this.positions[writeIdx * 3] = this.positions[i * 3];
            this.positions[writeIdx * 3 + 1] = this.positions[i * 3 + 1];
            this.positions[writeIdx * 3 + 2] = this.positions[i * 3 + 2];

            this.colors[writeIdx * 4] = this.colors[i * 4];
            this.colors[writeIdx * 4 + 1] = this.colors[i * 4 + 1];
            this.colors[writeIdx * 4 + 2] = this.colors[i * 4 + 2];
            this.colors[writeIdx * 4 + 3] = this.colors[i * 4 + 3];

            this.ages[writeIdx] = this.ages[i];
            this.lifetimes[writeIdx] = this.lifetimes[i];
            this.initialAlphas[writeIdx] = this.initialAlphas[i];
            this.ageFracs[writeIdx] = this.ageFracs[i];
            this.sizeScales[writeIdx] = this.sizeScales[i];
            this.spreads[writeIdx] = this.spreads[i];
            this.seeds[writeIdx] = this.seeds[i];

            this.velocities[writeIdx * 3] = this.velocities[i * 3];
            this.velocities[writeIdx * 3 + 1] = this.velocities[i * 3 + 1];
            this.velocities[writeIdx * 3 + 2] = this.velocities[i * 3 + 2];
          }
          writeIdx++;
        }
      }
      this.count = writeIdx;
    }

    const spacing = emitOpts?.spacing ?? this.spacing;
    if (emitting && position) {
      this.fade = 0;
      this.done = false;
      if (!this.lastPosition) {
        this.lastPosition = position.clone();
        this.emit(position, emitOpts);
      } else {
        const dist = position.distanceTo(this.lastPosition);
        if (dist > 250) {
          this.lastPosition.copy(position);
          this.emit(position, emitOpts);
        } else if (dist >= spacing) {
          const steps = Math.min(32, Math.floor(dist / spacing));
          for (let i = 1; i <= steps; i++) {
            scratchInterpPos.lerpVectors(this.lastPosition, position, i / steps);
            this.emit(scratchInterpPos, emitOpts);
          }
          this.lastPosition.copy(position);
        }
      }
    } else {
      this.lastPosition = null;
      this.fade += dt;
      if (this.count === 0) this.done = true;
    }

    this._syncBuffers();
  }

  dispose() {
    this.scene.remove(this.points);
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Dense, long-lingering smoke plume behind an air-to-air missile.
 * Emits continuous overlapping particles along the flight trajectory without
 * discrete gaps or stuttering, and preserves the full smoke column for 26+ seconds
 * so the entire launch-to-target arc remains visible across the sky.
 */
export class MissileSmokeTrail {
  constructor(scene, {
    max = 7200,
    size = 7.5,
    opacity = 0.90,
    lifetime = 26.0,
    spacing = 3.0,
  } = {}) {
    this.scene = scene;
    this.max = max;
    this.size = size;
    this.baseOpacity = opacity;
    this.lifetime = lifetime;
    this.spacing = spacing;

    this.positions = new Float32Array(this.max * 3);
    this.colors = new Float32Array(this.max * 4); // [r, g, b, alpha]
    this.ages = new Float32Array(this.max);
    this.lifetimes = new Float32Array(this.max);
    this.initialAlphas = new Float32Array(this.max);

    this.geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', posAttr);

    const colAttr = new THREE.BufferAttribute(this.colors, 4);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('color', colAttr);

    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.PointsMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: smokeMap(),
      size,
      transparent: true,
      opacity: 1.0,
      alphaTest: 0.015,
      depthWrite: false,
      sizeAttenuation: true,
    });

    this.material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        'gl_PointSize = size;',
        'gl_PointSize = size * (0.35 + (1.0 - vColor.a) * 1.8);',
      );
    };

    this.material.customProgramCacheKey = () => 'missile-smoke-trail-v1';
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.name = 'MissileSmokeTrail';
    scene.add(this.points);

    this.count = 0;
    this.lastPosition = null;
    this.done = false;
  }

  emit(pos, { r = 0.96, g = 0.96, b = 0.97, alpha = 0.90, lifetime = this.lifetime } = {}) {
    let index;
    if (this.count < this.max) {
      index = this.count;
      this.count++;
    } else {
      this.positions.copyWithin(0, 3);
      this.colors.copyWithin(0, 4);
      this.ages.copyWithin(0, 1);
      this.lifetimes.copyWithin(0, 1);
      this.initialAlphas.copyWithin(0, 1);
      index = this.max - 1;
    }

    const posOffset = index * 3;
    this.positions[posOffset] = pos.x;
    this.positions[posOffset + 1] = pos.y;
    this.positions[posOffset + 2] = pos.z;

    const colOffset = index * 4;
    this.colors[colOffset] = r;
    this.colors[colOffset + 1] = g;
    this.colors[colOffset + 2] = b;
    this.colors[colOffset + 3] = alpha;

    this.ages[index] = 0;
    this.lifetimes[index] = lifetime;
    this.initialAlphas[index] = alpha;
  }

  update(dt, position, emitting, isPowered = true) {
    if (dt > 0 && this.count > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.count; i++) {
        this.ages[i] += dt;
        const life = this.lifetimes[i] || this.lifetime;
        if (this.ages[i] < life) {
          const progress = this.ages[i] / life;
          const fade = Math.max(0, 1.0 - progress * progress);
          const initialA = this.initialAlphas[i];
          this.colors[i * 4 + 3] = initialA * fade;

          if (writeIdx !== i) {
            this.positions[writeIdx * 3] = this.positions[i * 3];
            this.positions[writeIdx * 3 + 1] = this.positions[i * 3 + 1];
            this.positions[writeIdx * 3 + 2] = this.positions[i * 3 + 2];

            this.colors[writeIdx * 4] = this.colors[i * 4];
            this.colors[writeIdx * 4 + 1] = this.colors[i * 4 + 1];
            this.colors[writeIdx * 4 + 2] = this.colors[i * 4 + 2];
            this.colors[writeIdx * 4 + 3] = this.colors[i * 4 + 3];

            this.ages[writeIdx] = this.ages[i];
            this.lifetimes[writeIdx] = this.lifetimes[i];
            this.initialAlphas[writeIdx] = this.initialAlphas[i];
          }
          writeIdx++;
        }
      }
      this.count = writeIdx;
    }

    if (emitting && position) {
      const initialAlpha = isPowered ? 0.92 : 0.62;
      const initialLife = isPowered ? this.lifetime : this.lifetime * 0.85;

      if (!this.lastPosition) {
        this.lastPosition = position.clone();
        this.emit(position, { alpha: initialAlpha, lifetime: initialLife });
      } else {
        const dist = position.distanceTo(this.lastPosition);
        if (dist > 500) {
          this.lastPosition.copy(position);
          this.emit(position, { alpha: initialAlpha, lifetime: initialLife });
        } else if (dist >= this.spacing) {
          const steps = Math.min(120, Math.floor(dist / this.spacing));
          for (let i = 1; i <= steps; i++) {
            const alpha = i / steps;
            scratchInterpPos.lerpVectors(this.lastPosition, position, alpha);
            scratchInterpPos.x += (Math.random() - 0.5) * 0.25;
            scratchInterpPos.y += (Math.random() - 0.5) * 0.25;
            scratchInterpPos.z += (Math.random() - 0.5) * 0.25;
            this.emit(scratchInterpPos, { alpha: initialAlpha, lifetime: initialLife });
          }
          this.lastPosition.copy(position);
        }
      }
    } else {
      this.lastPosition = null;
    }

    if (!emitting && this.count === 0) {
      this.done = true;
    }

    this.geometry.setDrawRange(0, this.count);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
  }

  prepopulateFromSamples(samples, currentTime) {
    if (!samples || samples.length < 1) return;
    this.count = 0;
    this.lastPosition = null;

    if (samples.length === 1) {
      const s = samples[0];
      if (s.timeSec <= currentTime + 1e-4) {
        const age = Math.max(0, currentTime - s.timeSec);
        const isPowered = s.powered !== false;
        const particleLife = isPowered ? this.lifetime : this.lifetime * 0.85;
        if (age < particleLife) {
          const progress = Math.min(1.0, age / particleLife);
          const alpha = (isPowered ? 0.92 : 0.62) * Math.max(0, 1.0 - progress * progress);
          scratchInterpPos.set(s.x, s.y, s.z);
          this.emit(scratchInterpPos, { alpha, lifetime: particleLife });
          this.ages[this.count - 1] = age;
          this.initialAlphas[this.count - 1] = isPowered ? 0.92 : 0.62;
          this.lastPosition = scratchInterpPos.clone();
        }
      }
      this.geometry.setDrawRange(0, this.count);
      this.geometry.attributes.position.needsUpdate = true;
      this.geometry.attributes.color.needsUpdate = true;
      return;
    }

    const minTime = currentTime - this.lifetime;

    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];

      if (a.timeSec > currentTime + 1e-4) break;
      if (b.timeSec < minTime - 1e-4) continue;

      const p0 = i > 0 ? samples[i - 1] : { x: 2 * a.x - b.x, y: 2 * a.y - b.y, z: 2 * a.z - b.z };
      const p1 = a;
      const p2 = b;
      const p3 = (i + 2 < samples.length) ? samples[i + 2] : { x: 2 * b.x - a.x, y: 2 * b.y - a.y, z: 2 * b.z - a.z };

      scratchFrom.set(a.x, a.y, a.z);
      scratchTo.set(b.x, b.y, b.z);
      const dist = scratchFrom.distanceTo(scratchTo);
      const remainingCapacity = Math.max(0, this.max - this.count);
      if (remainingCapacity <= 0) break;
      const steps = Math.min(remainingCapacity, Math.max(1, Math.floor(dist / this.spacing)));
      const isPoweredA = a.powered !== false;
      const isPoweredB = b.powered !== false;
      const spansCurrentTime = b.timeSec > currentTime + 1e-4;

      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const sampleTime = a.timeSec + t * (b.timeSec - a.timeSec);
        if (sampleTime > currentTime + 1e-4) break;

        const age = Math.max(0, currentTime - sampleTime);
        const isPowered = isPoweredA;
        const particleLife = isPowered ? this.lifetime : this.lifetime * 0.85;
        const segAlpha = isPowered ? 0.92 : 0.62;

        if (age < particleLife) {
          scratchInterpPos.set(
            catmullRom(p0.x, p1.x, p2.x, p3.x, t),
            catmullRom(p0.y, p1.y, p2.y, p3.y, t),
            catmullRom(p0.z, p1.z, p2.z, p3.z, t),
          );
          const progress = Math.min(1.0, age / particleLife);
          const alpha = segAlpha * Math.max(0, 1.0 - progress * progress);
          this.emit(scratchInterpPos, { alpha, lifetime: particleLife });
          this.ages[this.count - 1] = age;
          this.initialAlphas[this.count - 1] = segAlpha;
          this.lastPosition = scratchInterpPos.clone();
        }
      }

      if (spansCurrentTime && b.timeSec > a.timeSec) {
        const tCurr = Math.max(0, Math.min(1, (currentTime - a.timeSec) / (b.timeSec - a.timeSec)));
        scratchInterpPos.set(
          catmullRom(p0.x, p1.x, p2.x, p3.x, tCurr),
          catmullRom(p0.y, p1.y, p2.y, p3.y, tCurr),
          catmullRom(p0.z, p1.z, p2.z, p3.z, tCurr),
        );
        const isPowered = isPoweredA;
        const particleLife = isPowered ? this.lifetime : this.lifetime * 0.85;
        const segAlpha = isPowered ? 0.92 : 0.62;
        this.emit(scratchInterpPos, { alpha: segAlpha, lifetime: particleLife });
        this.ages[this.count - 1] = 0;
        this.initialAlphas[this.count - 1] = segAlpha;
        this.lastPosition = scratchInterpPos.clone();
      } else if (!spansCurrentTime) {
        this.lastPosition = scratchTo.clone();
      }
    }

    this.geometry.setDrawRange(0, this.count);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
  }
  dispose() {
    this.scene.remove(this.points);
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Scene-side mirror of the pure combat state: bandit airframes, released
 * missiles, smoke trails and explosion handoff. No gameplay state lives here.
 */
export class MissileCombatView {
  /**
   * @param {object} [options]
   * @param {(x:number, z:number)=>number} [options.terrainHeight] ground under the
   *   wreck; a wreck ends on impact, and without it the wreck ends at sea level.
   */
  constructor(scene, system, {
    terrainHeight = null,
    explosionSystem = null,
    audio = null,
    camera = null,
    waterLevel = null,
    createBreakup = s => new AircraftBreakup(s),
    resolveAircraftDescriptor = null,
    resolveBombDescriptor = null,
  } = {}) {
    this.scene = scene;
    this.system = system;
    this.terrainHeight = terrainHeight;
    this.explosionSystem = explosionSystem;
    this.audio = audio;
    this.camera = camera;
    this.waterLevel = waterLevel;
    this.createBreakup = createBreakup;
    this.resolveAircraftDescriptor = resolveAircraftDescriptor;
    this.resolveBombDescriptor = resolveBombDescriptor;
    this.bombTemplates = new Map();
    this.targetViews = new Map();
    this.missileViews = new Map();
    this.bombViews = new Map();
    this.flareViews = new Map();
    this.chaffViews = new Map();
    this.detachedWrecks = [];
    this.trails = [];
    this._missileModelsPreloaded = false;
    this._elapsedSec = 0;
  }

  sync(dt) {
    if (dt > 0) this._elapsedSec += dt;
    this._syncBombs(this.system.bombs ?? []);
    if (!this._missileModelsPreloaded && typeof window !== 'undefined'
      && ((this.system.missiles?.length ?? 0) > 0 || (this.system.targets?.length ?? 0) > 0)) {
      this._missileModelsPreloaded = true;
      preloadMissileModels();
    }
    const liveTargets = new Set();
    for (const target of this.system.targets) {
      liveTargets.add(target.id);
      let view = this.targetViews.get(target.id);
      if (!view) {
        const aircraft = new BanditAircraftView(target.callsign, {
          aircraftId: target.aircraftId ?? 'F16',
          aircraftDescriptor: this.resolveAircraftDescriptor?.(target.aircraftId) ?? null,
          verifiedGltfLoader: this.verifiedGltfLoader,
        });
        const mesh = aircraft.mesh;
        this.scene.add(mesh);
        const breakup = this.createBreakup ? this.createBreakup(this.scene) : null;
        if (breakup) {
          breakup.prepare(aircraft.getBreakupSource());
          aircraft.onAirframeLoaded = () => {
            if (!aircraft._isDestroyed) breakup.prepare(aircraft.getBreakupSource());
          };
        }
        view = { mesh, aircraft, breakup, trail: null, fireTrail: null,
          lastPosition: null, velocity: new THREE.Vector3(), wreck: null };
        this.targetViews.set(target.id, view);
      }
      if (!target.alive) {
        this._syncWreck(view, target, dt);
        continue;
      }
      // A respawn restores the airframe. Preserve active falling wreckage so it
      // doesn't vanish while camera or observer is watching it crash.
      if (view.wreck) {
        const detached = {
          mesh: view.mesh,
          aircraft: view.aircraft,
          wreck: view.wreck,
          breakup: view.breakup,
          trail: view.trail,
          fireTrail: view.fireTrail,
        };
        view.detachedWreck = detached;
        this.detachedWrecks.push(detached);
        const aircraft = new BanditAircraftView(target.callsign, {
          aircraftId: target.aircraftId ?? 'F16',
          aircraftDescriptor: this.resolveAircraftDescriptor?.(target.aircraftId) ?? null,
          verifiedGltfLoader: this.verifiedGltfLoader,
        });
        view.mesh = aircraft.mesh;
        view.aircraft = aircraft;
        this.scene.add(view.mesh);
        const breakup = this.createBreakup ? this.createBreakup(this.scene) : null;
        view.breakup = breakup;
        if (breakup) {
          breakup.prepare(aircraft.getBreakupSource());
          aircraft.onAirframeLoaded = () => {
            if (!aircraft._isDestroyed) breakup.prepare(aircraft.getBreakupSource());
          };
        }
        view.trail = null;
        view.fireTrail = null;
        view.wreck = null;
        view.lastPosition = null;
        view.velocity.set(0, 0, 0);
      }
      if (view.breakup?.persistentPieces?.length > 0) {
        const terrainAdapter = this.terrainHeight ? { getHeight: (x, z) => this.terrainHeight(x, z) } : null;
        const water = typeof this.waterLevel === 'function'
          ? this.waterLevel(view.mesh.position.x, view.mesh.position.z)
          : this.waterLevel;
        const waterLevel = Number.isFinite(water) ? water : null;
        view.breakup.update(dt, terrainAdapter, waterLevel);
      }
      view.wreck = null;
      view.mesh.visible = true;
      if (view.breakup && view.breakup.pieces.length > 0) {
        view.breakup.clear();
      }
      if (view.aircraft) {
        view.aircraft.restoreVisuals?.();
      }
      view.aircraft.update(dt, target.flight);
      view.mesh.position.copy(target.position);
      if (target.quaternion) {
        view.mesh.quaternion.copy(target.quaternion);
      } else if (target.velocity.lengthSq() > 1) {
        scratchDirection.copy(target.velocity).normalize();
        view.mesh.quaternion.setFromUnitVectors(FORWARD, scratchDirection);
      }
      // A damaged drone bleeds smoke (and fire on heavy/engine damage)
      // tailored to its damage severity and zone until it is destroyed.
      if (target.damage > 0.12 || target.localizedDamage?.burning || target.localizedDamage?.zones.engine > 0) {
        const zone = target.localizedDamage?.burning ? 'fuselage'
          : target.localizedDamage?.zones.engine > 0 ? 'engine' : mostDamagedZone(target.damageZones);
        const emitPos = zoneEmitWorldPosition(target, zone, scratchEmitPos);
        const profile = damageSmokeProfile(target, this._elapsedSec);
        if (!view.trail) {
          view.trail = new SmokeTrail(this.scene, {
            max: 160, size: 3.4, spacing: profile.spacing, life: profile.life, spread: profile.spread,
          });
        }
        view.trail.update(dt, emitPos, true, profile);
        if (profile.onFire) {
          if (!view.fireTrail) {
            view.fireTrail = new SmokeTrail(this.scene, {
              max: 64, size: 2.4, color: 0xff7722, opacity: 0.78, life: 0.55,
              spread: 1.7, spacing: 1.8, blending: THREE.AdditiveBlending, buoyancy: 1.2, turbulence: 1.6,
            });
          }
          view.fireTrail.update(dt, emitPos, true);
        } else if (view.fireTrail) {
          view.fireTrail.update(dt, null, false);
          if (view.fireTrail.done) { view.fireTrail.dispose(); view.fireTrail = null; }
        }
      } else {
        if (view.trail) {
          view.trail.update(dt, null, false);
          if (view.trail.done) { view.trail.dispose(); view.trail = null; }
        }
        if (view.fireTrail) {
          view.fireTrail.update(dt, null, false);
          if (view.fireTrail.done) { view.fireTrail.dispose(); view.fireTrail = null; }
        }
      }
      this._observeMotion(view, target, dt);
    }
    for (const [id, view] of this.targetViews) {
      if (liveTargets.has(id)) continue;
      this.scene.remove(view.mesh);
      view.aircraft.dispose();
      view.breakup?.clear();
      view.breakup?.disposePrepared?.();
      view.trail?.dispose();
      view.fireTrail?.dispose();
      this.targetViews.delete(id);
    }

    const liveMissiles = new Set();
    for (const missile of this.system.missiles) {
      if (!missile.alive) continue;
      liveMissiles.add(missile.id);
      let view = this.missileViews.get(missile.id);
      if (!view) {
        const mesh = createMissileMesh(missile.typeId);
        this.scene.add(mesh);
        const trail = new MissileSmokeTrail(this.scene);
        this.trails.push(trail);
        view = { mesh, trail };
        this.missileViews.set(missile.id, view);
        if (missile.historySamples) {
          trail.prepopulateFromSamples(missile.historySamples, missile.timeSec ?? 0);
        }
      }
      view.mesh.position.copy(missile.position);
      view.mesh.quaternion.copy(missile.quaternion);
      // Emit smoke at the rear rocket nozzle (+Z in missile local space, ~1.45m behind centroid)
      scratchEmitPos.set(0, 0, 1.45).applyQuaternion(missile.quaternion).add(missile.position);
      view.trail.update(dt, scratchEmitPos, true, missile.propellant > 0);
    }
    for (const [id, view] of this.missileViews) {
      if (liveMissiles.has(id)) continue;
      this.scene.remove(view.mesh);
      disposeGeometry(view.mesh);
      this.missileViews.delete(id);
    }

    this._syncFlares(dt);
    this._syncChaff(dt);

    for (let i = this.detachedWrecks.length - 1; i >= 0; i--) {
      const detached = this.detachedWrecks[i];
      this._syncWreck(detached, null, dt);
      const hasWreck = Boolean(detached.wreck);
      const hasTrails = Boolean(detached.trail || detached.fireTrail);
      const hasBreakup = Boolean(detached.breakup?.pieces?.length || detached.breakup?.persistentPieces?.length);
      if (!hasWreck && !hasTrails && !hasBreakup) {
        this.scene.remove(detached.mesh);
        detached.breakup?.clear();
        detached.breakup?.disposePrepared?.();
        detached.aircraft?.dispose?.();
        this.detachedWrecks.splice(i, 1);
        for (const v of this.targetViews.values()) {
          if (v.detachedWreck === detached) v.detachedWreck = null;
        }
      }
    }

    for (let index = this.trails.length - 1; index >= 0; index--) {
      const trail = this.trails[index];
      if (!this.trailsBeingEmitted(trail)) trail.update(dt, null, false);
      if (trail.done) {
        trail.dispose();
        this.trails.splice(index, 1);
      }
    }
  }

  /** Frame-to-frame airframe motion: the wreck inherits the last visible velocity. */
  _observeMotion(view, target, dt) {
    if (!view.lastPosition) {
      view.lastPosition = target.position.clone();
      return;
    }
    if (dt > 1e-4) {
      scratchVelocity.subVectors(target.position, view.lastPosition).divideScalar(dt);
      const speed = scratchVelocity.length();
      // Replay seeks and respawns teleport; only flap-free flight speed is motion.
      if (speed > 1 && speed < 1200) view.velocity.copy(scratchVelocity);
    }
    view.lastPosition.copy(target.position);
  }

  /**
   * A killed bandit breaks apart into structural debris and falls as a burning wreck.
   * Frame-to-frame airframe motion is preserved so the fall continues the last visible
   * trajectory, followed by a ground impact explosion upon terrain/water contact.
   */
  _syncWreck(view, target, dt) {
    if (view.aircraft) view.aircraft._isDestroyed = true;
    const terrainAdapter = this.terrainHeight ? { getHeight: (x, z) => this.terrainHeight(x, z) } : null;
    const water = typeof this.waterLevel === 'function'
      ? this.waterLevel(view.mesh.position.x, view.mesh.position.z)
      : this.waterLevel;
    const waterLevel = Number.isFinite(water) ? water : null;

    if (!view.wreck) {
      if (view.breakup?.persistentPieces?.length > 0) {
        view.breakup.update(dt, terrainAdapter, waterLevel);
      }
      this._fadeWreckTrails(view, dt, true);
      if (!view.lastPosition || view.velocity.lengthSq() < 1) {
        return;
      }
      const heading = view.velocity.clone().normalize();
      const axis = new THREE.Vector3().crossVectors(UP, heading);
      if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0); else axis.normalize();
      const spinVector = new THREE.Vector3(0.6, 2.2, 0.8);
      view.wreck = { age: 0, velocity: view.velocity.clone(), axis, spinVector };
      if (target) {
        view.mesh.position.copy(target.position);
        if (target.quaternion) view.mesh.quaternion.copy(target.quaternion);
      }
      view.mesh.updateWorldMatrix(true, true);
      if (view.aircraft) view.aircraft._isDestroyed = true;

      // Classify structural breakup mode:
      // If hitZone or dominant damage is localized on one wing, shear that wing
      // and induce an aerodynamic death spiral; otherwise trigger full breakup.
      const hitZone = target?.lastHitZone ?? null;
      const damageZones = target?.damageZones ?? null;
      let detachRegions = null;
      if (hitZone === 'wingL') {
        detachRegions = ['left'];
      } else if (hitZone === 'wingR') {
        detachRegions = ['right'];
      } else if (damageZones) {
        const leftDmg = damageZones.wingL ?? 0;
        const rightDmg = damageZones.wingR ?? 0;
        const bodyDmg = Math.max(damageZones.fuselage ?? 0, damageZones.engine ?? 0, damageZones.nose ?? 0);
        if (leftDmg > 0.65 && leftDmg > rightDmg * 1.4 && leftDmg > bodyDmg) {
          detachRegions = ['left'];
        } else if (rightDmg > 0.65 && rightDmg > leftDmg * 1.4 && rightDmg > bodyDmg) {
          detachRegions = ['right'];
        }
      }

      if (view.breakup) {
        const source = view.aircraft?.getBreakupSource?.();
        if (source) {
          view.breakup.spawn(source, view.velocity, { detachRegions });
        }
      }
      view.lastPosition = null;
    }
    view.mesh.visible = true;
    if (dt <= 0) return;
    const wreck = view.wreck;
    wreck.age += dt;

    if (view.breakup && view.breakup.pieces.length > 0) {
      view.breakup.update(dt, terrainAdapter, waterLevel);
      view.mesh.position.copy(view.breakup.target);
    } else {
      wreck.velocity.y -= WRECK_GRAVITY_MPS2 * dt;
      wreck.velocity.multiplyScalar(Math.exp(-dt / WRECK_DRAG_TIME_S));
      view.mesh.position.addScaledVector(wreck.velocity, dt);
      if (wreck.spinVector) {
        scratchQuat.setFromEuler(new THREE.Euler(
          wreck.spinVector.x * dt,
          wreck.spinVector.y * dt,
          wreck.spinVector.z * dt,
        ));
        view.mesh.quaternion.multiply(scratchQuat);
      } else {
        scratchQuat.setFromAxisAngle(wreck.axis, WRECK_SPIN_RAD_PER_S * dt);
        view.mesh.quaternion.multiply(scratchQuat);
      }
    }

    let emitPos = view.mesh.position;
    if (view.breakup?.mainPiece?.severedSide) {
      const side = view.breakup.mainPiece.severedSide;
      scratchOffset.set(side === 'left' ? -1.4 : 1.4, 0, 0.6);
      scratchOffset.applyQuaternion(view.breakup.mainPiece.object.quaternion);
      scratchEmitPos.copy(view.breakup.mainPiece.object.position).add(scratchOffset);
      emitPos = scratchEmitPos;
    }

    if (!view.fireTrail) {
      view.fireTrail = new SmokeTrail(this.scene, {
        max: 72, size: 3.6, color: 0xff7722, opacity: 0.82, life: 0.75,
        spread: 1.8, spacing: 2.2, blending: THREE.AdditiveBlending, buoyancy: 1.6, turbulence: 2.0,
      });
    }
    view.fireTrail.update(dt, emitPos, true);
    if (!view.trail) {
      view.trail = new SmokeTrail(this.scene, {
        max: 180, size: 5.2, color: 0x242220, opacity: 0.64, life: 5.5,
        spread: 5.6, spacing: 2.8, buoyancy: 3.2, turbulence: 3.2,
      });
    }
    view.trail.update(dt, emitPos, true);

    let isGround = false;
    let isWater = false;
    let contactPos = null;
    let contactVelocity = null;
    if (view.breakup?.firstContact) {
      const fc = view.breakup.firstContact;
      if (!view.breakup.mainPiece || fc.piece === view.breakup.mainPiece || fc.piece?.isMainBody) {
        isWater = fc.isWater;
        isGround = fc.isGround;
        contactPos = fc.point.clone();
        contactVelocity = fc.velocity.clone();
      }
    } else if (view.breakup && view.breakup.pieces.length > 0) {
      if (view.breakup.mainPiece) {
        const p = view.breakup.mainPiece;
        const pGround = this.terrainHeight?.(p.object.position.x, p.object.position.z) ?? 0;
        const pWater = typeof this.waterLevel === 'function'
          ? this.waterLevel(p.object.position.x, p.object.position.z)
          : this.waterLevel;
        if (Number.isFinite(pWater) && pGround < pWater && (p.object.position.y - p.radius) <= pWater + 0.3) {
          isWater = true;
          contactPos = p.object.position.clone();
          contactVelocity = p.velocity.clone();
        } else if ((p.object.position.y - p.radius) <= pGround + 0.4) {
          isGround = true;
          contactPos = p.object.position.clone();
          contactVelocity = p.velocity.clone();
        }
      } else {
        for (const p of view.breakup.pieces) {
          const pGround = this.terrainHeight?.(p.object.position.x, p.object.position.z) ?? 0;
          const pWater = typeof this.waterLevel === 'function'
            ? this.waterLevel(p.object.position.x, p.object.position.z)
            : this.waterLevel;
          if (Number.isFinite(pWater) && pGround < pWater && (p.object.position.y - p.radius) <= pWater + 0.3) {
            isWater = true;
            contactPos = p.object.position.clone();
            contactVelocity = p.velocity.clone();
            break;
          } else if ((p.object.position.y - p.radius) <= pGround + 0.4) {
            isGround = true;
            contactPos = p.object.position.clone();
            contactVelocity = p.velocity.clone();
            break;
          }
        }
      }
    } else {
      const ground = this.terrainHeight?.(view.mesh.position.x, view.mesh.position.z) ?? 0;
      isWater = Number.isFinite(waterLevel) && ground < waterLevel && view.mesh.position.y <= waterLevel + WRECK_GROUND_CLEARANCE_M;
      isGround = view.mesh.position.y <= ground + WRECK_GROUND_CLEARANCE_M;
      contactPos = view.mesh.position.clone();
      contactVelocity = wreck.velocity.clone();
    }

    if (isGround || isWater || wreck.age >= WRECK_MAX_AGE_S) {
      if (isGround || isWater) {
        this._spawnGroundImpact(view, wreck, isWater, contactPos, contactVelocity);
      }
      view.breakup?.clear({ persist: true, duration: 15 });
      view.wreck = null;
      view.lastPosition = null;
      this._fadeWreckTrails(view, dt, true);
    }
  }

  _spawnGroundImpact(view, wreck, isWater = false, contactPoint = null, contactVelocity = null) {
    const explosionSystem = this.explosionSystem;
    const impactPos = (contactPoint ?? view.breakup?.mainPiece?.object?.position ?? view.mesh.position).clone();
    const ground = this.terrainHeight?.(impactPos.x, impactPos.z) ?? 0;
    const water = typeof this.waterLevel === 'function'
      ? this.waterLevel(impactPos.x, impactPos.z)
      : this.waterLevel;
    if (isWater && Number.isFinite(water)) {
      impactPos.y = water;
    } else {
      impactPos.y = ground;
    }
    const velocity = (contactVelocity ?? wreck?.velocity)?.clone?.() ?? new THREE.Vector3(0, -30, 0);
    const speedKnots = velocity.length() * 1.94384;
    explosionSystem?.spawnExplosion?.({
      point: impactPos,
      type: isWater ? 'WATER' : 'TERRAIN',
      name: 'BANDIT IMPACT',
      speedKnots,
    }, velocity, {
      exaggerated: true,
      intensity: 1.5,
    });
    if (this.audio) {
      const distance = this.camera?.position?.distanceTo ? this.camera.position.distanceTo(impactPos) : undefined;
      this.audio.playRemoteExplosion?.(distance, isWater);
    }
  }

  /** Fade a wreck's smoke after impact, or the damage trail of a dead target. */
  _fadeWreckTrails(view, dt, hide) {
    if (hide) view.mesh.visible = false;
    for (const key of ['trail', 'fireTrail']) {
      const trail = view[key];
      if (!trail) continue;
      trail.update(dt, null, false);
      if (!trail.done) continue;
      trail.dispose();
      view[key] = null;
    }
  }

  _syncFlares(dt) {
    const liveFlares = new Set();
    for (const flare of this.system.flares || []) {
      if (!flare.alive) continue;
      liveFlares.add(flare.id);
      let view = this.flareViews.get(flare.id);
      if (!view) {
        const material = new THREE.SpriteMaterial({
          map: flareMap(),
          color: 0xffd27d,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(material);
        sprite.name = 'CountermeasureFlare';
        this.scene.add(sprite);
        const trail = new SmokeTrail(this.scene, {
          max: 40, size: 3.5, color: 0xffe8c2, opacity: 0.55,
        });
        this.trails.push(trail);
        view = { sprite, trail };
        this.flareViews.set(flare.id, view);
      }
      const glow = Math.max(0.25, Math.min(1.2, (flare.infraredEmission ?? 4) / 5));
      const scale = 12 + glow * 10;
      view.sprite.position.copy(flare.position);
      view.sprite.scale.set(scale, scale, 1);
      view.sprite.material.opacity = Math.min(1, 0.55 + glow * 0.45);
      view.trail.update(dt, flare.position, true);
    }
    for (const [id, view] of this.flareViews) {
      if (liveFlares.has(id)) continue;
      this.scene.remove(view.sprite);
      view.sprite.material.dispose();
      this.flareViews.delete(id);
    }
  }

  _syncChaff(dt) {
    const liveChaff = new Set();
    for (const cloud of this.system.chaffClouds || []) {
      if (!cloud.alive) continue;
      liveChaff.add(cloud.id);
      let view = this.chaffViews.get(cloud.id);
      if (!view) {
        const points = createChaffCloudPoints();
        this.scene.add(points);
        view = { points };
        this.chaffViews.set(cloud.id, view);
      }
      const age = cloud.age ?? 0;
      const spread = 1.6 + Math.min(5.0, age * 0.65);
      const fade = Math.max(0, 1 - age / 12);
      view.points.position.copy(cloud.position);
      view.points.scale.setScalar(spread);
      view.points.material.opacity = 0.78 * fade;
    }
    for (const [id, view] of this.chaffViews) {
      if (liveChaff.has(id)) continue;
      this.scene.remove(view.points);
      view.points.geometry.dispose();
      view.points.material.dispose();
      this.chaffViews.delete(id);
    }
  }

  trailsBeingEmitted(trail) {
    // Trails still owned by a live missile or flare are already advanced in sync().
    for (const view of this.missileViews.values()) {
      if (view.trail === trail) return true;
    }
    for (const view of this.flareViews.values()) {
      if (view.trail === trail) return true;
    }
    return false;
  }

  _syncBombs(bombs) {
    for (const bomb of bombs) {
      let view = this.bombViews.get(bomb);
      if (!view) {
        const descriptor = this.resolveBombDescriptor?.(bomb) ?? null;
        const model = descriptor?.model;
        let modelPromise = null;
        if (model?.url && model?.sha256) {
          if (!this.bombTemplates.has(model.url)) {
            this.bombTemplates.set(model.url, loadBombModel(model, {
              verifiedGltfLoader: this.verifiedGltfLoader,
              lengthM: Number.isFinite(model.lengthM) ? model.lengthM : 2.5,
            }));
          }
          modelPromise = this.bombTemplates.get(model.url);
        }
        view = new THREE.Group();
        this.scene.add(view);
        this.bombViews.set(bomb, view);
        if (modelPromise) {
          modelPromise.then(template => {
            if (!template || !this.bombViews.has(bomb)) return;
            // The model arrives while the store is already falling; add it
            // once to the same oriented group, replacing the placeholder.
            if (view.children.length) view.remove(view.children[0]);
            view.add(template.clone(true));
          }).catch(() => {});
          view.add(this._proceduralBomb());
        } else {
          view.add(this._proceduralBomb());
        }
      }
      const direction = bomb.velocity.lengthSq() > 0.01 ? bomb.velocity : bomb.forward;
      view.position.copy(bomb.position);
      view.quaternion.setFromUnitVectors(FORWARD, scratchDirection.copy(direction).normalize());
    }
    for (const [bomb, view] of this.bombViews) {
      if (bombs.includes(bomb)) continue;
      this.scene.remove(view);
      disposeGeometry(view);
      this.bombViews.delete(bomb);
    }
  }

  _proceduralBomb() {
    const profile = [
      [0, -0.57], [0.08, -0.51], [0.16, -0.38], [0.18, -0.16],
      [0.18, 0.13], [0.12, 0.33], [0.06, 0.56], [0, 0.56],
    ].map(([radius, axis]) => new THREE.Vector2(radius, axis));
    const geometry = new THREE.LatheGeometry(profile, 12).rotateX(Math.PI / 2);
    const material = new THREE.MeshStandardMaterial({
      color: 0x3a3e3a, roughness: 0.65, metalness: 0.35,
      emissive: 0x1a1408, emissiveIntensity: 0.35,
    });
    const mesh = new THREE.Mesh(geometry, material);
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(0.185, 0.185, 0.14, 12).rotateX(Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xd9a441, roughness: 0.5, emissive: 0x664400, emissiveIntensity: 0.4 }),
    );
    band.position.z = -0.18;
    mesh.add(band);
    const fins = new THREE.BoxGeometry(0.39, 0.025, 0.24);
    for (const roll of [0, Math.PI / 2]) {
      const fin = new THREE.Mesh(roll === 0 ? fins : fins.clone(), material);
      fin.position.z = 0.43;
      fin.rotation.z = roll;
      mesh.add(fin);
    }
    mesh.scale.setScalar(1.8);
    return mesh;
  }

  spawnExplosion(explosionSystem, event) {
    if (explosionSystem) this.explosionSystem = explosionSystem;
    if (!explosionSystem || !event?.position) return;
    const velocity = event.velocity || new THREE.Vector3();
    const isKill = Boolean(event.target);
    const bombImpact = event.type === 'bombImpact';
    explosionSystem.spawnExplosion({
      point: event.position,
      type: bombImpact ? (event.water ? 'WATER' : 'TERRAIN') : 'AIR',
      ...(bombImpact && !event.water ? { normal: new THREE.Vector3(0, 1, 0) } : {}),
      name: bombImpact ? 'BOMB IMPACT' : 'MISSILE DETONATION',
      speedKnots: velocity.length() * 1.94384,
    }, velocity, {
      detonation: bombImpact,
      mushroom: bombImpact,
      exaggerated: bombImpact || isKill,
      intensity: bombImpact ? 1.9 : isKill ? 1.5 : 1.1,
    });
  }

  syncPlayerDamage(dt, state, position, quaternion) {
    const smoking = state?.burning || state?.zones.engine > 0;
    if (smoking) {
      this.playerSmoke ??= new SmokeTrail(this.scene, {
        max: 140, size: 2.6, color: 0x333333, opacity: 0.52, life: 3.8, spread: 4.6,
      });
      const zone = state.burning ? 'fuselage' : 'engine';
      const emit = zoneEmitWorldPosition({ position, quaternion }, zone, scratchEmitPos);
      this.playerSmoke.update(dt, emit, true, state.burning
        ? { r: 0.18, g: 0.17, b: 0.16, alpha: 0.62, spread: 5.2 }
        : { r: 0.30, g: 0.29, b: 0.28, alpha: 0.44, spread: 4.2 });
    } else if (this.playerSmoke) {
      this.playerSmoke.update(dt, null, false);
      if (this.playerSmoke.done) {
        this.playerSmoke.dispose();
        this.playerSmoke = null;
      }
    }
  }

  clear() {
    this._syncBombs([]);
    this.playerSmoke?.dispose();
    this.playerSmoke = null;
    for (const view of this.targetViews.values()) {
      this.scene.remove(view.mesh);
      view.breakup?.clear();
      view.breakup?.disposePrepared?.();
      view.aircraft.dispose();
      view.trail?.dispose();
      view.fireTrail?.dispose();
    }
    for (const view of this.missileViews.values()) {
      this.scene.remove(view.mesh);
      disposeGeometry(view.mesh);
    }
    for (const view of this.flareViews.values()) {
      this.scene.remove(view.sprite);
      view.sprite.material.dispose();
    }
    for (const view of this.chaffViews.values()) {
      this.scene.remove(view.points);
      view.points.geometry.dispose();
      view.points.material.dispose();
    }
    for (const trail of this.trails) trail.dispose();
    for (const detached of this.detachedWrecks) {
      this.scene.remove(detached.mesh);
      detached.breakup?.clear();
      detached.breakup?.disposePrepared?.();
      detached.aircraft?.dispose?.();
      detached.trail?.dispose?.();
      detached.fireTrail?.dispose?.();
    }
    this.detachedWrecks.length = 0;
    this.targetViews.clear();
    this.missileViews.clear();
    this.flareViews.clear();
    this.chaffViews.clear();
    this.trails.length = 0;
  }
}
