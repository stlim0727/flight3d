import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ADDON_API_VERSION,
  ADDON_SCHEMA_VERSION,
  compareVersions,
  normalizeCatalogUrls,
  normalizeManifestUrls,
  resolveProfile,
  serializeProfile,
  parseProfile,
  validateAddonManifest,
  validateCatalog,
} from '../src/addons/addonContract.js';
import { PackModeController } from '../src/addons/packModeController.js';

const coreVersion = ADDON_API_VERSION;
const schemaHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function fixture(name = 'sample-bay') {
  return {
    schemaVersion: ADDON_SCHEMA_VERSION,
    id: `demo/region/${name}`,
    publisher: 'demo',
    version: '1.2.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-4.0',
    attribution: 'Demo publisher',
    region: {
      bounds: { west: 126.4, south: 34.2, east: 126.6, north: 34.4 },
      origin: { latitude: 34.3, longitude: 126.5 },
      verticalDatum: 'EGM2008',
      tiles: {
        format: 'pmtiles', url: 'https://packs.example/region.pmtiles',
        checksum: schemaHash('tiles'), minZoom: 8, maxZoom: 14,
      },
    },
  };
}

function fetchFor(manifests) {
  return async url => {
    if (!Object.hasOwn(manifests, url)) return { ok: false, status: 404 };
    const body = Buffer.from(JSON.stringify(manifests[url]));
    return { ok: true, arrayBuffer: async () => body };
  };
}

function catalogFor(manifest, overrides = {}) {
  const url = 'https://packs.example/addon.json';
  return {
    schemaVersion: 1,
    addons: [{
      id: manifest.id, version: manifest.version, url,
      sha256: schemaHash(manifest), ...overrides,
    }],
  };
}

function vesselFixture(mounts = [{ offset: [0, 16.5, -45] }]) {
  return {
    schemaVersion: ADDON_SCHEMA_VERSION,
    id: 'demo/vessel/carrier',
    publisher: 'demo',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-4.0',
    attribution: 'Demo publisher',
    vessel: {
      id: 'carrier',
      name: 'Carrier',
      lengthM: 240,
      beamM: 30,
      heightM: 40,
      model: { url: 'https://packs.example/carrier.glb', sha256: 'a'.repeat(64) },
      antiAir: { faction: 'friendly', mounts, burstIntervalSec: 0.5, roundsPerBurst: 3 },
    },
  };
}

test('validates a region fixture and rejects bad datums and core ranges', () => {
  assert.equal(validateAddonManifest(fixture(), { coreVersion }).ok, true);
  const bad = fixture();
  bad.region.verticalDatum = '';
  bad.addonApiRange.maxExclusive = '1.5.0';
  const result = validateAddonManifest(bad, { coreVersion });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(message => message.includes('verticalDatum')));
  assert.ok(result.errors.some(message => message.includes('outside the declared range')));
});

test('resolves a pinned catalog, then round-trips a shareable profile', async () => {
  const manifest = fixture();
  const catalog = catalogFor(manifest);
  const profile = await resolveProfile(catalog, [manifest.id], {
    coreVersion,
    fetchImpl: fetchFor({ [catalog.addons[0].url]: manifest }),
  });
  assert.equal(profile.pins.length, 1);
  assert.equal(profile.pins[0].version, '1.2.0');
  assert.equal(profile.pins[0].manifest.id, manifest.id);
  const restored = parseProfile(serializeProfile(profile));
  assert.equal(restored.pins[0].sha256, profile.pins[0].sha256);
  assert.equal(restored.pins[0].manifest, undefined);
});

test('resolves relative catalog and manifest URLs against their document URLs', async () => {
  const manifest = fixture();
  manifest.region.tiles.url = 'assets/region.pmtiles';
  const catalogUrl = 'https://packs.example/packs/pacific/catalog.json';
  const manifestPath = 'addons/pacific/region/sample-bay/addon.json';
  const manifestUrl = new URL(manifestPath, catalogUrl).href;
  const catalog = {
    schemaVersion: 1,
    addons: [{
      id: manifest.id,
      version: manifest.version,
      url: manifestPath,
      sha256: schemaHash(manifest),
    }],
  };
  const profile = await resolveProfile(catalog, [manifest.id], {
    coreVersion,
    catalogUrl,
    fetchImpl: fetchFor({ [manifestUrl]: manifest }),
  });
  assert.equal(profile.pins[0].url, manifestUrl);
  assert.equal(
    profile.pins[0].manifest.region.tiles.url,
    new URL('assets/region.pmtiles', manifestUrl).href,
  );
  const legacy = await resolveProfile(catalog, [manifest.id], {
    coreVersion,
    fetchImpl: fetchFor({ [manifestPath]: manifest }),
  });
  assert.equal(legacy.pins[0].url, manifestPath);

  const nested = { scenario: { missionAdapter: { url: '../../../src/adapter.js' } } };
  normalizeManifestUrls(nested, manifestUrl);
  assert.equal(nested.scenario.missionAdapter.url, new URL('../../../src/adapter.js', manifestUrl).href);
});

test('normalizes catalog entry URLs for saved additive profiles', () => {
  const catalog = {
    schemaVersion: 1,
    addons: [{
      id: 'demo/region/sample-bay',
      version: '1.2.0',
      url: 'addons/pacific/region/sample-bay/addon.json',
      sha256: 'a'.repeat(64),
    }],
  };
  normalizeCatalogUrls(catalog, 'https://packs.example/packs/catalog.json');
  assert.equal(
    catalog.addons[0].url,
    'https://packs.example/packs/addons/pacific/region/sample-bay/addon.json',
  );
});

test('a checksum mismatch rejects the addon before it can load', async () => {
  const manifest = fixture();
  const catalog = catalogFor(manifest, { sha256: '1'.repeat(64) });
  await assert.rejects(
    resolveProfile(catalog, [manifest.id], {
      coreVersion,
      fetchImpl: fetchFor({ [catalog.addons[0].url]: manifest }),
    }),
    /checksum mismatch/,
  );
});

test('dependencies resolve transitively and conflicts fail closed', async () => {
  const dependency = { ...fixture('base-tiles'), id: 'demo/region/base-tiles', version: '0.9.0' };
  const main = { ...fixture(), dependencies: [{ id: dependency.id, version: dependency.version }] };
  const depUrl = 'https://packs.example/base.json';
  const mainUrl = 'https://packs.example/main.json';
  const catalog = {
    schemaVersion: 1,
    addons: [
      { id: dependency.id, version: dependency.version, url: depUrl, sha256: schemaHash(dependency) },
      { id: main.id, version: main.version, url: mainUrl, sha256: schemaHash(main) },
    ],
  };
  const profile = await resolveProfile(catalog, [main.id], {
    coreVersion,
    fetchImpl: fetchFor({ [depUrl]: dependency, [mainUrl]: main }),
  });
  assert.deepEqual(profile.pins.map(pin => pin.id), [dependency.id, main.id]);

  catalog.addons[0].version = '1.0.0';
  catalog.addons.push({
    ...catalog.addons[0], version: '1.1.0', sha256: schemaHash({ ...dependency, version: '1.1.0' }),
  });
  assert.equal(validateCatalog(catalog).ok, false);
});

test('SemVer precedence treats prereleases below their release and ignores build metadata', () => {
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0+build.1', '1.0.1'), -1);
  assert.equal(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10'), -1);
});

test('addonApiRange is validated even without a target core version', () => {
  const missing = fixture();
  delete missing.addonApiRange;
  assert.equal(validateAddonManifest(missing).ok, false);
  const invalid = fixture();
  invalid.addonApiRange = { min: 'garbage', maxExclusive: 'also-invalid' };
  assert.equal(validateAddonManifest(invalid).ok, false);
});

test('catalogs reject duplicate id and version pins', () => {
  const manifest = fixture();
  const entry = { id: manifest.id, version: manifest.version, url: 'https://packs.example/a', sha256: schemaHash(manifest) };
  assert.equal(validateCatalog({ schemaVersion: 1, addons: [entry, { ...entry }] }).ok, false);
});

test('profiles without a target core version round-trip through JSON', async () => {
  const manifest = fixture();
  const catalog = catalogFor(manifest);
  const profile = await resolveProfile(catalog, [manifest.id], {
    fetchImpl: fetchFor({ [catalog.addons[0].url]: manifest }),
  });
  assert.equal(profile.coreVersion, null);
  assert.equal(parseProfile(serializeProfile(profile)).coreVersion, null);
});

test('numeric SemVer identifiers sort before non-numeric identifiers', () => {
  assert.equal(compareVersions('1.0.0-2', '1.0.0-10a'), -1);
  assert.equal(compareVersions('1.0.0-10a', '1.0.0-2'), 1);
});

test('aircraft model yawOffsetDeg is validated for finite bounded values', () => {
  const manifest = {
    schemaVersion: ADDON_SCHEMA_VERSION,
    id: 'demo/aircraft/yaw-test',
    publisher: 'demo',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-4.0',
    attribution: 'Demo publisher',
    aircraft: {
      id: 'yaw-test',
      physics: {
        profile: 'flight-model-v1',
        massKg: 1000, wingAreaM2: 16, wingspanM: 10, lengthM: 8,
        propulsion: { numEngines: 1, maxStaticThrustPerEngineN: 8000, fuelCapacityKg: 120 },
      },
      model: {
        url: 'https://packs.example/model.glb',
        sha256: 'a'.repeat(64),
        yawOffsetDeg: 180,
      },
      controlBindings: {},
    },
    assets: [{ url: 'https://packs.example/model.glb', sha256: 'a'.repeat(64) }],
  };
  assert.equal(validateAddonManifest(manifest, { coreVersion }).ok, true);
  const bad = structuredClone(manifest);
  bad.aircraft.model.yawOffsetDeg = Infinity;
  assert.ok(validateAddonManifest(bad, { coreVersion }).errors.some(message => message.includes('yawOffsetDeg')));
});

test('vessel anti-air declarations support a full carrier outfit and bounded barrel counts', () => {
  const mounts = Array.from({ length: 44 }, (_, index) => ({
    offset: [-15 + (index % 2) * 30, 16.5, -90 + index * 4],
    gun: { barrels: index < 8 ? 1 : 2, projectileMassKg: index === 0 ? 25 : 0.12 },
  }));
  const manifest = vesselFixture(mounts);
  assert.equal(validateAddonManifest(manifest, { coreVersion }).ok, true);

  const tooMany = vesselFixture(Array.from({ length: 65 }, (_, index) => ({ offset: [0, 16.5, index] })));
  assert.ok(validateAddonManifest(tooMany, { coreVersion }).errors.some(message => message.includes('1-64 mounts')));

  const badBarrels = structuredClone(manifest);
  badBarrels.vessel.antiAir.mounts[0].gun.barrels = 5;
  assert.ok(validateAddonManifest(badBarrels, { coreVersion }).errors.some(message => message.includes('barrels')));
});

test('ADDON_API_VERSION is independent of package.json and wired into PackModeController', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(ADDON_API_VERSION, '1.8.0');
  assert.notEqual(ADDON_API_VERSION, pkg.version);
  const controller = new PackModeController();
  assert.equal(controller.addonApiVersion, ADDON_API_VERSION);
  assert.equal(controller.coreVersion, ADDON_API_VERSION);
});

test('legacy coreRange is rejected without permanent alias', () => {
  const legacy = fixture();
  legacy.coreRange = legacy.addonApiRange;
  delete legacy.addonApiRange;
  const result = validateAddonManifest(legacy, { addonApiVersion: ADDON_API_VERSION });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(message => message.includes('addonApiRange')));
});

test('versioned addon API conformance fixtures validate against ADDON_API_VERSION', () => {
  const loadFixture = name => JSON.parse(
    readFileSync(new URL(`./fixtures/addon-api/${name}`, import.meta.url), 'utf8'),
  );
  for (const name of ['v1.0.0-region.json', 'v1.4.0-aircraft.json', 'v1.8.0-scenario.json']) {
    const doc = loadFixture(name);
    assert.equal(validateAddonManifest(doc, { addonApiVersion: ADDON_API_VERSION }).ok, true, `${name} should pass at ${ADDON_API_VERSION}`);
  }
  const future = loadFixture('v2.0.0-future.json');
  assert.equal(validateAddonManifest(future, { addonApiVersion: ADDON_API_VERSION }).ok, false);
  assert.equal(validateAddonManifest(future, { addonApiVersion: '2.0.0' }).ok, true);
});

test('release catalogs reject placeholder sha256 hashes', () => {
  const manifest = fixture();
  const catalog = catalogFor(manifest, { sha256: '0'.repeat(64) });
  const result = validateCatalog(catalog);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(message => message.includes('placeholder sha256')));
});

test('palette/origin/bookmark-only regions may omit tiles and tiled collections validate revision', () => {
  const noTiles = fixture('palette-only');
  delete noTiles.region.tiles;
  assert.equal(validateAddonManifest(noTiles, { addonApiVersion: ADDON_API_VERSION }).ok, true);

  const tiledCollection = fixture('tiled-collection');
  tiledCollection.region.tiles = {
    format: 'xyz-image',
    template: 'https://packs.example/bay/rev-abc/{z}/{y}/{x}.png',
    immutableRevision: 'rev-abc',
    indexSha256: 'c'.repeat(64),
    minZoom: 8,
    maxZoom: 14,
  };
  assert.equal(validateAddonManifest(tiledCollection, { addonApiVersion: ADDON_API_VERSION }).ok, true);

  const missingRev = structuredClone(tiledCollection);
  delete missingRev.region.tiles.immutableRevision;
  assert.equal(validateAddonManifest(missingRev, { addonApiVersion: ADDON_API_VERSION }).ok, false);
});
