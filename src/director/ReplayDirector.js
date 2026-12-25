import { createCarrierLightPlayback } from '../replay/CarrierLightPlayback.js';
import { createEntityReplayPlayback } from '../replay/EntityReplayPlayback.js';
import { CombatReplayPlayback } from '../replay/CombatReplayPlayback.js';
import { sampleTrack, sampleRemote, trackDuration, findSpan, poseIsHeld, STATE_FIELDS, OBJECT_FIELDS } from '../replay/TrackSampler.js';
import { RemoteAircraft } from '../multiplayer/RemoteAircraft.js';
import { ReplayCrashEffects, crashEvents } from '../replay/ReplayCrashEffects.js';
import { REPLAY_SPEEDS } from '../replay/replayConfig.js';
import { resolveAircraftConfig } from '../config/aircraftConfigs.js';
import { isExternalDestination, registerExternalDestinations } from '../config/externalDestinations.js';
import { isScenarioAvailable } from '../config/scenarioRegistry.js';
import { CARRIER_EFFECTS_KIND } from '../arena/carrierBehaviorProtocol.js';
import { CameraSystem } from '../cameras/CameraSystem.js';
import { FLOW } from '../ui/GameFlowController.js';
import { stageCrashScene } from '../core/crashScene.js';
import { advanceCrashScene, clampFrameDelta } from '../core/physicsTiming.js';
import { SIM_CONFIG } from '../config/simConfig.js';

// A staged crash advances on the simulator's fixed physics step, as it did live.
const CRASH_STEP = SIM_CONFIG.physics.fixedDt;

/** A recorded [x, y, z] as a vector of the template's type, or null when absent or malformed. */
function recordedVector(value, template) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
    ? template.clone().fromArray(value) : null;
}

/**
 * Plays a recorded pose track. Physics stands down while this is the active pose driver:
 * every displayed state comes from the track, interpolated in simulation seconds, so a seek
 * is instant and a speed change costs nothing.
 */
export class ReplayDirector {
  constructor(sim, onChange = () => {}, { createRemote = (scene, aircraft) => new RemoteAircraft(scene, aircraft, { createBreakup: null }),
    createEffects = options => new ReplayCrashEffects(options) } = {}) {
    this.sim = sim;
    this.onChange = onChange;
    this.active = false;
    this.paused = true;
    this.speed = 1;
    this.progressSec = 0;
    this.durationSec = 0;
    this.track = null;
    this.entryId = null;
    this.waitingTerrain = false;
    this._sample = {};
    this._seek = { hint: 0 };
    this.hostVelocity = { x: 0, y: 0, z: 0 };
    this._telemetry = null;
    this._view = null;
    this._combat = null;
    this.createRemote = createRemote;
    this.createEffects = createEffects;
    this.remotes = [];
    this.roomEffects = null;
    this._playbackHeld = false;
    this._heldAirport = null;
    this._loadToken = 0;
    this._spawningHost = false;
    this._cancelPendingLoad = null;
  }

  /**
   * A parked replay keeps rendering its frozen state, but nothing in the aircraft
   * is moving any more: the engine mix and cockpit vibration must stop with the
   * clock, and a scrub or resume must restart them.
   */
  get playbackHeld() { return this._playbackHeld; }

  _syncPlaybackHeld() {
    const held = this.active && (this.paused || this.waitingTerrain);
    if (held === this._playbackHeld) return;
    this._playbackHeld = held;
    this.sim.audio?.setReplayPaused?.(held);
    this.sim.cameraSystem?.setMotionFrozen?.(held);
  }

  /**
   * Rebuild the scenario the sortie flew in, then arm playback at the first sample.
   * @param {object} track decoded replay track
   * @param {{entryId?: string|null}} [options] library id, kept for the panel's status line
   * @returns {Promise<boolean>} false when the scene could not be prepared
   */
  async load(track, { entryId = null } = {}) {
    if (!track || !Array.isArray(track.samples) || track.samples.length < 2) return false;
    if (track.remotes?.some(pilot => !resolveAircraftConfig(pilot.aircraft)
      || !Array.isArray(pilot.samples) || pilot.samples.length !== track.samples.length)) return false;
    const { airport, aircraft, scenario, demoProfile, timeOfDay, seed, customOrigin, placeLabel, airportCode, airportTileId } = track.metadata || {};
    const valley = scenario === 'valley';
    if (!resolveAircraftConfig(aircraft) || !isScenarioAvailable(airport, scenario)
      || (valley && (!Number.isSafeInteger(seed) || seed < 0))) return false;
    const sim = this.sim;
    if (sim.multiplayer?.active || sim.startingFlight || sim.airportLoading || this.loading) return false;
    this.stop();
    const loadToken = ++this._loadToken;
    const cancelled = () => this._loadToken !== loadToken;
    const abortCancelled = () => {
      this._releaseReplayAirport();
      this._disposeRoom();
      this._scenarioAdapter?.release(); this._scenarioAdapter = null;
      this._view = null;
      return false;
    };
    const view = this._captureView();
    const preservedDemoTime = sim.demoDirector?.resolvedTime ?? null;
    const preservedPendingPackTime = sim.pendingPackTimeOfDay ?? null;
    Object.assign(sim.lobby, { airport, aircraft, preset: scenario, demoProfile });
    if (sim.lobby.mapPlan) sim.lobby.mapPlan = null;
    // Hold `loading` across the entire scene swap and airport preparation so
    // live physics cannot advance before the first recorded pose is installed.
    this.loading = true;
    try {
      if (valley) {
        // Rebuild the recorded course without starting another judged arena attempt.
        sim.pilotArena?.stop('replay');
        const { SlalomMissionAdapter } = await import('../arena/SlalomMissionAdapter.js');
        if (cancelled()) return abortCancelled();
        this._scenarioAdapter = new SlalomMissionAdapter(sim);
        await this._scenarioAdapter.prepare({ seed, pilotKind: 'human' });
        if (cancelled()) return abortCancelled();
        sim.gameFlow.enterFlight();
      } else {
        this._spawningHost = true;
        try {
          await sim.fly();
        } finally {
          this._spawningHost = false;
        }
        if (cancelled()) return abortCancelled();
      }
      if (track.remotes?.length && sim.gameFlow.state === FLOW.FLIGHT) {
        // Live respawns preserve wreckage. A replay starts a different timeline.
        sim.explosionSystem?.clear();
        sim.aircraftBreakup?.disposePrepared();
        for (const pilot of track.remotes) {
          const visual = this.createRemote(sim.scene, pilot.aircraft);
          this.remotes.push({ visual, sample: {}, seek: {} });
        }
        await Promise.all(this.remotes.map(remote => remote.visual.ready));
        if (cancelled()) return abortCancelled();
        this.remotes.forEach((remote, index) => {
          remote.events = crashEvents(track, index + 1);
          remote.effects = this.createEffects({ scene: sim.scene, aircraft: remote.visual.model,
            poseRoot: remote.visual.group, terrain: sim.currentTerrain });
        });
        this.roomEvents = crashEvents(track, 0);
        this.roomEffects = this.createEffects({ scene: sim.scene, aircraft: sim.aircraft,
          terrain: sim.currentTerrain, breakup: sim.aircraftBreakup, explosions: sim.explosionSystem });
      }
      sim.demoDirector?.stop();
      sim.pilotArena?.stop('replay');
      if (customOrigin && Number.isFinite(customOrigin.latitude) && Number.isFinite(customOrigin.longitude)) {
        sim.setCustomWorldOrigin?.(customOrigin);
        sim.syncUnifiedWorld?.(sim.activeAirport);
      } else {
        sim.setCustomWorldOrigin?.(null);
      }
      sim.activeMapPlace = (placeLabel || airportCode)
        ? { label: placeLabel ?? null, code: airportCode ?? null, ...(airportTileId ? { tileId: airportTileId } : {}) }
        : null;
      if (Number.isFinite(timeOfDay)) sim.setTimeOfDay(timeOfDay, { persist: false, userChoice: false });
      if (sim.gameFlow.state !== FLOW.FLIGHT) {
        this._view = null;
        this._combat?.stop();
        return false;
      }
      if (airportCode && sim.airportStreamer) {
        const tileId = airportTileId ?? sim.mapPlaces?.airports?.find?.(entry => entry.code === airportCode)?.tileId;
        registerExternalDestinations([{ code: airportCode, tileId }]);
        if (isExternalDestination(airportCode)) {
          await this._prepareReplayAirport(airportCode, tileId, loadToken);
          if (cancelled()) return abortCancelled();
          if (sim.gameFlow.state !== FLOW.FLIGHT) {
            this._releaseReplayAirport();
            this._view = null;
            this._combat?.stop();
            return false;
          }
        }
      }
    } catch (error) {
      this._releaseReplayAirport();
      this._disposeRoom();
      this._scenarioAdapter?.release(); this._scenarioAdapter = null;
      throw error;
    } finally {
      if (this._loadToken === loadToken) this.loading = false;
      if (preservedDemoTime && sim.demoDirector) sim.demoDirector.resolvedTime = preservedDemoTime;
      if (preservedPendingPackTime !== null && preservedPendingPackTime !== undefined) {
        sim.pendingPackTimeOfDay = preservedPendingPackTime;
      }
    }
    // This sortie exists to host the replay; it is not a flight the pilot flew.
    sim.flightRecorder.active = false;
    sim.replayRecorder.active = false;
    sim.debriefReport = null;
    sim.debriefReplay = null;

    this.track = track;
    this.entryId = entryId;
    this.durationSec = trackDuration(track);
    this.progressSec = 0;
    this.paused = true;
    this.speed = 1;
    this.waitingTerrain = false;
    this._seek.hint = 0;
    this._sample = {};
    // Instrument panels read fields a track never recorded, so replay fills a real telemetry
    // object instead of inventing one. It is replaced wholesale every physics step anyway.
    this._telemetry = { ...sim.telemetry };
    // Rotor angles and rotorcraft engine state are not recorded in pose tracks; dropping
    // stale live values prevents frozen rotors and silent audio after a rotor-strike crash.
    delete this._telemetry.mainRotorAngle;
    delete this._telemetry.tailRotorAngle;
    delete this._telemetry.rotorRpmPct;
    delete this._telemetry.torquePct;
    delete this._telemetry.engineOn;
    this._telemetry.pilot = {
      gZ: 1.0, consciousness: 1.0, responsiveness: 1.0, isGLOC: false,
      blackout: 0, redout: 0, tunnelVision: 0, grayout: 0, blur: 0, glocIncidents: 0, gFatigueSeconds: 0
    };
    this._view = view;
    sim.controls.setAircraftControlsDisabled(true);
    this.active = true;
    // Combat is a separate visual track: it never re-simulates guidance, so a
    // seek is instant and speed changes cannot alter the recorded outcome.
    this._combat ??= new CombatReplayPlayback(sim);
    this._combat.load(track.combat);
    this._carrierLight = createCarrierLightPlayback(sim.scene, track.metadata?.carrierLight);
    this._carrierLight?.seek(0);
    this._entities = createEntityReplayPlayback({
      scene: sim.scene,
      vesselLayer: sim.addonVessels,
      metadata: track.metadata,
    });
    this._hulls = this._entities.items.filter(item => item.instance);
    this._entities.seek(this.progressSec);
    this._carrierEffects = createCarrierLightPlayback(sim.scene, track.metadata?.carrierEffects, CARRIER_EFFECTS_KIND);
    this._carrierEffects?.seek(0);
    this._combat.seek(0);
    this._applyCombatLoadout();
    this._applyPose(true);
    this.reseed();
    // A recorded air-combat sortie is a film: the director already cuts from
    // rail release to the bandit shot, which is the only view that shows the
    // target airframe and its destruction instead of a distant HUD symbol.
    if (this._combat.active) sim.cameraSystem.setMode(CameraSystem.MODES.DIRECTOR, true);
    this.onChange();
    this._syncPlaybackHeld();
    return true;
  }

  play() {
    if (!this.active) return false;
    if (this.progressSec >= this.durationSec - 1e-9) this.seek(0);
    this.paused = false;
    this.onChange();
    this._syncPlaybackHeld();
    return true;
  }

  pause() {
    if (!this.active || this.paused) return this.paused;
    this.paused = true;
    this.onChange();
    this._syncPlaybackHeld();
    return true;
  }

  togglePause() {
    return this.paused ? this.play() : this.pause();
  }

  /** Jump to a time; the camera is re-seeded because its modes carry damping accumulators. */
  seek(timeSec) {
    if (!this.track) return this.progressSec;
    const time = Number(timeSec);
    this.sim.audio?.cancelPendingExplosions?.();
    this.progressSec = Number.isFinite(time) ? Math.max(0, Math.min(this.durationSec, time)) : 0;
    // Combat state first: its seek cancels booms attached to the old playhead
    // before the new pose can schedule this scene's impact sound.
    this._combat?.seek(this.progressSec);
    this._carrierLight?.seek(this.progressSec);
    this._carrierEffects?.seek(this.progressSec);
    this._entities?.seek(this.progressSec);
    this._applyPose(true);
    this._applyCombatLoadout();
    this.reseed();
    this.onChange();
    this._syncPlaybackHeld();
    return this.progressSec;
  }

  /** One recorded sample at a time, so a step lands where the simulator actually was. */
  stepFrame(direction = 1) {
    if (!this.active) return this.progressSec;
    const samples = this.track.samples;
    if (direction < 0 && this.progressSec >= samples.at(-1).timeSec) {
      this.paused = true;
      return this.seek(samples.at(-2).timeSec);
    }
    const index = findSpan(samples, this.progressSec, this._seek.hint);
    const onSample = Math.abs(samples[index].timeSec - this.progressSec) < 1e-9;
    const target = direction < 0
      ? Math.max(0, onSample ? index - 1 : index)
      : Math.min(samples.length - 1, index + 1);
    this.paused = true;
    this.seek(samples[target].timeSec);
    return this.progressSec;
  }

  setSpeed(speed) {
    const value = Number(speed);
    if (!REPLAY_SPEEDS.includes(value)) return false;
    this.speed = value;
    this.onChange();
    return true;
  }

  update(dt) {
    if (!this.active) return;
    // A freshly swapped region has no heights yet; wait instead of rendering into a hole.
    const waiting = this.sim.currentTerrain?.isLoaded === false;
    if (waiting !== this.waitingTerrain) {
      this.waitingTerrain = waiting;
      this.onChange();
      this._syncPlaybackHeld();
    }
    if (waiting) return;
    if (!this.paused) {
      this.progressSec = Math.min(this.durationSec, this.progressSec + (Number.isFinite(dt) ? Math.max(0, dt) : 0) * this.speed);
      // Running out of track parks the playback; the panel stays open for a scrub or a replay.
      if (this.progressSec >= this.durationSec) this.pause();
    }
    this._applyPose();
    this._combat?.update(this.paused ? 0 : dt * this.speed, this.progressSec);
    this._carrierLight?.seek(this.progressSec);
    this._carrierEffects?.seek(this.progressSec);
    this._entities?.seek(this.progressSec);
    this._applyCombatLoadout();
    // Replay owns the rendered pose too: physics interpolation has no steps to blend.
    this.sim.renderPose.reset(this.sim.position, this.sim.quaternion);
    // Physics is not stepping, so the staged crash scene advances here, on the
    // same fixed step as live: however the frames fall, the wreckage, marks and
    // contacts match a live crash after as long (#1383).
    if (!this.roomEffects && this._crashStaged && Number.isFinite(dt) && dt > 0) {
      this.advanceCrash(dt);
    }
  }

  stop() {
    if (!this._spawningHost) {
      this._loadToken += 1;
      this.loading = false;
      this._cancelPendingLoad?.();
      this._cancelPendingLoad = null;
    }
    if (!this.active) {
      if (!this._spawningHost) this._releaseReplayAirport();
      return;
    }
    this.active = false;
    const sim = this.sim;
    this._scenarioAdapter?.release();
    this._scenarioAdapter = null;
    sim.controls.setAircraftControlsDisabled(false);
    sim.pilotPhysiology?.reset?.();
    sim.pilotPhysiologyFx?.reset?.();
    if (sim.telemetry) {
      sim.telemetry.pilot = sim.pilotPhysiology ? sim.pilotPhysiology.getSnapshot() : {
        gZ: 1.0, consciousness: 1.0, responsiveness: 1.0, isGLOC: false,
        blackout: 0, redout: 0, tunnelVision: 0, grayout: 0, blur: 0, glocIncidents: 0, gFatigueSeconds: 0
      };
    }
    this._clearCrash();
    this._disposeRoom();
    this._releaseReplayAirport();
    sim.aircraft.group.visible = true;
    if (this._view) this._restoreView(this._view);
    this._view = null;
    this._telemetry = null;
    this._combat?.stop();
    this._carrierLight?.dispose();
    this._carrierLight = null;
    this._entities?.dispose();
    this._entities = null;
    this._hulls = [];
    this._carrierEffects?.dispose();
    this._carrierEffects = null;
    this.sim.aircraft?.setMissileLoadout?.([true, true, true, true, true, true]);
    this.track = null;
    this.entryId = null;
    this.progressSec = 0;
    this.durationSec = 0;
    this.paused = true;
    this.speed = 1;
    this.waitingTerrain = false;
    this.hostVelocity.x = this.hostVelocity.y = this.hostVelocity.z = 0;
    this.onChange();
    this._syncPlaybackHeld();
  }

  async _prepareReplayAirport(code, tileId, loadToken) {
    const streamer = this.sim.airportStreamer;
    if (!streamer || !isExternalDestination(code) || this._loadToken !== loadToken) return;
    streamer.setHome?.(code);
    streamer.holdDestination?.(code);
    this._heldAirport = code;
    streamer.ensure?.(code, { tileId });
    streamer.releaseGroundHold?.();
    const pending = streamer.ensure?.(code, { tileId });
    if (pending && typeof pending.then === 'function') {
      let timer = null;
      const cancelPromise = new Promise(resolve => { this._cancelPendingLoad = resolve; });
      try {
        await Promise.race([
          pending,
          cancelPromise,
          new Promise(resolve => { timer = setTimeout(resolve, 6000); }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        if (this._loadToken === loadToken) this._cancelPendingLoad = null;
      }
    }
  }

  _releaseReplayAirport() {
    if (!this._heldAirport) return;
    this.sim.airportStreamer?.releaseDestinationHold?.();
    this._heldAirport = null;
  }

  /** Freeze the pose, drop the render interpolation, and put the camera back on the target. */
  reseed() {
    const sim = this.sim;
    sim.physicsAccumulator = 0;
    sim.renderPose.reset(sim.position, sim.quaternion);
    sim.aircraft.group.position.copy(sim.position);
    sim.aircraft.group.quaternion.copy(sim.quaternion);
    sim.aircraft.group.updateMatrixWorld(true);
    if (sim.telemetry) sim.aircraft.update?.(0, sim.telemetry);
    sim.cameraSystem.snapToTarget(sim.aircraft.group);
    // AUTO and DIRECTOR pick their own shots; a scrubbed pose must not be argued with.
    sim.cameraSystem.userModeSelected = true;
    sim.updateFlightDisplays(true);
  }

  combatHudState() {
    return this._combat?.getHudState?.(this.sim.position) ?? null;
  }

  /**
   * Recorded combat feed for the cinematic director. Shot timing follows the
   * replay's own clock so pause and speed changes keep the beats in sync.
   */
  combatState() {
    if (!this.active || !this._combat) return null;
    return {
      missiles: this._combat.state.missiles,
      targets: this._combat.state.targets,
      flares: this._combat.state.flares,
      chaffClouds: this._combat.state.chaffClouds,
      timeScale: this.paused ? 0 : this.speed,
    };
  }

  combatView() {
    if (!this.active || !this._combat) return null;
    return this._combat.view ?? null;
  }

  /**
   * Identity markers for the replay camera: the host airframe and every live
   * recorded round. A hidden host pose (room crash/respawn gap) is omitted so
   * the marker never floats over an empty point.
   */
  markerState() {
    if (!this.active) return null;
    const markers = [];
    if (this.sim.aircraft?.group?.visible !== false) {
      markers.push({ kind: 'player', position: this.sim.position });
    }
    for (const missile of this._combat?.state?.missiles ?? []) {
      if (missile.alive) markers.push({ kind: 'missile', typeId: missile.typeId, position: missile.position });
    }
    return markers;
  }

  /** Keep the replay host's rail count in step with the recorded loadout mask. */
  _applyCombatLoadout() {
    const mask = this._combat?.state?.rails;
    if (mask === undefined) return;
    const loadout = Array.from({ length: 6 }, (_, index) => Boolean(mask & (1 << index)));
    this.sim.aircraft?.setMissileLoadout?.(loadout);
  }

  _applyPose(seek = false) {
    const sim = this.sim;
    const sample = sampleTrack(this.track, this.progressSec, this._sample, this._seek);
    if (!sample) return false;
    sim.position.set(sample.x, sample.y, sample.z);
    sim.quaternion.set(sample.quat[0], sample.quat[1], sample.quat[2], sample.quat[3]);
    // Physics is frozen during replay, so the recorded pose delta is the only
    // true host velocity for Doppler and any other spatial consumer.
    const samples = this.track.samples;
    const index = this._seek.hint;
    const from = samples[index];
    const to = samples[index + 1] ?? from;
    if (poseIsHeld(this.track, from, to, this.progressSec, 0)) {
      // The pose sampler holds across a respawn/restart or room transition; that
      // teleport is not flight, so it must not become Doppler velocity.
      this.hostVelocity.x = this.hostVelocity.y = this.hostVelocity.z = 0;
    } else {
      const span = Math.max(1e-6, to.timeSec - from.timeSec);
      this.hostVelocity.x = (to.x - from.x) / span;
      this.hostVelocity.y = (to.y - from.y) / span;
      this.hostVelocity.z = (to.z - from.z) / span;
    }
    const telemetry = this._telemetry;
    for (const name of STATE_FIELDS) telemetry[name] = sample[name];
    for (const name of OBJECT_FIELDS) telemetry[name] = sample[name];
    telemetry.warnings = [];
    sim.telemetry = telemetry;
    if (this.roomEffects) {
      this._applyRoom(sample, seek);
    } else this._syncCrash();
    return true;
  }

  _applyRoom(local, seek) {
    const time = this.progressSec, sim = this.sim;
    const impact = (events, sample) => sample.crashed
      ? events.findLast(event => event.timeSec <= time + 1e-6 && event.segment === sample.segment) : null;
    const localImpact = impact(this.roomEvents, local);
    this.roomEffects.apply(localImpact, time, { visible: local.visible !== false, seek });
    this._playRoomImpact(localImpact, this);
    sim.aircraft.group.visible = local.visible !== false && !local.crashed;
    this.remotes.forEach((remote, index) => {
      const sample = sampleRemote(this.track, index, time, remote.sample, remote.seek);
      const visual = remote.visual;
      const visible = Boolean(sample?.visible);
      // The live network clock and crash inference never run for replay actors.
      if (sample) {
        visual.group.position.set(sample.x, sample.y, sample.z);
        visual.group.quaternion.fromArray(sample.quat);
        visual.group.updateMatrixWorld(true);
        visual.animate({ gear: sample.gearState, flaps: sample.flapDegree }, 0);
      }
      const remoteImpact = sample ? impact(remote.events, sample) : null;
      remote.effects.apply(remoteImpact, time, { visible, seek });
      this._playRoomImpact(remoteImpact, remote);
      visual.group.visible = visible && !sample.crashed;
      visual.model.group.visible = true;
      visual.indicator.hide();
    });
  }

  /**
   * Room replays stage crashes through ReplayCrashEffects, which only draws them. Play the
   * distance-scaled impact burst on the same crossing the solo path uses (#724). A seek
   * inside the wreckage reconstructs the scene; it is not a new impact, so the guard holds
   * until the playhead leaves the impact and the event identity is rearmed.
   */
  _playRoomImpact(event, owner) {
    if (!event) { owner._impactSound = null; return; }
    if (owner._impactSound === event) return;
    owner._impactSound = event;
    const camera = this.sim.camera?.position;
    this.sim.audio?.playRemoteExplosion?.(
      camera ? camera.distanceTo(event.position) : 0, event.type === 'WATER');
  }

  _disposeRoom() {
    this._impactSound = null;
    this.roomEffects?.dispose(); this.roomEffects = null;
    this.roomEvents = [];
    for (const remote of this.remotes) {
      remote.effects?.dispose();
      remote.visual.dispose();
    }
    this.remotes = [];
  }

  /**
   * The pose track ends at impact; the explosion and breakup are staged from the recorded
   * marker so a crashed sortie replays its crash, and a seek back restores the airframe (#648).
   */
  _syncCrash() {
    const crash = this.track?.metadata?.crash;
    // Legacy tracks rounded the marker to milliseconds, which can sit up to 0.5 ms past the
    // last sample; playback caps at the duration, so tolerate that rounding (#724).
    const due = Number.isFinite(crash?.timeSec) && this.progressSec + 1e-3 >= crash.timeSec;
    if (due === Boolean(this._crashStaged)) return;
    if (!due) {
      this._clearCrash();
      return;
    }
    const sim = this.sim;
    this._crashStaged = true;
    this._crashClock = 0;
    // A marker from #1383 on carries the impact velocity and the pose the
    // airframe broke up at; older ones derive them from the track's end.
    const velocity = recordedVector(crash.velocity, sim.position) ?? this._impactVelocity(crash);
    const position = recordedVector(crash.wreckPose?.position, sim.position);
    const quaternion = Array.isArray(crash.wreckPose?.quaternion) && crash.wreckPose.quaternion.length === 4
      && crash.wreckPose.quaternion.every(Number.isFinite) ? crash.wreckPose.quaternion : null;
    // The breakup slices the airframe where it is drawn, so draw it at the impact pose first.
    sim.aircraft.group.position.copy(position && quaternion ? position : sim.position);
    if (position && quaternion) sim.aircraft.group.quaternion.fromArray(quaternion);
    else sim.aircraft.group.quaternion.copy(sim.quaternion);
    sim.aircraft.group.updateMatrixWorld(true);
    // Tracks recorded before #1295 carry no contact; they keep the aircraft origin.
    const point = recordedVector(crash.point, sim.position) ?? sim.position.clone();
    const normal = crash.point ? recordedVector(crash.normal, sim.position) : null;
    // Seed, fuel and ignition replay the live outcome; without them (older
    // tracks) the seed comes from the marker and the burst keeps its legacy
    // 30 s smoke.
    stageCrashScene(sim, {
      type: crash.type, point, normal, speedKnots: crash.speedKnots ?? 0,
      ...(Number.isInteger(crash.seed) ? { seed: crash.seed } : {}),
      ...(Number.isFinite(crash.fuel) ? { fuel: crash.fuel } : {}),
      ...(typeof crash.ignited === 'boolean' ? { ignited: crash.ignited } : {}),
    }, velocity, { time: crash.timeSec });
    // Distance-scaled like a live impact; playExplosion() would latch the audio
    // into its crashed state and mute the replay's own engine mix.
    const camera = sim.camera?.position;
    sim.audio?.playRemoteExplosion?.(camera ? camera.distanceTo(sim.position) : 0,
      crash.type === 'WATER');
  }

  /**
   * Advances a staged crash by `dt` seconds of frame time in fixed physics
   * steps. Secondary contacts show their dust and splashes; their knocks stay
   * silent so the replay's own audio mix is not latched.
   */
  advanceCrash(dt) {
    const sim = this.sim;
    this._crashClock = (this._crashClock ?? 0) + clampFrameDelta(dt);
    const present = cues => cues.forEach(cue => sim.explosionSystem?.spawnDebrisContact?.(cue));
    while (this._crashClock >= CRASH_STEP - 1e-12) {
      this._crashClock -= CRASH_STEP;
      advanceCrashScene(sim, present, CRASH_STEP);
    }
  }

  _clearCrash() {
    if (!this._crashStaged) return;
    this._crashStaged = false;
    const sim = this.sim;
    sim.explosionSystem?.clear?.();
    sim.crashAftermath?.clear?.();
    sim.aircraft.resetCrashVisuals?.();
    sim.aircraftBreakup?.clear?.();
    this._crashClock = 0;
  }

  /** Direction from the last recorded motion before impact, magnitude from the impact speed. */
  _impactVelocity(crash) {
    const samples = this.track.samples;
    let index = samples.length - 1;
    while (index > 1 && samples[index].timeSec > crash.timeSec) index--;
    const a = samples[index - 1];
    const b = samples[index];
    const span = Math.max(1e-6, b.timeSec - a.timeSec);
    const velocity = this.sim.position.clone().set((b.x - a.x) / span, (b.y - a.y) / span, (b.z - a.z) / span);
    const speedMs = Number(crash.speedKnots) / 1.94384;
    if (Number.isFinite(speedMs) && speedMs > 0 && velocity.lengthSq() > 0) velocity.setLength(speedMs);
    return velocity;
  }

  _captureView() {
    const sim = this.sim;
    const camera = sim.cameraSystem;
    return { mode: camera.autoSwitch ? 7 : camera.mode, userModeSelected: camera.userModeSelected,
      userLookOverridden: camera.userLookOverridden, photoCockpit: camera.photoCockpit,
      lookYaw: camera.lookYaw, lookPitch: camera.lookPitch,
      skyTime: sim.sky.timeOfDay, cloud: sim.sky.cloudCover };
  }

  _restoreView(view) {
    const sim = this.sim;
    const camera = sim.cameraSystem;
    camera.setMode(view.mode, true);
    camera.userModeSelected = view.userModeSelected;
    camera.userLookOverridden = view.userLookOverridden;
    camera.photoCockpit = view.photoCockpit;
    camera.lookYaw = view.lookYaw;
    camera.lookPitch = view.lookPitch;
    sim.cameraSystem.snapToTarget(sim.aircraft.group);
    sim.setTimeOfDay(view.skyTime, { persist: false, userChoice: false });
    sim.sky.setCloudCover(view.cloud);
    sim.foliage?.setTimeOfDay(sim.sky.timeOfDay);
    sim.water.syncWithAtmosphere(sim.sky);
  }
}
