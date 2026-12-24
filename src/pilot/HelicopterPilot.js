/**
 * Pure closed-loop MD 500 helicopter pilot controller.
 *
 * Drives the real HelicopterPhysics strictly through the 4 standard pilot inputs:
 *   { collective [0..1], elevator [-1..1], aileron [-1..1], rudder [-1..1] }
 * No position/quaternion scripting, no teleporting, no artificial forces.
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

export class HelicopterPilot {
  constructor() {
    this.altIntegral = 0;
  }

  reset() {
    this.altIntegral = 0;
  }

  /**
   * Compute 4-axis pilot inputs to reach the target state.
   *
   * @param {object} telemetry - HelicopterPhysics.getTelemetry()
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
  computeControls(telemetry, target, dt = 1 / 60) {
    const [px, py, pz] = telemetry.position;
    const [vx, vy, vz] = telemetry.velocity;
    const [wx, wy, wz] = telemetry.angularVelocity;
    const { pitch, yaw, roll } = quatToEulerYXZ(telemetry.quaternion);

    // Landed & ordered to shut down / idle
    if (target.idleOnGround && telemetry.onGround) {
      this.altIntegral = 0;
      return { collective: 0.04, elevator: 0, aileron: 0, rudder: 0 };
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
    const obstacles = telemetry.visibleObstacles ?? target.obstacles;
    let altClearBoost = 0;
    if (Array.isArray(obstacles) && obstacles.length > 0) {
      const spdNow = Math.hypot(vx, vz);
      const look1 = 1.1;
      const look2 = 2.0;
      const rotorClear = 4.025 + 48.0 + Math.min(28, spdNow * 0.65); // Turn-radius aware clearance
      let repX = 0;
      let repZ = 0;
      const speed = Math.hypot(desVx, desVz) || 1;
      const dirX = desVx / speed;
      const dirZ = desVz / speed;

      for (const b of obstacles) {
        const bw = b.width ?? b.w ?? 20;
        const bd = b.depth ?? b.d ?? 20;
        const bh = b.height ?? b.h ?? 60;
        const roofY = (b.baseY ?? 0) + bh;
        if (py > roofY + 10) continue; // Safely above this roof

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
          if (d >= radius) continue;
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
          if (d < bRad + 18 && roofY < 130) {
            altClearBoost = Math.max(altClearBoost, (roofY + 14 - py) * 0.5);
          }
        }
      }
      desVx += repX;
      desVz += repZ;
      const newSpd = Math.hypot(desVx, desVz);
      const maxSpd = Math.max(cruiseSpeed * 1.1, 18);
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
    const elevator = clamp((pitchCmd - pitch) * 3.4 - wx * 1.95, -1, 1);
    const aileron = clamp(-(rollCmd - roll) * 3.2 + wz * 1.90, -1, 1);

    // 3. Vertical channel -> collective with hover feedforward & tilt compensation
    const altErr = (target.altM + altClearBoost) - py;
    const maxClimb = target.maxClimbMps ?? 6.5;
    const maxSink = target.maxSinkMps ?? 4.0;
    const vsiCmd = clamp(altErr * 0.85, -maxSink, maxClimb);
    const vsiErr = vsiCmd - vy;

    this.altIntegral = clamp(this.altIntegral + altErr * dt, -6, 6);
    const cosTilt = Math.max(0.62, Math.cos(pitch) * Math.cos(roll));
    const hoverEst = telemetry.hoverCollectiveEst ?? 0.52;
    const tiltBoost = ((1 / cosTilt) - 1) * 0.45;
    const collective = clamp(hoverEst + tiltBoost + vsiErr * 0.085 + this.altIntegral * 0.008, 0.04, 1.0);

    // 4. Coordinated heading & anti-torque pedal channel -> rudder
    // Point nose along horizontal travel vector when moving fast, otherwise hold target yaw
    let desYaw = target.holdYawRad ?? yaw;
    if (dist > 8 && Math.hypot(vx, vz) > 3.5 && target.holdYawRad === undefined) {
      desYaw = Math.atan2(-vx, -vz);
    }
    const yawErr = wrapAngleRad(desYaw - yaw);
    // Counteract CCW main-rotor reaction torque (left pedal = negative rudder)
    const antiTorqueBias = -clamp((telemetry.torquePct ?? 45) / 100 * 0.65, 0, 0.8);
    // Positive rudder = right pedal = yaw RIGHT (-Y)
    const rudder = clamp(antiTorqueBias - yawErr * 1.6 + wy * 0.9, -1, 1);

    return { collective, elevator, aileron, rudder };
  }
}
