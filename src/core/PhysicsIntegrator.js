import { advanceWingLoss, localizedFireDamage, localizedFlightEffects, localizedRollMoment } from '../physics/localizedCombatDamage.js';
import { Atmosphere } from '../physics/Atmosphere.js';
import * as THREE from 'three';
import { t } from '../i18n/index.js';
import { terrainConflictSeconds } from '../systems/FlightWarnings.js';
import { cockpitCasterState } from '../aircraft/CockpitLighting.js';
import { GForceFilter } from '../physics/loadFactor.js';
import { BODY_SUPPORT_POINTS, resolveBodySupportPoints } from '../physics/groundContacts.js';
import { FlightPhysicsCore } from '../physics/FlightPhysicsCore.js';
import { HelicopterPhysics } from '../physics/HelicopterPhysics.js';
import { stepPhysics } from './physicsTiming.js';
import { detectRotorStrike } from '../physics/md500RotorStrike.js';
import { applyMD500SpawnState } from '../physics/md500Spawn.js';
import { CameraSystem } from '../cameras/CameraSystem.js';
import { FLOW } from '../ui/GameFlowController.js';
import { trackFlightCrash } from '../analytics/posthog.js';
import { PilotPhysiology } from '../physics/PilotPhysiology.js';
import { WaterDitching } from '../physics/WaterDitching.js';
import { bodyScrapeState, crashImpactCue, bodyContactKnockSeverity, structuralSnapSeverity, waterImpactSeverity } from '../audio/impactSoundState.js';
import { createGroundSurfaceQueries, validateTerrainProviderOverride } from '../environment/TerrainProvider.js';
import { ObstacleContactState } from '../physics/obstacleContact.js';
import { aftermathSeed } from '../effects/CrashAftermath.js';
import { stageCrashScene } from './crashScene.js';
import { fuelShare, resolveCrashIgnition } from '../effects/crashIgnition.js';

const GEAR_LABELS = {
  nose: 'nose.gear',
  mainLeft: 'left.main.gear',
  mainRight: 'right.main.gear',
};

export class PhysicsIntegratorMethods {
  /**
   * Whoever claims this frame owns the aircraft pose, so the loop asks one question instead of
   * testing each feature flag. Registry order decides priority.
   */
  activePoseDriver() {
    return this.poseDrivers?.find(driver => driver?.active) ?? null;
  }

  ensurePhysicsCore() {
    this.waterDitching ??= new WaterDitching();
    this.pilotPhysiology ??= new PilotPhysiology();
    this.gForceFilter ??= new GForceFilter(8.0);
    this.bodyContactNotices ??= new Set();

    if (!this._physicsCore) {
      this._physicsCore = new FlightPhysicsCore({
        config: this.currentAircraftConfig,
        position: this.position,
        quaternion: this.quaternion,
        linearVelocity: this.linearVelocity,
        angularVelocity: this.angularVelocity,
        aero: this.aero,
        engines: this.engines,
        gear: this.gear,
        waterDitching: this.waterDitching,
        pilotPhysiology: this.pilotPhysiology,
        gForceFilter: this.gForceFilter,
        bodyContactNotices: this.bodyContactNotices,
        telemetry: this.telemetry,
        aeroResult: this._aeroResult,
      });
    } else {
      const core = this._physicsCore;
      core.config = this.currentAircraftConfig;
      core.position = this.position;
      core.quaternion = this.quaternion;
      core.linearVelocity = this.linearVelocity;
      core.angularVelocity = this.angularVelocity;
      core.aero = this.aero;
      core.engines = this.engines;
      core.gear = this.gear;
      core.waterDitching = this.waterDitching;
      core.pilotPhysiology = this.pilotPhysiology;
      core.gForceFilter = this.gForceFilter;
      core.bodyContactNotices = this.bodyContactNotices;
      core.telemetry = this.telemetry;
    }

    const core = this._physicsCore;
    core.isCrashed = Boolean(this.isCrashed);
    core.windTimeSeconds = this.windTimeSeconds ?? 0;
    core.airborneTime = this.airborneTime ?? 0;
    core.hasTouchedDownThisFlight = Boolean(this.hasTouchedDownThisFlight);
    core.lastOnGround = this.lastOnGround ?? true;
    core.lastGearTarget = this.lastGearTarget ?? (this.gear?.targetGearState > 0.5);
    core.actualTakeoffMassKg = this.actualTakeoffMassKg ?? null;
    core.stallSpeedKnots = this.stallSpeedKnots;
    core.takeoff = this.takeoff ?? null;
    core._hasGroundContact = Boolean(this._hasGroundContact);
    core._performanceClock = this._performanceClock ?? 0;
    core.landingIncident = Boolean(this.landingIncident);
    core.landingRestTime = this.landingRestTime ?? 0;
    core.landingStopped = Boolean(this.landingStopped);
    core.waterDitchingNoticed = Boolean(this.waterDitchingNoticed);
    core.waterSinkingNoticed = Boolean(this.waterSinkingNoticed);
    core.waterSubmergedNoticed = Boolean(this.waterSubmergedNoticed);
    core.excursionAnnounced = Boolean(this.excursionAnnounced);
    core.bodyContactStarted = Boolean(this.bodyContactStarted);
    return core;
  }

  syncFromPhysicsCore(core) {
    this.windTimeSeconds = core.windTimeSeconds;
    this.airborneTime = core.airborneTime;
    this.hasTouchedDownThisFlight = core.hasTouchedDownThisFlight;
    this.lastOnGround = core.lastOnGround;
    this.lastGearTarget = core.lastGearTarget;
    this.actualTakeoffMassKg = core.actualTakeoffMassKg;
    this.stallSpeedKnots = core.stallSpeedKnots;
    this.takeoff = core.takeoff;
    this._hasGroundContact = core._hasGroundContact;
    this._performanceClock = core._performanceClock;
    this.landingIncident = core.landingIncident;
    this.landingRestTime = core.landingRestTime;
    this.landingStopped = core.landingStopped;
    this.waterDitchingNoticed = core.waterDitchingNoticed;
    this.waterSinkingNoticed = core.waterSinkingNoticed;
    this.waterSubmergedNoticed = core.waterSubmergedNoticed;
    this.excursionAnnounced = core.excursionAnnounced;
    this.bodyContactStarted = core.bodyContactStarted;
  }

  ensureGroundSurfaceQueries() {
    return this._groundSurfaceQueries ??= createGroundSurfaceQueries({
      getTerrain: () => this.currentTerrain,
      getOverride: validateTerrainProviderOverride(() => this.terrainProviderOverride),
    });
  }

  createPhysicsEnvironment(groundSurface) {
    // The active deck supplies firm wheel contact wherever it owns the ground surface.
    const isOnFlightDeck = (x, z) => {
      const provider = this.terrainProviderOverride;
      return provider?.kind === 'addon-flight-deck' && provider.isReady(x, z);
    };
    return {
      getGroundHeight: groundSurface.getGroundHeight,
      getGroundNormal: groundSurface.getGroundNormal,
      getGroundVelocity: groundSurface.getGroundVelocity,
      isOnRunway: (x, z) => isOnFlightDeck(x, z) || (this.currentAirport?.isOnRunway?.(x, z) ?? true),
      isRunwaySafetyArea: (x, z) => isOnFlightDeck(x, z) || (this.currentAirport?.isRunwaySafetyArea?.(x, z) ?? true),
      getWaterLevel: (x, z) => this.currentTerrain?.getWaterLevel?.(x, z) ?? 0.0,
      getWindWorld: null,
    };
  }

  /**
   * Physics Integration Substep (120 Hz)
   */
  integratePhysics(dt) {
    this.pitchControlFrame = null;
    if (this.activePoseDriver()) return;
    // Gear/contact queries consume this mesh too. Restore the authoritative
    // transform before physics so a rendered interpolation never feeds back.
    this.aircraft.group.position.copy(this.position);
    this.aircraft.group.quaternion.copy(this.quaternion);
    this.gear.bodySupportPoints = resolveBodySupportPoints(
      this.currentAircraftConfig?.landingGear?.bodySupportPoints,
      BODY_SUPPORT_POINTS,
    );

    const core = this.ensurePhysicsCore();
    const groundSurface = this.ensureGroundSurfaceQueries();
    const environment = this._envCallbacks ??= this.createPhysicsEnvironment(groundSurface);
    environment.getWindWorld = this.windField
      ? (pos, time, out) => this.windField.sample(pos, time, out)
      : null;

    if (this.currentAircraftId === 'MD500') {
      if (this.isCrashed) {
        // Keep stepping unpowered MD 500 gravity/ground-contact physics after impact
        // so the airframe falls and settles instead of freezing mid-air, without
        // falling through to fixed-wing FlightPhysicsCore.
        const heli = this.helicopterPhysics;
        if (!heli) return;
        const groundHeightAt = (x, z) => groundSurface?.getGroundHeight?.(x, z) ?? 0;
        heli.engineOn = false;
        heli.rotorOmega = 0;
        heli.torquePct = 0;
        const t = heli.step(dt, { collective: 0, elevator: 0, aileron: 0, rudder: 0 }, groundHeightAt);
        this.position.set(t.position[0], t.position[1], t.position[2]);
        this.linearVelocity.set(t.velocity[0], t.velocity[1], t.velocity[2]);
        this.quaternion.set(t.quaternion[0], t.quaternion[1], t.quaternion[2], t.quaternion[3]);
        this.angularVelocity.set(t.angularVelocity[0], t.angularVelocity[1], t.angularVelocity[2]);
        this.aircraft.group.position.copy(this.position);
        this.aircraft.group.quaternion.copy(this.quaternion);
        const euler = this._heliEuler ??= new THREE.Euler(0, 0, 0, 'YXZ');
        euler.setFromQuaternion(this.quaternion, 'YXZ');
        const rad2deg = 180 / Math.PI;
        const headingDeg = ((-euler.y * rad2deg) % 360 + 360) % 360;
        const groundSpeed = Math.hypot(t.velocity[0], t.velocity[2]);
        const vsiFpm = t.vsi * 196.8504;
        Object.assign(this.telemetry, {
          x: t.position[0],
          z: t.position[2],
          ias: t.ias,
          iasKnots: t.ias * 1.94384,
          tas: t.ias,
          tasKnots: t.ias * 1.94384,
          groundSpeedKnots: groundSpeed * 1.94384,
          vsi: t.vsi,
          vsiFpm,
          verticalSpeedFpm: vsiFpm,
          altitude: t.position[1],
          altitudeFt: t.position[1] * 3.28084,
          agl: t.agl,
          radioAltFt: t.agl * 3.28084,
          pitchDeg: euler.x * rad2deg,
          rollDeg: -euler.z * rad2deg,
          headingDeg,
          gForce: t.onGround ? 1.0 : 0,
          onGround: t.onGround,
          rotorRpmPct: 0,
          torquePct: 0,
          engineOn: false,
        });
        return;
      }
      if (!this.helicopterPhysics) {
        this.helicopterPhysics = new HelicopterPhysics();
        this.helicopterPhysics.yawAssist = true;
      }
      const heli = this.helicopterPhysics;
      const groundHeightAt = (x, z) => groundSurface?.getGroundHeight?.(x, z) ?? 0;

      // Keep HelicopterPhysics synchronized whenever a scenario spawn, resetPosition,
      // or custom-origin teleport moves this.position externally. Without this,
      // high-elevation spawns (e.g. Leh 4500 m) cause massive skid penetration impulses.
      const dx = this.position.x - heli.position[0];
      const dy = this.position.y - heli.position[1];
      const dz = this.position.z - heli.position[2];
      const curGroundY = groundHeightAt(this.position.x, this.position.z);
      let terrainTileSnapped = false;
      if (dx * dx + dy * dy + dz * dz > 4.0) {
        applyMD500SpawnState(this, groundHeightAt);
        terrainTileSnapped = true;
      } else if (typeof this._prevHeliGroundY === 'number' && curGroundY - this._prevHeliGroundY > 3.0) {
        // Streamed DEM tile just arrived beneath the helicopter (e.g. Jamsil 0 -> 22.5 m).
        // Lift the helicopter cleanly with the new ground datum instead of exploding/crashing.
        const liftY = curGroundY - this._prevHeliGroundY;
        heli.position[1] = Math.max(heli.position[1] + liftY, curGroundY - heli.specs.skidBottomY + 0.05);
        this.position.y = heli.position[1];
        terrainTileSnapped = true;
      }
      this._prevHeliGroundY = curGroundY;

      this.controls.update(dt, this.telemetry.iasKnots, this.currentAircraftId);
      const t = heli.step(dt, {
        collective: this.controls.throttle,
        elevator: this.controls.elevator,
        aileron: this.controls.aileron,
        rudder: this.controls.rudder,
      }, groundHeightAt);
      this.position.set(t.position[0], t.position[1], t.position[2]);
      this.linearVelocity.set(t.velocity[0], t.velocity[1], t.velocity[2]);
      this.quaternion.set(t.quaternion[0], t.quaternion[1], t.quaternion[2], t.quaternion[3]);
      this.angularVelocity.set(t.angularVelocity[0], t.angularVelocity[1], t.angularVelocity[2]);
      this.aircraft.group.position.copy(this.position);
      this.aircraft.group.quaternion.copy(this.quaternion);

      const euler = this._heliEuler ??= new THREE.Euler(0, 0, 0, 'YXZ');
      euler.setFromQuaternion(this.quaternion, 'YXZ');
      const rad2deg = 180 / Math.PI;
      const headingDeg = ((-euler.y * rad2deg) % 360 + 360) % 360;
      const groundSpeed = Math.hypot(t.velocity[0], t.velocity[2]);
      const vsiFpm = t.vsi * 196.8504;
      const gForce = Math.max(t.onGround ? 1.0 : 0, t.thrustN / (heli.specs.massKg * 9.80665));

      Object.assign(this.telemetry, {
        x: t.position[0],
        z: t.position[2],
        ias: t.ias,
        iasKnots: t.ias * 1.94384,
        tas: t.ias,
        tasKnots: t.ias * 1.94384,
        groundSpeedKnots: groundSpeed * 1.94384,
        vsi: t.vsi,
        vsiFpm,
        verticalSpeedFpm: vsiFpm,
        altitude: t.position[1],
        altitudeFt: t.position[1] * 3.28084,
        agl: t.agl,
        radioAltFt: t.agl * 3.28084,
        pitchDeg: euler.x * rad2deg,
        rollDeg: -euler.z * rad2deg,
        headingDeg,
        gForce,
        massKg: heli.specs.massKg,
        onGround: t.onGround,
        mainRotorAngle: t.mainRotorAngle,
        tailRotorAngle: t.tailRotorAngle,
        rotorRpmPct: t.rotorRpmPct,
        torquePct: t.torquePct,
        groundEffect: t.groundEffect,
        hoverCollectiveEst: t.hoverCollectiveEst,
        engineOn: t.engineOn,
        throttle: this.controls.throttle,
        elevator: this.controls.elevator,
        aileron: this.controls.aileron,
        rudder: this.controls.rudder,
        // Reset fixed-wing fields so stale values from a prior aircraft never leak into MD500 replays.
        pitchTrim: 0,
        flapDegree: 0,
        flapIndex: 0,
        spoilers: 0,
        gearState: 1,
        mach: 0,
        parkBrake: false,
        reverserActive: false,
        apEngaged: false,
        isStalled: false,
        isPreStall: false,
        isStallWarning: false,
        compressions: { nose: 0, mainLeft: 0, mainRight: 0 },
        engine1: { n1: t.rotorRpmPct ?? 0, n2: t.rotorRpmPct ?? 0, egt: 0, ff: 0, failed: !t.engineOn },
        engine2: { n1: 0, n2: 0, egt: 0, ff: 0, failed: false },
      });
      this.touchControls?.setHoverReferenceMark?.(t.hoverCollectiveEst);

      const rotorStrike = terrainTileSnapped ? null : detectRotorStrike(t, groundHeightAt, heli.specs);
      let buildingHit = null;
      if (!rotorStrike && !terrainTileSnapped && this.collisionDetector) {
        const rotorR = heli.specs?.rotorRadiusM ?? 4.025;
        const mastY = heli.specs?.rotorMastHeightM ?? 1.15;
        const tailZ = heli.specs?.tailRotorArmM ?? 4.73;
        const heliProbes = [
          { pos: this.position.clone(), radius: 1.6, desc: 'MD500 fuselage' },
          { pos: new THREE.Vector3(0, mastY, 0).applyQuaternion(this.quaternion).add(this.position), radius: rotorR * 0.9, desc: 'MD500 main rotor' },
          { pos: new THREE.Vector3(0, 0.35, tailZ).applyQuaternion(this.quaternion).add(this.position), radius: 0.9, desc: 'MD500 tail rotor' },
        ];
        buildingHit = this.collisionDetector.terrain?.geographicBuildingLayer?.checkCollision(heliProbes)
          ?? this.collisionDetector.checkAirportBuildings?.(this.position, heliProbes)
          ?? this.collisionDetector.checkCityBuildings?.(this.position, heliProbes, this.linearVelocity)
          ?? null;
      }
      if (rotorStrike || buildingHit) {
        // Immediate mechanical disintegration: rotor stops driving on impact
        heli.engineOn = false;
        heli.rotorOmega = 0;
        heli.torquePct = 0;
        this.telemetry.rotorRpmPct = 0;
        this.telemetry.torquePct = 0;
        this.telemetry.engineOn = false;
        this.telemetry.mainRotorAngle = t.mainRotorAngle;
        const hitPoint = rotorStrike
          ? new THREE.Vector3(rotorStrike.point.x, rotorStrike.point.y, rotorStrike.point.z)
          : (buildingHit.point?.clone?.() ?? this.position.clone());
        const hitNormal = rotorStrike
          ? new THREE.Vector3(rotorStrike.normal.x, rotorStrike.normal.y, rotorStrike.normal.z)
          : (buildingHit.normal?.clone?.() ?? new THREE.Vector3(0, 1, 0));
        this.aircraft.triggerCrashVisuals?.({
          mainRotorAngle: t.mainRotorAngle,
          rotorRpmPct: t.rotorRpmPct,
          groundY: hitPoint.y,
        });
        this.triggerCrash({
          reason: rotorStrike ? rotorStrike.reason : 'building',
          type: rotorStrike ? rotorStrike.type : 'BUILDING',
          message: rotorStrike
            ? (rotorStrike.reason === 'tail-rotor-strike'
              ? 'Tail rotor ground strike'
              : rotorStrike.reason === 'rollover'
                ? 'Dynamic rollover'
                : 'Main rotor ground strike')
            : 'Building collision',
          speedKnots: this.linearVelocity.length() * 1.94384,
          point: hitPoint,
          normal: hitNormal,
        }, this.linearVelocity);
        // Sync HelicopterPhysics velocity to the damped post-impact velocity so
        // subsequent unpowered settling starts smoothly from the impact response.
        heli.velocity[0] = this.linearVelocity.x;
        heli.velocity[1] = this.linearVelocity.y;
        heli.velocity[2] = this.linearVelocity.z;
      }
      return;
    }

    if (this.isCrashed) {
      core.integrateSubstep(dt, {}, environment);
      this.syncFromPhysicsCore(core);
      this.aircraft.group.position.copy(this.position);
      return;
    }

    // 1. Controls & Autopilot
    this.controls.update(dt, this.telemetry.iasKnots, this.currentAircraftId);
    const isAutonomousDemo = Boolean(this.demoDirector?.isActive);

    if (this.bridgeFlight?.active && this.autopilot.master) {
      this.autopilot.disengage();
      this.showToast(() => t('bridge.manual'));
    }

    let autopilotElevator;
    let autopilotAileron;
    if (this.autopilot.master) {
      const apCmd = this.autopilot.update(this.readAutopilotState(), dt);
      if (Math.abs(this.controls.elevator) < 0.075 && Math.abs(this.controls.aileron) < 0.075) {
        autopilotElevator = apCmd.elevator;
        autopilotAileron = apCmd.aileron;
        if (this.autopilot.speedMode) this.controls.throttle = apCmd.throttle;
      }
    }

    const towing = isAutonomousDemo
      ? this.demoDirector.getActiveScenario()?.towingForces?.()
      : null;

    const damage = this.playerLocalizedDamage;
    const effects = damage && localizedFlightEffects(damage);
    const wingLost = advanceWingLoss(damage, dt);
    const fireDamage = localizedFireDamage(damage, dt);
    if (wingLost || fireDamage > 0) {
      this.applyPlayerCombatDamage({
        source: wingLost ? 'wingLoss' : 'fuelFire', normalizedDamage: wingLost ? 1 : fireDamage,
      });
      if (this.isCrashed) return;
    }
    let externalMomentBody = towing?.moment;
    if (effects?.rollBias || effects?.noseDown) {
      const airspeedSq = this.linearVelocity.distanceToSquared(this.aero.windWorld);
      const momentScale = 0.5 * Atmosphere.getConditions(this.position.y).density * airspeedSq * this.aero.wingArea;
      externalMomentBody = (this.combatMomentBody ??= new THREE.Vector3()).set(
        momentScale * this.aero.meanChord * effects.noseDown, 0,
        momentScale * this.aero.wingspan * localizedRollMoment(effects, this._aeroResult?.cl),
      );
      if (towing?.moment) externalMomentBody.add(towing.moment);
    }

    const inputs = {
      elevator: this.controls.elevator * (effects?.pitchYawAuthority ?? 1),
      aileron: this.controls.aileron * (effects?.rollAuthority ?? 1),
      rudder: this.controls.rudder * (effects?.pitchYawAuthority ?? 1),
      throttle: Math.min(this.controls.throttle, effects?.throttleCap ?? 1),
      brakes: this.controls.brakes,
      pitchTrim: this.controls.pitchTrim,
      bypassPilotPhysiology: isAutonomousDemo,
      autopilotElevator: autopilotElevator === undefined ? undefined : autopilotElevator * (effects?.pitchYawAuthority ?? 1),
      autopilotAileron: autopilotAileron === undefined ? undefined : autopilotAileron * (effects?.rollAuthority ?? 1),
      externalForceWorld: towing?.force,
      externalMomentBody,
    };

    const previousTelemetry = this.telemetry;
    const coreTelemetry = core.telemetry;
    const gLoadScale = effects?.gLoadScale ?? 1;
    if (gLoadScale > 1) {
      core.telemetry = { ...coreTelemetry, gForce: 1 + ((coreTelemetry?.gForce ?? 1) - 1) * gLoadScale };
    }
    const previousEngineFailure = effects?.engineFailed && core.engines.failed[0];
    if (effects?.engineFailed) core.engines.setEngineFailure(0, true);
    let result;
    try {
      result = core.integrateSubstep(dt, inputs, environment);
    } finally {
      if (effects?.engineFailed) core.engines.setEngineFailure(0, previousEngineFailure);
      if (!result) core.telemetry = coreTelemetry;
    }
    this.syncFromPhysicsCore(core);

    // Preserve this substep's contact kinematics for local mission judging.
    this.missionPhysicsFrame = { gearResult: result.gearResult };

    if (result.parkingBrakeEngaged) {
      this.controls.setParkingBrake?.(true);
    }

    // Sync Three.js aircraft mesh transform
    this.aircraft.group.position.copy(this.position);
    this.aircraft.group.quaternion.copy(this.quaternion);

    // Enrich telemetry with simulator/app-level fields
    this.telemetry = result.telemetry;
    this.telemetry.controlInputs = {
      elevator: this.controls.elevator,
      aileron: this.controls.aileron,
      rudder: this.controls.rudder,
      flaps: this.aero?.flapsIndex ?? 0,
      gear: this.gear?.gearState ?? this.telemetry.gearState ?? 1,
    };
    if (this.flightRecorder?.active) {
      const controls = this.controls;
      this.pitchControlFrame = {
        touchElevator: controls.touchElevator,
        hotasElevator: controls.hotasElevator,
        virtualElevator: controls.virtualElevator,
        mousePitch: controls.mouseControl ? controls.mouseY : null,
        keyboardPitch: Number(Boolean(controls.keys?.KeyS || controls.keys?.ArrowDown))
          - Number(Boolean(controls.keys?.KeyW || controls.keys?.ArrowUp)),
        inputBlocked: Boolean(controls.inputBlocked || controls.aircraftControlsDisabled),
        pilotElevator: controls.elevator,
        coreElevator: inputs.elevator,
        autopilotElevator: inputs.autopilotElevator ?? null,
        aeroElevator: this.aero.elevator,
        gLimiterConfigured: Boolean(this.aero.gLimiterLimits),
        pitchTrimDeg: inputs.pitchTrim,
        effectiveElevatorRad: result.aeroResult?.elevatorEffective,
        pitchMomentNm: result.aeroResult?.momentBody?.x,
        angleOfAttackDeg: result.aeroResult?.alphaDeg,
        pitchRateRadPerSec: this.angularVelocity.x,
      };
    }
    this.telemetry.apEngaged = this.autopilot.master;
    this.telemetry.airportKey = this.world?.customOrigin ? null : this.activeAirport;
    this.telemetry.destination = this.destinationAirport && this.destinationAirport !== 'none'
      ? this.world?.destinationInfo?.(this.position.x, this.position.z, this.destinationAirport) ?? null
      : null;
    this.telemetry.apModes = this.autopilot.annunciation();
    this.telemetry.apArmed = this.autopilot.appArmed;
    this.telemetry.selectedHeading = this.autopilot.master ? Math.round(this.autopilot.targets.headingDeg) : previousTelemetry?.selectedHeading;
    this.telemetry.selectedAltitude = this.autopilot.master ? Math.round(this.autopilot.targets.altitudeFt) : previousTelemetry?.selectedAltitude;
    this.telemetry.selectedSpeed = this.autopilot.master && this.autopilot.speedMode ? Math.round(this.autopilot.targets.iasKnots) : previousTelemetry?.selectedSpeed;
    this.telemetry.demoActive = isAutonomousDemo;
    this.telemetry.parkBrake = Boolean(this.controls.parkingBrake || result.telemetry.parkBrake);
    this.telemetry.rollDeg ??= result.rollDeg;
    this.telemetry.pitchDeg ??= result.pitchDeg;
    this.telemetry.deckRelativeSpeedMps ??= null;
    this.telemetry.deckSinkRateMps ??= null;
    this.telemetry.deckLocalX ??= null;
    this.telemetry.deckLocalZ ??= null;
    this.telemetry.deckVesselId ??= null;
    const terrainHeightSource = this.currentTerrain || this.terrainProviderOverride
      ? (this._terrainHeightSource ??= { getHeight: groundSurface.getGroundHeight })
      : null;
    this.telemetry.warnings = this.isCrashed ? [] : this.flightWarnings.update(dt, this.telemetry,
      terrainConflictSeconds(this.position, this.linearVelocity, terrainHeightSource,
        this.telemetry.gearState > 0.95 && this.telemetry.flapDegree >= (this.currentAircraftConfig.id === 'B738' ? 15 : 0)));

    // Presentation: water spray/ripples, slide dust, audio, toasts, and camera cuts
    const { gearResult, waterResult, groundSpeed } = result;
    if (waterResult.onWater && waterResult.ditchingContact && this.tireSmokeSystem) {
      if (waterResult.sprayIntensity > 0.04 && groundSpeed > 3.0) {
        this.waterSprayClock = (this.waterSprayClock || 0) + dt;
        if (this.waterSprayClock >= 0.08) {
          this.waterSprayClock = 0;
          const pointsToEmit = waterResult.contactPoints.length > 0 ? waterResult.contactPoints.slice(0, 4) : [this.position];
          for (const pt of pointsToEmit) {
            this.tireSmokeSystem.emitWaterSprayBurst(pt, this.linearVelocity, groundSpeed, 3);
          }
        }
      } else if (waterResult.ditchingPhase === 'sinking' && !waterResult.submerged) {
        this.waterRippleClock = (this.waterRippleClock || 0) + dt;
        if (this.waterRippleClock >= 0.35) {
          this.waterRippleClock = 0;
          this.tireSmokeSystem.emitWaterRipples(this.position, 2);
        }
      }
    }

    const groundRoughness = gearResult.groundRoughness || 0;
    // The scrape follows the same body contacts as the slide dust, every substep,
    // so it continues while a patch slides and stops when it separates.
    this.telemetry.bodyScrape = bodyScrapeState(gearResult.bodyContacts, groundRoughness, this._bodyScrape ??= {});
    if (groundRoughness > 0.3 && groundSpeed > 5 && gearResult.bodyContacts.length > 0 && this.tireSmokeSystem) {
      this.slideEmitClock = (this.slideEmitClock || 0) + dt;
      if (this.slideEmitClock >= 0.1) {
        this.slideEmitClock = 0;
        for (const contact of gearResult.bodyContacts.slice(0, 3)) {
          this.tireSmokeSystem.emitSmokeBurst(contact.worldPos, this.linearVelocity, groundSpeed, 2);
        }
      }
    } else {
      this.slideEmitClock = 0;
    }

    const allowAutoCut = !this.cameraSystem.autoPaused
      && (!this.cameraSystem.userModeSelected || this.cameraSystem.autoSwitch)
      && !this.cameraSystem.userLookOverridden
      && !(this.demoDirector && this.demoDirector.isActive && this.demoDirector.userCameraOverridden);

    for (const event of result.events) {
      switch (event.type) {
        case 'waterDitching':
          if (this.demoDirector?.isActive) this.demoDirector.stop();
          this.autopilot.disengage();
          this.engines.setThrottle(0.0);
          this.controls.throttle = 0.0;
          this.audio?.playWaterSplash?.(waterImpactSeverity(this.linearVelocity));
          this.showToast(() => t('notice.waterDitching'));
          break;
        case 'waterSinking':
          this.showToast(() => t('notice.waterSinking'));
          break;
        case 'waterSubmerged':
          this.showToast(() => t('notice.waterSunken'));
          break;
        case 'gearDamage':
          if (this.demoDirector?.isActive) this.demoDirector.stop();
          this.showToast(() => t('notice.gearDamage', {
            value1: t(GEAR_LABELS[event.id] ?? event.id),
            value2: event.state === 'collapsed' ? t('gear.collapsed') : t('gear.damaged'),
          }));
          this.audio?.playStructuralSnap?.(structuralSnapSeverity(event));
          break;
        case 'bodyContact':
          if (this.demoDirector?.isActive) this.demoDirector.stop();
          this.showToast(() => t('notice.bodyContact', {
            parts: event.contacts.map(c => t(`body.part.${c.id}`)).join(', '),
          }));
          this.audio?.playBodyContactKnock?.(bodyContactKnockSeverity(event.contacts));
          break;
        case 'bodyDamage':
          this.showToast(() => t('notice.bodyDamage', {
            part: t(`body.part.${event.id}`),
            state: t(`body.state.${event.state}`),
          }));
          this.audio?.playStructuralSnap?.(structuralSnapSeverity(event));
          break;
        case 'excursion':
          this.showToast(() => t('notice.excursion'));
          break;
        case 'landingStopped':
          this.showToast(() => t('emergency.landing.stopped.select.a.preset.to'));
          break;
        case 'touchdown':
          this.tireSmokeSystem.spawnTouchdownSmoke(event.contacts, this.linearVelocity);
          if (allowAutoCut && !this.landingIncident && this.totalSimTime > 2.0) {
            this.cameraSystem.showTemporaryView(CameraSystem.MODES.GEAR, 5.0);
            this.showToast(() => t('landing.gear.view.touchdown.suspension.compression'));
          }
          break;
        case 'liftoff':
          if (allowAutoCut && !this.landingIncident) {
            this.cameraSystem.showTemporaryView(CameraSystem.MODES.GEAR, 4.5);
            this.showToast(() => t('landing.gear.view.takeoff.climb'));
          }
          break;
        case 'gearTransit':
          if (allowAutoCut && this.totalSimTime > 1.0) {
            this.cameraSystem.showTemporaryView(CameraSystem.MODES.GEAR, 4.5);
            this.showToast(() => t(event.extending ? 'landing.gear.view.extending' : 'landing.gear.view.retracting'));
          }
          break;
      }
    }

    // 13. Check Multi-Obstacle Collisions (Terrain, Water, Tower, Buildings, Trees, Ships)
    this.bridgeFlight?.update(dt);
    if (!this.isCrashed) {
      if (this.collisionDetector.setTerrainOverrideProvider && !this.collisionDetector.terrainOverrideProvider) {
        this.collisionDetector.setTerrainOverrideProvider(() => this.terrainProviderOverride);
      }
      this.checkObstacleCollisions(result, gearResult, dt);
    }
  }

  /**
   * A building or tree contact the airframe survives continues the flight with
   * damage (#1297); the next check then looks past it, so a graze cannot hide a
   * terrain or water impact in the same step. Anything else still crashes.
   */
  checkObstacleCollisions(result, gearResult, dt = this.physicsDt) {
    // Substep clock: the frame clock does not advance between substeps.
    this.obstacleContactClock = (this.obstacleContactClock ?? 0) + dt;
    this.obstacleContactDt = dt;
    const resolved = this._resolvedObstacleContacts ??= new Map();
    resolved.clear();
    this._obstacleSkip ??= { skip: (obstacle, probeId) => resolved.get(obstacle)?.has(probeId) ?? false };
    const probeCount = this.collisionDetector.probePoints?.length ?? 8;
    for (let pass = 0; pass <= probeCount; pass++) {
      const crash = this.collisionDetector.checkCollision(
        result.collisionPosition,
        this.quaternion,
        result.collisionVelocity,
        gearResult.gearState,
        result.pitchDeg,
        result.rollDeg,
        gearResult,
        this._obstacleSkip,
      );
      if (!crash) return;
      const outcome = crash.contact ? this.resolveObstacleContact(crash) : null;
      if (!outcome || outcome.fatal) {
        this.triggerCrash(crash, result.collisionVelocity);
        return;
      }
      const { obstacle, probeId } = crash.contact;
      if (!resolved.has(obstacle)) resolved.set(obstacle, new Set());
      resolved.get(obstacle).add(probeId);
    }
  }

  /** Bend the drawn airframe to the dents the collision probes already follow. */
  flushAircraftDents() {
    if (!this.aircraftDentsPending) return;
    this.aircraftDentsPending = false;
    const state = this.obstacleContact;
    if (state) this.aircraftDents?.apply(this.aircraft?.group, (point, out) => state.offsetAt(point, out), state.dents);
  }

  /** Bounded contact impulse, zone damage and lasting dent; presentation cues when it is new. */
  resolveObstacleContact(crash) {
    const state = this.obstacleContact ??= new ObstacleContactState();
    const detector = this.collisionDetector;
    const outcome = state.resolve(crash.contact, {
      position: this.position,
      quaternion: this.quaternion,
      linearVelocity: this.linearVelocity,
      angularVelocity: this.angularVelocity,
      mass: this.aero.mass,
      inverseInertia: { x: this.aero.invIyy, y: this.aero.invIzz, z: this.aero.invIxx },
      cg: this.aero.cg,
      damage: this.gear.bodyDamage,
      dt: this.obstacleContactDt ?? this.physicsDt,
      time: this.obstacleContactClock ?? 0,
      scale: detector.airframeScale ?? 1,
    });
    if (outcome.fatal || outcome.quiet) return outcome;
    if (outcome.dented) {
      detector.applyProbeDeformation?.((point, out) => state.offsetAt(point, out));
      // The drawn model follows once per frame, however many substeps dented it.
      this.aircraftDentsPending = true;
    }
    if (this.telemetry) {
      this.telemetry.obstacleContact = {
        type: crash.type, part: crash.contact.probeId, zone: outcome.zone, fresh: outcome.fresh,
        damage: outcome.damage, closing: outcome.closing, impulse: outcome.impulse,
      };
    }
    if (outcome.stateChanged) this.audio?.playStructuralSnap?.(structuralSnapSeverity({ type: 'bodyDamage', state: outcome.state }));
    // A scrape that carries on from the last step is the same strike: cue it once.
    if (!outcome.fresh) return outcome;
    if (this.demoDirector?.isActive) this.demoDirector.stop();
    this.showToast?.(() => t('notice.obstacleGraze', {
      part: t(`body.part.${outcome.zone}`),
      obstacle: t(crash.type === 'TREE' ? 'notice.obstacle.tree' : 'notice.obstacle.building'),
    }));
    this.audio?.playBodyContactKnock?.(bodyContactKnockSeverity([{ sinkRate: Math.max(outcome.closing ?? 0, (outcome.speed ?? 0) * 0.1) }]));
    this.explosionSystem?.spawnGrazeContact?.(crash, this.linearVelocity, outcome);
    this.cameraSystem?.addTrauma?.(Math.min(0.6, 0.15 + (outcome.impulse ?? 0) / (this.aero.mass * 4)));
    return outcome;
  }

  resolveBodyPenetration() {
    const core = this.ensurePhysicsCore();
    const { getGroundHeight, getGroundNormal } = this.ensureGroundSurfaceQueries();
    core.resolveBodyPenetration(getGroundHeight, getGroundNormal);
  }

  /** Physics stops writing body contacts after a crash or teleport; do not let the last slide play on. */
  releaseBodyScrape() {
    if (this._bodyScrape) this._bodyScrape.level = 0;
  }

  triggerCrash(crashResult, impactVelocity = this.linearVelocity) {
    if (this.isCrashed) return;
    this.isCrashed = true;
    this.releaseBodyScrape();
    this.flightWarnings.reset();
    this.telemetry.warnings = [];
    this.crashResult = crashResult;
    trackFlightCrash({
      airport: this.activeAirport,
      aircraft: this.currentAircraftId,
      scenario: this.lastPresetType,
      crashResult,
      speedKnots: this.telemetry?.iasKnots,
    });

    // One seed for the whole crash scene (#1383): ignition, breakup and
    // aftermath. The replay marker keeps it, with what else the scene needs.
    const time = this.totalSimTime ?? 0;
    const seed = aftermathSeed(crashResult.point, time);
    // Whether the fuel catches (#1382): the fuel aboard, how hard and how
    // steeply it went in, and a tank already burning from a hit.
    const ignition = resolveCrashIgnition(crashResult, impactVelocity, {
      fuel: fuelShare(this.engines),
      tankHit: Boolean(this.playerLocalizedDamage?.burning),
      seed,
    });
    crashResult.seed = seed;
    crashResult.fuel = ignition.fuel;
    crashResult.ignited = ignition.ignited;
    crashResult.impactVelocity = impactVelocity.toArray();
    // The breakup slices the airframe where it is drawn.
    crashResult.wreckPose = {
      position: this.aircraft.group.position.toArray(),
      quaternion: this.aircraft.group.quaternion.toArray(),
    };

    // Procedural Audio: detonation plus the struck surface (tree crunch,
    // structural snap, water slap/spray/hiss), scaled by the same impact speed.
    // Fuel that did not catch makes no detonation.
    this.audio.playExplosion(crashResult.type === 'WATER',
      { ...crashImpactCue(crashResult, impactVelocity), ignited: ignition.ignited });

    // Burst, breakup and aftermath, as a replay stages them from its marker.
    this.stageCrashScene(crashResult, impactVelocity);
    this.cameraSystem.beginCrashView(this.aircraftBreakup);

    // 4. Catastrophic Camera Trauma Shake
    this.cameraSystem.addTrauma(1.0);

    // Record the outcome before stop() makes scenario.update unreachable.
    this.demoDirector?.stopForCrash(crashResult);

    // 6. Kill Engines and Damp Kinetic Energy
    this.autopilot.disengage();
    this.engines.setThrottle(0.0);
    this.controls.throttle = 0.0;
    this.linearVelocity.multiplyScalar(0.25);
    if (this.linearVelocity.y < 0) this.linearVelocity.y = 0;
    // The recorded sortie's debrief reports the collision after the crash scene (#454).
  }

  /** The crash scene from a crash record; see `stageCrashScene`. */
  stageCrashScene(crashResult, velocity, options) {
    stageCrashScene(this, crashResult, velocity, options);
  }

  /**
   * Wreckage striking the ground or sea again (#1381): dust, snow mist, sparks
   * or a splash where it struck, and one knock or slap for the hardest of the step.
   */
  presentDebrisContacts(cues) {
    let loudest = null;
    for (const cue of cues) {
      this.explosionSystem?.spawnDebrisContact?.(cue);
      if (!loudest || cue.closing > loudest.closing) loudest = cue;
    }
    if (loudest) {
      this.audio?.playDebrisContact?.(bodyContactKnockSeverity([{ sinkRate: loudest.closing }]), loudest.surface);
    }
  }

  clearCrashState() {
    this.crashDebriefRemaining = null;
    this.releaseBodyScrape();
    this.isCrashed = false;
    this.crashResult = null;
    this.playerDamage = 0;
    this.playerLocalizedDamage = null;
    this.obstacleContact?.reset();
    this.collisionDetector?.resetProbeDeformation?.();
    this.aircraftDents?.reset();
    this.aircraftDentsPending = false;
    if (this.telemetry) this.telemetry.obstacleContact = null;
    // A local reset clears its whole crash scene at once (#1383); only remote
    // aircraft keep their wreck smoke for its 30 s.
    this.explosionSystem?.clear?.({ keepRemote: true });
    this.crashAftermath?.clear();
    this.aircraftBreakup?.aircraft?.resetCrashVisuals?.();
    this.aircraftBreakup?.clear?.();
    this.cameraSystem?.endCrashView?.();
    if (this.aircraft?.group) this.aircraft.group.visible = true;
    this.aircraft?.resetCrashVisuals?.();
    this.audio?.reset?.();
    this.waterDitching?.reset?.();
    this.waterDitchingNoticed = false;
    this.waterSinkingNoticed = false;
    this.waterSubmergedNoticed = false;
    this.pilotPhysiology?.reset?.();
    this.pilotPhysiologyFx?.reset?.();
    this.gForceFilter?.reset();
    if (this.telemetry) {
      this.telemetry.pilot = this.pilotPhysiology ? this.pilotPhysiology.getSnapshot() : {
        gZ: 1.0, consciousness: 1.0, responsiveness: 1.0, isGLOC: false,
        blackout: 0, redout: 0, tunnelVision: 0, grayout: 0, blur: 0, glocIncidents: 0, gFatigueSeconds: 0
      };
    }
  }

  resetCrash() {
    if (this.devRunner.active) { this.devRunner.restart(); return; }
    if (this.bridgeFlight?.active) { this.setPreset('bridge'); return; }
    this.clearCrashState();
    this.setPreset('runway');
    this.showToast(() => t(this.activeAirport === 'jeju'
      ? 'jeju.repaired' : this.activeAirport === 'incheon'
      ? 'incheon.repaired' : 'aircraft.repaired.restarted.on.runway.09l'));
  }

  exitCrashToLobby() {
    if (this.devRunner.active) {
      this.devRunner.stop();
      this.gameFlow.returnToLobby(true);
      return;
    }
    if (!this.isCrashed) return;
    this.gameFlow.returnToLobby(true);
  }

  /**
   * Deterministic Simulation Step (for automated test harness & replay)
   * Runs the exact 120Hz physics substepping for the requested duration in simulation time.
   * @param {number} simSeconds 
   * @returns {object} updated telemetry state
   */
  stepSimulation(simSeconds) {
    if (this.multiplayer?.modalOpen || this.multiplayer?.room?.session.state === 'starting') return this.telemetry;
    if (this.gameFlow.state === FLOW.DEBRIEF) return this.telemetry;
    if (this.devRunner.active && this.gameFlow.isPhysicsFrozen()) return this.telemetry;
    this.devRunner.updatePreparation(0);
    this.activePoseDriver()?.update(simSeconds);
    const numSubsteps = Math.max(1, Math.round(simSeconds * this.physicsHz));
    for (let i = 0; i < numSubsteps; i++) {
      if (this.devRunner.blocksPhysics || this.gameFlow.state === FLOW.DEBRIEF) break;
      stepPhysics(this);
      this.totalSimTime += this.physicsDt;
    }
    // Deterministic stepping displays the current state without interpolation.
    // Discard render history before the real-time loop resumes.
    this.physicsAccumulator = 0;
    this.renderPose.reset(this.position, this.quaternion);
    this.updateFlightDisplays(true);
    const isCockpit = this.cameraSystem.mode === CameraSystem.MODES.COCKPIT;
    const isLookingAway = isCockpit && this.cameraSystem.isLookingAwayFromCenter();
    const isPhotoCockpit = isCockpit && this.cameraSystem.photoCockpit && this.cameraSystem.supportsPhotoCockpit && !isLookingAway;
    this.aircraft.setCockpitMode(isCockpit, !isPhotoCockpit, this.renderQuality);
    if (this.cockpitPhotoOverlay) {
      this.cockpitPhotoOverlay.enabled = isPhotoCockpit && this.cameraSystem.supportsPhotoCockpit;
      if (this.cockpitPhotoOverlay.enabled) {
        this.cockpitPhotoOverlay.update(this.telemetry);
      }
    }
    this.aircraft.update(this.physicsDt, this.telemetry);
    this.flushAircraftDents();
    this.aircraft.group.position.copy(this.position);
    this.aircraft.group.quaternion.copy(this.quaternion);
    this.aircraft.group.updateMatrixWorld(true);
    this.cameraSystem.update(this.physicsDt, this.aircraft.group, this.telemetry, (x, z) => this.currentTerrain.getHeight(x, z));
    this.foliage?.updateCityLod(this.world?.coastalLocalCamera(this.camera.position) ?? this.camera.position);
    this.foliage?.update(this.world?.coastalLocalCamera(this.camera.position) ?? this.camera.position);
    this.sky.updateSun(this.position, this.camera.position);
    this.currentAirport?.nightLighting?.update(this.sky.sunPosition.y);
    this.sky.updateCockpitSun({
      position: this.aircraft.group.position,
      quaternion: this.aircraft.group.quaternion,
      cockpitActive: isCockpit && !isPhotoCockpit && Boolean(this.aircraft?.cockpit?.usesDeckSun),
      dt: simSeconds,
      casterState: cockpitCasterState(this.aircraft.cockpit),
    });
    this.aircraft.cockpit?.syncLighting(this.sky, this.quaternion, simSeconds);
    this.water.update(simSeconds, this.camera ? this.camera.position : this.position);
    this.explosionSystem.update(simSeconds);
    if (this.isCrashed) this.cameraSystem.updateCrashView(simSeconds);
    this.tireSmokeSystem.update(simSeconds);
    this.touchControls.updateUI();
    this.diagnostics.update(simSeconds, this.telemetry);
    this.updateHUD();
    return this.telemetry;
  }

  updateFlightDisplays(force = false) {
    const isCockpit = !this.cameraSystem || this.cameraSystem.mode === this.cameraSystem.constructor.MODES?.COCKPIT;
    const modeChanged = this._lastDisplayCockpit !== isCockpit;
    this._lastDisplayCockpit = isCockpit;
    const frame = this.displayFrame ?? 0;
    this.displayFrame = frame + 1;
    // When outside cockpit, throttle canvas redraws to every 8 frames to save CPU & GPU texture bandwidth
    if (!force && !modeChanged && !isCockpit && frame % 8 !== 0) {
      return;
    }
    const hasAircraft = Boolean(this.aircraft);
    const photoOverlay = Boolean(this.cockpitPhotoOverlay?.enabled);
    const usesPfd = !hasAircraft || photoOverlay || Boolean(this.aircraft.cockpit?.pfdCanvas || this.aircraft.pfdCanvas);
    const usesNd = !hasAircraft || photoOverlay || Boolean(this.aircraft.cockpit?.ndCanvas || this.aircraft.ndCanvas);
    const usesEicas = !hasAircraft || photoOverlay || Boolean(this.aircraft.cockpit?.eicasCanvas);
    const usesIsfd = !hasAircraft || photoOverlay || Boolean(this.aircraft.cockpit?.isfdCanvas);
    const usesMcp = !hasAircraft || Boolean(this.aircraft.cockpit?.mcpCanvas);
    const usesCdu = !hasAircraft || Boolean(this.aircraft.cockpit?.cduCanvas);
    if (usesPfd && this.pfdCanvas) {
      this.pfdCanvas.updateData(this.telemetry);
      this.pfdCanvas.render();
    }
    if (usesIsfd && this.isfdCanvas) {
      this.isfdCanvas.updateData(this.telemetry);
    }
    // Initialize both screens; then spread their uploads over alternate frames.
    if (usesNd || usesEicas) {
      const both = force || modeChanged || frame === 0;
      if (usesNd && this.ndCanvas && (both || !usesEicas || frame % 2 === 0)) {
        this.ndCanvas.updateData(this.telemetry);
        this.ndCanvas.render();
      }
      if (usesEicas && this.eicasCanvas && (both || !usesNd || frame % 2 === 1)) {
        this.eicasCanvas.updateData(this.telemetry);
        this.eicasCanvas.render();
      }
    }
    if (usesMcp && this.mcpCanvas) this.mcpCanvas.updateData(this.telemetry);
    if (usesCdu && this.cduCanvas) this.cduCanvas.updateData(this.telemetry);
    if (this.aircraft?.hudCanvas) {
      this.aircraft.hudCanvas.updateData(this.telemetry);
      this.aircraft.hudCanvas.render();
    }
  }

}

export function installPhysicsIntegrator(TargetClass) {
  for (const key of Object.getOwnPropertyNames(PhysicsIntegratorMethods.prototype)) {
    if (key !== "constructor") {
      Object.defineProperty(
        TargetClass.prototype,
        key,
        Object.getOwnPropertyDescriptor(PhysicsIntegratorMethods.prototype, key),
      );
    }
  }
}
