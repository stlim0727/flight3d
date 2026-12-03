import { SihwaTourScenario } from './scenarios/SihwaTourScenario.js';
import { F16LuklaScenario } from './scenarios/F16LuklaScenario.js';
import { F16CanyonSlalomScenario } from './scenarios/F16CanyonSlalomScenario.js';
import { F16CanyonChaseScenario } from './scenarios/F16CanyonChaseScenario.js';
import { IncheonDepartureScenario } from './scenarios/IncheonDepartureScenario.js';
import { JejuBangkokDepartureScenario } from './scenarios/JejuBangkokDepartureScenario.js';
import { IncheonCessnaScenario } from './scenarios/IncheonCessnaScenario.js';
import { t } from '../i18n/index.js';
import { setMissionDialogueMode, updateMissionDialogue, expandMissionDialogue, minimizeMissionDialogue, hideMissionDialogue, missionDialoguePanel } from '../ui/missionDialogue.js';
import { CameraSystem } from '../cameras/CameraSystem.js';
import { LuklaCircuitScenario } from './scenarios/LuklaCircuitScenario.js';
import { CessnaDemoScenario } from './scenarios/CessnaDemoScenario.js';
import { CessnaProximityScenario } from './scenarios/CessnaProximityScenario.js';
import { resolveDemoProfile } from './demoProfiles.js';
import { CoastalDemoScenario } from './scenarios/CoastalDemoScenario.js';
import { NeonDepartureScenario } from './scenarios/NeonDepartureScenario.js';
import { AutopilotControlSession } from '../controls/AutopilotControlSession.js';
import { F16GimpoScenario } from './scenarios/F16GimpoScenario.js';
import { ScenarioSession } from '../core/ScenarioSession.js';

/**
 * Autonomous Cinematic Demo Flight Director
 * 
 * Modular, scenario-driven demo flight architecture supporting:
 * 1. Nepal Tenzing-Hillary Airport (Lukla VNLK):
 *    - Continuous, non-teleporting circuit flight:
 *    - Runway 24 Downhill 11.7% Cliff Dive Takeoff Roll (Cockpit View, TOGA 100%)
 *    - Dudh Kosi Canyon Gorge Plunge & Liftoff (Gear Cam, Retraction over gorge)
 *    - 180° Canyon Turnaround & Himalayan Summit Panorama (Flyby / Chase View at 3,000m)
 *    - Canyon Final Approach to RW06 on 4.28° Steep Glideslope (Cockpit Captain View)
 *    - 11.7% Uphill Touchdown, Tire Smoke, Reverser & Full Brake Rollout onto Apron
 *    - Seamless Handover to User Manual Flight
 * 
 * 2. Coastal International Airport (Runway 09L):
 *    - Pre-Flight Drone Orbit Inspection (Elevated 360° Drone View, Flaps 5, Golden Morning)
 *    - Runway 09L Takeoff Roll (Cockpit View, TOGA 100%, Vr rotation)
 *    - Liftoff & Climb (Chase Exterior View, Gear Retraction, Mountains & City)
 *    - Scenic Coastal Banking Turn (Wing View, 20° Bank over Bay & Hills)
 *    - Ocean Waves & Shipping Fleet Cruise (Cinematic Flyby View, Gerstner Waves & Ships)
 *    - 3NM Final Approach on 3° Glideslope (Cockpit View, PAPI Guidance)
 *    - Flare, Touchdown, Spoilers & Reverse Thrust Rollout (Gear/Chase View, Safe Stop)
 *    - Post-Landing Drone Orbit Showcase (Elevated 360° Drone View, Safe Stop Inspection)
 *    - Seamless Handover to User Manual Flight
 */
export class DemoFlightDirector {
  static LUKLA_STAGES = LuklaCircuitScenario.STAGES;
  static COASTAL_STAGES = CoastalDemoScenario.STAGES;
  static STAGES = CoastalDemoScenario.STAGES;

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

    this.sihwaTourScenario=new SihwaTourScenario(this,simulator);
    // Scenarios
    this.luklaScenario = new LuklaCircuitScenario(this, simulator);
    this.coastalScenario = new CoastalDemoScenario(this, simulator);
    this.incheonCessnaScenario = new IncheonCessnaScenario(this, simulator);
    this.incheonDepartureScenario = new IncheonDepartureScenario(this, simulator);
    this.jejuBangkokScenario = new JejuBangkokDepartureScenario(this, simulator);
    this.f16Scenario = new F16LuklaScenario(this, simulator);
    this.f16CanyonScenario = new F16CanyonChaseScenario(this, simulator);
    this.f16SlalomScenario = new F16CanyonSlalomScenario(this, simulator);
    this.cessnaScenario = new CessnaDemoScenario(this, simulator);
    this.cessnaProximityScenario = new CessnaProximityScenario(this, simulator);
    this.neonDepartureScenario = new NeonDepartureScenario(this, simulator);
    this.f16GimpoScenario = new F16GimpoScenario(this, simulator);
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

  getActiveScenario() {
    if(this.activeDemoAirport==='incheon' && this.profile==='gimpo-sortie')return this.f16GimpoScenario;
    if(this.activeDemoAirport==='incheon' && this.profile==='sihwa-tour')return this.sihwaTourScenario;
    if (this.activeDemoAircraft === 'F16') {
      return this.profile === 'canyon-slalom' ? this.f16SlalomScenario
        : this.profile === 'canyon-chase' ? this.f16CanyonScenario : this.f16Scenario;
    }
    if (this.activeDemoAirport === 'incheon' && this.activeDemoAircraft === 'B738') {
      return this.profile === 'jeju-bangkok-2503' ? this.jejuBangkokScenario : this.incheonDepartureScenario;
    }
    if (this.activeDemoAircraft === 'C172') {
      if (this.activeDemoAirport === 'incheon') return this.incheonCessnaScenario;
      return this.profile === 'proximity' ? this.cessnaProximityScenario : this.cessnaScenario;
    }
    if (this.activeDemoAirport === 'neon') return this.neonDepartureScenario;
    return this.activeDemoAirport === 'lukla' ? this.luklaScenario : this.coastalScenario;
  }

  initUI() {
    this.bannerEl = document.getElementById('demo-banner');
    this.bannerOriginalParent = this.bannerEl?.parentElement ?? null;
    this.titleEl = document.getElementById('demo-stage-title');
    this.descEl = document.getElementById('demo-stage-desc');
    this.skipBtn = document.getElementById('btn-skip-demo');
    this.closeBtn = document.getElementById('btn-demo-close');
    this.openBtn = document.getElementById('btn-demo-open');
    this.badgeEl = this.bannerEl?.querySelector('.demo-badge');
    this.badgeTextEl = document.getElementById('demo-badge-text');
    this.pillTextEl = document.getElementById('demo-pill-text');
    this.preferredPosition = 'top-center';

    if (this.skipBtn) {
      this.skipBtn.addEventListener('click', () => {
        this.requestManualControl();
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

    // Toggle demo on banner click (excluding buttons)
    if (this.bannerEl) {
      this.bannerEl.addEventListener('click', (e) => {
        if (e.target !== this.skipBtn && e.target !== this.closeBtn && !this.skipBtn?.contains(e.target) && !this.closeBtn?.contains(e.target)) {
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
    const scenario = this.getActiveScenario();
    if (this.isActive && (scenario === this.incheonDepartureScenario || scenario === this.jejuBangkokScenario) && this.sim?.voiceChallengeOverlay) {
      const isBangkok = scenario === this.jejuBangkokScenario;
      const options = [
        {
          id: 'a',
          tag: 'A',
          primary: isBangkok ? t('departure.bangkok.voice.optA.primary') : t('departure.voice.esc.optA.primary'),
          secondary: isBangkok ? t('departure.bangkok.voice.optA.secondary') : t('departure.voice.esc.optA.secondary'),
          phrases: isBangkok ? [
            'Jeju Air 2503, taking manual control',
            'taking manual control',
            'Jeju Air 2503',
            'Jeju Air Two Five Zero Three',
            '제주항공 2503, 직접 조종 인계',
            '제주항공 이오공삼 직접 조종 인계',
            '제주항공 2503',
            '직접 조종 인계'
          ] : [
            'Jeju Air 1102, taking manual control',
            'taking manual control',
            'Jeju Air 1102',
            '제주항공 1102, 직접 조종 인계',
            '제주항공 일일공이 직접 조종 인계',
            '제주항공 1102',
            '직접 조종 인계'
          ]
        },
        {
          id: 'b',
          tag: 'B',
          primary: t('departure.voice.esc.optB.primary'),
          secondary: t('departure.voice.esc.optB.secondary'),
          phrases: [
            'Disengaging autopilot, manual control',
            'autopilot disconnect',
            'manual control',
            '오토파일럿 해제, 수동 조종 전환',
            '오토파일럿 해제',
            '수동 조종 전환'
          ]
        }
      ];

      this.sim.voiceChallengeOverlay.show({
        options,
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
    const incheon = (targetAirport || this.sim.activeAirport) === 'incheon';
    const resolved = incheon ? resolveDemoProfile(this.sim.currentAircraftId, 'incheon', requestedProfile).id : null;
    const sihwa = resolved === 'sihwa-tour';
    const gimpo = resolved === 'gimpo-sortie';
    if (!sihwa && !gimpo && incheon && !['B738', 'C172'].includes(this.sim.currentAircraftId)) return false;
    if (!sihwa && !gimpo && this.sim.currentAircraftId === 'F16'
      && (targetAirport || this.sim.activeAirport) !== 'lukla') return false;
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
    if (airport === 'lukla') this._prepareLuklaStream();
    const airportSwitch = (this.sim.setAirport && this.sim.activeAirport !== airport)
      ? this.sim.setAirport(airport)
      : null;

    this.activeDemoAirport = airport;
    this.profile = resolveDemoProfile(this.activeDemoAircraft, airport, requestedProfile).id;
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
    const waitingForStreamedAirport = airport === 'lukla' && Boolean(streamer)
      && !streamer.regionFor?.('VNLK');
    this.waitingForTerrain = waitingForAirportSwitch || waitingForStreamedAirport
      || (airport === 'lukla' && this.sim.currentTerrain?.isLoaded === false);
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

    // Ensure audio starts on first user interaction or when allowed
    if (!this.audioInitiated && this.sim.audio) {
      this.sim.audio.init();
      this.sim.audio.ensureContextRunning();
      this.audioInitiated = true;
    }

    if (this.profile==='gimpo-sortie' && this.activeDemoAirport==='incheon') {
      this.setStage(F16GimpoScenario.STAGES.PREPARE);
    } else if (this.profile==='sihwa-tour' && this.activeDemoAirport==='incheon') {
      this.setStage(SihwaTourScenario.STAGES.COAST);
    } else if (this.activeDemoAircraft === 'F16') {
      if (this.profile === 'canyon-slalom') {
        this.setStage(F16CanyonSlalomScenario.STAGES.INGRESS);
      } else if (this.profile === 'canyon-chase') {
        this.setStage(F16CanyonChaseScenario.STAGES.INGRESS);
      } else {
        this.setStage(F16LuklaScenario.STAGES.ESTABLISH);
      }
    } else if (this.activeDemoAirport === 'incheon' && this.activeDemoAircraft === 'B738') {
      this.setStage(IncheonDepartureScenario.STAGES.GATE);
    } else if (this.activeDemoAircraft === 'C172') {
      if (this.activeDemoAirport === 'incheon') {
        this.setStage(IncheonCessnaScenario.STAGES.TAKEOFF);
      } else if (this.profile === 'proximity') {
        this.setStage(CessnaProximityScenario.STAGES.SHIP_BUZZ);
      } else {
        this.setStage(CessnaDemoScenario.STAGES.ESTABLISH);
      }
    } else if (this.activeDemoAirport === 'neon') {
      this.setStage(NeonDepartureScenario.STAGES.LINEUP);
    } else if (this.activeDemoAirport === 'lukla') {
      this.setStage(DemoFlightDirector.LUKLA_STAGES.CLIFF_TAKEOFF);
    } else {
      this.setStage(DemoFlightDirector.COASTAL_STAGES.PREFLIGHT_ORBIT);
    }

    if (this.sim.showToast) {
      const airportKey = this.activeDemoAirport === 'incheon' ? 'incheon.airport' : this.activeDemoAirport === 'lukla' ? 'airport.lukla.name'
        : this.activeDemoAirport === 'neon' ? 'neon.metropolis' : 'coastal.airport.09l';
      this.sim.showToast(() => t('starting.value.cinematic.demo.flight', { value: t(airportKey) }));
    }
  }


  _prepareLuklaStream() {
    const streamer = this.sim.airportStreamer;
    if (!streamer || this._luklaStreamHeld) return;
    streamer.setHome?.('VNLK');
    streamer.holdDestination?.('VNLK');
    streamer.releaseGroundHold?.();
    streamer.ensure?.('VNLK');
    this._luklaStreamHeld = true;
  }

  _releaseLuklaStream() {
    if (!this._luklaStreamHeld) return;
    this._luklaStreamHeld = false;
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
    const retainSpeedBrakes=this.getActiveScenario()===this.sihwaTourScenario;
    this.getActiveScenario().stop?.();
    this.sim.flightUi?.setPanels('demo');
    this.sim.flightUi?.setPanels('mission-banner');
    if (this.activeDemoAircraft === 'B738' && this.activeDemoAirport === 'lukla' &&
        ['pending', 'running'].includes(this.luklaScenario.result.status)) {
      this.luklaScenario.result.status = 'cancelled';
    }
    this._releaseLuklaStream();
    this.waitingForTerrain = false;
    this.isActive = false;
    this.controlSession?.release();
    this.sim.controls?.clearVirtualInputs?.();
    if (typeof document !== 'undefined') {
      document.body?.classList?.remove('demo-active');
    }
    if (typeof this.sim?.updateHUD === 'function') {
      this.sim.updateHUD();
    }
    if (this.sim?.cameraSystem && !this.sim.cameraSystem.userModeSelected && !this.userCameraOverridden && typeof this.sim.cameraSystem.setMode === 'function') {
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
      const streamReady = this.activeDemoAirport !== 'lukla' || !this.sim.airportStreamer
        || Boolean(this.sim.airportStreamer.regionFor?.('VNLK'));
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
