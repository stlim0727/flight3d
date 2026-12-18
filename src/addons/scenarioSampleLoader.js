/** Digest-pinned scenario sample loader.
 *
 * Packs declare `scenario.soundAssets: [{ id, url, sha256 }]`. The host fetches
 * each file once, verifies its bytes against the pinned digest, then decodes it
 * with Web Audio. Only the first MAX_SAMPLE_BYTES of a response are read; a
 * larger file fails closed instead of being handed to the decoder.
 */
import { isChecksumOptionalUrl, shouldVerifyAddonChecksum } from './addonChecksumPolicy.js';

const MAX_SAMPLE_BYTES = 2 * 1024 * 1024;

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function fetchBounded(url, fetchImpl, signal) {
  const response = await fetchImpl(url, { credentials: 'omit', redirect: 'error', signal });
  if (!response?.ok) throw new Error(`scenario-sample-fetch-failed: ${response?.status ?? 'no-response'}`);
  const reader = response.body?.getReader?.();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_SAMPLE_BYTES) throw new Error('scenario-sample-too-large');
    return bytes.buffer;
  }
  const chunks = [];
  let length = 0;
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      length += chunk.value.byteLength;
      if (length > MAX_SAMPLE_BYTES) throw new Error('scenario-sample-too-large');
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

export function createScenarioSampleLoader({ fetchImpl = globalThis.fetch } = {}) {
  const buffers = new Map();
  const pending = new Map();

  async function load(context, asset) {
    if (!asset?.url || (!asset?.sha256 && !isChecksumOptionalUrl(asset.url))) {
      throw new Error(`scenario-sample-checksum-required: ${asset?.id ?? 'unknown'}`);
    }
    const key = `${context.sampleRate}:${asset.id}:${asset.sha256 ?? 'unpinned'}`;
    if (buffers.has(key)) return buffers.get(key);
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      const bytes = await fetchBounded(asset.url, fetchImpl);
      if (shouldVerifyAddonChecksum(asset.url, asset.sha256)) {
        const digest = await sha256Hex(bytes);
        if (digest !== asset.sha256) throw new Error(`scenario-sample-checksum-mismatch: ${asset.id}`);
      }
      const buffer = await context.decodeAudioData(bytes.slice(0));
      buffers.set(key, buffer);
      return buffer;
    })();
    pending.set(key, task);
    try {
      return await task;
    } finally {
      pending.delete(key);
    }
  }

  return {
    load,
    get(context, id) { return buffers.get(`${context.sampleRate}:${id}`); },
    clear(context) {
      for (const key of buffers.keys()) {
        if (context === undefined || key.startsWith(`${context.sampleRate}:`)) buffers.delete(key);
      }
    },
  };
}
