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
 * Pure closed-loop combat pilot for MD 500 vs MD 500 urban dogfighting.
 *
 * Layered strictly on top of HelicopterPilot and limited observations:
 *   - Receives ONLY `observation` (from buildHelicopterObservation) and
 *     LOS-filtered `visibleHostiles` (enemies hidden behind buildings are stripped).
 *   - Outputs 4-axis helicopter controls PLUS `{ fireGun, fireRocket, mode, targetId }`.
 */
export class HelicopterCombatPilot {
  constructor(opts = {}) {
    this.flightPilot = new HelicopterPilot(opts);
    this.gunMuzzleSpeedMps = opts.gunMuzzleSpeedMps ?? 853;
    this.gunMaxRangeM = opts.gunMaxRangeM ?? 420;
    this.gunConeDeg = opts.gunConeDeg ?? 12;
    this.rocketMinRangeM = opts.rocketMinRangeM ?? 85;
    this.rocketMaxRangeM = opts.rocketMaxRangeM ?? 520;
    this.rocketConeDeg = opts.rocketConeDeg ?? 8;
    this.rocketIntervalSec = opts.rocketIntervalSec ?? 2.8;
    this.preferredStandoffM = opts.preferredStandoffM ?? 145;
    this.arenaCenter = opts.arenaCenter ?? { x: 0, z: 0, altM: 48 };
    this.flankSign = opts.flankSign ?? 1;
    this.reset();
  }

  reset() {
    this.flightPilot.reset();
    this.mode = 'SEARCH';
    this.targetId = null;
    this._lastSeen = null;
    this._time = 0;
    this._rocketCooldown = 0.8;
    this._evadeUntil = 0;
    this._evadeDir = this.flankSign;
    this._burstPhase = 0;
  }

  /** Notify pilot that own aircraft just took incoming fire so it breaks behind cover. */
  notifyUnderFire() {
    this._evadeUntil = this._time + 1.8;
    this._evadeDir = -this._evadeDir;
  }

  /**
   * Compute flight controls and weapon trigger commands.
   *
   * @param {object} observation - Limited observation from buildHelicopterObservation()
   * @param {Array<object>} visibleHostiles - LOS-filtered hostile helicopters
   * @param {object} [weaponState] - { gunRounds, rocketsRemaining, damaged }
   * @param {number} [dt=1/60]
   */
  computeControls(observation, visibleHostiles = [], weaponState = {}, dt = 1 / 60) {
    this._time += dt;
    this._rocketCooldown = Math.max(0, this._rocketCooldown - dt);
    this._burstPhase = (this._burstPhase + dt) % 1.4;

    const [px, py, pz] = observation.position;
    const [vx, vy, vz] = observation.velocity;
    const [fx, fy, fz] = forwardVecFromQuat(observation.quaternion);
    const estGroundY = Number.isFinite(observation.agl) ? py - observation.agl : 0;

    // Pick closest visible hostile
    let target = null;
    let bestDist = Infinity;
    for (const h of visibleHostiles) {
      if (!h || !h.alive) continue;
      const d = Math.hypot(h.position[0] - px, h.position[1] - py, h.position[2] - pz);
      if (d < bestDist) {
        bestDist = d;
        target = h;
      }
    }

    let navTarget = null;
    let fireGun = false;
    let fireRocket = false;

    if (target) {
      this.targetId = target.id;
      this._lastSeen = {
        x: target.position[0],
        y: target.position[1],
        z: target.position[2],
        vx: target.velocity[0],
        vz: target.velocity[2],
        t: this._time,
      };

      const tx = target.position[0];
      const ty = target.position[1];
      const tz = target.position[2];
      const dx = tx - px;
      const dy = ty - py;
      const dz = tz - pz;
      const rangeM = Math.hypot(dx, dy, dz) || 1;
      const horizRangeM = Math.hypot(dx, dz) || 1;

      // Ballistic lead point for twin M134 miniguns
      const tof = clamp(rangeM / this.gunMuzzleSpeedMps, 0, 1.2);
      const leadX = tx + (target.velocity[0] - vx * 0.25) * tof;
      const leadY = ty + (target.velocity[1] - vy * 0.25) * tof;
      const leadZ = tz + (target.velocity[2] - vz * 0.25) * tof;
      const ldx = leadX - px;
      const ldy = leadY - py;
      const ldz = leadZ - pz;
      const lLen = Math.hypot(ldx, ldy, ldz) || 1;

      // Aim yaw directly at lead vector (+Y yaw turns nose left from -Z toward -X)
      const leadYawRad = Math.atan2(-ldx, -ldz);
      const aimDot = (ldx * fx + ldy * fy + ldz * fz) / lLen;
      const aimAngleDeg = Math.acos(clamp(aimDot, -1, 1)) * (180 / Math.PI);

      // Horizontal unit toward target and lateral right vector
      const ux = dx / horizRangeM;
      const uz = dz / horizRangeM;
      const sideX = -uz * this._evadeDir;
      const sideZ = ux * this._evadeDir;

      if (this._time < this._evadeUntil || rangeM < 55) {
        // EVADE: lateral jink between buildings with slight altitude shift
        this.mode = 'EVADE';
        navTarget = {
          x: px + sideX * 140 - ux * 55,
          z: pz + sideZ * 140 - uz * 55,
          altM: clamp(ty + (this._evadeDir > 0 ? 14 : -8), estGroundY + 22, estGroundY + 95),
          speedMps: 27,
          maxTiltDeg: 34,
          maxClimbMps: 7.5,
          maxSinkMps: 5.0,
          holdYawRad: leadYawRad,
        };
      } else {
        // PURSUIT: close/circle at optimal standoff while threading around skyscrapers
        this.mode = 'PURSUIT';
        const radialOffset = rangeM > this.preferredStandoffM + 40
          ? -this.preferredStandoffM * 0.75
          : (rangeM < this.preferredStandoffM - 30 ? -this.preferredStandoffM * 1.15 : -this.preferredStandoffM * 0.9);
        const lateralOrbit = 75 * this.flankSign;
        navTarget = {
          x: tx + ux * radialOffset + sideX * lateralOrbit * 0.5,
          z: tz + uz * radialOffset + sideZ * lateralOrbit * 0.5,
          altM: clamp(ty, estGroundY + 24, estGroundY + 92),
          speedMps: rangeM > 260 ? 28 : 22,
          maxTiltDeg: 32,
          maxClimbMps: 7.0,
          maxSinkMps: 4.5,
          holdYawRad: leadYawRad,
        };
      }

      // Weapon release gates (only when target is in direct LOS & inside firing cone)
      const gunRounds = weaponState.gunRounds ?? 1;
      const rocketsRemaining = weaponState.rocketsRemaining ?? 0;
      const inBurstWindow = this._burstPhase < 0.85;
      fireGun = gunRounds > 0
        && inBurstWindow
        && rangeM >= 22
        && rangeM <= this.gunMaxRangeM
        && aimAngleDeg <= this.gunConeDeg;

      fireRocket = rocketsRemaining > 0
        && this._rocketCooldown <= 0
        && rangeM >= this.rocketMinRangeM
        && rangeM <= this.rocketMaxRangeM
        && aimAngleDeg <= this.rocketConeDeg;
      if (fireRocket) {
        this._rocketCooldown = this.rocketIntervalSec;
      }
    } else if (this._lastSeen && (this._time - this._lastSeen.t) < 7.0) {
      // SEARCH: pursue last-known position around building corner
      this.mode = 'SEARCH';
      const ls = this._lastSeen;
      const age = this._time - ls.t;
      const estX = ls.x + ls.vx * Math.min(age, 2.5);
      const estZ = ls.z + ls.vz * Math.min(age, 2.5);
      navTarget = {
        x: estX,
        z: estZ,
        altM: clamp(ls.y, estGroundY + 26, estGroundY + 88),
        speedMps: 24,
        maxTiltDeg: 30,
        maxClimbMps: 6.5,
        maxSinkMps: 4.0,
      };
    } else {
      // PATROL: circle between the urban towers scanning for contacts
      this.mode = 'SEARCH';
      this.targetId = null;
      const angle = this._time * 0.22 * this.flankSign + (this.flankSign > 0 ? 0 : Math.PI);
      const radius = 165;
      const gx = this.arenaCenter.x + Math.cos(angle) * radius;
      const gz = this.arenaCenter.z + Math.sin(angle) * radius;
      const scanYaw = wrapAngleRad(Math.atan2(-(this.arenaCenter.x - px), -(this.arenaCenter.z - pz)));
      navTarget = {
        x: gx,
        z: gz,
        altM: Math.max(estGroundY + 34, this.arenaCenter.altM),
        speedMps: 20,
        maxTiltDeg: 26,
        maxClimbMps: 6.0,
        maxSinkMps: 3.5,
        holdYawRad: scanYaw,
      };
    }

    const ctrl = this.flightPilot.computeControls(observation, navTarget, dt);
    return {
      ...ctrl,
      fireGun,
      fireRocket,
      mode: this.mode,
      targetId: this.targetId,
    };
  }
}
