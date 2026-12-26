import { t } from '../../src/i18n/index.js';
import { resolveAircraftConfig } from '../../src/config/aircraftConfigs.js';
import { applyLocalizedHit, classifyLocalizedHit, createLocalizedDamage, damageRoll } from '../../src/physics/localizedCombatDamage.js';
import { createSimulatorScenarioStart } from '../../src/core/simulatorScenarioStart.js';
import { createSimulatorFlightStart } from '../../src/core/simulatorFlightStart.js';
import { readFileSync } from 'node:fs';
import { applyDeclaredTimeOfDay, applyDeviceTimeOfDay, applyResolvedTimeOfDay, forgetSimulatorPreference, saveSimulatorPreferences } from '../../src/config/simulatorPreferences.js';
import { scenarioEncounterSnapshot } from '../../src/addons/scenarioEncounter.js';
import { addonScenarioBookmarks, declaredScenarioTimeOfDay, publishedScenarioById } from '../../src/addons/scenarioPackBinding.js';
import { isScenarioAvailable } from '../../src/config/scenarioRegistry.js';
import { FLOW } from '../../src/ui/GameFlowController.js';
import { CameraSystem } from '../../src/cameras/CameraSystem.js';
import { LOBBY_AIRCRAFT_IDS } from '../../src/ui/LobbyScreen.js';
import { parsePoseUrlParams } from '../../src/config/flightUrls.js';
import { clearVesselDeckSurface, installVesselDeckSurface } from '../../src/arena/missionAdapterApi.js';
import { collapseMapAttribution } from '../../src/ui/mapAttribution.js';
import { registerAddonAircraft, unregisterAddonAircraft } from '../../src/config/aircraftConfigs.js';
import { loadSavedFlightSelection } from '../../src/config/flightSelection.js';
import { hideMissionDialogue, showMissionDialogue, updateMissionDialogue } from '../../src/ui/missionDialogue.js';

// Load the production coordinator class without booting its browser/Three scene.
const source = readFileSync(new URL('../../src/main.js', import.meta.url), 'utf8');
const start = source.indexOf('class FlightSimulator {');
const end = source.indexOf('\ninstallPresetSpawner(FlightSimulator);');
if (start < 0 || end < start) throw new Error('Simulator class boundaries not found');
export const SimulatorClass = new Function(
  'createSimulatorScenarioStart',
  'createSimulatorFlightStart',
  'clearVesselDeckSurface',
  'installVesselDeckSurface',
  'startupStage',
  'startupDetail',
  'startupProgress',
  'inputLatency',
  'requestProceduralAsset',
  'CameraSystem',
  'LOBBY_AIRCRAFT_IDS',
  'parsePoseUrlParams',
  'FLOW',
  'saveSimulatorPreferences',
  'applyDeclaredTimeOfDay',
  'applyDeviceTimeOfDay',
  'forgetSimulatorPreference',
  'declaredScenarioTimeOfDay',
  'addonScenarioBookmarks',
  'publishedScenarioById',
  'scenarioEncounterSnapshot',
  'isScenarioAvailable',
  'collapseMapAttribution',
  'setSessionRecordingPaused',
  'registerAddonAircraft',
  'unregisterAddonAircraft',
  'loadSavedFlightSelection',
  'hideMissionDialogue',
  'showMissionDialogue',
  'updateMissionDialogue',
  'applyResolvedTimeOfDay',
  't',
  'resolveAircraftConfig',
  'applyLocalizedHit',
  'classifyLocalizedHit',
  'createLocalizedDamage',
  'damageRoll',
  `return (${source.slice(start, end)});`,
)(
  createSimulatorScenarioStart,
  createSimulatorFlightStart,
  clearVesselDeckSurface,
  installVesselDeckSurface,
  () => {},
  () => {},
  { finish: () => {} },
  { mark: () => {} },
  () => Promise.resolve(null),
  CameraSystem,
  LOBBY_AIRCRAFT_IDS,
  parsePoseUrlParams,
  FLOW,
  saveSimulatorPreferences,
  applyDeclaredTimeOfDay,
  applyDeviceTimeOfDay,
  forgetSimulatorPreference,
  declaredScenarioTimeOfDay,
  addonScenarioBookmarks,
  publishedScenarioById,
  scenarioEncounterSnapshot,
  isScenarioAvailable,
  collapseMapAttribution,
  () => {},
  registerAddonAircraft,
  unregisterAddonAircraft,
  loadSavedFlightSelection,
  hideMissionDialogue,
  showMissionDialogue,
  updateMissionDialogue,
  applyResolvedTimeOfDay,
  t,
  resolveAircraftConfig,
  applyLocalizedHit,
  classifyLocalizedHit,
  createLocalizedDamage,
  damageRoll,
);
