/** Shared carrier-trap limits and trusted judge helpers.
 * One source of truth for mission judging and `land-on-vessel` objectives.
 * All speeds are deck-relative m/s unless the field name says otherwise.
 */

const number = (value, fallback) => Number.isFinite(value) ? value : fallback;

export const CARRIER_TRAP_LIMITS = Object.freeze({
  rulesVersion: 'carrier-trap-v1',
  maximumSinkRateMps: 4.0,
  maximumHeadingErrorDeg: 10,
  maximumRollDeg: 8,
  maximumLateralOffsetM: 6,
  maximumTouchdownSpeedMps: 78,
  wireEngageSpeedMps: 2.5,
  stopSpeedMps: 1.5,
  stopTicks: 360,
  maximumBounceTicks: 90,
  maximumBolterDistanceM: 15,
});

export function effectiveCarrierTrapLimits(overrides = {}) {
  const source = overrides?.carrierTrap ?? overrides ?? {};
  const limits = {};
  for (const [key, fallback] of Object.entries(CARRIER_TRAP_LIMITS)) {
    if (key === 'rulesVersion') continue;
    limits[key] = Math.max(0, number(source[key], fallback));
  }
  return Object.freeze({ ...CARRIER_TRAP_LIMITS, ...limits });
}

export const CARRIER_TRAP_PHASES = Object.freeze([
  'approach', 'touchdown', 'arrested', 'stopped', 'failed',
]);

/** Initialize trap state. `tick` is the current completed physics tick. */
export function createCarrierTrapState(tick = 0) {
  return {
    phase: 'approach',
    lastTick: tick,
    touchdownTick: null,
    touchdown: null,
    wireTick: null,
    stopTicks: 0,
    bounceTicks: 0,
    lastGrounded: false,
  };
}

function fail(state, result, reason) {
  state.phase = 'failed';
  return { ...result, status: 'failed', reason };
}

function wrapSignedDegrees(value) {
  return ((value + 540) % 360) - 180;
}

/**
 * Advance the trusted trap state from one completed physics snapshot.
 * Snapshot contract:
 * {
 *   tick, vesselId, onDeck, inArrestorZone, localX, localZ,
 *   deckRelativeSpeedMps, sinkRateMps, headingDeg, deckHeadingDeg,
 *   rollDeg, grounded, crashed, damaged, bodyContact, forwardProgressM, wireEngaged, passedArrestingWires
 * }
 */
export function updateCarrierTrap(state, snapshot, limits = CARRIER_TRAP_LIMITS, result = {}) {
  if (state.phase === 'failed' || state.phase === 'stopped') return result;
  const s = snapshot ?? {};
  if (!Number.isInteger(s.tick) || s.tick !== state.lastTick + 1) {
    return fail(state, result, 'invalid-trap-snapshot');
  }
  state.lastTick = s.tick;
  if (!s.onDeck && state.phase === 'approach') return result;
  const requiredMetrics = ['deckRelativeSpeedMps', 'sinkRateMps', 'headingDeg', 'deckHeadingDeg', 'rollDeg', 'localX', 'localZ'];
  if (requiredMetrics.some(key => !Number.isFinite(s[key]))) return fail(state, result, 'invalid-trap-snapshot');
  if (s.crashed || s.damaged || s.bodyContact) return fail(state, result, s.crashed ? 'crash' : s.bodyContact ? 'body-strike' : 'damage');
  if (!s.onDeck || !s.vesselId) {
    if (state.phase === 'approach') return result;
    if (state.phase === 'touchdown' || state.phase === 'arrested') return fail(state, result, 'left-deck');
  }
  if (state.touchdown?.vesselId && s.vesselId !== state.touchdown.vesselId) {
    return fail(state, result, 'left-deck');
  }

  const grounded = Boolean(s.grounded);
  const justTouched = grounded && !state.lastGrounded;
  state.lastGrounded = grounded;
  const speed = number(s.deckRelativeSpeedMps, Infinity);
  const sink = number(s.sinkRateMps, 0);
  const headingError = wrapSignedDegrees(number(s.headingDeg, 0) - number(s.deckHeadingDeg, 0));
  const lateral = Math.abs(number(s.localX, Infinity));

  if (state.phase === 'approach') {
    if (!justTouched) return result;
    if (!s.inArrestorZone && s.wireEngaged === undefined) return fail(state, result, 'touchdown-outside-arrestor-zone');
    if (lateral > limits.maximumLateralOffsetM) return fail(state, result, 'touchdown-outside-centerline');
    if (sink > limits.maximumSinkRateMps) return fail(state, result, 'hard-touchdown');
    if (Math.abs(headingError) > limits.maximumHeadingErrorDeg) return fail(state, result, 'unstable-touchdown');
    if (Math.abs(number(s.rollDeg, 0)) > limits.maximumRollDeg) return fail(state, result, 'unstable-touchdown');
    if (speed > limits.maximumTouchdownSpeedMps) return fail(state, result, 'bolter');
    state.phase = 'touchdown';
    state.touchdownTick = s.tick;
    state.touchdown = Object.freeze({
      tick: s.tick, vesselId: s.vesselId, localX: s.localX, localZ: s.localZ,
      sinkRateMps: sink, headingErrorDeg: headingError, rollDeg: s.rollDeg,
      deckRelativeSpeedMps: speed,
    });
    state.bounceTicks = 0;
    return result;
  }

  if (state.phase === 'touchdown') {
    if (!grounded) {
      state.bounceTicks += 1;
      if (state.bounceTicks > limits.maximumBounceTicks) return fail(state, result, 'bounce');
      return result;
    }
    const forward = number(s.forwardProgressM, 0);
    if ((s.passedArrestingWires && !s.wireEngaged) || (s.wireEngaged === undefined && !s.inArrestorZone
      && forward > limits.maximumBolterDistanceM)) return fail(state, result, 'bolter');
    const recontact = justTouched;
    if (recontact) {
      if (sink > limits.maximumSinkRateMps) return fail(state, result, 'hard-touchdown');
      if (Math.abs(headingError) > limits.maximumHeadingErrorDeg) return fail(state, result, 'unstable-touchdown');
      if (Math.abs(number(s.rollDeg, 0)) > limits.maximumRollDeg) return fail(state, result, 'unstable-touchdown');
    }
    if (state.wireTick === null && grounded && (s.wireEngaged ?? s.inArrestorZone)) {
      state.wireTick = s.tick;
      state.phase = 'arrested';
    }
    return result;
  }

  if (state.phase === 'arrested') {
    // Wire engagement commits the trap. Stop confirmation is deck-relative
    // speed held near zero on the vessel, not gear compression: an arrested
    // airframe can settle with its wheels momentarily unloaded.
    if (s.wireEngaged === false || (s.wireEngaged === undefined && !s.inArrestorZone && number(s.forwardProgressM, 0) > limits.maximumBolterDistanceM)) {
      return fail(state, result, 'bolter');
    }
    state.stopTicks = speed <= limits.stopSpeedMps ? state.stopTicks + 1 : 0;
    if (state.stopTicks >= limits.stopTicks) {
      state.phase = 'stopped';
      return { ...result, status: 'succeeded', reason: 'trapped', vesselId: s.vesselId };
    }
  }
  return result;
}
