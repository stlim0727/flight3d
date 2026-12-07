import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAddonManifest } from '../src/addons/addonContract.js';
import { AddonScenarioRunner } from '../src/addons/ScenarioRunner.js';
import { scenarioPackFromProfile } from '../src/addons/scenarioPackBinding.js';

const sha = 'a'.repeat(64);
const baseManifest = () => ({
  schemaVersion: 1, id: 'studio/scenario/cv6-trap', publisher: 'studio', version: '1.0.0',
  addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' },
  dependencies: [{ id: 'studio/vessel/cv6', version: '1.0.0' }],
  license: 'CC-BY-4.0', attribution: 'Studio',
  scenario: {
    id: 'cv6-trap', title: 'CV-6 Trap', kind: 'challenge',
    start: { frame: 'wgs84', latitude: 28.19, longitude: -177.33, altitudeM: 100, headingDeg: 270, speedKnots: 130 },
    objectives: [{ id: 'trap', type: 'land-on-vessel', vesselId: 'cv6', carrierTrap: { maximumSinkRateMps: 4 } }],
    events: [{ trigger: 'on-objective-complete', objectiveId: 'trap', action: 'complete-scenario' }],
    vessels: [{ id: 'cv6', vesselId: 'studio/vessel/cv6', faction: 'friendly', start: { latitude: 28.19, longitude: -177.33, headingDeg: 270, speedKnots: 22 } }],
    requiredAddons: [],
  },
});

test('land-on-vessel objective validates vessel id and trap limits', () => {
  const result = validateAddonManifest(baseManifest(), { coreVersion: '1.0.0' });
  assert.deepEqual(result.errors, []);
  const bad = baseManifest();
  bad.scenario.objectives[0].vesselId = 7;
  bad.scenario.objectives[0].carrierTrap.maximumSinkRateMps = -1;
  const badResult = validateAddonManifest(bad, { coreVersion: '1.0.0' });
  assert.ok(badResult.errors.some(error => error.includes('vesselId')));
  assert.ok(badResult.errors.some(error => error.includes('maximumSinkRateMps')));
});

test('scenario binding resolves land-on-vessel placement id', () => {
  const manifest = baseManifest();
  const descriptor = scenarioPackFromProfile({ pins: [{ id: manifest.id, version: '1.0.0', url: 'x', sha256: sha, manifest }] }, manifest.id, { coreVersion: '1.0.0' });
  assert.equal(descriptor.objectives[0].resolvedVesselId, 'studio/vessel/cv6');
});

test('land-on-vessel completes only from trusted judge terminal result', () => {
  const descriptor = scenarioPackFromProfile({ pins: [{ id: 'studio/scenario/cv6-trap', version: '1.0.0', url: 'x', sha256: sha, manifest: baseManifest() }] }, 'studio/scenario/cv6-trap', { coreVersion: '1.0.0' });
  const runner = new AddonScenarioRunner(descriptor);
  runner.start(descriptor);
  const telemetry = { latitude: 28.19, longitude: -177.33, altitudeM: 0, carrierTrapResult: { status: 'succeeded', vesselId: 'studio/vessel/cv6' } };
  const emitted = runner.update(1 / 60, telemetry);
  assert.equal(runner.status, 'completed');
  assert.ok(emitted.some(event => event.type === 'scenario-complete' || event.type === 'complete'));
});

test('legacy carrier adapters bind to host recovery when the scenario has the required data', () => {
  const manifest = baseManifest();
  manifest.scenario.missionAdapter = { missionId: 'carrier-landing-v1',
    url: 'https://example.test/adapter.js', sha256: sha, export: 'createPacificCarrierMissionAdapter' };
  assert.deepEqual(validateAddonManifest(manifest, { coreVersion: '1.0.0' }).errors, []);
  const bind = () => scenarioPackFromProfile({ pins: [{
    id: manifest.id, version: '1.0.0', url: 'x', sha256: sha, manifest,
  }] }, manifest.id, { coreVersion: '1.0.0' });
  assert.equal(bind().recovery, null);
  manifest.scenario.pilotProfile = { id: 'cv6-approach', missionId: 'carrier-landing-v1' };
  const descriptor = bind();
  assert.equal(descriptor.recovery, 'carrier-landing-v1');
  assert.equal(descriptor.missionAdapter, undefined);
  assert.equal(manifest.scenario.missionAdapter.sha256, sha);
  manifest.scenario.missionAdapter.missionId = 'other-mission';
  assert.equal(bind().recovery, null);
  const bad = baseManifest();
  bad.scenario.missionAdapter = { missionId: 'carrier-landing-v1', url: 'http://example.test/a.js', sha256: 'x' };
  const errors = validateAddonManifest(bad, { coreVersion: '1.0.0' }).errors;
  assert.ok(errors.some(error => error.includes('missionAdapter.url')));
  assert.ok(errors.some(error => error.includes('missionAdapter.sha256')));
});
