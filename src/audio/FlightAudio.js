import { DepartureRadio } from './DepartureRadio.js';
import { DEPARTURE_RADIO } from '../config/departureRadio.js';
import { BANGKOK_DEPARTURE_RADIO } from '../config/bangkokDepartureRadio.js';
import { exteriorDistanceGain, exteriorAirCutoff, dopplerFactor } from './distanceAcoustics.js';
import { t } from '../i18n/index.js';
import { MasterMixerChain } from './nodes/MasterMixerChain.js';
import { TurbofanSynthesizer } from './nodes/TurbofanSynthesizer.js';
import { PistonSynthesizer } from './nodes/PistonSynthesizer.js';
import { HelicopterSynthesizer } from './nodes/HelicopterSynthesizer.js';
import { RemoteEngineAudio } from './nodes/RemoteEngineAudio.js';
import { AirflowSynthesizer } from './nodes/AirflowSynthesizer.js';
import { AirframeSoundEffects } from './nodes/AirframeSoundEffects.js';
import { WarningSynthesizer } from './nodes/WarningSynthesizer.js';
import { CombatSoundEffects } from './nodes/CombatSoundEffects.js';
import { ImpactSoundEffects } from './nodes/ImpactSoundEffects.js';
import { GpwsCalloutSystem } from './nodes/GpwsCalloutSystem.js';
import { PAPER_SHEET, playPaperSheet } from './paperMapSound.js';

// Above any aircraft this simulator flies; teleports are identified by their
// implausible per-frame displacement instead of a low speed clamp.
const MAX_LISTENER_SPEED_MPS = 1200;
const TELEPORT_STEP_MULTIPLIER = 2;
// Several legs or patches failing in one impact are heard as one break.
const IMPACT_CUE_COALESCE_S = 0.12;

export class FlightAudio {
  constructor() {
    this.ctx = null;
    this.isMuted = this.isPaused = this.isInitialized = this.crashed = this.touchdownActive = this.isReplayPaused = false;
    this.volume = this.engineVolume = 1.0;
    this.lastTouchdownTime = -Infinity;
    this._lastImpactCue = { snap: -Infinity, knock: -Infinity, debris: -Infinity };
    this._alertId = null;
    this._threatLevel = 0;
    this.remoteEngines = null;
    this._listenerPosition = null;
    this._listenerVelocity = { x: 0, y: 0, z: 0 };
    const rOpts = (dir, cfg) => ({
      context: () => this.ctx, output: () => this.masterGain,
      muted: () => this.isMuted || this.volume === 0,
      baseUrl: import.meta.env?.BASE_URL ?? '/', audioDir: dir, radioConfig: cfg,
    });
    this.departureRadio = new DepartureRadio(rOpts('audio/departure', DEPARTURE_RADIO));
    this.bangkokRadio = new DepartureRadio(rOpts('audio/bangkok', BANGKOK_DEPARTURE_RADIO));
    this.gpws = new GpwsCalloutSystem(this);
    this.loadAircraftConfig();
  }

  get lastRadioAlt() { return this.gpws.lastRadioAlt; }
  set lastRadioAlt(v) { this.gpws.lastRadioAlt = v; }
  get calledAltitudes() { return this.gpws.calledAltitudes; }
  get alertId() { return this.warnings ? this.warnings.alertId : this._alertId; }
  set alertId(v) { if (this.warnings) this.warnings.alertId = v; else this._alertId = v; }
  get threatLevel() { return this.warnings ? this.warnings.threatLevel : this._threatLevel; }
  set threatLevel(v) { if (this.warnings) this.warnings.threatLevel = v; else this._threatLevel = v; }
  get isPiston() { return this.profile.engineType === 'piston'; }
  get isHelicopter() { return this.profile.engineType === 'turboshaft'; }
  get effectiveVolume() { return (this.isMuted || this.isPaused) ? 0.0 : this.volume; }
  get gunFireNodes() { return this.combat?.gunFireNodes ?? null; }
  set gunFireNodes(v) { if (this.combat) this.combat.gunFireNodes = v; }
  get missileFlightNodes() { return this.combat?.missileFlightNodes ?? null; }
  set missileFlightNodes(v) { if (this.combat) this.combat.missileFlightNodes = v; }

  cancelSpeech() { this.gpws.cancelSpeech(); }
  pickSynthVoice(s) { return this.gpws.pickSynthVoice(s); }
  playGpwsCallout(t) { this.gpws.playGpwsCallout(t); }

  reset() {
    this.combat?.reset(); this.crashed = this.touchdownActive = false; this.lastTouchdownTime = -Infinity;
    this._lastImpactCue.snap = this._lastImpactCue.knock = this._lastImpactCue.debris = -Infinity;
    this.remoteEngines?.stopAll();
    this.impacts?.silence(this.ctx?.currentTime ?? 0);
    this._listenerPosition = null;
    this._listenerVelocity.x = this._listenerVelocity.y = this._listenerVelocity.z = 0;
    this.alertId = null; this.threatLevel = 0;
    this.gpws?.reset(); this.departureRadio.stop(); this.bangkokRadio?.stop(); this.warnings?.reset();
    if (this.packGain) this.packGain.gain.setTargetAtTime(this.isPiston || this.isHelicopter ? 0 : 0.16, this.ctx?.currentTime ?? 0, 0.04);
  }

  silenceEngines() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.turbofan?.silence(now); this.piston?.silence(now); this.helicopter?.silence(now); this.warnings?.silence(now); this.impacts?.silence(now);
  }

  loadAircraftConfig(config = {}) {
    this.aircraftId = config.id || 'B738';
    const s = config.audio || {};
    this.profile = {
      engineType: s.engineType || 'jet',
      idleN1: config.propulsion?.idleN1Percent ?? 22, maxN1: config.propulsion?.togaN1Percent ?? 100,
      idleRpm: s.idleRpm ?? 700, maxRpm: s.maxRpm ?? 2700,
      cylinders: s.cylinders ?? 4, propellerBlades: s.propellerBlades ?? 2,
      rotorBlades: s.rotorBlades ?? 5, nominalRpm: s.nominalRpm ?? 492,
      hasStallHorn: this.aircraftId === 'C172' || config.stallWarning?.type === 'pneumaticHorn',
    };
    this.reset();
    this.silenceEngines();
  }

  init(context = null) {
    if (this.isInitialized) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = context || new AudioCtx();
      if (typeof this.ctx.onstatechange !== 'undefined') {
        this.ctx.onstatechange = () => {
          if (this.ctx && (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted')) this.ctx.resume().catch(() => {});
        };
      }
      Object.assign(this, MasterMixerChain.create(this.ctx, this.effectiveVolume, this.engineVolume, this.isReplayPaused));
      this.airflow = new AirflowSynthesizer(this.ctx, this.cockpitFilter);
      this.turbofan = new TurbofanSynthesizer(this.ctx, this.engineBus);
      this.piston = new PistonSynthesizer(this.ctx, this.engineBus, this.turbofan.engineNoiseBuffer);
      this.helicopter = new HelicopterSynthesizer(this.ctx, this.engineBus, this.turbofan.engineNoiseBuffer);
      this.airframe = new AirframeSoundEffects(this.ctx, this.cockpitFilter);
      this.impacts = new ImpactSoundEffects(this.ctx, this.cockpitFilter);
      this.warnings = new WarningSynthesizer(this.ctx, this.masterGain, this.cockpitFilter);
      this.combat = new CombatSoundEffects(this.ctx, this.masterGain, this.ambientBus, () => this.silenceOnCrash(), () => this.isReplayPaused);
      this.remoteEngines = new RemoteEngineAudio(this.ctx, this.masterGain, this.turbofan.engineNoiseBuffer);
      this.remoteEngines.setEngineVolume(this.engineVolume);
      Object.assign(this, this.airflow, this.turbofan, this.piston, this.airframe, this.warnings);
      delete this.alertId; delete this.threatLevel;
      if (this._alertId !== null) this.warnings.alertId = this._alertId;
      if (this._threatLevel !== 0) this.warnings.threatLevel = this._threatLevel;

      this.isInitialized = true;
      for (const n of ['engineGain', 'turbineGain', 'turbineGain2', 'pistonGain', 'propGain', 'propModGain', 'gStrainGain']) {
        this[n]?.gain.setValueAtTime(0, this.ctx.currentTime);
      }
      this.packGain.gain.setValueAtTime(this.isPiston || this.isHelicopter || this.crashed ? 0 : 0.16, this.ctx.currentTime);
    } catch (e) {
      console.warn('Web Audio initialization error:', e);
    }
  }

  ensureContextRunning() {
    if (this.ctx && (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted')) this.ctx.resume().catch(() => {});
  }

  setVolume(vol) {
    this.volume = Math.max(0.0, Math.min(1.0, vol));
    if (this.volume > 0.0) this.isMuted = false;
    if (this.volume === 0) {
      this.cancelSpeech(); this.stopGunFire(); this.stopMissileFlight(); this.departureRadio.stop(); this.bangkokRadio?.stop();
      this.remoteEngines?.stopAll();
      this.combat?.cancelPendingExplosions();
    }
    this.applyMasterGain();
  }

  setEngineVolume(level) {
    if (!Number.isFinite(level)) return this.engineVolume;
    this.engineVolume = Math.max(0, Math.min(1, level));
    this.engineBus?.gain.setTargetAtTime(this.engineVolume, this.ctx?.currentTime ?? 0, 0.05);
    this.remoteEngines?.setEngineVolume(this.engineVolume);
    return this.engineVolume;
  }

  setMuted(m) {
    this.isMuted = !!m;
    if (this.isMuted) {
      this.cancelSpeech(); this.departureRadio.stop(); this.bangkokRadio?.stop();
      this.remoteEngines?.stopAll();
      this.combat?.cancelPendingExplosions();
    }
    this.applyMasterGain();
  }

  setRadioPaused(p) { this.departureRadio.setPaused(p); this.bangkokRadio?.setPaused(p); }
  setRadioSilenced(s) { this.departureRadio.setSilenced(s); this.bangkokRadio?.setSilenced(s); }
  setPaused(p) {
    this.isPaused = !!p;
    if (this.isPaused) { this.cancelSpeech(); this.remoteEngines?.stopAll(); this.combat?.cancelPendingExplosions(); }
    this.applyMasterGain();
  }

  setReplayPaused(paused) {
    this.isReplayPaused = !!paused;
    if (this.isReplayPaused) {
      this.cancelSpeech(); this.stopGunFire(); this.stopMissileFlight();
      this.remoteEngines?.stopAll();
      this.combat?.cancelPendingExplosions();
      this.departureRadio.stop(); this.bangkokRadio?.stop();
      this.warningGain?.gain.setValueAtTime(0, this.ctx?.currentTime ?? 0);
    }
    if (this.ambientBus && this.ctx) this.ambientBus.gain.setTargetAtTime(this.isReplayPaused ? 0 : 1, this.ctx.currentTime, 0.05);
  }

  applyMasterGain() {
    if (this.masterGain && this.ctx) {
      const g = this.effectiveVolume;
      if (typeof this.masterGain.gain.setTargetAtTime === 'function') this.masterGain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.05);
      else this.masterGain.gain.setValueAtTime(g, this.ctx.currentTime);
    }
  }

  cycleVolume() {
    this.setMuted(!this.isMuted); this.volume = 1.0; this.applyMasterGain();
    return this.getVolumeState();
  }

  getVolumeState() {
    if (this.isMuted) return { muted: true, level: 0, mode: 'muted', text: t('audio.muted'), icon: '🔇' };
    return { muted: false, level: 1.0, mode: 'normal', text: t('normal.volume.100'), icon: '🔊' };
  }

  update(dt, state, isCockpitCam, cameraDistanceMeters = 0, spatial = null) {
    if (!this.isInitialized || !this.ctx || this.crashed) return;
    const now = this.ctx.currentTime;
    const listenerPosition = spatial?.camera?.position ?? null;
    const timeScale = Number.isFinite(spatial?.timeScale) && spatial.timeScale > 0 ? spatial.timeScale : 1;
    this._trackListener(listenerPosition, dt * timeScale);
    const doppler = isCockpitCam || !spatial?.position || !listenerPosition
      ? 1
      : dopplerFactor(spatial.position, spatial.velocity, listenerPosition, this._listenerVelocity);
    if (isCockpitCam) {
      const consciousness = state.pilot?.consciousness ?? 1.0;
      const muffle = state.pilot?.isGLOC ? 0.14 : Math.max(0.14, Math.min(1.0, consciousness));
      this.cockpitFilter.frequency.setTargetAtTime(2700 * muffle, now, 0.1);
      this.distanceGain.gain.setTargetAtTime(1.0, now, 0.1);
    } else {
      this.cockpitFilter.frequency.setTargetAtTime(exteriorAirCutoff(cameraDistanceMeters), now, 0.1);
      this.distanceGain.gain.setTargetAtTime(exteriorDistanceGain(cameraDistanceMeters), now, 0.1);
    }

    this.warnings?.updateGStrain(state, now, isCockpitCam);
    if (this.isHelicopter) {
      this.turbofan?.silence(now);
      this.piston?.silence(now);
      this.helicopter?.update(state, now, this.profile, doppler);
    } else if (this.isPiston) {
      this.helicopter?.silence(now);
      this.piston?.update(state, now, this.profile, doppler);
    } else {
      this.helicopter?.silence(now);
      this.turbofan?.update(state, now, doppler);
    }
    this.airflow?.update(state, now);
    this.airframe?.update(state, now);
    this.impacts?.updateScrape(state.bodyScrape, now);

    // A water touchdown is heard as the water impact, not as tyres on pavement.
    if (state.touchdown && !this.touchdownActive && !state.onWater && !state.crashed && now - this.lastTouchdownTime >= 0.25) {
      this.lastTouchdownTime = now;
      this.playTouchdownScreech(state.groundSpeedKnots ?? state.iasKnots ?? 0);
      this.playTouchdownThump(state.touchdownSinkRate ?? Math.abs(state.vsiFpm ?? 0) / 196.85);
    }
    this.touchdownActive = !!state.touchdown;

    const alert = this.warnings?.updateWarnings(dt, state, now, this.isPiston, this.aircraftId, v => {
      this.cancelSpeech(); if (v) this.playGpwsCallout(v);
    }, this.profile.hasStallHorn);
    this.gpws.update(state, alert);
    this.warnings?.updateThreatAlert(dt, state.rwrLevel || 0, this.isMuted, this.volume);
  }

  _trackListener(position, dt) {
    if (!position) {
      this._listenerPosition = null;
      this._listenerVelocity.x = this._listenerVelocity.y = this._listenerVelocity.z = 0;
      return;
    }
    const previous = this._listenerPosition;
    if (!previous) {
      this._listenerPosition = { x: position.x, y: position.y, z: position.z };
      this._listenerVelocity.x = this._listenerVelocity.y = this._listenerVelocity.z = 0;
      return;
    }
    if (Number.isFinite(dt) && dt > 1e-4) {
      const dx = position.x - previous.x;
      const dy = position.y - previous.y;
      const dz = position.z - previous.z;
      const displacement = Math.hypot(dx, dy, dz);
      // Replay cuts, respawns and camera-mode snaps jump farther than any real
      // aircraft can in one frame. Treat only that as a teleport: a genuine
      // 500 m/s chase must keep matching its host instead of clamping to 400.
      const maxStep = Math.max(50, MAX_LISTENER_SPEED_MPS * dt * TELEPORT_STEP_MULTIPLIER);
      if (displacement > maxStep) {
        this._listenerVelocity.x = this._listenerVelocity.y = this._listenerVelocity.z = 0;
      } else {
        let vx = dx / dt;
        let vy = dy / dt;
        let vz = dz / dt;
        const speed = Math.hypot(vx, vy, vz);
        if (speed > MAX_LISTENER_SPEED_MPS) {
          const scale = MAX_LISTENER_SPEED_MPS / speed;
          vx *= scale; vy *= scale; vz *= scale;
        }
        this._listenerVelocity.x = vx;
        this._listenerVelocity.y = vy;
        this._listenerVelocity.z = vz;
      }
    }
    previous.x = position.x; previous.y = position.y; previous.z = position.z;
  }

  syncRemoteEngines(targets, camera = null) {
    if (!this.ctx || !this.remoteEngines || this.isMuted || this.volume === 0
      || this.isPaused || this.isReplayPaused || this.crashed) {
      this.remoteEngines?.stopAll();
      return;
    }
    this.remoteEngines.update(targets, camera, this._listenerVelocity);
  }

  cancelPendingExplosions() {
    this.combat?.cancelPendingExplosions();
  }

  playDepartureRadio(stage, profile = 'departure') {
    this.ensureContextRunning();
    return (profile === 'bangkok' ? this.bangkokRadio : this.departureRadio).play(stage);
  }

  /** One paper-chart rustle; silent while muted, paused or after a crash. Returns whether it played. */
  playMapSheet(sheet) {
    if (!this.ctx || !this.masterGain || this.effectiveVolume === 0 || this.crashed) return false;
    this.ensureContextRunning();
    // The chart is in the pilot's hands, so it bypasses the cabin filter and
    // exterior distance attenuation applied to airframe sounds.
    playPaperSheet(this.ctx, this.masterGain, sheet);
    return true;
  }
  playMapUnfold() { return this.playMapSheet(PAPER_SHEET.unfold); }
  playMapFold() { return this.playMapSheet(PAPER_SHEET.fold); }

  playContactNoise(d, f, l, t = 'lowpass') {
    if (this.ctx && this.effectiveVolume !== 0) AirframeSoundEffects.playContactNoise(this.ctx, this.cockpitFilter, d, f, l, t);
  }
  playTouchdownScreech(spd = 100) {
    const s = Math.min(1, Math.max(0, spd) / 100);
    if (s > 0) this.playContactNoise(0.12 + 0.08 * s, 1800, 0.32 * s, 'bandpass');
  }
  playTouchdownThump(snk = 1.5) {
    const s = Math.min(1, Math.max(0, snk) / 3);
    if (s > 0) { this.playContactNoise(0.28, 180, 1.2 * s); this.playContactNoise(0.09, 650, 0.35 * s); }
  }

  silenceOnCrash() {
    this.crashed = true; this.cancelSpeech(); this.departureRadio.stop(); this.bangkokRadio?.stop();
    this.remoteEngines?.stopAll();
    this.combat?.cancelPendingExplosions();
    if (this.ctx) {
      this.impacts?.silence(this.ctx.currentTime, 0.02);
      this.helicopter?.silence(this.ctx.currentTime, 0.02);
      for (const n of ['engineGain', 'turbineGain', 'turbineGain2', 'pistonGain', 'propGain', 'propModGain', 'windGain', 'rumbleGain', 'packGain', 'warningGain', 'gStrainGain']) this[n]?.gain.setValueAtTime(0, this.ctx.currentTime);
    }
  }

  /**
   * Own-aircraft crash. `impact` ({ surface, severity } from `crashImpactCue`)
   * layers the struck surface over the detonation; water takes the layered
   * water impact instead, since nothing burns there.
   */
  playExplosion(w = false, impact = null) {
    this.silenceOnCrash();
    const layered = Boolean(impact && this.impacts && this.effectiveVolume !== 0);
    if (impact?.surface === 'water') {
      if (layered) this.impacts.playWaterImpact(impact.severity, this.masterGain);
      return;
    }
    // A crash whose fuel did not catch (#1382) breaks up without a detonation.
    if (impact?.ignited !== false) this.combat?.playExplosion(w, this.isMuted);
    if (!layered) return;
    if (impact.surface === 'tree') this.impacts.playCrunch(impact.severity, this.masterGain);
    else if (impact.surface === 'structure') this.impacts.playSnap(impact.severity, this.masterGain);
    else if (impact.surface === 'ground') this.impacts.playSnap(0.7 * impact.severity, this.masterGain);
  }

  /** Gear or body part failing without a crash; heard through aircraft acoustics. */
  playStructuralSnap(severity = 1) {
    if (this._impactCueReady('snap', severity)) this.impacts.playSnap(severity);
  }

  /** A body patch first touching the ground, e.g. a wingtip or tail strike. */
  playBodyContactKnock(severity = 1) {
    if (this._impactCueReady('knock', severity)) this.impacts.playKnock(severity);
  }

  /**
   * Wreckage striking the sea (a small slap) after a crash. Ground debris knocks
   * are suppressed after a total crash so post-impact wreckage does not rattle.
   */
  playDebrisContact(severity = 1, surface = 'ground') {
    if (surface !== 'water') return;
    if (!this.ctx || !this.impacts || this.effectiveVolume === 0 || !(severity > 0)) return;
    const now = this.ctx.currentTime;
    if (now - this._lastImpactCue.debris < IMPACT_CUE_COALESCE_S) return;
    this._lastImpactCue.debris = now;
    this.impacts.playWaterImpact(0.25 * severity, this.masterGain);
  }

  _impactCueReady(kind, severity) {
    if (!this.ctx || !this.impacts || this.effectiveVolume === 0 || this.crashed || !(severity > 0)) return false;
    const now = this.ctx.currentTime;
    if (now - this._lastImpactCue[kind] < IMPACT_CUE_COALESCE_S) return false;
    this._lastImpactCue[kind] = now;
    return true;
  }

  playRwrTone(lvl) { this.warnings?.playRwrTone(lvl); }
  playLockTone() { this.warnings?.playLockTone(this.isMuted, this.volume); }
  updateThreatAlert(dt, lvl) { this.warnings?.updateThreatAlert(dt, lvl, this.isMuted, this.volume); }
  startGunFire(distance = 0) { this.combat?.startGunFire(this.isMuted, this.volume, distance); }
  stopGunFire() { this.combat?.stopGunFire(); }
  playMissileLaunch(d = 0) { this.combat?.playMissileLaunch(d, this.isMuted, this.volume); }
  playFlareDispense(d = 0) { this.combat?.playFlareDispense(d, this.isMuted, this.volume); }
  playChaffDispense(d = 0) { this.combat?.playChaffDispense(d, this.isMuted, this.volume); }
  syncMissileFlight(m, c = null) { this.combat?.syncMissileFlight(m, c, this.isMuted, this.volume); }
  stopMissileFlight() { this.combat?.stopMissileFlight(); }
  playRemoteExplosion(d = 0, w = false, options = null) { this.combat?.playRemoteExplosion(d, w, this.isMuted, options); }
  playAntiAirBurst(d = 0, options = null) { this.combat?.playAntiAirBurst(d, this.isMuted, this.volume, options); }
  syncAntiAirWhiz(v = [], c = null) { this.combat?.syncAntiAirWhiz(v, c, this.isMuted, this.volume); }
  playBulletHit(d = 0, options = null) { this.combat?.playBulletHit(d, options, this.isMuted, this.volume); }
  syncCarrierAlert(v = [], c = null) { this.combat?.syncCarrierAlert(v, c, this.isMuted, this.volume); }
  /** Ditching: the layered water impact, with the engine and wind smothered. */
  playWaterSplash(severity = 1) {
    this.cancelSpeech();
    this.engineGain?.gain.setTargetAtTime(0, this.ctx?.currentTime ?? 0, 0.4);
    this.windGain?.gain.setTargetAtTime(0.05, this.ctx?.currentTime ?? 0, 0.8);
    if (this.ctx && !this.isMuted) this.impacts?.playWaterImpact(severity, this.masterGain);
  }
  duckAmbient(d = 0.3, h = 0.4) { this.combat?.duckAmbient(d, h); }
}
