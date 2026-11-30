/** Load a checksum-pinned mission adapter from a resolved addon pack.
 * This is the opt-in Pilot Arena path: the module is fetched as text, checked
 * against the pinned manifest digest, and imported from a Blob URL. No path is
 * derived from user input, and a mismatched digest fails before import.
 */
import { aircraftPackFromProfile } from '../addons/aircraftPackBinding.js';
import { pinnedAddonScenarioList } from '../addons/scenarioPackBinding.js';

const factoryCache = new Map();

function sha256Hex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function loadVerifiedMissionAdapter(descriptor, {
  fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto,
  importModule = specifier => import(specifier),
} = {}) {
  const adapter = descriptor?.missionAdapter;
  if (!adapter || typeof adapter.url !== 'string' || !/^https:\/\//.test(adapter.url)
    || typeof adapter.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(adapter.sha256)) {
    throw new TypeError('invalid addon mission adapter descriptor');
  }
  const exportName = adapter.export ?? 'createPacificCarrierMissionAdapter';
  const key = `${adapter.url}:${adapter.sha256}:${exportName}`;
  if (factoryCache.has(key)) return factoryCache.get(key);
  const response = await fetchImpl(adapter.url);
  if (!response?.ok) throw new Error(`mission-adapter-fetch-failed: ${response?.status ?? 'no-response'}`);
  const source = await response.text();
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(source));
  if (sha256Hex(digest) !== adapter.sha256) throw new Error('mission-adapter-checksum-mismatch');
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  let module;
  try {
    module = await importModule(blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
  const factory = module?.[exportName];
  if (typeof factory !== 'function') throw new Error('mission-adapter-export-missing');
  factoryCache.set(key, factory);
  return factory;
}

/** Build the descriptor-only options an addon adapter needs from a resolved pack. */
export function addonMissionRequest(pack, missionId) {
  const scenario = pinnedAddonScenarioList(pack).find(item =>
    item?.missionAdapter?.missionId === missionId || item?.pilotProfile?.missionId === missionId);
  if (!scenario?.missionAdapter || scenario.missionAdapter.missionId !== missionId) return null;
  const profile = pack?.profile;
  const coreVersion = profile?.coreVersion ?? '1.8.0';
  const placement = scenario.vessels?.[0];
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
    aircraftDescriptor,
    vesselDescriptor,
    origin: regionPin.manifest.region.origin,
  };
}
