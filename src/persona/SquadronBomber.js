import { MathUtils, Vector3 } from 'three';

const { clamp, degToRad } = MathUtils;
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const headingOf = v => Math.atan2(v.x, -v.z);
const KNOTS_TO_MPS = 0.514444;
const DEFAULT_DIVE = Object.freeze({
  startRangeM: [600, 6000],
  releaseRangeM: [150, 1200],
  releaseAltitudeM: [80, 700],
  minimumAltitudeM: [60, 400],
  diveAngleDeg: [10, 70],
  speedStallFactor: [1.1, 3],
});

const finite = value => Number.isFinite(value);

function boundedPair(value, range, where, errors) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(finite)
    || value[0] < range[0] || value[0] > range[1]
    || value[1] < range[0] || value[1] > range[1] || value[0] >= value[1]) {
    errors.push(`${where} must be a bounded [min, max] range`);
  }
}

/** Validate the optional strike contract on a scenario formation. */
export function isBomberStrike(strike) {
  return Boolean(strike) && typeof strike === 'object' && !Array.isArray(strike)
    && ['vessel', 'group', 'world'].includes(strike.kind)
    && (strike.kind === 'world'
      ? ['x', 'y', 'z'].every(axis => finite(strike[axis]))
      : typeof strike.id === 'string' && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(strike.id))
    && (strike.offset === undefined || (Array.isArray(strike.offset) && strike.offset.length === 3
      && strike.offset.every(value => finite(value) && Math.abs(value) <= 5000)))
    && (strike.leadSeconds === undefined || (finite(strike.leadSeconds) && strike.leadSeconds >= 0 && strike.leadSeconds <= 30))
    && (strike.egressSeconds === undefined || (finite(strike.egressSeconds) && strike.egressSeconds >= 1 && strike.egressSeconds <= 120));
}

/** Validate a bounded bomber profile without imposing dogfight fields. */
export function isBomberPilotProfile(profile, errors = []) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return false;
  const control = profile.control;
  if (!control || typeof control !== 'object' || Array.isArray(control)
    || !finite(control.bankLimitDeg) || control.bankLimitDeg < 1 || control.bankLimitDeg > 89
    || !finite(control.loadLimitG) || control.loadLimitG < 1 || control.loadLimitG > 12
    || !finite(control.pitchRateLimitDegS) || control.pitchRateLimitDegS < 1 || control.pitchRateLimitDegS > 180
    || !finite(control.smoothSeconds) || control.smoothSeconds < 0.01 || control.smoothSeconds > 10
    || !finite(control.vibrationRms) || control.vibrationRms < 0 || control.vibrationRms > 0.2) {
    errors.push('control');
  }
  if (!finite(profile.stallSpeedKnots) || profile.stallSpeedKnots < 1 || profile.stallSpeedKnots > 400) {
    errors.push('stallSpeedKnots');
  }
  if (finite(profile.cruiseStallFactor)
    && (profile.cruiseStallFactor < 1 || profile.cruiseStallFactor > 3)) errors.push('cruiseStallFactor');
  const dive = profile.dive ?? {};
  for (const [key, range] of Object.entries(DEFAULT_DIVE)) boundedPair(dive[key], range, `dive.${key}`, errors);
  if (Array.isArray(dive.startRangeM) && Array.isArray(dive.releaseRangeM)
    && dive.startRangeM.length === 2 && dive.releaseRangeM.length === 2
    && dive.startRangeM[0] <= dive.releaseRangeM[0]) {
    errors.push('dive.startRangeM must exceed dive.releaseRangeM');
  }
  if (Array.isArray(dive.releaseAltitudeM) && Array.isArray(dive.minimumAltitudeM)
    && dive.releaseAltitudeM.length === 2 && dive.minimumAltitudeM.length === 2
    && dive.releaseAltitudeM[0] < dive.minimumAltitudeM[0]) {
    errors.push('dive.releaseAltitudeM must not be below dive.minimumAltitudeM');
  }
  return errors.length === 0;
}

/** Fill absent bomber tuning with bounded defaults. */
export function bomberPilotProfile(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
  if (!isBomberPilotProfile(profile)) return null;
  return {
    ...profile,
    stallSpeedKnots: profile.stallSpeedKnots,
    cruiseStallFactor: profile.cruiseStallFactor ?? 1.6,
    dive: Object.fromEntries(Object.entries(DEFAULT_DIVE).map(([key, range]) => [key, profile.dive?.[key] ?? range])),
  };
}

export function resolveFormationReference(strike, vessels = [], targets = []) {
  if (!strike) return null;
  let point = null;
  if (strike.kind === 'world') {
    point = { x: strike.x, y: strike.y, z: strike.z };
  } else if (strike.kind === 'vessel') {
    const vessel = vessels
      .find(item => item?.id === strike.id);
    if (vessel) point = { ...vessel.position, headingDeg: vessel.headingDeg };
  } else if (strike.kind === 'group') {
    const group = targets
      .find(target => target?.groupId === strike.id && target.alive);
    if (group) point = { x: group.position.x, y: group.position.y, z: group.position.z };
  }
  if (point && Array.isArray(strike.offset)) {
    const rad = degToRad(point.headingDeg ?? 0);
    const [x, y, z] = strike.offset;
    point = {
      x: point.x + x * Math.cos(rad) + z * Math.sin(rad),
      y: point.y + y,
      z: point.z - x * Math.sin(rad) + z * Math.cos(rad),
    };
  }
  return point;
}

/**
 * Strike pilot: navigates to a declared target, dives within the aircraft's
 * bounded envelope, releases from geometry, then returns along its approach.
 * It deliberately never observes fighters or fires guns.
 */
export class SquadronBomberPilot {
  constructor(profile, slot, seed, course, altitude, speed, offset, strike = null) {
    Object.assign(this, { profile: bomberPilotProfile(profile), slot, seed, course, altitude, speed, offset });
    if (!this.profile) throw new TypeError('invalid bomber pilot profile');
    this.strike = isBomberStrike(strike) ? strike : null;
    this.mode = this.strike ? 'ingress' : 'formation';
    this.release = false;
    this.releaseStatus = 'no-strike-target';
    this.releasedAt = null;
    this.releaseRangeM = null;
    this.egressHeading = wrap(course + Math.PI);
    this.approach = null;
    this.target = null;
  }

  /** Resolve the declared strike reference from world state. */
  observe() {
    // Strike pilots intentionally do not track fighter contacts.
    this.contact = null;
    this.fresh = false;
    this.lastContact = null;
  }

  setTarget(world = {}, sim = {}) {
    const strike = this.strike;
    if (!strike) {
      this.target = null;
      return null;
    }
    const point = resolveFormationReference(strike, sim.addonVessels?.vessels ?? world.vessels,
      sim.missileCombat?.targets ?? world.targets);
    this.target = point ? new Vector3(point.x, point.y, point.z) : null;
    if (!this.target) this.mode = 'formation';
    return this.target;
  }

  updateTarget(self, time) {
    if (!this.strike) return null;
    const age = this.releasedAt === null ? 0 : Math.max(0, time - this.releasedAt);
    if (age > (this.strike.egressSeconds ?? 30) || !this.target) return this.target;
    // A moving vessel keeps its declaration authoritative until the jet turns away.
    if (this.strike.kind === 'vessel' && age < 3) this.setTarget(this._world, this._sim);
    return this.target;
  }

  guidance(self, leader, time, world = {}, sim = {}) {
    this._world = world;
    this._sim = sim;
    const stall = this.profile.stallSpeedKnots * KNOTS_TO_MPS;
    const cruise = Math.max(stall * this.profile.cruiseStallFactor, this.speed);
    const target = this.updateTarget(self, time);
    if (!target) {
      this.mode = 'formation';
      return this.formationGuidance(self, leader, stall);
    }
    const delta = target.clone().sub(self.position);
    const range = Math.hypot(delta.x, delta.z);
    if (this.releasedAt !== null && time - this.releasedAt >= (this.strike.egressSeconds ?? 30)) {
      this.mode = 'egress';
      return { heading: this.egressHeading, altitude: Math.max(self.position.y, this.altitude),
        speed: cruise, bankLimit: this.profile.control.bankLimitDeg };
    }
    if (this.releasedAt !== null) {
      this.mode = 'egress';
      return { heading: headingOf(delta), altitude: Math.max(self.position.y, target.y + 250),
        speed: cruise, bankLimit: this.profile.control.bankLimitDeg };
    }
    if (!this.approach && range < this.profile.dive.startRangeM[0]) {
      this.approach = { heading: self.heading, bearing: headingOf(delta) };
    }
    const dive = this.profile.dive;
    const speed = clamp(this.speed + 4, stall * dive.speedStallFactor[0], stall * dive.speedStallFactor[1]);
    if (range <= dive.startRangeM[0]) {
      this.mode = 'dive';
      const releaseAltitude = (dive.releaseAltitudeM[0] + dive.releaseAltitudeM[1]) / 2;
      const altitude = clamp(target.y + releaseAltitude, target.y + dive.minimumAltitudeM[0],
        target.y + dive.releaseAltitudeM[1]);
      return { heading: headingOf(delta), altitude,
        speed, bankLimit: Math.min(this.profile.control.bankLimitDeg, 35), aim: delta };
    }
    this.mode = 'ingress';
    return { heading: headingOf(delta), altitude: Math.max(self.altitude * 0.6, target.y + 600),
      speed: cruise, bankLimit: this.profile.control.bankLimitDeg };
  }

  formationGuidance(self, leader, stall) {
    if (!leader || leader.key === self.key) {
      return { heading: this.course, altitude: this.altitude, speed: this.speed, bankLimit: 25 };
    }
    const slot = this.offset.clone().sub(leader.offset).applyAxisAngle(new Vector3(0, 1, 0), this.course - leader.heading);
    const error = leader.position.clone().add(slot).sub(self.position);
    const forward = new Vector3(Math.sin(leader.heading), 0, -Math.cos(leader.heading));
    const right = new Vector3(-forward.z, 0, forward.x);
    return {
      heading: leader.heading + clamp(error.dot(right) * 0.003, -0.7, 0.7),
      altitude: leader.position.y + slot.y,
      speed: clamp(leader.velocity.length() + error.dot(forward) * 0.12, stall * 1.5, this.speed + 28),
      bankLimit: Math.min(this.profile.control.bankLimitDeg, 35),
    };
  }

  /**
   * Autonomous release from target geometry. Returns true once per formation
   * member; no board-game payload token or scripted release time is consulted.
   */
  releaseDecision(self, time) {
    const target = this.target;
    const dive = this.profile.dive;
    if (!target || this.releasedAt !== null) {
      this.releaseStatus = this.releasedAt === null ? 'no-strike-target' : 'already-released';
      return false;
    }
    const delta = target.clone().sub(self.position);
    const range = Math.hypot(delta.x, delta.z);
    this.releaseRangeM = range;
    this.releaseStatus = 'outside-release-envelope';
    if (range < dive.releaseRangeM[0] || range > dive.releaseRangeM[1]) return false;
    if (self.position.y < target.y + dive.minimumAltitudeM[0]
      || self.position.y > target.y + dive.releaseAltitudeM[1]) return false;
    const forward = new Vector3(Math.sin(self.heading), 0, -Math.cos(self.heading));
    const horizontal = delta.clone().setY(0).normalize();
    const previousRange = this.releaseRangeM;
    this.releaseRangeM = range;
    if (Number.isFinite(previousRange) && range > previousRange + 25) {
      this.releaseStatus = 'off-target';
      return false;
    }
    if (forward.dot(horizontal) < Math.cos(degToRad(120))) {
      this.releaseStatus = 'off-target';
      return false;
    }
    this.releasedAt = time;
    this.release = true;
    this.mode = 'egress';
    this.releaseStatus = 'released';
    return true;
  }

  trigger() {
    // Strike aircraft never use fighter gun trigger behavior.
    return false;
  }
}
