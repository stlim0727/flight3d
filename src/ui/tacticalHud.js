const RAD_TO_DEG = 180 / Math.PI;
const METERS_PER_NM = 1852;

/** Normalize an angle in degrees to [0, 360). */
export function normalizeHeadingDeg(deg) {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/**
 * Signed shortest angular difference `targetDeg - referenceDeg` in [-180, 180].
 * Handles the 359°/0° wrap smoothly without jumping to the opposite side.
 */
export function shortestRelativeBearingDeg(targetDeg, referenceDeg) {
  if (!Number.isFinite(targetDeg) || !Number.isFinite(referenceDeg)) return 0;
  let delta = ((targetDeg - referenceDeg) % 360 + 540) % 360 - 180;
  if (Object.is(delta, -0) || delta === -180) delta = delta === -180 ? 180 : 0;
  return delta;
}

/**
 * Compute live true bearing, player-relative bearing, and distance (NM) for
 * active scenario vessels keyed by instance ID (`vessel.id`).
 * World frame: +x east, -z north.
 */
export function computeVesselBearings(playerPos, playerHeadingDeg, vessels = []) {
  if (!playerPos || !Number.isFinite(playerPos.x) || !Number.isFinite(playerPos.z)) return [];
  if (!Array.isArray(vessels) || vessels.length === 0) return [];
  const heading = normalizeHeadingDeg(playerHeadingDeg ?? 0);
  const result = [];
  for (const vessel of vessels) {
    if (!vessel?.id || !vessel?.position) continue;
    const vx = vessel.position.x;
    const vz = vessel.position.z;
    if (!Number.isFinite(vx) || !Number.isFinite(vz)) continue;
    const dx = vx - playerPos.x;
    const dz = vz - playerPos.z;
    const distanceM = Math.hypot(dx, dz);
    const trueBearingDeg = distanceM > 1e-3
      ? normalizeHeadingDeg(Math.atan2(dx, -dz) * RAD_TO_DEG)
      : heading;
    const relativeBearingDeg = shortestRelativeBearingDeg(trueBearingDeg, heading);
    result.push({
      id: vessel.id,
      vesselId: vessel.descriptor?.id ?? vessel.id,
      name: vessel.descriptor?.name ?? vessel.id,
      faction: vessel.faction ?? 'neutral',
      bearingDeg: trueBearingDeg,
      relativeBearingDeg,
      distanceM,
      distanceNm: distanceM / METERS_PER_NM,
    });
  }
  return result;
}

export function hudFlightOverlay(hudConfig) {
  return hudConfig?.flightOverlay ?? (hudConfig?.preset === 'ww2-prop' ? 'reflector' : 'flight');
}

export function hudEngineReadout(hudConfig) {
  return hudConfig?.engineReadout ?? (hudConfig?.preset === 'ww2-prop' ? 'propeller' : 'turbine');
}

/**
 * Resolve effective HUD weapon and RWR capabilities for an aircraft and active
 * HUD preset. Keeps missile-capable aircraft with 0 remaining rounds distinct
 * from guns-only aircraft, and gates RWR on its own capability.
 */
export function resolveCombatCapabilities({
  aircraftId = null,
  aircraftConfig = null,
  hudConfig = null,
} = {}) {
  const isF16 = aircraftId === 'F16';
  const weapons = aircraftConfig?.weapons ?? null;
  const hasGuns = isF16 || Boolean(weapons?.guns?.length);
  const aircraftMissiles = isF16 || weapons?.missiles === true;
  const hasMissiles = aircraftMissiles && hudConfig?.showMissiles !== false;
  const aircraftRwr = weapons?.rwr !== undefined
    ? weapons.rwr === true
    : (isF16 || aircraftMissiles);
  const hasRwr = aircraftRwr && hudConfig?.showRwr !== false;
  return Object.freeze({
    hasGuns,
    hasMissiles,
    hasRwr,
    preset: hudConfig?.preset ?? 'default',
    ...(hudConfig?.flightOverlay === undefined ? {} : { flightOverlay: hudConfig.flightOverlay }),
    gunsight: hudConfig?.gunsight ?? (hudFlightOverlay(hudConfig) === 'reflector' ? 'reflector-mk8' : 'default'),
  });
}

/**
 * Determine whether the simulator is supplying meaningful RPM telemetry for
 * a prop/piston instrument readout.
 */
export function resolvePropellerRpm(telemetry) {
  const rpm = telemetry?.engine1?.rpm ?? telemetry?.rpm;
  return Number.isFinite(rpm) && rpm > 0 ? Math.round(rpm) : null;
}

/**
 * Build a pure tactical HUD snapshot from the active `AddonScenarioRunner`
 * state, combat formation counts, and live vessel positions.
 * Returns `null` when no scenario is active or the session has ended.
 */
export function buildScenarioHudSnapshot({
  runnerState = null,
  groupCounts = null,
  remainingHostiles = null,
  vessels = [],
  playerPos = null,
  playerHeadingDeg = 0,
  showObjectives = true,
  showVessels = true,
} = {}) {
  if (!runnerState || runnerState.status === 'idle' || !runnerState.scenarioId) {
    return null;
  }
  const current = runnerState.currentObjective ?? null;
  let objectiveHostilesRemaining = null;
  let countdownSec = null;

  if (current?.type === 'destroy-group') {
    if (current.groupId && groupCounts) {
      const stats = typeof groupCounts.get === 'function'
        ? groupCounts.get(current.groupId)
        : groupCounts[current.groupId];
      if (stats && Number.isFinite(stats.alive)) {
        objectiveHostilesRemaining = stats.alive;
      }
    }
    if (objectiveHostilesRemaining === null && Number.isFinite(remainingHostiles)) {
      objectiveHostilesRemaining = remainingHostiles;
    }
  } else if (current?.type === 'survive') {
    const duration = Number.isFinite(current.durationSec) ? current.durationSec : 60;
    const elapsed = Number.isFinite(runnerState.objectiveElapsedSec) ? runnerState.objectiveElapsedSec : 0;
    countdownSec = Math.max(0, Math.ceil(duration - elapsed));
  }

  return Object.freeze({
    status: runnerState.status,
    scenarioId: runnerState.scenarioId,
    title: runnerState.title ?? runnerState.scenarioId,
    briefingText: runnerState.briefing?.text ?? null,
    objectiveIndex: runnerState.objectiveIndex ?? 0,
    totalObjectives: runnerState.totalObjectives ?? 0,
    currentObjective: current,
    objectiveHostilesRemaining,
    countdownSec,
    showObjectives: Boolean(showObjectives),
    vessels: showVessels
      ? Object.freeze(computeVesselBearings(playerPos, playerHeadingDeg, vessels))
      : Object.freeze([]),
  });
}
