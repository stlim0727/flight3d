import { t } from '../i18n/index.js';
import { setMissionDialogueMode, updateMissionDialogue, expandMissionDialogue, minimizeMissionDialogue, hideMissionDialogue, missionDialoguePanel } from '../ui/missionDialogue.js';
import { CameraSystem } from '../cameras/CameraSystem.js';
import { resolveDemoProfile } from './demoProfiles.js';
import { AutopilotControlSession } from '../controls/AutopilotControlSession.js';
import { ScenarioSession } from '../core/ScenarioSession.js';
import { resetFlightSessionState } from '../core/flightSessionState.js';
import { FLOW } from '../ui/GameFlowController.js';

import {
  BUNDLED_DEMO_STAGES, bundledDemoAirport, bundledDemoDefinition, canStartBundledDemo, createBundledDemoScenarios,
} from './scenarios/bundledDemoDefinitions.js';

/** Drives the lifecycle, controls, and presentation of a cinematic demo. */
export class DemoFlightDirector {
  static LUKLA_STAGES = BUNDLED_DEMO_STAGES.lukla;
  static COASTAL_STAGES = BUNDLED_DEMO_STAGES.coastal;
  static STAGES = BUNDLED_DEMO_STAGES.coastal;

  constructor(simulator) {
    this.sim = simulator;
    this.scenarioSession = simulator.scenarioSession ?? new ScenarioSession();
    this.scenarioDriver = {
      phase: 'before-physics',
      start: (session, airport, profile) => this._start(session, airport, profile),
      update: dt => this.update(dt),
      stop: (...args) => {
        this.closeRestartConfirm?.();
        this._stop(...args);
      },
    };
    this.controlSession = null;
    this.isActive = false;
    this.waitingForTerrain = false;
    this.activeDemoAirport = this.sim?.activeAirport || 'coastal';
    this.currentStage = DemoFlightDirector.STAGES.IDLE;
    this.stageTimer = 0;
    this.totalTimer = 0;

    // Retain the named scenario instances used by the demo diagnostics and harnesses.
    Object.assign(this, createBundledDemoScenarios(this, simulator));
    this.activeDemoAircraft = this.sim.currentAircraftId || 'B738';
    this.profile = 'classic';

    // UI element references
    this.bannerEl = null;
    this.titleEl = null;
    this.descEl = null;
    this.skipBtn = null;
    this.closeBtn = null;
    this.openBtn = null;
    this.badgeEl = null;
    this.pillTextEl = null;
    this.isBannerMinimized = false;
    this.missionDialogueMode = 'demo';

    // Approach tracking state
    this.approachFlarInitiated = false;
    this.touchdownConfirmed = false;

    // Audio initial click flag
    this.audioInitiated = false;

    // Restart confirmation dialog state
    this.isRestartConfirmOpen = false;
    this.restartDialogEl = null;
    this.restartConfirmBtn = null;
    this.restartCancelBtn = null;
    this.restartCloseBtn = null;

    // Track whether user has manually changed camera view in current stage
    this.userCameraOverridden = false;
    this.userTimeOfDayOverridden = false;
    this._boundOnCycleMode = () => this.onUserCameraChange();
  }

  getActiveDemoDefinition() {
    return bundledDemoDefinition(this.activeDemoAircraft, this.activeDemoAirport, this.profile);
  }

  getActiveScenario() {
    return this[this.getActiveDemoDefinition().slot];
  }

  initUI() {
    this.bannerEl = document.getElementById('demo-banner');
    this.bannerOriginalParent = this.bannerEl?.parentElement ?? null;
    this.titleEl = document.getElementById('demo-stage-title');
    this.descEl = document.getElementById('demo-stage-desc');
    this.skipBtn = document.getElementById('btn-skip-demo');
    this.closeBtn = document.getElementById('btn-demo-close');
    this.openBtn = document.getElementById('btn-demo-open');
    this.demoBtn = document.getElementById('btn-demo');
    this.badgeEl = this.bannerEl?.querySelector('.demo-badge');
    this.badgeTextEl = document.getElementById('demo-badge-text');
    this.pillTextEl = document.getElementById('demo-pill-text');
    this.preferredPosition = 'top-center';

    if (this.demoBtn) {
      this.demoBtn.addEventListener('click', () => {
        if (this.isActive) {
          this.requestRestart();
        } else {
          this.start();
        }
      });
    }

    if (this.skipBtn) {
      this.skipBtn.addEventListener('click', () => {
        this.missionDialogueAction?.();
      });
    }

    if (this.closeBtn) {
      this.closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeBanner();
      });
    }

    if (this.openBtn) {
      this.openBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openBanner();
      });
    }

    // Toggle banner only on non-interactive banner regions (not buttons, selects, or spectator controls)
    if (this.bannerEl) {
      this.bannerEl.addEventListener('click', (e) => {
        const target = e.target;
        if (target?.closest?.('button, select, input, textarea, a, .spectator-banner-controls')) return;
        if (target !== this.skipBtn && target !== this.closeBtn && !this.skipBtn?.contains(target) && !this.closeBtn?.contains(target)) {
          this.toggleBanner();
        }
      });
    }

    this.restartDialogEl = document.getElementById('demo-restart-dialog');
    this.restartConfirmBtn = document.getElementById('btn-demo-restart-confirm');
    this.restartCancelBtn = document.getElementById('btn-demo-restart-cancel');
    this.restartCloseBtn = document.getElementById('btn-demo-restart-close');

    if (this.restartConfirmBtn) {
      this.restartConfirmBtn.addEventListener('click', () => this.confirmRestart());
    }
    if (this.restartCancelBtn) {
      this.restartCancelBtn.addEventListener('click', () => this.cancelRestart());
    }
    if (this.restartCloseBtn) {
      this.restartCloseBtn.addEventListener('click', () => this.cancelRestart());
    }
    if (this.restartDialogEl) {
      this.restartDialogEl.addEventListener('click', (e) => {
        if (e.target === this.restartDialogEl) this.cancelRestart();
      });
    }

    // Keyboard shortcut for cancelling demo (ESC) or requesting demo restart (P)
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', (e) => {
        if (e.target?.closest?.('select')) return;
        if (this.sim.gameFlow?.blocksFlightInput?.()) return;

        if (this.isRestartConfirmOpen) {
          if (e.key === 'Escape') {
            e.preventDefault?.();
            e.stopPropagation?.();
            this.cancelRestart();
            return;
          }
          if (e.key === 'Enter' || e.key === 'p' || e.key === 'P') {
            e.preventDefault?.();
            e.stopPropagation?.();
            this.confirmRestart();
            return;
          }
          return;
        }

        if (e.key === 'Escape' && this.isActive) {
          this.requestManualControl();
          e.preventDefault?.();
        } else if ((e.key === 'p' || e.key === 'P') && !e.target?.matches?.('input, textarea')) {
          this.requestRestart();
        }
      });
    }
  }

  requestRestart() {
    if (this.sim.multiplayer?.active) return;
    if (this.isRestartConfirmOpen) return;
    this.isRestartConfirmOpen = true;
    if (this.sim?.controls?.releaseAllKeys) this.sim.controls.releaseAllKeys();
    if (this.sim?.syncAudioPause) this.sim.syncAudioPause();
    if (this.restartDialogEl) {
      this.restartDialogEl.hidden = false;
      this.restartDialogEl.classList.add('visible');
      this.restartCancelBtn?.focus?.({ preventScroll: true });
    }
  }

  confirmRestart() {
    this.closeRestartConfirm();
    this.start();
  }

  cancelRestart() {
    this.closeRestartConfirm();
  }

  closeRestartConfirm() {
    if (!this.isRestartConfirmOpen && (!this.restartDialogEl || this.restartDialogEl.hidden)) return;
    this.isRestartConfirmOpen = false;
    if (this.restartDialogEl) {
      this.restartDialogEl.hidden = true;
      this.restartDialogEl.classList.remove('visible');
    }
    if (this.sim?.syncAudioPause) this.sim.syncAudioPause();
  }

  requestManualControl() {
    const { manualControlOptions } = this.getActiveDemoDefinition();
    if (this.isActive && manualControlOptions && this.sim?.voiceChallengeOverlay) {
      this.sim.voiceChallengeOverlay.show({
        options: manualControlOptions(),
        onPass: () => {
          this.stop(() => t('manual.control.engaged'));
        }
      });
      return;
    }

    this.stop(() => t('manual.control.engaged'));
  }

  closeBanner() {
    this.isBannerMinimized = true;
    minimizeMissionDialogue(this);
  }

  openBanner() {
    this.isBannerMinimized = false;
    expandMissionDialogue(this);
    this.sim.flightUi?.setPanels('mission-banner', [missionDialoguePanel(this)]);
  }

  toggleBanner() {
    if (this.isBannerMinimized) {
      this.openBanner();
    } else {
      this.closeBanner();
    }
  }

  start(targetAirport = null, requestedProfile = this.sim.lobby?.demoProfile) {
    if (this.sim.multiplayer?.active) return false;
    this.closeRestartConfirm?.();
    // The bridge flight is flown by hand; a demo may only take over another airport.
    if (this.sim.bridgeFlight?.active && (!targetAirport || targetAirport === this.sim.activeAirport)) return false;
    if (!canStartBundledDemo(this.sim.currentAircraftId, targetAirport || this.sim.activeAirport, requestedProfile)) return false;
    this.sim.devRunner?.stop();
    if (this.isActive) this.stop();
    if (!this.resolvedTime && Number.isFinite(this.sim.sky?.timeOfDay)) {
      this.resolvedTime = { hours: this.sim.sky.timeOfDay, device: Boolean(this.sim.deviceTimeOfDay) };
    }
    this.sim.stopAddonScenario?.();
    return this.scenarioSession.start(this.scenarioDriver, targetAirport, requestedProfile);
  }

  _start(session, targetAirport, requestedProfile) {
    this.sim.setCustomWorldOrigin?.(null);
    this.sim.activeMapPlace = null;
    this.activeDemoAircraft = this.sim.currentAircraftId || 'B738';

    const airport = targetAirport || this.sim.activeAirport || (this.sim.luklaTerrain ? 'lukla' : 'coastal');
    const { labelKey, streamedAirport } = bundledDemoAirport(airport);
    if (streamedAirport) this._prepareAirportStream(streamedAirport);
    const airportSwitch = (this.sim.setAirport && this.sim.activeAirport !== airport)
      ? this.sim.setAirport(airport)
      : null;

    this.activeDemoAirport = airport;
    this.profile = resolveDemoProfile(this.activeDemoAircraft, airport, requestedProfile).id;
    resetFlightSessionState(this.sim, {
      clearCrash: true,
      clearWind: true,
      clearControls: true,
      releaseParkingBrake: false,
      resetAudio: false,
    });
    this.isActive = true;
    if (this.sim.controls) {
      this.controlSession ??= new AutopilotControlSession(this.sim.controls, this.sim.autopilot);
      this.controlSession.acquire({ human: false, blockInput: false });
    }
    if (typeof document !== 'undefined') {
      document.body?.classList?.add('demo-active');
    }
    if (typeof this.sim?.updateHUD === 'function') {
      this.sim.updateHUD();
    }

    this.totalTimer = 0;
    this.approachFlarInitiated = false;
    this.touchdownConfirmed = false;
    this.isBannerMinimized = false;
    this.userCameraOverridden = false;
    if (this.sim?.cameraSystem) {
      this.sim.cameraSystem.onCycleMode = this._boundOnCycleMode;
    }

    setMissionDialogueMode(this, 'demo');
    expandMissionDialogue(this);
    this.sim.flightUi?.setPanels('mission-banner', [missionDialoguePanel(this)]);

    // Keep the constructor's auto-start request alive while the asynchronous
    // region or DEM loads. isActive lets Esc, presets and airport changes cancel it.
    const waitingForAirportSwitch = Boolean(this.sim.setAirport && this.sim.activeAirport !== airport);
    const streamer = this.sim.airportStreamer;
    const waitingForStreamedAirport = Boolean(streamedAirport && streamer && !streamer.regionFor?.(streamedAirport));
    this.waitingForTerrain = waitingForAirportSwitch || waitingForStreamedAirport
      || Boolean(streamedAirport && this.sim.currentTerrain?.isLoaded === false);
    if (this.waitingForTerrain) {
      // Discard the previous airport's pose once the destination airport is active.
      // Cancellation must leave a safe runway spawn rather than sea-level flight.
      if (!waitingForAirportSwitch) {
        this.sim.setPreset('runway', true);
      }
      this.currentStage = DemoFlightDirector.STAGES.IDLE;
      this.getActiveScenario().result = { status: 'pending', airborne: false };
      this.updateBanner(() => t('loading.lukla.terrain'), () => t('the.demo.will.start.when.terrain.data'));
      this.sim.controls?.setParkingBrake?.(true);
      this.sim.gear?.setBrakes(1);
      if (waitingForAirportSwitch && typeof airportSwitch?.then === 'function') {
        const expectedAirport = airport;
        const expectedProfile = this.profile;
        airportSwitch.then(() => {
          if (!this.scenarioSession.isCurrent(session) || !this.waitingForTerrain) return;
          if (this.sim.activeAirport !== expectedAirport) {
            this.stop();
            return;
          }
          if (this.sim.currentTerrain?.isLoaded !== false) {
            this.start(expectedAirport, expectedProfile);
          } else {
            this.sim.setPreset('runway', true);
            this.sim.controls?.setParkingBrake?.(true);
            this.sim.gear?.setBrakes(1);
          }
        }).catch(() => {
          if (this.scenarioSession.isCurrent(session) && this.waitingForTerrain) {
            this.stop();
          }
        });
      }
      return;
    }
    this.sim.controls?.setParkingBrake?.(false);
    this.demoBtn?.classList.add('active');

    // Ensure audio starts on first user interaction or when allowed
    if (!this.audioInitiated && this.sim.audio) {
      this.sim.audio.init();
      this.sim.audio.ensureContextRunning();
      this.audioInitiated = true;
    }

    const inLobby = this.sim?.gameFlow?.state === FLOW.LOBBY;
    if (!inLobby && this.sim?.cameraSystem && !this.sim.cameraSystem.userModeSelected
        && typeof this.sim.cameraSystem.hasCustomPreferredStartMode === 'function'
        && this.sim.cameraSystem.hasCustomPreferredStartMode()
        && typeof this.sim.cameraSystem.getPreferredStartMode === 'function'
        && typeof this.sim.cameraSystem.setMode === 'function') {
      this.sim.cameraSystem.setMode(this.sim.cameraSystem.getPreferredStartMode(), true);
    }

    // Restore canonical aircraft mass/aero config so overrides from a prior demo
    // (such as Lukla's 43 t empty B738) never leak into the next demo.
    if (typeof this.sim.loadAircraftConfig === 'function' && this.sim.currentAircraftConfig) {
      this.sim.loadAircraftConfig(this.sim.currentAircraftConfig);
    }

    this.setStage(this.getActiveDemoDefinition().openingStage);

    if (this.sim.showToast) {
      this.sim.showToast(() => t('starting.value.cinematic.demo.flight', { value: t(labelKey) }));
    }
  }

  _prepareAirportStream(airportCode) {
    const streamer = this.sim.airportStreamer;
    if (!streamer || this._airportStreamHeld) return;
    streamer.setHome?.(airportCode);
    streamer.holdDestination?.(airportCode);
    streamer.releaseGroundHold?.();
    streamer.ensure?.(airportCode);
    this._airportStreamHeld = true;
  }

  _releaseAirportStream() {
    if (!this._airportStreamHeld) return;
    this._airportStreamHeld = false;
    this.sim.airportStreamer?.releaseDestinationHold?.();
  }

  stopForCrash(crashResult) {
    if (!this.isActive) return;
    this.getActiveScenario().recordFailure?.(crashResult);
    this.stop();
  }

  stop(message = null, keepParkingBrake = false, options = {}) {
    if (!this.scenarioSession.stop(this.scenarioDriver, message, keepParkingBrake, options)) {
      this.closeRestartConfirm?.();
      this._stop(message, keepParkingBrake, options);
    }
  }

  _stop(message, keepParkingBrake, { preserveThrottle = false } = {}) {
    if (!this.isActive) return;
    this.sim?.voiceChallengeOverlay?.hide();
    const { retainSpeedBrakes, cancelResultForAircraft } = this.getActiveDemoDefinition();
    const scenario = this.getActiveScenario();
    scenario.stop?.();
    this.sim.flightUi?.setPanels('demo');
    this.sim.flightUi?.setPanels('mission-banner');
    if (this.activeDemoAircraft === cancelResultForAircraft
      && ['pending', 'running'].includes(scenario.result?.status)) {
      scenario.result.status = 'cancelled';
    }
    this._releaseAirportStream();
    this.waitingForTerrain = false;
    this.isActive = false;
    this.demoBtn?.classList.remove('active');
    this.controlSession?.release();
    this.sim.controls?.clearVirtualInputs?.();
    if (typeof document !== 'undefined') {
      document.body?.classList?.remove('demo-active');
    }
    if (typeof this.sim?.updateHUD === 'function') {
      this.sim.updateHUD();
    }
    const inLobby = this.sim?.gameFlow?.state === FLOW.LOBBY;
    if (!inLobby && this.sim?.cameraSystem && !this.sim.cameraSystem.userModeSelected && !this.userCameraOverridden && typeof this.sim.cameraSystem.setMode === 'function') {
      const startMode = typeof this.sim.cameraSystem.getPreferredStartMode === 'function'
        ? this.sim.cameraSystem.getPreferredStartMode()
        : CameraSystem.MODES.CHASE;
      this.sim.cameraSystem.setMode(startMode);
    }
    this.currentStage = DemoFlightDirector.STAGES.IDLE;
    this.isBannerMinimized = false;

    const handoffThrottle = preserveThrottle ? (this.sim.controls?.throttle ?? 0) : 0;

    // Wheel brakes are pilot equipment, not demo scaffolding: an airframe still
    // rolling on the ground is handed over braked, and the parking brake releases
    // itself once the new pilot advances the thrust levers.
    const holdBrakes = keepParkingBrake || (this.sim.gear?.onGround === true &&
      (this.sim.telemetry?.groundSpeedKnots ?? 0) > 1.0);

    // Release automation while retaining climb thrust for an airborne handoff.
    if (this.sim.engines) {
      this.sim.engines.setReverser(false, true);
      this.sim.engines.setThrottle(handoffThrottle);
    }
    if (this.sim.controls) {
      this.sim.controls.throttle = handoffThrottle;
      if (holdBrakes) {
        if (typeof this.sim.controls.setParkingBrake === 'function') {
          this.sim.controls.setParkingBrake(true);
        }
        this.sim.controls.brakes = 1.0;
      } else {
        if (typeof this.sim.controls.setParkingBrake === 'function') {
          this.sim.controls.setParkingBrake(false);
        }
        this.sim.controls.brakes = 0.0;
      }
    }
    if (this.sim.gear?.setBrakes) {
      this.sim.gear.setBrakes(holdBrakes ? 1.0 : 0.0);
    }
    if (this.sim.aero && !retainSpeedBrakes) {
      this.sim.aero.spoilers = 0.0;
    }

    hideMissionDialogue(this);
    this.sim.flightUi?.setPanels('mission-banner');

    this.userCameraOverridden = false;
    if (this.sim?.cameraSystem?.onCycleMode === this._boundOnCycleMode) {
      this.sim.cameraSystem.onCycleMode = null;
    }

    if (message && this.sim.showToast) {
      this.sim.showToast(message);
    }
  }

  onUserTimeOfDayChange() {
    this.userTimeOfDayOverridden = true;
  }

  clearUserTimeOfDayChange() {
    this.userTimeOfDayOverridden = false;
  }

  setTimeOfDay(hours) {
    if (!this.userTimeOfDayOverridden) {
      this.sim.deviceTimeOfDay = false;
      this.sim.sky?.setTimeOfDay?.(hours);
      this.sim.foliage?.setTimeOfDay?.(hours);
    }
  }

  onUserCameraChange() {
    this.userCameraOverridden = !this.sim.cameraSystem.autoSwitch;
  }

  setStage(newStage, { preserveCamera = false } = {}) {
    this.currentStage = newStage;
    this.stageTimer = 0;
    if (!preserveCamera) this.userCameraOverridden = false;

    const scenario = this.getActiveScenario();
    scenario.enterStage(newStage);
    if (this.isActive && this.currentStage === newStage) {
      this.sim.flightUi?.setPanels('demo', scenario.flightUi?.(newStage));
    }
  }

  update(dt) {
    if (!this.isActive || this.isRestartConfirmOpen) return;
    if (this.waitingForTerrain) {
      if (this.sim.activeAirport !== this.activeDemoAirport) return;
      if (this.sim.currentTerrain?.loadError) {
        this.getActiveScenario().recordFailure({ description: this.sim.currentTerrain.loadError });
        this.stop(() => t('could.not.load.lukla.terrain.refresh.and'));
        return;
      }
      const { streamedAirport } = bundledDemoAirport(this.activeDemoAirport);
      const streamReady = !streamedAirport || !this.sim.airportStreamer
        || Boolean(this.sim.airportStreamer.regionFor?.(streamedAirport));
      if (this.sim.currentTerrain?.isLoaded !== false && streamReady) {
        this.start(this.activeDemoAirport, this.profile);
      }
      return;
    }

    this.stageTimer += dt;
    this.totalTimer += dt;

    const scenario = this.getActiveScenario();
    scenario.update(dt);
  }

  updateBanner(title, desc) {
    updateMissionDialogue(this, { title, description: desc });
  }
}
