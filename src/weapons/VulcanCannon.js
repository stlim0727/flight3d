import * as THREE from 'three';
import { Atmosphere } from '../physics/Atmosphere.js';

const GRAVITY = 9.80665;
const FORWARD = new THREE.Vector3(0, 0, -1);
const MIN_CLOSURE = 200;

// Game-calibrated M61A1 values. The projectile is a 20 mm HEI round; drag,
// life and hit radius are tuning values, not certification data.
const VULCAN = {
  capacity: 510,
  roundsPerSecond: 100,
  muzzleVelocityMps: 1050,
  projectileMassKg: 0.102,
  projectileDiameterM: 0.020,
  dragCoefficient: 0.30,
  lifeSeconds: 3.0,
  hitRadiusM: 3.4,
  damagePerHit: 0.2,
  gunRangeM: 1200,
  // F-16 M61A1 port: left side of the forward fuselage, above the wing root.
  // Aircraft frame (+X starboard, +Y up, -Z nose).
  muzzleOffset: [-0.34, 0.62, -4.25],
};
VULCAN.crossSectionM2 = Math.PI * (VULCAN.projectileDiameterM / 2) ** 2;
export const M61A1_VULCAN = Object.freeze(VULCAN);

// Small-angle elevation for the nominal level shot. The projectile still uses drag in flight.
function verticalZeroSlope(spec) {
  return 0.5 * GRAVITY * spec.gravityScale * spec.convergenceM / spec.muzzleVelocityMps ** 2;
}

function normalizeGunMount(gun) {
  const offsets = Array.isArray(gun.muzzleOffsets) && gun.muzzleOffsets.length > 0
    ? gun.muzzleOffsets.map(offset => [offset[0], offset[1], offset[2]])
    : (Array.isArray(gun.muzzleOffset) ? [[gun.muzzleOffset[0], gun.muzzleOffset[1], gun.muzzleOffset[2]]] : [[0, 0, -4]]);
  const diameterM = Number.isFinite(gun.caliberMm) && gun.caliberMm > 0
    ? gun.caliberMm / 1000
    : (Number.isFinite(gun.projectileDiameterM) && gun.projectileDiameterM > 0 ? gun.projectileDiameterM : 0.0127);
  const convergenceM = Number.isFinite(gun.convergenceM) && gun.convergenceM > 0
    && offsets.every(port => gun.convergenceM + port[2] > 0) ? gun.convergenceM : 0;
  const horizontalZeroSlope = convergenceM > 0
    ? offsets.reduce((sum, port) => sum + port[0] / (convergenceM + port[2]), 0) / offsets.length
    : 0;
  return Object.freeze({
    capacity: Math.max(1, Math.round(Number.isFinite(gun.capacity) && gun.capacity > 0 ? gun.capacity : 400)),
    roundsPerSecond: Math.max(1, Number.isFinite(gun.roundsPerSecond) && gun.roundsPerSecond > 0 ? gun.roundsPerSecond : 15),
    muzzleVelocityMps: Number.isFinite(gun.muzzleVelocityMps) && gun.muzzleVelocityMps > 0 ? gun.muzzleVelocityMps : 850,
    gravityScale: Number.isFinite(gun.gravityScale) && gun.gravityScale > 0 ? gun.gravityScale : 1,
    projectileMassKg: Number.isFinite(gun.projectileMassKg) && gun.projectileMassKg > 0 ? gun.projectileMassKg : 0.045,
    projectileDiameterM: diameterM,
    crossSectionM2: Math.PI * (diameterM / 2) ** 2,
    dragCoefficient: Number.isFinite(gun.dragCoefficient) && gun.dragCoefficient >= 0 ? gun.dragCoefficient : 0.30,
    lifeSeconds: Number.isFinite(gun.lifeSeconds) && gun.lifeSeconds > 0 ? gun.lifeSeconds : 3.0,
    hitRadiusM: Number.isFinite(gun.hitRadiusM) && gun.hitRadiusM > 0 ? gun.hitRadiusM : 3.4,
    targetRadiusM: Number.isFinite(gun.targetRadiusM) && gun.targetRadiusM > 0 ? gun.targetRadiusM : 0,
    damagePerHit: Number.isFinite(gun.damagePerHit) && gun.damagePerHit > 0 ? gun.damagePerHit : 0.14,
    damageRangeM: Number.isFinite(gun.damageRangeM) && gun.damageRangeM >= 0 ? gun.damageRangeM : 0,
    integrity: Number.isFinite(gun.integrity) && gun.integrity > 0 ? gun.integrity : 0,
    gunRangeM: Number.isFinite(gun.gunRangeM) && gun.gunRangeM > 0 ? gun.gunRangeM : 1000,
    convergenceM,
    horizontalZeroSlope,
    muzzleOffset: offsets[0],
    muzzleOffsets: offsets,
    tracerColor: typeof gun.tracerColor === 'string' ? gun.tracerColor : null,
  });
}

/**
 * Normalize one or more declarative `aircraft.weapons.guns` entries into a
 * ballistic gun spec preserving per-mount ballistics and fire rates.
 */
export function buildGunSpec(guns) {
  const list = Array.isArray(guns) ? guns.filter(Boolean) : (guns ? [guns] : []);
  if (list.length === 0) return M61A1_VULCAN;
  const mounts = list.map(normalizeGunMount);
  const primary = mounts[0];
  const muzzleOffsets = mounts.flatMap(mount => mount.muzzleOffsets);
  const totalCapacity = mounts.reduce((sum, mount) => sum + mount.capacity, 0);
  const totalRps = mounts.reduce((sum, mount) => sum + mount.roundsPerSecond, 0);
  return Object.freeze({
    ...primary,
    capacity: totalCapacity,
    roundsPerSecond: totalRps,
    muzzleOffset: muzzleOffsets[0],
    muzzleOffsets,
    mounts: Object.freeze(mounts),
  });
}

/**
 * Aircraft ballistic gun / cannon. Pure state: fixed-step projectile ballistics,
 * ammunition, multi-muzzle cycling, target hit tests and the lead-computing aim
 * point used by the HUD. The system owns the trigger; this class owns only the gun.
 */
export class VulcanCannon {
  constructor(spec = M61A1_VULCAN) {
    this.spec = spec;
    this.rounds = spec.capacity;
    this.bullets = [];
    this.trigger = false;
    this.firing = false;
    this.muzzlePosition = new THREE.Vector3();
    this.muzzleDirection = new THREE.Vector3(0, 0, -1);
    this._pool = [];
    this._fireAccumulator = 0;
    this._emptyNotified = false;
    this._muzzleIndex = 0;
    this._mounts = this._initMounts(this.spec);
    this._aimPoint = new THREE.Vector3();
    this._forward = new THREE.Vector3();
    this._muzzle = new THREE.Vector3();
    this._r0 = new THREE.Vector3();
    this._rv = new THREE.Vector3();
    this._closest = new THREE.Vector3();
    this._los = new THREE.Vector3();
    this._predicted = new THREE.Vector3();
    this._zero = new THREE.Vector3();
    this._relative = new THREE.Vector3();
  }

  get capacity() {
    return this.spec.capacity;
  }

  get ammoRatio() {
    return this.spec.capacity ? this.rounds / this.spec.capacity : 0;
  }

  _initMounts(spec) {
    const mountSpecs = Array.isArray(spec?.mounts) && spec.mounts.length > 0 ? spec.mounts : [spec];
    return mountSpecs.map(mountSpec => ({
      spec: mountSpec,
      rounds: mountSpec.capacity,
      fireAccumulator: 0,
      muzzleIndex: 0,
    }));
  }

  setSpec(spec = M61A1_VULCAN) {
    this.spec = spec ?? M61A1_VULCAN;
    this._muzzleIndex = 0;
    this._mounts = this._initMounts(this.spec);
    this.reset();
  }

  reset() {
    this._mounts = this._initMounts(this.spec);
    this.rounds = this._mounts.reduce((sum, m) => sum + m.rounds, 0);
    for (const bullet of this.bullets) this._pool.push(bullet);
    this.bullets.length = 0;
    this.trigger = false;
    this.firing = false;
    this._fireAccumulator = 0;
    this._emptyNotified = false;
    this._muzzleIndex = 0;
  }

  /** Snapshot current ammunition counts per mount cleanly for aircraft takeover. */
  getAmmoState() {
    return {
      rounds: this.rounds,
      mountRounds: this._mounts.map(mount => mount.rounds),
    };
  }

  /** Restore per-mount ammunition counts after configuring gun specs. */
  applyAmmoState(state) {
    if (!state || typeof state !== 'object') return;
    if (Array.isArray(state.mountRounds) && state.mountRounds.length === this._mounts.length) {
      for (let i = 0; i < this._mounts.length; i++) {
        const mount = this._mounts[i];
        const raw = Number(state.mountRounds[i]);
        mount.rounds = Number.isFinite(raw)
          ? Math.max(0, Math.min(mount.spec.capacity, Math.round(raw)))
          : mount.spec.capacity;
      }
    } else if (Number.isFinite(state.rounds)) {
      let remaining = Math.max(0, Math.min(this.spec.capacity, Math.round(state.rounds)));
      for (const mount of this._mounts) {
        const allocated = Math.min(mount.spec.capacity, remaining);
        mount.rounds = allocated;
        remaining -= allocated;
      }
    }
    this.rounds = this._mounts.reduce((sum, mount) => sum + mount.rounds, 0);
    this._emptyNotified = this.rounds <= 0;
  }

  /** Ground-crew resupply keeps any rounds already in flight. */
  reload() {
    for (const mount of this._mounts) mount.rounds = mount.spec.capacity;
    this.rounds = this._mounts.reduce((sum, m) => sum + m.rounds, 0);
    this._emptyNotified = false;
  }

  clearBullets() {
    for (const bullet of this.bullets) this._pool.push(bullet);
    this.bullets.length = 0;
    this.firing = false;
    this._fireAccumulator = 0;
  }

  setTrigger(pressed) {
    const next = Boolean(pressed);
    if (this.trigger && !next) this._fireAccumulator = 0;
    if (!next) this._emptyNotified = false;
    this.trigger = next;
  }

  /**
   * @param {number} dt fixed step
   * @param {{position:THREE.Vector3, velocity:THREE.Vector3, quaternion:THREE.Quaternion,
   *   active:boolean, onGround:boolean, terrainHeight?:Function}} world
   * @param {Array<object>} targets live bandits
   */
  update(dt, world, targets = [], { includeFriendly = false, burst = null } = {}) {
    const events = [];
    const active = Boolean(world?.active);
    const canFire = Boolean(this.trigger && active && !world?.onGround);
    this.firing = canFire && this.rounds > 0;

    if (!active) {
      this.firing = false;
      this._fireAccumulator = 0;
      return events;
    }

    if (canFire) {
      for (const mount of this._mounts) {
        if (mount.rounds <= 0) {
          mount.fireAccumulator = 0;
          continue;
        }
        const interval = 1 / mount.spec.roundsPerSecond;
        mount.fireAccumulator += dt;
        while (mount.fireAccumulator >= interval && mount.rounds > 0) {
          this._spawnBullet(world, mount, burst);
          mount.rounds--;
          mount.fireAccumulator -= interval;
        }
        if (mount.rounds === 0) mount.fireAccumulator = 0;
      }
      this.rounds = this._mounts.reduce((sum, m) => sum + m.rounds, 0);
      if (this.rounds === 0) {
        this._fireAccumulator = 0;
        this.firing = false;
      }
      if (this.rounds === 0 && !this._emptyNotified) {
        this._emptyNotified = true;
        events.push({ type: 'gunEmpty' });
      }
    } else {
      this._fireAccumulator = 0;
      for (const mount of this._mounts) mount.fireAccumulator = 0;
      if (this.trigger && active && !world?.onGround && this.rounds === 0 && !this._emptyNotified) {
        this._emptyNotified = true;
        events.push({ type: 'gunEmpty' });
      }
    }

    const terrainHeight = world?.terrainHeight;
    for (const bullet of this.bullets) {
      if (!bullet.alive) continue;
      bullet.prevPosition.copy(bullet.position);
      bullet.age += dt;
      const bSpec = bullet.spec ?? this.spec;

      const speed = bullet.velocity.length();
      if (speed > 1e-3) {
        const density = Atmosphere.getConditions(bullet.position.y).density;
        const dragAccel = 0.5 * density * speed * speed
          * bSpec.dragCoefficient * bSpec.crossSectionM2 / bSpec.projectileMassKg;
        bullet.velocity.addScaledVector(bullet.velocity, -dragAccel * dt / speed);
      }
      bullet.velocity.y -= GRAVITY * (bSpec.gravityScale ?? 1) * dt;
      bullet.position.addScaledVector(bullet.velocity, dt);

      for (const target of targets) {
        if (!target?.alive || (!includeFriendly && target.hostile === false)) continue;
        const approach = this._closestApproach(bullet, target.position);
        const missDistanceM = approach.distanceM;
        if (missDistanceM <= bSpec.hitRadiusM) {
          if (!approach.passed && missDistanceM > bSpec.targetRadiusM) continue;
          bullet.alive = false;
          const damageRangeM = bSpec.damageRangeM || bSpec.hitRadiusM;
          const damage = !bSpec.targetRadiusM || missDistanceM <= bSpec.targetRadiusM
            ? bSpec.damagePerHit
            : bSpec.damagePerHit * Math.max(0, 1
              - (missDistanceM - bSpec.targetRadiusM) / (damageRangeM - bSpec.targetRadiusM));
          events.push({
            type: 'bulletHit',
            ...(bullet.burst && { burst: bullet.burst }),
            target,
            damage,
            position: this._closest.clone(),
            distanceM: missDistanceM,
            integrity: bSpec.integrity || 1,
          });
          break;
        }
      }
      if (!bullet.alive) continue;

      if (bullet.age >= bSpec.lifeSeconds) {
        bullet.alive = false;
        continue;
      }
      const ground = terrainHeight ? terrainHeight(bullet.position.x, bullet.position.z) : 0;
      if (bullet.position.y <= ground + 0.2) bullet.alive = false;
    }

    for (let index = this.bullets.length - 1; index >= 0; index--) {
      if (this.bullets[index].alive) continue;
      this._pool.push(this.bullets[index]);
      this.bullets.splice(index, 1);
    }
    return events;
  }

  _spawnBullet(world, mount = null, burst = null) {
    const mSpec = mount?.spec ?? this.spec;
    const bullet = this._pool.pop() ?? {
      position: new THREE.Vector3(),
      prevPosition: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      age: 0,
      alive: true,
      spec: mSpec,
    };
    this._forward.copy(FORWARD).applyQuaternion(world.quaternion);
    const offsets = Array.isArray(mSpec.muzzleOffsets) && mSpec.muzzleOffsets.length > 0
      ? mSpec.muzzleOffsets
      : [mSpec.muzzleOffset];
    const port = mount
      ? offsets[mount.muzzleIndex++ % offsets.length]
      : offsets[this._muzzleIndex++ % offsets.length];
    if (mSpec.convergenceM > 0) {
      const forwardDistance = mSpec.convergenceM + port[2];
      this._forward.set(
        -port[0], verticalZeroSlope(mSpec) * forwardDistance - port[1], -forwardDistance,
      ).normalize().applyQuaternion(world.quaternion);
    }
    this._muzzle.set(port[0], port[1], port[2]).applyQuaternion(world.quaternion).add(world.position);
    bullet.position.copy(this._muzzle);
    bullet.prevPosition.copy(this._muzzle);
    bullet.velocity.copy(world.velocity ?? this._zero.set(0, 0, 0));
    bullet.velocity.addScaledVector(this._forward, mSpec.muzzleVelocityMps);
    bullet.age = 0;
    bullet.alive = true;
    bullet.spec = mSpec;
    bullet.burst = burst;
    this.bullets.push(bullet);
    this.muzzlePosition.copy(this._muzzle);
    this.muzzleDirection.copy(this._forward);
  }

  /** Closest approach of a moving segment to a sphere centre. */
  _closestApproach(bullet, centre) {
    this._r0.copy(centre).sub(bullet.prevPosition);
    this._rv.copy(bullet.position).sub(bullet.prevPosition);
    const lengthSq = this._rv.lengthSq();
    const projection = lengthSq > 1e-9 ? this._r0.dot(this._rv) / lengthSq : 0;
    const t = THREE.MathUtils.clamp(projection, 0, 1);
    this._closest.copy(this._rv).multiplyScalar(t).add(bullet.prevPosition);
    return { distanceM: this._closest.distanceTo(centre), passed: projection < 1 };
  }

  /**
   * Lead-computing optical sight: advance the target by the projectile's
   * estimated flight time and subtract the ballistic drop. Returns null when
   * the target is outside the useful gun range.
   */
  aimPoint(world, target) {
    if (!target?.alive || !world?.position) return null;
    const spec = this._mounts.find(mount => mount.rounds > 0)?.spec ?? this.spec;
    this._forward.copy(FORWARD).applyQuaternion(world.quaternion);
    const offsets = Array.isArray(spec.muzzleOffsets) && spec.muzzleOffsets.length > 0
      ? spec.muzzleOffsets
      : [spec.muzzleOffset];
    const port = offsets[0];
    if (spec.convergenceM > 0) this._muzzle.copy(world.position);
    else this._muzzle.set(port[0], port[1], port[2]).applyQuaternion(world.quaternion).add(world.position);
    this._los.copy(target.position).sub(this._muzzle);
    const rangeM = this._los.length();
    if (rangeM < 1 || rangeM > spec.gunRangeM) return null;

    // Average projectile speed is below the muzzle value because drag bleeds
    // speed over the flight; 0.9 is the calibration for this 20 mm round.
    const targetVelocity = target.velocity ?? this._zero.set(0, 0, 0);
    let timeOfFlight = rangeM / (spec.muzzleVelocityMps * 0.9);
    const ownAlong = (world.velocity ?? this._zero.set(0, 0, 0)).dot(this._los) / rangeM;
    if (ownAlong > 0) timeOfFlight = rangeM / (spec.muzzleVelocityMps * 0.9 + ownAlong);
    for (let iteration = 0; iteration < 3; iteration++) {
      this._predicted.copy(target.position).addScaledVector(targetVelocity, timeOfFlight);
      this._los.copy(this._predicted).sub(this._muzzle);
      const predictedRange = this._los.length();
      if (predictedRange < 1) break;
      this._relative.copy(world.velocity ?? this._zero.set(0, 0, 0))
        .addScaledVector(this._forward, spec.muzzleVelocityMps)
        .sub(targetVelocity);
      const closure = this._relative.dot(this._los) / predictedRange;
      timeOfFlight = predictedRange / Math.max(MIN_CLOSURE, closure);
    }

    // The pipper must sit above the predicted target by the ballistic drop:
    // the projectile falls while it travels, so the gun points high.
    this._aimPoint.copy(target.position).addScaledVector(targetVelocity, timeOfFlight);
    this._aimPoint.y += 0.5 * GRAVITY * (spec.gravityScale ?? 1) * timeOfFlight * timeOfFlight;
    if (spec.convergenceM > 0) {
      const travelM = spec.muzzleVelocityMps * timeOfFlight;
      this._muzzle.set(
        spec.horizontalZeroSlope * (travelM - spec.convergenceM),
        -verticalZeroSlope(spec) * travelM,
        0,
      ).applyQuaternion(world.quaternion);
      this._aimPoint.add(this._muzzle);
    }
    return { point: this._aimPoint, rangeM, timeOfFlight, inRange: true };
  }

  /** Perceived sight error for AI pilots: signed offset of the pipper from the observed target. */
  sightSolution(world, target, key = null) {
    const aim = this.aimPoint(world, target);
    if (!aim) return null;
    this._forward.copy(FORWARD).applyQuaternion(world.quaternion);
    const offset = aim.point.clone().sub(target.position);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(world.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(world.quaternion);
    return {
      key, point: aim.point, rangeM: aim.rangeM, timeOfFlight: aim.timeOfFlight,
      inRange: true, missM: Math.hypot(offset.dot(right), offset.dot(up)),
      rightM: offset.dot(right), upM: offset.dot(up),
      boresightErrorRad: this._forward.angleTo(offset.clone().add(target.position).sub(world.position)),
    };
  }
}
