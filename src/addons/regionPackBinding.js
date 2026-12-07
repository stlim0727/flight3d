import { validateAddonManifest } from './addonContract.js';

export function regionPackFromProfile(profile, packId, { coreVersion, baseUrl } = {}) {
  const pin = profile?.pins?.find(entry => entry.id === packId);
  if (!pin) throw new Error(`profile does not pin ${packId}`);
  const manifest = pin.manifest;
  const result = validateAddonManifest(manifest, { coreVersion });
  if (!result.ok) throw new Error(`invalid pinned addon: ${result.errors.join('; ')}`);
  if (manifest.id !== packId || manifest.version !== pin.version) {
    throw new Error(`pinned manifest identity mismatch for ${packId}`);
  }
  const tiles = manifest.region.tiles;
  let urlTemplate = null;
  let tileFormat = null;
  let tileChecksum = null;
  let immutableRevision = null;
  let indexSha256 = null;
  if (tiles) {
    const rawUrl = tiles.template ?? tiles.url;
    if (!/^https?:\/\//.test(rawUrl)) {
      throw new Error('addon tile URL must be an absolute http(s) URL');
    }
    urlTemplate = rawUrl.replaceAll('%7B', '{').replaceAll('%7D', '}');
    tileFormat = tiles.format;
    tileChecksum = tiles.sha256 ?? tiles.checksum ?? null;
    immutableRevision = tiles.immutableRevision ?? null;
    indexSha256 = tiles.indexSha256 ?? null;
  }
  const bounds = manifest.region.bounds;
  return Object.freeze({
    id: packId,
    version: pin.version,
    sha256: pin.sha256,
    urlTemplate,
    bounds,
    origin: manifest.region.origin,
    verticalDatum: manifest.region.verticalDatum,
    tileFormat,
    tileChecksum,
    immutableRevision,
    indexSha256,
    palette: manifest.region.palette ? Object.freeze({
      sea: manifest.region.palette.sea ? Object.freeze({ ...manifest.region.palette.sea }) : undefined,
      sky: manifest.region.palette.sky ? Object.freeze({ ...manifest.region.palette.sky }) : undefined,
    }) : null,
    buildingOverrides: Object.freeze((manifest.region.buildingOverrides ?? []).map(override =>
      Object.freeze({ ...override, model: override.model ? Object.freeze({ ...override.model }) : undefined }))),
    bookmarks: Object.freeze((manifest.region.bookmarks ?? []).map(bookmark => Object.freeze({ ...bookmark }))),
    cacheOptions: urlTemplate ? {
      urlTemplate,
      maxConcurrent: 4,
      timeoutMs: 6000,
    } : null,
  });
}

export function profileShareParams(profile, { packId } = {}) {
  const pins = profile?.pins ?? [];
  if (pins.length === 0) throw new Error('empty profile cannot be shared');
  const params = new URLSearchParams();
  params.set('pack', packId ?? pins[0].id);
  params.set('version', packId ? pins.find(pin => pin.id === packId)?.version ?? '' : pins[0].version);
  const bytes = new TextEncoder().encode(JSON.stringify({
    schemaVersion: profile.schemaVersion,
    coreVersion: profile.coreVersion,
    pins: pins.map(({ id, version, url, sha256 }) => ({ id, version, url, sha256 })),
  }));
  const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
  params.set('profile', btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', ''));
  return params;
}

export function readProfileShareParams(search) {
  const params = new URLSearchParams(search);
  const encoded = params.get('profile');
  if (!encoded) return null;
  let parsed;
  try {
    const normalized = encoded.replaceAll('-', '+').replaceAll('_', '/');
    const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('malformed share profile');
  }
  if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.pins) || parsed.pins.length === 0) {
    throw new Error('unsupported share profile');
  }
  return parsed;
}
