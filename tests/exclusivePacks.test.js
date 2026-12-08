import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';

import { validateCatalog } from '../src/addons/addonContract.js';
import {
  createCachedAssetVerifier,
  listAddons,
  resolveExclusivePackCatalog,
} from '../src/addons/addonCatalogBrowser.js';
import {
  DEFAULT_EXCLUSIVE_PACKS,
  loadExternalPackRegistry,
  resolvePackTarget,
} from '../src/addons/packRegistry.js';
import { PackModeController } from '../src/addons/packModeController.js';
import {
  loadSavedAddonProfile,
  loadSavedPackMode,
  savePackMode,
  saveSelectedAddons,
} from '../src/addons/savedAddonProfile.js';
import { AddonScenarioRunner } from '../src/addons/ScenarioRunner.js';
import { AddonVesselLayer } from '../src/environment/AddonVessels.js';
import { AirToAirMissileSystem } from '../src/weapons/AirToAirMissileSystem.js';
import {
  buildScenarioHudSnapshot,
  computeVesselBearings,
  hudEngineReadout,
  hudFlightOverlay,
  resolveCombatCapabilities,
  resolvePropellerRpm,
} from '../src/ui/tacticalHud.js';
import { TheaterLobbyView } from '../src/ui/TheaterLobby.js';
import { setLanguage } from '../src/i18n/index.js';
import { HudView } from '../src/ui/HudView.js';
import { CameraSystem } from '../src/cameras/CameraSystem.js';
import { registerAddonAircraft, resolveAircraftConfig, unregisterAddonAircraft } from '../src/config/aircraftConfigs.js';

const FAKE_GLB_SHA = 'a'.repeat(64);
const PACIFIC_CATALOG_URL = 'https://packs.example.test/pacific/catalog.json';
const TEST_REGISTERED_PACKS = Object.freeze([
  Object.freeze({
    id: 'pacific-war-1942',
    alias: 'pacific',
    title: 'Pacific War 1942',
    repo: 'example/pacific-war',
    catalogUrl: PACIFIC_CATALOG_URL,
    behaviorApprovalsUrl: 'https://packs.example.test/pacific/behavior-approvals.json',
    mode: 'exclusive',
  }),
]);
const SHIPPED_PACK_REGISTRY_PATH = resolve('public/pack-registry.json');
const SHIPPED_PACK_REGISTRY_SHA256 = '9ce2e409b1d7ed4e8f9f069526a8c2411672ceefe2782e784497a8f7f1ef23e0';
const BASE_ADDON_URL = 'https://addons.example.test/catalog.json';

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    keys: () => [...map.keys()],
  };
}

function sha256OfJson(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function buildPacificFixture({
  tamperManifestId = null,
  omitScenarioDep = false,
  catalogUrl = PACIFIC_CATALOG_URL,
} = {}) {
  const base = 'https://pack.example.test/pacific';
  const regionManifest = {
    schemaVersion: 1,
    id: 'pacific/region/midway-sea',
    publisher: 'pacific',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC0-1.0',
    attribution: 'Fixture Midway Sea',
    region: {
      bounds: { west: -178, south: 27.6, east: -176.6, north: 29 },
      origin: { latitude: 28.21, longitude: -177.38 },
      verticalDatum: 'EGM2008',
      tiles: {
        format: 'xyz-image',
        url: `${base}/tiles/{z}/{y}/{x}.png`,
        checksum: '0'.repeat(64),
        minZoom: 8,
        maxZoom: 12,
      },
      palette: {
        sea: { deepColor: '#052b52', shallowColor: '#1ca3b8', roughness: 0.24 },
        sky: { hazeColor: '#d4e6f5' },
      },
      bookmarks: [
        { id: 'midway-atoll', label: 'Midway Atoll', latitude: 28.21, longitude: -177.38, headingDeg: 270, altitudeM: 1500 },
      ],
    },
  };

  const f6fManifest = {
    schemaVersion: 1,
    id: 'pacific/aircraft/f6f-hellcat',
    publisher: 'pacific',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-NC-4.0',
    attribution: 'Fixture F6F',
    aircraft: {
      id: 'f6f-hellcat',
      faction: 'USN',
      role: 'Carrier Fighter',
      gunsight: 'reflector-mk8',
      physics: {
        profile: 'flight-model-v1',
        name: 'Grumman F6F Hellcat',
        massKg: 5714,
        wingAreaM2: 31,
        wingspanM: 13.06,
        lengthM: 10.24,
        propulsion: { numEngines: 1, maxStaticThrustPerEngineN: 16500, fuelCapacityKg: 680 },
        specs: {
          id: 'f6f-hellcat',
          name: 'Grumman F6F Hellcat',
          type: 'fighter',
          performanceEnvelope: { cruiseAltitudeM: 3000, startTasKnots: 185, vneKnots: 390 },
        },
      },
      model: { url: `${base}/f6f.glb`, sha256: FAKE_GLB_SHA },
      controlBindings: { azimuth: 'F6F_Propeller' },
      weapons: {
        missiles: false,
        rwr: false,
        guns: [{
          id: 'm2-browning-6x',
          caliberMm: 12.7,
          capacity: 2400,
          roundsPerSecond: 75,
          muzzleVelocityMps: 890,
          projectileMassKg: 0.045,
          muzzleOffsets: [[-2.4, -0.1, -1.3], [2.4, -0.1, -1.3]],
          tracerColor: '#ffaa33',
        }],
      },
    },
    assets: [{ url: `${base}/f6f.glb`, sha256: FAKE_GLB_SHA }],
  };

  const zeroManifest = {
    schemaVersion: 1,
    id: 'pacific/aircraft/a6m2-zero',
    publisher: 'pacific',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-4.0',
    attribution: 'Fixture A6M2',
    aircraft: {
      id: 'a6m2-zero',
      faction: 'IJN',
      role: 'Carrier Fighter',
      physics: {
        profile: 'flight-model-v1',
        name: 'Mitsubishi A6M2 Zero',
        massKg: 2410,
        wingAreaM2: 22.44,
        wingspanM: 12,
        lengthM: 9.06,
        propulsion: { numEngines: 1, maxStaticThrustPerEngineN: 9200, fuelCapacityKg: 380 },
        specs: {
          id: 'a6m2-zero',
          name: 'Mitsubishi A6M2 Zero',
          type: 'fighter',
          performanceEnvelope: { cruiseAltitudeM: 3000, startTasKnots: 175, vneKnots: 350 },
        },
      },
      model: { url: `${base}/a6m2.glb`, sha256: FAKE_GLB_SHA },
      controlBindings: { azimuth: 'A6M2_Propeller' },
      weapons: { missiles: false, rwr: false },
    },
    assets: [{ url: `${base}/a6m2.glb`, sha256: FAKE_GLB_SHA }],
  };

  const enterpriseManifest = {
    schemaVersion: 1,
    id: 'pacific/vessel/usn-carrier',
    publisher: 'pacific',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-4.0',
    attribution: 'Fixture Enterprise',
    vessel: {
      id: 'usn-carrier',
      name: 'USS Enterprise CV-6 (1942)',
      lengthM: 246.7,
      beamM: 33.4,
      heightM: 50.8,
      model: { url: `${base}/cv6.glb`, sha256: FAKE_GLB_SHA },
    },
    assets: [{ url: `${base}/cv6.glb`, sha256: FAKE_GLB_SHA }],
  };

  const akagiManifest = {
    schemaVersion: 1,
    id: 'pacific/vessel/ijn-akagi-1942',
    publisher: 'pacific',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-NC-SA-4.0',
    attribution: 'Fixture Akagi',
    vessel: {
      id: 'ijn-akagi-1942',
      name: 'IJN Akagi (1942)',
      lengthM: 260.7,
      beamM: 31.3,
      heightM: 32.0,
      model: { url: `${base}/akagi.glb`, sha256: FAKE_GLB_SHA },
    },
    assets: [{ url: `${base}/akagi.glb`, sha256: FAKE_GLB_SHA }],
  };

  const scenarioDeps = [
    { id: 'pacific/region/midway-sea', version: '1.0.0' },
    { id: 'pacific/aircraft/f6f-hellcat', version: '1.0.0' },
    { id: 'pacific/aircraft/a6m2-zero', version: '1.0.0' },
    { id: 'pacific/vessel/usn-carrier', version: '1.0.0' },
    { id: 'pacific/vessel/ijn-akagi-1942', version: '1.0.0' },
  ];

  const scenarioManifest = {
    schemaVersion: 1,
    id: 'pacific/scenario/midway-dogfight',
    publisher: 'pacific',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: omitScenarioDep ? scenarioDeps.slice(0, 3) : scenarioDeps,
    license: 'CC-BY-NC-SA-4.0',
    attribution: 'Fixture Midway Scenario',
    scenario: {
      id: 'midway-dogfight',
      title: 'Midway Carrier Clash (USN vs IJN)',
      briefing: 'Fictionalized 1942 Midway carrier air clash.',
      kind: 'challenge',
      start: {
        frame: 'wgs84',
        latitude: 28.2,
        longitude: -177.35,
        altitudeM: 1800,
        headingDeg: 270,
        speedKnots: 195,
      },
      objectives: [
        { id: 'intercept-ijn-cap', type: 'destroy-group', groupId: 'ijn-kido-butai-cap' },
        { id: 'survive-clash', type: 'survive', durationSec: 180 },
      ],
      events: [
        { trigger: 'on-time-elapsed', afterSec: 1, action: 'set-briefing', text: 'Intercept incoming A6M2 Zero formation.' },
        { trigger: 'on-objective-complete', objectiveId: 'intercept-ijn-cap', action: 'set-briefing', text: 'Enemy CAP neutralized.' },
        { trigger: 'on-objective-complete', objectiveId: 'survive-clash', action: 'complete-scenario' },
      ],
      formations: [
        {
          id: 'usn-vf-escort',
          faction: 'friendly',
          aircraftId: 'f6f-hellcat',
          count: 4,
          pattern: 'finger-four',
          role: 'escort',
          pilotProfile: {
            stallSpeedKnots: 84,
            reactionSec: { nominal: 0.5, startleMaximum: 1.2 },
            perception: { opticalRangeM: 5000, opticalBearingErrorDeg: 3, contactTtlSec: 1.2 },
            control: { bankLimitDeg: 60, loadLimitG: 7, pitchRateLimitDegS: 20, smoothSeconds: 0.2, vibrationRms: 0.04 },
            guidance: { pursuitSpeedOffsetMps: 12, searchSpeedOffsetMps: 0, cruiseStallFactor: 0, closingStallFactor: 1.8 },
          },
          start: { latitude: 28.2, longitude: -177.34, altitudeM: 1850, headingDeg: 270, speedKnots: 195 },
        },
        {
          id: 'ijn-kido-butai-cap',
          faction: 'hostile',
          aircraftId: 'a6m2-zero',
          count: 4,
          pattern: 'v-formation',
          role: 'intercept',
          pilotProfile: {
            stallSpeedKnots: 78,
            reactionSec: { nominal: 0.4, startleMaximum: 1 },
            perception: { opticalRangeM: 5500, opticalBearingErrorDeg: 2, contactTtlSec: 1.4 },
            control: { bankLimitDeg: 65, loadLimitG: 6.5, pitchRateLimitDegS: 19, smoothSeconds: 0.18, vibrationRms: 0.035 },
            guidance: { pursuitSpeedOffsetMps: -8, searchSpeedOffsetMps: -8, cruiseStallFactor: 1.65, closingStallFactor: 1.65 },
          },
          start: { latitude: 28.21, longitude: -177.45, altitudeM: 2000, headingDeg: 90, speedKnots: 180 },
        },
      ],
      vessels: [
        {
          id: 'tf16-carrier',
          vesselId: 'usn-carrier',
          faction: 'friendly',
          start: { latitude: 28.19, longitude: -177.33, headingDeg: 270, speedKnots: 22 },
        },
        {
          id: 'kidobutai-akagi',
          vesselId: 'ijn-akagi-1942',
          faction: 'hostile',
          start: { latitude: 28.22, longitude: -177.48, headingDeg: 90, speedKnots: 24 },
        },
      ],
      requiredAddons: omitScenarioDep
        ? [...scenarioDeps, { id: 'pacific/vessel/missing-dd', version: '1.0.0' }]
        : scenarioDeps,
    },
  };

  const manifests = [
    regionManifest,
    f6fManifest,
    zeroManifest,
    enterpriseManifest,
    akagiManifest,
    scenarioManifest,
  ];
  const files = new Map();
  const addons = manifests.map(manifest => {
    const url = `${base}/${manifest.id}/addon.json`;
    const json = JSON.stringify(manifest);
    files.set(url, json);
    return {
      id: manifest.id,
      version: manifest.version,
      title: manifest.id,
      publisher: manifest.publisher,
      url,
      sha256: tamperManifestId === manifest.id ? 'f'.repeat(64) : sha256OfJson(manifest),
    };
  });

  const catalog = {
    schemaVersion: 1,
    pack: {
      id: 'pacific-war-1942',
      alias: 'pacific',
      title: 'Pacific War 1942',
      subtitle: 'Midway Carrier Operations',
      description: 'Fictionalized 1942 Midway carrier air clash.',
      mode: 'exclusive',
      lobby: {
        layout: 'theater',
        theme: 'pacific-1942',
        defaultScenarioId: 'pacific/scenario/midway-dogfight',
        defaultAircraftId: 'pacific/aircraft/f6f-hellcat',
        playableAircraftIds: ['pacific/aircraft/f6f-hellcat'],
        backdropRegionId: 'pacific/region/midway-sea',
        hideBuiltin: true,
      },
      hud: {
        preset: 'ww2-prop',
        gunsight: 'reflector-mk8',
        showRwr: false,
        showMissiles: false,
        showAutopilot: false,
        showObjectives: true,
        showVesselsOnCompass: true,
      },
    },
    addons,
  };
  files.set(catalogUrl, JSON.stringify(catalog));
  return { catalog, files, manifests };
}

function buildLegacyAdditiveFixture() {
  const base = 'https://addons.example.test';
  const regionManifest = {
    schemaVersion: 1,
    id: 'demo/region/santorini',
    publisher: 'demo',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC0-1.0',
    attribution: 'Fixture Santorini',
    region: {
      bounds: { west: 25.3, south: 36.3, east: 25.5, north: 36.5 },
      origin: { latitude: 36.4, longitude: 25.4 },
      verticalDatum: 'EGM2008',
      tiles: {
        format: 'xyz-image',
        url: `${base}/tiles/{z}/{y}/{x}.png`,
        checksum: '0'.repeat(64),
        minZoom: 8,
        maxZoom: 12,
      },
    },
  };
  const url = `${base}/santorini/addon.json`;
  const catalog = {
    schemaVersion: 1,
    addons: [{
      id: regionManifest.id,
      version: regionManifest.version,
      title: 'Santorini',
      publisher: 'demo',
      url,
      sha256: sha256OfJson(regionManifest),
    }],
  };
  const files = new Map([
    [BASE_ADDON_URL, JSON.stringify(catalog)],
    [url, JSON.stringify(regionManifest)],
  ]);
  return { catalog, files, regionManifest };
}

function makeFetch(files, { onFetch = null } = {}) {
  return async url => {
    if (onFetch) {
      const override = await onFetch(url);
      if (override !== undefined) return override;
    }
    const body = files.get(url);
    if (body === undefined) {
      return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    }
    const bytes = new TextEncoder().encode(body);
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(body),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// ---------------------------------------------------------------------------
// C01–C05: Catalog contract & pack resolution
// ---------------------------------------------------------------------------

test('C01: legacy catalog without pack metadata retains validation and additive listing', () => {
  const { catalog } = buildLegacyAdditiveFixture();
  const check = validateCatalog(catalog);
  assert.equal(check.ok, true);
  assert.deepEqual(check.errors, []);
  const items = listAddons(catalog);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'demo/region/santorini');
});

test('C02: valid Exclusive Pack fixture resolves defaults to correctly typed runtime entries via full catalog IDs', async () => {
  const { catalog, files } = buildPacificFixture();
  assert.equal(validateCatalog(catalog).ok, true);
  const resolved = await resolveExclusivePackCatalog(catalog, {
    catalogUrl: PACIFIC_CATALOG_URL,
    coreVersion: '1.0.0',
    fetchImpl: makeFetch(files),
  });
  assert.equal(resolved.defaultScenario.packId, 'pacific/scenario/midway-dogfight');
  assert.equal(resolved.defaultScenario.id, 'midway-dogfight');
  assert.equal(resolved.defaultAircraft.packId, 'pacific/aircraft/f6f-hellcat');
  assert.equal(resolved.defaultAircraft.id, 'f6f-hellcat');
  assert.equal(resolved.backdropRegion.id, 'pacific/region/midway-sea');
  assert.deepEqual(resolved.playableAircrafts.map(a => a.packId), ['pacific/aircraft/f6f-hellcat']);
  assert.equal(resolved.aircrafts.length, 2); // Both F6F and A6M2 loaded as dependencies
});

test('theater presentation works for another pack without a special registry entry', async () => {
  const { catalog, files } = buildPacificFixture();
  const contactMarkers = { neutral: { color: '#12ab34', vessel: 'rectangle' } };
  const hud = { preset: 'default', flightOverlay: 'reflector', engineReadout: 'propeller', contactMarkerMode: 'minimal', contactMarkers };
  Object.assign(catalog.pack, { id: 'harbor-training', title: 'Harbor Training', pickerNotice: 'Practice harbor approaches.', hud });
  const resolved = await resolveExclusivePackCatalog(catalog, {
    catalogUrl: PACIFIC_CATALOG_URL, coreVersion: '1.0.0', fetchImpl: makeFetch(files),
  });
  assert.equal(resolved.pack.pickerNotice, 'Practice harbor approaches.');
  assert.deepEqual(resolved.pack.hud.contactMarkers, contactMarkers);
  assert.equal(resolved.pack.hud.contactMarkerMode, 'minimal');
  assert.equal(hudFlightOverlay(resolved.pack.hud), 'reflector');
  assert.equal(hudEngineReadout(resolved.pack.hud), 'propeller');
  assert.equal(resolveCombatCapabilities({ hudConfig: resolved.pack.hud }).gunsight, 'reflector-mk8');
  assert.equal(hudEngineReadout({ flightOverlay: 'reflector' }), 'turbine');
});

test('C03: invalid Exclusive Pack fixtures fail with actionable errors before activation', () => {
  const { catalog } = buildPacificFixture();

  // Unknown ID
  const unknownRef = structuredClone(catalog);
  unknownRef.pack.lobby.defaultScenarioId = 'pacific/scenario/does-not-exist';
  const r1 = validateCatalog(unknownRef);
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(' '), /defaultScenarioId.*unknown/i);

  // Duplicate addon ID
  const dupId = structuredClone(catalog);
  dupId.addons.push({ ...dupId.addons[0] });
  const r2 = validateCatalog(dupId);
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join(' '), /duplicate catalog entry/i);

  // Wrong addon type
  const wrongType = structuredClone(catalog);
  wrongType.pack.lobby.defaultAircraftId = 'pacific/vessel/usn-carrier';
  const r3 = validateCatalog(wrongType);
  assert.equal(r3.ok, false);
  assert.match(r3.errors.join(' '), /defaultAircraftId.*aircraft/i);

  // Unsupported HUD preset
  const badPreset = structuredClone(catalog);
  badPreset.pack.hud.preset = 'future-laser-hud';
  const r4 = validateCatalog(badPreset);
  assert.equal(r4.ok, false);
  assert.match(r4.errors.join(' '), /pack\.hud\.preset.*unsupported/i);

  const badMarkers = structuredClone(catalog);
  badMarkers.pack.hud.contactMarkers = { hostile: { color: 'red', aircraft: 'triangle' } };
  badMarkers.pack.hud.contactMarkerMode = 'unknown';
  const markerErrors = validateCatalog(badMarkers).errors.join(' ');
  assert.match(markerErrors, /contactMarkers\.hostile\.color/);
  assert.match(markerErrors, /pack\.hud\.contactMarkerMode/);
  assert.match(markerErrors, /contactMarkers\.hostile\.aircraft/);

  // Unsupported schemaVersion
  const badSchema = structuredClone(catalog);
  badSchema.schemaVersion = 99;
  const r5 = validateCatalog(badSchema);
  assert.equal(r5.ok, false);
  assert.match(r5.errors.join(' '), /schemaVersion/i);

  // Forbidden script field
  const withScript = structuredClone(catalog);
  withScript.pack.script = 'alert(1)';
  const r6 = validateCatalog(withScript);
  assert.equal(r6.ok, false);
  assert.match(r6.errors.join(' '), /script/i);
});

test('C04: resolve registered alias, owner/repo, supported catalog URL, and unknown alias', async () => {
  assert.deepEqual(DEFAULT_EXCLUSIVE_PACKS, []);
  const byAlias = resolvePackTarget('pacific', { registeredPacks: TEST_REGISTERED_PACKS });
  assert.equal(byAlias.source, 'alias');
  assert.equal(byAlias.catalogUrl, PACIFIC_CATALOG_URL);

  const byRepo = resolvePackTarget('custom-org/custom-pack');
  assert.equal(byRepo.source, 'repo');
  assert.equal(byRepo.catalogUrl, 'https://raw.githubusercontent.com/custom-org/custom-pack/main/catalog.json');

  const byUrl = resolvePackTarget('https://example.test/packs/ww2/catalog.json');
  assert.equal(byUrl.source, 'url');
  assert.equal(byUrl.catalogUrl, 'https://example.test/packs/ww2/catalog.json');

  assert.throws(() => resolvePackTarget('no-such-alias', { registeredPacks: TEST_REGISTERED_PACKS }), /unknown pack alias/i);

  const registryDoc = { schemaVersion: 1, packs: TEST_REGISTERED_PACKS };
  const registrySha = sha256OfJson(registryDoc);
  const registryUrl = 'https://packs.example.test/registry.json';
  const loadedPacks = await loadExternalPackRegistry(registryUrl, {
    expectedSha256: registrySha,
    fetchImpl: async url => url === registryUrl ? Response.json(registryDoc) : new Response(null, { status: 404 }),
  });
  assert.equal(loadedPacks.length, 1);
  assert.equal(loadedPacks[0].id, 'pacific-war-1942');
  await assert.rejects(
    loadExternalPackRegistry(registryUrl, {
      expectedSha256: 'b'.repeat(64),
      fetchImpl: async () => Response.json(registryDoc),
    }),
    /checksum mismatch/i,
  );

  const shippedBytes = readFileSync(SHIPPED_PACK_REGISTRY_PATH);
  assert.equal(crypto.createHash('sha256').update(shippedBytes).digest('hex'), SHIPPED_PACK_REGISTRY_SHA256);
  const shippedRegistry = await loadExternalPackRegistry('https://flight3d.example/pack-registry.json', {
    expectedSha256: SHIPPED_PACK_REGISTRY_SHA256,
    fetchImpl: async () => new Response(shippedBytes),
  });
  assert.equal(resolvePackTarget('pacific', { registeredPacks: shippedRegistry }).catalogUrl,
    'https://stlim0727.github.io/flight3d-pacific-war/catalog.json');

  // Booting with an unknown alias produces a usable Base fallback and visible error.
  const storage = makeStorage();
  const controller = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: makeFetch(new Map()),
    loadDefaultBaseCatalog: async () => null,
  });
  const result = await controller.boot('?pack=no-such-alias');
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'base');
  assert.equal(result.fallback, true);
  assert.match(controller.lastError, /unknown pack alias/i);
});

test('C05: bad manifest hash, required asset verification failure, or missing scenario dependency fails activation', async () => {
  // Bad manifest hash
  const badHash = buildPacificFixture({ tamperManifestId: 'pacific/aircraft/f6f-hellcat' });
  await assert.rejects(
    resolveExclusivePackCatalog(badHash.catalog, { coreVersion: '1.0.0', fetchImpl: makeFetch(badHash.files) }),
    /checksum mismatch/i,
  );

  // Asset bytes are no longer fetched during activation; the verifier is
  // carried into the resolved state for first-use GLB loading instead.
  const valid = buildPacificFixture();
  const verifyAsset = async () => {};
  const resolved = await resolveExclusivePackCatalog(valid.catalog, {
    coreVersion: '1.0.0',
    fetchImpl: makeFetch(valid.files),
  });
  assert.equal(resolved.mode, 'exclusive', 'asset bytes are not fetched during activation');

  // Missing scenario dependency
  const missingDep = buildPacificFixture({ omitScenarioDep: true });
  await assert.rejects(
    resolveExclusivePackCatalog(missingDep.catalog, { coreVersion: '1.0.0', fetchImpl: makeFetch(missingDep.files) }),
    /missing required addon.*pacific\/vessel\/missing-dd/i,
  );
});

test('C06: pack activation does not fetch GLB asset bytes', async () => {
  const storage = makeStorage();
  const pacific = buildPacificFixture();
  let called = 0;
  const controller = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: async url => {
      if (/\.glb$/.test(url)) called++;
      return makeFetch(pacific.files)(url);
    },
  });
  const result = await controller.activateExclusivePack('pacific');
  assert.equal(result.ok, true);
  assert.equal(called, 0, 'activation does not fetch asset bytes');
});

// ---------------------------------------------------------------------------
// A01–A07: Transactional activation, URL override, races, and cleanup
// ---------------------------------------------------------------------------

test('A01: Base -> Pacific -> Base keeps one mode active and restores saved Base addons', async () => {
  const storage = makeStorage();
  const pacific = buildPacificFixture();
  const base = buildLegacyAdditiveFixture();
  const files = new Map([...pacific.files, ...base.files]);
  saveSelectedAddons(base.catalog, ['demo/region/santorini'], { coreVersion: '1.0.0', storage });

  const controller = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: makeFetch(files),
    loadDefaultBaseCatalog: async () => null,
  });

  await controller.boot('');
  assert.equal(controller.mode, 'base');
  assert.equal(controller.activeState.addonPack.id, 'demo/region/santorini');

  const sw = await controller.activateExclusivePack('pacific');
  assert.equal(sw.ok, true);
  assert.equal(controller.mode, 'exclusive');
  assert.equal(controller.activePack.pack.id, 'pacific-war-1942');
  assert.equal(loadSavedPackMode(storage)?.packId, 'pacific-war-1942');
  // Base additive profile remains preserved in storage.
  assert.equal(loadSavedAddonProfile(storage)?.pins[0]?.id, 'demo/region/santorini');

  const back = await controller.activateBaseMode();
  assert.equal(back.ok, true);
  assert.equal(controller.mode, 'base');
  assert.equal(loadSavedPackMode(storage), null);
  assert.equal(controller.activeState.addonPack.id, 'demo/region/santorini');
});

test('A02: ?pack=pacific overrides saved mode for current load only; reloading without override restores saved mode', async () => {
  const storage = makeStorage();
  const pacific = buildPacificFixture();
  const base = buildLegacyAdditiveFixture();
  const files = new Map([...pacific.files, ...base.files]);
  saveSelectedAddons(base.catalog, ['demo/region/santorini'], { coreVersion: '1.0.0', storage });

  // Saved mode is Base. Boot with ?pack=pacific.
  const c1 = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: makeFetch(files),
    loadDefaultBaseCatalog: async () => null,
  });
  const boot1 = await c1.boot('?pack=pacific');
  assert.equal(boot1.ok, true);
  assert.equal(c1.mode, 'exclusive');
  assert.equal(c1.isUrlOverride, true);
  // Saved mode must NOT have been overwritten!
  assert.equal(loadSavedPackMode(storage), null);

  // Reload without ?pack= -> Base mode restored with saved Base addon!
  const c2 = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: makeFetch(files),
    loadDefaultBaseCatalog: async () => null,
  });
  const boot2 = await c2.boot('');
  assert.equal(boot2.ok, true);
  assert.equal(c2.mode, 'base');
  assert.equal(c2.activeState.addonPack.id, 'demo/region/santorini');
});

test('A03: rejecting a pack load retains previous working mode and allows retry', async () => {
  const storage = makeStorage();
  const pacific = buildPacificFixture();
  const base = buildLegacyAdditiveFixture();
  const files = new Map([...pacific.files, ...base.files]);
  saveSelectedAddons(base.catalog, ['demo/region/santorini'], { coreVersion: '1.0.0', storage });

  let failPacific = true;
  const controller = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: makeFetch(files, {
      onFetch: async url => {
        if (failPacific && url === PACIFIC_CATALOG_URL) {
          return { ok: false, status: 503, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
        }
        return undefined;
      },
    }),
    loadDefaultBaseCatalog: async () => null,
  });

  await controller.boot('');
  assert.equal(controller.mode, 'base');

  const failed = await controller.activateExclusivePack('pacific');
  assert.equal(failed.ok, false);
  assert.equal(controller.mode, 'base');
  assert.equal(controller.activeState.addonPack.id, 'demo/region/santorini');
  assert.equal(loadSavedPackMode(storage), null);
  assert.match(controller.lastError, /503/);

  // Retry succeeds once resource is restored.
  failPacific = false;
  const retried = await controller.activateExclusivePack('pacific');
  assert.equal(retried.ok, true);
  assert.equal(controller.mode, 'exclusive');
});

test('A04: stale slow pack load cannot overwrite Base after user selects Base', async () => {
  const storage = makeStorage();
  const pacific = buildPacificFixture();
  const gate = deferred();
  const disposed = [];
  const committed = [];

  const controller = new PackModeController({
    storage,
    fetchImpl: makeFetch(pacific.files, {
      onFetch: async url => {
        if (url === PACIFIC_CATALOG_URL) {
          await gate.promise;
        }
        return undefined;
      },
    }),
    loadDefaultBaseCatalog: async () => null,
    stageMode: async prepared => ({ id: `${prepared.mode}:${Date.now()}` }),
    disposeStaged: async staged => { disposed.push(staged.id); },
    commitMode: async prepared => { committed.push(prepared.mode); },
  });

  await controller.boot('');
  const slowPromise = controller.activateExclusivePack('pacific');
  const basePromise = controller.activateBaseMode();
  const baseResult = await basePromise;
  assert.equal(baseResult.ok, true);
  assert.equal(controller.mode, 'base');

  gate.resolve();
  const slowResult = await slowPromise;
  assert.equal(slowResult.ok, false);
  assert.equal(slowResult.stale, true);
  assert.equal(controller.mode, 'base');
  assert.equal(loadSavedPackMode(storage), null);
  assert.equal(committed.at(-1), 'base');
});

test('A05: failing after partial staging disposes staged resources and retry succeeds cleanly', async () => {
  const storage = makeStorage();
  const pacific = buildPacificFixture();
  const liveResources = new Set();
  let failOnSecondStep = true;

  const controller = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: makeFetch(pacific.files),
    loadDefaultBaseCatalog: async () => null,
    stageMode: async prepared => {
      if (prepared.mode === 'exclusive') {
        const handle = { resourceId: `staged-${liveResources.size + 1}` };
        liveResources.add(handle.resourceId);
        if (failOnSecondStep) {
          // Simulate partial staging then failure: caller must clean up or stageMode throws after cleanup
          liveResources.delete(handle.resourceId);
          throw new Error('partial stage failure');
        }
        return handle;
      }
      return null;
    },
    disposeStaged: async staged => {
      if (staged?.resourceId) liveResources.delete(staged.resourceId);
    },
    disposeActive: async (_prev, prevStaged) => {
      if (prevStaged?.resourceId) liveResources.delete(prevStaged.resourceId);
    },
  });

  await controller.boot('');
  const first = await controller.activateExclusivePack('pacific');
  assert.equal(first.ok, false);
  assert.equal(liveResources.size, 0);

  failOnSecondStep = false;
  const second = await controller.activateExclusivePack('pacific');
  assert.equal(second.ok, true);
  assert.equal(liveResources.size, 1);
});

test('A06: repeated Base -> Pacific -> Base -> Pacific produces no duplicate resources or registrations', async () => {
  const storage = makeStorage();
  const pacific = buildPacificFixture();
  const activeHandles = new Set();

  const controller = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: makeFetch(pacific.files),
    loadDefaultBaseCatalog: async () => null,
    stageMode: async prepared => {
      const handle = { id: `${prepared.mode}#${Math.random()}` };
      activeHandles.add(handle.id);
      return handle;
    },
    disposeActive: async (_prev, prevStaged) => {
      if (prevStaged?.id) activeHandles.delete(prevStaged.id);
    },
    disposeStaged: async staged => {
      if (staged?.id) activeHandles.delete(staged.id);
    },
  });

  await controller.boot('');
  assert.equal(activeHandles.size, 1);
  await controller.activateExclusivePack('pacific');
  assert.equal(activeHandles.size, 1);
  await controller.activateBaseMode();
  assert.equal(activeHandles.size, 1);
  await controller.activateExclusivePack('pacific');
  assert.equal(activeHandles.size, 1);
});

test('A07: legacy saved profile, invalid saved pack, or invalid direct URL reaches working lobby preserving Base preferences', async () => {
  const base = buildLegacyAdditiveFixture();
  const storage = makeStorage();
  saveSelectedAddons(base.catalog, ['demo/region/santorini'], { coreVersion: '1.0.0', storage });
  savePackMode({
    mode: 'exclusive',
    packId: 'broken-pack',
    catalogUrl: 'https://broken.example.test/catalog.json',
  }, { storage });

  const controller = new PackModeController({
    storage,
    fetchImpl: makeFetch(base.files),
    loadDefaultBaseCatalog: async () => null,
  });

  const result = await controller.boot('');
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'base');
  assert.equal(result.fallback, true);
  assert.equal(controller.activeState.addonPack.id, 'demo/region/santorini');
  assert.equal(loadSavedAddonProfile(storage)?.pins[0]?.id, 'demo/region/santorini');
});

// ---------------------------------------------------------------------------
// L01–L02: Theater lobby & Midway sortie spawn
// ---------------------------------------------------------------------------

test('L01: theater lobby exposes only pack scenario and playable aircraft plus Base return control', async () => {
  const pacific = buildPacificFixture();
  const resolved = await resolveExclusivePackCatalog(pacific.catalog, {
    catalogUrl: PACIFIC_CATALOG_URL,
    coreVersion: '1.0.0',
    fetchImpl: makeFetch(pacific.files),
  });
  const body = { dataset: {} };
  const switcherRoot = { hidden: false, innerHTML: '', addEventListener() {}, removeEventListener() {} };
  const theaterRoot = { hidden: true, innerHTML: '', addEventListener() {}, removeEventListener() {}, replaceChildren() { this.innerHTML = ''; } };

  const view = new TheaterLobbyView({
    switcherRoot,
    theaterRoot,
    body,
    getModeState: () => ({ mode: 'exclusive', activeState: resolved, loading: null, lastError: null }),
  });
  view.mount();

  assert.equal(body.dataset.lobbyMode, 'theater');
  assert.equal(switcherRoot.hidden, true);
  assert.equal(theaterRoot.hidden, false);
  assert.match(theaterRoot.innerHTML, /Pacific War 1942/);
  assert.match(theaterRoot.innerHTML, /Midway Carrier Clash/);
  assert.match(theaterRoot.innerHTML, /Grumman F6F Hellcat/);
  assert.match(theaterRoot.innerHTML, /btn-pack-return-base/);
  assert.doesNotMatch(theaterRoot.innerHTML, /Boeing 737|Cessna 172|F-16|a6m2-zero/i);
  view.dispose();
});

test('L01a: theater lobby shows the active catalog Git metadata with a commit link', async () => {
  setLanguage('en', { setItem() {} });
  const pacific = buildPacificFixture();
  const commit = '32a6c3667ea17a9926436babd55e15d6458ef1df';
  const commitDate = new Date(Date.now() - 23 * 60_000).toISOString();
  Object.assign(pacific.catalog, {
    git: {
      repository: 'https://github.com/stlim0727/flight3d-pacific-war',
      ref: 'codex/d3a-sbd3-aircraft',
      commit,
      revision: commit.slice(0, 7),
      commitDate,
    },
  });
  const resolved = await resolveExclusivePackCatalog(pacific.catalog, {
    catalogUrl: PACIFIC_CATALOG_URL,
    coreVersion: '1.0.0',
    fetchImpl: makeFetch(pacific.files),
  });
  const body = { dataset: {} };
  const switcherRoot = { hidden: false, innerHTML: '', addEventListener() {}, removeEventListener() {} };
  const theaterRoot = { hidden: true, innerHTML: '', addEventListener() {}, removeEventListener() {}, replaceChildren() { this.innerHTML = ''; } };

  const view = new TheaterLobbyView({
    switcherRoot,
    theaterRoot,
    body,
    getModeState: () => ({ mode: 'exclusive', activeState: resolved, loading: null, lastError: null }),
  });
  view.mount();

  assert.match(theaterRoot.innerHTML, /data-theater-git/);
  assert.match(theaterRoot.innerHTML, /Add-on repository: https:\/\/github\.com\/stlim0727\/flight3d-pacific-war/);
  assert.match(theaterRoot.innerHTML, /codex\/d3a-sbd3-aircraft/);
  assert.match(theaterRoot.innerHTML, /32a6c36/);
  assert.match(theaterRoot.innerHTML, /https:\/\/github\.com\/stlim0727\/flight3d-pacific-war\/commit\/32a6c3667ea17a9926436babd55e15d6458ef1df/);
  assert.match(theaterRoot.innerHTML, /Merged 23 minutes ago/);
  const gitHtml = theaterRoot.innerHTML.match(/<p class="theater-git-info"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
  const commitText = gitHtml.replace(/<[^>]*>/g, '');
  assert.equal(commitText.match(/32a6c36/g)?.length ?? 0, 1);
  view.dispose();
});

test('L01b: theater lobby uses the live add-on repository HEAD when GitHub reports a newer commit', async () => {
  setLanguage('en', { setItem() {} });
  const pacific = buildPacificFixture();
  const oldCommit = '32a6c3667ea17a9926436babd55e15d6458ef1df';
  const liveCommit = '07cd781b07d44f714b2c5f56f2b263cb078ec9bb';
  const liveDate = new Date(Date.now() - 12 * 60_000).toISOString();
  Object.assign(pacific.catalog, {
    git: {
      repository: 'https://github.com/stlim0727/flight3d-pacific-war',
      ref: 'main',
      commit: oldCommit,
      revision: oldCommit.slice(0, 7),
      commitDate: new Date(Date.now() - 5 * 24 * 60 * 60_000).toISOString(),
    },
  });
  const apiUrl = 'https://api.github.com/repos/stlim0727/flight3d-pacific-war/commits/main';
  pacific.files.set(apiUrl, JSON.stringify({
    sha: liveCommit,
    commit: { committer: { date: liveDate } },
  }));
  const fetchImpl = makeFetch(pacific.files);
  const resolved = await resolveExclusivePackCatalog(pacific.catalog, {
    catalogUrl: 'https://stlim0727.github.io/flight3d-pacific-war/catalog.json',
    coreVersion: '1.0.0',
    fetchImpl,
  });
  assert.equal(resolved.liveGitHead?.commit, liveCommit);

  const theaterRoot = { hidden: true, innerHTML: '', addEventListener() {}, removeEventListener() {}, replaceChildren() { this.innerHTML = ''; } };
  const view = new TheaterLobbyView({
    switcherRoot: { hidden: false, innerHTML: '', addEventListener() {}, removeEventListener() {} },
    theaterRoot,
    body: { dataset: {} },
    getModeState: () => ({ mode: 'exclusive', activeState: resolved, loading: null, lastError: null }),
  });
  view.mount();

  assert.match(theaterRoot.innerHTML, /07cd781/);
  assert.match(theaterRoot.innerHTML, /Merged 12 minutes ago/);
  assert.doesNotMatch(theaterRoot.innerHTML, /32a6c36|Merged 5 days ago/);
  view.dispose();
});

test('L02: Midway sortie spawns declared airborne start, formations, and vessels exactly once', async () => {
  const pacific = buildPacificFixture();
  const resolved = await resolveExclusivePackCatalog(pacific.catalog, {
    catalogUrl: PACIFIC_CATALOG_URL,
    coreVersion: '1.0.0',
    fetchImpl: makeFetch(pacific.files),
  });
  registerAddonAircraft([...resolved.aircrafts]);
  try {
    const scenario = resolved.defaultScenario;
    assert.equal(scenario.start.frame, 'wgs84');
    assert.equal(scenario.start.altitudeM, 1800);
    assert.equal(resolved.defaultAircraft.id, 'f6f-hellcat');

    const combat = new AirToAirMissileSystem();
    const vesselLayer = new AddonVesselLayer(null);
    const origin = { latitude: scenario.start.latitude, longitude: scenario.start.longitude };

    // Spawn twice with reset/clear (simulating restart or second visit) -> still exactly once.
    for (let run = 0; run < 2; run++) {
      combat.reset();
      for (const formation of scenario.formations) {
        combat.spawnFormation(formation, { origin });
      }
      vesselLayer.clear();
      for (const placement of scenario.vessels) {
        const desc = resolved.vessels.find(v => v.id === placement.vesselId);
        vesselLayer.spawnVessel(placement, desc, { origin });
      }
    }

    assert.equal(combat.targets.length, 8); // 4 friendly F6F + 4 hostile A6M2
    assert.equal(combat.targets.filter(t => t.faction === 'friendly').length, 4);
    assert.equal(combat.targets.filter(t => t.faction === 'hostile').length, 4);
    assert.equal(vesselLayer.vessels.length, 2);
    assert.deepEqual(vesselLayer.vessels.map(v => v.id), ['tf16-carrier', 'kidobutai-akagi']);
  } finally {
    unregisterAddonAircraft('f6f-hellcat');
    unregisterAddonAircraft('a6m2-zero');
  }
});

// ---------------------------------------------------------------------------
// H01–H03: HUD capabilities, objective lifecycle, and 359°/0° carrier bearings
// ---------------------------------------------------------------------------

test('H01: guns-only, missile-capable with 0 rounds, and Base F-16 render distinct weapon and RWR UI', () => {
  const f6fCaps = resolveCombatCapabilities({
    aircraftId: 'f6f-hellcat',
    aircraftConfig: { weapons: { missiles: false, rwr: false, guns: [{ id: 'm2' }] } },
    hudConfig: { preset: 'ww2-prop', showRwr: false, showMissiles: false },
  });
  assert.equal(f6fCaps.hasGuns, true);
  assert.equal(f6fCaps.hasMissiles, false);
  assert.equal(f6fCaps.hasRwr, false);

  const emptyMissileJetCaps = resolveCombatCapabilities({
    aircraftId: 'custom-jet',
    aircraftConfig: { weapons: { missiles: true, rwr: false, guns: [{ id: 'm61' }] } },
    hudConfig: { preset: 'default' },
  });
  assert.equal(emptyMissileJetCaps.hasMissiles, true);
  assert.equal(emptyMissileJetCaps.hasRwr, false);

  const f16Caps = resolveCombatCapabilities({
    aircraftId: 'F16',
    aircraftConfig: resolveAircraftConfig('F16'),
    hudConfig: { preset: 'default' },
  });
  assert.equal(f16Caps.hasMissiles, true);
  assert.equal(f16Caps.hasRwr, true);
  assert.equal(f16Caps.hasGuns, true);

  // Verify drawCombat calls on a recording 2D canvas context for all 3 cases
  const drawWith = (caps, remaining, total) => {
    const texts = [];
    let rwrCalls = 0;
    let reflectorCalls = 0;
    const ctx = {
      setTransform() {}, clearRect() {}, save() {}, restore() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fill() {},
      closePath() {}, setLineDash() {}, rect() {}, clip() {}, translate() {}, rotate() {},
      fillText(text) { texts.push(String(text)); },
    };
    const hud = Object.create(HudView.prototype);
    hud.ctx = ctx;
    hud.arrowCtx = null;
    hud.sim = {
      quaternion: new THREE.Quaternion(),
      camera: new THREE.PerspectiveCamera(58, 16 / 9, 0.1, 10000),
      combatCapabilities: () => caps,
    };
    hud._hudForward = new THREE.Vector3();
    hud._hudInverse = new THREE.Quaternion();
    hud._hudPoint = new THREE.Vector3();
    hud.drawRwr = () => { rwrCalls++; };
    hud.drawReflectorReticle = () => { reflectorCalls++; };
    hud.drawGunSight = () => {};

    hud.drawCombat(1280, 720, 1, {
      capabilities: caps,
      remaining,
      total,
      splash: 0,
      lockProgress: 0.5,
      locked: false,
      selectedTarget: null,
      nextMissileType: remaining > 0 ? { labelKey: 'weapons.aim9' } : null,
      rwr: { level: 1, contacts: [] },
      missilesInFlight: 0,
      gun: { rounds: 1000, capacity: 2400, firing: false, aim: null },
    }, false);
    return { texts, rwrCalls, reflectorCalls };
  };

  const gunsOnly = drawWith(f6fCaps, 0, 0);
  assert.equal(gunsOnly.rwrCalls, 0);
  assert.equal(gunsOnly.reflectorCalls, 1);
  assert.equal(gunsOnly.texts.some(t => /0\/0|empty/i.test(t)), false);

  const emptyMissiles = drawWith(emptyMissileJetCaps, 0, 6);
  assert.equal(emptyMissiles.rwrCalls, 0);
  assert.equal(emptyMissiles.texts.some(t => /0\/6/.test(t)), true);

  const f16 = drawWith(f16Caps, 6, 6);
  assert.equal(f16.rwrCalls, 1);
  assert.equal(f16.texts.some(t => /6\/6/.test(t)), true);

  // RPM only shown when simulator provides positive RPM telemetry
  assert.equal(resolvePropellerRpm({ engine1: { n1: 85 } }), null);
  assert.equal(resolvePropellerRpm({ engine1: { n1: 85, rpm: 2450 } }), 2450);
});

test('H02: tactical HUD follows ScenarioRunner objectives and clears when session ends', async () => {
  const pacific = buildPacificFixture();
  const resolved = await resolveExclusivePackCatalog(pacific.catalog, {
    catalogUrl: PACIFIC_CATALOG_URL,
    coreVersion: '1.0.0',
    fetchImpl: makeFetch(pacific.files),
  });
  const runner = new AddonScenarioRunner();
  runner.start(resolved.defaultScenario);

  // Elapsed 2s -> briefing fires, objective 1 active with 4 hostiles remaining
  runner.update(2, { combat: { destroyedGroups: new Set() } });
  const snap1 = buildScenarioHudSnapshot({
    runnerState: runner.getState(),
    groupCounts: new Map([['ijn-kido-butai-cap', { total: 4, alive: 4 }]]),
  });
  assert.equal(snap1.objectiveIndex, 0);
  assert.equal(snap1.objectiveHostilesRemaining, 4);
  assert.match(snap1.briefingText, /Intercept incoming A6M2 Zero/);

  // Destroy enemy group -> advances to survive objective (180s countdown)
  runner.update(1, { combat: { destroyedGroups: new Set(['ijn-kido-butai-cap']) } });
  runner.update(30, { combat: { destroyedGroups: new Set(['ijn-kido-butai-cap']) } });
  const snap2 = buildScenarioHudSnapshot({
    runnerState: runner.getState(),
    groupCounts: new Map([['ijn-kido-butai-cap', { total: 4, alive: 0 }]]),
  });
  assert.equal(snap2.objectiveIndex, 1);
  assert.equal(snap2.countdownSec, 150);
  assert.match(snap2.briefingText, /Enemy CAP neutralized/);

  // Stop runner (session ends) -> snapshot clears to null
  runner.stop();
  const snapCleared = buildScenarioHudSnapshot({ runnerState: runner.getState() });
  assert.equal(snapCleared, null);
});

test('H03: carrier bearings update smoothly across the 359°/0° boundary without jumping', () => {
  const playerPos = { x: 0, z: 0 };
  const vessels = [
    { id: 'tf16-carrier', faction: 'friendly', descriptor: { id: 'usn-carrier', name: 'USS Enterprise' }, position: { x: 185.2, z: -10500 } }, // ~1° true
    { id: 'kidobutai-akagi', faction: 'hostile', descriptor: { id: 'ijn-akagi-1942', name: 'IJN Akagi' }, position: { x: -185.2, z: -10500 } }, // ~359° true
  ];

  // Player heading 358°: Enterprise (~1°) should be +3° right, Akagi (~359°) should be +1° right
  const b1 = computeVesselBearings(playerPos, 358, vessels);
  assert.ok(b1[0].relativeBearingDeg > 0 && b1[0].relativeBearingDeg < 10, `expected small positive bearing, got ${b1[0].relativeBearingDeg}`);
  assert.ok(b1[1].relativeBearingDeg > 0 && b1[1].relativeBearingDeg < 5, `expected small positive bearing, got ${b1[1].relativeBearingDeg}`);

  // Player turns across 0° to heading 2°: Enterprise (~1°) is -1° left, Akagi (~359°) is -3° left
  const b2 = computeVesselBearings(playerPos, 2, vessels);
  assert.ok(b2[0].relativeBearingDeg < 0 && b2[0].relativeBearingDeg > -5);
  assert.ok(b2[1].relativeBearingDeg < 0 && b2[1].relativeBearingDeg > -10);
  // Distance in NM (~10500 / 1852 ≈ 5.67 NM)
  assert.ok(Math.abs(b2[0].distanceNm - 5.67) < 0.1);
});

// ---------------------------------------------------------------------------
// R01: Regression check after returning from Pacific to Base
// ---------------------------------------------------------------------------

test('R01: Base free flight and ordinary additive catalog continue working after returning from Pacific', async () => {
  const storage = makeStorage();
  const pacific = buildPacificFixture();
  const base = buildLegacyAdditiveFixture();
  const files = new Map([...pacific.files, ...base.files]);

  const controller = new PackModeController({
    storage,
    registeredPacks: TEST_REGISTERED_PACKS,
    fetchImpl: makeFetch(files),
    loadDefaultBaseCatalog: async () => null,
  });

  await controller.boot('');
  await controller.activateExclusivePack('pacific');
  assert.equal(controller.mode, 'exclusive');

  await controller.activateBaseMode();
  assert.equal(controller.mode, 'base');

  // Now select an ordinary additive catalog item in Base mode and reload Base
  saveSelectedAddons(base.catalog, ['demo/region/santorini'], { coreVersion: '1.0.0', storage });
  const reloaded = await controller.activateBaseMode({ persist: false });
  assert.equal(reloaded.ok, true);
  assert.equal(controller.mode, 'base');
  assert.equal(controller.activeState.addonPack.id, 'demo/region/santorini');
  // Base F-16 config remains intact
  assert.equal(resolveAircraftConfig('F16')?.id, 'F16');
});

test('L01c: theater lobby keeps the Option tab accessible and hides theater panel while Option is selected', async () => {
  const html = readFileSync(resolve('index.html'), 'utf8');
  const panelsIdx = html.indexOf('<div class="lobby-panels">');
  const theaterIdx = html.indexOf('id="lobby-theater-panel"');
  assert.ok(panelsIdx !== -1 && theaterIdx > panelsIdx, '#lobby-theater-panel must live inside .lobby-panels below .lobby-tabs');

  const css = readFileSync(resolve('style.css'), 'utf8');
  assert.doesNotMatch(css, /body\[data-lobby-mode="theater"\]\s+\.lobby-tabs\b/, 'theater mode must not hide .lobby-tabs');
  assert.doesNotMatch(css, /body\[data-lobby-mode="theater"\]\s+\.lobby-panels\b/, 'theater mode must not hide .lobby-panels');
  assert.match(css, /body\[data-lobby-mode="theater"\]\s+#lobby-tab-multi\b/, 'theater mode must hide multiplayer tab');
  assert.match(css, /body\[data-lobby-mode="theater"\]:has\(#lobby-tab-settings\[aria-selected="true"\]\)\s+\.lobby-theater-panel/, 'theater panel must hide when Option tab is active');

  const pacific = buildPacificFixture();
  const resolved = await resolveExclusivePackCatalog(pacific.catalog, {
    catalogUrl: PACIFIC_CATALOG_URL,
    coreVersion: '1.0.0',
    fetchImpl: makeFetch(pacific.files),
  });

  const previousDocument = globalThis.document;
  let scenarioSelected = 'false';
  globalThis.document = {
    getElementById(id) {
      if (id === 'lobby-tab-scenario') {
        return { getAttribute: name => (name === 'aria-selected' ? scenarioSelected : null) };
      }
      return null;
    },
  };
  try {
    const body = { dataset: {} };
    const switcherRoot = { hidden: false, innerHTML: '', addEventListener() {}, removeEventListener() {} };
    const theaterRoot = { hidden: true, innerHTML: '', addEventListener() {}, removeEventListener() {}, replaceChildren() { this.innerHTML = ''; } };

    const view = new TheaterLobbyView({
      switcherRoot,
      theaterRoot,
      body,
      getModeState: () => ({ mode: 'exclusive', activeState: resolved, loading: null, lastError: null }),
    });
    view.mount();
    assert.equal(theaterRoot.hidden, true, 'theater panel stays hidden while Option tab is selected');

    scenarioSelected = 'true';
    view.render();
    assert.equal(theaterRoot.hidden, false, 'theater panel is shown when scenario tab is selected');
    view.dispose();
  } finally {
    globalThis.document = previousDocument;
  }
});

test('createCachedAssetVerifier verifies sha256 and caches by url and sha256', async () => {
  const bytes = new TextEncoder().encode('glb-binary-payload');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const url = 'https://packs.example.test/assets/model.glb';
  let fetches = 0;
  const verify = createCachedAssetVerifier({
    fetchImpl: async () => {
      fetches++;
      return new Response(bytes);
    },
  });
  await verify({ url, sha256 });
  await verify({ url, sha256 });
  assert.equal(fetches, 1);

  await assert.rejects(
    verify({ url, sha256: 'b'.repeat(64) }),
    /asset sha256 mismatch/i,
  );
  assert.equal(fetches, 2);
});
