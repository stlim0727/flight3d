import { resolveCatalogUrl } from './addonCatalogBrowser.js';

/**
 * Declarative default Exclusive Pack registry.
 * Pack content lives in external repositories; Flight3D core only stores
 * declarative card metadata and alias-to-catalog resolution here.
 */
export const DEFAULT_EXCLUSIVE_PACKS = Object.freeze([
  Object.freeze({
    id: 'pacific-war-1942',
    alias: 'pacific',
    title: 'Pacific War 1942',
    subtitle: 'Midway Carrier Operations',
    description: 'Fictionalized 1942 Midway carrier air clash — fly USN F6F Hellcat CAP with CV-6 Enterprise against IJN A6M2 Zero formations.',
    repo: 'stlim0727/flight3d-pacific-war',
    catalogUrl: 'https://raw.githubusercontent.com/stlim0727/flight3d-pacific-war/main/catalog.json',
    behaviorApprovalsUrl: 'https://raw.githubusercontent.com/stlim0727/flight3d-pacific-war/main/behavior-approvals.json',
    mode: 'exclusive',
    theme: 'pacific-1942',
  }),
]);

const OWNER_REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/;
const LEGACY_ADDON_PARAMS = ['profile', 'addonManifest', 'addonSha256', 'addonPr'];

/**
 * Return the explicit `?pack=` value when it represents an Exclusive Pack
 * direct entry (i.e. not a legacy shared additive profile / PR preview URL).
 */
export function parseExclusivePackParam(search) {
  const params = new URLSearchParams(search ?? '');
  const raw = params.get('pack');
  if (!raw || !raw.trim()) return null;
  if (LEGACY_ADDON_PARAMS.some(key => params.has(key))) return null;
  return raw.trim();
}

/** Find a registered Exclusive Pack entry by alias, id, or catalogUrl. */
export function findRegisteredPack(input, registeredPacks = DEFAULT_EXCLUSIVE_PACKS) {
  const needle = String(input ?? '').trim().toLowerCase();
  if (!needle) return null;
  return (registeredPacks ?? []).find(entry => (
    entry?.alias?.toLowerCase() === needle
    || entry?.id?.toLowerCase() === needle
    || entry?.catalogUrl?.toLowerCase() === needle
    || entry?.repo?.toLowerCase() === needle
  )) ?? null;
}

/**
 * Resolve a `?pack=` value, alias, `owner/repo`, or catalog URL to a
 * `{ catalogUrl, registeredPack, source, input }` descriptor.
 * Throws an actionable Error when the input is an unknown alias or unsupported URL.
 */
export function resolvePackTarget(input, { registeredPacks = DEFAULT_EXCLUSIVE_PACKS } = {}) {
  const value = String(input ?? '').trim();
  if (!value) {
    throw new Error('pack target is required');
  }
  const registered = findRegisteredPack(value, registeredPacks);
  if (registered) {
    return Object.freeze({
      input: value,
      source: 'alias',
      catalogUrl: registered.catalogUrl,
      registeredPack: registered,
    });
  }
  if (OWNER_REPO_RE.test(value)) {
    return Object.freeze({
      input: value,
      source: 'repo',
      catalogUrl: resolveCatalogUrl(value),
      registeredPack: null,
    });
  }
  if (/^https?:\/\//i.test(value)) {
    const resolved = resolveCatalogUrl(value);
    try {
      const parsed = new URL(resolved);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`unsupported pack URL protocol "${parsed.protocol}"`);
      }
    } catch (error) {
      throw new Error(`invalid pack catalog URL "${value}": ${error.message}`);
    }
    return Object.freeze({
      input: value,
      source: 'url',
      catalogUrl: resolved,
      registeredPack: findRegisteredPack(resolved, registeredPacks),
    });
  }
  throw new Error(`unknown pack alias "${value}"`);
}
