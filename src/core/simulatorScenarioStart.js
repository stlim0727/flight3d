import { regionalCruise } from '../config/regionalCruises.js';
import { ScenarioStartCoordinator } from './ScenarioStartCoordinator.js';
import { applyDeclaredTimeOfDay, applyResolvedTimeOfDay, saveSimulatorPreferences } from '../config/simulatorPreferences.js';
import { saveFlightSelection, saveSavedMapPlan } from '../config/flightSelection.js';
import { isScenarioAvailable } from '../config/scenarioRegistry.js';
import { MAP_START_STATE_KEYS, mapCruisePoint, mapPlanCustomOrigin, mapPlanLabel } from '../config/mapFlightPlaces.js';
import { resolveMapFlightPlan } from '../config/mapFlightPlan.js';
import { BASE_OFFSETS } from '../world/UnifiedWorld.js';
import { projectToLocal } from '../geospatial/incheon.js';
import { getLanguage, t } from '../i18n/index.js';
import { airportDisplayName } from '../config/airportProfile.js';
import { applyAirportOverrides } from '../config/airportOverrides.js';
import { airportSpawnPlan } from '../config/airportSpawnPlan.js';
import { pinnedAddonScenarioForPoint } from '../addons/scenarioPackBinding.js';
/** Composition of scenario policy, simulator operations and durable preferences. */
export function createSimulatorScenarioStart(sim) {
  return new ScenarioStartCoordinator({
    prepare() {
      sim.pendingAddonScenarioPilot = null;
      sim.freezePhysics = false;
      sim.devRunner.stop();
      sim.shadowDemo.stop();
      sim.replayDirector.stop();
      sim.lobbyCameraModal?.close();
      if (sim.cameraSystem) {
        sim.cameraSystem.userModeSelected = false;
      }
      const request = Object.freeze({ airport: sim.lobby.airport,
        aircraft: sim.lobby.aircraft ?? sim.currentAircraftId,
        scenario: sim.lobby.preset, demoProfile: sim.lobby.demoProfile,
        pilotMode: sim.lobby.pilotMode || 'human',
        mapPlan: resolveLobbyMapPlan(sim) });
      if (request.scenario !== 'demo' && sim.touchControls?.gyroRequested && !sim.touchControls?.gyroActive) {
        sim.touchControls.restoreGyroSettings({ userGesture: true });
      }
      const wantsDemo = request.scenario === 'demo';
      if (sim.demoDirector?.isActive || sim.demoDirector?.waitingForTerrain) {
        sim.demoDirector.stop(wantsDemo ? null : () => t('manual.control.engaged'));
      }
      // Guarantee clean input/key state across every scenario transition boundary.
      sim.controls?.clearVirtualInputs?.();
      sim.controls?.releaseAllKeys?.();
      const stagedPackHour = sim.pendingPackTimeOfDay !== null && sim.pendingPackTimeOfDay !== undefined;
      if (sim.demoDirector?.resolvedTime) {
        if (!stagedPackHour && !sim.demoDirector.userTimeOfDayOverridden) {
          applyResolvedTimeOfDay(sim, sim.demoDirector.resolvedTime.hours, sim.demoDirector.resolvedTime.device);
        }
        sim.demoDirector.resolvedTime = null;
      }
      sim.gameFlow.setCinematicAvailable(
        !sim.activePackState && isScenarioAvailable(sim.activeAirport, 'demo'));
      sim.gameFlow.enterFlight();
      sim.uncleanExitTracker?.markStage(`flight-start:${request.airport}:${request.scenario}:${sim.renderQuality ?? 'unknown'}`);
      return request;
    },
    installers: {
      // PresetSpawner owns the recording after pose installation; mission adapters
      // own recording before course preparation. Neither is restarted at commit.
      async preset(request) {
        sim.stopAddonScenario?.();
        const stagedHours = sim.pendingPackTimeOfDay;
        if (stagedHours !== null && stagedHours !== undefined) {
          sim.pendingPackTimeOfDay = null;
          if (sim.activePackState) {
            if (typeof sim.stagePackTimeOfDay === 'function') sim.stagePackTimeOfDay(stagedHours);
            else applyDeclaredTimeOfDay(sim, stagedHours);
          }
          if (sim.demoDirector) sim.demoDirector.resolvedTime = null;
        }
        const packOrigin = sim.activePackState?.backdropRegion?.origin ?? null;
        // An exclusive pack already streams one region origin into the lobby.
        // Keep it for authored scenario starts instead of tearing the terrain
        // down and restreaming it at a nearby bookmark location.
        const startOrigin = (sim.activePackState ? packOrigin : null) ?? request.mapPlan?.origin ?? null;
        sim.setCustomWorldOrigin?.(startOrigin);
        sim.activeMapPlace = request.mapPlan
          ? {
            pointId: request.mapPlan.pointId,
            label: request.mapPlan.placeLabel ?? null,
            code: request.mapPlan.placeCode ?? request.mapPlan.airportCode ?? null,
            tileId: request.mapPlan.placeTileId ?? null,
          }
          : null;
        let result;
        if (request.mapPlan) {
          // setPreset runs the lobby base airport's branch only to configure the
          // aircraft; its showcase toast (e.g. "Yeongjong cruise") would name the
          // wrong place, so announce the map spawn instead (#1096).
          const quiet = sim.quietPresetToast;
          sim.quietPresetToast = true;
          try {
            result = sim.setPreset(request.scenario);
          } finally {
            sim.quietPresetToast = quiet;
          }
          sim.applyMapSpawn(request.mapPlan.spawn, request.mapPlan.scenario);
          sim.showToast?.(() => mapStartToast(request.mapPlan, sim.mapPlaces));
        } else {
          result = sim.setPreset(request.scenario);
        }
        const clearHandoff = () => {
          for (const objects of Object.values(sim._handedOffRunways ?? {})) {
            for (const object of objects) if (object) object.visible = true;
          }
          sim._handedOffRunways = {};
        };
        const registerHandoff = (code, objects) => {
          clearHandoff();
          sim._handedOffRunways = { [code]: objects.filter(Boolean) };
          sim.syncLegacyRunwayHandoff?.();
        };
        const incheonRunwayMeshes = () => {
          const airport = sim.incheonAirport;
          if (!airport) return [];
          return [airport.legacyRunwayDetails, ...(airport.pavement?.children ?? [])
            .filter(child => (child.name ?? '').startsWith('incheon-runway'))];
        };
        clearHandoff();
        if (!request.mapPlan && request.airport === 'jeju'
          && (request.scenario === 'runway' || request.scenario === 'approach')) {
          const spawn = airportSpawnPlan('RKPC', request.scenario, {
            groundClearanceM: sim.gear?.cgGroundHeightM ?? 3.5,
            aircraftId: request.aircraft,
          });
          sim.airportStreamer?.setHome?.('RKPC');
          await waitForStreamedAirport(sim, 'RKPC');
          alignMapSpawnToContact(sim, spawn);
        }
        if (!request.mapPlan && request.airport === 'lukla'
          && ['runway', 'cliff', 'approach'].includes(request.scenario)) {
          sim.airportStreamer?.setHome?.('VNLK');
          await waitForStreamedAirport(sim, 'VNLK');
        }
        if (!request.mapPlan && request.airport === 'incheon'
          && ['runway', 'approach', 'challenge'].includes(request.scenario)) {
          sim.airportStreamer?.setHome?.('RKSI');
          await waitForStreamedAirport(sim, 'RKSI');
          if (sim.airportStreamer?.regionFor?.('RKSI')) registerHandoff('RKSI', incheonRunwayMeshes());
        }
        if (request.mapPlan?.airportCode && request.mapPlan.scenario !== 'cruise') {
          sim.airportStreamer?.setHome?.(request.mapPlan.airportCode);
          await waitForStreamedAirport(sim, request.mapPlan.airportCode);
          if (request.mapPlan.scenario === 'approach') {
            await waitForRegionalTerrain(sim);
          }
          alignMapSpawnToContact(sim, request.mapPlan.spawn);
          if (request.mapPlan.scenario === 'approach') syncSpawnPose(sim);
        }
        const scenarioDescriptor = pinnedAddonScenarioForPoint(sim.pinnedAddonPack, request.mapPlan?.pointId);
        // Recovery installs a deck-relative airborne pose. Scenery around the
        // temporary cruise pose cannot inform its clearance or camera.
        const needsRegionalTerrain = !scenarioDescriptor?.recovery && Boolean(
          regionalCruise(request.scenario)
          || request.mapPlan?.scenario === 'cruise'
          || (request.scenario === 'cruise' && (request.airport === 'patagonia' || request.airport === 'lukla')),
        );
        if (needsRegionalTerrain) {
          await waitForRegionalTerrain(sim);
          alignCruiseSpawnToTerrain(sim, { isMapPlan: Boolean(request.mapPlan) });
        }
        if (scenarioDescriptor) {
          await sim.startAddonScenario?.(scenarioDescriptor);
          sim.pendingAddonScenarioPilot = scenarioDescriptor.recovery ? scenarioDescriptor : null;
        }
        return result;
      },
      async demo(request) {
        sim.stopAddonScenario?.();
        sim.setCustomWorldOrigin?.(null);
        sim.activeMapPlace = null;
        if (request.airport === 'lukla') {
          sim.airportStreamer?.setHome?.('VNLK');
          await waitForStreamedAirport(sim, 'VNLK');
        }
        if (sim.demoDirector.start(null, request.demoProfile) === false) {
          throw new Error('Demo scenario could not start.');
        }
        sim.beginFlightRecording();
      },
      valley(request) {
        sim.stopAddonScenario?.();
        sim.setCustomWorldOrigin?.(null);
        sim.activeMapPlace = null;
        sim.lastPresetType = 'valley';
        return sim.startValleyMission({ pilotKind: request.pilotMode });
      },
    },
    async commit(request) {
      if (sim.pendingAddonScenarioPilot) {
        await sim.startAddonScenarioMission?.(sim.pendingAddonScenarioPilot);
      }
      sim.analytics?.trackFlightStart?.({
        airport: sim.activeAirport, aircraft: sim.currentAircraftId,
        scenario: request.scenario,
        pilotMode: request.scenario === 'valley' ? request.pilotMode : 'human',
        timeOfDay: sim.sky?.timeOfDay,
      });
      saveSimulatorPreferences({ demoProfile: request.demoProfile });
      // Exclusive Pack sorties must not overwrite the user's saved Base selection.
      if (!sim.activePackState) {
        saveFlightSelection(request);
        const rawPlan = sim.lobby?.mapPlan;
        if (request.mapPlan && rawPlan && rawPlan.state !== 'none') {
          const airportSnapshot = rawPlan.airportCode
            ? sim.mapPlaces?.airports?.find(entry => entry.code === rawPlan.airportCode)
            : null;
          saveSavedMapPlan({
            ...rawPlan,
            ...(airportSnapshot ? { airport: airportSnapshot } : {}),
          });
        } else {
          saveSavedMapPlan(null);
        }
      }
      sim.uncleanExitTracker?.markStage(`flying:${sim.activeAirport}:${request.scenario}:${sim.renderQuality ?? 'unknown'}`);

      if (sim.multiplayer?.active && sim.multiplayer.preparing) sim.gameFlow.pause();
    },
  });
}

function resolveLobbyMapPlan(sim) {
  const choice = sim.lobby?.mapPlan;
  if (!choice || choice.state === 'none') return null;
  const catalog = sim.mapPlaces;
  const airport = catalog?.airports?.find(entry => entry.code === choice.airportCode)
    ?? (choice.airport?.code === choice.airportCode ? choice.airport : null);
  const point = mapCruisePoint(choice, catalog);
  const [runwayId, endId] = (choice.runwayKey ?? '').split(':');
  const origin = mapPlanCustomOrigin(choice, catalog, sim.lobby?.airport ?? sim.activeAirport);
  const baseOffset = origin ? [0, 0] : (airport ? projectToLocal(airport.latitude, airport.longitude) : [0, 0]);
  const anchorBase = origin ? [0, 0] : (BASE_OFFSETS[sim.activeAirport] ?? [0, 0]);
  const normalized = applyAirportOverrides(airport);
  let plan = resolveMapFlightPlan({
    state: choice.state,
    airport: normalized,
    runwayId,
    endId,
    point,
    baseOffset,
    anchorBase,
    aircraftId: sim.lobby.aircraft ?? sim.currentAircraftId,
    origin,
  });
  // A saved selection may name a runway hidden by declarative overrides; use
  // the first visible runway rather than silently dropping the map spawn.
  if (!plan && normalized && choice.state !== 'cruise' && (runwayId || endId)) {
    plan = resolveMapFlightPlan({
      state: choice.state,
      airport: normalized,
      point,
      baseOffset,
      anchorBase,
      aircraftId: sim.lobby.aircraft ?? sim.currentAircraftId,
      origin,
    });
  }
  if (!plan) return null;
  return {
    ...plan,
    origin,
    pointId: plan.scenario === 'cruise' ? point?.id ?? null : null,
    placeLabel: mapPlanLabel(choice, catalog),
    placeCode: airport?.code ?? null,
    placeTileId: choice.tileId ?? airport?.tileId ?? null,
  };
}

// Same place wording as the lobby summary ("울산공항 (RKPU)"), in the live language.
function mapStartToast(plan, places = {}) {
  const stateKey = MAP_START_STATE_KEYS[plan.scenario];
  const airport = plan.placeCode ? places?.airports?.find(entry => entry.code === plan.placeCode) : null;
  const place = airport ? airportDisplayName(airport, getLanguage()) : plan.placeLabel;
  return [stateKey && t(stateKey), place].filter(Boolean).join(' — ');
}

async function waitForStreamedAirport(sim, code) {
  const deadline = performance.now() + 6000;
  const streamer = sim.airportStreamer;
  if (!streamer) return;
  // A global search result can share a code with another airport's IATA;
  // its tileId is the only deterministic link to the selected record.
  const tileId = sim.lobby?.mapPlan?.tileId
    ?? sim.mapPlaces?.airports?.find(entry => entry.code === code)?.tileId;
  streamer.holdDestination?.(code);
  try {
    streamer.ensure(code, { tileId });
    streamer.releaseGroundHold?.();
    streamer.ensure(code, { tileId });
    do {
      const status = streamer.statusFor?.(code);
      if (status?.state === 'ready') return;
      streamer.update?.({
        x: sim.position.x,
        z: sim.position.z,
        speedMps: 0,
        onGround: Boolean(sim.telemetry?.onGround),
        onRunway: Boolean(sim.currentAirport?.isOnRunway?.(sim.position.x, sim.position.z)),
        destinationCode: code,
      });
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (performance.now() < deadline);
  } finally {
    streamer.releaseDestinationHold?.();
  }

}
function alignMapSpawnToContact(sim, spawn) {
  if (!spawn?.alignToGround) return;
  if (!sim.position) return;
  const getHeight = sim.currentTerrain?.getHeight;
  if (typeof getHeight !== 'function') return;
  const localGround = getHeight.call(sim.currentTerrain, sim.position.x, sim.position.z);
  if (!Number.isFinite(localGround)) return;
  let spawnGround = localGround;
  if (spawn.state === 'approach' && Number.isFinite(spawn.surfaceX) && Number.isFinite(spawn.surfaceZ)) {
    const thresholdGround = getHeight.call(sim.currentTerrain, spawn.surfaceX, spawn.surfaceZ);
    if (Number.isFinite(thresholdGround)) spawnGround = Math.max(thresholdGround, localGround);
  }
  sim.position.y = spawnGround + spawn.groundClearanceM + (spawn.glideRiseM ?? 0);
  sim.aircraft?.group?.position?.copy?.(sim.position);
  sim.aircraft?.group?.updateMatrixWorld?.(true);
  sim.renderPose?.reset?.(sim.position, sim.quaternion);
}

function syncSpawnPose(sim) {
  sim.applyComputedTrim?.();
  sim.engines?.settleSpool?.();
  sim.refreshTakeoffPerformance?.();
  sim.aircraft?.group?.position?.copy?.(sim.position);
  sim.aircraft?.group?.quaternion?.copy?.(sim.quaternion);
  sim.aircraft?.group?.updateMatrixWorld?.(true);
  sim.renderPose?.reset?.(sim.position, sim.quaternion);
  sim.cameraSystem?.snapToTarget?.(sim.aircraft?.group);
}

const DEFAULT_CRUISE_CLEARANCE_M = 750;
const CRUISE_LOOKAHEAD_DISTANCES_M = [500, 1000];

function sampleCruiseGroundM(sim) {
  const getHeight = sim.currentTerrain?.getHeight;
  if (typeof getHeight !== 'function' || !sim.position) return null;
  const { x, z } = sim.position;
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  let maxGround = getHeight.call(sim.currentTerrain, x, z);
  if (!Number.isFinite(maxGround)) return null;
  const vx = sim.linearVelocity?.x ?? 0;
  const vz = sim.linearVelocity?.z ?? 0;
  const speed = Math.hypot(vx, vz);
  if (speed > 1) {
    const dx = vx / speed;
    const dz = vz / speed;
    const openWorld = sim.currentTerrain?.openWorld;
    for (const distM of CRUISE_LOOKAHEAD_DISTANCES_M) {
      const sx = x + dx * distM;
      const sz = z + dz * distM;
      if (openWorld?.readyAt && !openWorld.readyAt(sx, sz)) continue;
      const h = getHeight.call(sim.currentTerrain, sx, sz);
      if (Number.isFinite(h) && h > maxGround) maxGround = h;
    }
  }
  return maxGround;
}

/**
 * Re-align a cruise spawn once open-world DEM tiles have loaded so high-elevation
 * destinations (e.g. GeoNames places with elevationM: 0 or mountain map clicks)
 * never start underground, while preserving intentionally low authored showcases.
 */
export function alignCruiseSpawnToTerrain(sim, { isMapPlan = false } = {}) {
  const maxGround = sampleCruiseGroundM(sim);
  if (!Number.isFinite(maxGround)) return false;
  const currentY = sim.position.y;
  if (!Number.isFinite(currentY)) return false;
  let targetY = currentY;
  if (isMapPlan) {
    const minAglM = Math.min(200, Math.max(60, currentY * 0.5));
    if (currentY < maxGround + minAglM) {
      targetY = maxGround + DEFAULT_CRUISE_CLEARANCE_M;
    }
  } else {
    const desiredY = maxGround + DEFAULT_CRUISE_CLEARANCE_M;
    if (currentY < desiredY) targetY = desiredY;
  }
  if (Math.abs(targetY - currentY) < 1e-3) return false;
  sim.position.y = targetY;
  syncSpawnPose(sim);
  return true;
}

async function waitForRegionalTerrain(sim) {
  if (!sim.currentTerrain || !sim.position) return;
  const layers = sim.ensureGeographicLayers
    ? await sim.ensureGeographicLayers()
    : await import('../environment/OpenWorldTerrain.js');
  const updateTerrain = layers?.updateOpenWorldTerrain;
  if (typeof updateTerrain !== 'function') return;
  const deadline = performance.now() + 6000;
  do {
    updateTerrain(sim);
    const openWorld = sim.currentTerrain?.openWorld;
    if (!openWorld || openWorld.readyAt?.(sim.position.x, sim.position.z)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (performance.now() < deadline);
}
