import * as THREE from 'three';

const GRAVITY = 9.80665;
const SEA_LEVEL_RHO = 1.225;

/**
 * Hydra 70 (2.75" / 70 mm) unguided rocket specification for M260 7-tube pods.
 * Two pods mounted on MD 500 outer weapon plank stations = 14 rockets total.
 */
export const HYDRA70_SPEC = Object.freeze({
  id: 'HYDRA70',
  labelKey: 'weapons.hydra70',
  podName: 'M260',
  pods: 2,
  tubesPerPod: 7,
  capacity: 14,
  dryMassKg: 6.2,
  propellantMassKg: 4.1,
  burnSeconds: 1.05,
  thrustN: 5800,
  diameterM: 0.070,
  crossSectionM2: Math.PI * (0.035 ** 2),
  dragCoefficient: 0.42,
  launchSpeedMps: 45,
  maxLifeSeconds: 6.0,
  lethalRadiusM: 12,
  fragmentRadiusM: 22,
  maxDamage: 1.15,
  cooldownSeconds: 0.22,
  // Alternating left/right outer-plank M260 pod launch offsets (+X right, +Y up, -Z fwd)
  launchOffsets: Object.freeze([
    Object.freeze([-1.48, -0.62, -1.08]),
    Object.freeze([1.48, -0.62, -1.08]),
  ]),
});

/** Check whether a 3D point lies inside an axis-aligned building box. */
export function pointInsideBuilding(x, y, z, b, padM = 0) {
  if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.z)) return false;
  const hw = (b.width ?? b.w ?? 20) * 0.5 + padM;
  const hd = (b.depth ?? b.d ?? 20) * 0.5 + padM;
  const baseY = b.baseY ?? 0;
  const topY = baseY + (b.height ?? b.h ?? 60) + padM;
  return y >= baseY && y <= topY && Math.abs(x - b.x) <= hw && Math.abs(z - b.z) <= hd;
}

/** Check whether a segment [p0 -> p1] intersects any building box (coarse sampled check). */
export function segmentHitsBuilding(p0, p1, buildings, padM = 0.2) {
  if (!Array.isArray(buildings) || buildings.length === 0) return null;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dz = p1.z - p0.z;
  const len = Math.hypot(dx, dy, dz);
  const steps = Math.max(1, Math.min(12, Math.ceil(len / 4)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = p0.x + dx * t;
    const y = p0.y + dy * t;
    const z = p0.z + dz * t;
    for (const b of buildings) {
      if (pointInsideBuilding(x, y, z, b, padM)) {
        return { building: b, x, y, z, t };
      }
    }
  }
  return null;
}

/**
 * Pure, DOM/WebGL-independent ballistic rocket pod system (e.g. twin M260 Hydra 70).
 * Supports alternating left/right pod launches, Mk66 solid-rocket motor burn,
 * propellant mass drop, drag, gravity, building/terrain collision, and blast splash damage.
 */
export class RocketPodSystem {
  constructor(spec = HYDRA70_SPEC) {
    this.spec = spec;
    this.remaining = spec.capacity;
    this.rockets = [];
    this.cooldown = 0;
    this._podIndex = 0;
    this._nextId = 1;
    this._forward = new THREE.Vector3(0, 0, -1);
    this._offset = new THREE.Vector3();
    this._rel = new THREE.Vector3();
    this._rv = new THREE.Vector3();
    this._closest = new THREE.Vector3();
  }

  get capacity() {
    return this.spec.capacity;
  }

  reset() {
    this.remaining = this.spec.capacity;
    this.rockets.length = 0;
    this.cooldown = 0;
    this._podIndex = 0;
  }

  reload() {
    this.remaining = this.spec.capacity;
    this.cooldown = 0;
  }

  /**
   * Fire one rocket from the next pod station.
   * @param {{ position: THREE.Vector3, velocity: THREE.Vector3, quaternion: THREE.Quaternion, ownerId?: string, faction?: string }} shooter
   * @returns {object|null} launched rocket record, or null if empty/cooling down
   */
  fire(shooter) {
    if (!shooter || this.remaining <= 0 || this.cooldown > 0) return null;
    const offsets = this.spec.launchOffsets;
    const rawOffset = offsets[this._podIndex % offsets.length];
    this._podIndex += 1;
    this.remaining -= 1;
    this.cooldown = this.spec.cooldownSeconds;

    this._offset.set(rawOffset[0], rawOffset[1], rawOffset[2]).applyQuaternion(shooter.quaternion);
    this._forward.set(0, 0, -1).applyQuaternion(shooter.quaternion).normalize();

    const position = new THREE.Vector3().copy(shooter.position).add(this._offset);
    const velocity = new THREE.Vector3()
      .copy(shooter.velocity)
      .addScaledVector(this._forward, this.spec.launchSpeedMps);

    const rocket = {
      id: this._nextId++,
      ownerId: shooter.ownerId ?? 'player',
      faction: shooter.faction ?? 'friendly',
      position,
      prevPosition: position.clone(),
      velocity,
      direction: this._forward.clone(),
      age: 0,
      alive: true,
      burning: true,
    };
    this.rockets.push(rocket);
    return rocket;
  }

  /**
   * Advance all in-flight rockets by `dt` seconds.
   * @param {number} dt
   * @param {{ targets?: Array<object>, buildings?: Array<object>, terrainHeight?: (x:number, z:number)=>number }} world
   * @returns {Array<object>} events ({ type: 'rocketImpact'|'rocketHit', ... })
   */
  update(dt, world = {}) {
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
    const events = [];
    if (!this.rockets.length || dt <= 0) return events;

    const spec = this.spec;
    const targets = world.targets ?? [];
    const buildings = world.buildings ?? null;
    const terrainHeight = world.terrainHeight ?? (() => 0);

    for (const r of this.rockets) {
      if (!r.alive) continue;
      r.prevPosition.copy(r.position);
      r.age += dt;

      const burning = r.age <= spec.burnSeconds;
      r.burning = burning;
      const mass = burning
        ? spec.dryMassKg + spec.propellantMassKg * (1 - r.age / spec.burnSeconds)
        : spec.dryMassKg;

      // Motor thrust along rocket nose axis
      if (burning) {
        r.velocity.addScaledVector(r.direction, (spec.thrustN / mass) * dt);
      }

      // Aerodynamic drag opposing velocity
      const speed = r.velocity.length();
      if (speed > 0.5) {
        const alt = Math.max(0, r.position.y);
        const rho = SEA_LEVEL_RHO * Math.exp(-alt / 8500);
        const drag = 0.5 * rho * speed * speed * spec.dragCoefficient * spec.crossSectionM2 / mass;
        r.velocity.addScaledVector(r.velocity, -(drag * dt) / speed);
        // Align rocket body direction smoothly toward velocity vector
        r.direction.copy(r.velocity).multiplyScalar(1 / speed);
      }

      // Gravity
      r.velocity.y -= GRAVITY * dt;
      r.position.addScaledVector(r.velocity, dt);

      let detonated = false;
      let detPos = r.position;
      let detReason = null;

      // 1. Direct/proximity check against live hostile targets
      for (const target of targets) {
        if (!target?.alive || target.id === r.ownerId || (r.faction && target.faction === r.faction)) continue;
        this._rel.copy(r.prevPosition).sub(target.position);
        this._rv.copy(r.position).sub(r.prevPosition);
        const rvLenSq = this._rv.lengthSq();
        const t = rvLenSq > 1e-6 ? Math.max(0, Math.min(1, -this._rel.dot(this._rv) / rvLenSq)) : 0;
        this._closest.copy(r.prevPosition).addScaledVector(this._rv, t);
        const dist = this._closest.distanceTo(target.position);
        if (dist <= spec.lethalRadiusM * 0.7) {
          detonated = true;
          detPos = this._closest.clone();
          detReason = 'proximity';
          break;
        }
      }

      // 2. Building collision
      if (!detonated && buildings) {
        const hit = segmentHitsBuilding(r.prevPosition, r.position, buildings, 0.25);
        if (hit) {
          detonated = true;
          detPos = new THREE.Vector3(hit.x, hit.y, hit.z);
          detReason = 'building';
        }
      }

      // 3. Terrain collision
      if (!detonated) {
        const gY = terrainHeight(r.position.x, r.position.z);
        if (Number.isFinite(gY) && r.position.y <= gY + 0.25) {
          detonated = true;
          detPos = new THREE.Vector3(r.position.x, gY, r.position.z);
          detReason = 'terrain';
        }
      }

      // 4. Max life expiry
      if (!detonated && r.age >= spec.maxLifeSeconds) {
        r.alive = false;
        continue;
      }

      if (detonated) {
        r.alive = false;
        events.push({
          type: 'rocketImpact',
          reason: detReason,
          rocketId: r.id,
          ownerId: r.ownerId,
          faction: r.faction,
          position: detPos.clone(),
        });

        // Blast & fragment splash damage to targets within fragmentRadiusM
        for (const target of targets) {
          if (!target?.alive || target.id === r.ownerId || (r.faction && target.faction === r.faction)) continue;
          const dist = detPos.distanceTo(target.position);
          if (dist > spec.fragmentRadiusM) continue;
          const falloff = dist <= spec.lethalRadiusM
            ? 1.0
            : Math.max(0, 1 - (dist - spec.lethalRadiusM) / (spec.fragmentRadiusM - spec.lethalRadiusM));
          const damage = spec.maxDamage * falloff;
          if (damage > 0.01) {
            events.push({
              type: 'rocketHit',
              rocketId: r.id,
              ownerId: r.ownerId,
              target,
              damage,
              distanceM: dist,
              position: detPos.clone(),
            });
          }
        }
      }
    }

    for (let i = this.rockets.length - 1; i >= 0; i--) {
      if (!this.rockets[i].alive) this.rockets.splice(i, 1);
    }
    return events;
  }
}
