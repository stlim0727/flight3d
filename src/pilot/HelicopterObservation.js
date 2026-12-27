import { FORBIDDEN_TOP_LEVEL_KEYS } from './ObservationContract.js';
import { validateCommand, validatePlainData } from './PilotProtocol.js';

/**
 * Outer-harness observation & command boundary for helicopter pilots,
 * built directly on the shared PilotProtocol and ObservationContract layers.
 *
 * The harness (NOT the pilot) filters world state into a frozen,
 * observation-limited plain-data snapshot before invoking the pilot:
 *   - No raw `sim`, `world`, `foliage`, `buildingData`, `groundTruth`, or
 *     oracle physics internals (such as `hoverCollectiveEst`).
 *   - Only obstacles inside the forward canopy FOV (±fovHalfDeg), visual range
 *     (maxRangeM), and line-of-sight (occluded towers behind closer buildings
 *     are stripped). Only rotor-disc proximity (<= peripheralBubbleM) bypasses FOV.
 *   - Optional deterministic sensor noise on attitude, instruments, and
 *     visually estimated obstacle centers/sizes.
 *   - Pilot commands are validated through PilotProtocol.validateCommand().
 */

export const DEFAULT_HELI_SENSOR_LIMITS = Object.freeze({
  fovHalfDeg: 130,       // MD 500 wrap-around bubble canopy panoramic visual sector (±130° from nose)
  maxRangeM: 520,        // Clear-weather urban visual range (m)
  peripheralBubbleM: 10, // Close rotor-disc proximity awareness only (no 40 m 360° leak)
  occlusionEnabled: true,
  noiseEnabled: false,
});

function hashNoise(seed, key, tick) {
  let h = 2166136261;
  const s = `${seed}:${key}:${tick}`;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  }
  return (((h ^ (h >>> 16)) >>> 0) / 4294967296) * 2 - 1; // [-1, 1]
}

function quatMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function perturbQuaternion(q, dPitchRad, dYawRad, dRollRad) {
  const hp = dPitchRad * 0.5;
  const hy = dYawRad * 0.5;
  const hr = dRollRad * 0.5;
  const dq = quatMul(
    quatMul([0, Math.sin(hy), 0, Math.cos(hy)], [Math.sin(hp), 0, 0, Math.cos(hp)]),
    [0, 0, Math.sin(hr), Math.cos(hr)],
  );
  const out = quatMul(q, dq);
  const len = Math.hypot(out[0], out[1], out[2], out[3]) || 1;
  return [out[0] / len, out[1] / len, out[2] / len, out[3] / len];
}

/** Validate that an observation packet contains no leaked simulator internals. */
export function assertHelicopterObservation(obs) {
  if (!obs || typeof obs !== 'object') {
    throw new Error('Observation boundary violation: observation must be an object');
  }
  for (const key of FORBIDDEN_TOP_LEVEL_KEYS) {
    if (key in obs) {
      throw new Error(`Observation boundary violation: forbidden key "${key}"`);
    }
  }
  if ('hoverCollectiveEst' in obs) {
    throw new Error('Observation boundary violation: forbidden oracle key "hoverCollectiveEst"');
  }
  if (!Array.isArray(obs.visibleObstacles)) {
    throw new Error('Observation boundary violation: visibleObstacles must be an array');
  }
  const plain = validatePlainData(obs);
  if (!plain.ok) {
    throw new Error(`Observation boundary violation: ${plain.error}`);
  }
  return obs;
}

/**
 * Validate a helicopter pilot command through the shared PilotProtocol contract.
 * Maps helicopter `collective` [0..1] onto protocol `throttle` [0..1] with `brakes: 0`.
 */
export function validateHelicopterCommand(ctrl) {
  const mapped = {
    elevator: ctrl?.elevator,
    aileron: ctrl?.aileron,
    rudder: ctrl?.rudder,
    throttle: ctrl?.collective,
    brakes: 0,
  };
  const checked = validateCommand(mapped);
  if (!checked.ok) return checked;
  return {
    ok: true,
    command: {
      collective: checked.command.throttle,
      elevator: checked.command.elevator,
      aileron: checked.command.aileron,
      rudder: checked.command.rudder,
    },
  };
}

/**
 * Compute forward horizontal unit vector (-Z rotated by yaw around +Y)
 * from quaternion [x, y, z, w].
 */
function forwardXZFromQuat(q) {
  const [x, y, z, w] = q;
  // R * (0, 0, -1)
  const fx = -2 * (x * z + w * y);
  const fz = -(1 - 2 * (x * x + y * y));
  const len = Math.hypot(fx, fz) || 1;
  return [fx / len, fz / len];
}

/** Check whether a closer building blocks the 2D line of sight to target (tx, tz) at pilot altitude py. */
function isOccludedByCloser(px, py, pz, target, blockers) {
  const vx = target.x - px;
  const vz = target.z - pz;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-4) return false;
  const targetRoof = target.baseY + target.height;
  for (const occ of blockers) {
    const occRoof = occ.baseY + occ.height;
    // Only occlude if the closer tower is tall enough to block sight at pilot eye height
    const occluderHeightRatio = occ.dist / target.dist;
    const sightHeightAtOcc = py + (Math.min(targetRoof, py) - py) * occluderHeightRatio;
    if (occRoof < sightHeightAtOcc - 1) continue;
    const wx = occ.x - px;
    const wz = occ.z - pz;
    const t = (wx * vx + wz * vz) / lenSq;
    if (t <= 0.05 || t >= 0.95) continue;
    const closestX = px + vx * t;
    const closestZ = pz + vz * t;
    const perpDist = Math.hypot(occ.x - closestX, occ.z - closestZ);
    // Conservative inscribed-circle blocker footprint (prevents false hiding of wide edges)
    const occBlockRad = Math.min(occ.width, occ.depth) * 0.45;
    if (perpDist < occBlockRad) return true;
  }
  return false;
}

/**
 * Build a frozen, FOV/range/occlusion-limited observation snapshot at the outer harness.
 *
 * @param {object} telemetry - Trusted physics telemetry (never handed raw to pilot)
 * @param {Array<object>|null} rawBuildings - Harness-owned building list (never handed raw to pilot)
 * @param {object} [opts]
 * @returns {Readonly<object>}
 */
export function buildHelicopterObservation(telemetry, rawBuildings = null, opts = {}) {
  const fovHalfDeg = opts.fovHalfDeg ?? DEFAULT_HELI_SENSOR_LIMITS.fovHalfDeg;
  const maxRangeM = opts.maxRangeM ?? DEFAULT_HELI_SENSOR_LIMITS.maxRangeM;
  const peripheralBubbleM = opts.peripheralBubbleM ?? DEFAULT_HELI_SENSOR_LIMITS.peripheralBubbleM;
  const occlusionEnabled = opts.occlusionEnabled ?? DEFAULT_HELI_SENSOR_LIMITS.occlusionEnabled;
  const noiseEnabled = opts.noiseEnabled ?? DEFAULT_HELI_SENSOR_LIMITS.noiseEnabled;
  const tick = opts.tick ?? 0;
  const seed = opts.seed ?? 'md500';
  const cosHalfFov = Math.cos((fovHalfDeg * Math.PI) / 180);

  const [px, py, pz] = telemetry.position;
  const [fx, fz] = forwardXZFromQuat(telemetry.quaternion);
  const n = (k, scale) => (noiseEnabled ? hashNoise(seed, k, tick) * scale : 0);

  // Filter buildings strictly at the harness boundary by visual range + canopy FOV
  const candidates = [];
  if (Array.isArray(rawBuildings)) {
    for (const b of rawBuildings) {
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.z)) continue;
      const dx = b.x - px;
      const dz = b.z - pz;
      const dist = Math.hypot(dx, dz);
      const bw = b.width ?? b.w ?? 20;
      const bd = b.depth ?? b.d ?? 20;
      const bRad = Math.hypot(bw * 0.5, bd * 0.5);
      const surfaceDist = Math.max(0, dist - bRad);
      if (surfaceDist > maxRangeM) continue;
      if (surfaceDist > peripheralBubbleM) {
        const dot = (dx * fx + dz * fz) / (dist || 1);
        if (dot < cosHalfFov) continue;
      }
      candidates.push({
        x: b.x,
        z: b.z,
        width: bw,
        depth: bd,
        height: b.height ?? b.h ?? 60,
        baseY: b.baseY ?? 0,
        dist,
        surfaceDist,
      });
    }
  }

  candidates.sort((a, b) => a.surfaceDist - b.surfaceDist);
  const visible = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (occlusionEnabled && isOccludedByCloser(px, py, pz, c, visible)) continue;
    visible.push(c);
  }

  // Apply range-proportional visual estimation noise when enabled
  const visibleObstacles = visible.map((c, idx) => {
    const posScale = noiseEnabled ? Math.max(0.5, c.dist * 0.025) : 0;
    const sizeScale = noiseEnabled ? Math.max(0.5, c.dist * 0.02) : 0;
    return Object.freeze({
      x: c.x + n(`ox${idx}`, posScale),
      z: c.z + n(`oz${idx}`, posScale),
      width: Math.max(4, c.width + n(`ow${idx}`, sizeScale)),
      depth: Math.max(4, c.depth + n(`od${idx}`, sizeScale)),
      height: Math.max(4, c.height + n(`oh${idx}`, sizeScale)),
      baseY: c.baseY,
    });
  });

  const degToRad = Math.PI / 180;
  const noisyQuat = noiseEnabled
    ? perturbQuaternion(
        telemetry.quaternion,
        n('ap', 0.45 * degToRad),
        n('ay', 0.65 * degToRad),
        n('ar', 0.45 * degToRad),
      )
    : [...telemetry.quaternion];

  const obs = Object.freeze({
    position: Object.freeze([px + n('px', 0.75), py + n('py', 0.5), pz + n('pz', 0.75)]),
    velocity: Object.freeze([
      telemetry.velocity[0] + n('vx', 0.35),
      telemetry.velocity[1] + n('vy', 0.2),
      telemetry.velocity[2] + n('vz', 0.35),
    ]),
    quaternion: Object.freeze(noisyQuat),
    angularVelocity: Object.freeze([
      telemetry.angularVelocity[0] + n('wx', 0.01),
      telemetry.angularVelocity[1] + n('wy', 0.01),
      telemetry.angularVelocity[2] + n('wz', 0.01),
    ]),
    agl: Math.max(0, (telemetry.agl ?? 0) + n('agl', 0.4)),
    onGround: Boolean(telemetry.onGround),
    torquePct: (telemetry.torquePct ?? 45) + n('trq', 1.0),
    visibleObstacles: Object.freeze(visibleObstacles),
  });

  return assertHelicopterObservation(obs);
}
