/** Wire major and shared flight-coordinate/data contract evolve independently. */
export const PROTOCOL_VERSION = 2;
export const FLIGHT_REVISION = 1;
// Frozen baseline for peers shipped before compatibility metadata was added.
export const LEGACY_FLIGHT_REVISION = 1;
export const SESSION_CONTRACT = Object.freeze({ flight: FLIGHT_REVISION });

const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * Compute a canonical deterministic digest string for simulation-affecting
 * packages only (UI/cosmetic entries are excluded so clients can customize UI
 * freely without losing room compatibility).
 */
export function canonicalWorldManifest(entries = []) {
  return [...entries]
    .filter(entry => entry && entry.scope !== 'ui' && entry.scope !== 'cosmetic')
    .map(entry => ({
      domain: String(entry.domain ?? ''),
      id: String(entry.id ?? ''),
      version: String(entry.version ?? '1.0.0'),
      sha256: typeof entry.sha256 === 'string' && SHA256_RE.test(entry.sha256) ? entry.sha256 : null,
    }))
    .sort((a, b) => (
      a.domain.localeCompare(b.domain)
      || a.id.localeCompare(b.id)
      || a.version.localeCompare(b.version)
      || String(a.sha256 ?? '').localeCompare(String(b.sha256 ?? ''))
    ));
}

export function createSessionContract({ flight = FLIGHT_REVISION, worldHash = null } = {}) {
  if (!Number.isSafeInteger(flight) || flight < 1) {
    throw new Error('session contract flight revision must be a positive integer');
  }
  if (worldHash !== null && (typeof worldHash !== 'string' || !SHA256_RE.test(worldHash))) {
    throw new Error('session contract worldHash must be null or a 64-char lowercase SHA-256 hex string');
  }
  return Object.freeze(worldHash ? { flight, worldHash } : { flight });
}

export async function computeWorldHash(entries = []) {
  const canonical = canonicalWorldManifest(entries);
  if (canonical.length === 0) return null;
  const payload = JSON.stringify(canonical);
  const bytes = new TextEncoder().encode(payload);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function compatibilityFailure(message, local = SESSION_CONTRACT) {
  if (message.version !== PROTOCOL_VERSION) return 'protocol';
  if (!Object.hasOwn(message, 'contract')) {
    if (local.flight !== LEGACY_FLIGHT_REVISION) return 'flight';
    return local.worldHash ? 'world-hash' : null;
  }
  const contract = message.contract;
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)
    || !Number.isSafeInteger(contract.flight) || contract.flight < 1) return 'malformed-contract';
  if (contract.flight !== local.flight) return 'flight';
  const localHash = local.worldHash ?? null;
  const remoteHash = contract.worldHash ?? null;
  if (remoteHash !== null && (typeof remoteHash !== 'string' || !SHA256_RE.test(remoteHash))) {
    return 'malformed-contract';
  }
  if (localHash !== remoteHash) return 'world-hash';
  return null;
}
