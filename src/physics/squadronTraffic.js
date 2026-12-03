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

// Local traffic advisory in world metres. Only a closing pair with inadequate
// predicted clearance can override the pilot's existing flight plan.
export function separationGuidance(self, traffic) {
  let soonest = Infinity;
  let advisory = null;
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
    const right = new Vector3(Math.cos(self.heading), 0, Math.sin(self.heading));
    // When paths coincide, opposing traffic both turn right. For overtakes,
    // split by stable identity so two parallel aircraft choose opposite sides.
    const side = delta.dot(right);
    const coincidentTurn = self.velocity.dot(other.velocity) < 0 || self.key > other.key ? 1 : -1;
    const direction = Math.abs(side) > 1 ? -Math.sign(side) : coincidentTurn;
    soonest = time;
    advisory = {
      heading: self.heading + direction * Math.PI / 4,
      altitude: self.position.y, speed: self.velocity.length(), bankLimit: 50,
    };
  }
  return advisory;
}
