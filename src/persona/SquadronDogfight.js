import { MathUtils, Vector3 } from 'three';

const { clamp, degToRad, radToDeg } = MathUtils;
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const headingOf = v => Math.atan2(v.x, -v.z);
export const DOGFIGHT_SAMPLE_SEC = 0.2;
const LOOKOUT_HALF_ANGLE = degToRad(115);
const SEARCH_SEC = 12;

function noise(seed, sample, slot) {
  let bits = Math.imul(seed ^ sample, 1597334677) ^ Math.imul(slot, 3812015801);
  bits = Math.imul(bits ^ (bits >>> 16), 2246822519);
  return ((bits ^ (bits >>> 13)) >>> 0) / 0xffffffff * 2 - 1;
}

export class SquadronDogfightPilot {
  constructor(profile, slot, seed, course, altitude, speed, offset) {
    Object.assign(this, { profile, slot, seed, course, altitude, speed, offset });
    this.tracks = new Map();
    this.lastContact = null;
    this.call = null;
    this.mode = 'formation';
    this.shotUntil = 0;
    this.nextBurst = 0;
    this.extendUntil = 0;
  }

  observe(self, aircraft, time, sample) {
    const { perception, reactionSec } = this.profile.pilot;
    for (const other of aircraft) {
      if (!other.alive || other.faction === self.faction) continue;
      const delta = other.position.clone().sub(self.position);
      const range = delta.length();
      const bearing = headingOf(delta);
      if (range > perception.opticalRangeM || Math.abs(wrap(bearing - self.heading)) > LOOKOUT_HALF_ANGLE) continue;
      const previous = this.tracks.get(other.key);
      const track = previous && time - previous.seen <= perception.contactTtlSec ? previous : null;
      const error = noise(this.seed, sample, other.key) * degToRad(perception.opticalBearingErrorDeg);
      const measuredRange = range * (1 + 0.06 * noise(this.seed + 1, sample, other.key));
      const measured = self.position.clone().add(delta.normalize().applyAxisAngle(UP, -error).multiplyScalar(measuredRange));
      this.tracks.set(other.key, {
        key: other.key,
        first: track?.sample === sample - 1 ? track.first : time,
        seen: time,
        sample,
        position: measured,
        range: measuredRange,
        bearing: wrap(bearing + error),
        velocity: track?.sample === sample - 1
          ? track.velocity.clone().lerp(measured.clone().sub(track.position).multiplyScalar(1 / DOGFIGHT_SAMPLE_SEC).clampLength(0, 180), 0.25)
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
    fresh.sort((a, b) => a.range - b.range || a.key - b.key);
    const selected = fresh.length ? fresh[Math.floor(this.slot / 2) % fresh.length] : null;
    if (selected) {
      this.lastContact = selected;
      const side = Math.sign(wrap(selected.bearing - self.heading)) || 1;
      if (selected.range < 1100) this.searchHeading = self.heading + side * Math.PI;
      else this.searchHeading = selected.bearing;
    }
    this.contact = selected ?? confirmed.find(track => track.key === this.lastContact?.key) ?? null;
    this.fresh = Boolean(selected);
  }

  guidance(self, leader, time) {
    const contact = this.contact;
    const hellcat = this.profile.id === 'f6f-dogfight';
    const speed = self.iasKnots * 0.514444;
    const stall = this.profile.aircraft.performance.stallKts.clean * 0.514444;
    const bankLimit = this.profile.pilot.control.bankLimitDeg;
    if (hellcat && this.mode === 'engage' && (speed < stall * 1.55
      || (!this.fresh && this.lastContact?.range < 1000))) {
      this.extendUntil = time + 5;
      this.extendHeading = self.heading;
    }

    if (time < this.extendUntil) {
      this.mode = 'extend';
      return { heading: this.extendHeading, altitude: Math.max(this.altitude, self.position.y), speed: this.speed + 18, bankLimit: 25 };
    }
    if (contact) {
      this.mode = 'engage';
      const relative = contact.position.clone().sub(self.position);
      const aim = relative.addScaledVector(contact.velocity.clone().sub(self.velocity), clamp(contact.range / 700, 0, 0.8));
      return {
        heading: headingOf(aim),
        altitude: self.position.y + clamp(aim.y, -450, 450) - (contact.range < 550 ? 25 : 0),
        speed: hellcat ? this.speed + 12 : Math.max(stall * 1.65, this.speed - 8),
        bankLimit,
        aim,
      };
    }
    if (this.lastContact && time - this.lastContact.seen < SEARCH_SEC) {
      this.mode = 'search';
      return { heading: this.searchHeading, altitude: this.altitude, speed: this.speed, bankLimit };
    }
    if (this.call && time >= this.call.ready && time < this.call.expires) {
      this.mode = 'support';
      return { heading: this.call.bearing, altitude: this.altitude, speed: this.speed + 6, bankLimit: 45 };
    }

    this.mode = 'formation';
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

  trigger(self, aircraft, aim, time) {
    if (!this.fresh || !aim || aim.length() > 500) return false;
    const forward = new Vector3(0, 0, -1).applyQuaternion(self.quaternion);
    if (forward.angleTo(aim) > degToRad(4)) return false;
    const blocked = aircraft.some(other => {
      if (!other.alive || other.key === self.key || other.faction !== self.faction) return false;
      const delta = other.position.clone().sub(self.position);
      const along = delta.dot(forward);
      return along > 0 && along < aim.length() + 80 && delta.angleTo(forward) < degToRad(9);
    });
    if (blocked) return false;
    if (time < this.shotUntil) return true;
    if (time >= this.nextBurst) {
      this.shotUntil = time + 0.24;
      this.nextBurst = time + 0.95;
      return true;
    }
    return false;
  }
}

const UP = new Vector3(0, 1, 0);
