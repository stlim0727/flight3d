import { VisualFighterPilot } from '../persona/VisualFighterPilot.js';
import { radioChannel } from '../persona/visualTactics.js';
import { BombFlight } from './BombFlight.js';
import { advanceWingLoss, applyLocalizedHit, classifyLocalizedHit, createLocalizedDamage, damageRoll, localizedFireDamage } from '../physics/localizedCombatDamage.js';
import { decideBandit } from '../pilot/BanditPilot.js';
import { PilotPerception } from '../pilot/PilotPerception.js';
import { TerrainPerception } from '../pilot/TerrainPerception.js';
import { combatSkill, evasionDemand } from '../pilot/CombatSkills.js';
import * as THREE from 'three';
import { ChaffDispenser } from './Chaff.js';
import { FlareDispenser } from './Flare.js';
import { BanditThreatResponse } from './BanditThreatResponse.js';
import { fuzeClosestApproach } from './MissileFuze.js';
import { MissileSeeker, seekerCanObserve } from './MissileSeeker.js';
import { sampleEngineInfrared } from './InfraredSignal.js';
import { MissileFlightModel } from './MissileFlightModel.js';
import { BanditFlightModel } from './BanditFlightModel.js';
import { Atmosphere } from '../physics/Atmosphere.js';
import { separationGuidance, sweptAircraftContact, trafficShape } from '../physics/squadronTraffic.js';
import { RWRSystem } from '../systems/RWRSystem.js';
import {
  addDamage,
  applyBlastZoneDamage,
  applyZoneDamage,
  blastDamage,
  classifyHitZone,
  combatDamageState,
  createDamageZones,
  toBodyOffset,
} from '../physics/combatDamage.js';
import { VulcanCannon, M61A1_VULCAN, buildGunSpec } from './VulcanCannon.js';
import { F16_MISSILE_STATIONS, MISSILE_TYPES } from './missileSpecs.js';
import { resolveAircraftConfig } from '../config/aircraftConfigs.js';
import {
  SquadronDogfightPilot, DOGFIGHT_SAMPLE_SEC, canFightDogfight, pilotNoiseSeed,
} from '../persona/SquadronDogfight.js';
import { AddonFormationPilot } from '../persona/AddonFormationPilot.js';
import { formationPilotProgramKey } from '../addons/runtime/formationPilotProgram.js';
import { SquadronBomberPilot } from '../persona/SquadronBomber.js';
import { formationSlotWorldPositions } from './formationLayout.js';
import { wgs84ToLocal } from '../geospatial/TileCoordinateSystem.js';
import { configureAntiAirBatteries, stepAntiAirDefense } from './AntiAirDefense.js';

const LOCK_SECONDS = 0.75;
const UNLOCK_SECONDS = 0.9;
export const BANDIT_RESPAWN_SECONDS = 20;
export const DEFAULT_BANDIT_COUNT = 1;
const DECOY_BURST_COUNT = 3;
const DECOY_BURST_INTERVAL_S = 0.25;
const DECOY_EJECT_LATERAL_MPS = 22;
const DECOY_EJECT_VERTICAL_MPS = -12;
const EVASION_CLIMB_M = 350;
const FORWARD = new THREE.Vector3(0, 0, -1);
const RIGHT = new THREE.Vector3(1, 0, 0);
const UP = new THREE.Vector3(0, 1, 0);

let nextTargetId = 0;
let nextMissileId = 0;

// Handoff from a scripted deck run to the flight model, ahead of the bow.
const LAUNCH_EXIT_CLEARANCE_M = 10;
const LAUNCH_EXIT_HEIGHT_M = 5;
const LAUNCH_EXIT_KNOTS = 85;

function terrainImpactFraction(prevPosition, position, terrainHeight) {
  if (!terrainHeight) return null;
  const samples = 8;
  const dx = position.x - prevPosition.x;
  const dy = position.y - prevPosition.y;
  const dz = position.z - prevPosition.z;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const x = prevPosition.x + dx * t;
    const y = prevPosition.y + dy * t;
    const z = prevPosition.z + dz * t;
    const ground = terrainHeight(x, z);
    if (!Number.isFinite(ground) || y <= ground + 1) {
      if (i === 0) return 0;
      let lo = (i - 1) / samples;
      let hi = t;
      for (let iter = 0; iter < 6; iter++) {
        const mid = (lo + hi) * 0.5;
        const mg = terrainHeight(prevPosition.x + dx * mid, prevPosition.z + dz * mid);
        if (!Number.isFinite(mg) || prevPosition.y + dy * mid <= mg + 1) hi = mid;
        else lo = mid;
      }
      return hi;
    }
  }
  return null;
}

/** Airborne bandit with a circular patrol. Pure state: no DOM, scene or audio. */
export class BanditTarget {
  constructor({
    callsign,
    position,
    velocity = new THREE.Vector3(),
    orbit = null,
    evasion = true,
    rwr = true,
    evasionSkill = 'legacy-break',
    pilot = decideBandit,
    aircraftId = 'F16',
    faction = 'hostile',
    groupId = null,
    allowRespawn = true,
  }) {
    this.id = ++nextTargetId;
    this.type = 'bandit';
    this.pilot = pilot;
    this.callsign = callsign;
    this.aircraftId = aircraftId;
    this.faction = faction === 'friendly' ? 'friendly' : 'hostile';
    this.groupId = groupId;
    this.allowRespawn = allowRespawn !== false;
    this.position = position.clone();
    this.velocity = velocity.clone();
    this.prevPosition = position.clone();
    this.orbit = orbit;
    this.alive = true;
    this.respawnTimer = 0;
    this.damage = 0;
    this.damageState = 'normal';
    this.localizedDamage = createLocalizedDamage(resolveAircraftConfig(this.aircraftId));
    this.damageZones = this.localizedDamage?.zones ?? createDamageZones();
    this.lastHitZone = null;
    this.hostile = this.faction !== 'friendly';
    this.radar = this.hostile;
    // Kinematic test targets are explicit hot omnidirectional emitters. Live
    // patrol aircraft publish measured engine state and use their actual attitude.
    this.infraredSignature = { enginePower: 1, heat: 1, afterburner: 0, omnidirectional: true };
    this.infraredAfterburnerLevel = 0;
    this.threatResponse = new BanditThreatResponse(evasion, { rwr });
    this.chaff = new ChaffDispenser();
    this.flare = new FlareDispenser();
    this.evasionSkill = combatSkill('evasion', evasionSkill).id;
    this.flareThreatIds = new Set();
    this.chaffThreatIds = new Set();
    this.flareBursts = new Map();
    this.chaffBursts = new Map();
    this.flight = null;
    this.quaternion = null;
    if (orbit) this.respawn(position, orbit);
  }

  update(dt, terrainHeight = () => 0, missiles = []) {
    this.prevPosition.copy(this.position);
    if (!this.alive) return;
    if (!this.flight) {
      // Explicit ballistic fixtures used by weapon callers have no patrol AI.
      this.position.addScaledVector(this.velocity, dt);
      return;
    }
    const steps = Math.max(1, Math.ceil(dt * 120));
    const step = dt / steps;
    let groundY = (this._cachedGroundFn === terrainHeight
      && this._cachedGroundX === this.position.x
      && this._cachedGroundZ === this.position.z)
      ? this._cachedGroundY
      : terrainHeight(this.position.x, this.position.z);
    for (let i = 0; i < steps; i++) {
      const clearance = this.position.y - groundY;
      this.threatResponse.update(step, this, missiles, terrainHeight);
      const incapacitated = this.flight.pilotPhysiology.isGLOC;
      if (incapacitated) {
        this.pendingPilotCommand = null;
        this.countermeasureRequest = null;
      }
      if (this.pilotDecisionRemaining <= 1e-9) {
        if (this.pendingPilotCommand) {
          const { controls, equipment } = this.pendingPilotCommand;
          if (this.flight.applyCommand(controls)) this.countermeasureRequest = equipment;
        }
        if (!incapacitated) {
          this.pendingPilotCommand = (this.dogfight || this.addonPilot) ? this.dogfightCommand : this.samplePilotCommand(clearance, terrainHeight);
        }
        this.pilotDecisionRemaining += 0.2;
        this.pilotSampleTick += 24;
      }
      this.pilotDecisionRemaining -= step;
      this.flight.step(step, this.damage, clearance, this.damageZones, this.localizedDamage);
      sampleEngineInfrared(this.flight.engines, this.infraredAfterburnerLevel, this.infraredSignature);
      groundY = terrainHeight(this.position.x, this.position.z);
      this._cachedGroundFn = terrainHeight;
      this._cachedGroundX = this.position.x;
      this._cachedGroundZ = this.position.z;
      this._cachedGroundY = groundY;
      if (this.position.y <= groundY + 2) {
        this.alive = false;
        this.respawnTimer = BANDIT_RESPAWN_SECONDS;
        return groundY;
      }
    }
  }

  samplePilotCommand(clearance, terrainHeight) {
    const flight = this.flight;
    const attitude = flight.euler.setFromQuaternion(flight.quaternion, 'YXZ');
    const observation = this.pilotPerception.sample({
      iasKnots: Atmosphere.msToKnots(flight.aero.ias),
      pitchDeg: THREE.MathUtils.radToDeg(attitude.x),
      rollDeg: -THREE.MathUtils.radToDeg(attitude.z),
      headingDeg: -THREE.MathUtils.radToDeg(attitude.y),
      pitchRateDegS: THREE.MathUtils.radToDeg(flight.angularVelocity.x),
      rollRateDegS: -THREE.MathUtils.radToDeg(flight.angularVelocity.z),
      altitudeFt: this.position.y / 0.3048,
      radioAltFt: clearance / 0.3048,
      vsiFpm: this.velocity.y * 60 / 0.3048,
      throttle: flight.command.throttle,
      pilot: flight.pilotPhysiology.getSnapshot(),
    }, this.pilotSampleTick);
    const orbit = this.orbit;
    const dx = this.position.x - orbit.center.x;
    const dz = this.position.z - orbit.center.z;
    const correction = Math.atan2(Math.hypot(dx, dz) - orbit.radius, Math.max(500, orbit.radius));
    const course = Math.atan2(dz, dx) + Math.sign(orbit.omega) * (Math.PI / 2 + correction);
    const response = this.threatResponse;
    const demand = evasionDemand(this.evasionSkill, {
      patrolHeading: Math.atan2(Math.cos(course), -Math.sin(course)),
      warningHeading: response.heading, weight: response.weight, integrity: 1,
      speedMps: Math.abs(orbit.radius * orbit.omega),
    });
    const altitude = observation.instruments.altitudeFt.mean;
    const radioAltitude = observation.instruments.radioAltFt;
    const desiredAltitude = (orbit.altitudeM + (this.evasionSkill === 'hold'
      ? 0 : EVASION_CLIMB_M * response.weight)) / 0.3048;
    const density = Atmosphere.getConditions(altitude * 0.3048).densityRatio;
    observation.navigation = {
      headingRad: demand.headingRad,
      altitudeFt: Math.max(desiredAltitude, radioAltitude.status === 'available'
        ? altitude + 1000 - radioAltitude.mean : desiredAltitude),
      iasKnots: Atmosphere.msToKnots(demand.speedMps * Math.sqrt(density)),
    };
    observation.terrain = this.terrainPerception.sample({
      position: this.position,
      quaternion: flight.quaternion,
      getHeight: terrainHeight,
    }, this.pilotSampleTick);
    observation.warning = response.confirmedId !== null && response.confirmedId === response.observedId
      ? { trackId: response.confirmedId, channel: response.confirmedChannel } : null;
    observation.equipment = { chaff: this.chaff.remaining, flare: this.flare.remaining };
    return this.pilot(observation);
  }

  respawn(position, orbit) {
    this.position.copy(position);
    this.prevPosition.copy(position);
    this._cachedGroundFn = null;
    this.orbit = orbit;
    this.alive = true;
    this.respawnTimer = 0;
    this.damage = 0;
    this.damageState = 'normal';
    this.localizedDamage = createLocalizedDamage(resolveAircraftConfig(this.aircraftId));
    this.damageZones = this.localizedDamage?.zones ?? createDamageZones();
    this.lastHitZone = null;
    this.threatResponse.reset();
    this.chaff.reset();
    this.flare.reset();
    this.flareThreatIds.clear();
    this.chaffThreatIds.clear();
    this.flareBursts.clear();
    this.chaffBursts.clear();
    const o = orbit;
    if (o) {
      const tangential = o.radius * o.omega;
      this.velocity.set(-Math.sin(o.angle) * tangential, 0, Math.cos(o.angle) * tangential);
    } else {
      this.velocity.set(0, 0, -180);
    }
    this.pilotPerception = new PilotPerception({ mission: 'bandit' });
    this.terrainPerception = new TerrainPerception({
      azimuthsDeg: [-20, 0, 20],
      elevationsDeg: [-10, 0, 10],
    });
    this.pendingPilotCommand = null;
    this.countermeasureRequest = null;
    this.pilotDecisionRemaining = 0;
    this.pilotSampleTick = 0;
    const aircraftConfig = resolveAircraftConfig(this.aircraftId) ?? undefined;
    this.flight = o ? new BanditFlightModel(this.position, this.velocity, { aircraftConfig }) : null;
    this.quaternion = this.flight?.quaternion ?? null;
    if (this.addonPilot) {
      this.addonPilot.reset();
      this.dogfightCommand = null;
    }
    this.infraredAfterburnerLevel = 0;
    if (this.flight) sampleEngineInfrared(this.flight.engines, 0, this.infraredSignature);
    else Object.assign(this.infraredSignature, { enginePower: 1, heat: 1, afterburner: 0, omnidirectional: true });
  }
}

/**
 * F-16 air-to-air combat: six rail stations, seeker lock progression, projected
 * PN requests, pressure-limited missile dynamics and a proximity fuse.
 * The system advances at a fixed 120 Hz irrespective of render rate.
 */
export class AirToAirMissileSystem {
  constructor({
    stations = F16_MISSILE_STATIONS,
    specs = MISSILE_TYPES,
    fixedDt = 1 / 120,
    rwr = new RWRSystem(),
    banditEvasion = true,
    banditRwr = true,
    evasionSkill = 'legacy-break',
    countermeasurePolicy = 'burst',
    banditCount = DEFAULT_BANDIT_COUNT,
    banditPilot = decideBandit,
    hellcatGuidance = null,
  } = {}) {
    this.stations = stations;
    this.specs = specs;
    this.fixedDt = fixedDt;
    this.rwr = rwr;
    this.banditEvasion = banditEvasion;
    this.banditRwr = banditRwr;
    this.banditCount = banditCount;
    this.banditPilot = banditPilot;
    this.hellcatGuidance = hellcatGuidance;
    this.evasionSkill = combatSkill('evasion', evasionSkill).id;
    this.countermeasurePolicy = combatSkill('countermeasure', countermeasurePolicy).id;
    this.cannon = new VulcanCannon();
    this.loaded = stations.map(() => true);
    this.missiles = [];
    this.bombs = [];
    this.nextBombId = 1;
    this.playerBombReleased = false;
    this.chaffClouds = [];
    this.flares = [];
    this.targets = [];
    this.selectedTargetIndex = -1;
    this.lockProgress = 0;
    this.lockedTarget = null;
    this.splashCount = 0;
    this.lastFireError = null;
    this.accumulator = 0;
    this.elapsed = 0;
    this.world = null;
    this.formationPilotPrograms = new Map();
    this.antiAirVessels = [];
    this.raid = null;
    // Scenario seed for formation pilot noise; null keeps slot-derived seeds.
    this.pilotSeed = null;
    this.nextPilotKey = 0;
    this.touchingAircraft = new Set();
    this.playerTrafficId = 'player';

    this._events = [];
    this.dogfightTick = 0;
    this.visualRadio = null;
    this.dogfightSightings = new Set();
    this.dogfightDiagnostics = new Map();
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._los = new THREE.Vector3();
    this._rel = new THREE.Vector3();
    this._omega = new THREE.Vector3();
    this._rhat = new THREE.Vector3();
    this._lateral = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._r0 = new THREE.Vector3();
    this._launchPos = new THREE.Vector3();
  }

  reset() {
    this.loaded.fill(true);
    this.bombs.length = 0;
    this.nextBombId = 1;
    this.playerBombReleased = false;
    this.missiles.length = 0;
    this.chaffClouds.length = 0;
    this.flares.length = 0;
    for (const target of this.targets) target.addonPilot?.dispose();
    this.targets.length = 0;
    this.selectedTargetIndex = -1;
    this.lockProgress = 0;
    this.lockedTarget = null;
    this.splashCount = 0;
    this.lastFireError = null;
    this.accumulator = 0;
    this.elapsed = 0;
    this.cannon.reset();
    this.formationPilotPrograms = new Map();
    this.antiAirVessels = [];
    this.raid = null;
    this.raidPlayer = null;
    this.pilotSeed = null;
    this.nextPilotKey = 0;
    this.playerTrafficId = 'player';
    this.touchingAircraft.clear();
    this.dogfightTick = 0;
    this.visualRadio = null;
    this.dogfightSightings = new Set();
    this.dogfightDiagnostics = new Map();
    this.rwr.reset();
    this._events.length = 0;
  }

  /** Ground-crew turnaround: full rails and a full gun magazine, no new sortie. */
  rearm() {
    this.loaded.fill(true);
    this.cannon.reload();
  }

  setGunTrigger(pressed) {
    this.cannon.setTrigger(pressed);
  }

  get remaining() {
    return this.loaded.reduce((count, loaded) => count + (loaded ? 1 : 0), 0);
  }

  get totalStations() {
    return this.stations.length;
  }

  nextMissileType() {
    const index = this.loaded.findIndex(Boolean);
    return index < 0 ? null : this.specs[this.stations[index].type];
  }

  selectedTarget() {
    const target = this.targets[this.selectedTargetIndex];
    return target?.alive ? target : null;
  }

  selectNextTarget() {
    if (!this.targets.length) return null;
    const start = Math.max(0, this.selectedTargetIndex);
    for (let offset = 1; offset <= this.targets.length; offset++) {
      const index = (start + offset) % this.targets.length;
      const target = this.targets[index];
      if (!target.alive) continue;
      this.selectedTargetIndex = index;
      this.lockProgress = 0;
      this.lockedTarget = null;
      return target;
    }
    return null;
  }

  /** Select by target object or id; used by tests and remote-target integration. */
  selectTarget(targetOrId) {
    const id = typeof targetOrId === 'object' ? targetOrId?.id : targetOrId;
    const index = this.targets.findIndex(target => target.id === id);
    if (index < 0) return null;
    this.selectedTargetIndex = index;
    this.lockProgress = 0;
    this.lockedTarget = null;
    return this.targets[index];
  }

  /** Direct target injection for tests or remote aircraft. */
  addTarget(target) {
    this.targets.push(target);
    if (this.selectedTargetIndex < 0 || !this.selectedTarget()?.alive) this.selectedTargetIndex = this.targets.length - 1;
    return target;
  }

  clearTargets() {
    this.playerTrafficId = 'player';
    this.touchingAircraft.clear();
    for (const target of this.targets) target.addonPilot?.dispose();
    this.targets.length = 0;
    this.selectedTargetIndex = -1;
    this.lockProgress = 0;
    this.lockedTarget = null;
  }

  removeTarget(target, { playerTakeover = false } = {}) {
    const index = this.targets.indexOf(target);
    if (index < 0) return false;
    if (playerTakeover) {
      this.playerTrafficId = target.id;
      this.playerBombReleased = target.bomber?.releasedAt != null || target.addonPilot?.releasedAt != null;
      this.raidPlayer = { groupId: target.groupId, callsign: target.callsign };
    }
    const previouslySelected = this.targets[this.selectedTargetIndex] ?? null;
    target.addonPilot?.dispose();
    this.targets.splice(index, 1);
    if (this.lockedTarget === target) {
      this.lockedTarget = null;
      this.lockProgress = 0;
    }
    if (previouslySelected === target) {
      this.selectedTargetIndex = this.targets.findIndex(item => item.alive && item.hostile !== false);
      this.lockProgress = 0;
      this.lockedTarget = null;
    } else if (previouslySelected) {
      this.selectedTargetIndex = this.targets.indexOf(previouslySelected);
    } else {
      this.selectedTargetIndex = -1;
    }
    return true;
  }

  getInFlightMissiles() {
    return this.missiles.filter(m => m.alive);
  }

  setAntiAirVessels(vessels) {
    this.antiAirVessels = vessels ?? [];
    configureAntiAirBatteries(this.antiAirVessels);
  }

  /**
   * @param {number} dt render delta
   * @param {{active:boolean, position:THREE.Vector3, velocity:THREE.Vector3,
   *   quaternion:THREE.Quaternion, onGround:boolean, terrainHeight?:Function}} world
   * @returns {Array<object>} events for audio, HUD and effects
   */
  update(dt, world) {
    this.world = world;
    this.trafficPlayer = world?.formationsActive && !world.spectator && world.position && world.velocity && world.quaternion
      ? { id: this.playerTrafficId, alive: true, position: new THREE.Vector3(), prevPosition: new THREE.Vector3(),
        velocity: world.velocity, damage: world.playerDamage ?? 0,
        quaternion: world.quaternion, shape: trafficShape(resolveAircraftConfig(world.playerAircraftId)) }
      : null;
    // A carrier raid records its outcome independently of the spectator flight.
    const freezeSpectator = world?.spectatorFinished && !this.raid;
    if (!freezeSpectator) this.elapsed += dt;
    if (!world?.active) {
      this.cannon.setTrigger(false);
      this.rwr.reset();
      if (world?.formationsActive || world?.spectator) {
        if (freezeSpectator) return this._events.splice(0);
        if (dt > 0) {
          this.accumulator += dt;
          while (this.accumulator >= this.fixedDt) {
            this._stepBombs(this.fixedDt, world, this._events);
            this._stepFormations(this.fixedDt, world, this._events);
            this._stepAntiAir(this.fixedDt, this._events);
            this.accumulator -= this.fixedDt;
          }
        }
        return this._events.splice(0);
      }
      if (this.targets.length || this.missiles.length) {
        this.missiles.length = 0;
        this.clearTargets();
      }
      this.chaffClouds.length = 0;
      this.flares.length = 0;
      this.cannon.clearBullets();
      if (this.bombs.length && !world?.bombsDisabled) this._advanceBombs(dt, world);
      else {
        this.bombs.length = 0;
        this.accumulator = 0;
      }
      return this._events.splice(0);
    }

    if (dt <= 0) {
      // A frozen frame must not leave the gun's visual/audio firing flag latched.
      this.cannon.firing = false;
      return this._events.splice(0);
    }

    this._ensureTargets(world);
    this.accumulator += dt;
    while (this.accumulator >= this.fixedDt) {
      this._stepBombs(this.fixedDt, world, this._events);
      this._step(this.fixedDt, world, this._events);
      this.accumulator -= this.fixedDt;
    }
    this.rwr.update(dt, {
      position: world.position,
      quaternion: world.quaternion,
      threats: this.targets.filter(target => target.alive),
      incoming: this.missiles.filter(missile => missile.targetIsPlayer && missile.alive),
    });
    return this._events.splice(0);
  }

  releasePlayerBomb(world) {
    const spec = resolveAircraftConfig(world?.playerAircraftId)?.weapons?.bomb;
    if (!spec || !world.playerBombsActive || world.onGround || this.playerBombReleased) return false;
    this.playerBombReleased = true;
    this._releaseBomb(world, spec, 'player', null, this._events);
    return true;
  }

  _releaseBomb(aircraft, spec, source, targetRef, events) {
    const bomb = new BombFlight(aircraft, spec);
    bomb.aircraftId = spec?.aircraftId ?? aircraft.aircraftId ?? aircraft.id ?? null;
    bomb.id = this.nextBombId++;
    this.bombs.push(bomb);
    events.push({ type: 'bombRelease', bombId: bomb.id, source, targetRef, position: bomb.position.clone(), timeSec: this.elapsed });
  }

  _advanceBombs(dt, world) {
    this.accumulator += dt;
    while (this.accumulator >= this.fixedDt) {
      this._stepBombs(this.fixedDt, world, this._events);
      this.accumulator -= this.fixedDt;
    }
  }

  _stepBombs(dt, world, events) {
    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const bomb = this.bombs[i];
      const position = bomb.step(dt, world?.terrainHeight, world?.bombWaterHeight);
      if (!position) continue;
      this.bombs.splice(i, 1);
      const waterHeight = world?.bombWaterHeight?.(position.x, position.z);
      const water = Number.isFinite(waterHeight) && position.y === waterHeight;
      events.push({ type: 'bombImpact', bombId: bomb.id, position, velocity: bomb.velocity, surface: true, water, timeSec: this.elapsed });
    }
  }

  fire(world = this.world) {
    this.lastFireError = null;
    if (!world?.active) {
      this.lastFireError = 'inactive';
      return null;
    }
    if (world.onGround) {
      this.lastFireError = 'ground';
      return null;
    }
    const stationIndex = this.loaded.findIndex(Boolean);
    if (stationIndex < 0) {
      this.lastFireError = 'empty';
      return null;
    }
    const station = this.stations[stationIndex];
    const spec = this.specs[station.type];
    this._forward.copy(FORWARD).applyQuaternion(world.quaternion);
    this._up.copy(UP).applyQuaternion(world.quaternion);
    this._launchPos.set(...station.position).applyQuaternion(world.quaternion).add(world.position);
    const velocity = world.velocity.clone()
      .addScaledVector(this._forward, 22)
      .addScaledVector(this._up, -3);
    const target = this.lockedTarget?.alive ? this.lockedTarget : null;
    const launchLocked = Boolean(this.lockedTarget?.alive && this.lockProgress >= 1);
    const selected = this.selectedTarget();
    const quaternion = new THREE.Quaternion().setFromUnitVectors(FORWARD, this._dir.copy(velocity).normalize());
    const missile = {
      id: ++nextMissileId,
      stationIndex,
      stationId: station.id,
      typeId: station.type,
      spec,
      position: this._launchPos.clone(),
      prevPosition: this._launchPos.clone(),
      velocity,
      quaternion,
      target,
      targetIsPlayer: false,
      source: 'player',
      flight: new MissileFlightModel(),
      seeker: new MissileSeeker(spec),
      propellant: 1,
      age: 0,
      alive: true,
      firedAt: this.elapsed,
      launchPosition: this._launchPos.clone(),
      launchVelocity: velocity.clone(),
      launchLocked,
      launchLockProgress: this.lockProgress,
      launchTargetId: target?.id ?? (selected?.id ?? null),
      launchTargetCallsign: target?.callsign ?? (selected?.callsign ?? null),
      closestApproaches: {},
      lastGuidance: { active: false, reason: null, losAngleDeg: null, rangeM: null },
      _lastGuidanceLosAngleDeg: null,
      _lastGuidanceRangeM: null,
      finalOutcome: null,
    };
    if (target) missile.seeker.seed(target, missile, world);
    missile.target = missile.seeker.target;
    this.loaded[stationIndex] = false;
    this.missiles.push(missile);
    this._events.push({
      type: 'launch',
      missile,
      timeSec: this.elapsed,
      locked: launchLocked,
      lockProgress: this.lockProgress,
      target: missile.target,
    });
    return missile;
  }

  getHudState() {
    const target = this.selectedTarget();
    const nextType = this.nextMissileType();
    let rangeM = 0;
    let closureMps = 0;
    if (target && this.world?.position) {
      this._r0.copy(target.position).sub(this.world.position);
      rangeM = this._r0.length();
      if (rangeM > 1e-3) {
        this._rel.copy(target.velocity).sub(this.world.velocity);
        closureMps = -this._r0.dot(this._rel) / rangeM;
      }
    }
    return {
      remaining: this.remaining,
      total: this.totalStations,
      splash: this.splashCount,
      lockProgress: this.lockProgress,
      locked: Boolean(this.lockedTarget?.alive && this.lockProgress >= 1),
      lockedTarget: this.lockedTarget?.alive ? this.lockedTarget : null,
      selectedTarget: target,
      nextMissileType: nextType,
      rangeM,
      closureMps,
      infraRed: nextType ? nextType.fox === 2 : true,
      rwr: this.rwr.state(),
      missilesInFlight: this.missiles.length,
      gun: {
        rounds: this.cannon.rounds,
        capacity: this.cannon.capacity,
        firing: this.cannon.firing,
        bullets: this.cannon.bullets.length,
        aim: target ? this.cannon.aimPoint(this.world, target) : null,
      },
    };
  }

  setGunSpec(spec) {
    this.cannon.setSpec(spec ?? M61A1_VULCAN);
  }

  /**
   * Spawn a declarative formation (friendly or hostile) using any registered
   * aircraft config. Returns the newly added BanditTarget instances.
   */
  spawnFormation(formation, { origin = null, slotOffset = 0, spawnCount } = {}) {
    if (!formation?.start) return [];
    let centerX = formation.start.x ?? 0;
    let centerZ = formation.start.z ?? 0;
    if (origin && Number.isFinite(formation.start.latitude) && Number.isFinite(formation.start.longitude)) {
      [centerX, centerZ] = wgs84ToLocal(formation.start.latitude, formation.start.longitude, origin);
    }
    const speedMps = Number.isFinite(formation.start.speedKnots)
      ? formation.start.speedKnots * 0.514444
      : 110;
    const slots = formationSlotWorldPositions({
      centerX,
      centerZ,
      altitudeM: formation.start.altitudeM ?? 1200,
      headingDeg: formation.start.headingDeg ?? 0,
      speedMps,
      count: spawnCount ?? formation.count ?? 4,
      pattern: formation.pattern ?? 'finger-four',
    });
    const radius = Number.isFinite(formation.orbitRadiusM) && formation.orbitRadiusM > 100
      ? formation.orbitRadiusM
      : 1200;
    const spawned = [];
    const instantiate = formation.pilotProgram
      && this.formationPilotPrograms.get(formationPilotProgramKey(formation.pilotProgram));
    if (formation.pilotProgram && !instantiate) throw new Error('formation-pilot-program-not-loaded');
    const pilotProfile = formation.pilotProfile;
    const pilotKind = formation.pilotKind ?? pilotProfile?.pilotKind ?? formation.task;
    const course = THREE.MathUtils.degToRad(formation.start.headingDeg ?? 0);
    for (const slot of slots) {
      const pos = new THREE.Vector3(slot.position.x, slot.position.y, slot.position.z);
      const vel = new THREE.Vector3(slot.velocity.x, slot.velocity.y, slot.velocity.z);
      const right = new THREE.Vector3(-vel.z, 0, vel.x).normalize();
      const center = pos.clone().addScaledVector(right, radius);
      const angle = Math.atan2(pos.z - center.z, pos.x - center.x);
      const targetAircraftId = formation.aircraftId ?? 'F16';
      const formationPilot = targetAircraftId === 'F16'
        ? this.banditPilot
        : (obs) => {
          const nav = obs?.navigation ?? {};
          const inst = obs?.instruments ?? {};
          const currentHdgRad = ((inst.headingDeg?.mean ?? 0) * Math.PI) / 180;
          const desiredHdgRad = nav.headingRad ?? currentHdgRad;
          const hdgErr = Math.atan2(Math.sin(desiredHdgRad - currentHdgRad), Math.cos(desiredHdgRad - currentHdgRad));
          const targetBankDeg = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(hdgErr) * 1.4, -30, 30);
          const rollErr = targetBankDeg - (inst.rollDeg?.mean ?? 0);
          const altErrFt = (nav.altitudeFt ?? inst.altitudeFt?.mean ?? 3000) - (inst.altitudeFt?.mean ?? 3000);
          const targetPitchDeg = THREE.MathUtils.clamp(altErrFt * 0.015, -10, 12);
          const pitchErr = targetPitchDeg - (inst.pitchDeg?.mean ?? 0);
          const speedErrKt = (nav.iasKnots ?? inst.iasKnots?.mean ?? 110) - (inst.iasKnots?.mean ?? 110);
          return {
            controls: {
              aileron: THREE.MathUtils.clamp(rollErr * 0.03, -0.6, 0.6),
              elevator: THREE.MathUtils.clamp(pitchErr * 0.04, -0.5, 0.5),
              rudder: 0,
              throttle: THREE.MathUtils.clamp(0.65 + speedErrKt * 0.015, 0.2, 1),
              brakes: 0,
            },
            equipment: null,
          };
        };
      const target = new BanditTarget({
        callsign: pilotProfile?.visualTactic && formation.count === 1 && /-\d+$/.test(formation.id)
          ? formation.id.toUpperCase().replace(/-(\d+)$/, ' $1')
          : `${(formation.id ?? 'FLIGHT').toUpperCase()} ${slotOffset + slot.index + 1}`,
        position: pos,
        velocity: vel,
        aircraftId: targetAircraftId,
        faction: formation.faction ?? 'hostile',
        groupId: formation.id ?? null,
        allowRespawn: Boolean(formation.respawn),
        evasion: this.banditEvasion,
        pilot: formationPilot,
        evasionSkill: this.evasionSkill,
        rwr: this.banditRwr,
        orbit: {
          center,
          radius,
          angle,
          omega: speedMps / radius,
          altitudeM: pos.y,
        },
      });
      if (instantiate) {
        const key = Math.max(this.nextPilotKey, this.targets.length) + 1;
        this.nextPilotKey = key;
        target.dogfightKey = key;
        target.addonPilot = new AddonFormationPilot(instantiate, formation, slotOffset + slot.index,
          pilotNoiseSeed(this.pilotSeed, key), course, pos.y, speedMps);
      } else if (pilotKind === 'bomber' && pilotProfile?.aircraftId === targetAircraftId) {
        const key = Math.max(this.nextPilotKey, this.targets.length) + 1;
        this.nextPilotKey = key;
        target.dogfightKey = key;
        const noiseSeed = pilotNoiseSeed(this.pilotSeed, key);
        target.bomber = new SquadronBomberPilot(pilotProfile, slotOffset + slot.index, noiseSeed, course,
          pos.y, speedMps, pos.clone().sub(slots[0].position), formation.strikeTarget ?? null);
        target.bomber.setTarget({ raidVessel: this.raidVessel, vessels: this.world?.vessels ?? this.vessels }, this);
        target.dogfight = target.bomber;
        target.pilotPerception = new PilotPerception({ mission: 'bandit', sensorSeed: noiseSeed });
      } else if (pilotProfile?.aircraftId === targetAircraftId) {
        const key = Math.max(this.nextPilotKey, this.targets.length) + 1;
        this.nextPilotKey = key;
        target.dogfightKey = key;
        const noiseSeed = pilotNoiseSeed(this.pilotSeed, key);
        const args = [pilotProfile, slotOffset + slot.index, noiseSeed, course,
          pos.y, speedMps, pos.clone().sub(slots[0].position)];
        target.dogfight = pilotProfile.visualTactic
          ? new VisualFighterPilot(this.visualRadio ??= radioChannel(), ...args)
          : new SquadronDogfightPilot(...args);
        target.dogfight.intercept = formation.role === 'intercept';
        target.dogfight.escort = formation.role === 'escort';
        // Single-aircraft formations have no second slot to distribute assignments.
        if ((formation.count ?? 4) === 1) target.dogfight.assignmentIndex = key - 1;
        target.pilotPerception = new PilotPerception({ mission: 'bandit', sensorSeed: noiseSeed });
        const guns = resolveAircraftConfig(targetAircraftId)?.weapons?.guns;
        if (guns?.length) target.dogfightCannon = new VulcanCannon(buildGunSpec(guns));
      }
      this.targets.push(target);
      if (this.selectedTargetIndex < 0 && target.hostile) {
        this.selectedTargetIndex = this.targets.length - 1;
      }
      spawned.push(target);
    }
    return spawned;
  }

  _prepareDogfightStep(dt, world) {
    if (this.targets.some(target => target.dogfight || target.addonPilot)) {
      const ticksPerSample = Math.round(DOGFIGHT_SAMPLE_SEC / dt);
      if (this.dogfightTick % ticksPerSample === 0) {
        const sample = this.dogfightTick / ticksPerSample;
        this._sampleSquadrons(world, sample);
        this._sampleAddonPilots(world, sample);
      }
      this.dogfightTick++;
    }
  }

  _updateCombatAircraft(target, dt, world, events) {
    if (target.alive && advanceWingLoss(target.localizedDamage, dt)) {
      target.damage = 1;
      target.damageState = combatDamageState(1);
      this._finishDamageKill(target, events, { source: 'wingLoss' });
    }
    const fireDamage = localizedFireDamage(target.localizedDamage, dt);
    if (fireDamage > 0 && target.alive) {
      target.damage = addDamage(target.damage, fireDamage);
      target.damageState = combatDamageState(target.damage);
      if (target.damage >= 1) this._finishDamageKill(target, events, { source: 'fuelFire', ignitionSource: target.localizedDamage.ignitionSource ?? null });
    }
    const surfaceY = target.update(dt, world.terrainHeight, this.missiles);
    if (surfaceY !== undefined) {
      events.push({
        type: 'aircraftTerrainContact', source: 'terrain', target,
        position: target.position.clone(), surfaceY,
      });
    }
  }

  _stepFormations(dt, world, events) {
    this._prepareDogfightStep(dt, world);
    for (const target of this.targets) this._updateCombatAircraft(target, dt, world, events);
    this._stepAircraftContacts(dt, world, events);
    this._stepDogfightGuns(dt, world, events);
    this._stepAddonPilotRelease(events);
    this._stepBomberRelease(events);
    this._advanceRaid(dt, world);
  }

  _sampleAddonPilots(world, sample) {
    const time = sample * DOGFIGHT_SAMPLE_SEC;
    for (const target of this.targets) {
      const pilot = target.addonPilot;
      if (!target.alive || !pilot) continue;
      const proposal = pilot.sample(target, this.targets, world, sample, time);
      if (proposal) target.dogfightCommand = proposal;
    }
  }

  _stepAddonPilotRelease(events) {
    for (const target of this.targets) {
      const pilot = target.addonPilot;
      if (!pilot?.release || !target.alive || pilot.releasedAt !== null || !pilot.reference
        || target.flight.pilotPhysiology.isGLOC || target.position.y <= pilot.reference.y) continue;
      pilot.releasedAt = this.elapsed;
      pilot.mode = 'egress';
      this._releaseBomb(target, resolveAircraftConfig(target.aircraftId)?.weapons?.bomb,
        target, pilot.strike, events);
    }
  }

  _stepBomberRelease(events) {
    for (const target of this.targets) {
      const pilot = target.bomber;
      if (!pilot || !target.alive || pilot.releasedAt !== null) continue;
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(target.quaternion);
      const self = { position: target.position, heading: Math.atan2(forward.x, -forward.z), key: target.dogfightKey };
      if (!pilot.releaseDecision(self, this.elapsed)) continue;
      this._releaseBomb(target, resolveAircraftConfig(target.aircraftId)?.weapons?.bomb,
        target, pilot.strike, events);
      const attacker = this.raid?.attackers?.find(item => item.id === pilot.strike?.id);
      if (attacker?.payload && this.raid.status === 'active') {
        attacker.payload = false;
        attacker.phase = 'leaving';
        this.raid.tokens.push({ kind: 'payload', source: attacker.id, target: this.raid.rules.vesselId,
          created: this.raid.turn, due: this.raid.turn + 2, success: true, result: null });
        this.raid.record('released', attacker.id, this.raid.rules.vesselId, 'hostile');
      }
    }
  }

  _stepAircraftContacts(dt, world, events) {
    if (!world.formationsActive && !world.spectator) {
      this.touchingAircraft.clear();
      return;
    }
    const aircraft = this.targets.filter(target => target.alive && target.groupId).map(target => ({
      id: target.id, target, position: target.position, prevPosition: target.prevPosition,
      quaternion: target.quaternion, shape: trafficShape(resolveAircraftConfig(target.aircraftId)),
    }));
    const player = this.trafficPlayer;
    if (player?.alive) {
      // Player physics already advanced the render frame. Reconstruct its
      // position for this substep, without sweeping from a spectator camera.
      player.prevPosition.copy(world.position).addScaledVector(world.velocity, -this.accumulator);
      player.position.copy(player.prevPosition).addScaledVector(world.velocity, dt);
      aircraft.push(player);
    }
    const impacts = [];
    const touching = new Set();
    for (let i = 0; i < aircraft.length; i++) {
      for (let j = i + 1; j < aircraft.length; j++) {
        const a = aircraft[i], b = aircraft[j];
        const hit = sweptAircraftContact(a, b);
        if (hit) {
          const pair = [a.id, b.id].sort().join('/');
          touching.add(pair);
          if (!this.touchingAircraft.has(pair)) impacts.push({ a, b, ...hit });
        }
      }
    }
    this.touchingAircraft = touching;
    impacts.sort((a, b) => a.time - b.time);
    for (const { a, b, position } of impacts) {
      if (!(a.target ?? a).alive || !(b.target ?? b).alive) continue;
      const speed = (a.target ?? a).velocity.distanceTo((b.target ?? b).velocity);
      // Gameplay damage follows relative kinetic energy per unit mass.
      // A low-speed deck scrape remains observable at equal taxi speeds.
      const amount = Math.min(1, Math.max(0.02, (speed / 25) ** 2));
      events.push({ type: 'aircraftContact', aircraftIds: [a.id, b.id], playerInvolved: a === player || b === player,
        position, normalizedDamage: amount });
      for (const body of [a, b]) {
        if (body === player) {
          player.damage += amount;
          player.alive = player.damage < 1;
        } else this._damageTarget(body.target, amount, events, { source: 'collision', position });
      }
    }
  }

  _stepAntiAir(dt, events) {
    stepAntiAirDefense(this.antiAirVessels, this.targets, {
      elapsed: this.elapsed, dt, seed: this.pilotSeed ?? 0, events,
      applyHit: (hit, battery) => this._damageTarget(hit.target, hit.damage / (hit.integrity || 1), events, {
        source: 'antiAir', position: hit.position, velocity: hit.target.velocity,
        antiAirBattery: battery.id,
      }),
    });
  }

  _advanceRaid(dt, world) {
    const raid = this.raid;
    if (!raid) return;
    raid.advance(dt, () => {
      const vessel = world.raidVessel;
      const roster = this.targets.filter(target => target.alive && target.damage < 0.8);
      if (!world.spectator && this.raidPlayer && (world.playerDamage ?? 0) < 0.8) roster.push(this.raidPlayer);
      const members = group => roster.filter(t => t.groupId === group).map(t => t.callsign).sort();
      const onDeck = position => {
        if (!position || !vessel) return false;
        const deck = vessel.sampleDeckSurface(position.x, position.z);
        return deck && Math.abs(position.y - deck.heightM) < 12;
      };
      return { vessel, defenders: members(raid.rules.defenderGroupId), escorts: members(raid.rules.escortGroupId),
        deckBusy: (!world.spectator && onDeck(world.position)) || this.targets.some(t => t.alive && onDeck(t.position)) };
    }, (vessel, slotOffset) => {
      // The scenario script draws the deck run; flight begins just past the bow.
      const exit = vessel.bowExitWorldPose(0, LAUNCH_EXIT_CLEARANCE_M);
      if (!exit) return false;
      const formation = raid.defenderFormation;
      const start = { ...exit, altitudeM: exit.y + LAUNCH_EXIT_HEIGHT_M, speedKnots: LAUNCH_EXIT_KNOTS };
      this.spawnFormation({ ...formation, start }, { slotOffset, spawnCount: 1 });
      return true;
    });
  }

  _stepDogfightGuns(dt, world, events) {
    // Resolve in-flight rounds when a shooter has no valid opposing gun/player.
    const playerFaction = world?.playerFaction ?? 'friendly';
    const playerProxy = world?.active && world.position && world.velocity && world.quaternion
      ? {
        id: 'player',
        isPlayer: true,
        alive: true,
        faction: playerFaction,
        position: world.position,
        velocity: world.velocity,
        quaternion: world.quaternion,
        damage: world.playerDamage ?? 0,
        callsign: 'PLAYER',
      }
      : null;
    for (const target of this.targets) {
      const gun = target.dogfightCannon;
      if (!gun) continue;
      const pilot = target.dogfight;
      const time = this.dogfightTick * dt;
      gun.setTrigger(canFightDogfight(target) && !target.flight.pilotPhysiology.isGLOC
        && time < pilot.shotUntil);
      const gunWorld = {
        active: true, position: target.position, velocity: target.velocity,
        quaternion: target.quaternion, terrainHeight: world.terrainHeight,
      };
      if (!gun.trigger && !gun.firing && gun.bullets.length === 0) {
        pilot.resolveBursts(time, gun.bullets);
        continue;
      }
      const opponents = this.targets.filter(other => other.alive && other.faction !== target.faction);
      if (playerProxy && target.faction !== playerFaction) opponents.push(playerProxy);
      const rounds = gun.rounds;
      const hits = gun.update(dt, gunWorld, opponents, { includeFriendly: true, burst: pilot.burst });
      const decision = this.dogfightDiagnostics.get(target.dogfightKey)?.decisions.at(-1);
      const roundsFired = rounds - gun.rounds;
      if (pilot.burst) pilot.burst.rounds += roundsFired;
      if (decision) decision.roundsFired += roundsFired;
      for (const hit of hits) {
        if (hit.type !== 'bulletHit') continue;
        if (decision) decision.hits++;
        const key = hit.target.isPlayer ? -1 : hit.target.dogfightKey;
        if (hit.burst && hit.burst.key === key) hit.burst.hits++;
      }
      pilot.resolveBursts(time, gun.bullets);
      this._applyGunHits(hits, events, true);
    }
  }

  _sampleSquadrons(world, sample) {
    const time = sample * DOGFIGHT_SAMPLE_SEC;
    const pilots = this.targets.filter(target => target.alive && target.dogfight);
    const aircraft = pilots.map(target => {
      const attitude = target.flight.euler.setFromQuaternion(target.quaternion, 'YXZ');
      const { instruments } = target.pilotPerception.sample({
        headingDeg: -THREE.MathUtils.radToDeg(attitude.y),
        altitudeFt: target.position.y / 0.3048,
        iasKnots: Atmosphere.msToKnots(target.flight.aero.ias),
      }, sample * 24);
      return {
        key: target.dogfightKey, groupId: target.groupId, faction: target.faction, offset: target.dogfight.offset,
        position: target.position.clone(), velocity: target.velocity.clone(),
        quaternion: target.quaternion.clone(), alive: true,
        heading: THREE.MathUtils.degToRad(instruments.headingDeg.mean),
        altitude: instruments.altitudeFt.mean * 0.3048,
        iasKnots: instruments.iasKnots.mean,
        trafficRadius: trafficShape(resolveAircraftConfig(target.aircraftId)).boundingRadius,
        canFight: canFightDogfight(target),
        strikePending: Boolean(target.bomber?.strike && target.bomber.releasedAt === null),
      };
    });
    if (world?.active && world.position && world.velocity && world.quaternion) {
      const playerForward = this._forward.set(0, 0, -1).applyQuaternion(world.quaternion);
      aircraft.push({
        key: -1,
        groupId: '__player__',
        faction: world.playerFaction ?? 'friendly',
        offset: null,
        position: world.position.clone(),
        velocity: world.velocity.clone(),
        quaternion: world.quaternion.clone(),
        alive: true,
        heading: Math.atan2(playerForward.x, -playerForward.z),
        altitude: world.position.y,
        iasKnots: Atmosphere.msToKnots(world.velocity.length()),
        canFight: true,
        trafficRadius: trafficShape(resolveAircraftConfig(world.playerAircraftId)).boundingRadius,
        isPlayer: true,
      });
    }
    const traffic = [...aircraft];
    const interceptContacts = [...aircraft];
    for (const target of this.targets) {
      if (!target.alive || target.dogfight || !target.groupId) continue;
      traffic.push({ strike: Boolean(target.addonPilot?.strike), key: target.dogfightKey ?? target.id, alive: true,
        position: target.position, velocity: target.velocity, quaternion: target.quaternion,
        trafficRadius: trafficShape(resolveAircraftConfig(target.aircraftId)).boundingRadius });
      // Add-on strike aircraft fly outside the squadron pilot roster.
      if (target.addonPilot?.strike) {
        interceptContacts.push({
          key: target.dogfightKey, alive: true, faction: target.faction,
          position: target.position, velocity: target.velocity,
          strikePending: target.addonPilot.releasedAt === null,
        });
      }
    }
    if (this.trafficPlayer && !world.active) {
      traffic.push({ key: -1, alive: true, position: world.position, velocity: world.velocity,
        trafficRadius: this.trafficPlayer.shape.boundingRadius });
    }
    for (let i = 0; i < pilots.length; i++) {
      const pilot = pilots[i].dogfight;
      pilot.observe(aircraft[i], pilot.intercept ? interceptContacts : aircraft, time, sample);
    }
    for (let i = 0; i < pilots.length; i++) {
      const target = pilots[i];
      const self = aircraft[i];
      const pilot = target.dogfight;
      const groupLeader = aircraft.find(other => other.groupId === self.groupId);
      const leader = aircraft.find(other => other.groupId === self.groupId
        && other.key === self.key - 1 && pilot.slot % 2 === 1) ?? groupLeader;
      if (pilot.fresh) {
        this.dogfightSightings.add(self.faction);
        if (!pilot.profile.visualTactic && time - (pilot.lastCallAt ?? -Infinity) >= 2) {
          pilot.lastCallAt = time;
          for (const wingman of pilots) {
            if (wingman.dogfight.profile?.visualTactic || wingman === target || wingman.groupId !== self.groupId || wingman.faction !== self.faction) continue;
            const ready = time + 0.8 + wingman.dogfight.profile.reactionSec.nominal;
            wingman.dogfight.receiveCall(self.key, {
              key: pilot.contact.key, ready, expires: ready + 3, observedAt: pilot.contact.seen,
              senderPosition: self.position.clone().divideScalar(100).round().multiplyScalar(100),
              position: pilot.contact.position.clone(), velocity: pilot.contact.velocity.clone(),
            });
          }
        }
      }
      const opticalRangeM = pilot.profile?.perception?.opticalRangeM;
      const visibleLeader = leader && Number.isFinite(opticalRangeM)
        && leader.position.distanceTo(self.position) <= opticalRangeM
        ? leader : null;
      const separation = pilot.bomber ? null : separationGuidance(self, traffic, pilot.separationTurn);
      pilot.separationTurn = separation
        && { otherKey: separation.otherKey, direction: separation.direction, vertical: separation.vertical };
      const strike = pilot.escort && interceptContacts.find(other => other.faction === self.faction
        && other.strikePending && other.position.distanceTo(self.position) <= opticalRangeM);
      const regroup = !separation && !strike && !pilot.bomber && this.raid
        && pilot.raidRegroup(self, visibleLeader, time);
      const guidance = separation || regroup || pilot.guidance(self, visibleLeader, time, this._sightFor(target), strike);
      const override = !separation && !regroup && self.canFight !== false && !pilot.bomber
        && self.faction === 'friendly' && target.aircraftId === 'f6f-hellcat'
        ? this.hellcatGuidance?.({ self, pilot, guidance, time, sample }) : null;
      const { heading, altitude, speed, bankLimit, rollRateLimit, aim } = { ...guidance, ...override };
      if (separation) pilot.mode = 'separate';
      const control = pilot.profile.control;
      const terrain = world.terrainHeight?.(self.position.x, self.position.z) ?? 0;
      const command = target.flight.computeGuidance(heading - (self.heading + target.flight.euler.y),
        Math.max(terrain + 350, altitude - (self.altitude - self.position.y)), speed, {
          ...control, bankLimitDeg: Math.min(control.bankLimitDeg, bankLimit),
          ...(rollRateLimit === undefined ? {} : { rollRateLimitDegS: rollRateLimit }),
        });
      const smoothing = 1 - Math.exp(-DOGFIGHT_SAMPLE_SEC / control.smoothSeconds);
      const prior = target.dogfightCommand?.controls ?? target.flight.command;
      for (const axis of ['elevator', 'aileron', 'rudder', 'throttle']) {
        const vibration = axis === 'throttle' ? 0 : control.vibrationRms * Math.sin(sample * 2.39 + self.key * 1.67);
        command[axis] = THREE.MathUtils.clamp(THREE.MathUtils.lerp(prior[axis], command[axis], smoothing)
          + vibration, axis === 'throttle' ? 0 : -1, 1);
      }
      target.dogfightCommand = { controls: command, equipment: null };
      const trigger = !separation && override?.holdFire !== true && pilot.trigger(self, interceptContacts, aim, time, this._sightFor(target));
      if (!trigger) pilot.shotUntil = time;
      if (override?.holdFire === true) pilot.fireDecision = 'hold-fire';
      let trace = this.dogfightDiagnostics.get(self.key);
      if (!trace) {
        trace = { key: self.key, aircraftId: target.aircraftId, callsign: target.callsign,
          faction: self.faction, decisions: [], transitions: [] };
        this.dogfightDiagnostics.set(self.key, trace);
      }
      const aimError = aim && this._forward.set(0, 0, -1).applyQuaternion(self.quaternion).angleTo(aim);
      const timeSec = Number(time.toFixed(1));
      const contact = pilot.contact;
      const contactKey = contact?.key ?? null;
      const previous = trace.decisions.at(-1);
      if (previous?.mode !== pilot.mode || previous?.contactKey !== contactKey) {
        const relativeBearing = contact ? contact.bearing - self.heading : null;
        const aspect = contact && contact.velocity.length() > 10
          ? contact.bearing - Math.atan2(contact.velocity.x, -contact.velocity.z) : null;
        trace.transitions.push({
          timeSec, mode: pilot.mode, contactKey,
          reason: separation ? 'separation' : regroup ? 'raid-regroup'
            : previous && previous.contactKey !== contactKey ? 'contact-change' : 'guidance',
          rangeM: contact ? Math.round(contact.range) : null,
          bearingDeg: relativeBearing === null ? null
            : Math.round(THREE.MathUtils.radToDeg(Math.atan2(Math.sin(relativeBearing), Math.cos(relativeBearing)))),
          aspectDeg: aspect === null ? null
            : Math.round(THREE.MathUtils.radToDeg(Math.atan2(Math.sin(aspect), Math.cos(aspect)))),
          altitudeDeltaM: contact ? Math.round(contact.position.y - self.position.y) : null,
          aimErrorDeg: aim ? Number(THREE.MathUtils.radToDeg(aimError).toFixed(1)) : null,
        });
        if (trace.transitions.length > 20) trace.transitions.shift();
      }
      trace.decisions.push({
        timeSec, mode: pilot.mode, contactKey,
        fresh: Boolean(pilot.fresh), separationKey: separation?.otherKey ?? null,
        aimRangeM: aim ? Math.round(aim.length()) : null,
        aimErrorDeg: aim ? Number(THREE.MathUtils.radToDeg(aimError).toFixed(1)) : null,
        fireDecision: separation ? 'separation' : pilot.fireDecision,
        pipperMissM: pilot.sightError ? Math.round(Math.hypot(pilot.sightError.rightM, pilot.sightError.upM) * 10) / 10 : null,
        leadBiasDeg: pilot.leadBiasDeg ?? 0,
        closureMps: pilot.closureMps === null ? null : Math.round(pilot.closureMps),
        targetSwitchReason: pilot.targetSwitchReason ?? null,
        roundsRemaining: target.dogfightCannon?.rounds ?? null, roundsFired: 0, hits: 0,
      });
      // Keep 20 seconds of decisions per pilot at the normal decision rate.
      if (trace.decisions.length > 20 / DOGFIGHT_SAMPLE_SEC) trace.decisions.shift();
    }
  }

  _sightFor(target) {
    const gun = target.dogfightCannon;
    const contact = target.dogfight?.contact;
    if (!gun || !contact) return null;
    const other = this.targets.find(item => item.dogfightKey === contact.key && item.alive);
    if (!other || other.faction === target.faction) return null;
    const perceived = {
      alive: true,
      position: contact.position,
      velocity: contact.velocity,
    };
    return gun.sightSolution({
      position: target.position, velocity: target.velocity, quaternion: target.quaternion,
    }, perceived, contact.key);
  }

  /** Map of groupId -> { total, alive, faction } for active scenario formations. */
  groupCounts() {
    const groups = new Map();
    for (const target of this.targets) {
      if (!target.groupId) continue;
      if (!groups.has(target.groupId)) {
        groups.set(target.groupId, { total: 0, alive: 0, faction: target.faction ?? 'hostile' });
      }
      const entry = groups.get(target.groupId);
      entry.total += 1;
      if (target.alive) entry.alive += 1;
    }
    return groups;
  }

  /** Set of groupIds whose members are all currently destroyed. */
  destroyedGroups() {
    const destroyed = new Set();
    for (const [groupId, stats] of this.groupCounts().entries()) {
      if (stats.total > 0 && stats.alive === 0) destroyed.add(groupId);
    }
    return destroyed;
  }

  _ensureTargets(world) {
    if (this.targets.length) return;
    for (let index = 0; index < this.banditCount; index++) {
      const target = new BanditTarget({
        callsign: `BANDIT ${index + 1}`,
        evasion: this.banditEvasion,
        pilot: this.banditPilot,
        evasionSkill: this.evasionSkill,
        rwr: this.banditRwr,
        position: new THREE.Vector3(),
      });
      this._placeBandit(target, world, index);
      this.targets.push(target);
    }
    this.selectedTargetIndex = 0;
  }

  _placeBandit(target, world, index) {
    this._forward.copy(FORWARD).applyQuaternion(world.quaternion);
    this._right.copy(RIGHT).applyQuaternion(world.quaternion);
    this._up.copy(UP).applyQuaternion(world.quaternion);
    const side = index % 2 === 0 ? -1 : 1;
    const ahead = 5200 + index * 900;
    const lateral = side * 1600;
    const position = this._launchPos.copy(world.position)
      .addScaledVector(this._forward, ahead)
      .addScaledVector(this._right, lateral)
      .addScaledVector(this._up, 460 + index * 130);
    const ground = world.terrainHeight ? world.terrainHeight(position.x, position.z) : 0;
    position.y = Math.max(position.y, ground + 420);

    const radius = 780 + index * 160;
    const center = position.clone().addScaledVector(this._right, side * radius);
    const angle = Math.atan2(position.z - center.z, position.x - center.x);
    const speed = 180 + index * 15;
    target.respawn(position, {
      center,
      radius,
      angle,
      omega: side * speed / radius,
      altitudeM: position.y,
    });
  }

  _decoyEjectVelocity(target, shotIndex) {
    if (shotIndex === 0) return target.velocity;
    const vx = target.velocity.x;
    const vz = target.velocity.z;
    const horiz = Math.hypot(vx, vz);
    const side = shotIndex % 2 === 1 ? 1 : -1;
    const lx = horiz > 1e-3 ? -vz / horiz : 1;
    const lz = horiz > 1e-3 ? vx / horiz : 0;
    return new THREE.Vector3(
      vx + lx * side * DECOY_EJECT_LATERAL_MPS,
      target.velocity.y + DECOY_EJECT_VERTICAL_MPS,
      vz + lz * side * DECOY_EJECT_LATERAL_MPS,
    );
  }

  _stepDecoyBurst(dt, target, requestedTrack, burstCount, threatIds, bursts, dispenser, list, type, eventKey, events) {
    if (!bursts || !dispenser) return;
    if (!target.alive || target.flight?.pilotPhysiology.isGLOC) {
      bursts.clear();
      return;
    }
    if (requestedTrack != null && !threatIds.has(requestedTrack) && dispenser.remaining > 0) {
      threatIds.add(requestedTrack);
      bursts.set(requestedTrack, { remaining: burstCount, cooldownSec: 0, shotIndex: 0 });
    }
    for (const [track, burst] of bursts) {
      burst.cooldownSec = Math.max(0, burst.cooldownSec - dt);
      if (burst.cooldownSec > 1e-9) continue;
      const decoy = dispenser.dispense(target.position, this._decoyEjectVelocity(target, burst.shotIndex), {
        sourceId: target.id,
      });
      if (!decoy) {
        bursts.delete(track);
        continue;
      }
      burst.remaining--;
      burst.shotIndex++;
      burst.cooldownSec = DECOY_BURST_INTERVAL_S;
      if (burst.remaining === 0) bursts.delete(track);
      list.push(decoy);
      events.push({ type, [eventKey]: decoy, target, remaining: dispenser.remaining, timeSec: this.elapsed });
    }
  }

  _step(dt, world, events) {
    this._prepareDogfightStep(dt, world);
    const burstCount = this.countermeasurePolicy === 'burst'
      ? DECOY_BURST_COUNT
      : this.countermeasurePolicy === 'single' ? 1 : 0;
    for (const target of this.targets) {
      this._updateCombatAircraft(target, dt, world, events);
      const request = target.countermeasureRequest;
      target.countermeasureRequest = null;
      if (burstCount > 0) {
        this._stepDecoyBurst(dt, target, request?.type === 'chaff' ? request.trackId : null, burstCount, target.chaffThreatIds, target.chaffBursts, target.chaff,
          this.chaffClouds, 'chaff_dispense', 'chaff', events);
        this._stepDecoyBurst(dt, target, request?.type === 'flare' ? request.trackId : null, burstCount, target.flareThreatIds, target.flareBursts, target.flare,
          this.flares, 'flare_dispense', 'flare', events);
      }
      if (!target.alive && target.allowRespawn !== false) {
        target.respawnTimer -= dt;
        if (target.respawnTimer <= 0) this._placeBandit(target, world, this.targets.indexOf(target));
      }
    }

    this._stepAntiAir(dt, events);
    this._stepAircraftContacts(dt, world, events);
    this._stepDogfightGuns(dt, world, events);
    this._stepAddonPilotRelease(events);
    this._stepBomberRelease(events);
    this._advanceRaid(dt, world);

    for (const flare of this.flares) {
      flare.update(dt);
      if (!flare.alive) {
        events.push({ type: 'flare_expire', flareId: flare.id, sourceId: flare.sourceId, timeSec: this.elapsed });
      }
    }
    this.flares = this.flares.filter(flare => flare.alive);
    for (const cloud of this.chaffClouds) {
      cloud.update(dt);
      if (!cloud.alive) {
        events.push({ type: 'chaff_expire', chaffId: cloud.id, sourceId: cloud.sourceId, timeSec: this.elapsed });
      }
    }
    this.chaffClouds = this.chaffClouds.filter(cloud => cloud.alive);
    this._updateGun(dt, world, events);
    this._updateLock(dt, world, events);

    for (const missile of this.missiles) {
      if (!missile.alive) continue;
      this._guide(missile, dt, world, events);
    }
    for (let index = this.missiles.length - 1; index >= 0; index--) {
      if (!this.missiles[index].alive) this.missiles.splice(index, 1);
    }
  }

  _updateLock(dt, world, events) {
    if (world?.spectator) {
      this.lockedTarget = null;
      this.lockProgress = 0;
      return;
    }
    const target = this.selectedTarget();
    if (!target) {
      if (this.lockedTarget) {
        this.lockedTarget = null;
        events.push({ type: 'unlock' });
      }
      this.lockProgress = 0;
      return;
    }
    const spec = this.nextMissileType() || this.specs.AIM9X;
    const inCone = this.selectedTargetIndex >= 0
      && seekerCanObserve(spec, world, target, world, spec.seekerFovDeg);

    const wasLocked = this.lockProgress >= 1;
    this.lockProgress = THREE.MathUtils.clamp(
      this.lockProgress + (inCone ? dt / LOCK_SECONDS : -dt / UNLOCK_SECONDS),
      0,
      1,
    );
    const isLocked = this.lockProgress >= 1;
    if (isLocked && !wasLocked) {
      this.lockedTarget = target;
      events.push({ type: 'lock', target });
    } else if (!isLocked && wasLocked) {
      this.lockedTarget = null;
      events.push({ type: 'unlock', target });
    } else if (isLocked) {
      this.lockedTarget = target;
    }
  }

  _guide(missile, dt, world, events) {
    const spec = missile.spec;
    missile.prevPosition.copy(missile.position);
    missile.age += dt;
    const mass = spec.dryMassKg + spec.propellantMassKg * missile.propellant;
    let thrustN = 0;
    if (missile.propellant > 0) {
      missile.propellant = Math.max(0, missile.propellant - dt / spec.burnSeconds);
      const taper = THREE.MathUtils.clamp(missile.propellant / 0.06, 0, 1);
      thrustN = spec.maxThrustN * taper;
    }

    missile.seeker.update(dt, missile, missile.spec.seekerType === 'ACTIVE_RADAR'
      ? [...this.targets, ...this.chaffClouds] : missile.spec.seekerType === 'IR'
        ? [...this.targets, ...this.flares] : this.targets, world);
    missile.target = missile.seeker.target;

    if (missile.seeker?.seekerEvents?.length) {
      for (const seekerEvent of missile.seeker.seekerEvents) {
        events.push({
          ...seekerEvent,
          missile,
          timeSec: this.elapsed,
        });
      }
      missile.seeker.seekerEvents.length = 0;
    }

    this._lateral.set(0, 0, 0);
    const tracking = missile.seeker?.hasEstimate
      ? this._applyGuidance(missile, missile.seeker.estimate, spec) : false;
    const guidanceReason = tracking ? null : (missile.seeker?.hasEstimate ? missile._lastGuidanceCutoffReason : 'no_estimate');
    const guided = Boolean(missile.seeker?.hasEstimate);
    // LOS angle/range are sampled in _applyGuidance, before the flight model
    // integrates this step, so the diagnostic row explains the same instant
    // the gimbal decision used.
    missile.lastGuidance = {
      active: tracking,
      reason: guidanceReason,
      losAngleDeg: guided ? missile._lastGuidanceLosAngleDeg ?? null : null,
      rangeM: guided ? missile._lastGuidanceRangeM ?? null : null,
    };

    missile.flight.step(dt, missile, {
      massKg: mass, thrustN,
      density: Atmosphere.getConditions(missile.position.y).density,
      command: this._lateral, tracking,
    });

    missile.closestApproaches ??= {};
    const recordStepClosestApproaches = (endFraction = 1, missilePos = missile.position) => {
      for (const candidate of this.targets) {
        if (!candidate.alive) continue;
        const targetPos = endFraction < 1
          ? candidate.prevPosition.clone().lerp(candidate.position, endFraction)
          : candidate.position;
        const dist = missilePos.distanceTo(targetPos);
        const prev = missile.closestApproaches[candidate.id];
        if (!prev || dist < prev.distanceM) {
          missile.closestApproaches[candidate.id] = {
            distanceM: dist,
            timeSec: this.elapsed,
            method: 'step_sampling',
            targetCallsign: candidate.callsign,
            targetId: candidate.id,
          };
        }
      }
    };

    // Select the earliest same-time closest-approach trigger across targets.
    let triggerTarget = null, triggerTime = Infinity;
    for (const candidate of this.targets) {
      if (!candidate.alive) continue;
      const time = fuzeClosestApproach(missile, candidate, spec.fuseRadiusM);
      if (time !== null && time < triggerTime) { triggerTarget = candidate; triggerTime = time; }
    }
    const groundEnd = world.terrainHeight ? world.terrainHeight(missile.position.x, missile.position.z) : 0;
    const groundTime = world.terrainHeight
      && (triggerTarget !== null || !Number.isFinite(groundEnd) || missile.position.y <= groundEnd + 1)
      ? terrainImpactFraction(missile.prevPosition, missile.position, world.terrainHeight)
      : (!Number.isFinite(groundEnd) || missile.position.y <= groundEnd + 1 ? 1 : null);
    if (groundTime !== null && (triggerTarget === null || groundTime <= triggerTime)) {
      missile.position.lerpVectors(missile.prevPosition, missile.position, groundTime);
      const impactGround = world.terrainHeight ? world.terrainHeight(missile.position.x, missile.position.z) : 0;
      missile.position.y = (Number.isFinite(impactGround) ? impactGround : 0) + 1;
      recordStepClosestApproaches(groundTime);
      missile.alive = false;
      missile.finalOutcome = { reason: 'surface_collision', timeSec: this.elapsed };
      events.push({
        type: 'detonation', missile, target: null,
        position: missile.position.clone(), velocity: missile.velocity.clone(), surface: true,
        timeSec: this.elapsed, reason: 'surface_collision',
      });
      return;
    }
    if (triggerTarget) {
      const burstPos = missile.prevPosition.clone().lerp(missile.position, triggerTime);
      const targetPos = triggerTarget.prevPosition.clone().lerp(triggerTarget.position, triggerTime);
      const cpaDist = burstPos.distanceTo(targetPos);
      recordStepClosestApproaches(triggerTime, burstPos);
      missile.closestApproaches[triggerTarget.id] = {
        distanceM: cpaDist,
        timeSec: this.elapsed,
        method: 'continuous_fuze',
        targetCallsign: triggerTarget.callsign,
        targetId: triggerTarget.id,
      };
      missile.finalOutcome = {
        reason: 'fuze_burst',
        timeSec: this.elapsed,
        targetId: triggerTarget.id,
        distanceM: cpaDist,
      };
      this._detonate(missile, triggerTarget, events, triggerTime);
      return;
    }
    recordStepClosestApproaches(1);

    if (missile.age >= spec.maxLifeSeconds) {
      missile.alive = false;
      missile.finalOutcome = { reason: 'life_expiry', timeSec: this.elapsed };
      events.push({
        type: 'expire',
        missile,
        position: missile.position.clone(),
        timeSec: this.elapsed,
        reason: 'life_expiry',
      });
      return;
    }
  }

  _applyGuidance(missile, target, spec) {
    missile._lastGuidanceLosAngleDeg = null;
    missile._lastGuidanceRangeM = null;
    this._los.copy(target.position).sub(missile.position);
    const rangeSq = this._los.lengthSq();
    if (rangeSq < 1) {
      missile._lastGuidanceCutoffReason = 'range_too_close';
      return false;
    }
    const range = Math.sqrt(rangeSq);
    const speed = missile.velocity.length();
    if (speed < 1e-3) {
      missile._lastGuidanceCutoffReason = 'low_speed';
      return false;
    }

    // Seeker gimbal limit: the body must keep the line of sight inside its
    // field of regard. Invalid tracking stops new commands; the actuator unloads.
    this._dir.copy(missile.velocity).divideScalar(speed);
    this._rhat.copy(this._los).divideScalar(range);
    const losAngleDeg = Math.acos(THREE.MathUtils.clamp(this._dir.dot(this._rhat), -1, 1)) * (180 / Math.PI);
    missile._lastGuidanceLosAngleDeg = losAngleDeg;
    missile._lastGuidanceRangeM = range;
    if (losAngleDeg > spec.gimbalDeg) {
      missile._lastGuidanceCutoffReason = 'gimbal_limit';
      return false;
    }

    this._rel.copy(target.velocity).sub(missile.velocity);
    const closing = -this._los.dot(this._rel) / range;
    if (closing <= 0) {
      missile._lastGuidanceCutoffReason = 'negative_closure';
      return false;
    }

    // LOS-normal PN request. The flight model projects onto the velocity-normal
    // plane, applies actuator lag/authority and charges the delivered maneuver drag.
    this._omega.crossVectors(this._los, this._rel).divideScalar(rangeSq);
    this._lateral.crossVectors(this._omega, this._rhat).multiplyScalar(spec.navigationConstant * closing);
    missile._lastGuidanceCutoffReason = null;
    return true;
  }

  _updateGun(dt, world, events) {
    const playerFaction = world?.playerFaction ?? 'friendly';
    const targetFaction = target => target?.faction ?? (target?.hostile === false ? 'friendly' : 'hostile');
    const opponents = this.targets.filter(target => targetFaction(target) !== playerFaction);
    this._applyGunHits(this.cannon.update(dt, world, opponents, { includeFriendly: true }), events);
  }

  _applyGunHits(gunEvents, events, ai = false) {
    for (const event of gunEvents) {
      if (event.type !== 'bulletHit') {
        if (!ai) events.push(event);
        continue;
      }
      if (event.target?.isPlayer) {
        const integrity = event.integrity || 1;
        events.push({
          type: 'playerGunHit',
          source: 'gun',
          damage: event.damage,
          integrity,
          normalizedDamage: event.damage / integrity,
          position: event.position.clone(),
          localOffset: toBodyOffset(event.position, event.target.position, event.target.quaternion),
        });
        continue;
      }
      const damageScale = event.integrity || 1;
      this._damageTarget(event.target, event.damage / damageScale, events, {
        source: 'gun',
        position: event.position,
        velocity: event.target.velocity,
      });
    }
  }

  /**
   * One monotonic damage integration for guns and warhead fragments. A target
   * survives until cumulative damage reaches full failure; the kill path emits
   * the same respawn, splash and lock-reset contract as a direct hit.
   */
  _damageTarget(target, amount, events, {
    source = 'gun', missile = null, position = target.position, velocity = target.velocity,
    detonationEmitted = false, targetPosition = target.position,
  } = {}) {
    if (!target?.alive || amount <= 0) return;
    const localOffset = toBodyOffset(position, targetPosition, target.quaternion, target.velocity);
    const localized = source === 'gun' || source === 'antiAir' ? target.localizedDamage : null;
    const hitZone = localized ? classifyLocalizedHit(localOffset) : classifyHitZone(localOffset);
    let fatal = false;
    if (localized) {
      const result = applyLocalizedHit(localized, hitZone, amount,
        damageRoll((this.pilotSeed ?? 0) ^ (target.dogfightKey ?? 0), localized.hitCount + 1), { source });
      amount = result.damage;
      fatal = result.fatal;
      target.lastHitZone = hitZone;
    } else if (target.damageZones) {
      if (source === 'missile') {
        applyBlastZoneDamage(target.damageZones, localOffset, amount);
      } else {
        applyZoneDamage(target.damageZones, hitZone, amount * 1.35);
      }
      target.lastHitZone = hitZone;
    }
    target.damage = fatal ? 1 : addDamage(target.damage, amount);
    target.damageState = combatDamageState(target.damage);
    if (target.damage < 1) {
      events.push({
        type: 'damage', target, source, missile,
        amount, damage: target.damage,
        hitZone,
        damageZones: target.damageZones ? { ...target.damageZones } : null,
        position: position.clone(),
      });
      return;
    }

    this._finishDamageKill(target, events, { source, missile, amount, hitZone, detonationEmitted, targetPosition });
  }

  /**
   * Apply unguided rocket damage through the shared monotonic damage/kill pipeline.
   */
  applyRocketDamage(target, amount, { position } = {}) {
    const events = [];
    this._damageTarget(target, amount, events, {
      source: 'rocket',
      position: position ?? target?.position,
      detonationEmitted: false,
    });
    return events;
  }

  _finishDamageKill(target, events, {
    source, missile = null, amount = 0, hitZone = target.lastHitZone, ignitionSource,
    detonationEmitted = false, targetPosition = target.position,
  }) {
    target.alive = false;
    target.respawnTimer = BANDIT_RESPAWN_SECONDS;
    if (source !== 'collision') this.splashCount++;
    if (!detonationEmitted) {
      events.push({
        type: 'detonation', missile, target, surface: false,
        position: target.position.clone(), velocity: target.velocity.clone(),
      });
    }
    events.push({
      type: 'kill', target, missile, source, amount,
      ...(ignitionSource !== undefined && { ignitionSource }),
      hitZone,
      damageZones: target.damageZones ? { ...target.damageZones } : null,
      position: targetPosition.clone(), velocity: target.velocity.clone(),
    });
    if (this.lockedTarget === target) {
      this.lockedTarget = null;
      this.lockProgress = 0;
    }
    const nextIndex = this.targets.findIndex(candidate => candidate.alive);
    this.selectedTargetIndex = nextIndex;
  }

  _detonate(missile, target, events, time) {
    missile.position.lerpVectors(missile.prevPosition, missile.position, time);
    missile.alive = false;
    events.push({
      type: 'detonation', missile, target, surface: false,
      distanceM: missile.position.distanceTo(target.prevPosition.clone().lerp(target.position, time)),
      position: missile.position.clone(), velocity: missile.velocity.clone(),
    });
    // Every affected target is evaluated at the same interpolated instant.
    for (const candidate of this.targets) {
      if (!candidate.alive) continue;
      const position = candidate.prevPosition.clone().lerp(candidate.position, time);
      const distance = position.distanceTo(missile.position);
      const amount = blastDamage(distance, {
        lethalRadiusM: missile.spec.lethalRadiusM,
        fragmentRadiusM: missile.spec.fragmentRadiusM,
      });
      this._damageTarget(candidate, amount, events, {
        source: 'missile', missile, position: missile.position,
        targetPosition: position, velocity: candidate.velocity, detonationEmitted: true,
      });
    }
  }
}
