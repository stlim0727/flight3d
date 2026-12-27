import * as THREE from 'three';
import { t } from '../i18n/index.js';
import { BridgeFlightScenario } from '../director/BridgeFlightScenario.js';
import { regionalCruise, regionalCruiseSpawn } from '../config/regionalCruises.js';
import { NEON_RIVER } from '../config/neonRiver.js';
import { NEON_WIND } from '../config/neonWind.js';
import { BOEING_737_800, spawnProfileAircraftId } from '../config/aircraftConfigs.js';
import { Atmosphere } from '../physics/Atmosphere.js';
import { solveTrim } from '../physics/TrimSolver.js';
import { rebaseCgVelocity } from '../physics/massKinematics.js';
import { takeoffPerformance } from '../physics/TakeoffPerformance.js';
import { stallSpeedEstimate } from '../physics/stallSpeedEstimate.js';
import { setSimulationWind, WindField } from '../physics/WindField.js';
import { UrbanWindField } from '../physics/UrbanWindField.js';
import { alignSpawnToWind } from './windSpawn.js';
import { airportSpawnPlan } from '../config/airportSpawnPlan.js';
import { OpenWorldRegionSurface } from '../environment/OpenWorldRegionSurface.js';
import { createConfiguredRegionSurface, createRegionAirportFacade } from '../environment/RegionSurfaceFactory.js';
import { CorridorFlightSurface } from '../environment/CorridorFlightSurface.js';
import { REGION_SURFACES } from '../config/regionSurfaces.js';
import { getAirportOverride } from '../config/airportOverrides.js';
import { castFarSunShadow } from '../environment/FarSunShadow.js';
import { RENDER_QUALITY } from '../config/renderQuality.js';
import { APPROACH_DATA } from '../config/approachData.js';
import { WORLD_REGIONS, REGION_EXTENTS } from '../world/UnifiedWorld.js';
import { createWorldAirportFacade } from '../world/WorldAirportFacade.js';
import {
  defaultScenarioForRegion,
  isScenarioAvailable,
  requiredAircraft,
} from '../config/scenarioRegistry.js';
import { CameraSystem } from '../cameras/CameraSystem.js';
import {
  saveSavedAirport,
  saveSavedScenario,
} from '../config/flightSelection.js';
import { setMapAttributionSource } from '../ui/mapAttribution.js';
import { applyMD500SpawnState } from '../physics/md500Spawn.js';
import { FLOW } from '../ui/GameFlowController.js';

export const REGION_STREAM_DISTANCE_M = 65000;
const REGION_STREAM_INTERVAL_MS = 500;
const REGION_STREAM_MOVE_M = 500;

function setPresetFlaps(simulator, index) {
  const limit = (simulator.aero?.flapAngles?.length ?? 1) - 1;
  simulator.aero?.setFlapPosition?.(Math.min(index, Math.max(0, limit)));
}

export function distanceToRegionBoundsM(x, z, offset, extent) {
  if (!offset || !extent) return Infinity;
  const minX = offset[0] + extent.minX;
  const maxX = offset[0] + extent.maxX;
  const minZ = offset[1] + extent.minZ;
  const maxZ = offset[1] + extent.maxZ;
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
  return Math.hypot(dx, dz);
}

// Visual mounting follows the aircraft with hysteresis: scenery appears while
// still well outside its extent, and only unloads after a wider retreat.
const REGION_MOUNT_BASE_MARGIN_M = 25000;
const REGION_MOUNT_SPEED_LEAD_S = 60;
const REGION_MOUNT_MAX_MARGIN_M = 80000;
const REGION_UNMOUNT_EXTRA_MARGIN_M = 30000;

class PresetSpawnerMethods {
  applyTerrainRelativeCruise() {
    const ground = this.getWorldProvider?.()?.getTerrainHeight(this.position.x, this.position.z)
      ?? this.currentTerrain?.getHeight?.(this.position.x, this.position.z);
    if (Number.isFinite(ground)) this.position.y = ground + 750;
  }

  setPreset(type, isDemoInternal = false, pilotPreparation = false) {
    this.freezePhysics = false;
    this.releaseBodyScrape?.();
    const regionCruise = regionalCruise(type);
    if (this.multiplayer?.locked) {
      if (this.multiplayer.room.session.state !== 'flying') return;
      type = this.multiplayer.room.session.config.scenario;
    }
    if (this.pilotArena?.active && !pilotPreparation) this.pilotArena.stop('preset-changed');
    // An arena field must not leak into a different mission or ordinary flight.
    if (this.windField) setSimulationWind(this);
    this.bridgeFlight?.stop();
    if (type === 'shadow' && !this.devRunner?.changingState) {
      return this.devRunner?.start('shadow') ?? false;
    }
    this.devRunner?.stop();
    // Scenario availability depends on the active airport; an unavailable
    // pick (e.g. cliff at coastal) falls back instead of leaving a stale pose.
    if (!isScenarioAvailable(this.activeAirport, type)) type = defaultScenarioForRegion(this.activeAirport);
    this.shadowDemo?.stop();
    this.replayDirector?.stop();
    this.lastPresetType = type;
    const aircraft = requiredAircraft(type);
    if (aircraft && this.currentAircraftId !== aircraft) this.setAircraft(aircraft);
    this.audio?.reset();
    // A new sortie re-arms all six rails and removes bandits, missiles and
    // smoke left by the previous one.
    this.missileCombat?.reset();
    this.missileCombatView?.clear();
    this.cannonCombatView?.clear();
    this.rearmSystem?.reset();
    this.aircraft?.setMissileLoadout?.(this.missileCombat?.loaded);
    this.flightWarnings?.reset();
    this.pilotPhysiology?.reset?.();
    this.pilotPhysiologyFx?.reset?.();
    if (this.telemetry) {
      this.telemetry.pilot = this.pilotPhysiology ? this.pilotPhysiology.getSnapshot() : {
        gZ: 1.0, consciousness: 1.0, responsiveness: 1.0, isGLOC: false,
        blackout: 0, redout: 0, tunnelVision: 0, grayout: 0, blur: 0, glocIncidents: 0, gFatigueSeconds: 0
      };
    }
    this.telemetry.warnings = [];
    if (!isDemoInternal) this.loadAircraftConfig(this.currentAircraftConfig || BOEING_737_800);
    if (!isDemoInternal && this.demoDirector && this.demoDirector.isActive) {
      this.demoDirector.stop();
    }
    if (!isDemoInternal && this.cameraSystem) {
      if (this.cameraSystem.temporaryViewTimer > 0) {
        this.cameraSystem.temporaryViewTimer = 0;
        this.cameraSystem.savedMode = null;
      }
      const inLobby = this.gameFlow?.state === FLOW.LOBBY;
      if (!inLobby && !this.cameraSystem.userModeSelected && typeof this.cameraSystem.setMode === 'function') {
        const startMode = typeof this.cameraSystem.getPreferredStartMode === 'function'
          ? this.cameraSystem.getPreferredStartMode()
          : CameraSystem.MODES.CHASE;
        const isCustom = typeof this.cameraSystem.hasCustomPreferredStartMode === 'function'
          ? this.cameraSystem.hasCustomPreferredStartMode()
          : false;
        this.cameraSystem.setMode(startMode, isCustom || startMode !== CameraSystem.MODES.CHASE);
      } else if (inLobby && !this.cameraSystem.userModeSelected && typeof this.cameraSystem.setMode === 'function') {
        this.cameraSystem.setMode(CameraSystem.MODES.CHASE, false);
      }
      if (typeof this.cameraSystem.resetLook === 'function') {
        this.cameraSystem.resetLook();
      }
      this.cameraSystem.userLookOverridden = false;
    }

    if (this.tireSmokeSystem) {
      this.tireSmokeSystem.clear();
    }
    this.lastOnGround = (type === 'runway');
    this.lastGearTarget = this.gear.isFixed ? true : (type !== 'cruise');
    this.airborneTime = (type === 'runway') ? 0.0 : 15.0;
    this.hasTouchedDownThisFlight = false;
    this.gear.resetContacts();
    this.autopilot.reset();
    this.cduCanvas?.reset?.();
    this.ndCanvas?.reset?.();
    // A preset reset redoes the aircraft with clean wings: the separation
    // state must not leak across the reset into the new flight.
    this.aero.separation = 0.0;
    this.landingIncident = false;
    this.landingStopped = false;
    this.waterDitching?.reset();
    this.waterDitchingNoticed = false;
    this.waterSinkingNoticed = false;
    this.waterSubmergedNoticed = false;
    this.bodyContactStarted = false;
    this.bodyContactNotices = new Set();
    this.excursionAnnounced = false;
    this.slideEmitClock = 0;
    this.landingRestTime = 0;

    // Cached aircraft and effects can outlive the global crash flag.
    this.clearCrashState();

    const groundClearance = this.gear?.cgGroundHeightM ?? 3.5;

    if (type === 'bridge') {
      // South of the city, trimmed 10 m above the canal, flying north along it.
      this.bridgeFlight ??= new BridgeFlightScenario(this);
      this.bridgeFlight.start();
      this.position.set(...NEON_RIVER.spawn);
      this.linearVelocity.set(0, 0, -NEON_RIVER.speedMs);
      this.angularVelocity.set(0, 0, 0);
      this.quaternion.identity();
      this.controls.throttle = 0.5;
      this.engines.setThrottle(0.5);
      this.engines.setReverser(false, false);
      this.gear.setGearTarget(true);
      this.gear.gearState = 1;
      setPresetFlaps(this, 0);
      this.aero.spoilers = 0;
    } else if (this.activeAirport === 'neon') {
      const isC172 = this.currentAircraftId === 'C172';
      const isGa = spawnProfileAircraftId(this.currentAircraftId) === 'C172';
      const c172Clearance = this.gear?.cgGroundHeightM ?? 1.4;
      const clearance = isC172 ? c172Clearance : groundClearance;

      if (type === 'runway') {
        // Lined up on the glowing Neon Highway / Runway (heading 090° East towards skyline & setting retro sun)
        this.position.set(-1800, clearance, 0);
        this.linearVelocity.set(0, 0, 0);
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromEuler(new THREE.Euler(0, -Math.PI * 0.5, 0, 'YXZ'));

        this.controls.throttle = 0.0;
        this.engines.setThrottle(0.0);
        this.engines.setReverser(false, true);
        this.gear.setGearTarget(true);
        this.gear.gearState = 1.0;
        setPresetFlaps(this, isGa ? 1 : 2);
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = isGa ? 1.2 : 1.8;
        this.controls.pitchTrim = this.aero.pitchTrim;

        this.showToast(() => t('preset.neon.runway'));
      } else if (type === 'approach') {
        // Urban Canyon Slalom: 110m altitude, right between the 350m glowing skyscrapers!
        const speedMs = isGa ? 46.0 : 70.0;
        this.position.set(200, 110, 0);
        this.linearVelocity.set(speedMs, 0, 0);
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromEuler(new THREE.Euler(0, -Math.PI * 0.5, 0, 'YXZ'));

        this.controls.throttle = 0.62;
        this.engines.setThrottle(0.62);
        this.engines.setReverser(false, true);
        this.gear.setGearTarget(true);
        this.gear.gearState = this.gear.isFixed ? 1.0 : 0.0;
        setPresetFlaps(this, 0);
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = isGa ? 0.8 : 1.4;
        this.controls.pitchTrim = this.aero.pitchTrim;

        this.showToast(() => t('preset.neon.canyon'));
      } else if (type === 'cruise') {
        const speedMs = isGa ? 52.0 : 120.0;
        this.position.set(-600, 760, -800);
        const headingRad = THREE.MathUtils.degToRad(110);
        this.linearVelocity.set(speedMs * Math.sin(headingRad), 0, -speedMs * Math.cos(headingRad));
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromEuler(new THREE.Euler(0, -headingRad, 0, 'YXZ'));

        this.controls.throttle = 0.65;
        this.engines.setThrottle(0.65);
        this.engines.setReverser(false, true);
        this.gear.setGearTarget(false);
        this.gear.gearState = this.gear.isFixed ? 1.0 : 0.0;
        setPresetFlaps(this, 0);
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = isGa ? 0.9 : 1.2;
        this.controls.pitchTrim = this.aero.pitchTrim;

        this.showToast(() => t('preset.neon.cruise'));
      }
    } else if (regionCruise) {
      this.currentAirport?.resetTraffic?.();
      const spawn = regionalCruiseSpawn(regionCruise, this.currentAircraftId);
      this.position.set(spawn.x, spawn.y, spawn.z);
      this.linearVelocity.set(spawn.vx, spawn.vy, spawn.vz);
      this.angularVelocity.set(0, 0, 0);
      this.quaternion.setFromEuler(new THREE.Euler(0, spawn.yaw, 0, 'YXZ'));
      this.controls.throttle = 0.5;
      this.engines.setThrottle(this.controls.throttle);
      this.engines.setReverser(false, true);
      this.gear.setGearTarget(false);
      this.gear.gearState = this.gear.isFixed ? 1 : 0;
      setPresetFlaps(this, 0);
      this.aero.spoilers = 0;
      this.showToast(() => t(`regional.cruise.${type}`));
    } else if (this.activeAirport === 'incheon') {
      this.currentAirport?.resetTraffic?.();
      const spawn = airportSpawnPlan('RKSI', type, {
        groundClearanceM: groundClearance,
        aircraftId: this.currentAircraftId,
      });
      this.position.set(spawn.x, spawn.y, spawn.z);
      this.linearVelocity.set(spawn.vx, spawn.vy, spawn.vz);
      this.angularVelocity.set(0, 0, 0);
      const pitchAttitude = THREE.MathUtils.degToRad(spawn.pitchDeg ?? 0);
      this.quaternion.setFromEuler(new THREE.Euler(pitchAttitude, spawn.yaw, 0, 'YXZ'));
      const airborne = type !== 'runway';
      const cruise = type === 'cruise';
      this.controls.throttle = type === 'challenge' ? .35 : airborne ? .5 : 0;
      this.engines.setThrottle(this.controls.throttle);
      this.engines.setReverser(false, true);
      this.gear.setGearTarget(!cruise);
      this.gear.gearState = this.gear.isFixed || !cruise ? 1 : 0;
      setPresetFlaps(this, type === 'approach' ? 5 : (type === 'challenge' || type === 'runway') ? 2 : 0);
      this.aero.spoilers = 0;
      this.controls.pitchTrim = this.aero.pitchTrim = type === 'challenge' ? 1.4 : 1.6;
      if (type === 'challenge') {
        const headingDeg = APPROACH_DATA.incheon?.headingDeg ?? 144.68;
        setSimulationWind(this, new WindField({ profile: 'incheon-crosswind-v1', runwayHeadingDeg: headingDeg, seed: 15, crosswindSign: 1 }));
      }
      const label = { runway: 'incheon.runway', approach: 'incheon.approach', cruise: 'incheon.cruise', challenge: 'incheon.challenge' }[type];
      this.showToast(() => t(label));
    } else if (this.activeAirport === 'jeju') {
      const spawn = airportSpawnPlan('RKPC', type, {
        groundClearanceM: groundClearance,
        aircraftId: this.currentAircraftId,
      });
      this.position.set(spawn.x, spawn.y, spawn.z);
      this.linearVelocity.set(spawn.vx, spawn.vy, spawn.vz);
      this.angularVelocity.set(0, 0, 0);
      const isChallenge = type === 'challenge';
      const pitchAttitude = type === 'approach' ? 0.04 : isChallenge ? 0.02 : 0;
      this.quaternion.setFromEuler(new THREE.Euler(pitchAttitude, spawn.yaw, 0, 'YXZ'));
      const airborne = type !== 'runway';
      if (isChallenge) {
        // Dual engine failure emergency glide towards Chuja Island / ocean
        this.engines.setEngineFailure(0, true);
        this.engines.setEngineFailure(1, true);
        this.controls.throttle = 0;
        this.engines.setThrottle(0);
        this.engines.setReverser(false, true);
        this.gear.setGearTarget(false);
        this.gear.gearState = 0;
        setPresetFlaps(this, 0);
        this.aero.spoilers = 0;
        this.controls.pitchTrim = this.aero.pitchTrim = 1.4;
      } else {
        this.engines.setEngineFailure(0, false);
        this.engines.setEngineFailure(1, false);
        this.controls.throttle = airborne ? 0.5 : 0;
        this.engines.setThrottle(this.controls.throttle);
        this.engines.setReverser(false, true);
        this.gear.setGearTarget(type !== 'cruise');
        this.gear.gearState = this.gear.isFixed || type !== 'cruise' ? 1 : 0;
        setPresetFlaps(this, type === 'approach' ? 5 : type === 'runway' ? 2 : 0);
        this.aero.spoilers = 0;
        this.controls.pitchTrim = this.aero.pitchTrim = 1.6;
      }
      const label = { runway: 'jeju.runway', approach: 'jeju.approach', cruise: 'jeju.cruise', challenge: 'jeju.challenge' }[type];
      if (label) this.showToast(() => t(label));
    } else if (this.activeAirport === 'lukla') {
      const isF16 = this.currentAircraftId === 'F16';
      const isC172 = this.currentAircraftId === 'C172';
      const spawn = airportSpawnPlan('VNLK', type, {
        groundClearanceM: groundClearance,
        aircraftId: this.currentAircraftId,
      });
      const poseEuler = new THREE.Euler(
        THREE.MathUtils.degToRad(spawn.pitchDeg ?? 0),
        spawn.yaw,
        0,
        'YXZ',
      );
      const luklaTrim = isF16 ? 0.3 : isC172 ? 0.8 : 1.9;

      if (type === 'runway') {
        // Lukla takeoffs line up at the upper Runway 24 threshold and
        // accelerate downhill toward the cliff on heading 238°; Runway 06 is the
        // landing-only direction. Same spawn as the 'cliff' preset: the 5m lateral
        // offset keeps the wide wing clear of the raised apron.
        // Spawned with clearance in front of the retaining wall so chase cameras
        // remain completely clear of the upper stone barrier.
        this.position.set(spawn.x, spawn.y, spawn.z);
        this.linearVelocity.set(spawn.vx, spawn.vy, spawn.vz);
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromEuler(poseEuler);

        this.controls.throttle = 0.0;
        this.engines.setThrottle(0.0);
        this.engines.setReverser(false, true);
        this.gear.setGearTarget(true);
        this.gear.gearState = 1.0;
        setPresetFlaps(this, isC172 ? 1 : 2); // Flaps 5 (or 10 for C172)
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = luklaTrim;
        this.controls.pitchTrim = luklaTrim;

        this.showToast(() => t('preset.lukla.runway.24.takeoff.roll'));
      } else if (type === 'approach') {
        // Final Approach 2.0 NM out in Dudh Kosi Canyon (Alt 3,070m / 10,070ft)
        // Distance to threshold 06 (s = -263.5m) is 3,536.5m
        // Elevation drop to threshold (2,805m): 265m -> slope = 4.28°
        // At 69.4 m/s (135 kts), required sink rate is -5.20 m/s (-1,025 FPM)
        this.position.set(spawn.x, spawn.y, spawn.z);
        this.linearVelocity.set(spawn.vx, spawn.vy, spawn.vz);
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromEuler(poseEuler);

        this.controls.throttle = 0.56;
        this.engines.setThrottle(0.56);
        this.gear.setGearTarget(true);
        this.gear.gearState = 1.0;
        setPresetFlaps(this, 5); // Flaps 30 for short runway landing
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = 2.2;

        this.showToast(() => t('preset.lukla.canyon.landing.challenge.10.070'));
      } else if (type === 'cliff') {
        // Lukla Runway 24 Downhill Cliff Dive Takeoff!
        // Start near the upper threshold with wheel clearance; a 5m lateral
        // offset keeps the wide wing clear of the raised apron.
        this.position.set(spawn.x, spawn.y, spawn.z);
        this.linearVelocity.set(spawn.vx, spawn.vy, spawn.vz);
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromEuler(poseEuler);

        this.controls.throttle = 1.0; // TOGA 100%
        this.engines.setThrottle(1.0);
        this.engines.setReverser(false, true);
        this.gear.setGearTarget(true);
        this.gear.gearState = 1.0;
        setPresetFlaps(this, isC172 ? 1 : isF16 ? 1 : 3); // Flaps 15 for B738, Flaps 1 for F16/C172
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = luklaTrim;
        this.controls.pitchTrim = luklaTrim;

        this.showToast(() => t('preset.lukla.runway.24.downhill.takeoff.11'));
      } else if (type === 'cruise') {
        // Scenic Himalayan Valley cruise at a terrain-relative height.
        this.position.set(spawn.x, spawn.y, spawn.z);
        this.linearVelocity.set(spawn.vx, spawn.vy, spawn.vz);
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromEuler(poseEuler);

        this.controls.throttle = 0.65;
        this.engines.setThrottle(0.65);
        this.gear.setGearTarget(false);
        this.gear.gearState = this.gear.isFixed ? 1.0 : 0.0;
        setPresetFlaps(this, 0);
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = 0.9;

        this.showToast(() => t('preset.himalayan.cruise.13.000.ft'));
      }
    } else if (this.activeAirport === 'patagonia') {
      // Mountain-context cruise near Fitz Roy (49.271278 S, 73.043222 W).
      // Heights come directly from the measured DEM; no grading is applied.
      const headingRad = THREE.MathUtils.degToRad(215);
      const speedMs = spawnProfileAircraftId(this.currentAircraftId) === 'C172' ? 48 : 96;
      const startX = 0, startZ = 1600;
      const ground = this.getWorldProvider?.()?.getTerrainHeight(startX, startZ)
        ?? this.currentTerrain?.getHeight?.(startX, startZ)
        ?? 2492;
      this.position.set(startX, ground + 500, startZ);
      this.linearVelocity.set(speedMs * Math.sin(headingRad), 0, -speedMs * Math.cos(headingRad));
      this.angularVelocity.set(0, 0, 0);
      this.quaternion.setFromEuler(new THREE.Euler(0, -headingRad, 0, 'YXZ'));
      this.controls.throttle = 0.65;
      this.engines.setThrottle(0.65);
      this.engines.setReverser(false, true);
      this.gear.setGearTarget(false);
      this.gear.gearState = this.gear.isFixed ? 1.0 : 0.0;
      setPresetFlaps(this, 0);
      this.aero.spoilers = 0;
      this.aero.pitchTrim = 0.9;
      this.controls.pitchTrim = this.aero.pitchTrim;
      this.showToast(() => t('patagonia.fitz.roy'));
    } else if (this.activeAirport === 'valley' || type === 'valley') {
      const ground = this.getWorldProvider?.()?.getTerrainHeight(0, 0)
        ?? this.currentTerrain?.getHeight?.(0, 0)
        ?? 2100;
      const safeAltitude = Math.max(ground + 100, 2200);
      this.position.set(0, safeAltitude, 0);
      this.linearVelocity.set(0, 0, 0);
      this.angularVelocity.set(0, 0, 0);
      this.quaternion.identity();
      this.controls.throttle = 0;
      this.engines.setThrottle(0);
      this.engines.setReverser(false, false);
      this.gear.setGearTarget(false);
      this.gear.gearState = 0;
      setPresetFlaps(this, 0);
      this.aero.spoilers = 0.0;
      this.showToast(() => t('valley.slalom.title'));
    } else {
      // Coastal International Airport Presets
      if (type === 'runway') {
        // Aligned on Runway 09L Threshold (Heading 090° East)
        this.position.set(-1350, 12.0 + groundClearance, 0);
        this.linearVelocity.set(0, 0, 0);
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI * 0.5); // Face East (+X)

        this.controls.throttle = 0.0;
        this.engines.setThrottle(0.0);
        this.engines.setReverser(false, true);
        this.gear.setGearTarget(true);
        this.gear.gearState = 1.0;
        setPresetFlaps(this, 2); // Flaps 5 for takeoff
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = 1.6; // Takeoff trim

        this.showToast(() => t('preset.coastal.runway'));
      } else if (type === 'approach') {
        // Final Approach 3 NM out on 3° glideslope (5.5 km west: x = -6500m, alt = 320m / 1050ft)
        this.position.set(-6500, 310, 0);
        // Speed 145 knots (74.5 m/s) heading East (+X), descending at -3.9 m/s (-770 fpm)
        this.linearVelocity.set(74.5, -3.9, 0);
        this.angularVelocity.set(0, 0, 0);

        // Pitch slightly nose-up (2.5°) with 3° descent path
        const euler = new THREE.Euler(THREE.MathUtils.degToRad(2.5), -Math.PI * 0.5, 0, 'YXZ');
        this.quaternion.setFromEuler(euler);

        this.controls.throttle = 0.52; // Approach thrust
        this.engines.setThrottle(0.52);
        this.gear.setGearTarget(true);
        this.gear.gearState = 1.0;
        setPresetFlaps(this, 5); // Flaps 30 for landing
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = 2.1;

        this.showToast(() => t('preset.coastal.approach'));
      } else if (type === 'cruise') {
        // Scenic coastal cruise over bay and ships; speed 210 knots (108 m/s);
        // C172 flies the same track at 48 m/s (~90 KIAS), below its 163 KIAS Vne (#599).
        this.position.set(-600, 750, 3200);
        this.linearVelocity.set(96, 0, -49); // Aligned with heading 153° (yaw -0.35pi)
        if (spawnProfileAircraftId(this.currentAircraftId) === 'C172') this.linearVelocity.setLength(48);
        this.angularVelocity.set(0, 0, 0);
        this.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI * 0.35);

        this.controls.throttle = 0.65;
        this.engines.setThrottle(0.65);
        this.gear.setGearTarget(false);
        this.gear.gearState = this.gear.isFixed ? 1.0 : 0.0;
        setPresetFlaps(this, 0); // Clean
        this.aero.spoilers = 0.0;
        this.aero.pitchTrim = 0.9;

        this.showToast(() => t('preset.coastal.cruise'));
      }
    }

    if (type === 'cruise' || regionCruise) this.applyTerrainRelativeCruise();

    // A fresh segment restores its configured tanks/payload and clears failures.
    // Lukla's 43 t loading contains 1587 kg of fuel, not a full 14200 kg tank set.
    this.engines.refuel(this.aero);
    this.aero.massProperties.setConfiguration(this.gear.gearState, this.aero.currentFlapAngle / (this.aero.flapAngles.at(-1) || 1));
    this.aero.syncMassProperties();
    this.actualTakeoffMassKg = null;
    this.takeoff = null;
    this.stallSpeedKnots = undefined;
    this._hasGroundContact = false;
    this.engines.failed.fill(false);
    this.engines.contactDamage.fill(0);

    if (type === 'approach' || type === 'cruise' || regionCruise || type === 'bridge') {
      // A preset declares a settled state, not a set of control inputs, so the
      // state variables have to be where the declared configuration puts them:
      // the wing at the commanded flap angle, the fans at the commanded N1, the
      // stick centered. Each ramps otherwise (τ = 2.5 s flaps, ~3 s spool,
      // rate-limited surfaces), and whatever the previous segment left behind is
      // not part of the declared state: 1.4° of carried-over elevator costs the
      // B738 approach spawn 0.11 qSc of pitch moment, which flies it off the
      // equilibrium installed below.
      this.aero.currentFlapAngle = this.aero.flapAngles[this.aero.flapsIndex];
      this.controls.elevator = this.controls.aileron = this.controls.rudder = 0;
      this.aero.massProperties.setConfiguration(this.gear.gearState, this.aero.currentFlapAngle / (this.aero.flapAngles.at(-1) || 1));
      this.aero.syncMassProperties();
      this.applyComputedTrim();
      this.engines.settleSpool();
    } else if (type === 'challenge') {
      this.aero.currentFlapAngle = this.aero.flapAngles[this.aero.flapsIndex];
      this.controls.elevator = this.controls.aileron = this.controls.rudder = 0;
      this.aero.massProperties.setConfiguration(this.gear.gearState, this.aero.currentFlapAngle / (this.aero.flapAngles.at(-1) || 1));
      this.aero.syncMassProperties();
      if (this.activeAirport === 'jeju') {
        this.engines.setEngineFailure(0, true);
        this.engines.setEngineFailure(1, true);
        this.controls.throttle = 0;
        this.engines.setThrottle(0);
      }
      this.engines.settleSpool();
    }

    this.controls.clearVirtualInputs();
    // Runway presets spawn stationary at throttle=0; engage the parking brake so
    // the aircraft holds still without the user having to hold the brake key.
    // Any other preset (approach/cruise/bridge) spawns moving, so brakes off.
    // FlightControls auto-releases the parking brake when throttle exceeds 25%.
    const isGroundSpawn = this.controls.throttle === 0.0 &&
      this.linearVelocity.lengthSq() < 0.01;
    this.controls.setParkingBrake?.(isGroundSpawn);
    if (!isGroundSpawn) {
      this.controls.brakes = 0.0;
      this.gear.setBrakes(0.0);
    }
    this.physicsAccumulator = 0;

    // Install the regional default after aircraft reload, bridge setup and trim.
    // Explicit missions own their wind; multiplayer retains its calm contract.
    if (this.activeAirport === 'neon' && !pilotPreparation && !this.multiplayer?.active) {
      const field = new UrbanWindField(NEON_WIND);
      setSimulationWind(this, field);
      if (!isGroundSpawn) {
        // The presets author still-air spawns. Keep the track and airspeed in the local
        // mean wind and point the nose along the relative wind, so the trim stays valid.
        const spawn = alignSpawnToWind(this.linearVelocity, field.meanAt(this.position));
        this.linearVelocity.x = spawn.x;
        this.linearVelocity.z = spawn.z;
        this.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spawn.yaw));
      }
    }

    if (this.currentAircraftId === 'MD500' && this.helicopterPhysics) {
      const groundHeightAt = (x, z) =>
        this.ensureGroundSurfaceQueries?.()?.getGroundHeight?.(x, z)
        ?? this.getWorldProvider?.()?.getTerrainHeight(x, z)
        ?? this.currentTerrain?.getHeight?.(x, z)
        ?? 0;
      applyMD500SpawnState(this, groundHeightAt, { isGroundHint: isGroundSpawn });
    }

    this.multiplayer?.respawn();
    this.renderPose.reset(this.position, this.quaternion);
    this.aircraft.group.position.copy(this.position);
    this.aircraft.group.quaternion.copy(this.quaternion);
    this.aircraft.group.updateMatrixWorld(true);
    this.cameraSystem.snapToTarget(this.aircraft.group);
    if (!isDemoInternal && this.gameFlow?.state === 'flight') this.beginFlightRecording?.();
    // setPreset rebinds the pair to the spawn region; keep the composite world
    // authoritative after any preset, scenario start or reset.
    this.syncUnifiedWorld(this.activeAirport);
  }

  // One shared educational performance snapshot for CDU, PFD and loading UI.
  refreshTakeoffPerformance() {
    this.stallSpeedKnots = stallSpeedEstimate(this.aero, this.gear.gearState);
    this.takeoff = takeoffPerformance(this.aero, this.engines, {
      altitudeMeters: this.position.y, flapsIndex: this.aero.flapsIndex,
      flapAngle: this.aero.currentFlapAngle,
    });
    if (this.telemetry) this.telemetry.takeoff = this.takeoff;
    return this.takeoff;
  }

  applyLoading(loading) {
    if (this.isCrashed || !this.telemetry.onGround || this.linearVelocity.length() > 0.5) {
      throw new Error('Loading changes require a stopped aircraft on the ground.');
    }
    this._cgBefore.copy(this.aero.cg);
    this.aero.massProperties.setLoading(loading); // validates before any mutation
    this.aero.syncMassProperties();
    rebaseCgVelocity(this.linearVelocity, this.angularVelocity, this.quaternion, this._cgBefore, this.aero.cg);
    this.refreshTakeoffPerformance();
    Object.assign(this.telemetry, { massKg: this.aero.mass,
      massRevision: this.aero.massProperties.revision,
      zeroFuelMassKg: this.aero.massProperties.zeroFuelMassKg,
      fuelKg: this.engines.fuelKg, cgBody: { ...this.aero.cg } });
    this.telemetry.stallSpeedKnots = this.stallSpeedKnots;
    this.updateFlightDisplays(true);
    if (this.autopilot.master) this.autopilot.refreshTrim(this.readAutopilotState());
    return this.takeoff;
  }

  /** Install a pure map-flight spawn plan after setPreset configured the aircraft. */
  applyMapSpawn(spawn, state) {
    if (!spawn || ![spawn.x, spawn.y, spawn.z, spawn.yaw].every(Number.isFinite)) return false;
    this.position.set(spawn.x, spawn.y, spawn.z);
    this.linearVelocity.set(spawn.vx ?? 0, spawn.vy ?? 0, spawn.vz ?? 0);
    this.angularVelocity.set(0, 0, 0);
    this.quaternion.setFromEuler(new THREE.Euler(0, spawn.yaw, 0, 'YXZ'));
    this._hasGroundContact = state === 'runway';
    if (this.telemetry) this.telemetry.onGround = state === 'runway';
    this.gear.setGearTarget(state !== 'cruise');
    this.gear.gearState = state === 'cruise' && !this.gear.isFixed ? 0 : 1;
    setPresetFlaps(this, state === 'approach' ? 5 : state === 'runway' ? 2 : 0);
    this.aero.spoilers = 0;
    this.controls.throttle = state === 'cruise' ? 0.5 : state === 'runway' ? 0 : this.controls.throttle;
    this.engines.setThrottle(this.controls.throttle);
    this.engines.setReverser(false, true);
    if (state === 'runway') this.controls.setParkingBrake?.(true);
    else this.controls.setParkingBrake?.(false);
    if (state !== 'runway') {
      this.aero.currentFlapAngle = this.aero.flapAngles[this.aero.flapsIndex];
      this.controls.elevator = this.controls.aileron = this.controls.rudder = 0;
      this.aero.massProperties.setConfiguration(
        this.gear.gearState,
        this.aero.currentFlapAngle / (this.aero.flapAngles.at(-1) || 1),
      );
      this.aero.syncMassProperties();

    }
    this.applyComputedTrim();
    if (state !== 'runway') this.engines.settleSpool();
    this.refreshTakeoffPerformance();
    if (this.currentAircraftId === 'MD500' && this.helicopterPhysics) {
      const groundHeightAt = (x, z) =>
        this.ensureGroundSurfaceQueries?.()?.getGroundHeight?.(x, z)
        ?? this.getWorldProvider?.()?.getTerrainHeight(x, z)
        ?? this.currentTerrain?.getHeight?.(x, z)
        ?? 0;
      applyMD500SpawnState(this, groundHeightAt, { isGroundHint: state === 'runway' });
    }
    this.aircraft.group.position.copy(this.position);
    this.aircraft.group.quaternion.copy(this.quaternion);
    this.aircraft.group.updateMatrixWorld(true);
    this.renderPose.reset(this.position, this.quaternion);
    this.cameraSystem?.snapToTarget(this.aircraft.group);
    return true;
  }

  applyComputedTrim() {
    const tas = this.linearVelocity.length();
    if (tas < 20) return;
    const altitudeMeters = Math.max(0, this.position.y);
    const atmos = Atmosphere.getConditions(altitudeMeters);
    const gammaRad = Math.asin(THREE.MathUtils.clamp(this.linearVelocity.y / tas, -1, 1));
    const solution = solveTrim(this.aero, this.engines, {
      iasKnots: Atmosphere.msToKnots(Atmosphere.tasToIas(tas, atmos.densityRatio)),
      altitudeMeters,
      flightPathAngleDeg: THREE.MathUtils.radToDeg(gammaRad),
      flapsIndex: this.aero.flapsIndex,
      gearState: this.gear.gearState,
      spoilers: this.aero.spoilers,
    });
    if (!solution.feasible || (!solution.handsOffFeasible && solution.reason !== 'idle')) return;
    this.controls.throttle = solution.throttle;
    this.engines.setThrottle(solution.throttle);
    this.controls.pitchTrim = solution.handsOffTrimDeg;
    this.aero.pitchTrim = solution.handsOffTrimDeg;
    // Pitch attitude = alpha + gamma; keep the preset's heading and roll.
    const euler = new THREE.Euler().setFromQuaternion(this.quaternion, 'YXZ');
    euler.x = THREE.MathUtils.degToRad(solution.alphaDeg) + gammaRad;
    this.quaternion.setFromEuler(euler);
  }

  /**
   * Mount every loaded real-world region into one persistent world. The lobby
   * airport only chooses the spawn anchor: the other regions stay in the scene
   * with their own contact surfaces, so an aircraft can depart one and land at
   * another without a scene rebuild.
   */
  syncUnifiedWorld(id) {
    const world = this.world;
    if (!world || !WORLD_REGIONS.includes(id)) return false;
    const previousAnchor = world.anchor;
    const previousTerrain = world.anchorTerrain;
    const previousOpenWorld = previousTerrain?.openWorld;
    const previousBuildings = previousTerrain?.geographicBuildingLayer;
    world.setAnchor(id);
    if (this.incheonAirport) world.register('incheon', {
      terrain: this.incheonSurface ?? this.incheonAirport.terrain,
      airport: this.incheonAirportFacade ?? this.incheonAirport,
      group: this.incheonAirport.group,
      mesh: (this.incheonSurface ?? this.incheonAirport.terrain).mesh,
      extent: REGION_EXTENTS.incheon,
    });
    if (this.jejuSurface) world.register('jeju', {
      terrain: this.jejuSurface,
      airport: this.jejuAirportFacade,
      group: null,
      mesh: this.jejuSurface.mesh,
      extent: REGION_EXTENTS.jeju,
    });
    if (this.luklaTerrain) world.register('lukla', {
      terrain: this.luklaTerrain,
      airport: this.luklaTerrain,
      group: null,
      mesh: this.luklaTerrain.mesh,
      extent: REGION_EXTENTS.lukla,
    });
    if (this.terrain && this.airport) world.register('coastal', {
      terrain: this.terrain,
      airport: this.airport,
      group: this.airport.group,
      mesh: this.terrain.mesh,
      extent: REGION_EXTENTS.coastal,
    });
    if (this.neonCity) world.register('neon', {
      terrain: this.neonCity.terrain,
      airport: this.neonCity.airport,
      group: this.neonCity.group,
      mesh: this.neonCity.group,
      extent: REGION_EXTENTS.neon,
    });
    this.neonCity?.setSkyVisible?.(!world.customOrigin && (id === 'neon' || this.requiredMountedRegions().has('neon')));
    if (this.persistentValley) {
      const valley = this.persistentValley;
      world.register('valley', {
        terrain: valley,
        airport: null,
        group: valley.group,
        // The coarse mesh is a child of the group; moving it separately would
        // apply the world offset twice.
        extent: {
          minX: valley.centerX - valley.widthX / 2,
          maxX: valley.centerX + valley.widthX / 2,
          minZ: valley.centerZ - valley.lengthZ / 2,
          maxZ: valley.centerZ + valley.lengthZ / 2,
        },
      });
    }
    if (this.patagoniaSurface) world.register('patagonia', {
      terrain: this.patagoniaSurface,
      airport: null,
      group: null,
      mesh: this.patagoniaSurface.mesh,
      extent: REGION_EXTENTS.patagonia,
    });
    world.syncMeshes();
    // Coastal foliage and ships are separate scene groups; keep them aligned
    // with the coastal terrain group when the world anchor moves.
    const coastalOffset = world.offsets.get('coastal');
    if (coastalOffset) {
      const [coastalX, coastalZ] = coastalOffset;
      this.foliage?.group?.position.set(coastalX, 0, coastalZ);
      this.ships?.group?.position.set(coastalX, 0, coastalZ);
    }
    // updateRegionMounting() owns foliage/ships visibility with the coastal region.
    if (previousAnchor !== id) {
      previousOpenWorld?.dispose?.();
      previousBuildings?.dispose?.();
      if (previousTerrain) {
        previousTerrain.openWorld = null;
        previousTerrain.geographicBuildingLayer = null;
        previousTerrain.geographicRoadLayer = null;
        previousTerrain.geographicGreenLayer = null;
      }
      this.geographicRoadLayer?.dispose?.();
      this.geographicGreenLayer?.dispose?.();
      this.openWorldSurface = null;
      this.geographicBuildingLayer = null;
      this.geographicRoadLayer = null;
      this.geographicGreenLayer = null;
    }
    // Oceans lie between the unified regions; Neon has its own -14 m water
    // surface and Valley mission hides the shared ocean, so leave those alone.
    if (this.water && id !== 'neon' && id !== 'valley') this.water.mesh.visible = true;

    this.currentTerrain = world;
    const mountingChanged = this.updateRegionMounting();
    const spawnAirport = world.customOrigin ? null : this.spawnAirportFor(id);
    const facade = mountingChanged ? this.currentAirport : createWorldAirportFacade(world, spawnAirport);
    this.currentAirport = facade;
    if (this.collisionDetector) this.collisionDetector.airport = facade;
    return true;
  }

  /** Set or clear a local WGS84 tangent-plane origin for distant global map flights. */
  setCustomWorldOrigin(origin) {
    if (!this.world?.setCustomOrigin) return false;
    const changed = this.world.setCustomOrigin(origin, this.scene);
    if (changed) {
      this.openWorldSurface = null;
      this.geographicBuildingLayer?.dispose?.();
      this.geographicBuildingLayer = null;
      this.geographicRoadLayer?.dispose?.();
      this.geographicRoadLayer = null;
      this.geographicGreenLayer?.dispose?.();
      this.geographicGreenLayer = null;
      this.geographicLandmarkLayer?.dispose?.();
      this.geographicLandmarkLayer = null;
      this.airportStreamer?.resetForOriginChange?.();
      this.ndCanvas?.setAirport?.(this.world.customOrigin ? 'custom' : this.activeAirport);
      if (this.collisionDetector && this.currentTerrain === this.world) {
        this.collisionDetector.setEnvironment(
          this.world,
          this.currentAirport,
          this.worldObstacles(),
          this.world.customOrigin ? null : this.ships,
          !this.world.customOrigin && this.activeAirport === 'coastal' ? this.water : null,
        );
      }
    }
    return changed;
  }

  spawnAirportFor(id) {
    return id === 'incheon' ? (this.incheonAirportFacade ?? this.incheonAirport)
      : id === 'jeju' ? this.jejuAirportFacade
      : id === 'lukla' ? (this.airportStreamer?.regionFor?.('VNLK')?.airport ?? null)
      : id === 'neon' ? this.neonCity?.airport
      : id === 'valley' ? null
      : this.airport;
  }

  /** Regions that must stay mounted regardless of distance to the aircraft. */
  requiredMountedRegions() {
    const world = this.world;
    if (world.customOrigin) return new Set();
    const required = new Set([world.anchor]);
    const x = this.position?.x ?? 0;
    const z = this.position?.z ?? 0;
    const under = world.regionAt(x, z);
    if (under && WORLD_REGIONS.includes(under.id)) required.add(under.id);
    if (this.telemetry?.onGround && WORLD_REGIONS.includes(this.activeAirport)) {
      required.add(this.activeAirport);
    }
    return required;
  }

  /** Mount/unmount visuals with separate approach and retreat distances. */
  /** Restore legacy runway meshes whenever their common region unmounts. */
  syncLegacyRunwayHandoff() {
    const rksiMounted = Boolean(this.airportStreamer?.regionFor?.('RKSI'));
    if (this.incheonAirport) {
      if (this.incheonAirport.legacyRunwayDetails) {
        this.incheonAirport.legacyRunwayDetails.visible = !rksiMounted;
      }
      for (const child of this.incheonAirport.pavement?.children ?? []) {
        if ((child.name ?? '').startsWith('incheon-runway')) {
          child.visible = !rksiMounted;
        }
      }
    }
    for (const [code, objects] of Object.entries(this._handedOffRunways ?? {})) {
      const mounted = Boolean(this.airportStreamer?.regionFor?.(code));
      for (const object of objects) {
        if (object) object.visible = !mounted;
      }
    }
  }

  updateRegionMounting() {
    const world = this.world;
    if (!world || !this.scene || this.currentTerrain !== world) return false;
    const required = this.requiredMountedRegions();
    const speed = Math.max(0, this.linearVelocity?.length?.() ?? 0);
    const approachMargin = Math.min(
      REGION_MOUNT_MAX_MARGIN_M,
      REGION_MOUNT_BASE_MARGIN_M + speed * REGION_MOUNT_SPEED_LEAD_S,
    );
    const unmountMargin = approachMargin + REGION_UNMOUNT_EXTRA_MARGIN_M;
    const x = this.position?.x ?? 0;
    const z = this.position?.z ?? 0;
    let changed = false;
    this.syncLegacyRunwayHandoff();
    for (const id of WORLD_REGIONS) {
      const region = world.regions.get(id);
      if (!region) continue;
      const distance = world.distanceToRegion(id, x, z);
      const mounted = world.customOrigin
        ? false
        : (required.has(id)
          || (world.isMounted(id) ? distance <= unmountMargin : distance <= approachMargin));
      if (world.setMounted(id, mounted)) changed = true;
      this.setSceneObject(region.group, mounted);
      if (region.mesh !== region.group) this.setSceneObject(region.mesh, mounted);
    }
    const coastalMounted = world.isMounted('coastal');
    this.setSceneObject(this.foliage?.group, coastalMounted);
    this.setSceneObject(this.ships?.group, coastalMounted);
    if (this.foliage?.group) this.foliage.group.visible = coastalMounted;
    if (this.ships?.group) this.ships.group.visible = coastalMounted;
    this.neonCity?.setSkyVisible?.(!world.customOrigin && (this.activeAirport === 'neon' || required.has('neon')));
    if (!changed) return false;
    const facade = createWorldAirportFacade(world, world.customOrigin ? null : this.spawnAirportFor(world.anchor));
    this.currentAirport = facade;
    this.collisionDetector?.setEnvironment(
      world,
      facade,
      this.worldObstacles(),
      world.customOrigin ? null : this.ships,
      !world.customOrigin && this.activeAirport === 'coastal' ? this.water : null,
    );
    return true;
  }

  setSceneObject(object, mounted) {
    if (!object) return;
    if (mounted) {
      if (object.parent !== this.scene) this.scene.add(object);
    } else if (object.parent === this.scene) {
      this.scene.remove(object);
    }
  }

  /** Static obstacles from all mounted regions, translated into world coordinates. */
  worldObstacles() {
    const world = this.world;
    if (!world || world.customOrigin) return null;
    const [cx, cz] = world.offsets.get('coastal') ?? [0, 0];
    const [nx, nz] = world.offsets.get('neon') ?? [0, 0];
    const shifted = (data, ox, oz) => (data ?? []).map(item => ({ ...item, x: item.x + ox, z: item.z + oz }));
    return {
      treeData: shifted(this.foliage?.treeData, cx, cz),
      buildingData: [
        ...shifted(this.foliage?.buildingData, cx, cz),
        ...shifted(this.neonCity?.buildingData, nx, nz),
      ],
    };
  }

  async ensureCoastalRegion() {
    if (this.terrain && this.airport) return this.airport;
    this._coastalLoad ??= Promise.all([
      import('../environment/Terrain.js'),
      import('../environment/Airport.js'),
      import('../environment/FoliageAndCities.js'),
      import('../environment/Ships.js'),
    ]).then(([{ Terrain }, { Airport }, { FoliageAndCities }, { Ships }]) => {
      const preset = RENDER_QUALITY[this.renderQuality] ?? RENDER_QUALITY.balanced;
      this.terrain = new Terrain(22000, preset.terrainSegments ?? 256, {
        quality: preset.terrain,
        asyncTextures: true,
      });
      this.terrain.mesh.visible = false;
      this.airport = new Airport();
      this.airport.group.visible = false;
      this.terrain.excludePavement(this.airport.group);
      this.foliage = new FoliageAndCities(this.terrain);
      this.foliage.setQuality?.(this.renderQuality);
      if (this.sky) this.foliage.setTimeOfDay(this.sky.timeOfDay);
      this.foliage.group.visible = false;
      this.ships = new Ships(this.water, { deferAssets: true });
      this.ships.group.visible = false;
      this.scene?.add(this.terrain.mesh, this.airport.group, this.foliage.group, this.ships.group);
      return this.airport;
    }).catch(error => {
      this._coastalLoad = null;
      throw error;
    });
    return this._coastalLoad;
  }

  async ensureNeonRegion() {
    if (this.neonCity) return this.neonCity;
    this._neonLoad ??= import('../environment/NeonCity.js')
      .then(({ NeonCity }) => {
        this.neonCity = new NeonCity();
        this.neonCity.group.visible = false;
        this.neonCity.setSkyVisible(this.activeAirport === 'neon');
        this.scene?.add(this.neonCity.group);
        return this.neonCity;
      })
      .catch(error => {
        this._neonLoad = null;
        throw error;
      });
    return this._neonLoad;
  }

  async ensureValleyRegion() {
    if (this.persistentValley) return this.persistentValley;
    this._valleyLoad ??= Promise.all([
      import('../arena/generatedValley.js'),
      import('../environment/GeneratedValleyTerrain.js'),
    ]).then(([{ generateValley }, { GeneratedValleyTerrain }]) => {
      this.persistentValley = new GeneratedValleyTerrain(generateValley({ seed: 1 }).terrain, this);
      this.persistentValley.group.visible = false;
      return this.persistentValley;
    }).catch(error => {
      this._valleyLoad = null;
      throw error;
    });
    return this._valleyLoad;
  }

  async ensureLuklaRegion() {
    if (this.luklaTerrain) return this.luklaTerrain;
    this._luklaLoad ??= import('../environment/RasterRegionSurface.js')
      .then(({ RasterRegionSurface }) => {
        this.luklaTerrain = new RasterRegionSurface(REGION_SURFACES.lukla, {
          castShadow: mesh => castFarSunShadow(mesh),
        });
        this.luklaTerrain.mesh.visible = false;
        this.scene?.add(this.luklaTerrain.mesh);
        this.airportStreamer?.setHome?.('VNLK');
        return this.luklaTerrain;
      })
      .catch(error => {
        this._luklaLoad = null;
        throw error;
      });
    return this._luklaLoad;
  }

  async ensurePatagoniaRegion() {
    if (this.patagoniaSurface) return this.patagoniaSurface;
    this._patagoniaLoad ??= Promise.resolve().then(() => {
      const config = REGION_SURFACES.patagonia;
      const fallback = new CorridorFlightSurface({ activeOrigin: config.origin });
      this.patagoniaSurface = new OpenWorldRegionSurface({
        ...config,
        precinctExtent: [-22000, -22000, 22000, 22000],
        fallback,
      });
      this.patagoniaSurface.mesh.visible = false;
      this.scene?.add(this.patagoniaSurface.mesh);
      return this.patagoniaSurface;
    }).catch(error => {
      this._patagoniaLoad = null;
      throw error;
    });
    return this._patagoniaLoad;
  }

  async ensureIncheonRegion() {
    if (this.incheonAirport) return this.incheonAirport;
    this.incheonLoad ??= import('../environment/IncheonAirport.js')
      .then(async ({ loadIncheonAirport }) => {
        const airport = await loadIncheonAirport(`${import.meta.env.BASE_URL}scenery/incheon/`);
        const config = REGION_SURFACES.incheon;
        const { surface, flightSurface } = await createConfiguredRegionSurface(config, {
          flightSurface: airport.terrain,
        });
        this.incheonAirportFacade = createRegionAirportFacade({
          config, world: this.world, airportStreamer: this.airportStreamer, airport, flightSurface,
        });
        this.incheonSurface = surface;
        this.incheonAirport = airport;
        this.syncLegacyRunwayHandoff();
        airport.group.visible = false;
        this.scene?.add(airport.group, surface.mesh);
        return airport;
      })
      .catch(error => {
        this.incheonLoad = null;
        throw error;
      });
    return this.incheonLoad;
  }

  // The indexed airport can arrive after the Jeju preset becomes active.
  syncJejuTowerCamera() {
    const tower = getAirportOverride('RKPC')?.facilities?.find(f => f.kind === 'tower');
    if (!tower || !this.cameraSystem) return;
    const [ox, oz] = this.world.offsets.get('RKPC') ?? [0, 0];
    this.cameraSystem.towerPos.set(
      tower.position[0] + ox,
      // Clear the rooftop masts, including when looking along the runway.
      tower.collision.maxAltitudeM + 2,
      tower.position[2] + oz,
    );
  }

  ensureJejuRegion() {
    if (this.jejuSurface) return this.jejuSurface;
    const config = REGION_SURFACES.jeju;
    const fallback = new CorridorFlightSurface({ activeOrigin: config.origin });
    this.jejuSurface = new OpenWorldRegionSurface({ ...config, fallback });
    const streamer = this.airportStreamer;
    const streamedRunway = (x, z, method) => {
      const region = streamer?.regionFor?.('RKPC');
      if (!region) return false;
      const [lx, lz] = this.world.local('RKPC', x, z);
      return Boolean(region.airport?.[method]?.(lx, lz));
    };
    this.jejuAirportFacade = {
      isOnRunway: (x, z) => streamedRunway(x, z, 'isOnRunway') || Boolean(fallback.isOnRunway?.(x, z)),
      isRunwaySafetyArea: (x, z) => streamedRunway(x, z, 'isRunwaySafetyArea')
        || Boolean(fallback.isRunwaySafetyArea?.(x, z)),
      hasModeledBuilding: () => false,
      update() {},
    };
    this.scene?.add(this.jejuSurface.mesh);
    return this.jejuSurface;
  }

  ensureRegionLoaded(id) {
    if (id === 'coastal') return this.ensureCoastalRegion();
    if (id === 'neon') return this.ensureNeonRegion();
    if (id === 'valley') return this.ensureValleyRegion();
    if (id === 'lukla') return this.ensureLuklaRegion();
    if (id === 'incheon') return this.ensureIncheonRegion();
    if (id === 'jeju') return this.ensureJejuRegion();
    if (id === 'patagonia') return this.ensurePatagoniaRegion();
    return Promise.resolve(null);
  }

  _isRegionLoaded(id) {
    if (id === 'coastal') return Boolean(this.terrain && this.airport);
    if (id === 'lukla') return Boolean(this.luklaTerrain);
    if (id === 'incheon') return Boolean(this.incheonSurface);
    if (id === 'jeju') return Boolean(this.jejuSurface);
    if (id === 'patagonia') return Boolean(this.patagoniaSurface);
    if (id === 'neon') return Boolean(this.neonCity);
    if (id === 'valley') return Boolean(this.persistentValley);
    return false;
  }

  _isRegionLoadingOrLoaded(id) {
    if (id === 'coastal') return Boolean((this.terrain && this.airport) || this._coastalLoad);
    if (id === 'lukla') return Boolean(this.luklaTerrain || this._luklaLoad);
    if (id === 'incheon') return Boolean(this.incheonSurface || this.incheonLoad);
    if (id === 'jeju') return Boolean(this.jejuSurface);
    if (id === 'patagonia') return Boolean(this.patagoniaSurface || this._patagoniaLoad);
    if (id === 'neon') return Boolean(this.neonCity || this._neonLoad);
    if (id === 'valley') return Boolean(this.persistentValley || this._valleyLoad);
    return false;
  }

  /** Load the real-world unified regions in the background; other regions stream on approach. */
  ensureUnifiedRegions() {
    if (!this.world) return;
    for (const id of ['incheon', 'jeju']) {
      if (this._isRegionLoadingOrLoaded(id)) continue;
      this.preloadUnifiedRegion(id).catch(error => console.warn(`Unified world: ${id} preload failed:`, error));
    }
  }

  /** Stream neighboring unified regions only as the aircraft approaches their 65 km perimeter. */
  updateUnifiedRegionStreaming(nowMs = performance.now()) {
    if (!this.world || this.world.customOrigin || !this.position || !WORLD_REGIONS.includes(this.activeAirport)) return;
    const x = this.position.x;
    const z = this.position.z;
    const movedSq = this._lastRegionStreamX === undefined
      ? Infinity
      : (x - this._lastRegionStreamX) ** 2 + (z - this._lastRegionStreamZ) ** 2;
    if (movedSq < REGION_STREAM_MOVE_M ** 2
      && this._lastRegionStreamMs !== undefined
      && nowMs - this._lastRegionStreamMs < REGION_STREAM_INTERVAL_MS) {
      return;
    }
    this._lastRegionStreamMs = nowMs;
    this._lastRegionStreamX = x;
    this._lastRegionStreamZ = z;
    for (const id of WORLD_REGIONS) {
      if (this.world.regions.has(id) || this._isRegionLoadingOrLoaded(id)) continue;
      const distM = distanceToRegionBoundsM(x, z, this.world.offsets.get(id), REGION_EXTENTS[id]);
      if (distM <= REGION_STREAM_DISTANCE_M) {
        this.preloadUnifiedRegion(id).catch(error => console.warn(`Unified world: ${id} preload failed:`, error));
      }
    }
  }

  async preloadUnifiedRegion(id) {
    await this.ensureRegionLoaded(id);
    if (WORLD_REGIONS.includes(this.activeAirport)) {
      this.syncUnifiedWorld(this.activeAirport);
      if (this.collisionDetector) {
        const custom = Boolean(this.world?.customOrigin);
        this.collisionDetector.setEnvironment(
          this.currentTerrain,
          this.currentAirport,
          this.worldObstacles(),
          custom ? null : this.ships,
          !custom && this.activeAirport === 'coastal' ? this.water : null,
        );
      }
      if (id === 'coastal' && this.startupReady && this.ships) {
        this.ships.loadAssets();
      }
      if (id === 'incheon' || id === 'jeju' || id === 'lukla') {
        this.ensureGeographicLayers?.();
      }
    }
  }

  /**
   * Switch the active airport; selected region assets are loaded before committing the selection.
   */
  async setAirport(id, pilotPreparation = false) {
    if (this.multiplayer?.locked) return;
    // Exclusive packs render their own projected world; a built-in airport
    // switch would tear down the pack scene and cancel its scenario.
    if (this.activePackState?.mode === 'exclusive' && this.activeAirport) return;
    if (this.pilotArena?.active && !pilotPreparation) this.pilotArena.stop('airport-changed');
    this.renderDiagnosticsPanel?.close();
    if (!['coastal', 'lukla', 'incheon', 'neon', 'valley', 'jeju', 'patagonia'].includes(id)) return;
    if (this.activeAirport === id) {
      if (this.syncUnifiedWorld(id)) return;
      if (id === 'incheon' && this.incheonAirport) {
        this.incheonAirport.group.visible = true;
        this.currentTerrain = this.incheonSurface;
        this.currentAirport = this.incheonAirportFacade ?? this.incheonAirport;
      } else if (id === 'jeju' && this.jejuAirport) {
        this.jejuAirport.group.visible = this.jejuAirport.terrain.mesh.visible = true;
        this.currentTerrain = this.jejuAirport.terrain;
        this.currentAirport = this.jejuAirport;
      }
      return;
    }
    this.bridgeFlight?.stop();
    const request = this.airportRequest = (this.airportRequest || 0) + 1;
    this.airportLoading = false;
    const flyBtn = globalThis.document?.getElementById?.('btn-fly');
    if (flyBtn) flyBtn.disabled = false;
    if (id === 'incheon' && !this.incheonAirport) {
      this.airportLoading = true;
      if (flyBtn) flyBtn.disabled = true;
      this.showToast(() => t('incheon.loading'));
      try {
        await this.ensureIncheonRegion();
      } catch (error) {
        console.warn('Incheon loading failed:', error);
        if (request === this.airportRequest) {
          this.showToast(() => t('incheon.load.failed'));
          // The menu already shows this airport as chosen; put the selection back.
          this.lobby.airport = this.activeAirport || 'coastal';
          this.lobbyScreen?.refresh();
          if (!this.activeAirport) await this.setAirport('coastal');
        }
        return;
      } finally {
        if (request === this.airportRequest) {
          this.airportLoading = false;
          if (flyBtn) flyBtn.disabled = false;
        }
      }
      if (request !== this.airportRequest) return;
    } else if (id === 'jeju' && !this.jejuAirport) {
      this.airportLoading = true;
      if (flyBtn) flyBtn.disabled = true;
      this.showToast(() => t('jeju.loading'));
      try {
        await this.ensureJejuRegion();
      } catch (error) {
        console.warn('Jeju loading failed:', error);
        if (request === this.airportRequest) {
          this.showToast(() => t('jeju.load.failed'));
          this.lobby.airport = this.activeAirport || 'coastal';
          this.lobbyScreen?.refresh();
          if (!this.activeAirport) await this.setAirport('coastal');
        }
        return;
      } finally {
        if (request === this.airportRequest) {
          this.airportLoading = false;
          if (flyBtn) flyBtn.disabled = false;
        }
      }
      if (request !== this.airportRequest) return;
    } else if (!this._isRegionLoaded(id)) {
      await this.ensureRegionLoaded(id);
      if (request !== this.airportRequest) return;
    }
    this.devRunner?.stop();
    if (this.activeAirport === id) return;
    this.activeAirport = id;
    const isLukla = id === 'lukla';
    const isIncheon = id === 'incheon';
    const isJeju = id === 'jeju';
    const isCoastal = id === 'coastal';
    const isNeon = id === 'neon';
    const isValley = id === 'valley';
    const isPatagonia = id === 'patagonia';
    if (isCoastal && this.startupReady && this.ships) this.ships.loadAssets();
    if (isIncheon || isJeju || isLukla || isPatagonia) this.ensureGeographicLayers?.();
    setMapAttributionSource('incheon-attribution', isIncheon);

    // Toggle 3D mesh visibility
    if (this.terrain?.mesh) this.terrain.mesh.visible = isCoastal;
    if (this.airport?.group) this.airport.group.visible = isCoastal;
    if (this.water?.mesh) this.water.mesh.visible = !isLukla && !isNeon && !isValley && !isPatagonia;
    if (this.ships?.group) this.ships.group.visible = isCoastal;
    if (this.foliage?.group) this.foliage.group.visible = isCoastal;

    if (this.luklaTerrain?.mesh) this.luklaTerrain.mesh.visible = isLukla;
    if (this.patagoniaSurface?.mesh) this.patagoniaSurface.mesh.visible = isPatagonia;

    if (this.incheonAirport) {
      this.incheonAirport.group.visible = isIncheon;
      if (isIncheon) this.syncLegacyRunwayHandoff();
    }
    if (this.neonCity?.group) {
      this.neonCity.group.visible = isNeon;
      this.neonCity.setSkyVisible?.(isNeon);
    }
    if (this.persistentValley?.group) this.persistentValley.group.visible = isValley;
    this.currentTerrain = isNeon ? this.neonCity.terrain
      : isIncheon ? this.incheonSurface
      : isLukla ? this.luklaTerrain
      : isValley ? this.persistentValley
      : isPatagonia ? this.patagoniaSurface
      : this.terrain;
    this.currentAirport = isNeon ? this.neonCity.airport
      : isIncheon ? (this.incheonAirportFacade ?? this.incheonAirport)
      : isLukla ? this.spawnAirportFor('lukla')
      : isValley ? null
      : this.airport;
    this.syncUnifiedWorld(id);

    if (this.collisionDetector) {
      const custom = Boolean(this.world?.customOrigin);
      const obstacles = this.worldObstacles();
      this.collisionDetector.setEnvironment(
        this.currentTerrain,
        this.currentAirport,
        obstacles,
        custom ? null : this.ships,
        !custom && isCoastal ? this.water : null,
      );
    }

    if (this.explosionSystem) {
      this.explosionSystem.terrain = this.currentTerrain;
    }

    if (this.tireSmokeSystem) {
      this.tireSmokeSystem.terrain = this.currentTerrain;
    }

    // Relocate tower camera position and update active terrain for the active airport environment
    if (this.cameraSystem) {
      this.cameraSystem.setTerrain(this.currentTerrain);
      if (isNeon) {
        const t = this.neonCity.airport.controlTowerData;
        this.cameraSystem.towerPos.set(t.x, t.y + t.height - 1.5, t.z);
      } else if (isIncheon) {
        const cab = this.incheonAirport?.towerCab;
        if (cab) this.cameraSystem.towerPos.set(cab.x, cab.y, cab.z);
      } else if (isJeju) {
        this.syncJejuTowerCamera();
      } else if (isLukla) {
        const tower = getAirportOverride('VNLK')?.facilities?.find(f => f.kind === 'tower');
        if (tower) {
          const [ox, oz] = this.world.offsets.get('VNLK') ?? [0, 0];
          this.cameraSystem.towerPos.set(
            tower.position[0] + ox,
            tower.position[1] + tower.height + (tower.cabHeight ?? 8) / 2,
            tower.position[2] + oz,
          );
        }
      } else {
        this.cameraSystem.towerPos.set(120, 78, 280);
      }
    }

    // Sync cloud layer altitude with active airport elevation
    if (this.sky && typeof this.sky.setAirport === 'function') {
      this.sky.setAirport(id);
      this.syncRegionVisuals?.();
    }

    // Reconfigure cockpit navigation displays for active airport
    if (this.ndCanvas && typeof this.ndCanvas.setAirport === 'function') {
      this.ndCanvas.setAirport(this.world?.customOrigin ? 'custom' : id);
    }
    if (this.cduCanvas && typeof this.cduCanvas.setAirport === 'function') {
      this.cduCanvas.setAirport(id);
    }

    this.lobby.airport = id;
    if (!isScenarioAvailable(id, this.lobby.preset)) this.lobby.preset = defaultScenarioForRegion(id);
    saveSavedAirport(id);
    saveSavedScenario(this.lobby.preset);
    // A new airport re-spawns the aircraft below, so any flight held behind the
    // menu is no longer the one to return to: release it and let the cinematic back.
    // A pending start is the exception — it parks the scene and spawns once, itself.
    if (!this.applyingPendingStart) {
      this.gameFlow.abandonResumableFlight();
    }
    this.gameFlow.setCinematicAvailable(isScenarioAvailable(id, 'demo'));
    this.lobbyScreen?.refresh();

    const demoWaitingForThisAirport = this.demoDirector?.isActive
      && this.demoDirector.waitingForTerrain
      && this.demoDirector.activeDemoAirport === id;
    if (this.demoDirector && this.demoDirector.isActive && !demoWaitingForThisAirport) {
      this.demoDirector.stop();
    }

    if (!this.applyingPendingStart && !demoWaitingForThisAirport) {
      this.setPreset(defaultScenarioForRegion(id), false, pilotPreparation);
    }
    this.lobbyScreen?.refresh();

    const airportKey = isIncheon ? 'incheon.airport' : isLukla
      ? 'tenzing.hillary.airport.nepal.vnlk.runway.24'
      : isValley ? 'valley.region' : isNeon ? 'neon.metropolis'
      : 'pacific.coastal.international.airport.runway.09l.elevation';
    this.showToast(() => t('airport.changed.value', { value: t(airportKey) }));
    this.renderDiagnostics?.refreshScene();
  }

  /**
   * Live autopilot snapshot reusing instance scratch objects (no allocation
   * per 120 Hz substep). Conventions match this.telemetry.
   */
  readAutopilotState() {
    const euler = this._apEuler.setFromQuaternion(this.quaternion, 'YXZ');
    const f = this._apForward.set(0, 0, -1).applyQuaternion(this.quaternion);
    const s = this._apState;
    s.airportKey = this.activeAirport;
    s.pitchDeg = THREE.MathUtils.radToDeg(euler.x);
    s.rollDeg = THREE.MathUtils.radToDeg(-euler.z);
    s.headingDeg = (THREE.MathUtils.radToDeg(Math.atan2(f.x, -f.z)) + 360) % 360;
    s.altitudeFt = Atmosphere.metersToFeet(this.position.y);
    s.vsiFpm = Atmosphere.metersToFeet(this.linearVelocity.y) * 60.0;
    s.iasKnots = this.telemetry.iasKnots;
    s.tasKnots = this.telemetry.tasKnots;
    s.throttle = this.controls.throttle;
    s.x = this.position.x;
    s.z = this.position.z;
    return s;
  }

}

export function installPresetSpawner(TargetClass) {
  for (const key of Object.getOwnPropertyNames(PresetSpawnerMethods.prototype)) {
    if (key !== "constructor") {
      Object.defineProperty(
        TargetClass.prototype,
        key,
        Object.getOwnPropertyDescriptor(PresetSpawnerMethods.prototype, key),
      );
    }
  }
}
