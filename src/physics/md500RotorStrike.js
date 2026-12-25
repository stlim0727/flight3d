import { MD500_SPECS } from './HelicopterPhysics.js';

/** Rotate vector v = [x, y, z] by unit quaternion q = [x, y, z, w]. */
function quatRotate(q, v) {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/**
 * Pure geometric check for MD 500 main-rotor ground strike, tail-rotor strike,
 * and dynamic rollover. Checks both the continuous lowest point of the tilted
 * rotor disc and each of the 5 blade tip positions against terrain height.
 *
 * @param {object} heliState - HelicopterPhysics telemetry/state
 * @param {(x: number, z: number) => number} groundHeightAt
 * @param {object} [specs]
 * @returns {null | { reason: string, type: string, point: {x:number,y:number,z:number}, normal: {x:number,y:number,z:number}, mainRotorAngle: number, rotorRpmPct: number, tiltDeg: number }}
 */
export function detectRotorStrike(heliState, groundHeightAt = () => 0, specs = MD500_SPECS) {
  const pos = heliState.position;
  const q = heliState.quaternion;
  const angle = heliState.mainRotorAngle ?? 0;
  const rpmPct = heliState.rotorRpmPct ?? 100;
  const radius = specs.rotorRadiusM;

  // Main rotor hub & disc normal in world frame
  const mastOffset = quatRotate(q, [0, specs.rotorMastHeightM, 0]);
  const hub = [pos[0] + mastOffset[0], pos[1] + mastOffset[1], pos[2] + mastOffset[2]];
  const discUp = quatRotate(q, [0, 1, 0]);
  const tiltDeg = Math.acos(Math.max(-1, Math.min(1, discUp[1]))) * (180 / Math.PI);

  // 1. Check all 5 actual blade tips (catches rising terrain & exact strike phase)
  const blades = specs.rotorBlades ?? 5;
  for (let i = 0; i < blades; i++) {
    const theta = angle + (i * Math.PI * 2) / blades;
    const tipLocal = [Math.cos(theta) * radius, specs.rotorMastHeightM, -Math.sin(theta) * radius];
    const tipOffset = quatRotate(q, tipLocal);
    const tx = pos[0] + tipOffset[0];
    const ty = pos[1] + tipOffset[1];
    const tz = pos[2] + tipOffset[2];
    const gy = groundHeightAt(tx, tz);
    if (ty <= gy + 0.08) {
      return {
        reason: 'rotor-strike',
        type: 'terrain',
        point: { x: tx, y: gy, z: tz },
        normal: { x: 0, y: 1, z: 0 },
        mainRotorAngle: angle,
        rotorRpmPct: rpmPct,
        tiltDeg,
      };
    }
  }

  // 2. Analytic lowest point of the spinning disc ring (independent of discrete blade phase)
  const horizTilt = Math.sqrt(Math.max(0, 1 - discUp[1] * discUp[1]));
  if (horizTilt > 0.08) {
    const lowestY = hub[1] - radius * horizTilt;
    const dirLen = Math.hypot(discUp[0], discUp[2]) || 1;
    // Direction along the tilted disc that points most strongly downward:
    // if discUp leans +X, the +X side drops down? Wait: plane equation n·d = 0 ->
    // downward unit vector in plane along horiz projection of n has dy = -horizTilt
    // and horizontal direction opposite sign of discUp's horizontal? Check:
    // n = (s, c, 0), v = (-c, s, 0) -> n·v = 0; if s > 0, v.y = +s > 0 -> opposite is (c, -s, 0).
    const lx = hub[0] + (discUp[0] / dirLen) * (discUp[1] * radius);
    const lz = hub[2] + (discUp[2] / dirLen) * (discUp[1] * radius);
    const gy = groundHeightAt(lx, lz);
    if (lowestY <= gy + 0.08) {
      return {
        reason: 'rotor-strike',
        type: 'terrain',
        point: { x: lx, y: gy, z: lz },
        normal: { x: 0, y: 1, z: 0 },
        mainRotorAngle: angle,
        rotorRpmPct: rpmPct,
        tiltDeg,
      };
    }
  }

  // 3. Severe rollover / inversion near ground (even before blade tip touches)
  if (discUp[1] < 0.25 && (heliState.agl ?? 99) < 2.0) {
    const gy = groundHeightAt(hub[0], hub[2]);
    return {
      reason: 'rollover',
      type: 'terrain',
      point: { x: hub[0], y: gy, z: hub[2] },
      normal: { x: 0, y: 1, z: 0 },
      mainRotorAngle: angle,
      rotorRpmPct: rpmPct,
      tiltDeg,
    };
  }

  // 4. Tail rotor strike (require real ground penetration beyond skid bounce)
  // Tail rotor spins around local +X, so its lowest point drops by R * sqrt(1 - n.y^2).
  const tailOffset = quatRotate(q, [-0.32, 0.1485, specs.tailRotorArmM]);
  const tailNormal = quatRotate(q, [1, 0, 0]);
  const tailDropY = specs.tailRotorRadiusM * Math.sqrt(Math.max(0, 1 - tailNormal[1] * tailNormal[1]));
  const tailX = pos[0] + tailOffset[0];
  const tailY = pos[1] + tailOffset[1] - tailDropY;
  const tailZ = pos[2] + tailOffset[2];
  const tailGround = groundHeightAt(tailX, tailZ);
  if (tailY <= tailGround - 0.12) {
    return {
      reason: 'tail-rotor-strike',
      type: 'terrain',
      point: { x: tailX, y: tailGround, z: tailZ },
      normal: { x: 0, y: 1, z: 0 },
      mainRotorAngle: angle,
      rotorRpmPct: rpmPct,
      tiltDeg,
    };
  }

  return null;
}
