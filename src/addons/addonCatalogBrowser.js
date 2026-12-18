import {
  ADDON_API_VERSION,
  isChecksumOptionalUrl,
  normalizeCatalogUrls,
  resolveProfile,
  sha256Hex,
  shouldVerifyAddonChecksum,
  validateAddonManifest,
  validateCatalog,
} from './addonContract.js';
import { BASE_ADDON_CATALOG_URL } from './baseAddonRegistry.js';
import { loadSavedAddonCatalogUrl, refreshSavedAddonPins, saveSavedAddonProfile } from './savedAddonProfile.js';
import { profileShareParams, readProfileShareParams, regionPackFromProfile } from './regionPackBinding.js';
import { aircraftPackFromProfile } from './aircraftPackBinding.js';
import { pinnedAddonScenarioList, scenarioPackFromProfile } from './scenarioPackBinding.js';
import { pinnedAddonVesselList, vesselPackFromProfile } from './vesselPackBinding.js';
import {
  buildAddonPackFromProfile,
  loadBaseAddonPrCatalog,
  resolveCatalogAddons,
} from './baseAddonRegistry.js';
import { resolvePackGitHead } from './packGitHead.js';

export { pinnedAddonScenarioList, pinnedAddonVesselList };

const KIND_FROM_ID = /^[a-z0-9][a-z0-9._-]*\/(region|aircraft|scenario)\/[a-z0-9][a-z0-9._-]*$/;

export function listAddons(catalog, { search = '', kind = 'all' } = {}) {
  const result = validateCatalog(catalog);
  if (!result.ok) throw new Error(`invalid catalog: ${result.errors.join('; ')}`);
  const needle = String(search).trim().toLowerCase();
  return catalog.addons.filter(entry => {
    if (kind !== 'all' && !entry.id.includes(`/${kind}/`)) return false;
    if (!needle) return true;
    return `${entry.id} ${entry.title ?? ''} ${entry.publisher ?? ''}`.toLowerCase().includes(needle);
  }).map(entry => ({
    id: entry.id,
    version: entry.version,
    kind: entry.id.split('/')[1],
    title: entry.title ?? entry.id.split('/').at(-1),
    publisher: entry.publisher ?? entry.id.split('/')[0],
    compatible: entry.compatible !== false,
    url: entry.url,
    sha256: entry.sha256,
  }));
}

/** All aircraft descriptors pinned by a shared addon profile. */
export function pinnedAddonAircraftList(pack) {
  if (Array.isArray(pack?.aircrafts) && pack.aircrafts.length > 0) return pack.aircrafts;
  return pack?.aircraft ? [pack.aircraft] : [];
}

export function buildAddonProfileUrl(
  catalog,
  selectedIds,
  { baseUrl = '', coreVersion = null, profileShareParams: shareParams = profileShareParams } = {},
) {
  if (!Array.isArray(selectedIds) || selectedIds.length === 0) throw new Error('select at least one addon');
  const byId = new Map((catalog?.addons ?? []).map(entry => [entry.id, entry]));
  const pins = selectedIds.map(id => {
    const entry = byId.get(id);
    if (!entry) throw new Error(`unknown addon ${id}`);
    return { id: entry.id, version: entry.version, url: entry.url, sha256: entry.sha256 };
  });
  const profile = { schemaVersion: 1, coreVersion: coreVersion ?? null, pins };
  return `${baseUrl}${shareParams(profile, { packId: selectedIds[0] }).toString()}`;
}

export async function resolveSharedAddonPack(search, {
  coreVersion,
  fetchImpl = globalThis.fetch,
  allowCatalogRefresh = false,
  catalogRefreshUrl = null,
  catalogRefreshStorage,
} = {}) {
  const params = new URLSearchParams(search);
  const prParam = params.get('addonPr');
  if (prParam) {
    const prPreview = await loadBaseAddonPrCatalog(prParam, {
      fetchImpl,
      coreVersion,
    });
    const pack = await resolveCatalogAddons(prPreview.catalog, {
      coreVersion,
      fetchImpl,
      packId: params.get('pack') || null,
      metadata: {
        prNumber: prPreview.prNumber,
        headSha: prPreview.headSha,
        ciPassed: prPreview.ciPassed,
      },
    });
    if (!pack) {
      throw new Error(`PR #${prPreview.prNumber} does not provide any compatible addon packs`);
    }
    return pack;
  }
  const encoded = params.get('addonManifest');
  if (encoded) {
    let manifestBytes;
    let manifest;
    try {
      const normalized = encoded.replaceAll('-', '+').replaceAll('_', '/');
      const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
      manifestBytes = Uint8Array.from(binary, character => character.charCodeAt(0));
      manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    } catch {
      throw new Error('malformed pinned addon manifest');
    }
    const checksum = await sha256Hex(manifestBytes);
    const expected = params.get('addonSha256');
    if (expected && expected !== checksum) throw new Error('pinned addon checksum mismatch');
    const effectiveCore = coreVersion ?? ADDON_API_VERSION;
    const result = validateAddonManifest(manifest, { coreVersion: effectiveCore });
    if (!result.ok) throw new Error(`invalid pinned addon: ${result.errors.join('; ')}`);
    const profile = {
      schemaVersion: 1,
      coreVersion: effectiveCore,
      pins: [{ id: manifest.id, version: manifest.version, url: encoded, sha256: checksum, manifest }],
    };
    if (manifest.region) {
      return regionPackFromProfile(profile, manifest.id, { coreVersion: effectiveCore });
    }
    if (manifest.aircraft) {
      const aircraft = aircraftPackFromProfile(profile, manifest.id, { coreVersion: effectiveCore });
      return Object.freeze({
        id: manifest.id,
        version: aircraft.version,
        sha256: checksum,
        profile,
        aircraft,
        aircrafts: Object.freeze([aircraft]),
      });
    }
    if (manifest.scenario) {
      const scenario = scenarioPackFromProfile(profile, manifest.id, { coreVersion: effectiveCore });
      return Object.freeze({
        id: manifest.id,
        version: scenario.version,
        sha256: checksum,
        profile,
        scenario,
        scenarios: Object.freeze([scenario]),
      });
    }
    if (manifest.vessel) {
      const vessel = vesselPackFromProfile(profile, manifest.id, { coreVersion: effectiveCore });
      return Object.freeze({
        id: manifest.id,
        version: vessel.version,
        sha256: checksum,
        profile,
        vessel,
        vessels: Object.freeze([vessel]),
      });
    }
    return Object.freeze({
      id: manifest.id,
      version: manifest.version,
      sha256: checksum,
      profile,
    });
  }

  const sharedProfile = readProfileShareParams(search);
  if (!sharedProfile) return null;
  const effectiveCore = sharedProfile.coreVersion ?? coreVersion;
  const pinCatalog = pins => ({ schemaVersion: 1, addons: pins });
  const resolvePinned = pins => resolveProfile(
    pinCatalog(pins),
    pins.map(pin => pin.id),
    { coreVersion: effectiveCore, fetchImpl },
  );
  try {
    const resolved = await resolvePinned(sharedProfile.pins);
    return buildAddonPackFromProfile(resolved, {
      requestedPackId: params.get('pack'),
      coreVersion: effectiveCore,
    });
  } catch (error) {
    if (!allowCatalogRefresh || !/checksum mismatch for /.test(error.message)) throw error;
    // A published catalog can be regenerated after a manifest changes, making
    // locally saved hashes stale. Re-pin from that exact catalog once, then
    // repeat strict verification. Explicit share links never take this path.
    const catalogUrl = catalogRefreshUrl ?? loadSavedAddonCatalogUrl(catalogRefreshStorage) ?? BASE_ADDON_CATALOG_URL;
    const response = await fetchImpl(catalogUrl, { cache: 'no-store' });
    if (!response?.ok) throw error;
    const document = normalizeCatalogUrls(await response.json(), catalogUrl);
    if (!validateCatalog(document).ok) throw error;
    const refreshed = refreshSavedAddonPins(sharedProfile, document);
    if (!refreshed) throw error;
    try {
      saveSavedAddonProfile(refreshed, {
        ...(catalogRefreshStorage === undefined ? {} : { storage: catalogRefreshStorage }),
      });
    } catch (storageError) {
      console.warn('Refreshed addon pins could not be saved:', storageError);
    }
    const retry = await resolvePinned(refreshed.pins);
    return buildAddonPackFromProfile(retry, {
      requestedPackId: params.get('pack'),
      coreVersion: effectiveCore,
    });
  }
}

export function resolveCatalogUrl(input) {
  const value = String(input ?? '').trim();
  if (/^https?:\/\//.test(value)) return resolveGitHostCatalogUrl(value);
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/.test(value)) {
    return `https://raw.githubusercontent.com/${value}/main/catalog.json`;
  }
  return value;
}

function resolveGitHostCatalogUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (url.hostname !== 'github.com') return value;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return value;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/, '');
  if (!/^[A-Za-z0-9._-]+$/.test(owner) || !repo || !/^[A-Za-z0-9._-]+$/.test(repo)) return value;
  if (parts.length === 2) {
    return `https://raw.githubusercontent.com/${owner}/${repo}/main/catalog.json`;
  }
  if (parts[2] === 'tree') {
    const ref = parts.slice(3).join('/');
    if (!ref || !/^[A-Za-z0-9._/-]+$/.test(ref)) return value;
    return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/catalog.json`;
  }
  if (parts[2] === 'blob' && parts.at(-1) === 'catalog.json') {
    const ref = parts.slice(3, -1).join('/');
    if (!ref || !/^[A-Za-z0-9._/-]+$/.test(ref)) return value;
    return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/catalog.json`;
  }
  return value;
}

export async function loadAddonCatalog(url, { fetchImpl = globalThis.fetch, validate = validateCatalog } = {}) {
  const resolvedUrl = resolveCatalogUrl(url);
  const response = await fetchImpl(resolvedUrl, { cache: 'no-store' });
  if (!response.ok) throw new Error(`catalog fetch failed (${response.status}): ${resolvedUrl}`);
  const document = normalizeCatalogUrls(await response.json(), resolvedUrl);
  const result = validate(document);
  if (!result.ok) throw new Error(`invalid catalog: ${result.errors.join('; ')}`);
  return document;
}

export function createCachedAssetVerifier({ fetchImpl = globalThis.fetch } = {}) {
  const verified = new Map();
  return async asset => {
    if (!asset?.url || (!asset?.sha256 && !isChecksumOptionalUrl(asset.url))) {
      throw new Error('asset verification requires url and sha256');
    }
    const key = `${asset.url}#${asset.sha256 ?? 'unpinned'}`;
    if (verified.has(key)) return verified.get(key);
    const pending = (async () => {
      const response = await fetchImpl(asset.url, { redirect: 'error', credentials: 'omit' });
      if (!response?.ok) {
        throw new Error(`asset fetch failed (${response?.status ?? 'network'}): ${asset.url}`);
      }
      const buffer = await response.arrayBuffer();
      if (shouldVerifyAddonChecksum(asset.url, asset.sha256)) {
        const digest = await sha256Hex(buffer);
        if (digest !== asset.sha256) {
          throw new Error(`asset sha256 mismatch for ${asset.url}`);
        }
      }
      return buffer;
    })().catch(error => {
      verified.delete(key);
      throw error;
    });
    verified.set(key, pending);
    return pending;
  };
}

/**
 * Resolve, verify, and translate an Exclusive Pack catalog into runtime
 * descriptors using full catalog IDs through the standard addon adapters.
 */
export async function resolveExclusivePackCatalog(catalog, {
  catalogUrl = '',
  coreVersion,
  fetchImpl = globalThis.fetch,
} = {}) {
  const check = validateCatalog(catalog);
  if (!check.ok) throw new Error(`invalid catalog: ${check.errors.join('; ')}`);
  if (catalog.pack?.mode !== 'exclusive') {
    throw new Error('catalog does not declare an exclusive pack');
  }
  const liveGitHead = await resolvePackGitHead(catalog, { fetchImpl, catalogUrl });
  const addonPack = await resolveCatalogAddons(catalog, {
    coreVersion,
    fetchImpl,
    catalogUrl,
  });
  if (!addonPack) {
    throw new Error(`exclusive pack "${catalog.pack.id}" contains no compatible addons`);
  }

  const pinsById = new Map((addonPack.profile?.pins ?? []).map(pin => [pin.id, pin]));
  const scenarios = pinnedAddonScenarioList(addonPack);
  const aircrafts = pinnedAddonAircraftList(addonPack);
  const vessels = pinnedAddonVesselList(addonPack);
  const regions = Array.isArray(addonPack.regions) && addonPack.regions.length > 0
    ? addonPack.regions
    : (addonPack.bounds ? [addonPack] : []);

  for (const scenario of scenarios) {
    for (const req of scenario.requiredAddons ?? []) {
      const pinned = pinsById.get(req.id);
      if (!pinned || pinned.version !== req.version) {
        throw new Error(`scenario "${scenario.packId}" missing required addon ${req.id}@${req.version}`);
      }
    }
  }

  const lobby = catalog.pack.lobby;
  const defaultScenario = scenarios.find(item => item.packId === lobby.defaultScenarioId) ?? null;
  if (!defaultScenario) {
    throw new Error(`pack.lobby.defaultScenarioId "${lobby.defaultScenarioId}" did not resolve to a scenario`);
  }
  const defaultAircraft = aircrafts.find(item => item.packId === lobby.defaultAircraftId) ?? null;
  if (!defaultAircraft) {
    throw new Error(`pack.lobby.defaultAircraftId "${lobby.defaultAircraftId}" did not resolve to an aircraft`);
  }
  const backdropRegion = regions.find(item => item.id === lobby.backdropRegionId) ?? null;
  if (!backdropRegion) {
    throw new Error(`pack.lobby.backdropRegionId "${lobby.backdropRegionId}" did not resolve to a region`);
  }
  const playableIds = Array.isArray(lobby.playableAircraftIds) && lobby.playableAircraftIds.length > 0
    ? lobby.playableAircraftIds
    : [lobby.defaultAircraftId];
  const playableAircrafts = playableIds.map(packId => {
    const found = aircrafts.find(item => item.packId === packId);
    if (!found) throw new Error(`pack.lobby.playableAircraftIds entry "${packId}" did not resolve to an aircraft`);
    return found;
  });

  return Object.freeze({
    mode: 'exclusive',
    catalogUrl: catalogUrl || '',
    catalog,
    liveGitHead,
    pack: Object.freeze({
      ...catalog.pack,
      lobby: Object.freeze({ ...catalog.pack.lobby }),
      hud: Object.freeze({ ...catalog.pack.hud }),
    }),
    addonPack,
    defaultScenario,
    defaultAircraft,
    backdropRegion,
    scenarios: Object.freeze(scenarios),
    aircrafts: Object.freeze(aircrafts),
    playableAircrafts: Object.freeze(playableAircrafts),
    vessels: Object.freeze(vessels),
    regions: Object.freeze(regions),
  });
}
