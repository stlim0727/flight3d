import { HelicopterPilot } from './HelicopterPilot.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngleRad(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function forwardVecFromQuat(q) {
  const [x, y, z, w] = q;
  // R * (0, 0, -1)
  return [
    -2 * (x * z + w * y),
    -2 * (y * z - w * x),
    -(1 - 2 * (x * x + y * y)),
  ];
}

/**
 * Human-like, agile combat pilot for MD 500 vs MD 500 urban dogfighting.
 *
 * Strictly non-omniscient:
 *   - Receives ONLY `observation` (FOV/range/occlusion/noise-limited from harness)
 *     and FOV/LOS/noise-limited `visibleHostiles` (no true enemy velocity).
 *   - Estimates hostile velocity from its own noisy frame-to-frame visual tracks.
 *
 * Tactical doctrine — leverage MD 500 agility & prioritize surprise attacks:
 *   - `AMBUSH` (surprise attack): when spotting a hostile whose nose is turned away
 *     (rear/flank blind spot), sprint in aggressively at high bank/tilt and fire
 *     tight surprise bursts of M134 minigun + Hydra 70 rockets.
 *   - `FLANK`: when a hostile is looking head-on at us, avoid trading shots — use
 *     MD 500's agility to dart laterally around a building corner toward its blind spot.
 *   - `PURSUIT`: high-agility close urban pursuit when aspect is neutral.
 *   - `EVADE`: delayed break maneuver behind cover after taking incoming fire.
 *   - `SEARCH`: agile low-altitude urban canyon patrol with scanning yaw sweeps.
 */
export class HelicopterCombatPilot {
  constructor(opts = {}) {
    this.flightPilot = new HelicopterPilot(opts);
    this.gunMuzzleSpeedMps = opts.gunMuzzleSpeedMps ?? 853;
    this.gunMaxRangeM = opts.gunMaxRangeM ?? 420;
    this.gunConeDeg = opts.gunConeDeg ?? 12;
    this.rocketMinRangeM = opts.rocketMinRangeM ?? 75;
    this.rocketMaxRangeM = opts.rocketMaxRangeM ?? 580;
    this.rocketConeDeg = opts.rocketConeDeg ?? 8;
    this.rocketIntervalSec = opts.rocketIntervalSec ?? 2.4;
    this.preferredStandoffM = opts.preferredStandoffM ?? 130;
    this.contactTtlSec = opts.contactTtlSec ?? 4.5;
    this.arenaCenter = opts.arenaCenter ?? { x: 0, z: 0, altM: 48 };
    this.flankSign = opts.flankSign ?? 1;
    this.reset();
  }

  reset() {
    this.flightPilot.reset();
    this.mode = 'SEARCH';
    this.maneuver = 'PATROL';
    this.targetId = null;
    this.tracks = new Map();
    this._lastSeen = null;
    this._time = 0;
    this._rocketCooldown = 0.7;
    this._evadeUntil = 0;
    this._evadeDir = this.flankSign;
    this._burstPhase = 0;
    this._ambushFlipTimer = 0;
    this._strafeDir = this.flankSign;
    this._strafeFlipTimer = 0;
    this._surgePhase = 0;
  }

  /** Notify pilot of perceived incoming fire (called after human reaction delay). */
  notifyUnderFire() {
    this._evadeUntil = this._time + 1.9;
    this._evadeDir = -this._evadeDir;
    this._strafeDir = -this._strafeDir;
    this._strafeFlipTimer = 0;
  }

  /** Update noisy visual track memory and estimate target velocity without oracle data. */
  _updateTracks(visibleHostiles, dt) {
    const safeDt = Math.max(0.01, dt);
    const alpha = 1 - Math.exp(-safeDt / 0.35);

    for (const h of visibleHostiles) {
      if (!h || !h.alive) continue;
      const prev = this.tracks.get(h.id);
      const [px, py, pz] = h.position;
      let vx = 0;
      let vy = 0;
      let vz = 0;
      if (prev && (this._time - prev.seenAt) <= 1.2) {
        const dtSeen = Math.max(0.016, this._time - prev.seenAt);
        const rawVx = clamp((px - prev.x) / dtSeen, -55, 55);
        const rawVy = clamp((py - prev.y) / dtSeen, -20, 20);
        const rawVz = clamp((pz - prev.z) / dtSeen, -55, 55);
        vx = prev.vx + (rawVx - prev.vx) * alpha;
        vy = prev.vy + (rawVy - prev.vy) * alpha;
        vz = prev.vz + (rawVz - prev.vz) * alpha;
      } else if (Array.isArray(h.velocity)) {
        // Fallback only if a standalone unit test supplies a mock velocity
        vx = h.velocity[0];
        vy = h.velocity[1];
        vz = h.velocity[2];
      }
      this.tracks.set(h.id, {
        id: h.id,
        x: px,
        y: py,
        z: pz,
        vx,
        vy,
        vz,
        facingXZ: Array.isArray(h.facingXZ) ? h.facingXZ : null,
        seenAt: this._time,
      });
    }

    for (const [id, tr] of this.tracks) {
      if ((this._time - tr.seenAt) > this.contactTtlSec) {
        this.tracks.delete(id);
      }
    }
  }

  /**
   * Compute flight controls and weapon trigger commands.
   *
   * @param {object} observation - Limited observation from buildHelicopterObservation()
   * @param {Array<object>} visibleHostiles - FOV/LOS/noise-limited hostile helicopters
   * @param {object} [weaponState] - { gunRounds, rocketsRemaining, damaged }
   * @param {number} [dt=1/60]
   */
  computeControls(observation, visibleHostiles = [], weaponState = {}, dt = 1 / 60) {
    this._time += dt;
    this._rocketCooldown = Math.max(0, this._rocketCooldown - dt);
    this._burstPhase = (this._burstPhase + dt) % 1.3;
    this._surgePhase = (this._surgePhase + dt) % 5.8;
    this._ambushFlipTimer += dt;
    this._strafeFlipTimer += dt;
    if (this._ambushFlipTimer > 6.5) {
      this._ambushFlipTimer = 0;
      this.flankSign = -this.flankSign;
    }
    // Hold each lateral strafe long enough (~4.8 s) to build genuine high-speed
    // sweeping runs between buildings instead of oscillating in place.
    if (this._strafeFlipTimer > 4.8) {
      this._strafeFlipTimer = 0;
      this._strafeDir = -this._strafeDir;
    }

    this._updateTracks(visibleHostiles, dt);

    const [px, py, pz] = observation.position;
    const [vx, vy, vz] = observation.velocity;
    const [fx, fy, fz] = forwardVecFromQuat(observation.quaternion);
    const estGroundY = Number.isFinite(observation.agl) ? py - observation.agl : 0;

    // Score visible hostiles: STRONGLY prefer surprise-attack / blind-spot targets!
    let target = null;
    let bestScore = -Infinity;
    let targetAspectDot = 0; // +1 = enemy nose pointed directly at us (exposed); -1 = rear ambush!
    for (const h of visibleHostiles) {
      if (!h || !h.alive) continue;
      const tr = this.tracks.get(h.id);
      if (!tr) continue;
      const dx = tr.x - px;
      const dy = tr.y - py;
      const dz = tr.z - pz;
      const dist = Math.hypot(dx, dy, dz) || 1;
      // Vector FROM enemy TO us
      const toUsX = -dx / dist;
      const toUsZ = -dz / dist;
      let aspectDot = 0;
      if (tr.facingXZ) {
        const flen = Math.hypot(tr.facingXZ[0], tr.facingXZ[1]) || 1;
        aspectDot = (tr.facingXZ[0] / flen) * toUsX + (tr.facingXZ[1] / flen) * toUsZ;
      }
      // Surprise bonus: targets facing away (aspectDot < 0.2) get huge priority
      const surpriseBonus = aspectDot < 0.2 ? 1.8 * (0.2 - aspectDot) : -0.6 * aspectDot;
      const score = (180 / Math.max(40, dist)) + surpriseBonus;
      if (score > bestScore) {
        bestScore = score;
        target = tr;
        targetAspectDot = aspectDot;
      }
    }

    let navTarget = null;
    let fireGun = false;
    let fireRocket = false;

    if (target) {
      this.targetId = target.id;
      this._lastSeen = {
        x: target.x,
        y: target.y,
        z: target.z,
        vx: target.vx,
        vz: target.vz,
        t: this._time,
      };

      const tx = target.x;
      const ty = target.y;
      const tz = target.z;
      const dx = tx - px;
      const dy = ty - py;
      const dz = tz - pz;
      const rangeM = Math.hypot(dx, dy, dz) || 1;
      const horizRangeM = Math.hypot(dx, dz) || 1;

      // Ballistic lead point computed purely from track-estimated velocity
      const tof = clamp(rangeM / this.gunMuzzleSpeedMps, 0, 1.0);
      const leadX = tx + (target.vx - vx * 0.25) * tof;
      const leadY = ty + (target.vy - vy * 0.25) * tof;
      const leadZ = tz + (target.vz - vz * 0.25) * tof;
      const ldx = leadX - px;
      const ldy = leadY - py;
      const ldz = leadZ - pz;
      const lLen = Math.hypot(ldx, ldy, ldz) || 1;

      const leadYawRad = Math.atan2(-ldx, -ldz);
      const aimDot = (ldx * fx + ldy * fy + ldz * fz) / lLen;
      const aimAngleDeg = Math.acos(clamp(aimDot, -1, 1)) * (180 / Math.PI);

      const ux = dx / horizRangeM;
      const uz = dz / horizRangeM;
      const strafeX = -uz * this._strafeDir;
      const strafeZ = ux * this._strafeDir;
      const evadeX = -uz * this._evadeDir;
      const evadeZ = ux * this._evadeDir;

      // Enemy facing classification for surprise-attack tactics
      const isSurpriseTarget = targetAspectDot < 0.25; // side or rear aspect (blind spot!)
      const isExposedHeadOn = targetAspectDot > 0.65 && rangeM < 260;

      // Decoupled helicopter gunship tactics: keep nose (holdYawRad) aimed at the lead
      // vector while dashing forward, back-pedaling, or strafing hard sideways.
      if (this._time < this._evadeUntil || rangeM < 55) {
        // EVADE: violent lateral snap-strafe + back-pedal + vertical pop behind cover
        this.mode = 'EVADE';
        this.maneuver = 'EVADE_STRAFE';
        navTarget = {
          x: px + evadeX * 195 - ux * 105,
          z: pz + evadeZ * 195 - uz * 105,
          altM: clamp(ty + (this._evadeDir > 0 ? 20 : -14), estGroundY + 22, estGroundY + 100),
          speedMps: 34,
          maxTiltDeg: 42,
          maxClimbMps: 9.0,
          maxSinkMps: 6.0,
          holdYawRad: leadYawRad,
          obstacleClearanceM: 18,
        };
      } else if (isSurpriseTarget) {
        // AMBUSH: dash forward aggressively into blind spot, then back-pedal & strafe when close
        this.mode = 'AMBUSH';
        if (rangeM > 125) {
          this.maneuver = 'DASH_IN';
          navTarget = {
            x: px + ux * 155 + strafeX * 85,
            z: pz + uz * 155 + strafeZ * 85,
            altM: clamp(ty + 8, estGroundY + 24, estGroundY + 95),
            speedMps: 33,
            maxTiltDeg: 40,
            maxClimbMps: 8.5,
            maxSinkMps: 5.5,
            holdYawRad: leadYawRad,
            obstacleClearanceM: 18,
          };
        } else {
          this.maneuver = 'BACK_PEDAL';
          navTarget = {
            x: px - ux * 120 + strafeX * 165,
            z: pz - uz * 120 + strafeZ * 165,
            altM: clamp(ty + (this._strafeDir > 0 ? 14 : -10), estGroundY + 24, estGroundY + 95),
            speedMps: 30,
            maxTiltDeg: 38,
            maxClimbMps: 8.5,
            maxSinkMps: 5.5,
            holdYawRad: leadYawRad,
            obstacleClearanceM: 18,
          };
        }
      } else if (isExposedHeadOn) {
        // FLANK: high-speed lateral strafe while firing + back-pedal if target closes inside 150 m
        this.mode = 'FLANK';
        this.maneuver = this._strafeDir > 0 ? 'STRAFE_R' : 'STRAFE_L';
        const radialStep = rangeM < 150 ? -110 : (rangeM > 230 ? 60 : -25);
        navTarget = {
          x: px + strafeX * 210 + ux * radialStep,
          z: pz + strafeZ * 210 + uz * radialStep,
          altM: clamp(ty + (this._strafeDir > 0 ? 14 : -10), estGroundY + 22, estGroundY + 96),
          speedMps: 33,
          maxTiltDeg: 42,
          maxClimbMps: 8.5,
          maxSinkMps: 5.5,
          holdYawRad: leadYawRad,
          obstacleClearanceM: 18,
        };
      } else {
        // PURSUIT: alternate sustained forward dash, high-speed lateral strafe, and back-pedal retreat
        this.mode = 'PURSUIT';
        let radialStep = 0;
        if (this._surgePhase < 2.1 && rangeM > 115) {
          this.maneuver = 'DASH_IN';
          radialStep = 135;
        } else if (this._surgePhase >= 4.0 || rangeM < 95) {
          this.maneuver = 'BACK_PEDAL';
          radialStep = -125;
        } else {
          this.maneuver = this._strafeDir > 0 ? 'STRAFE_R' : 'STRAFE_L';
          radialStep = 0;
        }
        navTarget = {
          x: px + strafeX * 185 + ux * radialStep,
          z: pz + strafeZ * 185 + uz * radialStep,
          altM: clamp(ty + Math.sin(this._time * 0.9) * 14, estGroundY + 24, estGroundY + 96),
          speedMps: 31,
          maxTiltDeg: 40,
          maxClimbMps: 8.5,
          maxSinkMps: 5.5,
          holdYawRad: leadYawRad,
          obstacleClearanceM: 18,
        };
      }

      // Weapon release gates — tighter discipline in FLANK, lethal burst in AMBUSH
      const gunRounds = weaponState.gunRounds ?? 1;
      const rocketsRemaining = weaponState.rocketsRemaining ?? 0;
      const inBurstWindow = this.mode === 'AMBUSH' ? this._burstPhase < 0.95 : this._burstPhase < 0.78;
      const effectiveGunCone = this.mode === 'AMBUSH' ? this.gunConeDeg + 2 : this.gunConeDeg;
      fireGun = gunRounds > 0
        && inBurstWindow
        && rangeM >= 22
        && rangeM <= this.gunMaxRangeM
        && aimAngleDeg <= effectiveGunCone;

      fireRocket = rocketsRemaining > 0
        && this._rocketCooldown <= 0
        && rangeM >= this.rocketMinRangeM
        && rangeM <= this.rocketMaxRangeM
        && aimAngleDeg <= this.rocketConeDeg;
      if (fireRocket) {
        this._rocketCooldown = this.mode === 'AMBUSH'
          ? this.rocketIntervalSec * 0.75
          : this.rocketIntervalSec;
      }
    } else if (this._lastSeen && (this._time - this._lastSeen.t) < 6.0) {
      // SEARCH: dash aggressively around last-known building corner to re-acquire flank
      this.mode = 'SEARCH';
      const ls = this._lastSeen;
      const age = this._time - ls.t;
      const estX = ls.x + ls.vx * Math.min(age, 2.2);
      const estZ = ls.z + ls.vz * Math.min(age, 2.2);
      navTarget = {
        x: estX,
        z: estZ,
        altM: clamp(ls.y, estGroundY + 26, estGroundY + 88),
        speedMps: 28,
        maxTiltDeg: 36,
        maxClimbMps: 7.5,
        maxSinkMps: 4.5,
      };
    } else {
      // PATROL: agile urban canyon orbit with scanning yaw sweeps to spot blind sides
      this.mode = 'SEARCH';
      this.targetId = null;
      const angle = this._time * 0.28 * this.flankSign + (this.flankSign > 0 ? 0 : Math.PI);
      const radius = 155;
      const gx = this.arenaCenter.x + Math.cos(angle) * radius;
      const gz = this.arenaCenter.z + Math.sin(angle) * radius;
      const baseYaw = Math.atan2(-(this.arenaCenter.x - px), -(this.arenaCenter.z - pz));
      const scanSweep = Math.sin(this._time * 1.1) * 0.55;
      navTarget = {
        x: gx,
        z: gz,
        altM: Math.max(estGroundY + 34, this.arenaCenter.altM),
        speedMps: 25,
        maxTiltDeg: 32,
        maxClimbMps: 7.0,
        maxSinkMps: 4.0,
        holdYawRad: wrapAngleRad(baseYaw + scanSweep),
      };
    }

    const ctrl = this.flightPilot.computeControls(observation, navTarget, dt);
    return {
      ...ctrl,
      fireGun,
      fireRocket,
      mode: this.mode,
      maneuver: this.maneuver,
      targetId: this.targetId,
    };
  }
}
