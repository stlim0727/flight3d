import test from 'node:test';
import assert from 'node:assert/strict';
import { loadVerifiedAddonSource } from '../src/addons/runtime/loadVerifiedAddonSource.js';

test('verified source is returned as text only when the digest matches', async () => {
  const source = 'throw new Error("guest source was evaluated");';
  const bytes = new TextEncoder().encode(source);
  const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  const fetchImpl = async () => new Response(source);
  const descriptor = { url: 'https://example.test/guest.js', sha256 };
  assert.equal(await loadVerifiedAddonSource(descriptor, { fetchImpl, maxBytes: bytes.length }), source);
  await assert.rejects(loadVerifiedAddonSource({ ...descriptor, sha256: '0'.repeat(64) }, { fetchImpl }), /checksum-mismatch/);
  await assert.rejects(loadVerifiedAddonSource(descriptor, { fetchImpl, maxBytes: bytes.length - 1 }), /behavior-source-size/);
});
