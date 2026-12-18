import { MathUtils, Vector3 } from 'three';

const { clamp, degToRad, radToDeg } = MathUtils;
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const headingOf = v => Math.atan2(v.x, -v.z);
export const DOGFIGHT_SAMPLE_SEC = 0.2;
const LOOKOUT_HALF_ANGLE = degToRad(115);
const CONTACT_PREDICTION_SEC = 3;
const MERGE_HEADING_PREDICTION_SEC = 15;
const MERGE_ALTITUDE_PREDICTION_SEC = 28;
export const WITHDRAW_DAMAGE = 0.8;
const TRACK_VELOCITY_SMOOTHING = 0.1;
const PURSUIT_STANDOFF_M = 400;
const PREDICTIVE_BURST_SEC = 0.14;
const ESCORT_SCREEN_M = 1000;
const SEARCH_SWEEP_RAD = degToRad(55);
const GUNNERY = {
  trackRangeM: 650,
  acceptanceM: 5,
  acceptanceDeg: 4,
  stableSec: 0.4,
  headingGain: 0.0016,
  altitudeGain: 0.35,
  closureMaxMps: 120,
  closureGain: 0.35,
  minimumClosureMps: 0,
  maxClosureBoostMps: 30,
  maxFireRangeM: 900,
  maxLeadBiasDeg: 2.5,
  sightHeadingGain: 0,
  sightAltitudeGain: 0,
  maxSightCorrectionM: 40,
  maxSightCorrectionDeg: 3,
  sightFollowSecureSec: 0,
  burstFeedbackSec: 1.5,
  unproductiveAfterMisses: 2,
  unproductiveSec: 6,
};

// The sight reports lead relative to the contact. Fire authorization needs error relative to the nose.
function ballisticAlignment(self, sight) {
  if (!sight?.inRange || !sight.point || !Number.isFinite(sight.rangeM)) return null;
  const offset = sight.point.clone().sub(self.position).applyQuaternion(self.quaternion.clone().invert());
  return { ...sight, rightM: offset.x, upM: offset.y, forwardM: -offset.z, missM: Math.hypot(offset.x, offset.y) };
}

function gunnery(profile) {
  return { ...GUNNERY, ...(profile?.gunnery ?? {}) };
}

export function canFightDogfight(target) {
  return target.alive && target.damage < WITHDRAW_DAMAGE
    && target.localizedDamage?.wingLossSeconds == null && target.dogfightCannon?.rounds > 0;
}

function noise(seed, sample, slot) {
  let bits = Math.imul(seed ^ sample, 1597334677) ^ Math.imul(slot, 3812015801);
  bits = Math.imul(bits ^ (bits >>> 16), 2246822519);
  return ((bits ^ (bits >>> 13)) >>> 0) / 0xffffffff * 2 - 1;
}

/**
 * Noise seed for one formation pilot. A seeded scenario mixes its seed with the
 * pilot key, so changing the scenario seed changes every pilot's perception and
 * reactions. Unseeded scenarios keep the slot-derived seed.
 */
export function pilotNoiseSeed(scenarioSeed, key) {
  if (!Number.isSafeInteger(scenarioSeed)) return key * 37;
  let bits = Math.imul(scenarioSeed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(key, 0xc2b2ae35);
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d);
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b);
  return (bits ^ (bits >>> 16)) >>> 0;
}

export class SquadronDogfightPilot {
  constructor(profile, slot, seed, course, altitude, speed, offset) {
    Object.assign(this, { profile, slot, seed, course, altitude, speed, offset });
    this.tracks = new Map();
    this.lastContact = null;
    this.call = null;
    this.pendingCalls = new Map();
    this.assignments = new Map();
    this.mode = 'formation';
    // Escape held by the current separation advisory: { otherKey, direction, vertical }.
    this.separationTurn = null;
    this.shotUntil = 0;
    this.nextBurst = 0;
    this.lastFireAlignment = null;
    this.firstPassContact = null;
    this.firstPassUntil = -Infinity;
    this.firstPassStartedAt = null;
    this.breakUntil = 0;
    this.extendUntil = 0;
    this.sightError = null;
    this.sightSince = -Infinity;
    this.solutionSince = -Infinity;
    this.burst = null;
    this.pendingBursts = [];
    this.leadBiasDeg = 0;
    this.missStreaks = new Map();
    this.unproductiveUntil = new Map();
    this.closureMps = null;
    this.targetSwitchReason = null;
  }

  contactClosure(self, contact) {
    const relativeVelocity = contact.velocity.clone().sub(self.velocity);
    const bearing = contact.position.clone().sub(self.position).normalize();
    return -relativeVelocity.dot(bearing);
  }

  updateSight(self, sight, time) {
    const settings = gunnery(this.profile);
    if (!sight || !sight.inRange) {
      this.sightError = null;
      this.sightSince = -Infinity;
      this.solutionSince = -Infinity;
      return null;
    }
    if (this.sightKey !== sight.key || time - this.sightSince > 0.6) {
      this.sightKey = sight.key;
      this.sightSince = time;
      this.solutionSince = time;
    }
    const smoothing = 1 - Math.exp(-DOGFIGHT_SAMPLE_SEC / 0.25);
    this.sightError = this.sightError
      ? {
        rightM: MathUtils.lerp(this.sightError.rightM, sight.rightM, smoothing),
        upM: MathUtils.lerp(this.sightError.upM, sight.upM, smoothing),
      }
      : { rightM: sight.rightM, upM: sight.upM };
    if (sight.missM > settings.acceptanceM * 1.5) this.solutionSince = time;
    return this.sightError;
  }

  resolveBursts(time, bullets) {
    // Apply miss streaks in firing order, even if a newer burst lands first.
    while (this.pendingBursts.length) {
      const burst = this.pendingBursts[0];
      if (time < burst.readyAt || bullets.some(bullet => bullet.burst === burst)) return;
      this.pendingBursts.shift();
      if (this.burst === burst) this.burst = null;
      if (burst.rounds) this.recordBurstOutcome(time, burst);
    }
  }

  recordBurstOutcome(time, burst) {
    const settings = gunnery(this.profile);
    const { key, hits, startError } = burst;
    if (hits === 0) {
      this.leadBiasDeg = clamp(this.leadBiasDeg + startError * 0.01,
        -settings.maxLeadBiasDeg, settings.maxLeadBiasDeg);
    } else {
      this.leadBiasDeg *= 0.5;
    }
    if (time - this.sightSince > settings.burstFeedbackSec) this.leadBiasDeg *= 0.9;
    const streak = hits > 0 ? 0 : (this.missStreaks.get(key) ?? 0) + 1;
    this.missStreaks.set(key, streak);
    if (hits > 0) this.unproductiveUntil.delete(key);
    else if (streak >= settings.unproductiveAfterMisses) {
      this.unproductiveUntil.set(key, time + settings.unproductiveSec);
    }
  }

  observe(self, aircraft, time, sample) {
    const { perception, reactionSec } = this.profile;
    for (const other of aircraft) {
      if (!other.alive || other.faction === self.faction) continue;
      const delta = other.position.clone().sub(self.position);
      const range = delta.length();
      const bearing = headingOf(delta);
      if (range > perception.opticalRangeM || Math.abs(wrap(bearing - self.heading)) > LOOKOUT_HALF_ANGLE) continue;
      const previous = this.tracks.get(other.key);
      const track = previous && time - previous.seen <= perception.contactTtlSec ? previous : null;
      // A slowly changing visual bias preserves motion cues across samples.
      const bearingNoise = 0.7 * noise(this.seed, 0, other.key) + 0.3 * noise(this.seed, sample, other.key);
      const rangeNoise = 0.8 * noise(this.seed + 1, 0, other.key) + 0.2 * noise(this.seed + 1, sample, other.key);
      const error = bearingNoise * degToRad(perception.opticalBearingErrorDeg);
      const measuredRange = range * (1 + 0.06 * rangeNoise);
      const measured = self.position.clone().add(delta.normalize().applyAxisAngle(UP, -error).multiplyScalar(measuredRange));
      this.tracks.set(other.key, {
        key: other.key,
        strikePending: other.strikePending,
        first: track?.sample === sample - 1 ? track.first : time,
        seen: time,
        sample,
        position: measured,
        initialBelowM: track?.initialBelowM ?? self.position.y - measured.y,
        range: measuredRange,
        bearing: wrap(bearing + error),
        velocity: track?.sample === sample - 1
          ? track.velocity.clone().lerp(measured.clone().sub(track.position).multiplyScalar(1 / DOGFIGHT_SAMPLE_SEC).clampLength(0, 180), TRACK_VELOCITY_SMOOTHING)
          : new Vector3(),
        ...(track?.confirmed ? { confirmed: true } : {}),
      });
    }
    for (const [key, track] of this.tracks) {
      if (time - track.seen > perception.contactTtlSec) {
        this.tracks.delete(key);
        continue;
      }
      const delay = reactionSec.nominal + (reactionSec.startleMaximum - reactionSec.nominal)
        * (noise(this.seed, Math.round(track.first / DOGFIGHT_SAMPLE_SEC), key) + 1) * 0.5;
      if (track.sample === sample && time - track.first >= delay) track.confirmed = true;
    }
    const confirmed = [...this.tracks.values()].filter(track => track.confirmed);
    const fresh = confirmed.filter(track => track.sample === sample);
    // Pairs distribute their attention across the visible contacts.
    const settings = gunnery(this.profile);
    for (const [key, until] of this.unproductiveUntil) if (time >= until) this.unproductiveUntil.delete(key);
    const score = track => {
      const closure = this.contactClosure(self, track);
      let value = 1 / Math.max(50, track.range) + Math.max(0, closure) * 0.002;
      if (closure < settings.minimumClosureMps) value -= 0.01;
      return value;
    };
    fresh.sort((a, b) => score(b) - score(a) || a.range - b.range || a.key - b.key);
    const productive = fresh.filter(track => !this.unproductiveUntil.has(track.key));
    const available = productive.length ? productive : fresh;
    const strikes = this.intercept ? available.filter(track => track.strikePending) : [];
    const candidates = strikes.length ? strikes : available;
    // Use only confirmed visual tracks. Keep pairs together unless another
    // visible threat is closing on the leader or a target already has a pair.
    this.updateCalls(time);
    const group = aircraft.filter(a => a.alive && a.groupId === self.groupId && a.faction === self.faction);
    const rank = group.findIndex(a => a.key === self.key);
    const leader = rank % 2 === 1 ? group[rank - 1] : null;
    const coordinated = (this.intercept || this.escort) && self.groupId && rank >= 0;
    const cover = coordinated && leader && self.position.distanceTo(leader.position) < perception.opticalRangeM
      && !strikes.length && candidates.find(track => {
        const offset = leader.position.clone().sub(track.position);
        return offset.length() < 600 && track.velocity.dot(offset) > 0;
      });
    const seniors = group.slice(0, rank);
    const crowded = track => seniors.filter(a => this.assignments.get(a.key)?.key === track.key).length >= 2;
    const free = coordinated && !strikes.length ? candidates.filter(track => !crowded(track)) : [];
    const pool = free.length ? free : candidates;
    const pair = this.assignmentIndex ?? Math.floor((coordinated ? rank : this.slot) / 2);
    const assigned = pool.length ? pool[pair % pool.length] : null;
    // Hold a visible assignment through noisy frame-to-frame closure changes.
    const retained = candidates.find(track => track.key === this.lastContact?.key);
    const selected = retained ?? (cover && pool.includes(cover) ? cover : assigned);
    if (selected && selected.key !== this.lastContact?.key) {
      this.targetSwitchReason = this.unproductiveUntil.has(this.lastContact?.key)
        ? 'unproductive' : 'better-geometry';
      this.sightSince = -Infinity;
      this.solutionSince = -Infinity;
      this.sightError = null;
    }
    if (selected) {
      this.lastContact = selected;
      const turn = wrap(selected.bearing - self.heading);
      if (Math.abs(turn) > degToRad(12)) this.searchSide = Math.sign(turn);
    }
    if (this.lastContact) {
      const tracked = aircraft.find(other => other.key === this.lastContact.key);
      if ((tracked && !tracked.alive) || time - this.lastContact.seen > 20) {
        this.lastContact = null;
      }
    }
    this.contact = selected ?? confirmed.find(track => track.key === this.lastContact?.key) ?? null;
    this.fresh = Boolean(selected);
  }

  receiveCall(sender, call) {
    this.pendingCalls.set(sender, call);
  }

  updateCalls(time) {
    for (const [key, call] of this.assignments) if (time >= call.expires) this.assignments.delete(key);
    for (const [sender, call] of this.pendingCalls) {
      if (time < call.ready) continue;
      this.pendingCalls.delete(sender);
      if (call.key != null && time < call.expires) this.assignments.set(sender, call);
      if (time < call.expires && call.observedAt > (this.call?.observedAt ?? -Infinity)) this.call = call;
    }
  }

  // A bounded game turn breaks an unproductive chase. A shot, a lost contact
  // or a different assignment starts a fresh turn; no hidden tracks are used.
  // Intercept fighters are exempt: their assignment is the raid itself, and a
  // regroup timer that pulls them back every turn would keep them outside gun
  // range for the whole staged launch.
  raidRegroup(self, leader, time) {
    if (!self.canFight || this.intercept) return null;
    if (time < (this.regroupUntil ?? 0)) {
      this.mode = 'rejoin';
      return this.formationGuidance(self, leader);
    }
    if (!this.fresh || this.chaseKey !== this.contact?.key || this.shotUntil >= time) {
      this.chaseSince = time;
      this.chaseKey = this.contact?.key;
    }
    this.chaseSince ??= time;
    if (!this.fresh || time - this.chaseSince < 12 + this.slot % 4) return null;
    this.regroupUntil = time + 5;
    this.chaseSince = this.regroupUntil;
    this.mode = 'rejoin';
    return this.formationGuidance(self, leader);
  }

  guidance(self, leader, time, sight = null, strike = null) {
    this.updateCalls(time);
    const contact = this.fresh ? this.contact : null;
    const { guidance, stallSpeedKnots, control } = this.profile;
    const { extension } = guidance;
    const speed = self.iasKnots * 0.514444;
    const stall = stallSpeedKnots * 0.514444;
    const bankLimit = control.bankLimitDeg;
    if (self.canFight === false) {
      this.mode = 'withdraw';
      return {
        heading: this.course + Math.PI, altitude: Math.max(self.position.y, this.altitude),
        speed: this.speed, bankLimit: 25,
      };
    }
    // Staged launches inherit the bow exit speed, well below combat speed.
    const launch = this.intercept && extension && this.speed < stall * extension.stallFactor;
    if (launch && speed < stall * (this.mode === 'extend' ? Math.max(1.8, extension.stallFactor + 0.2) : extension.stallFactor)) {
      if (this.mode !== 'extend') this.extendHeading = self.heading;
      this.extendUntil = time + DOGFIGHT_SAMPLE_SEC;
    } else if (extension && this.mode === 'engage' && (speed < stall * extension.stallFactor
      || (!this.fresh && this.lastContact?.range < extension.lostContactRangeM))) {
      this.extendUntil = time + extension.durationSec;
      this.extendHeading = self.heading;
    }

    if (extension && time < this.extendUntil) {
      this.mode = 'extend';
      return { heading: this.extendHeading, altitude: Math.max(this.altitude, self.position.y), speed: launch ? stall * Math.max(2.1, extension.stallFactor + 0.5) : this.speed + extension.speedOffsetMps, bankLimit: extension.bankLimitDeg };
    }

    if (time >= this.breakUntil && (this.escort || this.intercept) && contact) {
      const pass = this.pass;
      // Reset only on meaningful progress, not small oscillations in perceived range.
      if (!pass || pass.key !== contact.key || time - pass.last > 0.4
        || contact.range < pass.best - 75 || this.shotUntil >= time) {
        this.pass = { key: contact.key, best: contact.range, since: time, last: time };
      } else {
        pass.last = time;
        // A head-on merge is a firing pass. Only break for a predicted overtake.
        const overshoot = contact.range < 250 && self.velocity.dot(contact.velocity) > 0
          && this.contactClosure(self, contact) > 30
          && Math.abs(wrap(contact.bearing - self.heading)) > degToRad(30);
        if (time - pass.since >= 15 || overshoot) {
          this.pass = null;
          this.unproductiveUntil.set(contact.key, time + 8);
          this.breakUntil = time + 4;
          this.breakHeading = self.heading + (this.slot % 2 ? 1 : -1) * degToRad(45);
        }
      }
    } else {
      this.pass = null;
    }
    if (time < this.breakUntil) {
      this.mode = 'reposition';
      return { heading: this.breakHeading, altitude: self.position.y,
        speed: Math.max(this.speed, stall * 1.9), bankLimit };
    }
    if (contact) {
      const settings = gunnery(this.profile);
      const perceivedTarget = contact.position.clone().addScaledVector(contact.velocity, 0.2);
      const perceivedSight = sight && {
        ...sight,
        inRange: true,
        rangeM: contact.range,
        point: perceivedTarget,
      };
      const error = this.updateSight(self,
        settings.ballisticFireGate ? ballisticAlignment(self, sight) : perceivedSight, time);
      if (error && sight.rangeM <= settings.trackRangeM) this.mode = 'gun-track';
      else this.mode = 'engage';
      this.closureMps = this.contactClosure(self, contact);
      const relative = contact.position.clone().sub(self.position);
      const relativeVelocity = contact.velocity.clone().sub(self.velocity);
      const flightTime = Math.min(contact.range / 700, 0.8);
      const aim = relative.clone().addScaledVector(relativeVelocity, flightTime);
      aim.y += 4.9 * flightTime ** 2;
      const horizontalRange = Math.hypot(aim.x, aim.z);
      const pursuitSpeed = Math.max(stall * guidance.cruiseStallFactor, this.speed + guidance.pursuitSpeedOffsetMps);
      const desiredClosure = clamp((horizontalRange - PURSUIT_STANDOFF_M) * 0.1, -15, settings.closureMaxMps);
      const minimumSpeed = Math.max(stall * guidance.closingStallFactor, pursuitSpeed - settings.maxClosureBoostMps);
      const speedDemand = clamp(self.velocity.length() + (desiredClosure - this.closureMps) * settings.closureGain,
        minimumSpeed, Math.max(minimumSpeed, pursuitSpeed + settings.maxClosureBoostMps));
      const elevation = Math.atan2(aim.y, horizontalRange);
      const noseLead = Math.min(horizontalRange, 500) * Math.sin(elevation - degToRad(3));
      let heading = headingOf(aim);
      let altitude = self.position.y + (horizontalRange < settings.trackRangeM
        ? clamp(noseLead, -130, 130) : clamp(aim.y, -250, 250) - (contact.range < 550 ? 25 : 0));
      const sightFollowSecure = time - this.sightSince >= settings.sightFollowSecureSec;
      if (this.mode === 'gun-track' && error && sightFollowSecure && sight.rangeM <= settings.trackRangeM) {
        const sightCorrectionM = clamp(Math.hypot(error.rightM, error.upM), 0, settings.maxSightCorrectionM);
        const sightRange = Math.max(50, sight.rangeM);
        const correctionSign = settings.ballisticFireGate ? 1 : -1;
        const headingCorrection = clamp(correctionSign * error.rightM / sightRange,
          -degToRad(settings.maxSightCorrectionDeg), degToRad(settings.maxSightCorrectionDeg));
        heading += headingCorrection * settings.sightHeadingGain;
        altitude += clamp(correctionSign * error.upM, -settings.maxSightCorrectionM, settings.maxSightCorrectionM)
          * settings.sightAltitudeGain * (sightCorrectionM / settings.maxSightCorrectionM);
      }
      const crossing = self.velocity.x * contact.velocity.x + self.velocity.z * contact.velocity.z < 0;
      const contactRange = Math.max(1, Math.hypot(relative.x, relative.z));
      const horizontalClosure = -(relative.x * relativeVelocity.x + relative.z * relativeVelocity.z) / contactRange;
      if ((this.escort || this.intercept) && crossing && horizontalClosure > 35 && horizontalRange > settings.trackRangeM) {
        // Predict the contact at gun-tracking range and fade into the short-range firing solution.
        const timeToTrack = (horizontalRange - settings.trackRangeM) / horizontalClosure;
        const headingLead = Math.min(MERGE_HEADING_PREDICTION_SEC, timeToTrack);
        const intercept = relative.clone().addScaledVector(contact.velocity, headingLead);
        const lateralSpeed = Math.abs(relative.x * contact.velocity.z - relative.z * contact.velocity.x) / contactRange;
        const headingWeight = clamp((horizontalRange - 3000) / 1000, 0, 1)
          * clamp((lateralSpeed - 10) / 15, 0, 1);
        heading += wrap(headingOf(intercept) - heading) * headingWeight;

        // Remember the acquisition geometry as a climbing contact closes the initial altitude gap.
        const lowContactWeight = clamp(((contact.initialBelowM ?? -relative.y) - 150) / 100, 0, 1);
        const altitudeLead = Math.min(timeToTrack,
          MathUtils.lerp(MERGE_HEADING_PREDICTION_SEC, MERGE_ALTITUDE_PREDICTION_SEC, lowContactWeight));
        const climbWeight = lowContactWeight * clamp((contact.velocity.y - 20) / 15, 0, 1);
        const altitudeWeight = clamp(timeToTrack / 3, 0, 1)
          * Math.max(climbWeight, clamp((Math.abs(relative.y) - 150) / 100, 0, 1));
        const verticalError = relative.y + contact.velocity.y * altitudeLead
          - self.velocity.y * Math.min(altitudeLead, 5);
        // Give a low, level or climbing contact time to establish its climb before committing to a dive.
        const descentReserve = lowContactWeight * clamp((timeToTrack - 6) / 12, 0, 1)
          * clamp(1 + contact.velocity.y / 5, 0, 1);
        const altitudeStep = clamp(verticalError, -250 * (1 - descentReserve), 250);
        altitude = MathUtils.lerp(altitude, self.position.y + altitudeStep, altitudeWeight);
      }
      if (this.intercept && this.profile.aircraftId === 'f6f-hellcat' && contact.strikePending) {
        const age = clamp(time - contact.seen, 0, CONTACT_PREDICTION_SEC);
        const dx = contact.position.x + contact.velocity.x * age - self.position.x;
        const dz = contact.position.z + contact.velocity.z * age - self.position.z;
        const range = Math.hypot(dx, dz);
        const closure = -(dx * relativeVelocity.x + dz * relativeVelocity.z) / Math.max(1, range);
        const opposing = self.velocity.x * contact.velocity.x + self.velocity.z * contact.velocity.z < 0;
        if (opposing && closure > 35 && range < 3000) {
          // Start leveling ahead of the crossing using the current climb rate.
          const climbRate = Math.max(0, self.velocity.y);
          altitude = Math.max(350, contact.position.y + contact.velocity.y * 2 - climbRate * 5);
        }
      }
      const firingLine = this.firstPassSight(self, sight, time);
      if (firingLine) {
        const forward = new Vector3(0, 0, -1).applyQuaternion(self.quaternion);
        const pitchError = Math.atan2(firingLine.y, Math.hypot(firingLine.x, firingLine.z))
          - Math.asin(clamp(forward.y, -1, 1));
        const verticalSpeed = self.velocity.y + 2 * pitchError * self.velocity.length();
        this.firstPassStartedAt ??= time;
        heading = headingOf(firingLine);
        // Convert the vertical-speed request to the flight model’s altitude command.
        altitude = self.position.y + verticalSpeed / 0.18;
      }
      return {
        heading,
        altitude,
        speed: speedDemand,
        bankLimit,
        aim,
      };
    }
    if (strike) {
      this.mode = 'escort';
      const forward = strike.velocity.clone().setY(0).normalize();
      const slot = this.offset.clone().applyAxisAngle(UP, this.course - headingOf(forward));
      const station = strike.position.clone().addScaledVector(forward, ESCORT_SCREEN_M).add(slot);
      const velocity = station.clone().sub(self.position).setY(0).multiplyScalar(0.12)
        .add(strike.velocity).setY(0);
      return {
        heading: velocity.lengthSq() > 1 ? headingOf(velocity) : headingOf(forward),
        altitude: this.altitude,
        speed: clamp(velocity.length(), stall * guidance.cruiseStallFactor, this.speed + 28),
        bankLimit,
      };
    }
    const call = this.call;
    const lastSeen = this.lastContact?.seen ?? -Infinity;
    if (call && time >= call.ready && time < call.expires
      && time - lastSeen > this.profile.perception.contactTtlSec
      && call.observedAt > lastSeen) {
      this.mode = 'support';
      const position = call.position.clone()
        .addScaledVector(call.velocity, Math.min(time - call.observedAt, CONTACT_PREDICTION_SEC));
      const bearing = headingOf(position.sub(self.position));
      return { heading: bearing, altitude: call.position.y, speed: this.speed + 6, bankLimit: 45 };
    }

    const searchContact = call?.observedAt > lastSeen
      ? { ...call, seen: call.observedAt } : this.lastContact;
    if (searchContact) {
      this.mode = 'search';
      // Turn back toward the last visual track. Once there, keep sweeping
      // around that point instead of departing along the original approach.
      const age = time - searchContact.seen;
      const center = searchContact.position.clone()
        .addScaledVector(searchContact.velocity, Math.min(age, CONTACT_PREDICTION_SEC));
      const delta = center.sub(self.position);
      const range = Math.hypot(delta.x, delta.z);
      const senderBearing = searchContact.senderPosition
        ? headingOf(searchContact.senderPosition.clone().sub(self.position)) : null;
      const awayFromCaller = senderBearing === null ? 0 : -Math.sign(wrap(senderBearing - headingOf(delta)));
      const side = this.searchSide ?? (awayFromCaller || (this.slot < 2 ? 1 : -1));
      const sweep = side * SEARCH_SWEEP_RAD * clamp(1 - (range - 450) / 900, 0, 1);
      const bearing = headingOf(delta);
      const error = wrap(bearing + sweep - self.heading);
      // Resolve the nearly reciprocal turn consistently through the first bank.
      const heading = Math.abs(error) > degToRad(155)
        ? self.heading + side * degToRad(150) : bearing + sweep;
      return {
        heading, altitude: searchContact.position.y,
        speed: Math.max(stall * guidance.cruiseStallFactor, this.speed + guidance.searchSpeedOffsetMps),
        bankLimit,
      };
    }
    this.mode = 'formation';
    return this.formationGuidance(self, leader);
  }

  formationGuidance(self, leader) {
    const stall = this.profile.stallSpeedKnots * 0.514444;
    if (!leader || leader.key === self.key) {
      return { heading: this.course, altitude: this.altitude, speed: this.speed, bankLimit: 25 };
    }
    const slot = this.offset.clone().sub(leader.offset).applyAxisAngle(UP, this.course - leader.heading);
    const error = leader.position.clone().add(slot).sub(self.position);
    const forward = new Vector3(Math.sin(leader.heading), 0, -Math.cos(leader.heading));
    const right = new Vector3(-forward.z, 0, forward.x);
    return {
      heading: leader.heading + clamp(error.dot(right) * 0.003, -0.7, 0.7),
      altitude: leader.position.y + slot.y,
      speed: clamp(leader.velocity.length() + error.dot(forward) * 0.12, stall * 1.5, this.speed + 28),
      bankLimit: 35,
    };
  }

  firstPassSight(self, sight, time) {
    const rangeM = this.profile.gunnery?.firstPassRangeM;
    const contact = this.contact;
    if (!rangeM || !this.fresh || !sight?.inRange || !contact
      || sight.key !== contact.key || sight.rangeM > rangeM) return null;
    if (this.nextBurst === 0 && time - (this.firstPassStartedAt ?? time) > 5) return null;
    // After firing, keep aligning briefly for the same target while pursuing from astern.
    if (this.nextBurst > 0 && (this.firstPassContact !== contact.key || time > this.firstPassUntil)) return null;
    const line = contact.position.clone().sub(self.position);
    if (line.angleTo(contact.velocity) > degToRad(30) || contact.velocity.dot(self.velocity) <= 0) return null;
    return sight.point.clone().sub(self.position);
  }

  predictsAlignment(sight, time, settings) {
    const last = this.lastFireAlignment;
    this.lastFireAlignment = { sight, time };
    if (!last || last.sight.key !== sight.key || time <= last.time
      || time - last.time > DOGFIGHT_SAMPLE_SEC + 0.01 || time < this.nextBurst
      || time < this.shotUntil || sight.forwardM <= 0
      || time - (this.contact?.first ?? time) < settings.stableSec
      || sight.missM <= settings.acceptanceM
      || sight.missM > Math.min(12, sight.rangeM * 0.04)) return false;
    const dt = time - last.time;
    const rightRate = (sight.rightM - last.sight.rightM) / dt;
    const upRate = (sight.upM - last.sight.upM) / dt;
    const closing = -(sight.rightM * rightRate + sight.upM * upRate);
    if (closing <= 0) return false;
    const forecastSec = Math.min(PREDICTIVE_BURST_SEC, closing / (rightRate ** 2 + upRate ** 2));
    const missM = Math.hypot(sight.rightM + rightRate * forecastSec, sight.upM + upRate * forecastSec);
    return missM <= settings.acceptanceM
      && radToDeg(Math.atan2(missM, sight.forwardM)) <= settings.acceptanceDeg;
  }

  trigger(self, aircraft, aim, time, sight = null) {
    const settings = gunnery(this.profile);
    this.fireDecision = !this.fresh ? 'no-fresh-contact' : !aim ? 'no-aim' : 'out-of-range';
    if (!this.fresh || !aim) return false;
    if (settings.ballisticFireGate) {
      sight = ballisticAlignment(self, sight);
      if (!sight) {
        this.fireDecision = 'no-ballistic-sight';
        return false;
      }
    }
    const firingRangeM = settings.ballisticFireGate ? sight.rangeM : aim.length();
    if (firingRangeM > settings.maxFireRangeM) return false;
    const predictive = settings.ballisticFireGate && settings.predictiveBurst
      && this.predictsAlignment(sight, time, settings);
    const forward = new Vector3(0, 0, -1).applyQuaternion(self.quaternion);
    const firstPass = this.nextBurst === 0 && this.firstPassSight(self, sight, time);
    if (firstPass && forward.angleTo(firstPass) > degToRad(1)) {
      this.fireDecision = 'off-pipper';
      return false;
    }
    if (!sight || !sight.inRange) {
      if (forward.angleTo(aim) > degToRad(4)) {
        this.fireDecision = 'off-boresight';
        return false;
      }
    } else {
      this.sightMissM = sight.missM;
      const stable = time - this.solutionSince >= settings.stableSec;
      const pipperErrorDeg = sight.point
        ? radToDeg(forward.angleTo(sight.point.clone().sub(self.position))) : Infinity;
      if (!predictive && (sight.missM > settings.acceptanceM || pipperErrorDeg > settings.acceptanceDeg || !stable)) {
        this.fireDecision = 'off-pipper';
        return false;
      }
    }
    if (!settings.ballisticFireGate && forward.angleTo(aim) > degToRad(8)) {
      this.fireDecision = 'off-boresight';
      return false;
    }
    const blocked = aircraft.some(other => {
      if (!other.alive || other.key === self.key || other.faction !== self.faction) return false;
      const delta = other.position.clone().sub(self.position);
      const along = delta.dot(forward);
      if (along > 0 && along < firingRangeM + 80 && delta.angleTo(forward) < degToRad(9)) return true;
      if (!other.velocity || !self.velocity) return false;
      // Closest approach to a round travelling at the lead model's nominal speed.
      const relative = other.velocity.clone().sub(self.velocity).addScaledVector(forward, -700);
      const t = -delta.dot(relative) / Math.max(1, relative.lengthSq());
      return t > 0 && t <= (firingRangeM + 80) / 700
        && delta.addScaledVector(relative, t).length() < (other.trafficRadius ?? 9);
    });
    if (blocked) {
      this.fireDecision = 'friendly-in-line';
      return false;
    }
    if (time < this.shotUntil) {
      this.fireDecision = 'burst-continuing';
      return true;
    }
    if (time >= this.nextBurst) {
      if (firstPass) {
        this.firstPassContact = this.contact.key;
        this.firstPassUntil = time + 2.85;
      }
      this.shotUntil = time + (predictive ? PREDICTIVE_BURST_SEC : 0.24);
      this.nextBurst = time + 0.95;
      this.burst = {
        key: this.contact?.key, readyAt: this.nextBurst,
        rounds: 0, hits: 0, startError: this.sightMissM ?? 0,
      };
      this.pendingBursts.push(this.burst);
      this.fireDecision = predictive ? 'predictive-burst-started' : 'burst-started';
      return true;
    }
    this.fireDecision = 'burst-cooldown';
    return false;
  }
}

const UP = new Vector3(0, 1, 0);
