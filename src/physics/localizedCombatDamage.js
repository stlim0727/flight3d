import { addDamage } from './combatDamage.js';

// AA damage already accounts for near-miss distance and aircraft durability.
const AA_DAMAGE_FOR_FULL_IGNITION_CHANCE = 0.1;

// Add-on combat zones use the manifest's requested body-space thresholds.
export function classifyLocalizedHit({ x, y, z }) {
  if (x < -1.2) return 'wingL';
  if (x > 1.2) return 'wingR';
  if (z < -1.5) return 'engine';
  if (z > 1.5) return 'tail';
  return y > 0.3 ? 'cockpit' : 'fuselage';
}

export function createLocalizedDamage(config) {
  if (config?.damageMultiplier === undefined && config?.fuelFireChance === undefined) return null;
  return {
    multiplier: config.damageMultiplier ?? 1,
    fuelFireChance: config.fuelFireChance ?? 0,
    zones: { wingL: 0, wingR: 0, engine: 0, tail: 0, cockpit: 0, fuselage: 0 },
    cockpitHits: 0,
    hitCount: 0,
    burning: false,
    ignitionSource: null,
    wingLossSeconds: null,
  };
}

export function applyLocalizedHit(state, zone, amount, roll, { player = false, source = null } = {}) {
  const damage = amount * state.multiplier;
  state.zones[zone] = addDamage(state.zones[zone], damage * 1.35);
  state.hitCount++;
  if (zone === 'cockpit') state.cockpitHits++;
  const fuelFireChance = source === 'antiAir'
    ? state.fuelFireChance * Math.min(1, damage / AA_DAMAGE_FOR_FULL_IGNITION_CHANCE)
    : state.fuelFireChance;
  if (!state.burning && zone === 'fuselage' && roll < fuelFireChance) {
    state.burning = true;
    state.ignitionSource = source;
  }
  if (state.wingLossSeconds === null && (state.zones.wingL >= 1 || state.zones.wingR >= 1)) {
    state.wingLossSeconds = 0.65;
  }
  return {
    damage,
    injured: player && state.cockpitHits === 1,
    fatal: player ? state.cockpitHits >= 2 : state.zones.cockpit >= 0.35,
  };
}

export function advanceWingLoss(state, dt) {
  if (state?.wingLossSeconds == null) return false;
  state.wingLossSeconds -= dt;
  return state.wingLossSeconds <= 0;
}

export function localizedFireDamage(state, dt) {
  return state?.burning ? 0.025 * dt : 0;
}

export function localizedFlightEffects(state) {
  const { wingL, wingR, engine, tail } = state.zones;
  const injury = state.cockpitHits > 0 ? 0.85 : 1;
  const damageRollBias = (wingL - wingR) * (state.wingLossSeconds === null ? 0.14 : 0.65);
  return {
    rollBias: damageRollBias,
    rollAuthority: state.wingLossSeconds === null ? injury * (1 - Math.max(wingL, wingR) * 0.65) : 0,
    pitchYawAuthority: injury * (tail >= 1 ? 0 : tail > 0 ? 0.5 : 1),
    noseDown: tail >= 1 ? -0.05 : 0,
    throttleCap: engine >= 1 ? 0 : engine > 0 ? 0.75 : 1,
    engineFailed: engine >= 1,
    gLoadScale: injury < 1 ? 1.2 : 1,
  };
}

export function localizedRollMoment(effects, cl) {
  return effects.rollBias * (cl < 0 ? -1 : 1);
}

export function damageRoll(seed, hitIndex) {
  let bits = Math.imul(seed ^ hitIndex, 0x45d9f3b);
  bits = Math.imul(bits ^ (bits >>> 16), 0x45d9f3b);
  return ((bits ^ (bits >>> 16)) >>> 0) / 0x100000000;
}
