import { FORBIDDEN_TOP_LEVEL_KEYS } from './ObservationContract.js';
import { validateCommand, validatePlainData } from './PilotProtocol.js';

/**
 * Outer-harness observation & command boundary for helicopter pilots,
 * built directly on the shared PilotProtocol and ObservationContract layers.
 *
 * The harness (NOT the pilot) filters world state into a frozen,
 * observation-limited plain-data snapshot before invoking the pilot:
 *   - No raw `sim`, `world`, `foliage`, `buildingData`, or `groundTruth` refs.
 *   - Only obstacles inside the forward canopy FOV (±fovHalfDeg) and range (maxRangeM).
 *   - Optional deterministic sensor noise on instrument readings.
 *   - Pilot commands are validated through PilotProtocol.validateCommand().
 */

export const DEFAULT_HELI_SENSOR_LIMITS = Object.freeze({
  fovHalfDeg: 85,   // MD 500 bubble canopy forward visual sector (±85° from nose)
  maxRangeM: 210,   // Clear-weather urban visual range (m)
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

/**
 * Build a frozen, FOV/range-limited observation snapshot at the outer harness.
 *
 * @param {object} telemetry - Trusted physics telemetry (never handed raw to pilot)
 * @param {Array<object>|null} rawBuildings - Harness-owned building list (never handed raw to pilot)
 * @param {object} [opts]
 * @returns {Readonly<object>}
 */
export function buildHelicopterObservation(telemetry, rawBuildings = null, opts = {}) {
  const fovHalfDeg = opts.fovHalfDeg ?? DEFAULT_HELI_SENSOR_LIMITS.fovHalfDeg;
  const maxRangeM = opts.maxRangeM ?? DEFAULT_HELI_SENSOR_LIMITS.maxRangeM;
  const noiseEnabled = opts.noiseEnabled ?? DEFAULT_HELI_SENSOR_LIMITS.noiseEnabled;
  const tick = opts.tick ?? 0;
  const seed = opts.seed ?? 'md500';
  const cosHalfFov = Math.cos((fovHalfDeg * Math.PI) / 180);

  const [px, py, pz] = telemetry.position;
  const [fx, fz] = forwardXZFromQuat(telemetry.quaternion);
  const n = (k, scale) => (noiseEnabled ? hashNoise(seed, k, tick) * scale : 0);

  // Filter buildings strictly at the harness boundary by visual range + canopy FOV
  const visibleObstacles = [];
  if (Array.isArray(rawBuildings)) {
    for (const b of rawBuildings) {
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.z)) continue;
      const dx = b.x - px;
      const dz = b.z - pz;
      const dist = Math.hypot(dx, dz);
      const bw = b.width ?? b.w ?? 20;
      const bd = b.depth ?? b.d ?? 20;
      const bRad = Math.hypot(bw * 0.5, bd * 0.5);
      // Close-proximity side/peripheral awareness within 40 m of the bubble canopy
      const surfaceDist = Math.max(0, dist - bRad);
      if (surfaceDist > maxRangeM) continue;
      if (surfaceDist > 40) {
        const dot = (dx * fx + dz * fz) / (dist || 1);
        if (dot < cosHalfFov) continue;
      }
      visibleObstacles.push(Object.freeze({
        x: b.x,
        z: b.z,
        width: bw,
        depth: bd,
        height: b.height ?? b.h ?? 60,
        baseY: b.baseY ?? 0,
      }));
    }
  }

  const obs = Object.freeze({
    position: Object.freeze([px + n('px', 0.25), py + n('py', 0.25), pz + n('pz', 0.25)]),
    velocity: Object.freeze([
      telemetry.velocity[0] + n('vx', 0.15),
      telemetry.velocity[1] + n('vy', 0.10),
      telemetry.velocity[2] + n('vz', 0.15),
    ]),
    quaternion: Object.freeze([...telemetry.quaternion]),
    angularVelocity: Object.freeze([
      telemetry.angularVelocity[0] + n('wx', 0.005),
      telemetry.angularVelocity[1] + n('wy', 0.005),
      telemetry.angularVelocity[2] + n('wz', 0.005),
    ]),
    agl: Math.max(0, (telemetry.agl ?? 0) + n('agl', 0.2)),
    onGround: Boolean(telemetry.onGround),
    torquePct: (telemetry.torquePct ?? 45) + n('trq', 0.5),
    hoverCollectiveEst: telemetry.hoverCollectiveEst ?? 0.52,
    visibleObstacles: Object.freeze(visibleObstacles),
  });

  return assertHelicopterObservation(obs);
}
