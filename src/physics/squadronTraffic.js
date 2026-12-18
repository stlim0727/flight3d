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

// Separation prediction. Both aircraft keep their current turn (from bank and
// speed) unless told otherwise; the escaping pilot rolls from its current bank
// into the advisory bank at the separation roll rate, then turns until the
// heading offset is reached.
const SEPARATION_TURN_RAD = Math.PI / 4;
const SEPARATION_BANK_DEG = 50;
// Separation is a reversal under load: pilots roll out of their current turn
// much faster than the default autoflight roll rate.
const SEPARATION_ROLL_RATE_DEG_S = 60;
const SEPARATION_REACTION_SEC = 0.2;
const SEPARATION_HORIZON_SEC = 4;
const SEPARATION_PROBE_SEC = 5;
const SEPARATION_STEP_SEC = 0.1;
const SEPARATION_MARGIN_M = 8;
// Escape directions closer than this are treated as equal.
const SEPARATION_TIE_M = 1;
// A held turn is reversed only when the other side is clearly better.
const SEPARATION_SWITCH_M = 10;
// Vertical escape: the advisory altitude moves this far away from the threat.
// Inside the level band the pair split by identity instead.
const SEPARATION_CLIMB_M = 100;
const SEPARATION_LEVEL_M = 3;
const GRAVITY = 9.80665;
const MAX_BANK_RAD = 80 * Math.PI / 180;

/** Bank in radians, positive with the right wing down; 0 without attitude. */
function bankOf(body) {
  const q = body.quaternion;
  if (!q) return 0;
  return Math.asin(Math.max(-1, Math.min(1, -2 * (q.x * q.y + q.w * q.z))));
}

/** Level-turn heading rate in rad/s for a bank; positive turns right. */
function turnRate(body, bank) {
  const speed = Math.max(30, Math.hypot(body.velocity.x, body.velocity.z));
  return GRAVITY * Math.tan(Math.max(-MAX_BANK_RAD, Math.min(MAX_BANK_RAD, bank))) / speed;
}

/** Steps a body along its velocity, turning at `rateAt(t)` rad/s. */
function flightPath(body, rateAt) {
  let x = body.position.x, y = body.position.y, z = body.position.z;
  let vx = body.velocity.x, vz = body.velocity.z, t = 0;
  const vy = body.velocity.y;
  return () => {
    const step = rateAt(t) * SEPARATION_STEP_SEC;
    if (step) {
      const cos = Math.cos(step), sin = Math.sin(step);
      [vx, vz] = [vx * cos - vz * sin, vx * sin + vz * cos];
    }
    x += vx * SEPARATION_STEP_SEC;
    y += vy * SEPARATION_STEP_SEC;
    z += vz * SEPARATION_STEP_SEC;
    t += SEPARATION_STEP_SEC;
    return { x, y, z };
  };
}

const holdTurn = body => {
  const rate = turnRate(body, bankOf(body));
  return () => rate;
};

/** Rate profile of a separation turn in `direction` (+1 right, -1 left). */
function separationTurn(body, direction) {
  const from = bankOf(body);
  const to = direction * SEPARATION_BANK_DEG * Math.PI / 180;
  const rollSec = Math.abs(to - from) / (SEPARATION_ROLL_RATE_DEG_S * Math.PI / 180);
  let turned = 0;
  return t => {
    const progress = Math.max(0, Math.min(1, (t - SEPARATION_REACTION_SEC) / Math.max(1e-6, rollSec)));
    let rate = turnRate(body, from + (to - from) * progress);
    if (progress === 1 && turned >= SEPARATION_TURN_RAD) rate = 0;
    turned += Math.abs(rate) * SEPARATION_STEP_SEC;
    return rate;
  };
}

/**
 * First time within `horizon` seconds that the two paths close inside
 * `clearance` metres (Infinity if never), and their closest distance. A pair
 * that is opening while inside the clearance is not a conflict.
 */
function predictPass(self, selfRate, other, otherRate, horizon, clearance) {
  const mine = flightPath(self, selfRate), theirs = flightPath(other, otherRate);
  let previous = self.position.distanceTo(other.position);
  let closest = previous, first = Infinity;
  for (let t = SEPARATION_STEP_SEC; t <= horizon + 1e-9; t += SEPARATION_STEP_SEC) {
    const a = mine(), b = theirs();
    const distance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    if (distance < closest) closest = distance;
    if (distance < clearance && distance < previous && first === Infinity) first = t;
    previous = distance;
  }
  return { first, closest };
}

// Local traffic advisory in world metres. Only a pair with inadequate predicted
// clearance can override the pilot's existing flight plan. A pair is checked
// both on straight lines (closest approach within 4 s) and along both aircraft's
// current turns, since converging wingmen in opposite banks pass clear on
// straight lines until it is too late to roll out.
//
// The turn direction is the one that keeps the pair further apart over the next
// few seconds, judged from where the other aircraft is now: turning toward the
// side of the predicted miss sent slowly converging pairs into each other.
// The pilot also climbs away from traffic that is below and descends away
// from traffic above, judged from the current altitude difference, so a pair
// opens vertically as well as laterally.
//
// `memory` is the previous advisory's { otherKey, direction, vertical }; while
// the same aircraft stays the threat the pilot keeps that turn unless the other
// side has become clearly safer, and keeps the vertical sense, so the advisory
// does not reverse every sample.
export function separationGuidance(self, traffic, memory = null) {
  let soonest = Infinity;
  let threat = null;
  const selfSpeed = self.velocity.length();
  const nearby = [];
  for (const other of traffic) {
    if (other === self || !other.alive) continue;
    const delta = other.position.clone().sub(self.position);
    // Strike programs do not reciprocate the avoidance turn. Reserve one
    // decision interval of relative travel during a steep climbing intercept.
    const extra = other.strike && self.velocity.y > 10
      ? self.velocity.distanceTo(other.velocity) * SEPARATION_REACTION_SEC : 0;
    const clearance = self.trafficRadius + other.trafficRadius + SEPARATION_MARGIN_M + extra;
    const reach = (selfSpeed + other.velocity.length()) * SEPARATION_PROBE_SEC + clearance;
    if (delta.lengthSq() > reach ** 2) continue;
    nearby.push({ other, clearance });
    const relative = other.velocity.clone().sub(self.velocity);
    const closing = -delta.dot(relative);
    const speedSq = relative.lengthSq();
    let time = Infinity;
    if (closing > 0 && closing / speedSq <= SEPARATION_HORIZON_SEC) {
      const distanceSq = delta.lengthSq() - clearance ** 2;
      const discriminant = closing ** 2 - speedSq * distanceSq;
      if (discriminant > 0) {
        const entry = Math.max(0, distanceSq / (closing + Math.sqrt(discriminant)));
        if (entry <= SEPARATION_HORIZON_SEC) time = entry;
      }
    }
    // Compare entry times for both paths. A turning conflict can become
    // urgent before a straight-line conflict for the same pair.
    const turning = predictPass(self, holdTurn(self), other, holdTurn(other), SEPARATION_HORIZON_SEC,
      clearance);
    time = Math.min(time, turning.first);
    if (time >= soonest) continue;
    soonest = time;
    threat = other;
  }
  if (!threat) return null;
  const held = memory?.otherKey === threat.key ? memory : null;
  let direction = held?.direction ?? 0;
  // Judge each escape against every nearby aircraft, so dodging the threat
  // does not turn the pilot into someone else.
  const escape = side => Math.min(...nearby.map(({ other, clearance }) =>
    predictPass(self, separationTurn(self, side), other, holdTurn(other), SEPARATION_PROBE_SEC, 0).closest
    - clearance));
  if (direction && escape(-direction) > escape(direction) + SEPARATION_SWITCH_M) direction = -direction;
  if (!direction) {
    const right = escape(1), left = escape(-1);
    if (Math.abs(right - left) > SEPARATION_TIE_M) direction = right > left ? 1 : -1;
    // When both turns are equal, opposing traffic both turn right. For
    // overtakes, split by stable identity so the pair choose opposite sides.
    else direction = self.velocity.dot(threat.velocity) < 0 || self.key > threat.key ? 1 : -1;
  }
  const above = threat.position.y - self.position.y;
  const vertical = held?.vertical || (Math.abs(above) > SEPARATION_LEVEL_M ? -Math.sign(above)
    : self.key > threat.key ? 1 : -1);
  return {
    heading: self.heading + direction * SEPARATION_TURN_RAD,
    altitude: self.position.y + vertical * SEPARATION_CLIMB_M, speed: selfSpeed, bankLimit: SEPARATION_BANK_DEG,
    rollRateLimit: SEPARATION_ROLL_RATE_DEG_S, direction, vertical, otherKey: threat.key,
  };
}
