import { validateAddonManifest } from './addonContract.js';
import { legacyFormationPilotProfile } from '../content/compatibility/legacyFormationPilots.js';

function freezeCopy(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return Object.freeze(value.map(freezeCopy));
  const copy = {};
  for (const [key, item] of Object.entries(value)) {
    copy[key] = freezeCopy(item);
  }
  return Object.freeze(copy);
}

function resolveRecovery(scenario) {
  if (scenario.recovery) return scenario.recovery;
  // Older carrier manifests declare a page-level adapter alongside the same
  // data required by host-owned recovery. Only bind that data.
  const carrierRecovery = 'carrier-landing-v1';
  return scenario.missionAdapter?.missionId === carrierRecovery
    && scenario.pilotProfile?.missionId === carrierRecovery
    && scenario.objectives.filter(objective => objective.type === 'land-on-vessel').length === 1
    ? carrierRecovery : null;
}

/**
 * Bind a pinned `scenario` addon manifest from a resolved profile into a frozen
 * runtime descriptor, resolving its required aircraft and region landmarks.
 */
export function scenarioPackFromProfile(profile, packId, { coreVersion } = {}) {
  const pin = profile?.pins?.find(entry => entry.id === packId);
  if (!pin) throw new Error(`profile does not pin ${packId}`);
  const manifest = pin.manifest;
  const result = validateAddonManifest(manifest, { coreVersion });
  if (!result.ok) throw new Error(`invalid pinned addon: ${result.errors.join('; ')}`);
  if (manifest.id !== packId || manifest.version !== pin.version) {
    throw new Error(`pinned manifest identity mismatch for ${packId}`);
  }
  if (!manifest.scenario) throw new Error(`${packId} is not a scenario addon`);

  const scenario = manifest.scenario;
  const requiredIds = new Set((scenario.requiredAddons ?? []).map(req => req.id));
  const pins = profile?.pins ?? [];

  const aircraftPin = pins.find(entry => entry.manifest?.aircraft && requiredIds.has(entry.id))
    ?? pins.find(entry => entry.manifest?.aircraft)
    ?? null;
  const regionPins = pins.filter(entry => entry.manifest?.region);

  const landmarks = {};
  for (const regionPin of regionPins) {
    for (const override of regionPin.manifest.region.buildingOverrides ?? []) {
      if (!override?.id || !override?.bounds) continue;
      const { west, south, east, north } = override.bounds;
      if ([west, south, east, north].every(Number.isFinite)) {
        landmarks[override.id] = Object.freeze({
          id: override.id,
          latitude: (south + north) * 0.5,
          longitude: (west + east) * 0.5,
          bounds: Object.freeze({ west, south, east, north }),
        });
      }
    }
  }

  for (const objective of scenario.objectives ?? []) {
    if (objective?.type === 'photograph-landmark' && regionPins.length > 0 && !landmarks[objective.landmarkId]) {
      throw new Error(`unresolved landmark coordinates for ${objective.landmarkId}`);
    }
  }

  const vesselPlacements = new Map((scenario.vessels ?? []).map(vessel => [vessel?.id, vessel?.vesselId]));
  for (const objective of scenario.objectives ?? []) {
    if (objective?.type !== 'land-on-vessel') continue;
    const placementId = objective.vesselId;
    if (!vesselPlacements.has(placementId)) {
      throw new Error(`land-on-vessel objective ${objective.id} references unresolved vessel ${placementId}`);
    }
    objective.resolvedVesselId = vesselPlacements.get(placementId);
  }

  return Object.freeze({
    id: scenario.id,
    packId,
    version: pin.version,
    sha256: pin.sha256,
    title: scenario.title ?? scenario.id,
    briefing: scenario.briefing ?? null,
    flightUi: freezeCopy(scenario.flightUi ?? []),
    description: scenario.description ?? null,
    kind: scenario.kind,
    spectator: scenario.spectator === true,
    spectatorViews: freezeCopy(scenario.spectatorViews ?? []),
    timeOfDay: Number.isFinite(scenario.timeOfDay) ? scenario.timeOfDay : null,
    start: freezeCopy(scenario.start),
    pilotProfile: freezeCopy(scenario.pilotProfile ?? null),
    pilotProgram: freezeCopy(scenario.pilotProgram ?? null),
    behavior: freezeCopy(scenario.behavior ?? null),
    effects: freezeCopy(scenario.effects ?? null),
    uiController: freezeCopy(scenario.uiController ?? null),
    scripts: freezeCopy(scenario.scripts ?? []),
    recovery: resolveRecovery(scenario),
    objectives: freezeCopy(scenario.objectives ?? []),
    events: freezeCopy(scenario.events ?? []),
    formations: freezeCopy((scenario.formations ?? []).map(formation => {
      const pilotProfile = formation.pilotProfile ?? legacyFormationPilotProfile(formation);
      // Inline profiles inherit their owning formation's aircraft.
      return pilotProfile
        ? { ...formation, pilotKind: formation.pilotKind ?? pilotProfile.pilotKind ?? 'dogfight',
          pilotProfile: { ...pilotProfile, aircraftId: formation.aircraftId } }
        : formation;
    })),
    vessels: freezeCopy(scenario.vessels ?? []),
    requiredAddons: freezeCopy(scenario.requiredAddons ?? []),
    aircraftId: aircraftPin?.manifest?.aircraft?.id ?? null,
    aircraftPackId: aircraftPin?.id ?? null,
    landmarks: Object.freeze(landmarks),
  });
}

/** Return all scenario descriptors pinned by a resolved addon pack. */
export function pinnedAddonScenarioList(pack) {
  if (Array.isArray(pack?.scenarios) && pack.scenarios.length > 0) return pack.scenarios;
  return pack?.scenario ? [pack.scenario] : [];
}

export function pinnedAddonScenarioForPoint(pack, pointId) {
  if (!pointId?.startsWith('scenario:')) return null;
  const id = pointId.slice('scenario:'.length);
  return pinnedAddonScenarioList(pack).find(item => item.packId === id || item.id === id) ?? null;
}

/** Resolve a published catalog ID or its short scenario ID. */
export function publishedScenarioById(packState, id) {
  if (!id) return null;
  const scenarios = packState?.scenarios ?? [];
  return scenarios.find(scenario => scenario.packId === id)
    ?? scenarios.find(scenario => scenario.id === id)
    ?? null;
}

/** Explicit pack hour for a sortie: selected scenario, then pack default, then pack-level. */
export function declaredScenarioTimeOfDay(packState, scenarioPackId = null) {
  const selected = scenarioPackId
    ? (packState?.scenarios ?? []).find(item => item.packId === scenarioPackId)
    : null;
  for (const hours of [selected?.timeOfDay, packState?.defaultScenario?.timeOfDay, packState?.pack?.timeOfDay]) {
    if (Number.isFinite(hours) && hours >= 0 && hours < 24) return hours;
  }
  return null;
}

/**
 * Convert a WGS84 addon scenario into a map bookmark/plan entry compatible with
 * the lobby map picker and ScenarioStartCoordinator.
 */
export function addonScenarioBookmarks(pack) {
  const scenarios = pinnedAddonScenarioList(pack);
  return scenarios
    .filter(scenario => scenario?.start?.frame === 'wgs84'
      && Number.isFinite(scenario.start.latitude)
      && Number.isFinite(scenario.start.longitude))
    .map(scenario => ({
      kind: 'point',
      id: `scenario:${scenario.packId}`,
      scenarioId: scenario.id,
      scenarioPackId: scenario.packId,
      label: scenario.title ?? scenario.id,
      latitude: scenario.start.latitude,
      longitude: scenario.start.longitude,
      headingDeg: scenario.start.headingDeg ?? 0,
      altitudeM: scenario.start.altitudeM ?? 1200,
      ...(Number.isFinite(scenario.start.speedKnots) ? { speedKnots: scenario.start.speedKnots } : {}),
      aircraftId: scenario.aircraftId ?? null,
      addonId: scenario.packId,
    }));
}
