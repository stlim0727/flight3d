import { APPROACH_DATA } from '../config/approachData.js';
import { papiIndicator } from './papiIndicator.js';
import { carrierApproachIndicator, drawCarrierApproachCue } from './carrierApproachIndicator.js';
import { recoverSimulatorFlightStart } from '../core/simulatorFlightStart.js';
import { t, bindText } from '../i18n/index.js';
import { SHADOW_VIEWS } from '../director/CockpitShadowDemo.js';
import { prepareCockpitShadowDepth } from '../aircraft/CockpitDepth.js';
import { RENDER_QUALITY, RENDER_QUALITY_KEY, resolveRenderQuality, effectiveShadowMapSizes, renderPixelRatio, applyFlatShading } from '../config/renderQuality.js';
import { CameraSystem } from '../cameras/CameraSystem.js';
import { updateControlState, touchLabel } from './FlightPanels.js';
import { syncCameraBackButton } from './cameraBackButton.js';
import { setToolbarIcon } from './toolbarIcons.js';
import { FLOW } from './GameFlowController.js';
import { ReplayPanel } from './ReplayPanel.js';
import { DebriefOverlay } from './DebriefOverlay.js';
import { initLobbyScreen } from './LobbyScreen.js';
import { TheaterLobbyView } from './TheaterLobby.js';
import { hudEngineReadout, hudFlightOverlay, resolvePropellerRpm } from './tacticalHud.js';

import { addonMapBookmarks } from '../addons/regionVisuals.js';
import { loadMapFlightPlaces, mapPlanRegion } from '../config/mapFlightPlaces.js';
import { registerExternalDestinations } from '../config/externalDestinations.js';
import { DeveloperPanel } from './DeveloperPanel.js';
import { CockpitPovPanel } from './CockpitPovPanel.js';
import { LobbyCameraModal } from './LobbyCameraModal.js';
import { RenderDiagnosticsPanel } from './RenderDiagnosticsPanel.js';
import { defaultScenarioForRegion, isScenarioAvailable, requiredAircraft } from '../config/scenarioRegistry.js';
import { saveSimulatorPreferences } from '../config/simulatorPreferences.js';
import { addonAircraftIds } from '../config/aircraftConfigs.js';
import { computeUiScale, applyUiScale } from './UiScale.js';
import { bindMapAttribution } from './mapAttribution.js';
import { SoutheastAtlas } from './SoutheastAtlas.js';
import { RegionalChart } from './RegionalChart.js';
import { insideSoutheastAtlas } from '../geospatial/busanChart.js';
import { chartCenterWaterTiles, chartSceneFrame, chartSceneOrigin } from '../geospatial/regionalChart.js';
import {
  createHudElementCache,
  setAttrIfChanged,
  setClassNameIfChanged,
  setDisabledIfChanged,
  setHiddenIfChanged,
  setStylePropIfChanged,
  setTextIfChanged,
  setTitleIfChanged,
  toggleClassIfChanged,
} from './hudDomWrite.js';

export function hasActiveModal() {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('dialog[open]')) return true;
  if (document.querySelector('.modal-backdrop.visible')) return true;
  if (document.querySelector('#replay-library:not([hidden]), #feedback-dialog-overlay:not([hidden]), #demo-restart-dialog:not([hidden]), #joystick-dialog-overlay:not([hidden])')) return true;
  if (document.querySelector('[aria-modal="true"]:not([hidden]):not(.flow-overlay), [role="dialog"]:not([hidden]):not(.flow-overlay)')) return true;
  const activeModalEl = document.activeElement?.closest?.('dialog, [aria-modal="true"]:not(.flow-overlay), [role="dialog"]:not(.flow-overlay), .modal-backdrop, .modal-card, #replay-library');
  return Boolean(activeModalEl);
}

class SimulatorHudAndBindingsMethods {
  initControls() {
    this.controls.onUserInteract = () => {
      if (this.ensureAudio) this.ensureAudio();
      else {
        this.audio.init();
        this.audio.ensureContextRunning();
      }
    };

    this.controls.onFireMissile = (source) => {
      const fired = this.firePrimaryStore();
      if (source === 'hotas' && this.aircraftHasMissiles()) {
        const diag = this.controls.hotas?.getDiagnostics();
        this.analytics?.trackEvent?.('joystick_missile_attempted', {
          fired, button: diag?.config?.combatButtons?.missile ?? -1,
          profile: diag?.activeProfile ?? 'none',
        });
      }
      return fired;
    };
    this.controls.onCycleTarget = () => (
      this.commands?.has?.('combat.target.cycle')
        ? this.commands.execute('combat.target.cycle').value
        : this.cycleCombatTarget()
    );

    this.controls.onToggleGear = () => {
      if (this.devRunner?.active) return;
      if (this.commands?.has?.('aircraft.gear.toggle')) this.commands.execute('aircraft.gear.toggle');
      else this.gear.toggleGear();
    };

    this.controls.onToggleSpoilers = () => {
      if (this.devRunner?.active) return;
      if (this.commands?.has?.('aircraft.spoilers.toggle')) this.commands.execute('aircraft.spoilers.toggle');
      else this.aero.toggleSpoilers();
    };

    this.controls.onCycleFlaps = (inc) => {
      if (this.devRunner?.active) return;
      if (this.commands?.has?.('aircraft.flaps.cycle')) this.commands.execute('aircraft.flaps.cycle', inc);
      else this.aero.cycleFlaps(inc);
      this.telemetry.flapIndex = this.aero.flapsIndex;
      this.telemetry.flapDegree = this.aero.currentFlapAngle;
    };

    this.controls.onToggleReverser = () => {
      if (this.devRunner?.active) return;
      if (this.commands?.has?.('aircraft.reverser.toggle')) this.commands.execute('aircraft.reverser.toggle');
      else this.engines.toggleReverser(this.telemetry.onGround);
    };

    this.controls.onToggleReheat = () => {
      if (this.devRunner?.active) return;
      if (this.controls.aircraftControlsDisabled || this.controls.inputBlocked || this.isCrashed) return;
      const reheatSupported = Boolean(this.engines.reheatConfig && this.engines.reheatConfig.available !== false);
      if (!reheatSupported || typeof this.engines.setReheat !== 'function') return;
      const active = this.engines.setReheat();
      this.showToast(() => active ? t('notice.reheatOn') : t('notice.reheatOff'));
    };

    this.controls.onToggleParkingBrake = () => {
      if (this.controls.aircraftControlsDisabled || this.controls.inputBlocked || this.isCrashed) return;
      this.controls.setParkingBrake(!this.controls.parkingBrake);
      this.showToast(() => this.controls.parkingBrake ? t('notice.parkingBrakeSet') : t('notice.parkingBrakeReleased'));
    };

    this.controls.onCycleEngineFailure = () => {
      if (this.devRunner?.active) return;
      if (this.engines.numEngines === 1) {
        const isFailed = !this.engines.failed[0];
        this.engines.setEngineFailure(0, isFailed);
        this.showToast(() => isFailed ? t('notice.engineFailure', { which: '1' }) : t('notice.enginesRecovered'));
        return;
      }
      // Cycle: both running → #1 out → both out → #2 out → both running
      const failed = this.engines.failed;
      if (!failed[0] && !failed[1]) {
        this.engines.setEngineFailure(0, true);
        this.showToast(() => t('notice.engineFailure', { which: '1 (L)' }));
      } else if (failed[0] && !failed[1]) {
        this.engines.setEngineFailure(1, true);
        this.showToast(() => t('notice.enginesBothFailed'));
      } else if (failed[0] && failed[1]) {
        this.engines.setEngineFailure(0, false);
        this.showToast(() => t('notice.engineFailure', { which: '2 (R)' }));
      } else {
        this.engines.setEngineFailure(1, false);
        this.showToast(() => t('notice.enginesRecovered'));
      }
    };

    this.controls.onCycleCamera = () => {
      this.squadronSpectator?.prepareCameraSelection?.();
      const modeName = this.commands?.has?.('camera.cycle')
        ? this.commands.execute('camera.cycle').value
        : this.cameraSystem.cycleMode();
      if (!this.cameraSystem.crashView
          && !this.demoDirector?.isActive
          && !this.replayDirector?.active
          && !this.lobbyCameraModal?.isOpen) {
        const persistedMode = this.cameraSystem.pendingCockpitEntry
          ? CameraSystem.MODES.COCKPIT
          : (this.cameraSystem.autoSwitch ? CameraSystem.MODES.AUTO : this.cameraSystem.mode);
        this.cameraSystem.setPreferredStartMode?.(persistedMode);
      }
      if (this.demoDirector && this.demoDirector.isActive) {
        this.demoDirector.onUserCameraChange();
      }
      if (!this.cameraSystem.pendingCockpitEntry) {
        this.showToast(() => t('notice.camera', { name: modeName }));
      }
      this.debriefOverlay?.updateFoldCameraLabel?.();
    };

    this.controls.onSelectCamera = (mode) => {
      this.squadronSpectator?.prepareCameraSelection?.();
      const ok = this.cameraSystem.setMode(mode, true);
      const wasDemoActive = Boolean(this.demoDirector?.isActive);
      if (wasDemoActive) this.demoDirector.onUserCameraChange();
      if ((ok !== false || (this.cameraSystem.pendingCockpitEntry && mode === CameraSystem.MODES.COCKPIT))
          && !this.cameraSystem.crashView
          && !wasDemoActive
          && !this.replayDirector?.active
          && !this.lobbyCameraModal?.isOpen) {
        this.cameraSystem.setPreferredStartMode?.(mode);
      }
      if (ok !== false) {
        this.showToast(() => t('notice.camera', { name: this.cameraSystem.getModeName() }));
        this.debriefOverlay?.updateFoldCameraLabel?.();
      }
    };

    this.controls.onToggleLights = () => {
      this.aircraft.lightsOn = !this.aircraft.lightsOn;
      this.aircraft.lightsGroup.visible = this.aircraft.lightsOn;
      this.showToast(() => t('notice.lights', { state: t(this.aircraft.lightsOn ? 'state.on' : 'state.off') }));
    };

    this.controls.onCycleTimeOfDay = (deltaHours) => {
      if (this.developerMode && !this.developerMode.enabled) return;
      this.setTimeOfDay(this.sky.timeOfDay + deltaHours);
    };

    this.controls.onToggleAudio = () => {
      this.audio.init();
      this.audio.ensureContextRunning();
      const state = this.audio.cycleVolume();
      saveSimulatorPreferences({ audioMuted: this.audio.isMuted });
      this.updateAudioUI(state);
      this.showToast(() => t('sound.value', { value: this.audio.getVolumeState().text }));
    };

    this.controls.onToggleMap = () => {
      const map = document.getElementById('pilotage-map');
      // Clicking the summary toggles the sheet like a pilot's tap, so the
      // unfold/fold rustle follows the same path as the on-screen button.
      if (map && !map.hidden && this.gameFlow.state === FLOW.FLIGHT) map.querySelector('summary')?.click();
      // M used to mute; flights without a chart point players to the new key.
      else this.showToast(() => t('notice.mapUnavailable'));
    };

    this.controls.onResetLook = () => {
      this.cameraSystem.resetLook();
      this.showToast(() => t('camera.view.centered'));
    };

    this.controls.onHatLook = (dirX, dirY, dt) => {
      this.cameraSystem?.applyHatLook?.(dirX, dirY, dt);
    };

    this.controls.onDeviceConnected = (device) => {
      this.showToast(() => t('notice.hotasConnected', { name: device.name }));
    };

    this.controls.onDeviceDisconnected = (device) => {
      this.showToast(() => t('notice.hotasDisconnected', { name: device.name }));
    };
  }

  updateChartPrefetch(map, origin, busanCruise, chartOpen) {
    let warm = this.chartPrefetch;
    if (warm && (warm.origin !== origin || warm.busanCruise !== busanCruise)) {
      if (!this.regionalChart?.session) this.regionalChart?.water.select([]);
      this.chartPrefetch = warm = null;
    }
    if (!origin) return;
    if (!warm) {
      warm = this.chartPrefetch = { origin, busanCruise, after: performance.now() + 2000 };
    }
    if (chartOpen) warm.opened = true;
    if (warm.opened || warm.done || performance.now() < warm.after) return;
    warm.done = true;
    const run = () => {
      // Flow or position may change between this HUD tick and the idle slot.
      if (this.chartPrefetch !== warm || warm.opened || map.open || this.gameFlow.state !== FLOW.FLIGHT ||
          this.startingFlight || this.airportLoading || this.browserBackgrounded || this.isCrashed ||
          this.multiplayer?.active || this.demoDirector?.isActive || chartSceneOrigin(this) !== origin) return;
      const here = chartSceneFrame(this).toWgs(this.position.x, this.position.z);
      if (!here || (busanCruise && insideSoutheastAtlas(here))) return;
      const chart = this.regionalChart ??= new RegionalChart(map);
      chart.water.prefetch(chartCenterWaterTiles(here));
    };
    if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 2000 });
    else window.setTimeout(run, 0);
  }

  updateHUD() {
    const hudDom = this._hudDomCache ??= createHudElementCache();
    const byId = id => hudDom.get(id);
    const elIas = byId('hud-ias');
    const elAlt = byId('hud-alt');
    const elHdg = byId('hud-hdg');
    const elVsi = byId('hud-vsi');
    const elMpsSpd = byId('hud-mps-spd');
    const elMpsVsi = byId('hud-mps-vsi');
    const elN1 = byId('hud-n1');
    const elFlaps = byId('hud-flaps');
    const elGear = byId('hud-gear');
    const elSpoilers = byId('hud-spoilers');
    const elGForce = byId('hud-g');
    const elStall = byId('hud-stall');
    const elCam = byId('hud-cam');
    const elRegion = byId('hud-region');
    const elPapi = byId('hud-papi');
    const elPapiItem = elPapi?.closest?.('[data-hud="papi"]');
    const bomb = this.aircraftBomb?.();
    const elBomb = byId('hud-bomb');
    if (elBomb) {
      setHiddenIfChanged(elBomb.closest?.('[data-hud="bomb"]'), !bomb);
      if (bomb) setTextIfChanged(elBomb, this.missileCombat?.playerBombReleased ? '0' : '1');
    }
    const elAmmo = byId('hud-ammo');
    const elAmmoItem = elAmmo?.closest?.('[data-hud="ammo"]');
    const elKills = byId('hud-kills');
    const elKillsItem = elKills?.closest?.('[data-hud="kills"]');
    const hudConfig = this.activeHudConfig?.() ?? { preset: 'default' };
    const reflector = hudFlightOverlay(hudConfig) === 'reflector';
    const nextHudPreset = hudConfig.preset ?? 'default';
    if (typeof document !== 'undefined' && document.body && document.body.dataset.hudPreset !== nextHudPreset) {
      document.body.dataset.hudPreset = nextHudPreset;
    }

    setTextIfChanged(elIas, `${Math.round(this.telemetry.iasKnots)} KT`);
    setTextIfChanged(elAlt, `${Math.round(this.telemetry.altitudeFt)} FT`);
    setTextIfChanged(elHdg, `${Math.round(this.telemetry.headingDeg).toString().padStart(3, '0')}°`);
    setTextIfChanged(elVsi, `${Math.round(this.telemetry.vsiFpm)} FPM`);
    const iasMps = Math.max(0, this.telemetry.iasKnots || 0) * 0.514444;
    const vsiMps = (this.telemetry.vsiFpm || 0) * 0.00508;
    const vsiSign = vsiMps >= 0.05 ? '+' : vsiMps <= -0.05 ? '-' : '';
    setTextIfChanged(elMpsSpd, `${iasMps.toFixed(1)} m/s`);
    setTextIfChanged(elMpsVsi, `${vsiSign}${Math.abs(vsiMps).toFixed(1)} m/s`);
    if (elN1) {
      const n1Label = elN1.closest?.('[data-hud="n1"]')?.querySelector?.('.hud-label');
      if (hudEngineReadout(hudConfig) === 'propeller') {
        const rpm = resolvePropellerRpm(this.telemetry);
        const thrPct = Math.round(Math.max(0, Math.min(100, (this.telemetry.throttle ?? 0) * 100)));
        setTextIfChanged(n1Label, rpm !== null ? 'THR / RPM' : 'THR');
        setTextIfChanged(elN1, rpm !== null ? `${thrPct}% · ${rpm}` : `${thrPct}%`);
      } else {
        setTextIfChanged(n1Label, 'ENG 1 N1');
        setTextIfChanged(elN1, `${Math.round(this.telemetry.engine1 ? this.telemetry.engine1.n1 : 22)}%`);
      }
    }
    const showCombatStrip = reflector || Boolean(this.combatActive?.());
    setHiddenIfChanged(elAmmoItem, !showCombatStrip);
    if (elAmmo && showCombatStrip && this.missileCombat?.cannon) {
      setTextIfChanged(elAmmo, `${this.missileCombat.cannon.rounds}/${this.missileCombat.cannon.capacity}`);
      setClassNameIfChanged(elAmmo, this.missileCombat.cannon.rounds > 0 ? 'hud-val' : 'hud-val status-danger');
    }
    setHiddenIfChanged(elKillsItem, !showCombatStrip);
    if (elKills && showCombatStrip && this.missileCombat) {
      setTextIfChanged(elKills, `${this.missileCombat.splashCount ?? 0}`);
    }
    setHiddenIfChanged(byId('ap-bar'), reflector || hudConfig.showAutopilot === false);
    setTextIfChanged(elFlaps, `${Math.round(this.telemetry.flapDegree)}°`);
    if (elGear) {
      const states = Object.values(this.telemetry.gearDamage || {});
      const failed = states.includes('collapsed');
      const damaged = states.includes('damaged');
      setTextIfChanged(elGear, failed ? 'FAIL' : damaged ? 'DMG' : this.telemetry.gearState > 0.95 ? 'DOWN' : (this.telemetry.gearState < 0.05 ? 'UP' : 'TRANS'));
      setClassNameIfChanged(elGear, failed ? 'status-danger' : damaged ? 'status-amber' : this.telemetry.gearState > 0.95 ? 'status-green' : (this.telemetry.gearState < 0.05 ? 'status-dim' : 'status-amber'));
    }
    if (elSpoilers) {
      setTextIfChanged(elSpoilers, this.telemetry.spoilers > 0.1 ? 'EXT' : 'ARM');
      setClassNameIfChanged(elSpoilers, this.telemetry.spoilers > 0.1 ? 'status-amber' : 'status-green');
    }
    if (elGForce) {
      const gZ = this.telemetry.gForce ?? 1.0;
      const isGLOC = Boolean(this.telemetry.pilot?.isGLOC);
      setTextIfChanged(elGForce, isGLOC ? 'G-LOC' : `${gZ.toFixed(2)} G`);
      setClassNameIfChanged(elGForce, isGLOC ? 'hud-val status-danger' : (Math.abs(gZ) > 3.5 ? 'hud-val status-amber' : 'hud-val'));
    }
    if (elStall) {
      const nextDisplay = this.telemetry.isStalled ? 'block' : 'none';
      if (setStylePropIfChanged(elStall, 'display', nextDisplay)) {
        this.flightUi?.requestLayout?.();
      }
    }
    if (elPapi && elPapiItem) {
      const hasFlightDeck = (this.addonVessels?.vessels ?? []).some(vessel => vessel?.descriptor?.flightDeck);
      const objective = this.addonScenarioRunner?.currentObjective;
      const carrier = hasFlightDeck && !this.isCrashed && !this.squadronSpectator
        ? carrierApproachIndicator(this.addonVessels?.vessels ?? [], this.currentAircraftId, {
          position: this.position, telemetry: this.telemetry, wind: this.aero?.windWorld,
          targets: this.missileCombat?.targets,
          vesselId: objective?.type === 'land-on-vessel' ? objective.vesselId : null,
        }) : null;
      const papi = reflector || carrier ? null : papiIndicator(APPROACH_DATA[this.telemetry.airportKey], {
        x: this.position.x, z: this.position.z,
        altitudeFt: this.telemetry.altitudeFt,
        headingDeg: this.telemetry.headingDeg,
        onGround: this.telemetry.onGround,
      });
      const kind = carrier?.kind ?? 'papi';
      const visibilityChanged = elPapiItem.hidden !== (!carrier && !papi);
      if (visibilityChanged) elPapiItem.hidden = !carrier && !papi;
      const label = byId('hud-approach-label');
      if (label) {
        setTextIfChanged(label, t(kind === 'papi' ? 'ui.hud.papi' : `ui.hud.carrier.${kind}`));
      }
      if (elPapi.dataset.kind !== kind) {
        elPapi.replaceChildren();
        elPapi.dataset.kind = kind;
      }
      if (carrier) {
        if (elPapi.childElementCount === 0) {
          const canvas = document.createElement('canvas');
          canvas.width = 64;
          canvas.height = 40;
          canvas.className = 'carrier-approach-cue';
          canvas.setAttribute('aria-hidden', 'true');
          elPapi.append(canvas, document.createElement('span'));
        }
        const text = t(`ui.hud.carrier.${carrier.state}`);
        setTextIfChanged(elPapi.lastElementChild, text);
        setAttrIfChanged(elPapi, 'aria-label', text);
        drawCarrierApproachCue(elPapi.firstElementChild, carrier, this.totalSimTime ?? 0);
      } else if (papi) {
        if (elPapi.childElementCount !== papi.lights.length) {
          elPapi.replaceChildren(...papi.lights.map(() => document.createElement('span')));
        }
        const children = elPapi.children;
        for (let index = 0; index < children.length; index++) {
          setClassNameIfChanged(children[index], `papi-light ${papi.lights[index]}`);
        }
        setAttrIfChanged(elPapi, 'aria-label', `PAPI: ${papi.whiteCount} white, ${papi.lights.length - papi.whiteCount} red`);
      }
      if (visibilityChanged) this.flightUi?.requestLayout?.();
    }
    const warning = byId('hud-warning');
    if (warning) {
      const alert = this.isCrashed ? null : this.telemetry.warnings?.[0];
      const nextHidden = !alert;
      const nextText = alert?.text || '';
      const textChanged = setTextIfChanged(warning, nextText);
      const hiddenChanged = setHiddenIfChanged(warning, nextHidden);
      setStylePropIfChanged(warning, 'color', alert?.priority >= 85 ? '#ff5555' : '#ffbe55');
      if (hiddenChanged || (alert && textChanged)) this.flightUi?.requestLayout?.();
    }
    setTextIfChanged(elCam, this.cameraSystem.getModeName());
    if (elRegion) {
      const missionValley = this.activeAirport === 'generated-valley';
      const x = this.position.x, z = this.position.z;
      const code = missionValley
        ? 'VAL'
        : (this.world?.regionCode?.(x, z) ?? this.activeMapPlace?.code ?? (this.activeMapPlace?.label ? 'MAP' : null));
      const key = missionValley ? 'valley.region' : this.world?.regionNameKey?.(x, z);
      setTextIfChanged(elRegion, code ?? '');
      setTitleIfChanged(elRegion, key ? t(key) : (this.activeMapPlace?.label ?? ''));
    }
    setTextIfChanged(byId('hud-fuel'), `${Math.round(Math.max(0, Math.min(100, 100 * (this.telemetry.fuelKg || 0) / this.engines.fuelCapacityKg)))}%`);
    const map = byId('pilotage-map');
    if (map) {
      const busanCruise = this.lastPresetType === 'busan'
        || (this.lastPresetType === 'cruise' && this.activeMapPlace?.pointId === 'busan');
      // Any real region has a chart; fictional arenas have no geodesy to draw.
      const chartOrigin = chartSceneOrigin(this);
      const available = Boolean(chartOrigin)
        && !this.multiplayer?.active && !this.demoDirector?.isActive && !this.isCrashed;
      if (setHiddenIfChanged(map, !available)) {
        setHiddenIfChanged(byId('btn-pilotage-map'), !available);
      }
      if (!available && map.open) map.open = false;
      // The Busan cruise stays a chart-reading flight without landmark pins.
      this.pilotageFlight = available && busanCruise;
      const chartOpen = available && map.open && this.gameFlow.state === FLOW.FLIGHT;
      const canPrefetch = available && this.gameFlow.state === FLOW.FLIGHT && !this.startingFlight && !this.airportLoading;
      this.updateChartPrefetch(map, canPrefetch ? chartOrigin : null, busanCruise, chartOpen);
      this.cameraSystem.chartPitchOffset = chartOpen && this.cameraSystem.mode === CameraSystem.MODES.COCKPIT ? -0.12 : 0;
      if (chartOpen) {
        if (this.pilotageFrame?.origin !== chartOrigin || this.chartBusanCruise !== busanCruise) {
          this.pilotageChart?.hide();
          this.pilotageFrame = chartSceneFrame(this);
          this.chartBusanCruise = busanCruise;
          // Keep the printed atlas on its original Busan cruise. Airport starts
          // in the same area still need their runway-scale map.
          this.pilotageChart = busanCruise && insideSoutheastAtlas(this.pilotageFrame.toWgs(this.position.x, this.position.z))
            ? (this.busanChart ??= new SoutheastAtlas(map))
            : (this.regionalChart ??= new RegionalChart(map));
          if (this.pilotageChart === this.busanChart) this.regionalChart?.water.select([]);
          this.pilotageChart.show();
        }
        this.pilotageChart.update(this.position, this.quaternion, this.pilotageFrame);
      } else if (this.pilotageChart) {
        this.pilotageChart.hide();
        this.pilotageChart = null;
        this.pilotageFrame = null;
      }
    }
    this.updateAutopilotUI();
    const aircraftControlsDisabled = Boolean(this.controls?.aircraftControlsDisabled);
    toggleClassIfChanged(document.body, 'aircraft-controls-disabled', aircraftControlsDisabled);
    updateControlState(this.telemetry, this.cameraSystem, {
      demoActive: Boolean(this.demoDirector?.isActive),
      controlsDisabled: this.controls.aircraftControlsDisabled || this.controls.inputBlocked || this.isCrashed,
      pitchTrim: this.controls.pitchTrim,
      parkingBrake: this.controls.parkingBrake,
      spoilersSupported: this.aero.spoilerDrag > 0,
      reverserSupported: this.engines.reverseThrustEfficiency > 0,
      reheatSupported: Boolean(this.engines.reheatConfig && this.engines.reheatConfig.available !== false),
      reheatActive: Boolean(this.engines.reheatActive),
    });
    this.hudView.update();
    const hasMissiles = this.aircraftHasMissiles?.() ?? Boolean(this.hasAircraftCapability?.(this.currentAircraftId, 'missiles'));
    const hasGuns = this.aircraftHasGuns?.() ?? Boolean(this.hasAircraftCapability?.(this.currentAircraftId, 'guns'));
    const showTouchCombat = Boolean(bomb) || (this.aircraftHasCombatWeapons?.() ?? (hasMissiles || hasGuns));
    this.touchControls?.setCombatVisible?.(showTouchCombat, {
      hasBomb: Boolean(bomb),
      hasMissiles,
      hasGuns,
    });
    this.valleyVisualizer?.update();
  }

  flightPhase() {
    const t0 = this.telemetry;
    if (t0.onGround) return 'GND';
    if (this.autopilot.lateralMode === 'APP') return 'APP';
    if (t0.vsiFpm > 300) return 'CLB';
    if (t0.vsiFpm < -300) return 'DES';
    return 'CRZ';
  }

  updateAutopilotUI() {
    const hudDom = this._hudDomCache ??= createHudElementCache();
    const byId = id => hudDom.get(id);
    const isReplaying = Boolean(this.replayDirector?.active);
    const apDisabled = Boolean(this.demoDirector?.isActive) || isReplaying;
    const btnToggle = byId('btn-ap-toggle');
    const appActive = this.autopilot.lateralMode === 'APP';
    const appArmed = this.autopilot.appArmed && !appActive;
    const approachLabel = appActive ? t('ap.app.active') : appArmed ? t('ap.app.armed') : '';
    if (btnToggle) {
      setDisabledIfChanged(btnToggle, apDisabled);
      setAttrIfChanged(btnToggle, 'data-ap-state', this.autopilot.master ? 'ON' : 'OFF');
      toggleClassIfChanged(btnToggle, 'ap-active', this.autopilot.master);
      toggleClassIfChanged(btnToggle, 'ap-armed', appArmed);
      const status = approachLabel || (this.autopilot.master
        ? ['ON', this.autopilot.annunciation()].filter(Boolean).join(' · ') : 'OFF');
      if (btnToggle.dataset.apStatus !== status) btnToggle.dataset.apStatus = status;
      if (document.body.classList.contains('flight-strip-v2')) {
        const label = btnToggle.getAttribute('aria-expanded') === 'true' ? 'ap.collapse' : 'ap.expand';
        setAttrIfChanged(btnToggle, 'aria-label', `${t(label)} · ${status}`);
      }
    }
    if (isReplaying) {
      const apPanel = byId('ap-panel');
      if (apPanel && !apPanel.hidden) {
        byId('ap-bar')?.classList.add('ap-collapsed');
        this.updateApToggleUI();
      }
    }
    const elPhase = byId('hud-phase');
    if (elPhase) {
      setTextIfChanged(elPhase, t(`phase.${this.flightPhase().toLowerCase()}`));
    }
    const elModes = byId('hud-ap-modes');
    if (elModes) {
      setTextIfChanged(elModes, this.autopilot.annunciation());
    }
    const pressed = {
      'btn-ap': this.autopilot.master,
      'btn-ap-hdg': this.autopilot.lateralMode === 'HDG',
      'btn-ap-alt': this.autopilot.verticalMode === 'ALT',
      'btn-ap-spd': this.autopilot.speedMode,
      'btn-ap-app': this.autopilot.lateralMode === 'APP' || this.autopilot.appArmed,
    };
    for (const [id, on] of Object.entries(pressed)) {
      const btn = byId(id);
      if (!btn) continue;
      setDisabledIfChanged(btn, apDisabled || (id === 'btn-ap-app' && !APPROACH_DATA[this.telemetry.airportKey] && !on));
      toggleClassIfChanged(btn, 'ap-active', on);
      toggleClassIfChanged(btn, 'ap-armed', id === 'btn-ap-app' && appArmed);
      if (id === 'btn-ap-app') {
        setTextIfChanged(btn, approachLabel || t('ap.app'));
      }
      setAttrIfChanged(btn, 'aria-pressed', String(on));
    }
  }

  updateApToggleUI() {
    const bar = document.getElementById('ap-bar');
    const btn = document.getElementById('btn-ap-toggle');
    if (!bar || !btn) return;
    if (document.body.classList.contains('flight-strip-v2')) return;
    const collapsed = bar.classList.contains('ap-collapsed');
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.textContent = 'AP';
    const apPanel = document.getElementById('ap-panel');
    if (apPanel && apPanel.hidden !== collapsed) {
      apPanel.hidden = collapsed;
      this.flightUi?.requestLayout?.();
    }
    bindText(btn, () => t(collapsed ? 'ap.expand' : 'ap.collapse'), 'aria-label');
    bindText(btn, () => t(collapsed ? 'ap.expand.tip' : 'ap.collapse.tip'), 'title');
    btn.classList.toggle('ap-active', this.autopilot.master);
  }

  updateAudioUI(state) {
    if (!state && this.audio) state = this.audio.getVolumeState();
    if (!state) return;

    const btnMute = document.getElementById('btn-mute');
    if (btnMute) {
      btnMute.textContent = state.muted ? '🔇' : '🔊';
      btnMute.setAttribute('aria-pressed', String(state.muted));
      bindText(btnMute, () => t(state.muted ? 'ui.unmute' : 'ui.mute'), 'aria-label');
      bindText(btnMute, () => t(state.muted ? 'ui.unmute' : 'ui.mute'), 'title');
    }
    const btnSound = document.getElementById('btn-sound');
    if (btnSound) {
      if (state.muted) {
        btnSound.className = 'btn btn-preset btn-sound-toggle muted';
        bindText(btnSound, () => t('muted'));
      } else {
        btnSound.className = 'btn btn-preset btn-sound-toggle';
        bindText(btnSound, () => t('sound.100'));
      }
    }
  }

  showToast(msg) {
    // The shadow demo resets through setPreset('runway'); its own status panel
    // describes the held aircraft, so a "ready for takeoff" toast would lie.
    if (this.quietPresetToast) return;
    const toast = document.getElementById('toast-msg');
    if (!toast) return;
    bindText(toast, () => typeof msg === 'function' ? msg() : msg);
    toast.classList.add('visible');
    this.flightUi?.requestLayout?.();
    clearTimeout(this.toastTimeout);
    this.toastTimeout = setTimeout(() => {
      toast.classList.remove('visible');
      this.flightUi?.requestLayout?.();
    }, 2500);
  }

  renderScene() {
    if (this.renderDiagnostics?.active) { this.renderDiagnostics.render(); return; }
    // Hide only for this render, retaining visibility state across aircraft swaps,
    // asynchronous model loads and the return to any exterior/cockpit camera.
    const hiddenAirframe = this.cameraSystem.mode === CameraSystem.MODES.HUD && !this.isCrashed;
    const visible = this.aircraft.group.visible;
    if (hiddenAirframe) this.aircraft.group.visible = false;
    try { this.renderStandardScene(); }
    finally { this.aircraft.group.visible = visible; }
  }

  renderStandardScene(aoQuality = this.renderQuality) {
    if (this.renderQuality !== 'ultraLow') {
      prepareCockpitShadowDepth(this.aircraft.group);
    }
    this.farShadowGround ??= (x, z) => this.currentTerrain?.getHeight(x, z);
    this.currentAirport?.updateRenderLights?.(this.camera.position.y,
      Boolean(this.hasAircraftCapability?.(this.currentAircraftId, 'light-budget'))
        && Boolean(RENDER_QUALITY[this.renderQuality]?.limitF16AirportLights));
    this.sky.prepareRender(this.camera, this.aircraft.group.position, this.farShadowGround, this.renderQuality);
    this.renderer.render(this.scene, this.camera);
    const preset = RENDER_QUALITY[this.renderQuality];
    if (preset?.ao !== false &&
        this.cockpitOcclusion?.enabled &&
        this.cameraSystem.mode === CameraSystem.MODES.COCKPIT &&
        (!this.cameraSystem.photoCockpit || this.cameraSystem.isLookingAwayFromCenter())) {
      // Photo mode only reaches the 3D interior mid head-turn; the cabin then
      // fills the viewport and the AO early-out cannot fire, so run that
      // transitional view at a reduced AO scale.
      const transitional = this.cameraSystem.photoCockpit && this.cameraSystem.isLookingAwayFromCenter();
      this.cockpitOcclusion.render(this.renderer, aoQuality, transitional);
    }
  }

  updateShadowDemoUi() {
    const demo = this.shadowDemo;
    if (!demo) return;
    const panel = document.getElementById('shadow-demo');
    const wasHidden = panel?.hidden;
    if (panel) panel.hidden = !demo.active;
    if (panel && wasHidden !== panel.hidden) {
      this.flightUi?.requestLayout?.();
    }
    const status = document.getElementById('shadow-status');
    if (status) bindText(status, () => t('shadow.status', {
      step: demo.index + 1, total: SHADOW_VIEWS.length,
      direction: t(SHADOW_VIEWS[demo.index ?? 0].key),
    }));
    const pause = document.getElementById('shadow-pause');
    if (pause) {
      bindText(pause, () => t(demo.paused ? 'shadow.resume' : 'shadow.pause'));
      pause.setAttribute('aria-pressed', String(demo.paused));
    }
    if (this.gameFlow) this.syncFlowUi();
  }

  setRenderQuality(value) {
    this.frameTransitions?.begin('quality-change', {
      previousQuality: this.renderQuality, renderQuality: resolveRenderQuality(value),
      camera: this.cameraSystem?.mode,
    });
    this.renderDiagnosticsPanel?.close();
    const prevPreset = RENDER_QUALITY[this.renderQuality];
    this.renderQuality = resolveRenderQuality(value);
    this.uncleanExitTracker?.markStage(`quality-change:${this.renderQuality}`);
    const preset = RENDER_QUALITY[this.renderQuality];
    const shadowBudget = effectiveShadowMapSizes(this.renderQuality, {
      coarsePointer: typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches,
      deviceMemory: typeof navigator !== 'undefined' ? navigator.deviceMemory : undefined,
    });
    if (this.renderer?.shadowMap) {
      this.renderer.shadowMap.enabled = preset.shadows ?? (shadowBudget.shadowMapSize > 0);
    }
    this.sky?.setShadowMapSize(shadowBudget.shadowMapSize);
    this.sky?.setFarShadowQuality?.(shadowBudget.farShadowMapSize, shadowBudget.farShadowRange);
    if (this.sky?.setCloudsVisible) {
      this.sky.setCloudsVisible(preset.clouds ?? true);
    } else {
      if (this.sky?.cloudsGroup) this.sky.cloudsGroup.visible = preset.clouds ?? true;
      if (this.sky?.cloudLayer) this.sky.cloudLayer.visible = preset.clouds ?? true;
    }
    if (this.cockpitOcclusion && preset.ao === false) {
      this.cockpitOcclusion.enabled = false;
      const cockpitQuality = document.getElementById('cockpit-quality');
      if (cockpitQuality) cockpitQuality.value = 'performance';
    }
    if (this.terrain && (this.terrain.getQuality() !== preset.terrain ||
        this.terrain.segments !== preset.terrainSegments)) {
      this.terrain.setQuality(preset.terrain, preset.terrainSegments);
    }
    if (this.water?.setQuality) {
      this.water.setQuality(this.renderQuality, preset.waterSegments);
    }
    if (this.foliage?.setQuality) {
      this.foliage.setQuality(this.renderQuality);
    }
    if (preset.flatShading !== undefined) {
      if (this.aircraftInstances) {
        for (const inst of this.aircraftInstances.values()) {
          inst.setFlatShading?.(preset.flatShading);
          applyFlatShading(inst.group, preset.flatShading);
        }
      } else if (this.aircraft) {
        this.aircraft.setFlatShading?.(preset.flatShading);
        applyFlatShading(this.aircraft.group, preset.flatShading);
      }
    }
    this.renderer.setPixelRatio(renderPixelRatio(this.renderQuality, window.innerWidth, window.innerHeight,
      window.devicePixelRatio, this.currentAircraftId));
    const select = document.getElementById('render-quality');
    if (select) select.value = this.renderQuality;
    try { localStorage.setItem(RENDER_QUALITY_KEY, this.renderQuality); } catch { /* Session-only setting. */ }
    // Streamed terrain takes the new defines in the next frame's update; link them before drawing.
    this.qualityShaderWarmup?.request();
    if (prevPreset && (prevPreset.antialias !== preset.antialias || prevPreset.logarithmicDepthBuffer !== preset.logarithmicDepthBuffer)) {
      this.showToast?.(() => t('quality.antialias.restart.hint'));
    }
  }

  initUI() {
    const cockpitQuality = document.getElementById('cockpit-quality');
    cockpitQuality.value = this.cockpitOcclusion.enabled ? 'detailed' : 'performance';
    cockpitQuality.addEventListener('change', () => {
      this.cockpitOcclusion.enabled = cockpitQuality.value !== 'performance';
      try { localStorage.setItem('flight3d.cockpitQuality', cockpitQuality.value); } catch { /* Session-only setting. */ }
    });
    const qualitySelect = document.getElementById('render-quality');
    qualitySelect.value = this.renderQuality;
    qualitySelect.addEventListener('change', () => this.setRenderQuality(qualitySelect.value));
    document.getElementById('btn-flaps-ext')?.addEventListener('click', () => {
      if (this.demoDirector?.isActive) return;
      this.controls.onCycleFlaps(1);
    });
    document.getElementById('btn-flaps-ret')?.addEventListener('click', () => {
      if (this.demoDirector?.isActive) return;
      this.controls.onCycleFlaps(-1);
    });
    document.getElementById('btn-gear')?.addEventListener('click', () => {
      if (this.demoDirector?.isActive) return;
      this.controls.onToggleGear();
    });
    document.getElementById('btn-spoilers')?.addEventListener('click', () => {
      if (this.demoDirector?.isActive) return;
      this.controls.onToggleSpoilers();
    });
    document.getElementById('btn-reverser')?.addEventListener('click', () => {
      if (this.demoDirector?.isActive) return;
      this.controls.onToggleReverser();
    });
    document.getElementById('btn-reheat')?.addEventListener('click', () => {
      if (this.demoDirector?.isActive) return;
      this.controls.onToggleReheat?.();
    });
    document.getElementById('btn-cam-reset')?.addEventListener('click', () => {
      this.cameraSystem.resetLook();
      this.showToast(() => t('camera.view.centered'));
    });
    document.getElementById('btn-camera-back')?.addEventListener('click', (event) => {
      event.stopPropagation();
      this.cameraSystem.resetLook();
      this.showToast(() => t('camera.view.centered'));
    });
    if (this.cameraSystem) {
      this.cameraSystem.onGazeChange = () => syncCameraBackButton(this.cameraSystem, this.flightUi);
      syncCameraBackButton(this.cameraSystem, this.flightUi);
    }
    document.getElementById('btn-mute')?.addEventListener('click', () => {
      this.audio.setMuted(!this.audio.isMuted);
      saveSimulatorPreferences({ audioMuted: this.audio.isMuted });
      if (!this.audio.isMuted) {
        this.audio.init();
        this.audio.ensureContextRunning();
      }
      this.updateAudioUI();
    });
    document.getElementById('btn-sound')?.addEventListener('click', () => this.controls.onToggleAudio());
    document.getElementById('btn-diag')?.addEventListener('click', () => this.diagnostics.toggle());
    document.getElementById('btn-joystick-check')?.addEventListener('click', () => this.joystickDialog?.toggle());
    document.getElementById('btn-touch-toggle')?.addEventListener('click', () => {
      this.touchControls.toggle();
      saveSimulatorPreferences({ touchControls: this.touchControls.enabled });
      const state = this.touchControls.enabled ? 'state.on' : 'state.off';
      this.showToast(() => t('touch.controls.value', { value: t(state) }));
    });
    const gazeResetButton = document.getElementById('btn-gaze-reset');
    if (gazeResetButton && this.cameraSystem) {
      const syncGazeReset = () => {
        const enabled = Boolean(this.cameraSystem?.autoResetGaze);
        gazeResetButton.setAttribute('aria-pressed', String(enabled));
        bindText(gazeResetButton, () => t('gaze.reset.auto.value', { value: t(enabled ? 'state.on' : 'state.off') }));
        bindText(gazeResetButton, () => t('gaze.reset.auto.title'), 'title');
      };
      gazeResetButton.addEventListener('click', () => {
        this.cameraSystem.autoResetGaze = !this.cameraSystem.autoResetGaze;
        saveSimulatorPreferences({ autoResetGaze: this.cameraSystem.autoResetGaze });
        syncGazeReset();
        const state = this.cameraSystem.autoResetGaze ? 'state.on' : 'state.off';
        this.showToast(() => t('gaze.reset.auto.value', { value: t(state) }));
      });
      syncGazeReset();
    }
    bindMapAttribution(document, this.flightUi);
    if (this.flightUi?.setElements) {
      const warningEl = document.getElementById('hud-warning');
      const stallEl = document.getElementById('hud-stall');
      const toastEl = document.getElementById('toast-msg');
      const shadowDemoEl = document.getElementById('shadow-demo');
      this.flightUi.setElements('flight-warnings', [
        warningEl && {
          id: 'hud-warning',
          element: warningEl,
          priority: 8000,
          preferredPosition: 'top-center',
          layer: 'overlay',
          minWidth: 160,
          minHeight: 32,
          spill: 'never',
        },
        stallEl && {
          id: 'hud-stall',
          element: stallEl,
          priority: 7990,
          preferredPosition: 'top-center',
          layer: 'overlay',
          minWidth: 160,
          minHeight: 32,
          spill: 'never',
        },
      ].filter(Boolean));
      if (toastEl) {
        this.flightUi.setElements('toast', [{
          id: 'toast-msg',
          element: toastEl,
          priority: 7500,
          preferredPosition: 'bottom-center',
          layer: 'overlay',
          minWidth: 120,
          minHeight: 30,
          spill: 'never',
          isVisible: el => el.classList.contains('visible'),
        }]);
      }
      if (shadowDemoEl) {
        this.flightUi.setElements('shadow-demo', [{
          id: 'shadow-demo',
          element: shadowDemoEl,
          priority: 3000,
          preferredPosition: 'top-left',
          minWidth: 200,
          minHeight: 60,
          spill: 'never',
        }]);
      }
    }
    const fullscreenButton = document.getElementById('btn-fullscreen');
    const syncFullscreenUI = () => {
      if (!fullscreenButton) return;
      const active = Boolean(document.fullscreenElement);
      bindText(fullscreenButton, () => t(active ? 'fullscreen.exit' : 'fullscreen.enter'));
      fullscreenButton.setAttribute('aria-pressed', String(active));
      setToolbarIcon(fullscreenButton, active ? 'fullscreen-exit' : 'fullscreen-enter');
    };
    fullscreenButton?.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch (err) {
        this.showToast(() => t('fullscreen.unavailable'));
      }
    });
    // Esc exits fullscreen natively without a usable keydown, so resize and
    // the pressed state are reconciled from the fullscreenchange event.
    document.addEventListener('fullscreenchange', () => {
      syncFullscreenUI();
      this.handleResize();
    });
    syncFullscreenUI();
    if (fullscreenButton) fullscreenButton.disabled = !document.fullscreenEnabled;
    for (const [id, mode] of [
      ['btn-ap', 'MASTER'], ['btn-ap-hdg', 'HDG'], ['btn-ap-alt', 'ALT'],
      ['btn-ap-spd', 'SPD'], ['btn-ap-app', 'APP'],
    ]) {
      document.getElementById(id)?.addEventListener('click', () => {
        if (this.demoDirector?.isActive) return;
        const on = this.autopilot.toggle(mode, this.telemetry);
        if (mode === 'MASTER') {
          if (!document.body.classList.contains('flight-strip-v2')) {
            this.showToast(() => t('notice.autopilot', { state: t(on ? 'state.on' : 'state.off') }));
          }
        } else {
          this.showToast(() => t('notice.ap.modes', { modes: this.autopilot.annunciation() || t('state.off') }));
        }
        this.updateAutopilotUI();
      });
    }
    document.getElementById('btn-ap-toggle')?.addEventListener('click', event => {
      if (this.demoDirector?.isActive) return;
      if (document.body.classList.contains('flight-strip-v2')) {
        event.currentTarget.dispatchEvent(new Event('flight-strip-ap-toggle'));
        return;
      }
      document.getElementById('ap-bar')?.classList.toggle('ap-collapsed');
      this.updateApToggleUI();
    });
    const closeApPanel = () => {
      if (document.body.classList.contains('flight-strip-v2')) return;
      const bar = document.getElementById('ap-bar');
      if (bar.classList.contains('ap-collapsed')) return;
      bar.classList.add('ap-collapsed');
      this.updateApToggleUI();
    };
    document.addEventListener('pointerdown', event => {
      if (!event.target.closest('#ap-bar, #ap-panel')) closeApPanel();
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || document.body.classList.contains('flight-strip-v2')
        || document.getElementById('ap-panel').hidden) return;
      event.preventDefault();
      event.stopPropagation();
      closeApPanel();
      document.getElementById('btn-ap-toggle').focus({ preventScroll: true });
    });
    this.updateApToggleUI();

    // Initialize Demo Director UI bindings
    this.demoDirector.initUI();

    const restartFlight = () => {
      // Respawn, not resume: keep reset/mission-preparation cost out of resume reports.
      this.frameTransitions?.expectRestart();
      this.gameFlow.enterFlight();
      if (this.devRunner.active) { this.devRunner.restart(); return; }
      if (this.lastPresetType === 'valley') {
        this.clearCrashState?.();
        this.startValleyMission({ pilotKind: this.lobby.pilotMode || 'human' })
          .catch(error => recoverSimulatorFlightStart(this, error));
        return;
      }
      if (this.lobby.mapPlan) {
        this.fly().catch(error => recoverSimulatorFlightStart(this, error));
        return;
      }
      this.setPreset(this.lastPresetType || 'runway');
    };

    // Lobby + pause menu bindings
    this.lobbyScreen = initLobbyScreen({
      getAirport: () => this.lobby.airport,
      getPreset: () => this.lobby.preset,
      getTime: () => this.sky.timeOfDay,
      // Only an explicit "current time" choice follows the device clock; the
      // default sky is noon (see applyNoonTimeOfDay).
      isDeviceTime: () => this.deviceTimeOfDay === true,
      getAircraft: () => this.lobby.aircraft || this.currentAircraftId || 'B738',
      getAircraftOptions: () => addonAircraftIds(),
      getAddonBookmarks: () => addonMapBookmarks(this.pinnedAddonPack),
      getDemoProfile: () => this.lobby.demoProfile,
      onDemoProfile: id => { this.lobby.demoProfile = id; },
      getDestination: () => this.lobby.destination || 'none',
      onDestination: id => {
        this.lobby.destination = id;
        this.destinationAirport = id;
        if (this.lobby.mapPlan && this.lobby.mapPlan.state !== 'cruise') this.lobby.mapPlan = null;
        this.lobbyScreen?.refresh();
      },
      getMapPlan: () => this.lobby.mapPlan,
      onMapPlan: plan => {
        this.lobby.mapPlan = plan?.state === 'none' ? null : plan;
        if (this.lobby.mapPlan) {
          this.lobby.preset = this.lobby.mapPlan.state;
          const region = mapPlanRegion(this.lobby.mapPlan, this.mapPlaces);
          if (region) this.lobby.airport = region;
          if (this.lobby.mapPlan.state !== 'cruise' && this.lobby.mapPlan.airportCode) {
            this.lobby.destination = this.lobby.mapPlan.airportCode;
            this.destinationAirport = this.lobby.mapPlan.airportCode;
          }
        }
        this.lobbyScreen?.refresh();
      },
      onMapPlacesAdded: airports => {
        if (!this.mapPlaces) this.mapPlaces = { airports: [], points: [] };
        for (const airport of airports ?? []) {
          if (!this.mapPlaces.airports.some(entry => entry.code === airport.code)) this.mapPlaces.airports.push(airport);
        }
        registerExternalDestinations(this.mapPlaces.airports.map(airport => airport.code));
      },
      getHeldFlight: () => this.heldFlightForMenu(),
      getPilotMode: () => this.lobby.pilotMode || 'human',
      onPilotMode: mode => { this.lobby.pilotMode = mode; },
      onToggleGyro: () => {
        if (!this.touchControls) return;
        return this.touchControls.toggleGyro({ userGesture: true });
      },
      isGyroActive: () => Boolean(this.touchControls?.gyroActive || (this.touchControls?.gyroRequested && this.touchControls?.label !== 'gyro.off')),
      // Pending by design: the click records the wish; the start button applies it,
      // and only a flight actually flown is persisted.
      onAirport: id => {
        this.lobby.airport = id;
        const keepStartState = ['runway', 'cruise', 'approach'].includes(this.lobby.preset)
          && isScenarioAvailable(id, this.lobby.preset);
        this.lobby.preset = keepStartState ? this.lobby.preset : defaultScenarioForRegion(id);
        this.lobby.mapPlan = null;
        if (id === 'valley') this.lobby.aircraft = 'F16';
        this.lobbyScreen?.refresh();
      },
      onPreset: type => {
        this.lobby.preset = type;
        this.lobby.mapPlan = null;
        if (type === 'valley') {
          this.lobby.aircraft = 'F16';
        }
        this.lobby.aircraft = requiredAircraft(type) ?? this.lobby.aircraft;
        this.lobbyScreen.refresh();
      },
      onTime: hours => this.setTimeOfDay(hours),
      onDeviceTime: () => this.useDeviceTimeOfDay(),
      onAircraft: id => {
        this.lobby.aircraft = id;
        this.lobbyScreen?.refresh();
        this.lobbyCameraModal?.updateTitle();
        if (this.lobbyCameraModal?.isOpen) {
          this.lobbyCameraModal.syncFromCamera();
        }
      },
      onFly: () => this.fly(),
      onRestart: () => restartFlight(),
      canResume: () => this.gameFlow.canResumeFromLobby() && !this.isCrashed,
      canEnd: () => this.gameFlow.canResumeFromLobby(),
      onResume: () => this.resumeFlight(),
      onTabChange: id => {
        if (id === 'lobby-tab-multi') this.multiplayer?.refreshOpenRooms();
      },
    });
    this.theaterLobby = new TheaterLobbyView({
      switcherRoot: document.getElementById('lobby-pack-switcher'),
      theaterRoot: document.getElementById('lobby-theater-panel'),
      getModeState: () => ({
        mode: this.packController?.mode ?? 'base',
        activeState: this.packController?.activeState ?? null,
        loading: this.packController?.loading ?? null,
        lastError: this.packController?.lastError ?? null,
      }),
      getSelectedScenarioId: () => this.lobby.packScenarioId ?? this.activePackState?.defaultScenario?.packId ?? null,
      getSelectedAircraftId: () => this.lobby.aircraft ?? this.activePackState?.defaultAircraft?.id ?? null,
      onActivatePack: target => {
        this.activateExclusivePack?.(target);
      },
      onReturnToBase: () => {
        this.activateBaseMode?.();
      },
      onSelectScenario: scenarioPackId => {
        this.selectPackScenario?.(scenarioPackId);
      },
      onSelectAircraft: aircraftId => {
        this.lobby.aircraft = aircraftId;
        this.theaterLobby?.render();
      },
      onLaunchSortie: () => {
        this.fly();
      },
    });
    this.theaterLobby.mount();
    this.loadLobbyMapCatalog = () => {
      this.lobbyScreen?.enableMapTiles?.();
      if (this._mapPlacesPromise) return this._mapPlacesPromise;
      this._mapPlacesPromise = loadMapFlightPlaces()
        .then(places => {
          this.mapPlaces = places;
          if (this.lobby?.mapPlan?.airport?.code
              && !this.mapPlaces.airports?.some(entry => entry.code === this.lobby.mapPlan.airport.code)) {
            this.mapPlaces.airports = [...(this.mapPlaces.airports ?? []), this.lobby.mapPlan.airport];
          }
          this.lobbyScreen?.setMapPlaces(this.mapPlaces);
          return this.mapPlaces;
        })
        .catch(error => {
          this._mapPlacesPromise = null;
          this.mapPlacesError = String(error); /* leave map choices empty; manual presets still work */
          return null;
        });
      return this._mapPlacesPromise;
    };
    document.getElementById('lobby-map-search')?.addEventListener('focus', () => { this.loadLobbyMapCatalog(); this.lobbyScreen?.enableMapTiles?.(); }, { once: true });
    document.getElementById('lobby-map-airport')?.addEventListener('focus', () => { this.loadLobbyMapCatalog(); this.lobbyScreen?.enableMapTiles?.(); }, { once: true });
    document.getElementById('lobby-map-airport')?.addEventListener('pointerdown', () => { this.loadLobbyMapCatalog(); this.lobbyScreen?.enableMapTiles?.(); }, { once: true });
    this.renderDiagnosticsPanel = new RenderDiagnosticsPanel(this);
    this.replayPanel = new ReplayPanel(this);
    this.replayDirector.onChange = () => this.replayPanel.refresh();
    document.getElementById('btn-replays')?.addEventListener('click', () => this.replayPanel.openLibrary());
    this.debriefOverlay = new DebriefOverlay({
      onLobby: () => { this.demoDirector.stop(); this.gameFlow.returnToLobby(false); document.getElementById('btn-fly')?.focus(); },
      onContinue: () => this.continueDebriefFlight?.(),
      onFeedback: () => this.openFeedbackDialog?.(),
      onSaveReplay: () => this.saveDebriefReplay(),
      onWatchReplay: () => {
        // Playback replaces the debrief's sortie with its host flight; keep both to come back to.
        const report = this.debriefReport;
        const replay = this.debriefReplay;
        return this.replayPanel.watch(replay, null, { returnTo: () => this.returnToDebrief(report, replay) });
      },
      onCycleCamera: () => this.controls.onCycleCamera?.(),
      getCameraModeName: () => this.cameraSystem.getModeName(),
      onAction: (action, report) => this.analytics?.trackDebriefAction?.({ action, outcome: report?.reason }),
    });
    document.getElementById('btn-pause-end')?.addEventListener('click', () => this.endFlight());
    document.getElementById('btn-lobby-end')?.addEventListener('click', () => this.endFlight());
    document.getElementById('btn-lobby-report')?.addEventListener('click', () => this.openFeedbackDialog?.());
    this.developerPanel = new DeveloperPanel(this);
    this.cockpitPovPanel = new CockpitPovPanel(this);
    this.lobbyCameraModal = new LobbyCameraModal(this);
    document.getElementById('btn-lobby-open-camera-settings')?.addEventListener('click', () => this.lobbyCameraModal.open());
    document.getElementById('btn-pause-resume')?.addEventListener('click', () => this.gameFlow.resume());
    document.getElementById('btn-pause-restart')?.addEventListener('click', restartFlight);
    document.getElementById('btn-pause-report')?.addEventListener('click', () => this.openFeedbackDialog?.());
    document.getElementById('btn-pause-lobby')?.addEventListener('click', () => this.gameFlow.returnToLobby(true));
    document.getElementById('btn-pause-exit')?.addEventListener('click', () => this.gameFlow.returnToLobby(true));
    const pauseMenu = document.getElementById('pause-menu');
    const pauseFold = document.getElementById('btn-pause-fold');
    const pauseUnfold = document.getElementById('btn-pause-unfold');
    const setPauseFolded = (folded) => {
      const isFolded = Boolean(folded);
      pauseMenu?.classList.toggle('is-folded', isFolded);
      if (pauseUnfold) pauseUnfold.hidden = !isFolded;
      if (isFolded) pauseUnfold?.focus();
      else pauseFold?.focus();
    };
    pauseFold?.addEventListener('click', () => setPauseFolded(true));
    pauseUnfold?.addEventListener('click', () => setPauseFolded(false));
    document.getElementById('menu-toggle')?.addEventListener('click', () => this.toggleMainMenu());

    document.getElementById('shadow-prev')?.addEventListener('click', () => this.shadowDemo.next(-1));
    document.getElementById('shadow-next')?.addEventListener('click', () => this.shadowDemo.next());
    document.getElementById('shadow-pause')?.addEventListener('click', () => this.shadowDemo.togglePause());
    document.getElementById('shadow-exit')?.addEventListener('click', () => {
      this.devRunner.stop();
      this.shadowDemo.stop();
      this.lastPresetType = 'runway';
      this.gameFlow.returnToLobby(true);
    });

    // ESC chain: the demo director consumes ESC first (take manual control);
    // otherwise panels/help modal close before the pause menu opens.
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
      if (document.getElementById('hud-overlay')?.classList.contains('panel-open')) return;
      const helpModal = document.getElementById('help-modal');
      if (helpModal?.classList.contains('visible')) {
        helpModal.classList.remove('visible');
        return;
      }
      if (this.demoDirector?.isRestartConfirmOpen) {
        this.demoDirector.cancelRestart();
        return;
      }
      if (hasActiveModal()) return;

      const lobbyScreen = document.getElementById('lobby-screen');
      if (this.gameFlow.state === FLOW.LOBBY && lobbyScreen?.classList.contains('is-folded')) {
        this.lobbyScreen?.setFolded?.(false);
        return;
      }
      if (this.debriefOverlay?.isFolded) {
        this.debriefOverlay.setFolded(false);
        return;
      }
      if (this.gameFlow.state === FLOW.PAUSED && pauseMenu?.classList.contains('is-folded')) {
        setPauseFolded(false);
        return;
      }
      if (this.replayDirector.active) {
        if (this.replayPanel?.isFolded) {
          this.replayPanel.setFolded(false);
          return;
        }
        this.replayPanel.exit();
        return;
      }

      if (this.isCrashed) return;

      if (this.gameFlow.state === FLOW.FLIGHT) this.gameFlow.pause();
      else if (this.gameFlow.state === FLOW.PAUSED) this.gameFlow.resume();
      else if (this.gameFlow.state === FLOW.LOBBY && this.gameFlow.canResumeFromLobby()) this.resumeFlight();
    });

    // U key toggles folding for the active UI overlay so users can watch planes.
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyU' || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
      if (hasActiveModal() || this.demoDirector?.isRestartConfirmOpen) return;
      const lobbyScreen = document.getElementById('lobby-screen');
      if (this.gameFlow.state === FLOW.LOBBY) {
        const folded = !lobbyScreen?.classList.contains('is-folded');
        this.lobbyScreen?.setFolded?.(folded);
      } else if (this.gameFlow.state === FLOW.DEBRIEF) {
        this.debriefOverlay?.setFolded(!this.debriefOverlay.isFolded);
      } else if (this.gameFlow.state === FLOW.PAUSED) {
        const folded = !pauseMenu?.classList.contains('is-folded');
        setPauseFolded(folded);
      } else if (this.replayDirector.active) {
        this.replayPanel?.setFolded(!this.replayPanel.isFolded);
      } else if (this.gameFlow.state === FLOW.FLIGHT) {
        const folded = !document.body.classList.contains('hud-folded');
        document.body.classList.toggle('hud-folded', folded);
        const hudUnfold = document.getElementById('btn-hud-unfold');
        if (hudUnfold) hudUnfold.hidden = !folded;
        this.showToast(() => t(folded ? 'notice.hudHidden' : 'notice.hudVisible'));
      }
    });

    // Tap backdrop outside the cards to resume in-flight play
    document.getElementById('lobby-screen')?.addEventListener('click', (e) => {
      if (e.target?.id === 'lobby-screen' && this.gameFlow.canResumeFromLobby()) {
        this.resumeFlight();
      }
    });
    document.getElementById('pause-menu')?.addEventListener('click', (e) => {
      if (e.target?.id === 'pause-menu' && this.gameFlow.state === FLOW.PAUSED) {
        this.gameFlow.resume();
      }
    });

    // Initialize Audio UI state
    this.updateAudioUI();

    // Engine volume sliders (flight settings and multiplayer dialog) share one audio level.
    const engineVolumeInputs = [...document.querySelectorAll('[data-engine-volume]')];
    const syncEngineVolume = () => {
      const percent = Math.round(this.audio.engineVolume * 100);
      for (const input of engineVolumeInputs) {
        input.value = String(percent);
        bindText(input, () => t('engine.volume.value', { value: percent }), 'aria-valuetext');
        const output = input.parentElement?.querySelector('[data-engine-volume-value]');
        if (output) output.textContent = `${percent}%`;
      }
    };
    for (const input of engineVolumeInputs) {
      input.addEventListener('input', () => {
        this.audio.setEngineVolume(Number(input.value) / 100);
        syncEngineVolume();
      });
      input.addEventListener('change', () => saveSimulatorPreferences({ engineVolume: this.audio.engineVolume }));
    }
    syncEngineVolume();

    // Flight Guide Modal
    const helpModal = document.getElementById('help-modal');
    document.getElementById('btn-help')?.addEventListener('click', () => {
      helpModal?.classList.toggle('visible');
    });
    document.getElementById('btn-help-close')?.addEventListener('click', () => {
      helpModal?.classList.remove('visible');
    });
    document.getElementById('btn-help-joystick-check')?.addEventListener('click', () => {
      helpModal?.classList.remove('visible');
      this.joystickDialog?.open();
    });

    const toggleYokes = () => {
      if (!this.aircraft.cockpit?.toggleYokes) return;
      const visible = this.aircraft.cockpit.toggleYokes();
      const button = document.getElementById('btn-yokes');
      if (button) {
        bindText(button, () => touchLabel(visible ? t('hide.yokes.j') : t('show.yokes.j')));
        button.setAttribute('aria-pressed', String(!visible));
      }
    };
    document.getElementById('btn-yokes')?.addEventListener('click', toggleYokes);
    window.addEventListener('keydown', e => {
      if (this.gameFlow.blocksFlightInput()) return;
      if (e.code === 'KeyJ' && !e.repeat && !e.target?.closest?.('input, textarea, select, [contenteditable]')) {
        toggleYokes();
      }
    });

    // Toggle Cockpit Photo Mode by clicking HUD Camera item
    document.getElementById('hud-cam')?.addEventListener('click', () => {
      if (this.cameraSystem.mode === CameraSystem.MODES.COCKPIT) {
        if (!this.cameraSystem.supportsPhotoCockpit) {
          this.showToast(() => t('3d.virtual.cockpit'));
          return;
        }
        const isPhoto = this.cameraSystem.toggleCockpitPhoto();
        this.showToast(() => isPhoto ? t('photo.cockpit.panel') : t('3d.virtual.cockpit'));
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.target?.closest?.('select, input, textarea, [contenteditable]')) return;
      // Report the anomaly while it is still the current moment: the report dialog
      // freezes physics and captures the sortie's flight log on open.
      if (e.code === 'F8' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // The debrief/pause overlays are report targets themselves; only a real modal blocks.
        const blocking = document.querySelector('dialog[open], .modal-backdrop.visible, #replay-library:not([hidden]), #feedback-dialog-overlay:not([hidden]), #demo-restart-dialog:not([hidden]), #joystick-dialog-overlay:not([hidden])');
        if (blocking) return;
        e.preventDefault();
        this.openFeedbackDialog?.();
        return;
      }
      if (this.isCrashed || document.body.dataset.flow === 'debrief') {
        if (e.code === 'KeyO') {
          this.cameraSystem.resetLook();
          this.showToast(() => t('camera.view.centered'));
          return;
        }
        if (!e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
          if (e.code === 'KeyC') {
            this.controls?.onCycleCamera?.();
            return;
          }
          const cameraDigit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
          if (cameraDigit) {
            const val = Number(cameraDigit[1]);
            // Crash views only accept the exterior crash modes; zero has no crash meaning.
            if (val !== 0) this.controls?.onSelectCamera?.(val - 1);
            return;
          }
        }
      }
      if (this.gameFlow.blocksFlightInput()) return;
      if (this.isCrashed && (e.code === 'Space' || e.code === 'KeyR' || e.code === 'Enter')) {
        this.exitCrashToLobby();
      }
      if (e.code === 'F2') {
        if (this.cameraSystem.mode === CameraSystem.MODES.COCKPIT) {
          if (!this.cameraSystem.supportsPhotoCockpit) {
            this.showToast(() => t('3d.virtual.cockpit'));
            return;
          }
          const isPhoto = this.cameraSystem.toggleCockpitPhoto();
          this.showToast(() => isPhoto ? t('photo.cockpit.panel') : t('3d.virtual.cockpit'));
        }
      }
      if (e.code === 'KeyO') {
        this.cameraSystem.resetLook();
        this.showToast(() => t('camera.view.centered'));
      }
      if (e.code === 'KeyH' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const locked = this.cameraSystem.toggleBanditGaze?.();
        this.showToast(() => t(`notice.bandit.${locked ? 'on' : 'off'}`));
      }
    });
  }

  handleResize() {
    applyUiScale(computeUiScale(window.innerWidth, window.innerHeight));
    const width = window.innerWidth, height = window.innerHeight;
    this.camera.aspect = width / height;
    const isCockpit = this.cameraSystem && this.cameraSystem.mode === CameraSystem.MODES.COCKPIT;
    let targetFov = isCockpit ? 60 : 54;
    if (this.camera.aspect < 1.0) {
      const targetHFov = (isCockpit ? 76 : 64) * (Math.PI / 180);
      const vFovRad = 2 * Math.atan(Math.tan(targetHFov / 2) / this.camera.aspect);
      targetFov = Math.min(100, Math.max(54, vFovRad * (180 / Math.PI)));
    }
    this.cameraSystem.applyBaseFov(targetFov);
    // The projection must be rebuilt for the new aspect even when the zoomed
    // vertical FOV happens to be unchanged.
    this.camera.updateProjectionMatrix();
    const ratio = renderPixelRatio(this.renderQuality, window.innerWidth, window.innerHeight,
      window.devicePixelRatio, this.currentAircraftId);
    // Keep the comparison's restoration baseline valid after a viewport change.
    if (this.renderDiagnostics?.active) this.renderDiagnostics.saved.ratio = ratio;
    if (!this.renderDiagnostics?.active || this.renderDiagnostics.options.resolution === 'default') {
      this.renderer.setPixelRatio(ratio);
    }
    this.renderer.setSize(width, height);
    if (this.cockpitPhotoOverlay) {
      this.cockpitPhotoOverlay.onResize(window.innerWidth, window.innerHeight);
    }
  }
}

export function installSimulatorHudAndBindings(TargetClass) {
  for (const key of Object.getOwnPropertyNames(SimulatorHudAndBindingsMethods.prototype)) {
    if (key !== "constructor") {
      Object.defineProperty(
        TargetClass.prototype,
        key,
        Object.getOwnPropertyDescriptor(SimulatorHudAndBindingsMethods.prototype, key),
      );
    }
  }
}
