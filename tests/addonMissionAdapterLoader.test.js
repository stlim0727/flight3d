import test from 'node:test';
import assert from 'node:assert/strict';
import { loadVerifiedMissionAdapter } from '../src/arena/addonMissionAdapterLoader.js';

const source = 'export function createPacificCarrierMissionAdapter() { return "ok"; }';
const digest = async text => Array.from(new Uint8Array(await crypto.subtle.digest(
  'SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('');

function descriptor(sha256) {
  return { missionAdapter: {
    missionId: 'carrier-landing-v1', url: 'https://example.test/adapter.js',
    sha256, export: 'createPacificCarrierMissionAdapter',
  } };
}

test('mission adapter is imported only after its pinned checksum matches', async () => {
  let imports = 0;
  const factory = await loadVerifiedMissionAdapter(descriptor(await digest(source)), {
    fetchImpl: async () => ({ ok: true, text: async () => source }),
    importModule: async () => { imports++; return {
      createPacificCarrierMissionAdapter: () => 'ok',
    }; },
  });
  assert.equal(factory(), 'ok');
  assert.equal(imports, 1);
  // Second start reuses the verified factory without another import.
  assert.equal(await loadVerifiedMissionAdapter(descriptor(await digest(source)), {
    fetchImpl: async () => { throw new Error('should be cached'); },
  }), factory);

});
test('adapter cache key includes the selected export name', async () => {
  const sha256 = await digest(source);
  const base = { missionId: 'carrier-landing-v1', url: 'https://example.test/exports.js', sha256 };
  let imports = 0;
  const options = {
    fetchImpl: async () => ({ ok: true, text: async () => source }),
    importModule: async () => { imports++; return { first: () => 'first', second: () => 'second' }; },
  };
  const first = await loadVerifiedMissionAdapter({ missionAdapter: { ...base, export: 'first' } }, options);
  const second = await loadVerifiedMissionAdapter({ missionAdapter: { ...base, export: 'second' } }, options);
  assert.equal(first(), 'first');
  assert.equal(second(), 'second');
  assert.equal(imports, 2);
});

test('mismatched adapter source fails before import', async () => {
  let imports = 0;
  await assert.rejects(loadVerifiedMissionAdapter(descriptor((await digest(source)).replace(/^./, '0')), {
    fetchImpl: async () => ({ ok: true, text: async () => source }),
    importModule: async () => { imports++; return {}; },
  }), /mission-adapter-checksum-mismatch/);
  assert.equal(imports, 0);
});

test('malformed mission adapter descriptors are rejected', async () => {
  await assert.rejects(loadVerifiedMissionAdapter({ missionAdapter: {
    missionId: 'carrier-landing-v1', url: 'http://example.test/adapter.js', sha256: 'a'.repeat(64),
  } }), /invalid addon mission adapter descriptor/);
});
