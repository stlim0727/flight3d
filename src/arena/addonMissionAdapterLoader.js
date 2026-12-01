/** Load a checksum-pinned mission adapter from a resolved addon pack.
 * This is the opt-in Pilot Arena path: the module is fetched as text, checked
 * against the pinned manifest digest, and imported from a Blob URL. No path is
 * derived from user input, and a mismatched digest fails before import.
 */
import { aircraftPackFromProfile } from '../addons/aircraftPackBinding.js';
import { pinnedAddonScenarioList } from '../addons/scenarioPackBinding.js';

const moduleCache = new Map();

function sha256Hex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function loadVerifiedAddonSource({ url, sha256 } = {}, {
  fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto, maxBytes = Infinity,
} = {}) {
  if (typeof url !== 'string' || !/^https:\/\//.test(url)
    || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new TypeError('invalid addon mission adapter descriptor');
  }
  const response = await fetchImpl(url);
  if (!response?.ok) throw new Error(`mission-adapter-fetch-failed: ${response?.status ?? 'no-response'}`);
  let source;
  if (Number.isFinite(maxBytes) && response.body) {
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let length = 0;
    source = '';
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        length += chunk.value.byteLength;
        if (length > maxBytes) {
          await reader.cancel();
          throw new Error('behavior-source-size');
        }
        source += decoder.decode(chunk.value, { stream: true });
      }
      source += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  } else {
    source = await response.text();
  }
  const encoded = new TextEncoder().encode(source);
  if (encoded.byteLength > maxBytes) throw new Error('behavior-source-size');
  const digest = await cryptoImpl.subtle.digest('SHA-256', encoded);
  if (sha256Hex(digest) !== sha256) throw new Error('mission-adapter-checksum-mismatch');
  return source;
}

export async function loadVerifiedAddonModule(descriptor, {
  cacheScope = '', importModule = specifier => import(specifier), ...options
} = {}) {
  const key = `${descriptor?.url}:${descriptor?.sha256}:${cacheScope}`;
  if (moduleCache.has(key)) return moduleCache.get(key);
  const source = await loadVerifiedAddonSource(descriptor, options);
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    const module = await importModule(blobUrl);
    moduleCache.set(key, module);
    return module;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export async function loadVerifiedMissionAdapter(descriptor, options) {
  if (!descriptor?.missionAdapter) throw new TypeError('invalid addon mission adapter descriptor');
  const exportName = descriptor.missionAdapter.export ?? 'createPacificCarrierMissionAdapter';
  const module = await loadVerifiedAddonModule(descriptor.missionAdapter, { ...options, cacheScope: exportName });
  const factory = module?.[exportName];
  if (typeof factory !== 'function') throw new Error('mission-adapter-export-missing');
  return factory;
}

/** Build the descriptor-only options an addon adapter needs from a resolved pack. */
export function addonMissionRequest(pack, missionId, scenarioId) {
  const scenario = pinnedAddonScenarioList(pack).find(item =>
    (!scenarioId || item.packId === scenarioId)
      && (item.recovery ?? item.missionAdapter?.missionId) === missionId);
  if (!scenario) return null;
  const profile = pack?.profile;
  const coreVersion = profile?.coreVersion ?? '1.8.0';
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
