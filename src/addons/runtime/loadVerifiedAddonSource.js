import { isChecksumOptionalUrl, isLoopbackAddonUrl, shouldVerifyAddonChecksum } from '../addonChecksumPolicy.js';

/** Read bounded, digest-pinned guest source before passing it to a runtime. */
function sha256Hex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function loadVerifiedAddonSource({ url, sha256 } = {}, {
  fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto, maxBytes = Infinity, requireStrictPinning = false,
} = {}) {
  const validScheme = typeof url === 'string' && (/^https:\/\//.test(url) || (!requireStrictPinning && isLoopbackAddonUrl(url)));
  const checksumOptional = !requireStrictPinning && isChecksumOptionalUrl(url);
  const validDigest = sha256 === undefined || sha256 === null
    ? checksumOptional
    : (typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256));
  if (!validScheme || !validDigest) {
    throw new TypeError('invalid addon mission adapter descriptor');
  }
  const response = await fetchImpl(url);
  if (!response?.ok) throw new Error(`mission-adapter-fetch-failed: ${response?.status ?? 'no-response'}`);
  const source = await readBoundedAddonText(response, maxBytes);
  if (requireStrictPinning || shouldVerifyAddonChecksum(url, sha256)) {
    const encoded = new TextEncoder().encode(source);
    const digest = await cryptoImpl.subtle.digest('SHA-256', encoded);
    if (sha256Hex(digest) !== sha256) throw new Error('mission-adapter-checksum-mismatch');
  }
  return source;
}

export async function readBoundedAddonText(response, maxBytes) {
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
  if (new TextEncoder().encode(source).byteLength > maxBytes) throw new Error('behavior-source-size');
  return source;
}
