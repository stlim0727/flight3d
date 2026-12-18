import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  ADDON_API_VERSION,
  isChecksumOptionalUrl,
  isCommitPinnedAddonUrl,
  isLoopbackAddonUrl,
  resolveProfile,
  shouldVerifyAddonChecksum,
  validateAddonManifest,
  validateCatalog,
} from '../src/addons/addonContract.js';
import { createCachedAssetVerifier, loadAddonCatalog } from '../src/addons/addonCatalogBrowser.js';
import { loadApprovedAddonSource } from '../src/addons/runtime/loadApprovedAddonBehavior.js';
import { loadVerifiedAddonSource } from '../src/addons/runtime/loadVerifiedAddonSource.js';

const COMMIT_SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const sha256 = text => createHash('sha256').update(text).digest('hex');

function makeAircraftManifest(modelUrl, modelSha256) {
  const model = modelSha256 === undefined ? { url: modelUrl } : { url: modelUrl, sha256: modelSha256 };
  return {
    schemaVersion: 1,
    id: 'demo/aircraft/test-jet',
    version: '1.0.0',
    publisher: 'demo',
    license: 'MIT',
    attribution: 'Test',
    addonApiRange: { min: ADDON_API_VERSION, maxExclusive: '2.0.0' },
    dependencies: [],
    aircraft: {
      id: 'test-jet',
      name: 'Test Jet',
      extends: 'F16',
      model,
    },
    assets: [model],
  };
}

test('URL policy classifies loopback and commit-pinned URLs accurately', () => {
  assert.equal(isLoopbackAddonUrl('http://localhost:8080/addon.json'), true);
  assert.equal(isLoopbackAddonUrl('http://127.0.0.1:5173/model.glb'), true);
  assert.equal(isLoopbackAddonUrl('http://[::1]:3000/model.glb'), true);
  assert.equal(isLoopbackAddonUrl('http://example.com/addon.json'), false);

  assert.equal(isCommitPinnedAddonUrl(`https://raw.githubusercontent.com/stlim0727/flight3d-addons/${COMMIT_SHA}/addon.json`), true);
  assert.equal(isCommitPinnedAddonUrl(`https://cdn.jsdelivr.net/gh/stlim0727/flight3d-addons@${COMMIT_SHA}/model.glb`), true);
  assert.equal(isCommitPinnedAddonUrl('https://raw.githubusercontent.com/stlim0727/flight3d-addons/main/addon.json'), false);
  assert.equal(isCommitPinnedAddonUrl('https://packs.example/model.glb'), false);

  assert.equal(isChecksumOptionalUrl(`https://raw.githubusercontent.com/o/r/${COMMIT_SHA}/a.json`), true);
  assert.equal(isChecksumOptionalUrl('http://localhost:8080/a.json'), true);
  assert.equal(isChecksumOptionalUrl('https://packs.example/a.json'), false);

  assert.equal(shouldVerifyAddonChecksum('http://localhost:8080/a.json', 'f'.repeat(64)), false);
  assert.equal(shouldVerifyAddonChecksum(`https://raw.githubusercontent.com/o/r/${COMMIT_SHA}/a.json`, undefined), false);
  assert.equal(shouldVerifyAddonChecksum(`https://raw.githubusercontent.com/o/r/${COMMIT_SHA}/a.json`, 'f'.repeat(64)), true);
  assert.equal(shouldVerifyAddonChecksum('https://packs.example/a.json', 'f'.repeat(64)), true);
});

test('commit-pinned and loopback catalogs/manifests allow omitting sha256 while mutable URLs require it', async () => {
  const pinnedManifestUrl = `https://raw.githubusercontent.com/demo/repo/${COMMIT_SHA}/addon.json`;
  const pinnedModelUrl = `https://raw.githubusercontent.com/demo/repo/${COMMIT_SHA}/model.glb`;
  const pinnedManifest = makeAircraftManifest(pinnedModelUrl);
  assert.equal(validateAddonManifest(pinnedManifest).ok, true);

  const pinnedCatalog = {
    schemaVersion: 1,
    addons: [{ id: pinnedManifest.id, version: pinnedManifest.version, url: pinnedManifestUrl }],
  };
  assert.equal(validateCatalog(pinnedCatalog).ok, true);

  const manifestBytes = JSON.stringify(pinnedManifest);
  const resolvedPinned = await resolveProfile(pinnedCatalog, [pinnedManifest.id], {
    coreVersion: ADDON_API_VERSION,
    fetchImpl: async () => new Response(manifestBytes, { status: 200 }),
  });
  assert.equal(resolvedPinned.pins[0].sha256, sha256(manifestBytes));

  // Loopback dev server skips mismatch even when stale/placeholder sha256 is present.
  const localCatalog = {
    schemaVersion: 1,
    addons: [{
      id: pinnedManifest.id,
      version: pinnedManifest.version,
      url: 'http://localhost:4173/addon.json',
      sha256: '0'.repeat(64),
    }],
  };
  assert.equal(validateCatalog(localCatalog).ok, true);
  const localManifestBytes = JSON.stringify(makeAircraftManifest('http://localhost:4173/model.glb', 'f'.repeat(64)));
  const resolvedLocal = await resolveProfile(localCatalog, [pinnedManifest.id], {
    coreVersion: ADDON_API_VERSION,
    fetchImpl: async () => new Response(localManifestBytes, { status: 200 }),
  });
  assert.equal(resolvedLocal.pins[0].id, pinnedManifest.id);

  // Mutable remote URLs still require sha256.
  const mutableCatalog = {
    schemaVersion: 1,
    addons: [{ id: pinnedManifest.id, version: pinnedManifest.version, url: 'https://packs.example/addon.json' }],
  };
  assert.equal(validateCatalog(mutableCatalog).ok, false);
  assert.equal(validateAddonManifest(makeAircraftManifest('https://packs.example/model.glb')).ok, false);
});

test('createCachedAssetVerifier relaxes loopback and unpinned commit URLs but enforces explicit non-loopback hashes', async () => {
  const bytes = new TextEncoder().encode('glb-bytes');
  const verifier = createCachedAssetVerifier({
    fetchImpl: async () => new Response(bytes, { status: 200 }),
  });

  // Loopback skips mismatch even with stale sha256.
  const localBuf = await verifier({ url: 'http://127.0.0.1:8080/model.glb', sha256: 'e'.repeat(64) });
  assert.equal(localBuf.byteLength, bytes.byteLength);

  // Commit-pinned without sha256 succeeds.
  const pinnedUrl = `https://raw.githubusercontent.com/demo/repo/${COMMIT_SHA}/model.glb`;
  const pinnedBuf = await verifier({ url: pinnedUrl });
  assert.equal(pinnedBuf.byteLength, bytes.byteLength);

  // Commit-pinned WITH explicit wrong sha256 still fails.
  await assert.rejects(verifier({ url: pinnedUrl, sha256: 'e'.repeat(64) }), /sha256 mismatch/);

  // Mutable URL without sha256 fails.
  await assert.rejects(verifier({ url: 'https://packs.example/model.glb' }), /requires url and sha256/);
});

test('loadVerifiedAddonSource allows loopback dev and commit-pinned URLs without sha256 while keeping remote strict', async () => {
  const source = 'export const ok = true;';
  const fetchImpl = async () => new Response(source, { status: 200 });

  assert.equal(await loadVerifiedAddonSource({ url: 'http://localhost:8080/adapter.js' }, { fetchImpl }), source);
  assert.equal(
    await loadVerifiedAddonSource({ url: 'http://localhost:8080/adapter.js', sha256: '0'.repeat(64) }, { fetchImpl }),
    source,
  );
  assert.equal(
    await loadVerifiedAddonSource({ url: `https://raw.githubusercontent.com/demo/repo/${COMMIT_SHA}/adapter.js` }, { fetchImpl }),
    source,
  );

  await assert.rejects(
    loadVerifiedAddonSource({ url: 'http://evil.example/adapter.js', sha256: sha256(source) }, { fetchImpl }),
    /invalid addon mission adapter descriptor/,
  );
  await assert.rejects(
    loadVerifiedAddonSource({ url: 'https://packs.example/adapter.js' }, { fetchImpl }),
    /invalid addon mission adapter descriptor/,
  );
});

test('loadApprovedAddonSource preserves strict checksum checks on loopback HTTPS URLs', async () => {
  const approvedSource = 'export const ok = true;';
  const tamperedSource = 'export const ok = false;';
  const digest = sha256(approvedSource);
  const approvalUrl = 'https://packs.example/approvals.json';
  const descriptor = {
    kind: 'scenario-flight-ui',
    abiVersion: 1,
    url: 'https://127.0.0.1:4173/panel.js',
    sha256: digest,
  };
  await assert.rejects(
    loadApprovedAddonSource(descriptor, undefined, {
      approvalUrls: [approvalUrl],
      fetchImpl: async url => (url === approvalUrl
        ? Response.json({ schemaVersion: 1, approvals: [{ kind: descriptor.kind, abiVersion: 1, sha256: digest }] })
        : new Response(tamperedSource, { status: 200 })),
    }),
    /mission-adapter-checksum-mismatch/,
  );
});

test('loadAddonCatalog normalizes relative URLs before validating omitted checksums', async () => {
  const catalogUrl = `https://raw.githubusercontent.com/demo/repo/${COMMIT_SHA}/catalog.json`;
  const loaded = await loadAddonCatalog(catalogUrl, {
    fetchImpl: async () => Response.json({
      schemaVersion: 1,
      addons: [{ id: 'demo/aircraft/test-jet', version: '1.0.0', url: './addon.json' }],
    }),
  });
  assert.equal(loaded.addons[0].url, `https://raw.githubusercontent.com/demo/repo/${COMMIT_SHA}/addon.json`);
});
