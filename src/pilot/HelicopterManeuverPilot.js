/**
 * Skilled human-like MD 500 maneuver pilot controller.
 *
 * Designed specifically for helicopter-unique maneuvers (hover pedal turn,
 * lateral hover slide, high-speed quick-stop flare, and steep J-hook landing)
 * with zero omniscient augmentation:
 *   - Composes the shared `HumanPilotLoop` for discrete visual-scan cadence
 *     and finite visual-motor reaction latency.
 *   - Consumes ONLY frozen, FOV/noise-limited observations from
 *     `buildHelicopterObservation()` — never `hoverCollectiveEst`, `sim`,
 *     `buildingData`, or oracle physics internals.
 *   - Operates with `yawAssist = false` (pure manual anti-torque pedal skill),
 *     learning hover collective and pedal trim adaptively from observed motion.
 *   - Applies continuous human stick/collective/pedal slew-rate limits.
 */
import { HumanPilotLoop } from './HumanPilotLoop.js';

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
  const vFwd = -s * vx - c * vz;
  const vRight = c * vx - s * vz;
  return { vFwd, vRight };
}

const NEUTRAL_CMD = Object.freeze({
  collective: 0.1,
  elevator: 0,
  aileron: 0,
  rudder: 0,
});

export const DEFAULT_SKILLED_HELI_LIMITS = Object.freeze({
  decisionPeriodS: 0.05,    // ~20 Hz active visual/instrument scan (skilled display pilot)
  reactionDelayS: 0.12,     // ~120 ms trained visual-motor reaction latency
  maxCollectiveRate: 0.95,  // smooth full collective travel in ~1.05 s
  maxCyclicRate: 3.1,       // crisp but physical cyclic stick rate (units/s)
  maxPedalRate: 2.8,        // skilled anti-torque pedal rate (units/s)
  hoverPrior: 0.52,         // generic MD 500 experience prior (NOT oracle physics est)
  pedalPrior: -0.34,        // generic CCW-rotor hover left-pedal prior
});

export class HelicopterManeuverPilot {
  constructor(opts = {}) {
    this.decisionPeriodS = opts.decisionPeriodS ?? DEFAULT_SKILLED_HELI_LIMITS.decisionPeriodS;
    this.reactionDelayS = opts.reactionDelayS ?? DEFAULT_SKILLED_HELI_LIMITS.reactionDelayS;
    this.maxCollectiveRate = opts.maxCollectiveRate ?? DEFAULT_SKILLED_HELI_LIMITS.maxCollectiveRate;
    this.maxCyclicRate = opts.maxCyclicRate ?? DEFAULT_SKILLED_HELI_LIMITS.maxCyclicRate;
    this.maxPedalRate = opts.maxPedalRate ?? DEFAULT_SKILLED_HELI_LIMITS.maxPedalRate;
    this.hoverPrior = opts.hoverPrior ?? DEFAULT_SKILLED_HELI_LIMITS.hoverPrior;
    this.pedalPrior = opts.pedalPrior ?? DEFAULT_SKILLED_HELI_LIMITS.pedalPrior;
    this.loop = new HumanPilotLoop({
      decisionPeriodS: this.decisionPeriodS,
      reactionDelayS: this.reactionDelayS,
      initialCommand: { ...NEUTRAL_CMD },
    });
    this.reset();
  }

  reset() {
    this.altIntegral = 0;
    this.hoverEstimate = this.hoverPrior;
    this.pedalTrim = this.pedalPrior;
    this.hoverRollTrim = 0;
    this._lastCmd = { ...NEUTRAL_CMD };
    this._lastDesired = { ...NEUTRAL_CMD };
    this.loop.reset({
      decisionPeriodS: this.decisionPeriodS,
      reactionDelayS: this.reactionDelayS,
      initialCommand: { ...NEUTRAL_CMD },
    });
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

  _decide(obs, target, scanDt) {
    const [px, py, pz] = obs.position;
    const [vx, vy, vz] = obs.velocity;
    const [wx, wy, wz] = obs.angularVelocity;
    const { pitch, yaw, roll } = quatToEulerYXZ(obs.quaternion);
    const agl = Number.isFinite(obs.agl) ? obs.agl : Math.max(0, py);

    // Landed & ordered to settle at flight idle
    if (target.idleOnGround && obs.onGround) {
      this.altIntegral = 0;
      return { collective: 0.04, elevator: 0, aileron: 0, rudder: 0 };
    }

    const dx = target.x - px;
    const dz = target.z - pz;
    const dist = Math.hypot(dx, dz);
    const horizSpeed = Math.hypot(vx, vz);

    // 1. Desired horizontal velocity vector in world space
    const cruiseSpeed = target.speedMps ?? 16;
    const decelGain = target.decelGain ?? 0.52;
    const approachSpeed = Math.min(cruiseSpeed, dist * decelGain);
    let desVx = dist > 0.2 ? (dx / dist) * approachSpeed : 0;
    let desVz = dist > 0.2 ? (dz / dist) * approachSpeed : 0;

    // 1b. Obstacle avoidance strictly from harness-filtered `visibleObstacles`
    const obstacles = obs.visibleObstacles;
    const estGroundY = Number.isFinite(obs.agl) ? py - obs.agl : -Infinity;
    let minSafeAltM = -Infinity;
    if (!target.requireGround && !target.idleOnGround && Number.isFinite(estGroundY)) {
      minSafeAltM = estGroundY + Math.min(18, 6 + horizSpeed * 0.35);
    }
    if (Array.isArray(obstacles) && obstacles.length > 0 && !target.requireGround) {
      const baseClear = Number.isFinite(target.obstacleClearanceM) ? target.obstacleClearanceM : 22.0;
      const rotorClear = 4.025 + baseClear + Math.min(16, horizSpeed * 0.45);
      const roofLookAhead = Math.max(28, horizSpeed * 2.2);
      const speedRef = Math.hypot(desVx, desVz) || 1;
      const dirX = desVx / speedRef;
      const dirZ = desVz / speedRef;
      let repX = 0;
      let repZ = 0;
      for (const b of obstacles) {
        const bw = b.width ?? b.w ?? 20;
        const bd = b.depth ?? b.d ?? 20;
        const bh = b.height ?? b.h ?? 60;
        const roofY = (b.baseY ?? 0) + bh;
        if (py > roofY + 10) continue;
        const bRad = Math.hypot(bw * 0.5, bd * 0.5);
        const radius = bRad + rotorClear;
        const dxB = px - b.x;
        const dzB = pz - b.z;
        const dNow = Math.hypot(dxB, dzB);
        // Prefer climbing cleanly over low-rise rooftops instead of trapping in lateral ping-pong.
        const roofAgl = Number.isFinite(estGroundY) ? roofY - estGroundY : roofY;
        if (dNow < bRad + roofLookAhead && roofAgl < 40 && !target.idleOnGround) {
          minSafeAltM = Math.max(minSafeAltM, roofY + 12);
          continue;
        }
        for (const [qx, qz, weight] of [
          [px, pz, 1.1],
          [px + vx * 1.1, pz + vz * 1.1, 0.8],
        ]) {
          const rx = qx - b.x;
          const rz = qz - b.z;
          const d = Math.hypot(rx, rz);
          if (d >= radius) continue;
          const pen = (radius - d) / radius;
          const strength = (pen ** 1.2) * 32.0 * weight;
          let nx = d > 0.01 ? rx / d : -dirZ;
          let nz = d > 0.01 ? rz / d : dirX;
          const headOn = -(nx * dirX + nz * dirZ);
          if (headOn > 0.25) {
            const side = (nx * -dirZ + nz * dirX) >= 0 ? 1 : -1;
            nx = nx * 0.35 + -dirZ * side * 0.95;
            nz = nz * 0.35 + dirX * side * 0.95;
          }
          repX += nx * strength;
          repZ += nz * strength;
        }
      }
      // Cap lateral repulsion so opposing towers cannot overpower forward intent into ping-pong.
      const maxRep = Math.max(8, cruiseSpeed * 0.95);
      const repMag = Math.hypot(repX, repZ);
      if (repMag > maxRep) {
        const s = maxRep / repMag;
        repX *= s;
        repZ *= s;
      }
      desVx += repX;
      desVz += repZ;
    }

    // Desired velocity error in body frame
    const { vFwd: errFwd, vRight: errRight } = worldToBodyHoriz(desVx - vx, desVz - vz, yaw);
    const { vFwd: vFwdNow } = worldToBodyHoriz(vx, vz, yaw);

    // 2. Desired attitude from velocity error (with explicit flare bias option)
    const maxTiltDeg = target.maxTiltDeg ?? 32;
    const maxTilt = (maxTiltDeg * Math.PI) / 180;
    const velToTilt = target.velToTilt ?? 0.052;
    const flareBiasRad = target.flareBiasDeg ? (target.flareBiasDeg * Math.PI) / 180 : 0;

    // Real-world translating tendency compensation: a skilled pilot learns slight
    // right-cyclic tilt during steady low-speed hover to cancel tail-rotor side thrust.
    if (!obs.onGround && horizSpeed < 3.5 && Math.abs(errRight) < 6.0 && Math.abs(roll) < 0.14) {
      this.hoverRollTrim = clamp(this.hoverRollTrim - errRight * 0.008 * scanDt, -0.09, 0.09);
    }

    // Nose-down (-pitch) accelerates forward (+vFwd); bank right (-roll) accelerates right (+vRight)
    let pitchCmd = clamp(-errFwd * velToTilt + flareBiasRad, -maxTilt, maxTilt);
    let rollCmd = clamp(-errRight * velToTilt + this.hoverRollTrim, -maxTilt, maxTilt);

    // Cap combined tilt vector so simultaneous pitch+roll stay inside bank limit
    const cmdNorm = Math.hypot(pitchCmd, rollCmd);
    if (cmdNorm > maxTilt) {
      const s = maxTilt / cmdNorm;
      pitchCmd *= s;
      rollCmd *= s;
    }

    // Inner-loop attitude PD with crisp rate damping
    const elevator = clamp((pitchCmd - pitch) * 3.1 - wx * 2.2, -1, 1);
    const aileron = clamp(-(rollCmd - roll) * 3.0 + wz * 2.1, -1, 1);

    // 3. Vertical channel -> collective with adaptive hover learning
    //    (zero oracle hoverCollectiveEst!)
    const desiredAltM = Math.max(target.altM, minSafeAltM);
    const altErr = desiredAltM - py;
    const maxClimb = target.maxClimbMps ?? 7.0;
    let maxSink = target.maxSinkMps ?? 4.5;

    // VRS-aware descent shaping: avoid steep vertical descent at low horizontal speed
    if (horizSpeed < 8.0 && !target.allowSteepVertical) {
      const vrsBlend = clamp(horizSpeed / 8.0, 0, 1);
      maxSink = Math.min(maxSink, 2.2 + vrsBlend * 2.3);
    }
    // Gentle IGE cushion on final skid settle
    if (target.requireGround && agl < 6.0) {
      maxSink = Math.min(maxSink, 0.75 + (agl / 6.0) * 1.1);
    }

    const vsiCmd = clamp(altErr * 0.9, -maxSink, maxClimb);
    const vsiErr = vsiCmd - vy;

    this.altIntegral = clamp(this.altIntegral + altErr * scanDt, -6, 6);
    if (!obs.onGround && Math.abs(vy) < 1.8 && Math.abs(pitch) < 0.28 && Math.abs(roll) < 0.28) {
      this.hoverEstimate = clamp(
        this.hoverEstimate + (altErr * 0.01 + vsiErr * 0.018) * scanDt,
        0.34,
        0.82,
      );
    }

    // Tilt compensation keeps altitude crisp during 40-50° banked J-hook turns
    const cosTilt = Math.max(0.58, Math.cos(pitch) * Math.cos(roll));
    const tiltBoost = ((1 / cosTilt) - 1) * 0.52;

    // Skilled anti-balloon flare coupling: when decelerating nose-up with forward speed,
    // anticipate inflow rise through the aft-tilted rotor disc and ease collective down.
    const flarePitchPos = Math.max(0, pitch);
    const flareDecelTerm = (vFwdNow > 4 && flarePitchPos > 0.06)
      ? -clamp(vFwdNow * flarePitchPos * 0.018, 0, 0.14)
      : 0;

    // Gentle collective bleed on ground settle once skids are basically down
    const collective = clamp(
      this.hoverEstimate + tiltBoost + flareDecelTerm + vsiErr * 0.088 + this.altIntegral * 0.008,
      0.04,
      1.0,
    );

    // 4. Anti-torque pedal channel (pure manual skill — zero yawAssist!)
    let desYaw = yaw;
    if (Number.isFinite(target.holdYawRad)) {
      desYaw = target.holdYawRad;
    } else if (dist > 6 && horizSpeed > 3.5) {
      desYaw = Math.atan2(-vx, -vz);
    }
    const yawErr = wrapAngleRad(desYaw - yaw);

    // Adaptive pedal trim learns the steady-state CCW reaction torque needed from observed yaw rate
    // (using only our own commanded collective — zero oracle torque formula).
    if (!obs.onGround && Math.abs(yawErr) < 0.35 && horizSpeed < 12) {
      this.pedalTrim = clamp(this.pedalTrim - (yawErr * 0.04 - wy * 0.03) * scanDt, -0.78, -0.05);
    }

    // Muscle-memory collective-to-pedal feed-forward ("pull up, push left pedal")
    const collDelta = collective - this.hoverEstimate;
    const antiTorqueFf = this.pedalTrim - collDelta * 0.52;
    const maxYawRate = target.maxYawRateRad ?? 1.4;
    const yawRateCmd = clamp(yawErr * 1.65, -maxYawRate, maxYawRate);
    // Positive rudder = right pedal = yaw RIGHT (-Y)
    const rudder = clamp(antiTorqueFf - (yawRateCmd - wy) * 0.85, -1, 1);

    return { collective, elevator, aileron, rudder };
  }

  /**
   * Step the pilot controller by `dt` seconds.
   *
   * @param {object} observation - Frozen observation from `buildHelicopterObservation()`
   * @param {object} target - Current maneuver phase target
   * @param {number} [dt=1/60]
   * @returns {{ collective: number, elevator: number, aileron: number, rudder: number }}
   */
  computeControls(observation, target, dt = 1 / 60) {
    const desired = this.loop.step(dt, () => this._decide(observation, target, this.decisionPeriodS));
    this._lastDesired = desired ?? this._lastDesired;
    return this._applySlew(this._lastDesired, dt);
  }
}
