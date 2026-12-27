/**
 * Pure closed-loop MD 500 helicopter pilot controller.
 *
 * Drives the real HelicopterPhysics strictly through the 4 standard pilot inputs:
 *   { collective [0..1], elevator [-1..1], aileron [-1..1], rudder [-1..1] }
 * No position/quaternion scripting, no teleporting, no artificial forces.
 *
 * Human-like limits:
 *   - No oracle `hoverCollectiveEst` feedforward; learns hover collective adaptively.
 *   - Finite visual/vestibular reaction latency queue (`latencySec`, default 0.16 s).
 *   - Physical stick/pedal slew-rate limits (continuous hand/foot motion).
 */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngleRad(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function slewToward(current, desired, maxDelta) {
  if (desired > current + maxDelta) return current + maxDelta;
  if (desired < current - maxDelta) return current - maxDelta;
  return desired;
}

/** Extract pitch (+nose up), yaw (+nose left), roll (+bank left) from quaternion [x,y,z,w]. */
function quatToEulerYXZ(q) {
  const [x, y, z, w] = q;
  // Rotation matrix elements needed for YXZ Euler decomposition
  const sinp = clamp(2 * (w * x - y * z), -1, 1);
  const pitch = Math.asin(sinp);
  const yaw = Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y));
  const roll = Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z));
  return { pitch, yaw, roll };
}

/** Rotate horizontal world vector (vx, vz) into body frame (fwd = -Z, right = +X). */
function worldToBodyHoriz(vx, vz, yaw) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // In Flight3d (+Y yaw turns nose left from -Z toward -X):
  // forward unit = (-sin(yaw), -cos(yaw)), right unit = (cos(yaw), -sin(yaw))
  const vFwd = -s * vx - c * vz;
  const vRight = c * vx - s * vz;
  return { vFwd, vRight };
}

export const DEFAULT_HELI_PILOT_LIMITS = Object.freeze({
  latencySec: 0.16,         // ~160 ms human visual-motor reaction delay
  maxCollectiveRate: 0.85,  // full collective travel in ~1.2 s
  maxCyclicRate: 2.8,       // stick travel rate (units/s)
  maxPedalRate: 2.4,        // pedal travel rate (units/s)
  hoverPrior: 0.52,         // generic pilot experience prior (NOT oracle physics est)
});

export class HelicopterPilot {
  constructor(opts = {}) {
    this.latencySec = opts.latencySec ?? DEFAULT_HELI_PILOT_LIMITS.latencySec;
    this.maxCollectiveRate = opts.maxCollectiveRate ?? DEFAULT_HELI_PILOT_LIMITS.maxCollectiveRate;
    this.maxCyclicRate = opts.maxCyclicRate ?? DEFAULT_HELI_PILOT_LIMITS.maxCyclicRate;
    this.maxPedalRate = opts.maxPedalRate ?? DEFAULT_HELI_PILOT_LIMITS.maxPedalRate;
    this.hoverPrior = opts.hoverPrior ?? DEFAULT_HELI_PILOT_LIMITS.hoverPrior;
    this.reset();
  }

  reset() {
    this.altIntegral = 0;
    this.hoverEstimate = this.hoverPrior;
    this._simTime = 0;
    this._obsQueue = [];
    this._lastCmd = { collective: 0.1, elevator: 0, aileron: 0, rudder: 0 };
  }

  _delayObservation(observation, dt) {
    if (this.latencySec <= 0) return observation;
    this._simTime += dt;
    this._obsQueue.push({ t: this._simTime, obs: observation });
    let chosen = this._obsQueue[0].obs;
    while (this._obsQueue.length > 1 && this._simTime - this._obsQueue[1].t >= this.latencySec) {
      this._obsQueue.shift();
      chosen = this._obsQueue[0].obs;
    }
    return chosen;
  }

  _applySlew(raw, dt) {
    const d = Math.max(0.001, dt);
    const next = {
      collective: clamp(slewToward(this._lastCmd.collective, raw.collective, this.maxCollectiveRate * d), 0, 1),
      elevator: clamp(slewToward(this._lastCmd.elevator, raw.elevator, this.maxCyclicRate * d), -1, 1),
      aileron: clamp(slewToward(this._lastCmd.aileron, raw.aileron, this.maxCyclicRate * d), -1, 1),
      rudder: clamp(slewToward(this._lastCmd.rudder, raw.rudder, this.maxPedalRate * d), -1, 1),
    };
    this._lastCmd = next;
    return next;
  }

  /**
   * Compute 4-axis pilot inputs to reach the target state.
   *
   * @param {object} observation - Limited observation snapshot from buildHelicopterObservation()
   * @param {object} target
   * @param {number} target.x - World X (m)
   * @param {number} target.z - World Z (m)
   * @param {number} target.altM - Target world altitude Y (m)
   * @param {number} [target.speedMps=18] - Desired cruise speed (m/s)
   * @param {number} [target.maxTiltDeg=28] - Max pitch/roll attitude angle (deg)
   * @param {number} [target.maxClimbMps=6] - Max climb rate (m/s)
   * @param {number} [target.maxSinkMps=4] - Max descent rate (m/s)
   * @param {number} [target.holdYawRad] - Optional heading hold (rad)
   * @param {boolean} [target.idleOnGround=false] - Lower collective to idle when landed
   * @param {number} [dt=1/60]
   * @returns {{ collective: number, elevator: number, aileron: number, rudder: number }}
   */
  computeControls(observation, target, dt = 1 / 60) {
    const obs = this._delayObservation(observation, dt);
    const [px, py, pz] = obs.position;
    const [vx, vy, vz] = obs.velocity;
    const [wx, wy, wz] = obs.angularVelocity;
    const { pitch, yaw, roll } = quatToEulerYXZ(obs.quaternion);

    // Landed & ordered to shut down / idle
    if (target.idleOnGround && obs.onGround) {
      this.altIntegral = 0;
      return this._applySlew({ collective: 0.04, elevator: 0, aileron: 0, rudder: 0 }, dt);
    }

    const dx = target.x - px;
    const dz = target.z - pz;
    const dist = Math.hypot(dx, dz);

    // 1. Desired horizontal velocity vector in world space
    const cruiseSpeed = target.speedMps ?? 18;
    const approachSpeed = Math.min(cruiseSpeed, dist * 0.48);
    let desVx = dist > 0.25 ? (dx / dist) * approachSpeed : 0;
    let desVz = dist > 0.25 ? (dz / dist) * approachSpeed : 0;

    // 1b. Obstacle-aware ultra-low building avoidance & gap threading
    // Consumes ONLY the harness-filtered `visibleObstacles` (never raw buildingData).
    const obstacles = obs.visibleObstacles ?? target.obstacles;
    const spdNow = Math.hypot(vx, vz);
    const estGroundY = Number.isFinite(obs.agl) ? py - obs.agl : -Infinity;
    // Keep a speed-proportional terrain clearance floor during cruise/weave so
    // rising ground never forces the helicopter into low-rise rooftops chasing an MSL waypoint.
    let minSafeAltM = -Infinity;
    if (!target.requireGround && !target.idleOnGround && Number.isFinite(estGroundY)) {
      const minAgl = Math.min(20, 10 + spdNow * 0.45);
      minSafeAltM = estGroundY + minAgl;
    }
    if (Array.isArray(obstacles) && obstacles.length > 0) {
      const look1 = 1.1;
      const look2 = 2.0;
      const baseClear = Number.isFinite(target.obstacleClearanceM) ? target.obstacleClearanceM : 48.0;
      const rotorClear = 4.025 + baseClear + Math.min(baseClear < 30 ? 12 : 28, spdNow * 0.65); // Turn-radius aware clearance
      const roofLookAhead = Math.max(36, spdNow * 2.6);
      let repX = 0;
      let repZ = 0;
      let closestClearanceM = Infinity;
      const speed = Math.hypot(desVx, desVz) || 1;
      const dirX = desVx / speed;
      const dirZ = desVz / speed;

      for (const b of obstacles) {
        const bw = b.width ?? b.w ?? 20;
        const bd = b.depth ?? b.d ?? 20;
        const bh = b.height ?? b.h ?? 60;
        const roofY = (b.baseY ?? 0) + bh;
        if (py > roofY + 14) continue; // Safely above this roof

        const bRad = Math.hypot(bw * 0.5, bd * 0.5);
        const radius = bRad + rotorClear;
        for (const [qx, qz, weight] of [
          [px, pz, 1.4],
          [px + vx * look1, pz + vz * look1, 1.0],
          [px + vx * look2, pz + vz * look2, 0.7],
        ]) {
          const rx = qx - b.x;
          const rz = qz - b.z;
          const d = Math.hypot(rx, rz);
          const roofAgl = Number.isFinite(estGroundY) ? roofY - estGroundY : roofY;
          if (d < bRad + roofLookAhead && roofAgl < 45 && !target.requireGround && !target.idleOnGround) {
            minSafeAltM = Math.max(minSafeAltM, roofY + 18);
          }
          if (d >= radius) continue;
          closestClearanceM = Math.min(closestClearanceM, d - bRad);
          const pen = (radius - d) / radius;
          const strength = (pen ** 1.15) * 95.0 * weight;
          let nx = d > 0.01 ? rx / d : -dirZ;
          let nz = d > 0.01 ? rz / d : dirX;
          // If approaching nearly head-on, slice sideways around the tower
          const headOn = -(nx * dirX + nz * dirZ);
          if (headOn > 0.25) {
            const side = (nx * -dirZ + nz * dirX) >= 0 ? 1 : -1;
            nx = nx * 0.45 + -dirZ * side * 0.95;
            nz = nz * 0.45 + dirX * side * 0.95;
          }
          repX += nx * strength;
          repZ += nz * strength;
        }
      }
      desVx += repX;
      desVz += repZ;
      const newSpd = Math.hypot(desVx, desVz);
      let maxSpd = Math.max(cruiseSpeed * 1.1, 18);
      // Ease forward speed when boxed in laterally by buildings so slew-limited
      // pitch/roll and climb inputs can clear rooftops and narrow gaps safely.
      if (closestClearanceM < 28 && !target.requireGround) {
        const scale = clamp(0.45 + (closestClearanceM / 28) * 0.55, 0.45, 1.0);
        maxSpd = Math.min(maxSpd, Math.max(11, cruiseSpeed * scale));
      }
      // If currently below a visible roofline or terrain clearance floor, bleed speed while climbing.
      const altDeficit = minSafeAltM - py;
      if (altDeficit > 2 && !target.requireGround) {
        const climbScale = clamp(1 - altDeficit / 22, 0.35, 1.0);
        maxSpd = Math.min(maxSpd, Math.max(8, cruiseSpeed * climbScale));
      }
      if (newSpd > maxSpd) {
        desVx = (desVx / newSpd) * maxSpd;
        desVz = (desVz / newSpd) * maxSpd;
      }
    }

    // Velocity error in body frame
    const { vFwd: errFwd, vRight: errRight } = worldToBodyHoriz(desVx - vx, desVz - vz, yaw);

    // 2. Desired pitch & roll attitude from velocity error
    // Nose-down (-pitch) accelerates forward (+vFwd); bank right (-roll) accelerates right (+vRight)
    const maxTilt = ((target.maxTiltDeg ?? 28) * Math.PI) / 180;
    let pitchCmd = clamp(-errFwd * 0.048, -maxTilt, maxTilt);
    let rollCmd = clamp(-errRight * 0.048, -maxTilt, maxTilt);
    // Cap the COMBINED tilt vector so simultaneous pitch+roll cannot exceed maxTilt
    const cmdNorm = Math.hypot(pitchCmd, rollCmd);
    if (cmdNorm > maxTilt) {
      const s = maxTilt / cmdNorm;
      pitchCmd *= s;
      rollCmd *= s;
    }

    // Inner-loop PD attitude control with stronger rate damping to prevent high-g overshoot
    // elevator > 0 -> nose up (+pitch); aileron > 0 -> bank right (-roll)
    const elevator = clamp((pitchCmd - pitch) * 3.0 - wx * 2.1, -1, 1);
    const aileron = clamp(-(rollCmd - roll) * 2.9 + wz * 2.0, -1, 1);

    // 3. Vertical channel -> collective with adaptive hover estimate (no oracle hoverCollectiveEst)
    const desiredAltM = Math.max(target.altM, minSafeAltM);
    const altErr = desiredAltM - py;
    const maxClimb = minSafeAltM > target.altM && altErr > 2
      ? Math.max(target.maxClimbMps ?? 6.5, 9.0)
      : (target.maxClimbMps ?? 6.5);
    const maxSink = target.maxSinkMps ?? 4.0;
    const vsiCmd = clamp(altErr * 0.85, -maxSink, maxClimb);
    const vsiErr = vsiCmd - vy;

    this.altIntegral = clamp(this.altIntegral + altErr * dt, -6, 6);
    if (!obs.onGround && Math.abs(vy) < 1.5 && Math.abs(pitch) < 0.25 && Math.abs(roll) < 0.25) {
      this.hoverEstimate = clamp(this.hoverEstimate + (altErr * 0.008 + vsiErr * 0.015) * dt, 0.35, 0.82);
    }
    const cosTilt = Math.max(0.62, Math.cos(pitch) * Math.cos(roll));
    const tiltBoost = ((1 / cosTilt) - 1) * 0.45;
    const collective = clamp(this.hoverEstimate + tiltBoost + vsiErr * 0.085 + this.altIntegral * 0.008, 0.04, 1.0);

    // 4. Coordinated heading & anti-torque pedal channel -> rudder
    // Point nose along horizontal travel vector when moving fast, otherwise hold target yaw
    let desYaw = target.holdYawRad ?? yaw;
    if (dist > 8 && Math.hypot(vx, vz) > 3.5 && target.holdYawRad === undefined) {
      desYaw = Math.atan2(-vx, -vz);
    }
    const yawErr = wrapAngleRad(desYaw - yaw);
    // Counteract CCW main-rotor reaction torque (left pedal = negative rudder)
    const antiTorqueBias = -clamp((obs.torquePct ?? 45) / 100 * 0.65, 0, 0.8);
    // Positive rudder = right pedal = yaw RIGHT (-Y)
    const rudder = clamp(antiTorqueBias - yawErr * 1.6 + wy * 0.9, -1, 1);

    return this._applySlew({ collective, elevator, aileron, rudder }, dt);
  }
}
