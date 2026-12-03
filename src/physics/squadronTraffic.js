import { Quaternion, Vector3 } from 'three';
import {
  AIRCRAFT_COLLISION_CONFIG, buildAddonCollisionProbes, segmentSegmentDistanceSq,
} from './CollisionDetector.js';

const identity = new Quaternion();
const addonShapes = new WeakMap();
const relativeStart = new Vector3(), relativeTravel = new Vector3(), closest = new Vector3();

export function trafficShape(config) {
  if (!config) return AIRCRAFT_COLLISION_CONFIG.C172;
  if (Object.hasOwn(AIRCRAFT_COLLISION_CONFIG, config.id)) return AIRCRAFT_COLLISION_CONFIG[config.id];
  if (addonShapes.has(config)) return addonShapes.get(config);
  const probes = Object.fromEntries(buildAddonCollisionProbes(config).map(p => [p.id, p]));
  const segments = [['nose', 'tail'], ['wingL', 'wingR'], ['tail', 'fin']].map(([a, b]) => ({
    p1: probes[a].pos, p2: probes[b].pos, radius: Math.max(probes[a].radius, probes[b].radius),
  }));
  const boundingRadius = Math.max(...segments.flatMap(s =>
    [Math.hypot(...s.p1) + s.radius, Math.hypot(...s.p2) + s.radius]));
  const shape = { boundingRadius, segments };
  addonShapes.set(config, shape);
  return shape;
}

function orientedCapsules(body) {
  const rotate = point => new Vector3(...point).applyQuaternion(body.quaternion ?? identity);
  const capsules = body.shape.segments.map(s => ({ p: rotate(s.p1), q: rotate(s.p2), r: s.radius }));
  for (const engine of body.shape.engines ?? []) {
    const p = rotate(engine.pos);
    capsules.push({ p, q: p, r: engine.radius });
  }
  return capsules;
}

// During one fixed step the capsule axes use the aircraft attitude at the end
// of the step. Translation is continuous for both aircraft, including overtakes.
export function sweptAircraftContact(a, b) {
  const start = relativeStart.subVectors(a.prevPosition, b.prevPosition);
  const travel = relativeTravel.subVectors(a.position, b.position).sub(start);
  const travelSq = travel.lengthSq();
  const nearest = travelSq ? Math.max(0, Math.min(1, -start.dot(travel) / travelSq)) : 0;
  if (closest.copy(start).addScaledVector(travel, nearest).lengthSq()
    > (a.shape.boundingRadius + b.shape.boundingRadius) ** 2) return null;

  const p = new Vector3(), q = new Vector3(), offset = new Vector3();
  const first = orientedCapsules(a), second = orientedCapsules(b);
  let contact = null;
  for (const ca of first) {
    for (const cb of second) {
      const at = t => {
        offset.copy(start).addScaledVector(travel, t);
        return segmentSegmentDistanceSq(p.copy(ca.p).add(offset), q.copy(ca.q).add(offset), cb.p, cb.q);
      };
      const radiusSq = (ca.r + cb.r) ** 2;
      let time = 0;
      if (at(0).distSq > radiusSq) {
        if (travelSq === 0) continue;
        // Squared distance between convex sets is convex along a translation.
        // Find an overlapping instant, then bisect for the first touch.
        let lo = 0, hi = contact?.time ?? 1;
        if (at(hi).distSq > radiusSq) {
          for (let i = 0; i < 32; i++) {
            const third = (hi - lo) / 3;
            if (at(lo + third).distSq <= at(hi - third).distSq) hi -= third;
            else lo += third;
          }
          hi = (lo + hi) / 2;
          if (at(hi).distSq > radiusSq + 1e-9) continue;
        }
        lo = 0;
        for (let i = 0; i < 20; i++) {
          const mid = (lo + hi) / 2;
          if (at(mid).distSq <= radiusSq + 1e-9) hi = mid;
          else lo = mid;
        }
        time = hi;
      }
      const { c1, c2 } = at(time);
      const position = b.prevPosition.clone().lerp(b.position, time)
        .add(new Vector3().copy(c1).lerp(c2, ca.r / (ca.r + cb.r)));
      contact = { time, position };
      if (time === 0) return contact;
    }
  }
  return contact;
}

// Separation turn model used to compare the two escape directions: the pilot
// holds course while rolling in, then turns at the advisory bank limit until
// the heading offset is reached. The other aircraft is assumed to fly straight.
const SEPARATION_TURN_RAD = Math.PI / 4;
const SEPARATION_BANK_DEG = 50;
const SEPARATION_ROLL_IN_SEC = 0.6;
const SEPARATION_PROBE_SEC = 5;
const SEPARATION_PROBE_STEP_SEC = 0.1;
// Escape directions closer than this are treated as equal.
const SEPARATION_TIE_M = 1;
const GRAVITY = 9.80665;

/** Closest distance in metres if `self` turns in `direction` (+1 right, -1 left). */
function probeClearance(self, other, direction) {
  let vx = self.velocity.x, vz = self.velocity.z;
  const vy = self.velocity.y;
  const speed = Math.max(30, Math.hypot(vx, vz));
  const turnRate = GRAVITY * Math.tan(SEPARATION_BANK_DEG * Math.PI / 180) / speed;
  let x = 0, y = 0, z = 0, turned = 0;
  const dx = other.position.x - self.position.x, dy = other.position.y - self.position.y;
  const dz = other.position.z - self.position.z;
  let closest = dx * dx + dy * dy + dz * dz;
  for (let t = SEPARATION_PROBE_STEP_SEC; t <= SEPARATION_PROBE_SEC + 1e-9; t += SEPARATION_PROBE_STEP_SEC) {
    if (t > SEPARATION_ROLL_IN_SEC && turned < SEPARATION_TURN_RAD) {
      const step = Math.min(turnRate * SEPARATION_PROBE_STEP_SEC, SEPARATION_TURN_RAD - turned) * direction;
      const cos = Math.cos(step), sin = Math.sin(step);
      [vx, vz] = [vx * cos - vz * sin, vx * sin + vz * cos];
      turned += Math.abs(step);
    }
    x += vx * SEPARATION_PROBE_STEP_SEC;
    y += vy * SEPARATION_PROBE_STEP_SEC;
    z += vz * SEPARATION_PROBE_STEP_SEC;
    const rx = dx + other.velocity.x * t - x, ry = dy + other.velocity.y * t - y;
    const rz = dz + other.velocity.z * t - z;
    closest = Math.min(closest, rx * rx + ry * ry + rz * rz);
  }
  return Math.sqrt(closest);
}

// Local traffic advisory in world metres. Only a closing pair with inadequate
// predicted clearance can override the pilot's existing flight plan.
//
// The turn direction is the one that keeps the pair further apart over the next
// few seconds, judged from where the other aircraft is now: turning toward the
// side of the predicted miss sent slowly converging pairs into each other.
// `memory` is the previous advisory's { otherKey, direction }; while the same
// aircraft stays the threat the pilot keeps that turn instead of reversing.
export function separationGuidance(self, traffic, memory = null) {
  let soonest = Infinity;
  let threat = null;
  for (const other of traffic) {
    if (other === self || !other.alive) continue;
    const delta = other.position.clone().sub(self.position);
    const relative = other.velocity.clone().sub(self.velocity);
    const closing = -delta.dot(relative);
    if (closing <= 0) continue;
    const time = closing / relative.lengthSq();
    if (time > 4 || time >= soonest) continue;
    const clearance = self.trafficRadius + other.trafficRadius + 8;
    if (delta.addScaledVector(relative, time).lengthSq() >= clearance ** 2) continue;
    soonest = time;
    threat = other;
  }
  if (!threat) return null;
  let direction = memory?.otherKey === threat.key ? memory.direction : 0;
  if (!direction) {
    const right = probeClearance(self, threat, 1), left = probeClearance(self, threat, -1);
    if (Math.abs(right - left) > SEPARATION_TIE_M) direction = right > left ? 1 : -1;
    // When both turns are equal, opposing traffic both turn right. For
    // overtakes, split by stable identity so the pair choose opposite sides.
    else direction = self.velocity.dot(threat.velocity) < 0 || self.key > threat.key ? 1 : -1;
  }
  return {
    heading: self.heading + direction * SEPARATION_TURN_RAD,
    altitude: self.position.y, speed: self.velocity.length(), bankLimit: SEPARATION_BANK_DEG,
    direction, otherKey: threat.key,
  };
}
