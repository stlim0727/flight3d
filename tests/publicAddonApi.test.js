import assert from 'node:assert/strict';
import test from 'node:test';

const entryPoints = {
  'addon-contract': [
    'ADDON_API_VERSION',
    'aircraftPackFromProfile',
    'createCachedAssetVerifier',
    'publishedScenarioById',
    'resolveExclusivePackCatalog',
    'resolveProfile',
    'scenarioPackFromProfile',
    'validateAddonManifest',
    'vesselPackFromProfile',
  ],
  'addon-runtime': [
    'MAX_BEHAVIOR_SOURCE_BYTES',
    'createAddonBehaviorVm',
    'createScenarioScriptHost',
    'loadScenarioEntityModel',
    'loadScenarioScript',
    'prepareAddonBehaviorVm',
    'prepareFormationPilotPrograms',
    'readBoundedAddonText',
  ],
  'headless-addon': [
    'AddonScenarioRunner',
    'AddonVesselLayer',
    'AirToAirMissileSystem',
    'BanditFlightModel',
    'Euler',
    'MissionRunner',
    'PilotMissionAdapter',
    'Quaternion',
    'Vector3',
    'addonMissionRequest',
    'createHeadlessSimulation',
    'installScenarioEncounter',
    'registerAddonAircraft',
    'scenarioCombatObservation',
    'scenarioEncounterSnapshot',
    'scenarioSeed',
    'spectatorCombatState',
    'unregisterAddonAircraft',
    'validateCommand',
  ],
  'addon-testing': [
    'ADDON_BEHAVIOR_WORKER_URL',
    'DEFAULT_EXCLUSIVE_PACKS',
    'FlightUiPlanner',
    'createNodeAddonWorker',
    'createScenarioFlightUiController',
    'getLanguage',
    'loadScenarioFlightUiController',
    'setLanguage',
  ],
};

for (const [entryPoint, expected] of Object.entries(entryPoints)) {
  test(`public ${entryPoint} entry exposes its explicit Node contract`, async () => {
    const api = await import(`flight3d/${entryPoint}`);
    assert.deepEqual(Object.keys(api).sort(), expected.sort());
  });
}

test('addon API version remains independent of the package version', async () => {
  const { ADDON_API_VERSION } = await import('flight3d/addon-contract');
  assert.equal(ADDON_API_VERSION, '1.8.0');
});

test('Node worker support points at the production addon worker', async () => {
  const { ADDON_BEHAVIOR_WORKER_URL } = await import('flight3d/addon-testing');
  assert.match(ADDON_BEHAVIOR_WORKER_URL.href, /\/src\/addons\/runtime\/addonBehavior\.worker\.js$/);
});
