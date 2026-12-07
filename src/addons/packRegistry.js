import { sha256Hex } from './addonContract.js';
import { resolveCatalogUrl } from './addonCatalogBrowser.js';

const PACK_REGISTRY_SCHEMA_VERSION = 1;
const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * Default built-in Exclusive Pack registry is empty.
 * Featured packs are loaded from an external pinned/signed registry or
 * provided explicitly by the host.
 */
export const DEFAULT_EXCLUSIVE_PACKS = Object.freeze([]);

export function validatePackRegistry(doc) {
  if (!doc || typeof doc !== 'object' || doc.schemaVersion !== PACK_REGISTRY_SCHEMA_VERSION || !Array.isArray(doc.packs)) {
    throw new Error('invalid pack registry');
  }
  return Object.freeze(doc.packs.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id
      || typeof entry.title !== 'string' || !entry.title
      || typeof entry.catalogUrl !== 'string' || !entry.catalogUrl) {
      throw new Error(`invalid pack registry entry at index ${index}`);
    }
    if (entry.behaviorApprovalsUrl !== undefined && typeof entry.behaviorApprovalsUrl !== 'string') {
      throw new Error(`invalid behaviorApprovalsUrl for pack ${entry.id}`);
    }
    return Object.freeze({ ...entry });
  }));
}

export async function loadExternalPackRegistry(registryUrl, {
  fetchImpl = globalThis.fetch,
  expectedSha256 = null,
} = {}) {
  if (!registryUrl || typeof registryUrl !== 'string') {
    throw new Error('pack registry URL is required');
  }
  const response = await fetchImpl(registryUrl, { redirect: 'error', credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`pack registry fetch failed (${response.status}): ${registryUrl}`);
  }
  const buffer = await response.arrayBuffer();
  if (expectedSha256) {
    if (!SHA256_RE.test(expectedSha256)) {
      throw new Error('invalid pack registry sha256 pin');
    }
    const actualSha256 = await sha256Hex(buffer);
    if (actualSha256 !== expectedSha256) {
      throw new Error(`pack registry checksum mismatch for ${registryUrl}`);
    }
  }
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(buffer));
  } catch {
    throw new Error(`malformed pack registry JSON: ${registryUrl}`);
  }
  return validatePackRegistry(parsed);
}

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
