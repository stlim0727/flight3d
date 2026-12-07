import { ADDON_API_VERSION } from '../addons/addonContract.js';
import { aircraftPackFromProfile } from '../addons/aircraftPackBinding.js';
import { pinnedAddonScenarioList } from '../addons/scenarioPackBinding.js';

/** Build the descriptor-only options an addon adapter needs from a resolved pack. */
export function addonMissionRequest(pack, missionId, scenarioId) {
  const scenario = pinnedAddonScenarioList(pack).find(item =>
    (!scenarioId || item.packId === scenarioId)
      && item.recovery === missionId);
  if (!scenario) return null;
  const profile = pack?.profile;
  const coreVersion = profile?.coreVersion ?? ADDON_API_VERSION;
  const placementId = scenario.objectives?.find(item => item.type === 'land-on-vessel')?.vesselId;
  const placement = scenario.vessels?.find(item => item.id === placementId);
  const aircraftDescriptor = pack.aircrafts?.find(item => item.packId === scenario.aircraftPackId)
    ?? (profile?.pins?.some(pin => pin.id === scenario.aircraftPackId)
      ? aircraftPackFromProfile(profile, scenario.aircraftPackId, { coreVersion }) : null);
  const vesselDescriptor = pack.vessels?.find(item =>
    item.id === placement?.vesselId || item.packId === placement?.vesselId);
  const regionPin = profile?.pins?.find(pin => pin.manifest?.region?.origin);
  if (!aircraftDescriptor || !vesselDescriptor?.flightDeck || !regionPin?.manifest?.region?.origin) {
    return null;
  }
  return {
    scenarioDescriptor: scenario,
    placementId,
    aircraftDescriptor,
    vesselDescriptor,
    origin: regionPin.manifest.region.origin,
  };
}
