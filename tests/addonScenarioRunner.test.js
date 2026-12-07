import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarioPackFromProfile, pinnedAddonScenarioList, addonScenarioBookmarks } from '../src/addons/scenarioPackBinding.js';
import { validateAddonManifest } from '../src/addons/addonContract.js';
import { AddonScenarioRunner } from '../src/addons/ScenarioRunner.js';
import { buildAddonPackFromProfile } from '../src/addons/baseAddonRegistry.js';
import { addonMapBookmarks } from '../src/addons/regionVisuals.js';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);

function makeSampleProfile() {
  const aircraftManifest = {
    schemaVersion: 1,
    id: 'studio/aircraft/trainer-x',
    publisher: 'studio',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC-BY-4.0',
    attribution: 'Studio',
    aircraft: {
      id: 'trainer-x',
      physics: { profile: 'flight-model-v1', massKg: 1200, wingAreaM2: 16, wingspanM: 10.5, lengthM: 8.2 },
      model: { url: 'https://packs.example/trainer/1.0.0/model.glb', sha256: SHA_A },
      controlBindings: { azimuth: 'Propeller', elevator: 'Elevator', rudder: 'Rudder' },
    },
    assets: [{ url: 'https://packs.example/trainer/1.0.0/livery.png', sha256: SHA_A }],
  };
  const regionManifest = {
    schemaVersion: 1,
    id: 'studio/region/island-bay',
    publisher: 'studio',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [],
    license: 'CC0-1.0',
    attribution: 'Studio',
    region: {
      bounds: { west: 126.0, south: 34.0, east: 127.0, north: 35.0 },
      origin: { latitude: 34.5, longitude: 126.5 },
      verticalDatum: 'EGM2008',
      tiles: {
        format: 'pmtiles',
        url: 'https://packs.example/island/1.0.0/tiles.pmtiles',
        checksum: SHA_B,
        minZoom: 8,
        maxZoom: 14,
      },
      buildingOverrides: [
        {
          id: 'harbor-tower',
          bounds: { west: 126.49, south: 34.49, east: 126.51, north: 34.51 },
          material: { baseColor: '#ffffff' },
          collision: 'replace',
        },
      ],
    },
  };
  const scenarioManifest = {
    schemaVersion: 1,
    id: 'studio/scenario/island-patrol',
    publisher: 'studio',
    version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
    dependencies: [
      { id: 'studio/aircraft/trainer-x', version: '1.0.0' },
      { id: 'studio/region/island-bay', version: '1.0.0' },
    ],
    license: 'CC-BY-4.0',
    attribution: 'Studio',
    scenario: {
      id: 'island-patrol',
      title: 'Island Patrol',
      kind: 'tour',
      start: { frame: 'wgs84', latitude: 34.4, longitude: 126.4, altitudeM: 600, headingDeg: 45, speedKnots: 120 },
      objectives: [
        {
          id: 'wp-1',
          type: 'reach-waypoint',
          bounds: { west: 126.44, south: 34.44, east: 126.46, north: 34.46 },
          altitudeM: 600,
        },
        { id: 'photo-1', type: 'photograph-landmark', landmarkId: 'harbor-tower' },
      ],
      events: [
        { trigger: 'on-objective-complete', objectiveId: 'wp-1', action: 'set-briefing', text: 'Proceed to Harbor Tower' },
        { trigger: 'on-objective-complete', objectiveId: 'photo-1', action: 'complete-scenario' },
      ],
      requiredAddons: [
        { id: 'studio/aircraft/trainer-x', version: '1.0.0' },
        { id: 'studio/region/island-bay', version: '1.0.0' },
      ],
    },
  };
  return {
    schemaVersion: 1,
    coreVersion: '1.5.0',
    pins: [
      { id: aircraftManifest.id, version: '1.0.0', url: 'https://packs.example/a.json', sha256: SHA_A, manifest: aircraftManifest },
      { id: regionManifest.id, version: '1.0.0', url: 'https://packs.example/r.json', sha256: SHA_B, manifest: regionManifest },
      { id: scenarioManifest.id, version: '1.0.0', url: 'https://packs.example/s.json', sha256: SHA_C, manifest: scenarioManifest },
    ],
  };
}

test('scenario panels are validated and carried through the pinned descriptor', () => {
  const profile = makeSampleProfile();
  const manifest = profile.pins[2].manifest;
  const panel = { id: 'radio', title: 'Radio', text: 'Monitor the approach frequency.', essential: true, priority: 10, minWidth: 200 };
  manifest.scenario.flightUi = [panel];
  assert.equal(validateAddonManifest(manifest, { coreVersion: profile.coreVersion }).ok, true);
  const descriptor = scenarioPackFromProfile(profile, manifest.id, { coreVersion: profile.coreVersion });
  assert.deepEqual(descriptor.flightUi, [panel]);
  assert.equal(Object.isFrozen(descriptor.flightUi[0]), true);

  manifest.scenario.flightUi.push({
    ...panel,
    text: '',
    essential: 'true',
    minWidth: 100,
    priority: '10',
    render: true,
    html: '<b>bad</b>',
  });
  const { ok, errors } = validateAddonManifest(manifest, { coreVersion: profile.coreVersion });
  assert.equal(ok, false);
  for (const field of ['id', 'text', 'essential', 'minWidth', 'priority', 'render', 'html']) {
    assert.ok(errors.some(error => error.startsWith(`scenario.flightUi[1].${field} `)), field);
  }

  for (const overlap of [undefined, false, true]) {
    manifest.scenario.flightUi = [{ ...panel, preferredPosition: 'bottom-center', overlap }];
    assert.equal(validateAddonManifest(manifest, { coreVersion: profile.coreVersion }).ok, overlap === true);
  }

  manifest.scenario.flightUi = [{ ...panel, render: true }];
  assert.equal(validateAddonManifest(manifest, { coreVersion: profile.coreVersion }).ok, false);
  assert.throws(() => scenarioPackFromProfile(profile, manifest.id, { coreVersion: profile.coreVersion }), /render/);
});

test('scenarioPackFromProfile resolves aircraft, landmarks, and lobby bookmarks', () => {
  const profile = makeSampleProfile();
  const descriptor = scenarioPackFromProfile(profile, 'studio/scenario/island-patrol', { coreVersion: '1.5.0' });
  assert.equal(descriptor.id, 'island-patrol');
  assert.equal(descriptor.title, 'Island Patrol');
  assert.equal(descriptor.aircraftId, 'trainer-x');
  assert.deepEqual(descriptor.landmarks['harbor-tower'].latitude, 34.5);
  assert.deepEqual(descriptor.landmarks['harbor-tower'].longitude, 126.5);

  const pack = buildAddonPackFromProfile(profile, { coreVersion: '1.5.0' });
  assert.equal(pinnedAddonScenarioList(pack).length, 1);
  assert.equal(pack.scenario.id, 'island-patrol');

  const scenarioBookmarks = addonScenarioBookmarks(pack);
  assert.equal(scenarioBookmarks.length, 1);
  assert.equal(scenarioBookmarks[0].id, 'scenario:studio/scenario/island-patrol');
  assert.equal(scenarioBookmarks[0].aircraftId, 'trainer-x');
  assert.equal(scenarioBookmarks[0].speedKnots, 120);

  const allBookmarks = addonMapBookmarks(pack);
  assert.ok(allBookmarks.some(b => b.id === 'scenario:studio/scenario/island-patrol'));

  assert.throws(() => scenarioPackFromProfile(profile, 'studio/aircraft/trainer-x', { coreVersion: '1.5.0' }), /not a scenario addon/);
  assert.throws(() => scenarioPackFromProfile(profile, 'studio/scenario/missing', { coreVersion: '1.5.0' }), /does not pin/);
});

test('AddonScenarioRunner executes reach-waypoint, photograph-landmark, briefings, and completion', () => {
  const profile = makeSampleProfile();
  const descriptor = scenarioPackFromProfile(profile, 'studio/scenario/island-patrol', { coreVersion: '1.5.0' });
  const runner = new AddonScenarioRunner();
  runner.start(descriptor);

  // Outside waypoint: nothing completes
  assert.deepEqual(runner.update(1, { latitude: 34.4, longitude: 126.4, altitudeM: 600 }), []);
  assert.equal(runner.getState().objectiveIndex, 0);

  // Reach waypoint
  const wpEvents = runner.update(1, { latitude: 34.45, longitude: 126.45, altitudeM: 580 });
  assert.equal(wpEvents.some(e => e.type === 'objective-complete' && e.objective.id === 'wp-1'), true);
  assert.equal(wpEvents.some(e => e.type === 'briefing' && e.text === 'Proceed to Harbor Tower'), true);
  assert.equal(runner.getState().objectiveIndex, 1);

  // Photograph landmark within 1500m
  const photoEvents = runner.update(1, { latitude: 34.5, longitude: 126.5, altitudeM: 500 });
  assert.equal(photoEvents.some(e => e.type === 'objective-complete' && e.objective.id === 'photo-1'), true);
  assert.equal(photoEvents.some(e => e.type === 'complete'), true);
  assert.equal(runner.getState().status, 'completed');
  assert.equal(runner.active, false);
});

test('AddonScenarioRunner supports maintain-altitude-band, destroy-group, land-at, timers, and crash fail', () => {
  const runner = new AddonScenarioRunner();
  const descriptor = {
    id: 'combat-test',
    packId: 'studio/scenario/combat-test',
    title: 'Combat Test',
    kind: 'challenge',
    start: { frame: 'wgs84', latitude: 0, longitude: 0, altitudeM: 1000, headingDeg: 0 },
    objectives: [
      { id: 'hold-alt', type: 'maintain-altitude-band', minAltitudeM: 900, maxAltitudeM: 1100, durationSec: 3 },
      { id: 'clear-wave', type: 'destroy-group', groupId: 'ijn-cap' },
      { id: 'rtb', type: 'land-at', airportId: 'carrier-1' },
    ],
    events: [
      { trigger: 'on-time-elapsed', afterSec: 2, action: 'set-briefing', text: 'Bandits inbound' },
      { trigger: 'on-touchdown', action: 'set-briefing', text: 'Touchdown' },
    ],
    landmarks: {},
  };

  runner.start(descriptor);
  // Hold altitude for 2s -> timer fires briefing, objective not yet met
  let events = runner.update(2, { altitudeM: 1000, onGround: false });
  assert.equal(events.some(e => e.type === 'briefing' && e.text === 'Bandits inbound'), true);
  assert.equal(runner.getState().objectiveIndex, 0);

  // Leave band -> resets hold timer
  runner.update(1, { altitudeM: 1300, onGround: false });
  runner.update(2, { altitudeM: 1000, onGround: false });
  assert.equal(runner.getState().objectiveIndex, 0);

  // Finish 3s continuous hold
  events = runner.update(1, { altitudeM: 1000, onGround: false });
  assert.equal(events.some(e => e.type === 'objective-complete' && e.objective.id === 'hold-alt'), true);

  // Destroy group
  events = runner.update(1, { altitudeM: 1000, onGround: false, combat: { destroyedGroups: new Set(['ijn-cap']) } });
  assert.equal(events.some(e => e.type === 'objective-complete' && e.objective.id === 'clear-wave'), true);

  // Land at wrong airport -> does not complete
  events = runner.update(1, { altitudeM: 2, onGround: true, groundSpeedMps: 2, airportId: 'other-field' });
  assert.equal(runner.getState().status, 'active');

  // Land at target airport at low speed -> completes
  events = runner.update(1, { altitudeM: 2, onGround: true, groundSpeedMps: 2, airportId: 'carrier-1' });
  assert.equal(events.some(e => e.type === 'complete'), true);
  assert.equal(runner.getState().status, 'completed');

  // Restart and crash -> fail
  runner.start(descriptor);
  events = runner.update(0.5, { crashed: true });
  assert.equal(events.some(e => e.type === 'fail' && e.reason === 'crashed'), true);
  assert.equal(runner.getState().status, 'failed');
});
