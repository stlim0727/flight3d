import { aftermathSeed, seededRandom } from './CrashAftermath.js';

/**
 * Whether a crash sets its fuel alight (#1301 phase 3). Ported from
 * Rolandjg/fableflight `crash.rs` (`crash_ignition_chance`, `Crash::new`):
 * the chance grows with the energy of the impact per kilogram, the fuel still
 * aboard and how steeply the aircraft went in. A tank already on fire goes up
 * almost surely, flying into a building always bursts the tanks, and a
 * ditching or nearly dry tanks never burn.
 */

// At or below this share of a full load nothing is left to burn.
export const IGNITION_MIN_FUEL = 0.02;
// A light aircraft's wreck burns about 70 s, an airliner's about 85 s.
export const FIRE_DURATION = Object.freeze({ light: 70, heavy: 85 });
// Wider than this (m) the aircraft counts as heavy: fableflight's span / 5.5 > 2.
const HEAVY_WINGSPAN = 11;
// Flown into these, the tanks always burst and go up.
const BUILDING_TYPES = new Set(['BUILDING', 'TOWER']);
// Ignition draws from its own stream of the aftermath seed, so the foam and
// trail draws stay as they were.
const IGNITION_SALT = 0x1f1a3e;

const clamp01 = value => Math.min(1, Math.max(0, value));

/** `crash_ignition_chance`: fuel share 0–1, impact energy (J/kg), steepness 0–1, ruptured tank. */
export function crashIgnitionChance(fuel, energyPerKg, steep, tankHit) {
  const share = clamp01(Number.isFinite(fuel) ? fuel : 0);
  if (share <= IGNITION_MIN_FUEL) return 0;
  if (tankHit) return 0.95 * share;
  const x = clamp01((energyPerKg - 250) / 1750);
  const severity = x * x * (3 - 2 * x);
  return severity * share * (0.45 + 0.55 * clamp01(steep));
}

/** Fuel aboard as a share of the tanks' capacity; no tanks means nothing to burn. */
export function fuelShare(engines) {
  const capacity = engines?.fuelCapacityKg;
  if (!(capacity > 0) || !Number.isFinite(engines?.fuelKg)) return 0;
  return clamp01(engines.fuelKg / capacity);
}

/** How long the wreck of an aircraft of this span burns, in seconds. */
export function fireDuration(wingspan) {
  return wingspan > HEAVY_WINGSPAN ? FIRE_DURATION.heavy : FIRE_DURATION.light;
}

/** Size of the wreck fire next to a light single's: fableflight's (span / 5.5)^0.75 for heavies. */
export function fireSize(wingspan) {
  if (!(wingspan > HEAVY_WINGSPAN)) return 1;
  return Math.min(2.5, Math.pow(wingspan / 5.5, 0.75) / Math.pow(HEAVY_WINGSPAN / 5.5, 0.75));
}

/**
 * The ignition outcome of a crash. `time` is the simulation time of the
 * impact: with the impact point it seeds the draw, as for `CrashAftermath`
 * (`seed`, when given, is that seed already computed).
 * Air bursts are left to the caller (`ignited: null`): they have no ground
 * wreck to burn.
 */
export function resolveCrashIgnition(crashResult, velocity, { fuel = 0, tankHit = false, time = 0, seed = null } = {}) {
  const share = clamp01(Number.isFinite(fuel) ? fuel : 0);
  const type = crashResult?.type;
  if (!type || type === 'AIR') return { fuel: share, steep: 0, chance: 0, ignited: null };
  const vx = velocity?.x ?? 0, vy = velocity?.y ?? 0, vz = velocity?.z ?? 0;
  const speed = Math.max(Math.hypot(vx, vy, vz), (crashResult.speedKnots || 0) / 1.94384);
  const steep = clamp01(-vy / Math.max(1, speed));
  const water = type === 'WATER';
  const ignitionBlocked = crashResult?.allowIgnition === false && !tankHit;
  const chance = (water || ignitionBlocked) ? 0 : crashIgnitionChance(share, 0.5 * speed * speed, steep, tankHit);
  let ignited = false;
  if (!water && !ignitionBlocked && share > IGNITION_MIN_FUEL) {
    if (BUILDING_TYPES.has(type)) ignited = true;
    else ignited = seededRandom((Number.isInteger(seed) ? seed : aftermathSeed(crashResult.point, time)) ^ IGNITION_SALT)() < chance;
  }
  return { fuel: share, steep, chance, ignited };
}
