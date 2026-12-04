import * as THREE from 'three';
import { BODY_DAMAGE_LIMITS, bodyDamageState } from './bodyDamage.js';

/**
 * Survivable obstacle contact (#1297): a part that meets a building or tree
 * takes a bounded impulse at the contact point and lasting damage, and the
 * flight continues until that damage says the part has failed. Direct hits
 * arrive at the same model with closing speeds far past the part's fatal limit.
 *
 * Gameplay calibration after Rolandjg/fableflight `plane.rs` (`trees`, `dent`,
 * `crumple_offset`), not certification or crash-test data.
 */
export const OBSTACLE_CONTACT = Object.freeze({
  // Most CG velocity change one contact impulse may deliver (m/s).
  maxDeltaV: 3,
  // Coulomb friction of a crushing aluminium skin along a glazed or rendered
  // façade, as a share of the normal impulse.
  friction: 0.15,
  // Friction work (J) that wears a part from intact to failed against a rigid
  // surface: unloaded contact, with no normal impulse, cannot wear it.
  scrapeEnergy: 250000,
  // Most a rigid contact may push the airframe out of the obstacle per step (m).
  maxCorrectionM: 0.6,
  // Inside this share of the crown radius (plus probe), a part meets the trunk.
  treeCore: 0.45,
  // Share of speed foliage takes from a 1100 kg aircraft (fableflight: 8 %).
  treeSpeedLoss: 0.08,
  // Most of the contact point's own momentum foliage may take in one brush.
  treeContactShare: 0.1,
  // Damage from one pass through foliage at 45 m/s; scales with speed squared.
  treeScrape: 0.14,
  // Share of the contact speed that crumples a part pushed through foliage.
  treeDentShare: 0.12,
  // Deceleration a crushing structure holds, in g, at the reference size
  // (fableflight: 30 g for a light airframe; a wingtip or tail gives sooner).
  crushG: Object.freeze({ wingL: 12, wingR: 12, tail: 12, default: 30 }),
  maxDents: 4,
  // An obstacle is forgotten this long after a part last overlapped it (s).
  memorySeconds: 1,
});

/** Collision probe → body damage zone read by the aerodynamic and engine models. */
export const PROBE_DAMAGE_ZONE = Object.freeze({
  nose: 'nose',
  tail: 'tail',
  fin: 'tail',
  wingL: 'wingL',
  wingR: 'wingR',
  engineL: 'engineL',
  engineR: 'engineR',
  belly: 'belly',
});

const G = 9.81;
const inverse = new THREE.Quaternion();
const normalBody = new THREE.Vector3();
const localArm = new THREE.Vector3();
const arm = new THREE.Vector3();
const omegaWorld = new THREE.Vector3();
const contactVelocity = new THREE.Vector3();
const tangent = new THREE.Vector3();
const direction = new THREE.Vector3();
const torque = new THREE.Vector3();
const scratch = new THREE.Vector3();
const delta = new THREE.Vector3();

/** Impact damage from a closing speed, on the same scale as ground body contact. */
export function closingDamage(closing, limits) {
  return Math.max(0, closing * closing - limits.impact ** 2) / (limits.fatalImpact ** 2 - limits.impact ** 2);
}

/** Effective inverse mass of the airframe for an impulse along `dirWorld` at `localArmBody`. */
function inverseEffectiveMass(body, dirWorld, armBody) {
  scratch.copy(dirWorld).applyQuaternion(inverse);
  torque.copy(armBody).cross(scratch);
  const ii = body.inverseInertia;
  return 1 / body.mass + torque.x ** 2 * ii.x + torque.y ** 2 * ii.y + torque.z ** 2 * ii.z;
}

/** Apply impulse `magnitude` along `dirWorld` at `armBody`, as the core contact constraint does. */
function applyImpulse(body, dirWorld, armBody, magnitude) {
  if (!(magnitude > 0)) return;
  body.linearVelocity.addScaledVector(dirWorld, magnitude / body.mass);
  scratch.copy(dirWorld).applyQuaternion(inverse);
  torque.copy(armBody).cross(scratch);
  const ii = body.inverseInertia;
  body.angularVelocity.x += torque.x * ii.x * magnitude;
  body.angularVelocity.y += torque.y * ii.y * magnitude;
  body.angularVelocity.z += torque.z * ii.z * magnitude;
}

/**
 * Damage the airframe keeps from obstacle contacts: per-zone damage lives in
 * the gear's `bodyDamage` (already read by the flight model); this holds the
 * permanent dents shared by the drawn model and the collision probes, how deep
 * each part already is in a tree, and which parts touched which obstacle last
 * step (a continuing scrape is not a new strike).
 */
export class ObstacleContactState {
  constructor(config = OBSTACLE_CONTACT) {
    this.config = config;
    this.dents = [];
    this.obstacles = new Map();
    this.version = 0;
  }

  reset() {
    if (this.dents.length) this.version++;
    this.dents.length = 0;
    this.obstacles.clear();
  }

  /**
   * Displacement of body-frame point `point` by the recorded dents, as
   * fableflight's `crumple_offset`: smoothstep falloff to each dent's radius.
   */
  offsetAt(point, out = new THREE.Vector3()) {
    out.set(0, 0, 0);
    for (const dent of this.dents) {
      const t = THREE.MathUtils.clamp(1 - delta.copy(point).sub(dent.center).length() / dent.radius, 0, 1);
      if (t > 0) out.addScaledVector(dent.direction, dent.depth * t * t * (3 - 2 * t));
    }
    return out;
  }

  /**
   * Add plastic damage near an existing dent, or start a new one. Repeated hits
   * deepen the same crush zone; a weaker separate tap cannot erase a deeper one.
   */
  recordDent(center, dir, radius, depth) {
    if (!(depth > 1e-3) || !(radius > 1e-3)) return false;
    depth = Math.min(depth, radius * 0.25);
    const near = this.dents.find(d => d.center.distanceTo(center) < (d.radius + radius) * 0.5);
    if (near) {
      const total = Math.min(near.depth + depth, Math.max(near.radius, radius) * 0.25);
      const weight = Math.max(near.depth, 0.01);
      near.center.multiplyScalar(weight).addScaledVector(center, depth).divideScalar(weight + depth);
      near.direction.multiplyScalar(near.depth).addScaledVector(dir, depth).normalize();
      near.radius = Math.max(near.radius, radius);
      near.depth = total;
    } else {
      if (this.dents.length >= this.config.maxDents) {
        let shallowest = 0;
        for (let i = 1; i < this.dents.length; i++) if (this.dents[i].depth < this.dents[shallowest].depth) shallowest = i;
        if (this.dents[shallowest].depth >= depth) return false;
        this.dents.splice(shallowest, 1);
      }
      this.dents.push({ center: center.clone(), direction: dir.clone().normalize(), radius, depth });
    }
    this.version++;
    return true;
  }

  /** Lasting dent from `speed` m/s of crushing, sized by the square-cube law (fableflight `dent`). */
  crumple(zone, center, dir, speed, scale) {
    if (!(speed > 0.5)) return false;
    const crushG = this.config.crushG[zone] ?? this.config.crushG.default;
    const depth = speed * speed * scale / (2 * crushG * G);
    const radius = Math.min((0.35 + 0.04 * speed) * scale, 0.9 * scale);
    return this.recordDent(center, dir, radius, depth);
  }

  /**
   * Resolve one obstacle contact on the airframe. Mutates the body's velocity,
   * angular velocity, position and zone damage unless the contact is fatal.
   *
   * contact: { type: 'TREE'|'BUILDING', obstacle, probeId, probeLocal, probeBase,
   *   probeRadius, normal (world, out of the obstacle), penetration (m), depthFraction }
   * body: { position, quaternion, linearVelocity, angularVelocity (body), mass,
   *   inverseInertia {x,y,z} (body), cg {x,y,z}, damage, dt, time, scale }
   */
  resolve(contact, body) {
    const zone = PROBE_DAMAGE_ZONE[contact?.probeId];
    const limits = zone && BODY_DAMAGE_LIMITS[zone];
    if (!limits || !body?.damage || !(zone in body.damage)) return { fatal: true, zone: zone ?? null };
    const cfg = this.config;
    const tree = contact.type === 'TREE';
    inverse.copy(body.quaternion).invert();
    normalBody.copy(contact.normal).applyQuaternion(inverse);
    // Contact point: the probe surface facing the obstacle, about the CG.
    localArm.copy(contact.probeLocal).addScaledVector(normalBody, -contact.probeRadius)
      .sub(scratch.set(body.cg?.x ?? 0, body.cg?.y ?? 0, body.cg?.z ?? 0));
    arm.copy(localArm).applyQuaternion(body.quaternion);
    omegaWorld.copy(body.angularVelocity).applyQuaternion(body.quaternion);
    contactVelocity.copy(omegaWorld).cross(arm).add(body.linearVelocity);
    const speed = contactVelocity.length();
    const closing = -contactVelocity.dot(contact.normal);
    const before = body.damage[zone];
    const time = Number.isFinite(body.time) ? body.time : 0;
    this.forget(time);
    let entry = this.obstacles.get(contact.obstacle);
    if (!entry) this.obstacles.set(contact.obstacle, entry = { levels: new Map(), touched: new Map(), time });
    entry.time = time;
    const lastTouch = entry.touched.get(contact.probeId);
    entry.touched.set(contact.probeId, time);
    // Contact that carries on from the previous step is the same strike sliding on.
    const fresh = !(lastTouch >= time - 2.5 * (body.dt || 1 / 120));

    if (tree) {
      const level = contact.depthFraction < cfg.treeCore ? 2 : 1;
      // Already through this tree's foliage: the part carries on through it.
      if (level <= (entry.levels.get(contact.probeId) ?? 0)) {
        return { fatal: false, quiet: true, zone, damage: before, state: bodyDamageState(before) };
      }
      entry.levels.set(contact.probeId, level);
      // A trunk or the heart of the crown shears the part off.
      const increment = level === 2 ? 1 : cfg.treeScrape * (speed / 45) ** 2;
      const after = Math.min(1, before + increment);
      if (after >= 1) {
        body.damage[zone] = 1;
        return { fatal: true, zone, closing, speed, damage: 1, state: 'failed', level };
      }
      // Foliage drag acts against the contact point's motion: the struck side
      // slows and the aircraft yaws toward it.
      let impulse = 0;
      if (speed > 0.1) {
        direction.copy(contactVelocity).multiplyScalar(-1 / speed);
        const effective = 1 / inverseEffectiveMass(body, direction, localArm);
        impulse = Math.min(
          body.mass * cfg.treeSpeedLoss * Math.cbrt(1100 / body.mass) * speed,
          cfg.treeContactShare * effective * speed,
          body.mass * cfg.maxDeltaV,
        );
        applyImpulse(body, direction, localArm, impulse);
      }
      body.damage[zone] = after;
      // Pushed back against the motion, a little in from the side it brushed.
      const dentDir = scratch.copy(contactVelocity).applyQuaternion(inverse).normalize().multiplyScalar(-1)
        .addScaledVector(normalBody, 0.4).normalize();
      const dented = this.crumple(zone, contact.probeBase, dentDir, cfg.treeDentShare * speed, body.scale ?? 1);
      return this.outcome(zone, before, after, { closing, speed, impulse, dented, level, fresh: true });
    }

    // Bounded inelastic impulse along the normal, then friction against the slip.
    tangent.copy(contactVelocity).addScaledVector(contact.normal, closing);
    const slip = tangent.length();
    let impulse = 0;
    let friction = 0;
    if (closing > 0) {
      impulse = Math.min(closing / inverseEffectiveMass(body, contact.normal, localArm), body.mass * cfg.maxDeltaV);
      if (slip > 0.05) {
        direction.copy(tangent).multiplyScalar(-1 / slip);
        friction = Math.min(cfg.friction * impulse, slip / inverseEffectiveMass(body, direction, localArm));
      }
    }
    const increment = (closing > 0 ? closingDamage(closing, limits) : 0) + friction * slip / cfg.scrapeEnergy;
    const after = Math.min(1, before + increment);
    if (after >= 1) {
      body.damage[zone] = 1;
      return { fatal: true, zone, closing, speed, damage: 1, state: 'failed' };
    }
    applyImpulse(body, contact.normal, localArm, impulse);
    if (friction > 0) applyImpulse(body, direction, localArm, friction);
    if (contact.penetration > 0) {
      body.position.addScaledVector(contact.normal, Math.min(contact.penetration, cfg.maxCorrectionM));
    }
    body.damage[zone] = after;
    // Pushed in along the contact force, leaning back against the slide.
    const dentDir = scratch.copy(normalBody);
    if (slip > 0.05) dentDir.addScaledVector(direction.copy(tangent).applyQuaternion(inverse).normalize(), -0.4);
    dentDir.normalize();
    const dented = this.crumple(zone, contact.probeBase, dentDir, Math.max(0, closing), body.scale ?? 1);
    return this.outcome(zone, before, after, { closing, speed, impulse: impulse + friction, dented, fresh });
  }

  outcome(zone, before, after, extra) {
    const stateBefore = bodyDamageState(before);
    const state = bodyDamageState(after);
    return { fatal: false, quiet: false, zone, damage: after, state, stateChanged: state !== stateBefore, ...extra };
  }

  forget(time) {
    for (const [obstacle, entry] of this.obstacles) {
      if (time - entry.time > this.config.memorySeconds || time < entry.time) this.obstacles.delete(obstacle);
    }
  }
}
